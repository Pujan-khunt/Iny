/**
 * Use case coordinating the 5-stage multimodal food ingestion pipeline.
 * Manages modality preparation, classification, extraction, verification,
 * conditional repair, invariant gating, and atomic admission commits.
 */
import type { MessInboxJob } from "../entities/MessInboxJob";
import type {
	IngestionAuditSummary,
	IngestionClassification,
	IngestionTerminalPhase,
} from "../entities/MessIngestionAudit";
import type { LoggerPort } from "../ports/LoggerPort";
import type {
	MessIngestionOutcome,
	MessIngestionRepositoryPort,
} from "../ports/MessIngestionRepositoryPort";
import { ExecutionAccumulator } from "../services/mess-ingestion/ExecutionAccumulator";
import type { MessPipelinePass0Classify } from "../services/mess-ingestion/MessPipelinePass0Classify";
import type { MessPipelinePass1Extract } from "../services/mess-ingestion/MessPipelinePass1Extract";
import type { MessPipelinePass2Verify } from "../services/mess-ingestion/MessPipelinePass2Verify";
import type { MessPipelinePass3Repair } from "../services/mess-ingestion/MessPipelinePass3Repair";
import type {
	MessPipelinePass4Gate,
	ValidatedPayload,
} from "../services/mess-ingestion/MessPipelinePass4Gate";
import type { ModalityPreparer } from "../services/mess-ingestion/ModalityPreparer";

const MAX_ATTEMPTS = 3;

function buildAuditSummary(
	job: MessInboxJob,
	classification: IngestionClassification | null,
	accumulator: ExecutionAccumulator,
): IngestionAuditSummary {
	return {
		classification,
		inputText: job.textBody,
		startedAt: job.sentAt,
		totalDurationMs: accumulator.getTotalDurationMs(),
		totalCostUsd: accumulator.getTotalCostUsd(),
		steps: accumulator.getSteps(),
	};
}

function buildAcceptedOutcome(
	messageId: string,
	validated: ValidatedPayload,
	audit: IngestionAuditSummary,
): MessIngestionOutcome {
	if (validated.kind === "menu") {
		return { kind: "accepted_menu", messageId, meals: validated.meals, audit };
	}
	return {
		kind: "accepted_announcements",
		messageId,
		announcements: validated.announcements,
		audit,
	};
}

export class IngestMessMessage {
	constructor(
		private readonly preparer: ModalityPreparer,
		private readonly pass0: MessPipelinePass0Classify,
		private readonly pass1: MessPipelinePass1Extract,
		private readonly pass2: MessPipelinePass2Verify,
		private readonly pass3: MessPipelinePass3Repair,
		private readonly pass4: MessPipelinePass4Gate,
		private readonly ingestionRepository: MessIngestionRepositoryPort,
		private readonly logger: LoggerPort,
	) {}

	/** Executes the full ingestion pipeline for an inbound mess job. */
	async execute(job: MessInboxJob, signal?: AbortSignal): Promise<void> {
		const accumulator = new ExecutionAccumulator();
		const log = this.logger.child({ messageId: job.id, attempt: job.attemptCount });
		let classification: IngestionClassification | null = null;
		let currentPhase: IngestionTerminalPhase = "classify";

		try {
			const media = await this.preparer.prepare(job, signal);

			classification = await this.pass0.classify(media, accumulator, signal);
			if (classification === "unsupported") {
				log.info("Message classified as unsupported noise; fast-exiting");
				await this.ingestionRepository.recordOutcome({
					kind: "rejected",
					messageId: job.id,
					reason: "non_operational_noise",
					audit: buildAuditSummary(job, classification, accumulator),
				});
				return;
			}

			currentPhase = "extract";
			let extracted = await this.pass1.extract(
				job.sentAt,
				media,
				classification,
				accumulator,
				signal,
			);

			currentPhase = "verify";
			const verification = await this.pass2.verify(
				job.sentAt,
				media,
				extracted,
				accumulator,
				signal,
			);

			if (verification.status === "unfixable") {
				log.warn("Pass 2 flagged irrecoverable source defect; aborting without repair");
				await this.ingestionRepository.recordOutcome({
					kind: "failed",
					messageId: job.id,
					terminalPhase: "verify",
					errorReason: verification.summary,
					audit: buildAuditSummary(job, classification, accumulator),
				});
				return;
			}

			if (verification.status === "repair_required") {
				log.info("Pass 2 flagged fixable discrepancies; executing Pass 3 repair");
				currentPhase = "repair";
				extracted = await this.pass3.repair(
					job.sentAt,
					media,
					extracted,
					verification.discrepancies,
					accumulator,
					signal,
				);
			}

			currentPhase = "gate";
			let validated: ValidatedPayload;
			try {
				validated = this.pass4.validate(job.sentAt, extracted);
			} catch (gateError) {
				const errorReason = gateError instanceof Error ? gateError.message : String(gateError);
				log.warn("Pass 4 deterministic gate rejected payload; aborting without retry", {
					errorReason,
				});
				await this.ingestionRepository.recordOutcome({
					kind: "failed",
					messageId: job.id,
					terminalPhase: "gate",
					errorReason,
					audit: buildAuditSummary(job, classification, accumulator),
				});
				return;
			}

			const audit = buildAuditSummary(job, classification, accumulator);
			await this.ingestionRepository.recordOutcome(buildAcceptedOutcome(job.id, validated, audit));
			log.info("Ingestion pipeline completed and committed successfully");
		} catch (error) {
			if (signal?.aborted) {
				log.warn("Pipeline execution timed out / aborted; routing to retry/failure handler", {
					error,
				});
			}
			await this.handlePipelineError(job, error, currentPhase, classification, accumulator, log);
		}
	}

	private async handlePipelineError(
		job: MessInboxJob,
		error: unknown,
		terminalPhase: IngestionTerminalPhase,
		classification: IngestionClassification | null,
		accumulator: ExecutionAccumulator,
		log: LoggerPort,
	): Promise<void> {
		log.error("Pipeline execution encountered unexpected error", { error });
		if (job.attemptCount >= MAX_ATTEMPTS) {
			const errorReason = error instanceof Error ? error.message : String(error);
			await this.ingestionRepository.recordOutcome({
				kind: "failed",
				messageId: job.id,
				terminalPhase,
				errorReason,
				audit: buildAuditSummary(job, classification, accumulator),
			});
		} else {
			await this.ingestionRepository.recordOutcome({
				kind: "retry",
				messageId: job.id,
				attemptCount: job.attemptCount,
			});
		}
	}
}
