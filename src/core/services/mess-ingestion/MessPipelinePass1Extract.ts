/**
 * Pipeline Pass 1: extracts structured menu slots or announcements using canonical
 * `extract_menu` / `extract_announcement` prompts and applies domain normalizations.
 */
import type { JsonLLMPort } from "../../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../ports/PromptRegistryPort";
import type { ExecutionAccumulator } from "./ExecutionAccumulator";
import { buildSourceMetadata, recordLlmStep } from "./LlmPassHelpers";
import {
	parseAndNormalizeExtraction,
	type ExtractedPayload,
	type ExtractionKind,
} from "./MessExtraction";
import type { PreparedMedia } from "./ModalityPreparer";

export class MessPipelinePass1Extract {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async extract(
		sentAt: Date,
		media: PreparedMedia,
		kind: ExtractionKind,
		accumulator: ExecutionAccumulator,
		signal?: AbortSignal,
	): Promise<ExtractedPayload> {
		signal?.throwIfAborted();

		const promptName = kind === "menu" ? "extract_menu" : "extract_announcement";
		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", promptName);
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildSourceMetadata(media, sentAt),
			images: media.rasterizedPages.length > 0 ? media.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const payload = parseAndNormalizeExtraction(result, kind, sentAt, `Pass 1 ${kind} extraction`);

		recordLlmStep(accumulator, {
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
		});

		return payload;
	}
}
