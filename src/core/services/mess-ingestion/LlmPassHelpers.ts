/**
 * Shared LLM plumbing for mess ingestion Passes 0–3:
 * source metadata formatting, Zod-validated JSON parsing, and step telemetry recording.
 */
import type { z } from "zod";
import type { IngestionAuditStep } from "../../entities/MessIngestionAudit";
import type { JsonLLMResponse } from "../../ports/JsonLLMPort";
import { formatISTCompactTimestamp } from "../../utils/Temporal";
import type { ExecutionAccumulator } from "./ExecutionAccumulator";
import type { ExtractedDocument } from "./ModalityPreparer";

export interface SourceMediaInput {
	readonly textBody: string | null;
	readonly extractedDocument: ExtractedDocument | null;
}

export interface RecordLlmStepParams {
	readonly stepNumber: number;
	readonly stepName: IngestionAuditStep["stepName"];
	readonly promptVersionId: number;
	readonly result: JsonLLMResponse;
	readonly startedAt: Date;
	readonly finishedAt: Date;
	readonly reasoningContent?: string | null;
}

function formatZodIssues(issues: readonly z.ZodIssue[]): string {
	return issues
		.map((issue) => {
			const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
			return `${path}: ${issue.message}`;
		})
		.join("; ");
}

function resolveReasoningContent(res: JsonLLMResponse): string | null {
	if (res.reasoning !== undefined) {
		return res.reasoning;
	}
	if (
		res.data &&
		typeof res.data === "object" &&
		"reasoning" in res.data &&
		typeof res.data.reasoning === "string"
	) {
		return res.data.reasoning;
	}
	return null;
}

/** Builds structured `source` metadata for LLM prompt inputs, formatting `sentAt` in IST when provided. */
export function buildSourceMetadata(
	media: SourceMediaInput,
	sentAt?: Date,
): Record<string, unknown> {
	const source: Record<string, unknown> = {};
	if (sentAt !== undefined) {
		source.sentAt = formatISTCompactTimestamp(sentAt);
	}
	if (media.textBody) {
		source.textBody = media.textBody;
	}
	if (media.extractedDocument !== null) {
		if (media.extractedDocument.kind === "pdf_text") {
			source.pdfEmbeddedText = media.extractedDocument.text;
		} else {
			source.spreadsheet = media.extractedDocument.sheets;
		}
	}
	return source;
}

/** Extracts JSON from an LLM response and validates it against a Zod schema with diagnostic paths. */
export function parseLlmJson<T>(
	res: JsonLLMResponse,
	schema: z.ZodType<T>,
	contextLabel: string,
): T {
	let raw: unknown;
	if (res.data !== undefined && res.data !== null) {
		raw = res.data;
	} else if (res.rawContent) {
		try {
			raw = JSON.parse(res.rawContent);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(`${contextLabel}: invalid JSON in LLM response (${detail})`);
		}
	} else {
		throw new Error(`${contextLabel}: empty LLM response`);
	}

	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		throw new Error(`${contextLabel}: ${formatZodIssues(parsed.error.issues)}`);
	}
	return parsed.data;
}

/** Records a completed LLM pass step into `ExecutionAccumulator`, delegating cost math to the accumulator. */
export function recordLlmStep(
	accumulator: ExecutionAccumulator,
	params: RecordLlmStepParams,
): void {
	const { usage } = params.result;
	accumulator.recordStep({
		stepNumber: params.stepNumber,
		stepName: params.stepName,
		promptVersionId: params.promptVersionId,
		model: params.result.model,
		startedAt: params.startedAt,
		finishedAt: params.finishedAt,
		cachedPromptTokens: usage.cachedPromptTokens,
		uncachedPromptTokens: usage.uncachedPromptTokens,
		reasoningTokens: usage.reasoningTokens,
		outputTokens: usage.completionTokens,
		finishReason: params.result.finishReason,
		responseContent: params.result.rawContent,
		reasoningContent:
			params.reasoningContent !== undefined
				? params.reasoningContent
				: resolveReasoningContent(params.result),
	});
}
