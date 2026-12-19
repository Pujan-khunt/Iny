import { describe, expect, it, vi } from "vitest";
import type { JsonLLMPort, JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import { ExecutionAccumulator } from "../../../../src/core/services/mess-ingestion/ExecutionAccumulator";
import type { ExtractedPayload } from "../../../../src/core/services/mess-ingestion/MessExtraction";
import {
	MessPipelinePass2Verify,
	type VerificationResult,
} from "../../../../src/core/services/mess-ingestion/MessPipelinePass2Verify";
import type { PreparedMedia } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

function createMedia(overrides: Partial<PreparedMedia> = {}): PreparedMedia {
	return {
		textBody: "Weekly menu attached",
		rasterizedPages: [],
		extractedDocument: null,
		...overrides,
	};
}

function createMenuPayload(): ExtractedPayload {
	return {
		kind: "menu",
		data: {
			vendor: "cheftalk_regular",
			slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Rice", "Dal"] }],
		},
	};
}

function createMockPromptRegistry(): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockResolvedValue({
			id: 201,
			promptText: "Prompt for mess_ingestion:verify",
			version: 1,
			sha256: "sha-verify",
		}),
	};
}

function createMockLlm(response: Partial<JsonLLMResponse> = {}): JsonLLMPort {
	return {
		completeJson: vi.fn().mockResolvedValue({
			rawContent: JSON.stringify(response.data ?? {}),
			data: response.data ?? {
				status: "no_issues",
				summary: "Extraction matches source",
				discrepancies: [],
			},
			usage: {
				cachedPromptTokens: 1500,
				uncachedPromptTokens: 250,
				completionTokens: 60,
				reasoningTokens: 15,
			},
			finishReason: "stop",
			model: "deepseek-flash",
			...response,
		}),
	};
}

describe("MessPipelinePass2Verify", () => {
	const sentAt = new Date("2026-11-20T10:00:00Z");

	const verdictCases: ReadonlyArray<{
		readonly label: string;
		readonly output: VerificationResult;
	}> = [
		{
			label: "no_issues",
			output: { status: "no_issues", summary: "Matches source", discrepancies: [] },
		},
		{
			label: "repair_required",
			output: {
				status: "repair_required",
				summary: "Missed dinner slot",
				discrepancies: [
					{
						field: "slots[1]",
						issueType: "omission",
						observation: "Dinner missing",
						fixSuggestion: "Add dinner",
					},
				],
			},
		},
		{
			label: "unfixable",
			output: {
				status: "unfixable",
				summary: "Image is blurry",
				discrepancies: [
					{
						field: "media",
						issueType: "illegible_source",
						observation: "Unreadable resolution",
					},
				],
			},
		},
	];

	it.each(verdictCases)(
		"returns $label verdict and records step 3 telemetry",
		async ({ output }) => {
			const pass2 = new MessPipelinePass2Verify(
				createMockLlm({ data: output }),
				createMockPromptRegistry(),
			);
			const accumulator = new ExecutionAccumulator();

			const result = await pass2.verify(sentAt, createMedia(), createMenuPayload(), accumulator);

			expect(result).toEqual(output);
			const steps = accumulator.getSteps();
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatchObject({
				stepNumber: 3,
				stepName: "verify",
				promptVersionId: 201,
				model: "deepseek-flash",
			});
			expect(steps[0]?.costUsd).toBeGreaterThan(0);
		},
	);

	it("formats menu vs wrapped announcement extractionUnderAudit and forwards rasterizedPages", async () => {
		const page = Buffer.from("page-1");
		const llm = createMockLlm();
		const pass2 = new MessPipelinePass2Verify(llm, createMockPromptRegistry());

		const menuPayload = createMenuPayload();
		await pass2.verify(
			sentAt,
			createMedia({
				rasterizedPages: [page],
				extractedDocument: { kind: "pdf_text", text: "RICE" },
			}),
			menuPayload,
			new ExecutionAccumulator(),
		);
		expect(llm.completeJson).toHaveBeenCalledWith({
			systemPrompt: "Prompt for mess_ingestion:verify",
			input: {
				source: {
					sentAt: "2026-11-20 15:30 IST",
					textBody: "Weekly menu attached",
					pdfEmbeddedText: "RICE",
				},
				extractionUnderAudit: menuPayload.data,
			},
			images: [page],
			signal: undefined,
		});

		const annPayload: ExtractedPayload = {
			kind: "announcement",
			data: [
				{
					announcementType: "dish_update",
					mealDate: "2026-11-20",
					mealSlot: "lunch",
					vendor: null,
					details: { changeType: "addition", addedItem: "Payasam" },
				},
			],
		};
		await pass2.verify(sentAt, createMedia(), annPayload, new ExecutionAccumulator());
		expect(llm.completeJson).toHaveBeenLastCalledWith(
			expect.objectContaining({
				input: expect.objectContaining({
					extractionUnderAudit: { announcements: annPayload.data },
				}),
				images: undefined,
			}),
		);
	});

	it("parses rawContent fallback, defaults null/omitted summary & discrepancies, and preserves JSON reasoning", async () => {
		const pass2 = new MessPipelinePass2Verify(
			createMockLlm({
				data: undefined,
				rawContent: JSON.stringify({
					status: "no_issues",
					summary: null,
					discrepancies: null,
					reasoning: "Checked all slots",
				}),
			}),
			createMockPromptRegistry(),
		);
		const accumulator = new ExecutionAccumulator();

		const result = await pass2.verify(sentAt, createMedia(), createMenuPayload(), accumulator);

		expect(result).toEqual({ status: "no_issues", summary: "", discrepancies: [] });
		expect(accumulator.getSteps()[0]?.reasoningContent).toBe("Checked all slots");
	});

	it("throws Zod diagnostic error on invalid status/issueType and respects AbortSignal", async () => {
		const invalidStatusPass2 = new MessPipelinePass2Verify(
			createMockLlm({ data: { status: "unknown_status", summary: "bad", discrepancies: [] } }),
			createMockPromptRegistry(),
		);
		const acc1 = new ExecutionAccumulator();
		await expect(
			invalidStatusPass2.verify(sentAt, createMedia(), createMenuPayload(), acc1),
		).rejects.toThrow(/Pass 2 verification: status:/);
		expect(acc1.getSteps()).toHaveLength(0);

		const invalidIssuePass2 = new MessPipelinePass2Verify(
			createMockLlm({
				data: {
					status: "repair_required",
					summary: "bad issue",
					discrepancies: [{ field: "x", issueType: "unknown_issue", observation: "bad" }],
				},
			}),
			createMockPromptRegistry(),
		);
		await expect(
			invalidIssuePass2.verify(
				sentAt,
				createMedia(),
				createMenuPayload(),
				new ExecutionAccumulator(),
			),
		).rejects.toThrow(/Pass 2 verification: discrepancies\.0\.issueType:/);

		const preAborted = new AbortController();
		preAborted.abort();
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		await expect(
			new MessPipelinePass2Verify(llm, promptRegistry).verify(
				sentAt,
				createMedia(),
				createMenuPayload(),
				new ExecutionAccumulator(),
				preAborted.signal,
			),
		).rejects.toThrow();
		expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
		expect(llm.completeJson).not.toHaveBeenCalled();

		const active = new AbortController();
		await new MessPipelinePass2Verify(llm, promptRegistry).verify(
			sentAt,
			createMedia(),
			createMenuPayload(),
			new ExecutionAccumulator(),
			active.signal,
		);
		expect(llm.completeJson).toHaveBeenCalledWith(
			expect.objectContaining({ signal: active.signal }),
		);
	});
});
