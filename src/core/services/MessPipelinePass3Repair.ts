import type { LLMPort, StructuredLLMResponse } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import type {
	PipelineContext,
	Pass1MenuExtractionOutput,
	Pass1AnnouncementItem,
} from "../entities/PipelineContext";
import { calculateStepCostUsd, StepTokens } from "./ExecutionAccumulator";

function formatRepairInput(ctx: PipelineContext): string {
	const source: Record<string, unknown> = { sentAt: ctx.job.sentAt.toISOString() };
	if (ctx.job.mediaFilename) source.mediaFilename = ctx.job.mediaFilename;
	if (ctx.job.textBody) source.textBody = ctx.job.textBody;
	const currentDraft = ctx.extractedMenu ?? ctx.extractedAnnouncements;
	return JSON.stringify({ source, currentDraft, discrepancies: ctx.discrepancies }, null, 2);
}

function extractTokens({ usage: u }: StructuredLLMResponse<unknown>): StepTokens {
	return {
		cachedPromptTokens: u?.cachedPromptTokens ?? 0,
		uncachedPromptTokens: u?.uncachedPromptTokens ?? 0,
		reasoningTokens: u?.reasoningTokens ?? 0,
		outputTokens: u?.completionTokens ?? 0,
	};
}

function applyRepairedOutput(ctx: PipelineContext, res: StructuredLLMResponse<unknown>): void {
	const data = res.data ?? (res.rawContent ? JSON.parse(res.rawContent) : null);
	if (!data) throw new Error("Failed to parse repair response");
	if (ctx.classification === "menu") {
		ctx.extractedMenu = data as Pass1MenuExtractionOutput;
	} else if (ctx.classification === "announcement") {
		const list = Array.isArray(data) ? data : (data.announcements ?? [data]);
		ctx.extractedAnnouncements = { announcements: list as Pass1AnnouncementItem[] };
	}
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

		applyRepairedOutput(ctx, result);
		this.recordStep(ctx, prompt.id, result, startedAt, finishedAt);
	}

	private recordStep(
		ctx: PipelineContext,
		promptId: number,
		res: StructuredLLMResponse<unknown>,
		startedAt: Date,
		finishedAt: Date,
	): void {
		const t = extractTokens(res);
		ctx.accumulator.recordStep({
			stepNumber: 4,
			stepName: "repair",
			promptVersionId: promptId,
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
