import { describe, it, expect, vi, beforeEach } from "vitest";
import { IngestMessMessage } from "../../../src/core/use-cases/IngestMessMessage";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import type { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type { ModalityPreparer } from "../../../src/core/services/ModalityPreparer";
import type { MessPipelinePass0Classify } from "../../../src/core/services/MessPipelinePass0Classify";
import type { MessPipelinePass1Extract } from "../../../src/core/services/MessPipelinePass1Extract";
import type { MessPipelinePass2Verify } from "../../../src/core/services/MessPipelinePass2Verify";
import type { MessPipelinePass3Repair } from "../../../src/core/services/MessPipelinePass3Repair";
import type { MessPipelinePass4Gate } from "../../../src/core/services/MessPipelinePass4Gate";
import type { MessAdmissionCommitterPort } from "../../../src/core/ports/MessAdmissionCommitterPort";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";

function createJob(
	overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {},
): MessInboxJob {
	return new MessInboxJob({
		id: "wamid-test-123",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "text",
		textBody: "Mess update text",
		mediaBuffer: null,
		mediaMimeType: null,
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		...overrides,
	});
}

describe("IngestMessMessage", () => {
	let mockPreparer: ModalityPreparer;
	let mockPass0: MessPipelinePass0Classify;
	let mockPass1: MessPipelinePass1Extract;
	let mockPass2: MessPipelinePass2Verify;
	let mockPass3: MessPipelinePass3Repair;
	let mockPass4: MessPipelinePass4Gate;
	let mockCommitter: MessAdmissionCommitterPort;
	let mockLogger: LoggerPort;
	let mockChildLogger: LoggerPort;

	beforeEach(() => {
		mockPreparer = {
			prepare: vi.fn().mockResolvedValue(undefined),
		} as unknown as ModalityPreparer;

		mockPass0 = {
			execute: vi.fn().mockImplementation(async (ctx: PipelineContext) => {
				ctx.classification = "menu";
			}),
		} as unknown as MessPipelinePass0Classify;

		mockPass1 = {
			execute: vi.fn().mockResolvedValue(undefined),
		} as unknown as MessPipelinePass1Extract;

		mockPass2 = {
			execute: vi.fn().mockImplementation(async (ctx: PipelineContext) => {
				ctx.verificationStatus = "no_issues";
			}),
		} as unknown as MessPipelinePass2Verify;

		mockPass3 = {
			execute: vi.fn().mockResolvedValue(undefined),
		} as unknown as MessPipelinePass3Repair;

		mockPass4 = {
			execute: vi.fn(),
		} as unknown as MessPipelinePass4Gate;

		mockCommitter = {
			commitAdmission: vi.fn().mockResolvedValue(undefined),
			commitRejection: vi.fn().mockResolvedValue(undefined),
			commitTerminalFailure: vi.fn().mockResolvedValue(undefined),
			retryJob: vi.fn().mockResolvedValue(undefined),
		};

		mockChildLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn(),
		};

		mockLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnValue(mockChildLogger),
		};
	});

	function createUseCase(): IngestMessMessage {
		return new IngestMessMessage(
			mockPreparer,
			mockPass0,
			mockPass1,
			mockPass2,
			mockPass3,
			mockPass4,
			mockCommitter,
			mockLogger,
		);
	}

	it("executes happy path menu admission and commits admission", async () => {
		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPreparer.prepare).toHaveBeenCalledTimes(1);
		expect(mockPass0.execute).toHaveBeenCalledTimes(1);
		expect(mockPass1.execute).toHaveBeenCalledTimes(1);
		expect(mockPass2.execute).toHaveBeenCalledTimes(1);
		expect(mockPass3.execute).not.toHaveBeenCalled();
		expect(mockPass4.execute).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitAdmission).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitRejection).not.toHaveBeenCalled();
		expect(mockCommitter.commitTerminalFailure).not.toHaveBeenCalled();
		expect(mockCommitter.retryJob).not.toHaveBeenCalled();
	});

	it("executes happy path announcement admission and commits admission", async () => {
		vi.mocked(mockPass0.execute).mockImplementation(async (ctx: PipelineContext) => {
			ctx.classification = "announcement";
		});

		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPreparer.prepare).toHaveBeenCalledTimes(1);
		expect(mockPass0.execute).toHaveBeenCalledTimes(1);
		expect(mockPass1.execute).toHaveBeenCalledTimes(1);
		expect(mockPass2.execute).toHaveBeenCalledTimes(1);
		expect(mockPass3.execute).not.toHaveBeenCalled();
		expect(mockPass4.execute).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitAdmission).toHaveBeenCalledTimes(1);
	});

	it("fast-exits and commits rejection when Pass 0 classifies as unsupported noise", async () => {
		vi.mocked(mockPass0.execute).mockImplementation(async (ctx: PipelineContext) => {
			ctx.classification = "unsupported";
		});

		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPreparer.prepare).toHaveBeenCalledTimes(1);
		expect(mockPass0.execute).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitRejection).toHaveBeenCalledWith(
			expect.objectContaining({ classification: "unsupported" }),
			"non_operational_noise",
		);
		expect(mockPass1.execute).not.toHaveBeenCalled();
		expect(mockPass2.execute).not.toHaveBeenCalled();
		expect(mockPass3.execute).not.toHaveBeenCalled();
		expect(mockPass4.execute).not.toHaveBeenCalled();
		expect(mockCommitter.commitAdmission).not.toHaveBeenCalled();
	});

	it("triggers Pass 3 repair when Pass 2 status is repair_required", async () => {
		vi.mocked(mockPass2.execute).mockImplementation(async (ctx: PipelineContext) => {
			ctx.verificationStatus = "repair_required";
		});

		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPass2.execute).toHaveBeenCalledTimes(1);
		expect(mockPass3.execute).toHaveBeenCalledTimes(1);
		expect(mockPass4.execute).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitAdmission).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitTerminalFailure).not.toHaveBeenCalled();
	});

	it("aborts without repair when Pass 2 status is unfixable", async () => {
		vi.mocked(mockPass2.execute).mockImplementation(async (ctx: PipelineContext) => {
			ctx.verificationStatus = "unfixable";
			ctx.verificationSummary = "Illegible source image with corrupted dishes";
		});

		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPass2.execute).toHaveBeenCalledTimes(1);
		expect(mockPass3.execute).not.toHaveBeenCalled();
		expect(mockPass4.execute).not.toHaveBeenCalled();
		expect(mockCommitter.commitAdmission).not.toHaveBeenCalled();
		expect(mockCommitter.commitTerminalFailure).toHaveBeenCalledWith(
			expect.objectContaining({ verificationStatus: "unfixable" }),
			"Illegible source image with corrupted dishes",
		);
	});

	it("routes deadline aborts through retry/failure handler so jobs never stay stuck processing", async () => {
		const controller = new AbortController();
		controller.abort(new Error("Food ingestion deadline exceeded"));

		const abortError = new Error("Aborted");
		vi.mocked(mockPreparer.prepare).mockRejectedValueOnce(abortError);

		const useCase = createUseCase();
		const job = createJob({ attemptCount: 1 });

		await useCase.execute(job, controller.signal);

		expect(mockChildLogger.warn).toHaveBeenCalledWith(
			"Pipeline execution timed out / aborted; routing to retry/failure handler",
			abortError,
		);
		expect(mockCommitter.retryJob).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitAdmission).not.toHaveBeenCalled();

		vi.mocked(mockPreparer.prepare).mockRejectedValueOnce(abortError);
		await useCase.execute(createJob({ attemptCount: 3 }), controller.signal);
		expect(mockCommitter.commitTerminalFailure).toHaveBeenCalledWith(
			expect.objectContaining({ verificationSummary: "" }),
			"Aborted",
		);
	});

	it("retries job on transient error when attemptCount < 3", async () => {
		const transientError = new Error("DeepSeek timeout");
		vi.mocked(mockPass1.execute).mockRejectedValue(transientError);

		const useCase = createUseCase();
		const job = createJob({ attemptCount: 1 });

		await useCase.execute(job);

		expect(mockChildLogger.error).toHaveBeenCalledWith(
			"Pipeline execution encountered unexpected error",
			transientError,
		);
		expect(mockCommitter.retryJob).toHaveBeenCalledTimes(1);
		expect(mockCommitter.commitTerminalFailure).not.toHaveBeenCalled();
	});

	it("commits terminal failure on error when attemptCount >= 3", async () => {
		const fatalError = new Error("Database connection permanently failed");
		vi.mocked(mockPass1.execute).mockRejectedValue(fatalError);

		const useCase = createUseCase();
		const job = createJob({ attemptCount: 3 });

		await useCase.execute(job);

		expect(mockChildLogger.error).toHaveBeenCalledWith(
			"Pipeline execution encountered unexpected error",
			fatalError,
		);
		expect(mockCommitter.commitTerminalFailure).toHaveBeenCalledWith(
			expect.objectContaining({ job }),
			"Database connection permanently failed",
		);
		expect(mockCommitter.retryJob).not.toHaveBeenCalled();
	});
});
