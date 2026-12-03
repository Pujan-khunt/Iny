/**
 * Pipeline Pass 1: extracts structured menu slots or announcements using canonical
 * extract_menu / extract_announcement prompts and applies domain normalizations.
 */
import type { PipelineContext } from "../entities/PipelineContext";
import type { LLMPort } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import {
	applyNormalizedExtraction,
	formatPipelineSourceText,
	parseStructuredData,
	recordPipelineStep,
} from "./MessPipelineHelpers";

export class MessPipelinePass1Extract {
	constructor(
		private readonly llm: LLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.classification !== "menu" && ctx.classification !== "announcement") return;
		signal?.throwIfAborted();
		if (!this.llm.generateStructuredResponse) {
			throw new Error("LLM does not support structured response generation");
		}

		const key = ctx.classification === "menu" ? "extract_menu" : "extract_announcement";
		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", key);
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.generateStructuredResponse(
			prompt.promptText,
			formatPipelineSourceText(ctx, true),
			{ signal, images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined },
		);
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
