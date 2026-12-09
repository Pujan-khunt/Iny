/**
 * Pipeline Pass 0: classifies inbound messages into menu, announcement, or unsupported noise
 * and records step telemetry in PipelineContext.
 */
import type { MessClassification, PipelineContext } from "./PipelineContext";
import type { JsonLLMPort } from "../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import {
	buildSourceMetadata,
	parseStructuredData,
	recordPipelineStep,
} from "./MessPipelineHelpers";

export interface Pass0Output {
	classification: MessClassification;
	reasoning?: string;
}

const VALID_CLASSIFICATIONS: ReadonlySet<MessClassification> = new Set([
	"menu",
	"announcement",
	"unsupported",
]);

function validateClassification(data: Pass0Output): Pass0Output {
	if (!VALID_CLASSIFICATIONS.has(data.classification)) {
		throw new Error(`Invalid classification received: ${data.classification}`);
	}
	return data;
}

export class MessPipelinePass0Classify {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "classify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildSourceMetadata(ctx, false),
			images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const raw = parseStructuredData<Pass0Output>(
			result,
			"Invalid classification received: undefined",
		);
		const output = validateClassification(raw);
		ctx.classification = output.classification;

		recordPipelineStep(ctx, {
			stepNumber: 1,
			stepName: "classify",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
			reasoningContent: result.reasoning ?? output.reasoning ?? null,
		});
	}
}
