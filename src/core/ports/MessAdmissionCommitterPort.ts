import { PipelineContext } from "../entities/PipelineContext";

export interface MessAdmissionCommitterPort {
	commitAdmission(ctx: PipelineContext): Promise<void>;
	commitRejection(ctx: PipelineContext, reason: string): Promise<void>;
	commitTerminalFailure(ctx: PipelineContext, errorReason: string): Promise<void>;
	retryJob(ctx: PipelineContext): Promise<void>;
}
