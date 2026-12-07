import { describe, expect, it } from "vitest";
import type { MessInboxJob, TextMessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { ExecutionAccumulator } from "../../../src/core/services/ExecutionAccumulator";
import { createPipelineContext } from "../../../src/core/services/PipelineContext";

function createSampleJob(overrides: Partial<TextMessInboxJob> = {}): MessInboxJob {
	return {
		id: "wamid-test-123",
		messageType: "text",
		textBody: "Today lunch in hostel for all batches",
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		...overrides,
	};
}

describe("createPipelineContext", () => {
	it("initializes defaults, copies textBody, and retains job reference", () => {
		const job = createSampleJob();
		const ctx = createPipelineContext(job);

		expect(ctx.job).toBe(job);
		expect(ctx.normalizedTextBody).toBe(job.textBody);
		expect(ctx.classification).toBeNull();
		expect(ctx.rasterizedPages).toEqual([]);
		expect(ctx.extractedPdfText).toBeNull();
		expect(ctx.extractedMenu).toBeNull();
		expect(ctx.extractedAnnouncements).toBeNull();
		expect(ctx.verificationStatus).toBeNull();
		expect(ctx.verificationSummary).toBe("");
		expect(ctx.discrepancies).toEqual([]);
		expect(ctx.accumulator).toBeInstanceOf(ExecutionAccumulator);
	});
});
