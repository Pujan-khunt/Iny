import { describe, it, expect } from "vitest";
import * as MessInboxPortMod from "../../../src/core/ports/MessInboxPort";
import * as MessMealRepositoryPortMod from "../../../src/core/ports/MessMealRepositoryPort";
import * as MessAnnouncementRepositoryPortMod from "../../../src/core/ports/MessAnnouncementRepositoryPort";
import * as MessAdmissionCommitterPortMod from "../../../src/core/ports/MessAdmissionCommitterPort";
import * as MessAuditRepositoryPortMod from "../../../src/core/ports/MessAuditRepositoryPort";
import * as PromptRegistryPortMod from "../../../src/core/ports/PromptRegistryPort";
import * as UserIdentityPortMod from "../../../src/core/ports/UserIdentityPort";
import * as LLMPortMod from "../../../src/core/ports/LLMPort";

import type { MessInboxPort, EnqueueMessJobParams } from "../../../src/core/ports/MessInboxPort";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import type {
	MessMealRepositoryPort,
	ResolvedMealQuery,
} from "../../../src/core/ports/MessMealRepositoryPort";
import { MessMealEntity } from "../../../src/core/entities/MessMealEntity";
import type { MessAnnouncementRepositoryPort } from "../../../src/core/ports/MessAnnouncementRepositoryPort";
import { MessAnnouncementEntity } from "../../../src/core/entities/MessAnnouncementEntity";
import type { MessAdmissionCommitterPort } from "../../../src/core/ports/MessAdmissionCommitterPort";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type {
	MessAuditRepositoryPort,
	CreateAuditRecordParams,
	CreateAuditStepParams,
	MessAuditRecord,
	MessAuditStepRecord,
} from "../../../src/core/ports/MessAuditRepositoryPort";
import type {
	PromptRegistryPort,
	PromptRecord,
	RegisterPromptResult,
} from "../../../src/core/ports/PromptRegistryPort";
import type {
	UserIdentityPort,
	UserPreferences,
	ResolveAndEnrollParams,
} from "../../../src/core/ports/UserIdentityPort";
import type {
	LLMPort,
	GenerateStructuredResponseOptions,
	StructuredLLMResponse,
	GenerateResponseOptions,
	LLMResponse,
} from "../../../src/core/ports/LLMPort";
import type { ToolDefinition } from "../../../src/core/ports/ToolRegistryPort";
import { Message } from "../../../src/core/entities/Message";

describe("Core Outbound Ports Contract", () => {
	it("verifies all port modules exist", () => {
		expect(MessInboxPortMod).toBeDefined();
		expect(MessMealRepositoryPortMod).toBeDefined();
		expect(MessAnnouncementRepositoryPortMod).toBeDefined();
		expect(MessAdmissionCommitterPortMod).toBeDefined();
		expect(MessAuditRepositoryPortMod).toBeDefined();
		expect(PromptRegistryPortMod).toBeDefined();
		expect(UserIdentityPortMod).toBeDefined();
		expect(LLMPortMod).toBeDefined();
	});

	it("MessInboxPort contract can be satisfied by a conforming mock", async () => {
		const dummyJob = new MessInboxJob({
			id: "msg_001",
			messageId: "msg_001",
			senderJid: "admin@s.whatsapp.net",
			messageType: "text",
			textBody: "Lunch is delayed",
			mediaBuffer: null,
			mediaMimeType: null,
			sentAt: new Date("2026-11-20T12:00:00Z"),
			attemptCount: 1,
			status: "queued",
		});

		class MockMessInbox implements MessInboxPort {
			async claimNextJob(_workerId: string): Promise<MessInboxJob | null> {
				return dummyJob;
			}
			async markProcessing(_jobId: string | number): Promise<boolean> {
				return true;
			}
			async markCompleted(_jobId: string | number): Promise<void> {}
			async markFailed(_jobId: string | number, _errorMessage: string): Promise<void> {}
			async requeueJob(_jobId: string | number, _attemptCount: number): Promise<void> {}
			async enqueueJob(_job: EnqueueMessJobParams): Promise<string> {
				return "msg_new";
			}
			async softDeleteByMessageId(_messageId: string): Promise<void> {}
			async getJobByMessageId(_messageId: string): Promise<MessInboxJob | null> {
				return dummyJob;
			}
		}

		const inbox: MessInboxPort = new MockMessInbox();
		const claimed = await inbox.claimNextJob("worker_1");
		expect(claimed).toBe(dummyJob);
		expect(await inbox.markProcessing("msg_001")).toBe(true);
		expect(
			await inbox.enqueueJob({
				messageId: "msg_new",
				senderJid: "user@s.whatsapp.net",
				messageType: "text",
				sentAt: new Date(),
			}),
		).toBe("msg_new");
		expect(await inbox.getJobByMessageId("msg_001")).toBe(dummyJob);
	});

	it("MessMealRepositoryPort contract can be satisfied by a conforming mock", async () => {
		const dummyMeal = new MessMealEntity({
			id: 10,
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Dal", "Rice", "Paneer"],
			sourceMessageId: "msg_meal_1",
		});

		class MockMealRepo implements MessMealRepositoryPort {
			async rollbackRevokedMeals(_targetMessageId: string, _maxDepth?: number): Promise<number> {
				return 2;
			}
			async getResolvedMeal(_query: ResolvedMealQuery): Promise<MessMealEntity | null> {
				return dummyMeal;
			}
			async getActiveMealsForDate(_mealDate: string): Promise<MessMealEntity[]> {
				return [dummyMeal];
			}
		}

		const repo: MessMealRepositoryPort = new MockMealRepo();
		expect(await repo.rollbackRevokedMeals("msg_meal_1", 3)).toBe(2);
		expect(await repo.getResolvedMeal({ mealDate: "2026-11-20" })).toBe(dummyMeal);
		expect(await repo.getActiveMealsForDate("2026-11-20")).toEqual([dummyMeal]);
	});

	it("MessAnnouncementRepositoryPort contract can be satisfied by a conforming mock", async () => {
		const dummyAnnouncement = new MessAnnouncementEntity({
			id: 5,
			announcementType: "timing_adjustment",
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			details: { opensAt: "13:00", closesAt: "14:30" },
			sourceMessageId: "msg_ann_1",
		});

		class MockAnnouncementRepo implements MessAnnouncementRepositoryPort {
			async getActiveAnnouncementsForDate(_mealDate: string): Promise<MessAnnouncementEntity[]> {
				return [dummyAnnouncement];
			}
			async softDeleteByMessageId(_messageId: string): Promise<number> {
				return 1;
			}
			async getAnnouncementByMessageId(_messageId: string): Promise<MessAnnouncementEntity[]> {
				return [dummyAnnouncement];
			}
		}

		const repo: MessAnnouncementRepositoryPort = new MockAnnouncementRepo();
		expect(await repo.getActiveAnnouncementsForDate("2026-11-20")).toEqual([dummyAnnouncement]);
		expect(await repo.softDeleteByMessageId("msg_ann_1")).toBe(1);
		expect(await repo.getAnnouncementByMessageId("msg_ann_1")).toEqual([dummyAnnouncement]);
	});

	it("MessAdmissionCommitterPort contract can be satisfied by a conforming mock", async () => {
		const dummyJob = new MessInboxJob({
			id: "msg_ctx",
			messageId: "msg_ctx",
			senderJid: "admin@s.whatsapp.net",
			messageType: "text",
			textBody: "Notice",
			mediaBuffer: null,
			mediaMimeType: null,
			sentAt: new Date(),
			attemptCount: 1,
			status: "processing",
		});
		const ctx = new PipelineContext(dummyJob);

		const calls: string[] = [];
		class MockCommitter implements MessAdmissionCommitterPort {
			async commitAdmission(_c: PipelineContext): Promise<void> {
				calls.push("admission");
			}
			async commitRejection(_c: PipelineContext, _reason: string): Promise<void> {
				calls.push("rejection");
			}
			async commitTerminalFailure(_c: PipelineContext, _errorReason: string): Promise<void> {
				calls.push("failure");
			}
			async retryJob(_c: PipelineContext): Promise<void> {
				calls.push("retry");
			}
		}

		const committer: MessAdmissionCommitterPort = new MockCommitter();
		await committer.commitAdmission(ctx);
		await committer.commitRejection(ctx, "noise");
		await committer.commitTerminalFailure(ctx, "corrupt");
		await committer.retryJob(ctx);

		expect(calls).toEqual(["admission", "rejection", "failure", "retry"]);
	});

	it("MessAuditRepositoryPort contract can be satisfied by a conforming mock", async () => {
		const auditRecord: MessAuditRecord = {
			id: 99,
			inboxId: "msg_audit",
			messageId: "msg_audit",
			outcome: "accepted",
			classification: "menu",
			terminalPhase: "gate",
			inputText: "Weekly Menu",
			startedAt: new Date("2026-11-20T10:00:00Z"),
			processedAt: new Date("2026-11-20T10:00:02Z"),
			totalDurationMs: 2000,
			totalCostUsd: "0.00120000",
		};

		const stepRecord: MessAuditStepRecord = {
			id: 101,
			auditId: 99,
			stepNumber: 1,
			stepName: "classify",
			promptVersionId: 1,
			model: "deepseek-flash",
			startedAt: new Date("2026-11-20T10:00:00Z"),
			finishedAt: new Date("2026-11-20T10:00:01Z"),
			durationMs: 1000,
			cachedPromptTokens: 100,
			uncachedPromptTokens: 50,
			reasoningTokens: 20,
			outputTokens: 30,
			totalTokens: 200,
			costUsd: "0.00050000",
			finishReason: "stop",
			responseContent: '{"classification":"menu"}',
		};

		class MockAuditRepo implements MessAuditRepositoryPort {
			async createAudit(
				_audit: CreateAuditRecordParams,
				_steps?: CreateAuditStepParams[],
			): Promise<{ id: number }> {
				return { id: 99 };
			}
			async getLatestAuditByMessageId(_messageId: string): Promise<MessAuditRecord | null> {
				return auditRecord;
			}
			async getAuditSteps(_auditId: number): Promise<MessAuditStepRecord[]> {
				return [stepRecord];
			}
		}

		const repo: MessAuditRepositoryPort = new MockAuditRepo();
		const created = await repo.createAudit({
			inboxId: "msg_audit",
			messageId: "msg_audit",
			outcome: "accepted",
			classification: "menu",
			terminalPhase: "gate",
			inputText: "Weekly Menu",
			startedAt: new Date(),
			totalDurationMs: 2000,
			totalCostUsd: 0.0012,
		});
		expect(created.id).toBe(99);
		expect(await repo.getLatestAuditByMessageId("msg_audit")).toEqual(auditRecord);
		expect(await repo.getAuditSteps(99)).toEqual([stepRecord]);
	});

	it("PromptRegistryPort contract can be satisfied by a conforming mock", async () => {
		const promptData: PromptRecord = {
			id: 7,
			subsystem: "food_ingestion",
			name: "classify",
			promptText: "You are Iny Classifier",
			version: 1,
			sha256: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
		};

		class MockPromptRegistry implements PromptRegistryPort {
			async getPrompt(
				_subsystem: string,
				_name: string,
			): Promise<{ id: number; promptText: string; version: number; sha256: string }> {
				return promptData;
			}
			async registerPrompt(
				_subsystem: string,
				_name: string,
				_promptText: string,
				_changelog?: string | string[],
			): Promise<RegisterPromptResult> {
				return { id: 7, version: 1 };
			}
		}

		const reg: PromptRegistryPort = new MockPromptRegistry();
		expect(await reg.getPrompt("food_ingestion", "classify")).toEqual(promptData);
		const result: RegisterPromptResult = await reg.registerPrompt(
			"food_ingestion",
			"classify",
			"text",
			["initial"],
		);
		expect(result).toEqual({
			id: 7,
			version: 1,
		});
	});

	it("UserIdentityPort contract can be satisfied by a conforming mock", async () => {
		const prefs: UserPreferences = {
			batch: "2028",
			vendor: "cheftalk_regular",
			name: "Student",
		};

		class MockUserIdentity implements UserIdentityPort {
			async resolveAndEnrollUser(_params: ResolveAndEnrollParams): Promise<{
				id: number;
				status: "active" | "blocked";
			}> {
				return { id: 15, status: "active" };
			}
			async getUserPreferences(_userId: number): Promise<UserPreferences> {
				return prefs;
			}
			async setUserPreferences(
				_userId: number,
				updates: Partial<UserPreferences>,
			): Promise<UserPreferences> {
				return { ...prefs, ...updates };
			}
		}

		const idPort: UserIdentityPort = new MockUserIdentity();
		const enrolled = await idPort.resolveAndEnrollUser({
			lidJid: "student@lid",
		});
		expect(enrolled).toEqual({ id: 15, status: "active" });
		expect(await idPort.getUserPreferences(15)).toEqual(prefs);
		const updated = await idPort.setUserPreferences(15, { vendor: "tcb" });
		expect(updated.vendor).toBe("tcb");
	});

	it("LLMPort contract supports structured response and abort signals", async () => {
		const mockStructured: StructuredLLMResponse<{ answer: string }> = {
			rawContent: '{"answer":"ok"}',
			data: { answer: "ok" },
			usage: {
				cachedPromptTokens: 200,
				uncachedPromptTokens: 50,
				completionTokens: 25,
				reasoningTokens: 10,
			},
			finishReason: "stop",
		};

		class MockLLM implements LLMPort {
			async generateResponse(
				_systemPrompt: string,
				_messages: Message[],
				_tools: ToolDefinition[],
				_options?: GenerateResponseOptions,
			): Promise<LLMResponse> {
				return { type: "text", content: "hello" };
			}
			async generateStructuredResponse<T = unknown>(
				_systemPrompt: string,
				_prompt: string,
				options?: GenerateStructuredResponseOptions,
			): Promise<StructuredLLMResponse<T>> {
				if (options?.signal?.aborted) {
					throw new Error("Aborted");
				}
				return mockStructured as StructuredLLMResponse<T>;
			}
		}

		const llm: LLMPort = new MockLLM();
		const standard = await llm.generateResponse("sys", [], []);
		expect(standard.type).toBe("text");

		const controller = new AbortController();
		const structured = await llm.generateStructuredResponse!("sys", "prompt", {
			signal: controller.signal,
		});
		expect(structured.data).toEqual({ answer: "ok" });
		expect(structured.usage.cachedPromptTokens).toBe(200);

		controller.abort();
		await expect(
			llm.generateStructuredResponse!("sys", "prompt", {
				signal: controller.signal,
			}),
		).rejects.toThrow("Aborted");
	});
});
