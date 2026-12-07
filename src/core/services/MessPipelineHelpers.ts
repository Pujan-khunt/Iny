/**
 * Shared pure domain helpers for mess ingestion pipeline Passes 0–3:
 * prompt input formatting, JSON parsing, normalizations (date typo, non-veg vendor, batches),
 * and ExecutionAccumulator step telemetry recording.
 */
import type { LocationSplitPayload, MealSwapPayload } from "../entities/MessAnnouncement";
import type {
	Pass1AnnouncementItem,
	Pass1MenuExtractionOutput,
	PipelineContext,
} from "./PipelineContext";
import type { StructuredLLMResponse } from "../ports/LLMPort";
import { expandBatchTokens } from "../utils/BatchTokens";
import { calculateStepCostUsd, type StepTelemetry, type StepTokens } from "./ExecutionAccumulator";

export const NON_VEG_REGEX = /\b(egg|eggs|omelet|omelette|chicken|fish|mutton|meat|prawn|keema)\b/i;

/**
 * Normalizes a dish label into consistent Title Case, collapsing extra whitespace
 * and normalizing spacing around parentheses while preserving lowercase `'s` possessives
 * and parenthetical quantity tags such as `(2pcs)`.
 */
export function normalizeDishName(raw: string): string {
	const collapsed = raw
		.trim()
		.replace(/\s+/g, " ")
		.replace(/\(\s+/g, "(")
		.replace(/\s+\)/g, ")")
		.replace(/([a-z0-9])\(/gi, "$1 (");
	return collapsed
		.toLowerCase()
		.replace(
			/(^|[\s/(\-+&,])([a-z])/g,
			(_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`,
		);
}

export interface RecordStepParams {
	readonly stepNumber: number;
	readonly stepName: StepTelemetry["stepName"];
	readonly promptVersionId: number;
	readonly result: StructuredLLMResponse<unknown>;
	readonly startedAt: Date;
	readonly finishedAt: Date;
	readonly reasoningContent?: string | null;
}

export function extractStepTokens(res: StructuredLLMResponse<unknown>): StepTokens {
	const u = res.usage;
	return {
		cachedPromptTokens: u?.cachedPromptTokens ?? 0,
		uncachedPromptTokens: u?.uncachedPromptTokens ?? 0,
		reasoningTokens: u?.reasoningTokens ?? 0,
		outputTokens: u?.completionTokens ?? 0,
	};
}

export function parseStructuredData<T>(res: StructuredLLMResponse<T>, errorMessage: string): T {
	const parsed = res.data ?? (res.rawContent ? (JSON.parse(res.rawContent) as T) : null);
	if (!parsed) {
		throw new Error(errorMessage);
	}
	return parsed;
}

export function resolveRawContent(res: StructuredLLMResponse<unknown>): string {
	return res.rawContent ?? (res as { rawText?: string }).rawText ?? "";
}

export function resolveReasoningContent(res: StructuredLLMResponse<unknown>): string | null {
	return res.reasoning ?? (res.data as { reasoning?: string } | undefined)?.reasoning ?? null;
}

export function formatPipelineSourceText(ctx: PipelineContext, includeSentAt: boolean): string {
	const parts: string[] = [];
	if (includeSentAt) {
		parts.push(`Sent At: ${ctx.job.sentAt.toISOString()}`);
	}
	if (ctx.normalizedTextBody) {
		parts.push(`Text Body: ${ctx.normalizedTextBody}`);
	}
	if (ctx.extractedPdfText) {
		parts.push(
			`PDF Embedded Text (Page 1, spelling reference only — use image for table layout):\n${ctx.extractedPdfText}`,
		);
	}
	return parts.join("\n\n");
}

export function buildSourceMetadata(ctx: PipelineContext): Record<string, unknown> {
	const source: Record<string, unknown> = { sentAt: ctx.job.sentAt.toISOString() };
	if (ctx.normalizedTextBody) {
		source.textBody = ctx.normalizedTextBody;
	}
	if (ctx.extractedPdfText) {
		source.pdfEmbeddedText = ctx.extractedPdfText;
	}
	return source;
}

export function normalizeDateTypo(dateStr: string, sentYear: number): string {
	if (!dateStr) return dateStr;
	return dateStr
		.replace(/^2029([-/])/, `${sentYear}$1`)
		.replace(/^(\d{1,2}[/-]\d{1,2}[/-])29$/, `$1${sentYear}`);
}

export function normalizeMenuExtraction(
	data: Pass1MenuExtractionOutput,
	sentYear: number,
): Pass1MenuExtractionOutput {
	if (data.weekStartDate) {
		data.weekStartDate = normalizeDateTypo(data.weekStartDate, sentYear);
	}
	if (data.weekEndDate) {
		data.weekEndDate = normalizeDateTypo(data.weekEndDate, sentYear);
	}
	for (const slot of data.slots ?? []) {
		slot.mealDate = normalizeDateTypo(slot.mealDate, sentYear);
	}
	const hasNonVeg = (data.slots ?? []).some((slot) =>
		slot.items?.some((item) => NON_VEG_REGEX.test(item)),
	);
	if (hasNonVeg && data.vendor === "cheftalk_jain") {
		data.vendor = "cheftalk_regular";
	}
	return data;
}

export function normalizeAnnouncementExtraction(
	items: Pass1AnnouncementItem[],
	sentYear: number,
): Pass1AnnouncementItem[] {
	for (const ann of items) {
		ann.mealDate = normalizeDateTypo(ann.mealDate, sentYear);
		if (ann.announcementType === "meal_swap") {
			const details = ann.details as MealSwapPayload;
			if (details.swappedWithDate) {
				ann.details = {
					...details,
					swappedWithDate: normalizeDateTypo(details.swappedWithDate, sentYear),
				};
			}
		} else if (ann.announcementType === "location_split") {
			const details = ann.details as LocationSplitPayload;
			ann.details = {
				...details,
				...(details.hostelBatches
					? { hostelBatches: expandBatchTokens(details.hostelBatches) }
					: {}),
				...(details.collegeBatches
					? { collegeBatches: expandBatchTokens(details.collegeBatches) }
					: {}),
			};
		}
	}
	return items;
}

export function applyNormalizedExtraction(
	ctx: PipelineContext,
	raw: unknown,
	errorMessage: string,
): void {
	if (!raw || typeof raw !== "object") {
		throw new Error(errorMessage);
	}
	const sentYear = ctx.job.sentAt.getFullYear();
	if (ctx.classification === "menu") {
		ctx.extractedMenu = normalizeMenuExtraction(raw as Pass1MenuExtractionOutput, sentYear);
		return;
	}
	if (ctx.classification === "announcement") {
		const rawObj = raw as { announcements?: Pass1AnnouncementItem[] };
		const list = Array.isArray(raw)
			? (raw as Pass1AnnouncementItem[])
			: (rawObj.announcements ?? [raw as Pass1AnnouncementItem]);
		ctx.extractedAnnouncements = {
			announcements: normalizeAnnouncementExtraction(list, sentYear),
		};
	}
}

export function recordPipelineStep(ctx: PipelineContext, params: RecordStepParams): void {
	const tokens = extractStepTokens(params.result);
	ctx.accumulator.recordStep({
		stepNumber: params.stepNumber,
		stepName: params.stepName,
		promptVersionId: params.promptVersionId,
		model: params.result.model ?? "deepseek-flash",
		startedAt: params.startedAt,
		finishedAt: params.finishedAt,
		...tokens,
		costUsd: calculateStepCostUsd(tokens, params.finishedAt),
		finishReason: params.result.finishReason ?? "stop",
		responseContent: resolveRawContent(params.result),
		reasoningContent:
			params.reasoningContent !== undefined
				? params.reasoningContent
				: resolveReasoningContent(params.result),
	});
}
