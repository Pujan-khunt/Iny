/**
 * Pure core outbound port for atomically committing food ingestion pipeline outcomes
 * (meals, operational announcements, audit telemetry, and inbox status transitions).
 */

import type { PipelineContext } from "../services/PipelineContext";

/** Outbound transactional committer for accepted, rejected, failed, and retried jobs. */
export interface MessAdmissionCommitterPort {
	/** Commits validated menus/announcements, records an accepted audit, and completes the job. */
	commitAdmission(ctx: PipelineContext): Promise<void>;
	/** Records an unsupported-noise rejection audit and marks the job completed. */
	commitRejection(ctx: PipelineContext, reason: string): Promise<void>;
	/** Records a terminal pipeline failure audit and marks the job failed. */
	commitTerminalFailure(ctx: PipelineContext, errorReason: string): Promise<void>;
	/** Requeues a failed attempt back to `queued` with the updated attempt count. */
	retryJob(ctx: PipelineContext): Promise<void>;
}
