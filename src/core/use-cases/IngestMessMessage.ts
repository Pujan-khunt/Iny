import type { MessInboxJob } from "../entities/MessInboxJob";
import { createPipelineContext, type PipelineContext } from "../services/PipelineContext";
import type { ModalityPreparer } from "../services/ModalityPreparer";
import type { MessPipelinePass0Classify } from "../services/MessPipelinePass0Classify";
import type { MessPipelinePass1Extract } from "../services/MessPipelinePass1Extract";
import type { MessPipelinePass2Verify } from "../services/MessPipelinePass2Verify";
import type { MessPipelinePass3Repair } from "../services/MessPipelinePass3Repair";
import type { MessPipelinePass4Gate } from "../services/MessPipelinePass4Gate";
import type { IngestionAuditSummary } from "../entities/MessIngestionAudit";
import type {
	MessIngestionOutcome,
	MessIngestionRepositoryPort,
} from "../ports/MessIngestionRepositoryPort";
import type { LoggerPort } from "../ports/LoggerPort";

function buildAuditSummary(ctx: PipelineContext): IngestionAuditSummary {
	return {
		classification: ctx.classification,
		inputText: ctx.job.textBody,
		startedAt: ctx.job.sentAt,
		totalDurationMs: ctx.accumulator.getTotalDurationMs(),
		totalCostUsd: ctx.accumulator.getTotalCostUsd(),
		steps: ctx.accumulator.getSteps(),
	};
}

/**
 * Use case coordinating the 5-stage multimodal food ingestion pipeline.
 * Manages modality preparation, classification, extraction, verification,
 * conditional repair, invariant gating, and atomic admission commits.
 */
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

	/**
	 * Executes the full ingestion pipeline for an inbound mess job.
	 *
	 * @param job Inbound mess job payload to process.
	 * @param signal Optional abort signal to cancel in-flight execution.
	 */
	async execute(job: MessInboxJob, signal?: AbortSignal): Promise<void> {
		const ctx = createPipelineContext(job);
		const log = this.logger.child({ messageId: job.id, attempt: job.attemptCount });

		try {
			await this.preparer.prepare(ctx, signal);

			await this.pass0.execute(ctx, signal);
			if (ctx.classification === "unsupported") {
				log.info("Message classified as unsupported noise; fast-exiting");
				await this.ingestionRepository.recordOutcome({
					kind: "rejected",
					messageId: job.id,
					reason: "non_operational_noise",
					audit: buildAuditSummary(ctx),
				});
				return;
			}

			await this.pass1.execute(ctx, signal);
			await this.pass2.execute(ctx, signal);

			if (ctx.verificationStatus === "repair_required") {
				log.info("Pass 2 flagged fixable discrepancies; executing Pass 3 repair");
				await this.pass3.execute(ctx, signal);
			} else if (ctx.verificationStatus === "unfixable") {
				log.warn("Pass 2 flagged irrecoverable source defect; aborting without repair");
				await this.ingestionRepository.recordOutcome({
					kind: "failed",
					messageId: job.id,
					terminalPhase: "verify",
					errorReason: ctx.verificationSummary,
					audit: buildAuditSummary(ctx),
				});
				return;
			}

			this.pass4.execute(ctx);
			await this.ingestionRepository.recordOutcome(this.buildAcceptedOutcome(ctx));
			log.info("Ingestion pipeline completed and committed successfully");
		} catch (error) {
			if (signal?.aborted) {
				log.warn("Pipeline execution timed out / aborted; routing to retry/failure handler", {
					error,
				});
			}
			await this.handlePipelineError(ctx, error, log);
		}
	}

	private buildAcceptedOutcome(ctx: PipelineContext): MessIngestionOutcome {
		const audit = buildAuditSummary(ctx);
		if (ctx.classification === "menu" && ctx.extractedMenu) {
			const { vendor, slots } = ctx.extractedMenu;
			return {
				kind: "accepted_menu",
				messageId: ctx.job.id,
				meals: slots.map((slot) => ({ ...slot, vendor })),
				audit,
			};
		}
		if (ctx.classification === "announcement" && ctx.extractedAnnouncements) {
			return {
				kind: "accepted_announcements",
				messageId: ctx.job.id,
				announcements: ctx.extractedAnnouncements.announcements,
				audit,
			};
		}
		throw new Error(
			`Cannot admit incomplete pipeline state for classification: ${String(ctx.classification)}`,
		);
	}

	private async handlePipelineError(
		ctx: PipelineContext,
		error: unknown,
		log: LoggerPort,
	): Promise<void> {
		log.error("Pipeline execution encountered unexpected error", { error });
		if (ctx.job.attemptCount >= 3) {
			const errorReason = error instanceof Error ? error.message : String(error);
			await this.ingestionRepository.recordOutcome({
				kind: "failed",
				messageId: ctx.job.id,
				terminalPhase: "gate",
				errorReason,
				audit: buildAuditSummary(ctx),
			});
		} else {
			await this.ingestionRepository.recordOutcome({
				kind: "retry",
				messageId: ctx.job.id,
				attemptCount: ctx.job.attemptCount,
			});
		}
	}
}
