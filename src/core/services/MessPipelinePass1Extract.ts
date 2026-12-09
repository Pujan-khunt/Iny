/**
 * Pipeline Pass 1: extracts structured menu slots or announcements using canonical
 * extract_menu / extract_announcement prompts and applies domain normalizations.
 */
import type { PipelineContext } from "./PipelineContext";
import type { JsonLLMPort } from "../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import {
	applyNormalizedExtraction,
	buildSourceMetadata,
	parseStructuredData,
	recordPipelineStep,
} from "./MessPipelineHelpers";

export class MessPipelinePass1Extract {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.classification !== "menu" && ctx.classification !== "announcement") return;
		signal?.throwIfAborted();

		const key = ctx.classification === "menu" ? "extract_menu" : "extract_announcement";
		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", key);
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildSourceMetadata(ctx, true),
			images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const errMsg = `Failed to extract ${ctx.classification} from LLM response`;
		const raw = parseStructuredData<unknown>(result, errMsg);
		applyNormalizedExtraction(ctx, raw, errMsg);

		recordPipelineStep(ctx, {
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
		});
	}
}
