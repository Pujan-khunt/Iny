import type { MessInboxJob } from "../entities/MessInboxJob";
import { createPipelineContext, type PipelineContext } from "../services/PipelineContext";
import type { ModalityPreparer } from "../services/ModalityPreparer";
import type { MessPipelinePass0Classify } from "../services/MessPipelinePass0Classify";
import type { MessPipelinePass1Extract } from "../services/MessPipelinePass1Extract";
import type { MessPipelinePass2Verify } from "../services/MessPipelinePass2Verify";
import type { MessPipelinePass3Repair } from "../services/MessPipelinePass3Repair";
import type { MessPipelinePass4Gate } from "../services/MessPipelinePass4Gate";
import type { MessAdmissionCommitterPort } from "../ports/MessAdmissionCommitterPort";
import type { LoggerPort } from "../ports/LoggerPort";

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
		private readonly committer: MessAdmissionCommitterPort,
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
				await this.committer.commitRejection(ctx, "non_operational_noise");
				return;
			}

			await this.pass1.execute(ctx, signal);
			await this.pass2.execute(ctx, signal);

			if (ctx.verificationStatus === "repair_required") {
				log.info("Pass 2 flagged fixable discrepancies; executing Pass 3 repair");
				await this.pass3.execute(ctx, signal);
			} else if (ctx.verificationStatus === "unfixable") {
				log.warn("Pass 2 flagged irrecoverable source defect; aborting without repair");
				await this.committer.commitTerminalFailure(ctx, ctx.verificationSummary);
				return;
			}

			this.pass4.execute(ctx);
			await this.committer.commitAdmission(ctx);
			log.info("Ingestion pipeline completed and committed successfully");
		} catch (error) {
			if (signal?.aborted) {
				log.warn("Pipeline execution timed out / aborted; routing to retry/failure handler", error);
			}
			await this.handlePipelineError(ctx, error, log);
		}
	}

	private async handlePipelineError(
		ctx: PipelineContext,
		error: unknown,
		log: LoggerPort,
	): Promise<void> {
		log.error("Pipeline execution encountered unexpected error", error);
		if (ctx.job.attemptCount >= 3) {
			const reason = error instanceof Error ? error.message : String(error);
			await this.committer.commitTerminalFailure(ctx, reason);
		} else {
			await this.committer.retryJob(ctx);
		}
	}
}
