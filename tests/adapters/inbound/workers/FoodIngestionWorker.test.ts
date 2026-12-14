import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FoodIngestionWorker } from "../../../../src/adapters/inbound/workers/FoodIngestionWorker";
import type { MessInboxJob } from "../../../../src/core/entities/MessInboxJob";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import type { MessInboxPort } from "../../../../src/core/ports/MessInboxPort";
import type { IngestMessMessage } from "../../../../src/core/use-cases/IngestMessMessage";

describe("FoodIngestionWorker", () => {
	let inbox: MessInboxPort;
	let ingestMessMessage: IngestMessMessage;
	let logger: LoggerPort;
	let sampleJob: MessInboxJob;

	beforeEach(() => {
		vi.useFakeTimers();

		sampleJob = {
			id: "msg-123",
			messageType: "text",
			textBody: "Today lunch menu",
			sentAt: new Date("2026-11-20T12:00:00Z"),
			attemptCount: 1,
		};

		inbox = {
			claimNextJob: vi.fn().mockResolvedValue(null),
			addJob: vi.fn(),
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
			child: vi.fn(),
		} as unknown as LoggerPort;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("polls inbox periodically, skips execute when idle, claims job, and ignores duplicate starts", async () => {
		vi.mocked(inbox.claimNextJob).mockResolvedValueOnce(null).mockResolvedValue(sampleJob);
		const worker = new FoodIngestionWorker({
			inbox,
			ingestMessMessage,
			logger,
			pollIntervalMs: 1_000,
			workerId: "worker-1",
		});

		worker.start();
		worker.start();

		await vi.advanceTimersByTimeAsync(999);
		expect(inbox.claimNextJob).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(1);
		expect(ingestMessMessage.execute).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(inbox.claimNextJob).toHaveBeenCalledTimes(2);
		expect(ingestMessMessage.execute).toHaveBeenCalledTimes(1);
		expect(ingestMessMessage.execute).toHaveBeenCalledWith(sampleJob, expect.any(AbortSignal));

		await vi.advanceTimersByTimeAsync(1_000);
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

		const worker = new FoodIngestionWorker({
			inbox,
			ingestMessMessage,
			logger,
			pollIntervalMs: 1_000,
			workerId: "worker-1",
			deadlineMs: 5_000,
		});
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(capturedSignal?.aborted).toBe(false);

		await vi.advanceTimersByTimeAsync(5_000);
		expect(capturedSignal?.aborted).toBe(true);
		expect((capturedSignal?.reason as Error)?.message).toContain("deadline (5000ms) exceeded");
		expect(logger.error).not.toHaveBeenCalled();

		await worker.stop();
	});

	it("isolates claimNextJob and execute failures with workerId/jobId context and schedules next poll", async () => {
		const claimError = new Error("Inbox query failed");
		const executeError = new Error("Transient database failure");
		vi.mocked(inbox.claimNextJob).mockRejectedValueOnce(claimError).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute)
			.mockRejectedValueOnce(executeError)
			.mockResolvedValue(undefined);

		const worker = new FoodIngestionWorker({
			inbox,
			ingestMessMessage,
			logger,
			workerId: "worker-9",
		});
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(logger.error).toHaveBeenCalledWith("Food ingestion worker execution failed", {
			error: claimError,
			workerId: "worker-9",
		});

		await vi.advanceTimersByTimeAsync(1_000);
		expect(logger.error).toHaveBeenCalledWith("Food ingestion worker execution failed", {
			error: executeError,
			workerId: "worker-9",
			jobId: "msg-123",
		});

		await vi.advanceTimersByTimeAsync(1_000);
		expect(ingestMessMessage.execute).toHaveBeenCalledTimes(2);

		await worker.stop();
	});

	it("graceful shutdown: cancels scheduled timer, drains active run, and handles concurrent/post-stop calls", async () => {
		let finishExecution!: () => void;
		let executedCount = 0;
		vi.mocked(inbox.claimNextJob).mockResolvedValue(sampleJob);
		vi.mocked(ingestMessMessage.execute).mockImplementation(async () => {
			executedCount++;
			await new Promise<void>((resolve) => {
				finishExecution = resolve;
			});
		});

		const worker = new FoodIngestionWorker({ inbox, ingestMessMessage, logger });
		worker.start();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(executedCount).toBe(1);

		let stopped = false;
		const stopPromise1 = worker.stop().then(() => {
			stopped = true;
		});
		const stopPromise2 = worker.stop();

		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);

		finishExecution();
		await Promise.all([stopPromise1, stopPromise2]);
		expect(stopped).toBe(true);
		expect(logger.info).toHaveBeenCalledWith("Food ingestion worker stopping", {
			workerId: "worker-1",
		});
		expect(logger.info).toHaveBeenCalledWith("Food ingestion worker stopped", {
			workerId: "worker-1",
		});
		expect(
			vi.mocked(logger.info).mock.calls.filter(([msg]) => msg === "Food ingestion worker stopped"),
		).toHaveLength(1);

		await worker.stop();
		worker.start();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(executedCount).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ignores start after stop is called while idle without logging spurious stopping/stopped", async () => {
		const worker = new FoodIngestionWorker({ inbox, ingestMessMessage, logger });

		await worker.stop();
		worker.start();
		await vi.advanceTimersByTimeAsync(5_000);

		expect(inbox.claimNextJob).not.toHaveBeenCalled();
		expect(logger.info).not.toHaveBeenCalled();
	});
});
