import type { LLMPort, StructuredLLMResponse } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import type {
	PipelineContext,
	VerificationStatus,
	Pass2IssueType,
	Pass2Discrepancy,
} from "../entities/PipelineContext";
import { calculateStepCostUsd, StepTokens } from "./ExecutionAccumulator";

export type { VerificationStatus, Pass2IssueType, Pass2Discrepancy };

export interface Pass2VerificationOutput {
	status: VerificationStatus;
	summary: string;
	discrepancies: Pass2Discrepancy[];
	reasoning?: string;
}

const VALID_STATUSES = new Set<VerificationStatus>(["no_issues", "repair_required", "unfixable"]);

function formatVerificationInput(ctx: PipelineContext): string {
	const source: Record<string, unknown> = { sentAt: ctx.job.sentAt.toISOString() };
	if (ctx.job.mediaFilename) source.mediaFilename = ctx.job.mediaFilename;
	if (ctx.job.textBody) source.textBody = ctx.job.textBody;
	return JSON.stringify(
		{ source, extractionUnderAudit: ctx.extractedMenu ?? ctx.extractedAnnouncements ?? null },
		null,
		2,
	);
}

function parseOutput(res: StructuredLLMResponse<Pass2VerificationOutput>): Pass2VerificationOutput {
	const data = res.data ?? (res.rawContent ? JSON.parse(res.rawContent) : null);
	if (!data || !VALID_STATUSES.has(data.status)) {
		throw new Error(`Invalid verification status received: ${data?.status}`);
	}
	return data;
}

function extractTokens(res: StructuredLLMResponse<unknown>): StepTokens {
	const u = res.usage;
	return {
		cachedPromptTokens: u?.cachedPromptTokens ?? 0,
		uncachedPromptTokens: u?.uncachedPromptTokens ?? 0,
		reasoningTokens: u?.reasoningTokens ?? 0,
		outputTokens: u?.completionTokens ?? 0,
	};
}

export class MessPipelinePass2Verify {
	constructor(
		private readonly llm: LLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.classification === "unsupported") return;
		signal?.throwIfAborted();
		if (!this.llm.generateStructuredResponse) {
			throw new Error("LLM does not support structured response generation");
		}

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "verify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.generateStructuredResponse<Pass2VerificationOutput>(
			prompt.promptText,
			formatVerificationInput(ctx),
			{ signal, images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined },
		);
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const output = parseOutput(result);
		ctx.verificationStatus = output.status;
		ctx.verificationSummary = output.summary ?? "";
		ctx.discrepancies = output.discrepancies ?? [];

		this.recordStep(ctx, prompt.id, result, startedAt, finishedAt);
	}

	private recordStep(
		ctx: PipelineContext,
		promptVersionId: number,
		res: StructuredLLMResponse<Pass2VerificationOutput>,
		startedAt: Date,
		finishedAt: Date,
	): void {
		const tokens = extractTokens(res);
		ctx.accumulator.recordStep({
			stepNumber: 3,
			stepName: "verify",
			promptVersionId,
			model: res.model ?? "deepseek-flash",
			startedAt,
			finishedAt,
			...tokens,
			costUsd: calculateStepCostUsd(tokens, finishedAt),
			finishReason: res.finishReason ?? "stop",
			responseContent: res.rawContent ?? "",
			reasoningContent: (res.data as { reasoning?: string })?.reasoning ?? null,
		});
	}
}
