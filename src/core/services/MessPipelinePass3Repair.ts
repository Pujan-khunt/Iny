/**
 * Pipeline Pass 3: repairs candidate extractions flagged by Pass 2 and re-applies
 * Pass 1 domain normalizations (date typos, non-veg vendor, batch tokens) before gating.
 */
import type { PipelineContext } from "../entities/PipelineContext";
import type { LLMPort } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import {
	applyNormalizedExtraction,
	buildSourceMetadata,
	parseStructuredData,
	recordPipelineStep,
} from "./MessPipelineHelpers";

function formatRepairInput(ctx: PipelineContext): string {
	const currentDraft = ctx.extractedMenu ?? ctx.extractedAnnouncements;
	return JSON.stringify(
		{
			source: buildSourceMetadata(ctx),
			currentDraft,
			discrepancies: ctx.discrepancies,
		},
		null,
		2,
	);
}

export class MessPipelinePass3Repair {
	constructor(
		private readonly llm: LLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.verificationStatus !== "repair_required") return;
		signal?.throwIfAborted();
		if (!this.llm.generateStructuredResponse) {
			throw new Error("LLM does not support structured response generation");
		}

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "repair");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const images = ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined;
		const result = await this.llm.generateStructuredResponse(
			prompt.promptText,
			formatRepairInput(ctx),
			{ signal, images },
		);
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
