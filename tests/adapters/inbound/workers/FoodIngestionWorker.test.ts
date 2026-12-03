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
	let sampleJob: MessInboxJob;

	beforeEach(() => {
		vi.useFakeTimers();

		sampleJob = new MessInboxJob({
			id: "msg-123",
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
			enqueueJob: vi.fn(),
			recoverStaleProcessingJobs: vi.fn().mockResolvedValue({ requeued: 0, failed: 0 }),
		};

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
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("polls inbox periodically, claims job, and ignores duplicate starts", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, 1_000, "worker-1");

		worker.start();
		worker.start();

		await vi.advanceTimersByTimeAsync(999);
		expect(inbox.claimNextJob).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(1);
		expect(ingestMessMessage.execute).toHaveBeenCalledTimes(1);
		expect(ingestMessMessage.execute).toHaveBeenCalledWith(sampleJob, expect.any(AbortSignal));

		await vi.advanceTimersByTimeAsync(2_000);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(3);

		await worker.stop();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("aborts the execution AbortSignal with a deadline error when deadlineMs elapses", async () => {
		let capturedSignal: AbortSignal | undefined;
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute).mockImplementation(async (_job, signal) => {
			capturedSignal = signal;
			await new Promise<void>((resolve) => {
				signal?.addEventListener("abort", () => resolve(), { once: true });
			});
		});

		const worker = new FoodIngestionWorker(
			inbox,
			ingestMessMessage,
			logger,
			1_000,
			"worker-1",
			5_000,
		);
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(capturedSignal?.aborted).toBe(false);

		await vi.advanceTimersByTimeAsync(5_000);
		expect(capturedSignal?.aborted).toBe(true);
		expect((capturedSignal?.reason as Error)?.message).toContain("deadline (5000ms) exceeded");
		expect(logger.error).not.toHaveBeenCalled();

		await worker.stop();
	});

	it("isolates unexpected execution failures, logs error, and schedules next poll", async () => {
		const unexpectedError = new Error("Transient database failure");
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute)
			.mockRejectedValueOnce(unexpectedError)
			.mockResolvedValue(undefined);

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, 1_000);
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

		const worker = new FoodIngestionWorker(inbox, ingestMessMessage, logger, 1_000);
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
