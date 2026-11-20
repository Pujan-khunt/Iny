import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	HandleInboundMessNotice,
	type ActiveJobEntry,
} from "../../../src/core/use-cases/HandleInboundMessNotice";
import type { MessInboxPort, EnqueueMessJobParams } from "../../../src/core/ports/MessInboxPort";
import type { MessMealRepositoryPort } from "../../../src/core/ports/MessMealRepositoryPort";
import type { MessAnnouncementRepositoryPort } from "../../../src/core/ports/MessAnnouncementRepositoryPort";
import type { MessAuditRepositoryPort } from "../../../src/core/ports/MessAuditRepositoryPort";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";

describe("HandleInboundMessNotice", () => {
	let inbox: MessInboxPort;
	let meals: MessMealRepositoryPort;
	let announcements: MessAnnouncementRepositoryPort;
	let audits: MessAuditRepositoryPort;
	let activeJobs: Map<string, ActiveJobEntry>;
	let logger: LoggerPort;
	let handler: HandleInboundMessNotice;

	const samplePayload: EnqueueMessJobParams = {
		messageId: "msg-123",
		senderJid: "sender@s.whatsapp.net",
		messageType: "text",
		textBody: "Today's lunch menu",
		sentAt: new Date("2026-11-20T12:00:00Z"),
	};

	beforeEach(() => {
		inbox = {
			claimNextJob: vi.fn(),
			markProcessing: vi.fn(),
			markCompleted: vi.fn(),
			markFailed: vi.fn(),
			requeueJob: vi.fn(),
			enqueueJob: vi.fn().mockResolvedValue("job-1"),
			softDeleteByMessageId: vi.fn().mockResolvedValue(undefined),
			getJobByMessageId: vi.fn(),
		};
		meals = {
			rollbackRevokedMeals: vi.fn().mockResolvedValue(1),
			getResolvedMeal: vi.fn(),
			getActiveMealsForDate: vi.fn(),
		};
		announcements = {
			getActiveAnnouncementsForDate: vi.fn(),
			softDeleteByMessageId: vi.fn().mockResolvedValue(1),
			getAnnouncementByMessageId: vi.fn(),
		};
		audits = {
			createAudit: vi.fn(),
			getLatestAuditByMessageId: vi.fn(),
			getAuditSteps: vi.fn(),
		};
		activeJobs = new Map<string, ActiveJobEntry>();
		logger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};

		handler = new HandleInboundMessNotice(inbox, meals, announcements, audits, activeJobs, logger);
	});

	it("enqueues new job, logs, and returns messageId on onNewMessage", async () => {
		const result = await handler.onNewMessage(samplePayload);

		expect(inbox.enqueueJob).toHaveBeenCalledWith(samplePayload);
		expect(logger.info).toHaveBeenCalledWith(
			expect.stringContaining("Enqueuing new mess job"),
			expect.objectContaining({ messageId: "msg-123" }),
		);
		expect(result).toBe("msg-123");
	});

	it("re-enqueues job without aborting on onMessageEdit when not in-flight", async () => {
		await handler.onMessageEdit(samplePayload);

		expect(inbox.enqueueJob).toHaveBeenCalledWith(samplePayload);
		expect(logger.info).toHaveBeenCalledWith(
			expect.stringContaining("Re-enqueuing edited mess job"),
			expect.objectContaining({ messageId: "msg-123" }),
		);
	});

	it("aborts active controller, removes from activeJobs, and re-enqueues on onMessageEdit when in-flight", async () => {
		const abortController = new AbortController();
		const abortSpy = vi.spyOn(abortController, "abort");
		activeJobs.set("msg-123", { abortController, stage: "extract" });

		await handler.onMessageEdit(samplePayload);

		expect(abortSpy).toHaveBeenCalledTimes(1);
		expect(activeJobs.has("msg-123")).toBe(false);
		expect(inbox.enqueueJob).toHaveBeenCalledWith(samplePayload);
	});

	it("soft deletes inbox job and announcements, and rolls back meals on onMessageRevoke when not in-flight", async () => {
		await handler.onMessageRevoke("msg-123");

		expect(inbox.softDeleteByMessageId).toHaveBeenCalledWith("msg-123");
		expect(meals.rollbackRevokedMeals).toHaveBeenCalledWith("msg-123");
		expect(announcements.softDeleteByMessageId).toHaveBeenCalledWith("msg-123");
	});

	it("aborts active controller, removes from activeJobs, and completes rollbacks on onMessageRevoke when in-flight", async () => {
		const abortController = new AbortController();
		const abortSpy = vi.spyOn(abortController, "abort");
		activeJobs.set("msg-123", { abortController, stage: "classify" });

		await handler.onMessageRevoke("msg-123");

		expect(abortSpy).toHaveBeenCalledTimes(1);
		expect(activeJobs.has("msg-123")).toBe(false);
		expect(inbox.softDeleteByMessageId).toHaveBeenCalledWith("msg-123");
		expect(meals.rollbackRevokedMeals).toHaveBeenCalledWith("msg-123");
		expect(announcements.softDeleteByMessageId).toHaveBeenCalledWith("msg-123");
	});
});
