/**
 * Pipeline Pass 0: classifies inbound messages into `menu`, `announcement`, or `unsupported`
 * and records step telemetry in `ExecutionAccumulator`.
 */
import { z } from "zod";
import type { JsonLLMPort } from "../../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../ports/PromptRegistryPort";
import type { ExecutionAccumulator } from "./ExecutionAccumulator";
import { buildSourceMetadata, parseLlmJson, recordLlmStep } from "./LlmPassHelpers";
import type { PreparedMedia } from "./ModalityPreparer";

const pass0OutputSchema = z.object({
	classification: z.enum(["menu", "announcement", "unsupported"]),
	reasoning: z.string().optional(),
});

export type MessClassification = z.infer<typeof pass0OutputSchema>["classification"];

export class MessPipelinePass0Classify {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async classify(
		media: PreparedMedia,
		accumulator: ExecutionAccumulator,
		signal?: AbortSignal,
	): Promise<MessClassification> {
		signal?.throwIfAborted();

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "classify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildSourceMetadata(media),
			images: media.rasterizedPages.length > 0 ? media.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const output = parseLlmJson(result, pass0OutputSchema, "Pass 0 classification");

		recordLlmStep(accumulator, {
			stepNumber: 1,
			stepName: "classify",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
			reasoningContent: result.reasoning ?? output.reasoning ?? null,
		});

		return output.classification;
	}
}
