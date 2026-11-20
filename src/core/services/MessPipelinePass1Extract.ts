import type { LLMPort, StructuredLLMResponse } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import type { PipelineContext } from "../entities/PipelineContext";
import type { Pass1MenuExtractionOutput, Pass1AnnouncementItem } from "../entities/PipelineContext";
import type { LocationSplitPayload, MealSwapPayload } from "../entities/MessAnnouncementEntity";
import { BatchTokenNormalizer } from "./BatchTokenNormalizer";
import { calculateStepCostUsd, StepTokens } from "./ExecutionAccumulator";

const NON_VEG_REGEX = /\b(egg|eggs|omelet|omelette|chicken|fish|mutton|meat|prawn|keema)\b/i;

function normalizeDateTypo(dateStr: string, sentYear: number): string {
	if (!dateStr) return dateStr;
	return dateStr
		.replace(/^2029([-/])/, `${sentYear}$1`)
		.replace(/^(\d{1,2}[/-]\d{1,2}[/-])29$/, `$1${sentYear}`);
}

function formatPromptInput(ctx: PipelineContext): string {
	const p = [`Sent At: ${ctx.job.sentAt.toISOString()}`];
	if (ctx.job.mediaFilename) p.push(`Media Filename: ${ctx.job.mediaFilename}`);
	if (ctx.job.textBody) p.push(`Text Body: ${ctx.job.textBody}`);
	return p.join("\n\n");
}

function extractTokens(r: StructuredLLMResponse<unknown>): StepTokens {
	const u = r.usage;
	return {
		cachedPromptTokens: u?.cachedPromptTokens ?? 0,
		uncachedPromptTokens: u?.uncachedPromptTokens ?? 0,
		reasoningTokens: u?.reasoningTokens ?? 0,
		outputTokens: u?.completionTokens ?? 0,
	};
}

function normalizeMenu(data: Pass1MenuExtractionOutput, y: number) {
	if (data.weekStartDate) data.weekStartDate = normalizeDateTypo(data.weekStartDate, y);
	if (data.weekEndDate) data.weekEndDate = normalizeDateTypo(data.weekEndDate, y);
	for (const s of data.slots ?? []) s.mealDate = normalizeDateTypo(s.mealDate, y);
	const hasNonVeg = (data.slots ?? []).some((s) => s.items?.some((i) => NON_VEG_REGEX.test(i)));
	if (hasNonVeg) data.vendor = "cheftalk_regular";
	return data;
}

function normalizeAnnouncements(items: Pass1AnnouncementItem[], y: number) {
	for (const ann of items) {
		ann.mealDate = normalizeDateTypo(ann.mealDate, y);
		const s = ann.details as LocationSplitPayload & MealSwapPayload;
		if (s?.peerDate) s.peerDate = normalizeDateTypo(s.peerDate, y);
		if (s?.hostelBatches) s.hostelBatches = s.hostelBatches.map(BatchTokenNormalizer.normalize);
		if (s?.collegeBatches) s.collegeBatches = s.collegeBatches.map(BatchTokenNormalizer.normalize);
	}
	return items;
}

function parseAndApplyData(ctx: PipelineContext, res: StructuredLLMResponse<unknown>): void {
	const raw = res.data ?? (res.rawContent ? JSON.parse(res.rawContent) : null);
	if (!raw) throw new Error(`Failed to extract ${ctx.classification} from LLM response`);
	const y = ctx.job.sentAt.getFullYear();
	if (ctx.classification === "menu") {
		ctx.extractedMenu = normalizeMenu(raw as Pass1MenuExtractionOutput, y);
		return;
	}
	const list = Array.isArray(raw) ? raw : (raw.announcements ?? [raw]);
	ctx.extractedAnnouncements = { announcements: normalizeAnnouncements(list, y) };
}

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
		const key = ctx.classification === "menu" ? "weekly_menu" : "announcement";
		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", key);
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.generateStructuredResponse(
			prompt.promptText,
			formatPromptInput(ctx),
			{ signal, images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined },
		);
		const finishedAt = new Date();
		signal?.throwIfAborted();

		parseAndApplyData(ctx, result);
		this.recordStep(ctx, prompt.id, result, startedAt, finishedAt);
	}

	private recordStep(
		ctx: PipelineContext,
		pId: number,
		res: StructuredLLMResponse<unknown>,
		startedAt: Date,
		finishedAt: Date,
	): void {
		const t = extractTokens(res);
		ctx.accumulator.recordStep({
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: pId,
			model: res.model ?? "deepseek-flash",
			startedAt,
			finishedAt,
			...t,
			costUsd: calculateStepCostUsd(t, finishedAt),
			finishReason: res.finishReason ?? "stop",
			responseContent: res.rawContent ?? "",
			reasoningContent: (res.data as { reasoning?: string })?.reasoning ?? null,
		});
	}
}
