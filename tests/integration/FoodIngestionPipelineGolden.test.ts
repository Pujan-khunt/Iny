/**
 * End-to-end golden integration tests for the food ingestion pipeline against real PostgreSQL 16
 * (`iny_test`), disk-synced prompts, real Poppler PDF rasterization, and downstream read
 * resolution via `PostgresMessRepository`.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfRasterizer } from "../../src/adapters/outbound/mess/extraction/PdfRasterizer";
import { XlsxExtractor } from "../../src/adapters/outbound/mess/extraction/XlsxExtractor";
import { PostgresMessInboxAdapter } from "../../src/adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { PostgresMessIngestionRepository } from "../../src/adapters/outbound/mess/postgres/PostgresMessIngestionRepository";
import { PostgresMessRepository } from "../../src/adapters/outbound/mess/postgres/PostgresMessRepository";
import {
	messAnnouncements,
	messAuditSteps,
	messAudits,
	messInbox,
	messMeals,
} from "../../src/adapters/outbound/mess/postgres/schema";
import { PostgresPromptRegistryAdapter } from "../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import type { MessInboxJob } from "../../src/core/entities/MessInboxJob";
import type { MealSlot } from "../../src/core/entities/MessMeal";
import type {
	JsonCompletionParams,
	JsonLLMPort,
	JsonLLMResponse,
} from "../../src/core/ports/JsonLLMPort";
import type { LoggerPort } from "../../src/core/ports/LoggerPort";
import type { NewMessJob } from "../../src/core/ports/MessInboxPort";
import { MessPipelinePass0Classify } from "../../src/core/services/mess-ingestion/MessPipelinePass0Classify";
import { MessPipelinePass1Extract } from "../../src/core/services/mess-ingestion/MessPipelinePass1Extract";
import { MessPipelinePass2Verify } from "../../src/core/services/mess-ingestion/MessPipelinePass2Verify";
import { MessPipelinePass3Repair } from "../../src/core/services/mess-ingestion/MessPipelinePass3Repair";
import { MessPipelinePass4Gate } from "../../src/core/services/mess-ingestion/MessPipelinePass4Gate";
import { ModalityPreparer } from "../../src/core/services/mess-ingestion/ModalityPreparer";
import { IngestMessMessage } from "../../src/core/use-cases/IngestMessMessage";
import { createPostgresTestDb } from "../helpers/postgresTestDb";

const MINIMAL_VALID_PDF = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
190
%%EOF`);

function pngChunk(type: string, bytes: Buffer): Buffer {
	const name = Buffer.from(type);
	const result = Buffer.alloc(bytes.length + 12);
	result.writeUInt32BE(bytes.length, 0);
	name.copy(result, 4);
	bytes.copy(result, 8);
	result.writeUInt32BE(crc32(Buffer.concat([name, bytes])), bytes.length + 8);
	return result;
}

function createMinimalValidPng(): Buffer {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(1, 0);
	header.writeUInt32BE(1, 4);
	header[8] = 8; // bit depth
	header[9] = 2; // RGB
	const idat = deflateSync(Buffer.from([0, 0, 0, 0]));
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk("IHDR", header),
		pngChunk("IDAT", idat),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}

const DUMMY_USAGE = {
	cachedPromptTokens: 20,
	uncachedPromptTokens: 100,
	reasoningTokens: 15,
	completionTokens: 50,
};

function createStructuredResponse(data: unknown): JsonLLMResponse {
	return {
		rawContent: JSON.stringify(data),
		data,
		usage: DUMMY_USAGE,
		finishReason: "stop",
		model: "deepseek-flash",
	};
}

function createMockLogger(): LoggerPort {
	const logger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: () => logger,
	};
	return logger;
}

describe("FoodIngestionPipelineGolden Integration Suite", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const logger = createMockLogger();
	const inboxAdapter = new PostgresMessInboxAdapter(db);
	const committer = new PostgresMessIngestionRepository(db);
	const messRepository = new PostgresMessRepository(db, logger);
	const promptRegistry = new PostgresPromptRegistryAdapter(db);
	const preparer = new ModalityPreparer(
		new PdfRasterizer(promisify(execFile)),
		new XlsxExtractor(),
	);
	const pass4 = new MessPipelinePass4Gate();

	function buildPipeline(llm: JsonLLMPort): IngestMessMessage {
		return new IngestMessMessage(
			preparer,
			new MessPipelinePass0Classify(llm, promptRegistry),
			new MessPipelinePass1Extract(llm, promptRegistry),
			new MessPipelinePass2Verify(llm, promptRegistry),
			new MessPipelinePass3Repair(llm, promptRegistry),
			pass4,
			committer,
			logger,
		);
	}

	function createMockLlm(handler: (params: JsonCompletionParams) => Promise<JsonLLMResponse>): {
		llm: JsonLLMPort;
		calls: { readonly hasImages: boolean }[];
	} {
		const calls: { readonly hasImages: boolean }[] = [];
		const llm: JsonLLMPort = {
			completeJson: async (params: JsonCompletionParams): Promise<JsonLLMResponse> => {
				calls.push({
					hasImages: Boolean(params.images && params.images.length > 0),
				});
				return handler(params);
			},
		};
		return { llm, calls };
	}

	async function enqueueAndClaimJob(newJob: NewMessJob): Promise<MessInboxJob> {
		await inboxAdapter.addJob(newJob);
		const job = await inboxAdapter.claimNextJob();
		expect(job).not.toBeNull();
		if (!job) {
			throw new Error(`Expected claimed job for ${newJob.messageId}`);
		}
		return job;
	}

	beforeEach(async () => {
		await sqlClient`TRUNCATE TABLE mess_inbox, prompt_versions RESTART IDENTITY CASCADE`;
		await promptRegistry.syncFromDisk(path.join(process.cwd(), "prompts"));
	});

	afterAll(async () => {
		await close();
	});

	it("Weekly Menu PDF: rasterizes real PDF via Poppler, uses canonical extract_menu prompt, commits 21 slots, and resolves reads", async () => {
		const classifyPrompt = await promptRegistry.getPrompt("mess_ingestion", "classify");
		const extractMenuPrompt = await promptRegistry.getPrompt("mess_ingestion", "extract_menu");
		const verifyPrompt = await promptRegistry.getPrompt("mess_ingestion", "verify");

		const slots: { mealDate: string; mealSlot: MealSlot; items: string[] }[] = [];
		for (let day = 0; day < 7; day++) {
			const date = new Date(Date.UTC(2026, 8, 13 + day)).toISOString().slice(0, 10);
			slots.push({ mealDate: date, mealSlot: "breakfast", items: ["Poha", "Tea"] });
			slots.push({ mealDate: date, mealSlot: "lunch", items: ["Dal", "Rice", "Roti"] });
			slots.push({ mealDate: date, mealSlot: "dinner", items: ["Paneer", "Naan"] });
		}

		const job = await enqueueAndClaimJob({
			messageId: "wamid-golden-pdf-1",
			senderJid: "919999999999@s.whatsapp.net",
			messageType: "media",
			textBody: "Weekly menu 13-19 Sep",
			mediaBuffer: MINIMAL_VALID_PDF,
			mediaMimeType: "application/pdf",
			sentAt: new Date("2026-09-13T08:00:00Z"),
		});

		let stepIndex = 0;
		const { llm, calls } = createMockLlm(async (params) => {
			stepIndex += 1;
			if (stepIndex === 1) {
				expect(params.systemPrompt).toBe(classifyPrompt.promptText);
				expect(params.images).toHaveLength(1);
				expect(params.images?.[0]?.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
				return createStructuredResponse({ classification: "menu", reasoning: "Weekly menu PDF" });
			}
			if (stepIndex === 2) {
				expect(params.systemPrompt).toBe(extractMenuPrompt.promptText);
				return createStructuredResponse({
					vendor: "cheftalk_regular",
					slots,
				});
			}
			expect(params.systemPrompt).toBe(verifyPrompt.promptText);
			return createStructuredResponse({
				status: "no_issues",
				summary: "All 21 slots extracted accurately",
				discrepancies: [],
			});
		});

		await buildPipeline(llm).execute(job);

		expect(calls).toHaveLength(3);
		expect(calls.every((call) => call.hasImages)).toBe(true);

		const [inboxRow] = await db
			.select()
			.from(messInbox)
			.where(eq(messInbox.id, "wamid-golden-pdf-1"));
		expect(inboxRow?.status).toBe("completed");

		const [audit] = await db
			.select()
			.from(messAudits)
			.where(eq(messAudits.messageId, "wamid-golden-pdf-1"));
		expect(audit?.outcome).toBe("accepted");
		if (!audit) {
			throw new Error("Expected audit row for wamid-golden-pdf-1");
		}

		const steps = await db
			.select()
			.from(messAuditSteps)
			.where(eq(messAuditSteps.auditId, audit.id))
			.orderBy(asc(messAuditSteps.stepNumber));
		expect(steps.map((s) => s.promptVersionId)).toEqual([
			classifyPrompt.id,
			extractMenuPrompt.id,
			verifyPrompt.id,
		]);

		const mealRows = await db
			.select()
			.from(messMeals)
			.where(eq(messMeals.messageId, "wamid-golden-pdf-1"));
		expect(mealRows).toHaveLength(21);

		const resolved = await messRepository.getResolvedMeal({
			mealDate: "2026-09-15",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});
		expect(resolved.meals[0]?.items).toEqual(["Dal", "Rice", "Roti"]);
	});

	it("Meal Photo with Pass 2 repair_required: repairs, re-normalizes year and non-veg vendor, and records 4 audit steps", async () => {
		const repairPrompt = await promptRegistry.getPrompt("mess_ingestion", "repair");
		const job = await enqueueAndClaimJob({
			messageId: "wamid-golden-photo-1",
			senderJid: "919999999999@s.whatsapp.net",
			messageType: "media",
			textBody: "Tonight dinner photo",
			mediaBuffer: createMinimalValidPng(),
			mediaMimeType: "image/png",
			sentAt: new Date("2026-11-20T12:00:00Z"),
		});

		let stepIndex = 0;
		const { llm } = createMockLlm(async (params) => {
			stepIndex += 1;
			if (stepIndex === 1) {
				return createStructuredResponse({ classification: "menu", reasoning: "Dinner menu photo" });
			}
			if (stepIndex === 2) {
				return createStructuredResponse({
					vendor: "cheftalk_jain",
					slots: [{ mealDate: "2029-11-20", mealSlot: "dinner", items: ["Boiled Egg"] }],
				});
			}
			if (stepIndex === 3) {
				return createStructuredResponse({
					status: "repair_required",
					summary: "Missed Masala Tea in dinner slot",
					discrepancies: [
						{
							field: "slots[0].items",
							issueType: "omission",
							observation: "Masala Tea missing",
							fixSuggestion: "Append Masala Tea",
						},
					],
				});
			}
			expect(params.systemPrompt).toBe(repairPrompt.promptText);
			// Pass 3 returns date typo & jain vendor; Pass 3 normalization must fix both
			return createStructuredResponse({
				vendor: "cheftalk_jain",
				slots: [
					{ mealDate: "2029-11-20", mealSlot: "dinner", items: ["Boiled Egg", "Masala Tea"] },
				],
			});
		});

		await buildPipeline(llm).execute(job);

		const [audit] = await db
			.select()
			.from(messAudits)
			.where(eq(messAudits.messageId, "wamid-golden-photo-1"));
		expect(audit?.outcome).toBe("accepted");
		if (!audit) {
			throw new Error("Expected audit row for wamid-golden-photo-1");
		}

		const steps = await db
			.select()
			.from(messAuditSteps)
			.where(eq(messAuditSteps.auditId, audit.id))
			.orderBy(asc(messAuditSteps.stepNumber));
		expect(steps.map((s) => s.stepName)).toEqual(["classify", "extract", "verify", "repair"]);
		expect(steps[3]?.promptVersionId).toBe(repairPrompt.id);

		const resolved = await messRepository.getResolvedMeal({
			mealDate: "2026-11-20",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
		});
		expect(resolved.meals).toHaveLength(1);
		expect(resolved.meals[0]?.items).toEqual(["Boiled Egg", "Masala Tea"]);
	});

	it("Operational Announcements: uses extract_announcement prompt, commits location_split and nullable dish_update, and resolves reads", async () => {
		const extractAnnouncementPrompt = await promptRegistry.getPrompt(
			"mess_ingestion",
			"extract_announcement",
		);

		// Seed base lunch menu via inbox pipeline first
		const baseJob = await enqueueAndClaimJob({
			messageId: "wamid-golden-base-menu",
			senderJid: "919999999999@s.whatsapp.net",
			messageType: "text",
			textBody: "Lunch menu 2026-11-20: Dal Fry, Jeera Rice",
			sentAt: new Date("2026-11-20T05:00:00Z"),
		});
		let baseStep = 0;
		const { llm: baseLlm } = createMockLlm(async () => {
			baseStep += 1;
			if (baseStep === 1) {
				return createStructuredResponse({ classification: "menu", reasoning: "Lunch menu" });
			}
			if (baseStep === 2) {
				return createStructuredResponse({
					vendor: "cheftalk_regular",
					slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal Fry", "Jeera Rice"] }],
				});
			}
			return createStructuredResponse({ status: "no_issues", summary: "OK", discrepancies: [] });
		});
		await buildPipeline(baseLlm).execute(baseJob);

		// Now enqueue compound announcement with nullable mealSlot + vendor
		const annJob = await enqueueAndClaimJob({
			messageId: "wamid-golden-ann-1",
			senderJid: "919999999999@s.whatsapp.net",
			messageType: "text",
			textBody: "2024 batch lunch in hostel, rest in college. Special Onam Payasam added today.",
			sentAt: new Date("2026-11-20T06:00:00Z"),
		});

		let annStep = 0;
		const { llm: annLlm } = createMockLlm(async (params) => {
			annStep += 1;
			if (annStep === 1) {
				return createStructuredResponse({
					classification: "announcement",
					reasoning: "Location split and dish addition notice",
				});
			}
			if (annStep === 2) {
				expect(params.systemPrompt).toBe(extractAnnouncementPrompt.promptText);
				return createStructuredResponse({
					announcements: [
						{
							announcementType: "location_split",
							mealDate: "2029-11-20",
							mealSlot: "lunch",
							vendor: null,
							details: {
								hostelBatches: ["2024"],
								collegeBatches: ["ALL_OTHER_BATCHES"],
								note: null,
							},
						},
						{
							announcementType: "dish_update",
							mealDate: "2026-11-20",
							mealSlot: null,
							vendor: null,
							details: {
								changeType: "addition",
								addedItem: "Onam Payasam",
							},
						},
					],
				});
			}
			return createStructuredResponse({ status: "no_issues", summary: "OK", discrepancies: [] });
		});

		await buildPipeline(annLlm).execute(annJob);

		const anns = await db
			.select()
			.from(messAnnouncements)
			.where(eq(messAnnouncements.messageId, "wamid-golden-ann-1"));
		expect(anns).toHaveLength(2);

		const resolved = await messRepository.getResolvedMeal({
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});
		expect(resolved.meals[0]?.items).toEqual(["Dal Fry", "Jeera Rice", "Onam Payasam"]);
		// Enrollment batch "2024" is normalized to its 4-year graduation cohort "2028".
		expect(resolved.locationDetail?.hostelBatches).toEqual(["2028"]);
		expect(resolved.locationDetail?.collegeBatches).toEqual(["ALL_OTHER_BATCHES"]);
		expect(resolved.mealChanges).toHaveLength(1);
		expect(resolved.mealChanges[0]?.targetVendor).toBeNull();
	});

	it("Noise Fast-Exit: classifies as unsupported, commits rejected audit, and skips Pass 1-3", async () => {
		const job = await enqueueAndClaimJob({
			messageId: "wamid-golden-noise-1",
			senderJid: "919999999999@s.whatsapp.net",
			messageType: "text",
			textBody: "Anyone playing table tennis at 5pm?",
			sentAt: new Date("2026-11-20T09:00:00Z"),
		});

		const { llm, calls } = createMockLlm(async () =>
			createStructuredResponse({
				classification: "unsupported",
				reasoning: "Non-operational student chatter",
			}),
		);

		await buildPipeline(llm).execute(job);

		expect(calls).toHaveLength(1);
		const [inboxRow] = await db
			.select()
			.from(messInbox)
			.where(eq(messInbox.id, "wamid-golden-noise-1"));
		expect(inboxRow?.status).toBe("completed");

		const [audit] = await db
			.select()
			.from(messAudits)
			.where(eq(messAudits.messageId, "wamid-golden-noise-1"));
		expect(audit?.outcome).toBe("rejected");
		expect(await db.select().from(messMeals)).toHaveLength(0);
		expect(await db.select().from(messAnnouncements)).toHaveLength(0);
	});
});
