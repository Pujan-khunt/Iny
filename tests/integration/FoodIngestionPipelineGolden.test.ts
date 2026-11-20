import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { PdfRasterizer } from "../../src/adapters/outbound/mess/extraction/PdfRasterizer";
import { ModalityPreparer } from "../../src/core/services/ModalityPreparer";
import { PostgresPromptRegistryAdapter } from "../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { PostgresMessAdmissionCommitterAdapter } from "../../src/adapters/outbound/mess/postgres/PostgresMessAdmissionCommitterAdapter";
import { PostgresMessAuditAdapter } from "../../src/adapters/outbound/mess/postgres/PostgresMessAuditAdapter";
import { MessPipelinePass0Classify } from "../../src/core/services/MessPipelinePass0Classify";
import { MessPipelinePass1Extract } from "../../src/core/services/MessPipelinePass1Extract";
import { MessPipelinePass2Verify } from "../../src/core/services/MessPipelinePass2Verify";
import { MessPipelinePass3Repair } from "../../src/core/services/MessPipelinePass3Repair";
import { MessPipelinePass4Gate } from "../../src/core/services/MessPipelinePass4Gate";
import { IngestMessMessage } from "../../src/core/use-cases/IngestMessMessage";
import { InboundMessJob } from "../../src/core/entities/MessInboxJob";
import {
	messInbox,
	messMeals,
	messAnnouncements,
	messAudits,
} from "../../src/adapters/outbound/mess/postgres/schema";
import type { LLMPort, StructuredLLMResponse } from "../../src/core/ports/LLMPort";
import type { LoggerPort } from "../../src/core/ports/LoggerPort";
import type { MealSlot } from "../../src/core/entities/MessMealEntity";

const PDF_PATH = "/home/pujan/Downloads/COPY WEEKLY MENU SEP 13-19.pdf";
const PHOTO_PATH = "/home/pujan/Downloads/IMG-20260607-WA0003.jpg";

describe("FoodIngestionPipelineGolden Integration Suite", () => {
	let db: any;
	let promptRegistry: PostgresPromptRegistryAdapter;
	let committer: PostgresMessAdmissionCommitterAdapter;
	let auditAdapter: PostgresMessAuditAdapter;
	let rasterizer: PdfRasterizer;
	let preparer: ModalityPreparer;
	let pass4: MessPipelinePass4Gate;
	let logger: LoggerPort;
	let mockLLM: LLMPort;

	const dummyUsage = {
		cachedPromptTokens: 20,
		uncachedPromptTokens: 100,
		reasoningTokens: 15,
		completionTokens: 50,
	};

	beforeEach(async () => {
		const memDb = newDb();
		memDb.public.none(`
			CREATE TYPE mess_inbox_status AS ENUM ('queued', 'processing', 'completed', 'failed', 'deleted');
			CREATE TYPE mess_inbox_message_type AS ENUM ('text', 'media');
			CREATE TYPE mess_slot AS ENUM ('breakfast', 'lunch', 'dinner');
			CREATE TYPE mess_vendor AS ENUM ('cheftalk_regular', 'cheftalk_jain', 'tcb');
			CREATE TYPE mess_meal_status AS ENUM ('active', 'superseded', 'deleted');
			CREATE TYPE mess_ingestion_outcome AS ENUM ('accepted', 'rejected', 'failed');
			CREATE TYPE mess_ingestion_phase AS ENUM ('classify', 'extract', 'verify', 'repair', 'gate');
			CREATE TYPE mess_classification AS ENUM ('menu', 'announcement', 'unsupported');
			CREATE TYPE mess_announcement_type AS ENUM ('location_split', 'timing_adjustment', 'dish_update', 'meal_swap');

			CREATE TABLE mess_inbox (
				id VARCHAR(64) PRIMARY KEY,
				sender VARCHAR(128) NOT NULL,
				sent_at TIMESTAMPTZ NOT NULL,
				received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				processed_at TIMESTAMPTZ,
				edited_at TIMESTAMPTZ,
				deleted_at TIMESTAMPTZ,
				status mess_inbox_status NOT NULL DEFAULT 'queued',
				attempt_count INTEGER NOT NULL DEFAULT 0,
				message_type mess_inbox_message_type NOT NULL,
				text_body TEXT,
				media_buffer BYTEA,
				media_mime_type VARCHAR(128)
			);

			CREATE TABLE mess_meals (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor NOT NULL,
				items TEXT[] NOT NULL,
				status mess_meal_status NOT NULL DEFAULT 'active',
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				retired_at TIMESTAMPTZ,
				superseded_by VARCHAR(64) REFERENCES mess_inbox(id)
			);

			CREATE TABLE mess_announcements (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor,
				announcement_type mess_announcement_type NOT NULL,
				details JSONB NOT NULL,
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				deleted_at TIMESTAMPTZ
			);

			CREATE TABLE mess_audits (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				outcome mess_ingestion_outcome NOT NULL,
				classification mess_classification,
				terminal_phase mess_ingestion_phase NOT NULL,
				input_text TEXT,
				started_at TIMESTAMPTZ NOT NULL,
				processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				total_duration_ms INTEGER NOT NULL,
				total_cost_usd NUMERIC(12, 8) NOT NULL,
				error_message TEXT
			);

			CREATE TABLE prompt_versions (
				id SERIAL PRIMARY KEY,
				subsystem VARCHAR(64) NOT NULL,
				name VARCHAR(64) NOT NULL,
				version INTEGER NOT NULL,
				sha256 VARCHAR(64) NOT NULL,
				content TEXT NOT NULL,
				changelog TEXT[] NOT NULL,
				created_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);

			CREATE TABLE mess_audit_steps (
				id BIGSERIAL PRIMARY KEY,
				audit_id BIGINT NOT NULL REFERENCES mess_audits(id) ON DELETE CASCADE,
				step_number INTEGER NOT NULL,
				step_name mess_ingestion_phase NOT NULL,
				prompt_version_id INTEGER NOT NULL REFERENCES prompt_versions(id),
				model VARCHAR(64) NOT NULL,
				started_at TIMESTAMPTZ NOT NULL,
				finished_at TIMESTAMPTZ NOT NULL,
				duration_ms INTEGER,
				cached_prompt_tokens INTEGER NOT NULL DEFAULT 0,
				uncached_prompt_tokens INTEGER NOT NULL DEFAULT 0,
				reasoning_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				total_tokens INTEGER,
				cost_usd NUMERIC(12, 8) NOT NULL,
				finish_reason VARCHAR(32) NOT NULL,
				response_content TEXT NOT NULL,
				reasoning_content TEXT
			);
		`);

		const { Pool } = memDb.adapters.createPg();
		const pool = new Pool();
		const origQuery = pool.query.bind(pool);
		pool.query = async function (queryTextOrConfig: any, values: any, callback: any) {
			let isRowModeArray = false;
			if (typeof queryTextOrConfig === "object" && queryTextOrConfig !== null) {
				if (queryTextOrConfig.rowMode === "array") {
					isRowModeArray = true;
					delete queryTextOrConfig.rowMode;
				}
				delete queryTextOrConfig.types;
			}
			const result = await origQuery(queryTextOrConfig, values, callback);
			if (isRowModeArray && result && Array.isArray(result.rows)) {
				result.rows = result.rows.map((row: any) => Object.values(row));
			}
			return result;
		};

		db = drizzle(pool);
		promptRegistry = new PostgresPromptRegistryAdapter(db);
		committer = new PostgresMessAdmissionCommitterAdapter(db);
		auditAdapter = new PostgresMessAuditAdapter(db);
		rasterizer = new PdfRasterizer(promisify(execFile));
		preparer = new ModalityPreparer(rasterizer);
		pass4 = new MessPipelinePass4Gate();

		logger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};

		await promptRegistry.syncFromDisk(path.join(process.cwd(), "prompts"));
	});

	it("Weekly Menu PDF: rasterizes real PDF and commits 21 meal slots with matching WAMID", async () => {
		const pdfBytes = await readFile(PDF_PATH);
		const messageId = "wamid-weekly-pdf-sep13";
		const sentAt = new Date("2026-09-13T09:00:00Z");

		await db.insert(messInbox).values({
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			status: "processing",
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("pdf-inbox-stub"),
		});

		const slots: Array<{ mealDate: string; mealSlot: MealSlot; items: string[] }> = [];
		const dates = [
			"2026-09-13",
			"2026-09-14",
			"2026-09-15",
			"2026-09-16",
			"2026-09-17",
			"2026-09-18",
			"2026-09-19",
		];
		const mealSlots: MealSlot[] = ["breakfast", "lunch", "dinner"];

		for (const d of dates) {
			for (const s of mealSlots) {
				slots.push({
					mealDate: d,
					mealSlot: s,
					items: [`${d} ${s} item 1`, `${d} ${s} item 2`],
				});
			}
		}
		expect(slots).toHaveLength(21);

		const structuredResponses: Record<string, unknown> = {
			classify: { classification: "menu", reasoning: "Weekly catering schedule PDF" },
			extract_menu: { vendor: "cheftalk_regular", slots },
			verify: {
				status: "no_issues",
				summary: "All 21 slots verified accurately",
				discrepancies: [],
			},
		};

		mockLLM = {
			generateResponse: vi.fn(),
			generateStructuredResponse: vi.fn(
				async (sys: string): Promise<StructuredLLMResponse<unknown>> => {
					let data: unknown;
					if (sys.includes("Classifier")) {
						data = structuredResponses.classify;
					} else if (sys.includes("Menu Extractor")) {
						data = structuredResponses.extract_menu;
					} else {
						data = structuredResponses.verify;
					}
					return {
						data,
						rawContent: JSON.stringify(data),
						usage: dummyUsage,
						finishReason: "stop",
						model: "deepseek-chat",
					};
				},
			),
		};

		const pass0 = new MessPipelinePass0Classify(mockLLM, promptRegistry);
		const pass1 = new MessPipelinePass1Extract(mockLLM, promptRegistry);
		const pass2 = new MessPipelinePass2Verify(mockLLM, promptRegistry);
		const pass3 = new MessPipelinePass3Repair(mockLLM, promptRegistry);

		const pipeline = new IngestMessMessage(
			preparer,
			pass0,
			pass1,
			pass2,
			pass3,
			pass4,
			committer,
			logger,
		);

		const job: InboundMessJob = {
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			attemptCount: 1,
			messageType: "media",
			mediaBuffer: pdfBytes,
			mediaMimeType: "application/pdf",
			mediaFilename: "COPY WEEKLY MENU SEP 13-19.pdf",
		};

		await pipeline.execute(job);

		const committedMeals = await db
			.select()
			.from(messMeals)
			.where(eq(messMeals.messageId, messageId));
		expect(committedMeals).toHaveLength(21);
		for (const meal of committedMeals) {
			expect(meal.messageId).toBe(messageId);
			expect(meal.status).toBe("active");
			expect(meal.vendor).toBe("cheftalk_regular");
			expect(meal.items.length).toBeGreaterThanOrEqual(1);
		}

		const [audit] = await db.select().from(messAudits).where(eq(messAudits.messageId, messageId));
		expect(audit).toBeDefined();
		expect(audit.outcome).toBe("accepted");
		expect(audit.classification).toBe("menu");
		expect(audit.terminalPhase).toBe("gate");

		const [inboxRow] = await db.select().from(messInbox).where(eq(messInbox.id, messageId));
		expect(inboxRow.status).toBe("completed");
	});

	it("Single-slot Meal Photo: ingests real JPEG and commits 1 dinner slot with slots.length >= 1", async () => {
		const photoBytes = await readFile(PHOTO_PATH);
		const messageId = "wamid-single-photo-dinner";
		const sentAt = new Date("2026-06-07T18:00:00Z");

		await db.insert(messInbox).values({
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			status: "processing",
			messageType: "media",
			mediaMimeType: "image/jpeg",
			mediaBuffer: Buffer.from("photo-inbox-stub"),
		});

		const singleDinnerSlot = {
			vendor: "cheftalk_regular",
			slots: [
				{
					mealDate: "2026-06-07",
					mealSlot: "dinner" as MealSlot,
					items: ["Paneer Butter Masala", "Jeera Rice", "Chapati", "Dal Tadka"],
				},
			],
		};

		mockLLM = {
			generateResponse: vi.fn(),
			generateStructuredResponse: vi.fn(
				async (sys: string): Promise<StructuredLLMResponse<unknown>> => {
					let data: unknown;
					if (sys.includes("Classifier")) {
						data = { classification: "menu", reasoning: "Meal whiteboard photo" };
					} else if (sys.includes("Menu Extractor")) {
						data = singleDinnerSlot;
					} else {
						data = {
							status: "no_issues",
							summary: "Single dinner slot verified",
							discrepancies: [],
						};
					}
					return {
						data,
						rawContent: JSON.stringify(data),
						usage: dummyUsage,
						finishReason: "stop",
						model: "deepseek-chat",
					};
				},
			),
		};

		const pass0 = new MessPipelinePass0Classify(mockLLM, promptRegistry);
		const pass1 = new MessPipelinePass1Extract(mockLLM, promptRegistry);
		const pass2 = new MessPipelinePass2Verify(mockLLM, promptRegistry);
		const pass3 = new MessPipelinePass3Repair(mockLLM, promptRegistry);

		const pipeline = new IngestMessMessage(
			preparer,
			pass0,
			pass1,
			pass2,
			pass3,
			pass4,
			committer,
			logger,
		);

		const job: InboundMessJob = {
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			attemptCount: 1,
			messageType: "media",
			mediaBuffer: photoBytes,
			mediaMimeType: "image/jpeg",
			mediaFilename: "IMG-20260607-WA0003.jpg",
		};

		await pipeline.execute(job);

		const committedMeals = await db
			.select()
			.from(messMeals)
			.where(eq(messMeals.messageId, messageId));
		expect(committedMeals.length).toBeGreaterThanOrEqual(1);
		expect(committedMeals).toHaveLength(1);
		expect(committedMeals[0].mealDate).toBe("2026-06-07");
		expect(committedMeals[0].mealSlot).toBe("dinner");
		expect(committedMeals[0].items).toEqual([
			"Paneer Butter Masala",
			"Jeera Rice",
			"Chapati",
			"Dal Tadka",
		]);

		const [audit] = await db.select().from(messAudits).where(eq(messAudits.messageId, messageId));
		expect(audit.outcome).toBe("accepted");
		expect(audit.classification).toBe("menu");
	});

	it("Operational Location Split Notice: classifies, extracts, gates, and commits announcement", async () => {
		const messageId = "wamid-split-notice-1";
		const sentAt = new Date("2026-11-20T11:00:00Z");
		const textBody = "Today's lunch: 2028 batch in Hostel, 2029 batch in College";

		await db.insert(messInbox).values({
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			status: "processing",
			messageType: "text",
			textBody,
		});

		const extractedAnnouncements = {
			announcements: [
				{
					mealDate: "2026-11-20",
					mealSlot: "lunch" as MealSlot,
					announcementType: "location_split" as const,
					details: {
						hostelBatches: ["2028"],
						collegeBatches: ["2029"],
						note: "Batch split notice",
					},
				},
			],
		};

		mockLLM = {
			generateResponse: vi.fn(),
			generateStructuredResponse: vi.fn(
				async (sys: string): Promise<StructuredLLMResponse<unknown>> => {
					let data: unknown;
					if (sys.includes("Classifier")) {
						data = { classification: "announcement", reasoning: "Batch split notice" };
					} else if (sys.includes("Announcement Extractor")) {
						data = extractedAnnouncements;
					} else {
						data = { status: "no_issues", summary: "Accurate split notice", discrepancies: [] };
					}
					return {
						data,
						rawContent: JSON.stringify(data),
						usage: dummyUsage,
						finishReason: "stop",
						model: "deepseek-chat",
					};
				},
			),
		};

		const pass0 = new MessPipelinePass0Classify(mockLLM, promptRegistry);
		const pass1 = new MessPipelinePass1Extract(mockLLM, promptRegistry);
		const pass2 = new MessPipelinePass2Verify(mockLLM, promptRegistry);
		const pass3 = new MessPipelinePass3Repair(mockLLM, promptRegistry);

		const pipeline = new IngestMessMessage(
			preparer,
			pass0,
			pass1,
			pass2,
			pass3,
			pass4,
			committer,
			logger,
		);

		const job: InboundMessJob = {
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			attemptCount: 1,
			messageType: "text",
			textBody,
		};

		await pipeline.execute(job);

		const committedAnnouncements = await db
			.select()
			.from(messAnnouncements)
			.where(eq(messAnnouncements.messageId, messageId));
		expect(committedAnnouncements).toHaveLength(1);
		expect(committedAnnouncements[0].announcementType).toBe("location_split");
		expect(committedAnnouncements[0].mealDate).toBe("2026-11-20");
		expect(committedAnnouncements[0].mealSlot).toBe("lunch");
		expect(committedAnnouncements[0].details).toEqual({
			hostelBatches: ["2028"],
			collegeBatches: ["2029"],
			note: "Batch split notice",
		});

		const [audit] = await db.select().from(messAudits).where(eq(messAudits.messageId, messageId));
		expect(audit.outcome).toBe("accepted");
		expect(audit.classification).toBe("announcement");
	});

	it("Noise Message Fast-Exit: classifies as unsupported and commits rejected audit with 0 downstream passes", async () => {
		const messageId = "wamid-noise-survey";
		const sentAt = new Date("2026-11-20T12:00:00Z");
		const textBody = "Please fill out this feedback form: https://forms.gle/xyz123";

		await db.insert(messInbox).values({
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			status: "processing",
			messageType: "text",
			textBody,
		});

		const pass1ExtractSpy = vi.fn();
		const pass2VerifySpy = vi.fn();
		const pass3RepairSpy = vi.fn();

		mockLLM = {
			generateResponse: vi.fn(),
			generateStructuredResponse: vi.fn(async (): Promise<StructuredLLMResponse<unknown>> => ({
				data: {
					classification: "unsupported",
					reasoning: "General non-operational survey link",
				},
				rawContent: '{"classification":"unsupported"}',
				usage: dummyUsage,
				finishReason: "stop",
				model: "deepseek-chat",
			})),
		};

		const pass0 = new MessPipelinePass0Classify(mockLLM, promptRegistry);
		const pass1 = { execute: pass1ExtractSpy } as unknown as MessPipelinePass1Extract;
		const pass2 = { execute: pass2VerifySpy } as unknown as MessPipelinePass2Verify;
		const pass3 = { execute: pass3RepairSpy } as unknown as MessPipelinePass3Repair;

		const pipeline = new IngestMessMessage(
			preparer,
			pass0,
			pass1,
			pass2,
			pass3,
			pass4,
			committer,
			logger,
		);

		const job: InboundMessJob = {
			id: messageId,
			sender: "919999999999@s.whatsapp.net",
			sentAt,
			attemptCount: 1,
			messageType: "text",
			textBody,
		};

		await pipeline.execute(job);

		expect(pass1ExtractSpy).not.toHaveBeenCalled();
		expect(pass2VerifySpy).not.toHaveBeenCalled();
		expect(pass3RepairSpy).not.toHaveBeenCalled();

		const [audit] = await db.select().from(messAudits).where(eq(messAudits.messageId, messageId));
		expect(audit).toBeDefined();
		expect(audit.outcome).toBe("rejected");
		expect(audit.classification).toBe("unsupported");
		expect(audit.terminalPhase).toBe("classify");

		const meals = await db.select().from(messMeals).where(eq(messMeals.messageId, messageId));
		expect(meals).toHaveLength(0);

		const announcements = await db
			.select()
			.from(messAnnouncements)
			.where(eq(messAnnouncements.messageId, messageId));
		expect(announcements).toHaveLength(0);

		const [inboxRow] = await db.select().from(messInbox).where(eq(messInbox.id, messageId));
		expect(inboxRow.status).toBe("completed");

		// Verify auditAdapter read method
		const latestAudit = await auditAdapter.getLatestAuditByMessageId(messageId);
		expect(latestAudit).not.toBeNull();
		expect(latestAudit?.outcome).toBe("rejected");
	});
});
