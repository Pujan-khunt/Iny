import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessInboxJob, TextMessInboxJob } from "../../../src/core/entities/MessInboxJob";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";
import type { MessIngestionRepositoryPort } from "../../../src/core/ports/MessIngestionRepositoryPort";
import type { ExtractedPayload } from "../../../src/core/services/mess-ingestion/MessExtraction";
import type { MessPipelinePass0Classify } from "../../../src/core/services/mess-ingestion/MessPipelinePass0Classify";
import type { MessPipelinePass1Extract } from "../../../src/core/services/mess-ingestion/MessPipelinePass1Extract";
import type { MessPipelinePass2Verify } from "../../../src/core/services/mess-ingestion/MessPipelinePass2Verify";
import type { MessPipelinePass3Repair } from "../../../src/core/services/mess-ingestion/MessPipelinePass3Repair";
import type {
	MessPipelinePass4Gate,
	ValidatedPayload,
} from "../../../src/core/services/mess-ingestion/MessPipelinePass4Gate";
import type {
	ModalityPreparer,
	PreparedMedia,
} from "../../../src/core/services/mess-ingestion/ModalityPreparer";
import { IngestMessMessage } from "../../../src/core/use-cases/IngestMessMessage";

function createJob(overrides: Partial<TextMessInboxJob> = {}): MessInboxJob {
	return {
		id: "wamid-test-123",
		messageType: "text",
		textBody: "Mess update text",
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		...overrides,
	};
}

const SAMPLE_MEDIA: PreparedMedia = {
	textBody: "Mess update text",
	rasterizedPages: [],
	extractedDocument: null,
};

const SAMPLE_MENU_EXTRACTED: ExtractedPayload = {
	kind: "menu",
	data: {
		vendor: "cheftalk_regular",
		slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Rice"] }],
	},
};

const SAMPLE_MENU_VALIDATED: ValidatedPayload = {
	kind: "menu",
	meals: [
		{
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Dal", "Rice"],
		},
	],
};

const SAMPLE_ANN_EXTRACTED: ExtractedPayload = {
	kind: "announcement",
	data: [
		{
			announcementType: "dish_update",
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: null,
			details: { changeType: "addition", addedItem: "Payasam" },
		},
	],
};

const SAMPLE_ANN_VALIDATED: ValidatedPayload = {
	kind: "announcement",
	announcements: [
		{
			announcementType: "dish_update",
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: null,
			details: { changeType: "addition", addedItem: "Payasam" },
		},
	],
};

describe("IngestMessMessage", () => {
	let mockPreparer: ModalityPreparer;
	let mockPass0: MessPipelinePass0Classify;
	let mockPass1: MessPipelinePass1Extract;
	let mockPass2: MessPipelinePass2Verify;
	let mockPass3: MessPipelinePass3Repair;
	let mockPass4: MessPipelinePass4Gate;
	let mockRepository: MessIngestionRepositoryPort;
	let mockLogger: LoggerPort;
	let mockChildLogger: LoggerPort;

	beforeEach(() => {
		mockPreparer = {
			prepare: vi.fn().mockResolvedValue(SAMPLE_MEDIA),
		} as unknown as ModalityPreparer;

		mockPass0 = {
			classify: vi.fn().mockResolvedValue("menu"),
		} as unknown as MessPipelinePass0Classify;

		mockPass1 = {
			extract: vi.fn().mockResolvedValue(SAMPLE_MENU_EXTRACTED),
		} as unknown as MessPipelinePass1Extract;

		mockPass2 = {
			verify: vi.fn().mockResolvedValue({
				status: "no_issues",
				summary: "OK",
				discrepancies: [],
			}),
		} as unknown as MessPipelinePass2Verify;

		mockPass3 = {
			repair: vi.fn().mockResolvedValue(SAMPLE_MENU_EXTRACTED),
		} as unknown as MessPipelinePass3Repair;

		mockPass4 = {
			validate: vi.fn().mockReturnValue(SAMPLE_MENU_VALIDATED),
		} as unknown as MessPipelinePass4Gate;

		mockRepository = {
			recordOutcome: vi.fn().mockResolvedValue(undefined),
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
			mockRepository,
			mockLogger,
		);
	}

	it("executes happy path menu admission and records accepted_menu outcome", async () => {
		const useCase = createUseCase();
		const job = createJob();

		await useCase.execute(job);

		expect(mockPreparer.prepare).toHaveBeenCalledWith(job, undefined);
		expect(mockPass0.classify).toHaveBeenCalledTimes(1);
		expect(mockPass1.extract).toHaveBeenCalledWith(
			job.sentAt,
			SAMPLE_MEDIA,
			"menu",
			expect.any(Object),
			undefined,
		);
		expect(mockPass2.verify).toHaveBeenCalledTimes(1);
		expect(mockPass3.repair).not.toHaveBeenCalled();
		expect(mockPass4.validate).toHaveBeenCalledWith(job.sentAt, SAMPLE_MENU_EXTRACTED);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "accepted_menu",
				messageId: "wamid-test-123",
				meals: SAMPLE_MENU_VALIDATED.meals,
			}),
		);
	});

	it("executes happy path announcement admission and records accepted_announcements outcome", async () => {
		vi.mocked(mockPass0.classify).mockResolvedValue("announcement");
		vi.mocked(mockPass1.extract).mockResolvedValue(SAMPLE_ANN_EXTRACTED);
		vi.mocked(mockPass4.validate).mockReturnValue(SAMPLE_ANN_VALIDATED);

		await createUseCase().execute(createJob());

		expect(mockPass3.repair).not.toHaveBeenCalled();
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "accepted_announcements",
				messageId: "wamid-test-123",
				announcements: SAMPLE_ANN_VALIDATED.announcements,
			}),
		);
	});

	it("fast-exits and records rejected outcome when Pass 0 classifies as unsupported noise", async () => {
		vi.mocked(mockPass0.classify).mockResolvedValue("unsupported");

		await createUseCase().execute(createJob());

		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "rejected",
				messageId: "wamid-test-123",
				reason: "non_operational_noise",
				audit: expect.objectContaining({ classification: "unsupported" }),
			}),
		);
		expect(mockPass1.extract).not.toHaveBeenCalled();
		expect(mockPass2.verify).not.toHaveBeenCalled();
		expect(mockPass3.repair).not.toHaveBeenCalled();
		expect(mockPass4.validate).not.toHaveBeenCalled();
	});

	it("triggers Pass 3 repair when Pass 2 status is repair_required and passes repaired draft to Pass 4", async () => {
		const discrepancies = [
			{ field: "slots[0].items", issueType: "omission" as const, observation: "Missing Tea" },
		];
		const repairedPayload: ExtractedPayload = {
			kind: "menu",
			data: {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Rice", "Tea"] }],
			},
		};
		vi.mocked(mockPass2.verify).mockResolvedValue({
			status: "repair_required",
			summary: "Missing Tea",
			discrepancies,
		});
		vi.mocked(mockPass3.repair).mockResolvedValue(repairedPayload);

		const job = createJob();
		await createUseCase().execute(job);

		expect(mockPass3.repair).toHaveBeenCalledWith(
			job.sentAt,
			SAMPLE_MEDIA,
			SAMPLE_MENU_EXTRACTED,
			discrepancies,
			expect.any(Object),
			undefined,
		);
		expect(mockPass4.validate).toHaveBeenCalledWith(job.sentAt, repairedPayload);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "accepted_menu" }),
		);
	});

	it("aborts without repair when Pass 2 status is unfixable", async () => {
		vi.mocked(mockPass2.verify).mockResolvedValue({
			status: "unfixable",
			summary: "Illegible source image with corrupted dishes",
			discrepancies: [],
		});

		await createUseCase().execute(createJob());

		expect(mockPass3.repair).not.toHaveBeenCalled();
		expect(mockPass4.validate).not.toHaveBeenCalled();
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "failed",
				messageId: "wamid-test-123",
				terminalPhase: "verify",
				errorReason: "Illegible source image with corrupted dishes",
			}),
		);
	});

	it("routes deadline aborts through retry/failure handler with accurate terminalPhase", async () => {
		const controller = new AbortController();
		controller.abort(new Error("Food ingestion deadline exceeded"));

		const abortError = new Error("Aborted");
		vi.mocked(mockPreparer.prepare).mockRejectedValueOnce(abortError);

		const useCase = createUseCase();
		await useCase.execute(createJob({ attemptCount: 1 }), controller.signal);

		expect(mockChildLogger.warn).toHaveBeenCalledWith(
			"Pipeline execution timed out / aborted; routing to retry/failure handler",
			{ error: abortError },
		);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith({
			kind: "retry",
			messageId: "wamid-test-123",
			attemptCount: 1,
		});

		vi.mocked(mockPreparer.prepare).mockRejectedValueOnce(abortError);
		await useCase.execute(createJob({ attemptCount: 3 }), controller.signal);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "failed",
				messageId: "wamid-test-123",
				terminalPhase: "classify",
				errorReason: "Aborted",
			}),
		);
	});

	it("retries on transient error when attemptCount < 3 and records exact failing phase when attemptCount >= 3", async () => {
		const transientError = new Error("DeepSeek timeout");
		vi.mocked(mockPass1.extract).mockRejectedValueOnce(transientError);

		const useCase = createUseCase();
		await useCase.execute(createJob({ attemptCount: 1 }));

		expect(mockChildLogger.error).toHaveBeenCalledWith(
			"Pipeline execution encountered unexpected error",
			{ error: transientError },
		);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith({
			kind: "retry",
			messageId: "wamid-test-123",
			attemptCount: 1,
		});

		const fatalError = new Error("Extraction schema mismatch");
		vi.mocked(mockPass1.extract).mockRejectedValueOnce(fatalError);
		await useCase.execute(createJob({ attemptCount: 3 }));

		expect(mockRepository.recordOutcome).toHaveBeenLastCalledWith(
			expect.objectContaining({
				kind: "failed",
				messageId: "wamid-test-123",
				terminalPhase: "extract",
				errorReason: "Extraction schema mismatch",
				audit: expect.objectContaining({ classification: "menu" }),
			}),
		);

		vi.mocked(mockPass4.validate).mockImplementationOnce(() => {
			throw new Error("Outside date window");
		});
		await useCase.execute(createJob({ attemptCount: 3 }));
		expect(mockRepository.recordOutcome).toHaveBeenLastCalledWith(
			expect.objectContaining({
				kind: "failed",
				terminalPhase: "gate",
				errorReason: "Outside date window",
			}),
		);
	});

	it("aborts immediately without retrying when Pass 4 deterministic gate rejects on first attempt", async () => {
		vi.mocked(mockPass4.validate).mockImplementationOnce(() => {
			throw new Error("Date 2026-11-29 is outside [-7, +14] days of sentAt");
		});

		await createUseCase().execute(createJob({ attemptCount: 1 }));

		expect(mockChildLogger.warn).toHaveBeenCalledWith(
			"Pass 4 deterministic gate rejected payload; aborting without retry",
			{ errorReason: "Date 2026-11-29 is outside [-7, +14] days of sentAt" },
		);
		expect(mockChildLogger.error).not.toHaveBeenCalled();
		expect(mockRepository.recordOutcome).toHaveBeenCalledTimes(1);
		expect(mockRepository.recordOutcome).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "failed",
				messageId: "wamid-test-123",
				terminalPhase: "gate",
				errorReason: "Date 2026-11-29 is outside [-7, +14] days of sentAt",
			}),
		);
	});
});
