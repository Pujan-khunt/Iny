/**
 * Pipeline Pass 2: independently audits extracted menu/announcements against the source
 * message and emits a 3-state verdict (`no_issues` | `repair_required` | `unfixable`).
 */
import { z } from "zod";
import type { JsonLLMPort } from "../../ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../ports/PromptRegistryPort";
import type { ExecutionAccumulator } from "./ExecutionAccumulator";
import { buildSourceMetadata, parseLlmJson, recordLlmStep } from "./LlmPassHelpers";
import { toWireExtraction, type ExtractedPayload } from "./MessExtraction";
import type { PreparedMedia } from "./ModalityPreparer";

const pass2DiscrepancySchema = z
	.object({
		field: z.string(),
		issueType: z.enum([
			"omission",
			"hallucination",
			"transcription_error",
			"date_mismatch",
			"incomplete_source",
			"illegible_source",
			"semantic_contradiction",
		]),
		observation: z.string(),
		fixSuggestion: z.string().optional(),
	})
	.readonly();

const pass2OutputSchema = z.object({
	status: z.enum(["no_issues", "repair_required", "unfixable"]),
	summary: z
		.string()
		.nullish()
		.transform((v) => v ?? ""),
	discrepancies: z
		.array(pass2DiscrepancySchema)
		.readonly()
		.nullish()
		.transform((v) => v ?? []),
	reasoning: z.string().optional(),
});

export type VerificationStatus = z.infer<typeof pass2OutputSchema>["status"];
export type Pass2Discrepancy = z.infer<typeof pass2DiscrepancySchema>;

export interface VerificationResult {
	readonly status: VerificationStatus;
	readonly summary: string;
	readonly discrepancies: readonly Pass2Discrepancy[];
}

function buildVerificationInput(
	sentAt: Date,
	media: PreparedMedia,
	extracted: ExtractedPayload,
): Record<string, unknown> {
	return {
		source: buildSourceMetadata(media, sentAt),
		extractionUnderAudit: toWireExtraction(extracted),
	};
}

export class MessPipelinePass2Verify {
	constructor(
		private readonly llm: JsonLLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async verify(
		sentAt: Date,
		media: PreparedMedia,
		extracted: ExtractedPayload,
		accumulator: ExecutionAccumulator,
		signal?: AbortSignal,
	): Promise<VerificationResult> {
		signal?.throwIfAborted();

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "verify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.completeJson({
			systemPrompt: prompt.promptText,
			input: buildVerificationInput(sentAt, media, extracted),
			images: media.rasterizedPages.length > 0 ? media.rasterizedPages : undefined,
			signal,
		});
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const output = parseLlmJson(result, pass2OutputSchema, "Pass 2 verification");

		recordLlmStep(accumulator, {
			stepNumber: 3,
			stepName: "verify",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
			reasoningContent: result.reasoning ?? output.reasoning ?? null,
		});

		return {
			status: output.status,
			summary: output.summary,
			discrepancies: output.discrepancies,
		};
	}
}
