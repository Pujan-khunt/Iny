/**
 * Pipeline Pass 3: repairs candidate extractions flagged by Pass 2 and re-applies
 * Pass 1 Zod validation and domain normalizations (date typos, non-veg vendor, batch tokens)
 * before Pass 4 gating.
 */
import type { JsonLLMPort } from "../../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../ports/PromptRegistryPort";
import type { ExecutionAccumulator } from "./ExecutionAccumulator";
import { buildSourceMetadata, recordLlmStep } from "./LlmPassHelpers";
import {
	parseAndNormalizeExtraction,
	toWireExtraction,
	type ExtractedPayload,
} from "./MessExtraction";
import type { Pass2Discrepancy } from "./MessPipelinePass2Verify";
import type { PreparedMedia } from "./ModalityPreparer";

function buildRepairInput(
	sentAt: Date,
	media: PreparedMedia,
	currentDraft: ExtractedPayload,
	discrepancies: readonly Pass2Discrepancy[],
): Record<string, unknown> {
	return {
		source: buildSourceMetadata(media, sentAt),
		currentDraft: toWireExtraction(currentDraft),
		discrepancies,
	};
}

export class MessPipelinePass3Repair {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async repair(
		sentAt: Date,
		media: PreparedMedia,
		currentDraft: ExtractedPayload,
		discrepancies: readonly Pass2Discrepancy[],
		accumulator: ExecutionAccumulator,
		signal?: AbortSignal,
	): Promise<ExtractedPayload> {
		signal?.throwIfAborted();

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "repair");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildRepairInput(sentAt, media, currentDraft, discrepancies),
			images: media.rasterizedPages.length > 0 ? media.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const repaired = parseAndNormalizeExtraction(
			result,
			currentDraft.kind,
			sentAt,
			`Pass 3 ${currentDraft.kind} repair`,
		);

		recordLlmStep(accumulator, {
			stepNumber: 4,
			stepName: "repair",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
		});

		return repaired;
	}
}
