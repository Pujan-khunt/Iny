import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FoodIngestionWorker } from "../../../../src/adapters/inbound/workers/FoodIngestionWorker";
import { MessInboxJob } from "../../../../src/core/entities/MessInboxJob";
import type { MessInboxPort } from "../../../../src/core/ports/MessInboxPort";
import type { IngestMessMessage } from "../../../../src/core/use-cases/IngestMessMessage";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";

describe("FoodIngestionWorker", () => {
	let inbox: MessInboxPort;
	let ingestMessMessage: IngestMessMessage;
	let logger: LoggerPort;
	let activeJobs: Map<string, { abortController: AbortController; stage?: string }>;
	let sampleJob: MessInboxJob;

	beforeEach(() => {
		vi.useFakeTimers();

		sampleJob = new MessInboxJob({
			id: "job-1",
			messageId: "msg-123",
			senderJid: "sender@s.whatsapp.net",
			messageType: "text",
			textBody: "Today lunch menu",
			mediaBuffer: null,
			mediaMimeType: null,
			sentAt: new Date("2026-11-20T12:00:00Z"),
			attemptCount: 1,
			status: "processing",
		});

		inbox = {
			claimNextJob: vi.fn().mockResolvedValue(null),
			markProcessing: vi.fn(),
			markCompleted: vi.fn(),
			markFailed: vi.fn(),
			requeueJob: vi.fn(),
			enqueueJob: vi.fn(),
			softDeleteByMessageId: vi.fn(),
			getJobByMessageId: vi.fn(),
		} as unknown as MessInboxPort;

		ingestMessMessage = {
			execute: vi.fn().mockResolvedValue(undefined),
		} as unknown as IngestMessMessage;

		logger = {
			error: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			debug: vi.fn(),
			fatal: vi.fn(),
		} as unknown as LoggerPort;

		activeJobs = new Map();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("polls inbox periodically, claims job with workerId, and ignores duplicate starts", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		const worker = new FoodIngestionWorker(
			inbox,
			ingestMessMessage,
			logger,
			activeJobs,
			1_000,
			"worker-1",
		);

		worker.start();
		worker.start();

		await vi.advanceTimersByTimeAsync(999);
		expect(inbox.claimNextJob).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(1);
		expect(inbox.claimNextJob).toHaveBeenCalledWith("worker-1");
		expect(ingestMessMessage.execute).toHaveBeenCalledTimes(1);
		expect(ingestMessMessage.execute).toHaveBeenCalledWith(sampleJob, expect.any(AbortSignal));

		await vi.advanceTimersByTimeAsync(2_000);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(3);

		await worker.stop();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("registers active job during execution and deletes entry on completion", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		let finishExecution!: () => void;
		vi.mocked(ingestMessMessage.execute).mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					finishExecution = resolve;
				}),
		);

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, activeJobs, 1_000);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(activeJobs.has("msg-123")).toBe(true);
		expect(activeJobs.get("msg-123")?.abortController).toBeInstanceOf(AbortController);

		finishExecution();
		await vi.advanceTimersByTimeAsync(0);

		expect(activeJobs.has("msg-123")).toBe(false);
		await worker.stop();
	});

	it("yields cleanly without logging error when AbortSignal is aborted mid-flight", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute).mockImplementation(async (_job, _signal) => {
			const active = activeJobs.get("msg-123");
			active?.abortController.abort();
			const abortError = new Error("Aborted");
			abortError.name = "AbortError";
			throw abortError;
		});

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, activeJobs, 1_000);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);

		expect(logger.error).not.toHaveBeenCalled();
		expect(activeJobs.has("msg-123")).toBe(false);

		await worker.stop();
	});

	it("yields cleanly when execution deadline triggers controller abort", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute).mockImplementation(async (_job, signal) => {
			await new Promise<void>((resolve) => {
				signal?.addEventListener("abort", () => resolve(), { once: true });
			});
			const abortError = new Error("Deadline reached");
			abortError.name = "AbortError";
			throw abortError;
		});

		const worker = new FoodIngestionWorker(
			inbox,
			ingestMessMessage,
			logger,
			activeJobs,
			1_000,
			"worker-1",
			5_000,
		);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(activeJobs.has("msg-123")).toBe(true);

		await vi.advanceTimersByTimeAsync(5_000);
		expect(logger.error).not.toHaveBeenCalled();
		expect(activeJobs.has("msg-123")).toBe(false);

		await worker.stop();
	});

	it("isolates unexpected execution failures, logs error, and schedules next poll", async () => {
		const unexpectedError = new Error("Transient database failure");
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute)
			.mockRejectedValueOnce(unexpectedError)
			.mockResolvedValue(undefined);

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, activeJobs, 1_000);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(logger.error).toHaveBeenCalledWith(
			"Food ingestion worker execution failed",
			unexpectedError,
		);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(ingestMessMessage.execute).toHaveBeenCalledTimes(2);

		await worker.stop();
	});

	it("graceful shutdown: cancels scheduled timer, waits for in-flight active promise, and prevents new claims", async () => {
		let finishExecution!: () => void;
		let executedCount = 0;
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute).mockImplementation(async () => {
			executedCount++;
			await new Promise<void>((resolve) => {
				finishExecution = resolve;
			});
		});

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, activeJobs, 1_000);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(executedCount).toBe(1);

		let stopped = false;
		const stopPromise = worker.stop().then(() => {
			stopped = true;
		});

		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);

		finishExecution();
		await stopPromise;
		expect(stopped).toBe(true);

		worker.start();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(executedCount).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
