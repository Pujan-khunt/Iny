/**
 * Pipeline Pass 2: independently audits extracted menu/announcements against the source
 * message and emits a 3-state verdict (no_issues | repair_required | unfixable).
 */
import type {
	Pass2Discrepancy,
	Pass2IssueType,
	PipelineContext,
	VerificationStatus,
} from "../entities/PipelineContext";
import type { LLMPort } from "../ports/LLMPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import {
	buildSourceMetadata,
	parseStructuredData,
	recordPipelineStep,
} from "./MessPipelineHelpers";

export type { VerificationStatus, Pass2IssueType, Pass2Discrepancy };

export interface Pass2VerificationOutput {
	status: VerificationStatus;
	summary: string;
	discrepancies: Pass2Discrepancy[];
	reasoning?: string;
}

const VALID_STATUSES = new Set<VerificationStatus>(["no_issues", "repair_required", "unfixable"]);

function formatVerificationInput(ctx: PipelineContext): string {
	return JSON.stringify(
		{
			source: buildSourceMetadata(ctx),
			extractionUnderAudit: ctx.extractedMenu ?? ctx.extractedAnnouncements ?? null,
		},
		null,
		2,
	);
}

function validateVerificationOutput(data: Pass2VerificationOutput): Pass2VerificationOutput {
	if (!VALID_STATUSES.has(data.status)) {
		throw new Error(`Invalid verification status received: ${data.status}`);
	}
	return data;
}

export class MessPipelinePass2Verify {
	constructor(
		private readonly llm: LLMPort,
		private readonly promptRegistry: PromptRegistryPort,
	) {}

	async execute(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		if (ctx.classification === "unsupported") return;
		signal?.throwIfAborted();
		if (!this.llm.generateStructuredResponse) {
			throw new Error("LLM does not support structured response generation");
		}

		const prompt = await this.promptRegistry.getPrompt("mess_ingestion", "verify");
		signal?.throwIfAborted();

		const startedAt = new Date();
		const result = await this.llm.generateStructuredResponse<Pass2VerificationOutput>(
			prompt.promptText,
			formatVerificationInput(ctx),
			{ signal, images: ctx.rasterizedPages.length > 0 ? ctx.rasterizedPages : undefined },
		);
		const finishedAt = new Date();
		signal?.throwIfAborted();

		const raw = parseStructuredData<Pass2VerificationOutput>(
			result,
			"Invalid verification status received: undefined",
		);
		const output = validateVerificationOutput(raw);
		ctx.verificationStatus = output.status;
		ctx.verificationSummary = output.summary ?? "";
		ctx.discrepancies = output.discrepancies ?? [];

		recordPipelineStep(ctx, {
			stepNumber: 3,
			stepName: "verify",
			promptVersionId: prompt.id,
			result,
			startedAt,
			finishedAt,
		});
	}
}
