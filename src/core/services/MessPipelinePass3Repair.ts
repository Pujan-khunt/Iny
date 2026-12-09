/**
 * Pipeline Pass 3: repairs candidate extractions flagged by Pass 2 and re-applies
 * Pass 1 domain normalizations (date typos, non-veg vendor, batch tokens) before gating.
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

function buildRepairInput(ctx: PipelineContext): Record<string, unknown> {
	return {
		source: buildSourceMetadata(ctx),
		currentDraft: ctx.extractedMenu ?? ctx.extractedAnnouncements,
		discrepancies: ctx.discrepancies,
	};
}

export class MessPipelinePass3Repair {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.verificationStatus !== "repair_required") return;
		signal?.throwIfAborted();

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "repair");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const images = ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined;
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildRepairInput(ctx),
			images,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const raw = parseStructuredData<unknown>(result, "Failed to parse repair response");
		applyNormalizedExtraction(ctx, raw, "Failed to parse repair response");

		recordPipelineStep(ctx, {
			stepNumber: 4,
			stepName: "repair",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
		});
	}
}
