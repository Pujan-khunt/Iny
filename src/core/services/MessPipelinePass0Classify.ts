import type { LLMPort, StructuredLLMResponse } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import type { PipelineContext, MessClassification } from "../entities/PipelineContext";
import { calculateStepCostUsd, StepTokens } from "./ExecutionAccumulator";

export interface Pass0Output {
	classification: MessClassification;
	reasoning?: string;
}

const VALID_CLASSIFICATIONS: ReadonlySet<MessClassification> = new Set([
	"menu",
	"announcement",
	"unsupported",
]);

function formatPromptInput(ctx: PipelineContext): string {
	const parts: string[] = [];
	if (ctx.job.mediaFilename) parts.push(`Media Filename: ${ctx.job.mediaFilename}`);
	if (ctx.job.textBody) parts.push(`Text Body: ${ctx.job.textBody}`);
	return parts.join("\n\n");
}

function parseOutput(result: StructuredLLMResponse<Pass0Output>): Pass0Output {
	const data = result.data ?? (result.rawContent ? JSON.parse(result.rawContent) : null);
	if (!data || !VALID_CLASSIFICATIONS.has(data.classification)) {
		throw new Error(`Invalid classification received: ${data?.classification}`);
	}
	return data;
}

function extractTokens(result: StructuredLLMResponse<Pass0Output>): StepTokens {
	const usage = result.usage;
	return {
		cachedPromptTokens: usage?.cachedPromptTokens ?? 0,
		uncachedPromptTokens: usage?.uncachedPromptTokens ?? 0,
		reasoningTokens: usage?.reasoningTokens ?? 0,
		outputTokens: usage?.completionTokens ?? 0,
	};
}

function resolveRawText(result: StructuredLLMResponse<Pass0Output>): string {
	return result.rawContent ?? (result as { rawText?: string }).rawText ?? "";
}

export class MessPipelinePass0Classify {
	constructor(
		private readonly llm: LLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		if (!this.llm.generateStructuredResponse) {
			throw new Error("LLM does not support structured response generation");
		}

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "classify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.generateStructuredResponse<Pass0Output>(
			prompt.promptText,
			formatPromptInput(ctx),
			{
				signal,
				images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined,
			},
		);
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const output = parseOutput(result);
		ctx.classification = output.classification;

		this.recordStep(ctx, prompt.id, result, output, startedAt, finishedAt);
	}

	private recordStep(
		ctx: PipelineContext,
		promptVersionId: number,
		result: StructuredLLMResponse<Pass0Output>,
		output: Pass0Output,
		startedAt: Date,
		finishedAt: Date,
	): void {
		const tokens = extractTokens(result);
		ctx.accumulator.recordStep({
			stepNumber: 1,
			stepName: "classify",
			promptVersionId,
			model: result.model ?? "deepseek-flash",
			startedAt,
			finishedAt,
			...tokens,
			costUsd: calculateStepCostUsd(tokens, finishedAt),
			finishReason: result.finishReason ?? "stop",
			responseContent: resolveRawText(result),
			reasoningContent: output.reasoning ?? null,
		});
	}
}
