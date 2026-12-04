import { describe, expect, it, vi } from "vitest";
import { ModalityPreparer } from "../../../src/core/services/ModalityPreparer";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type {
	PdfRasterizationPort,
	PdfPageRender,
} from "../../../src/core/ports/PdfRasterizationPort";

function createJob(overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {}) {
	return new MessInboxJob({
		id: "wamid-test-123",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "text",
		textBody: "Today lunch in hostel for all batches",
		mediaBuffer: null,
		mediaMimeType: null,
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		...overrides,
	});
}

function createMockRasterizer(overrides: Partial<PdfRasterizationPort> = {}): PdfRasterizationPort {
	return {
		inspect: vi.fn(),
		renderFirstPage: vi.fn().mockResolvedValue({
			pngBytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
			widthPixels: 800,
			heightPixels: 600,
			dpi: 300,
			elapsedMs: 25,
		} satisfies PdfPageRender),
		...overrides,
	};
}

describe("ModalityPreparer", () => {
	it("normalizes text body on text message by trimming and canonicalizing crlf to lf", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const job = createJob({
			messageType: "text",
			textBody: "  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n Dinner: Roti  \r\n",
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.normalizedTextBody).toBe("Breakfast: Poha \n Lunch: Rice and Dal \n Dinner: Roti");
		expect(ctx.job.textBody).toBe(
			"  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n Dinner: Roti  \r\n",
		);
		expect(ctx.rasterizedPages).toEqual([]);
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("leaves null text body as null for text message without throwing", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const job = createJob({
			messageType: "text",
			textBody: null,
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.normalizedTextBody).toBeNull();
		expect(ctx.job.textBody).toBeNull();
		expect(ctx.rasterizedPages).toEqual([]);
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("normalizes caption and directly places image buffer into rasterizedPages", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const imageBuffer = Buffer.from("fake-jpeg-data");
		const job = createJob({
			messageType: "media",
			mediaMimeType: "image/jpeg",
			mediaBuffer: imageBuffer,
			textBody: "\r\n Special Dinner Menu  \r\n",
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.normalizedTextBody).toBe("Special Dinner Menu");
		expect(ctx.rasterizedPages).toHaveLength(1);
		expect(ctx.rasterizedPages[0]).toBe(imageBuffer);
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("handles image message without textBody caption", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const imageBuffer = Buffer.from("fake-png-data");
		const job = createJob({
			messageType: "media",
			mediaMimeType: "image/png",
			mediaBuffer: imageBuffer,
			textBody: null,
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.job.textBody).toBeNull();
		expect(ctx.rasterizedPages).toEqual([imageBuffer]);
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("rasterizes PDF message at 300 DPI and stores rendered PNG buffer", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const pdfBuffer = Buffer.from("%PDF-1.4 mock content");
		const job = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: pdfBuffer,
			textBody: "  Weekly mess schedule \r\n",
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.normalizedTextBody).toBe("Weekly mess schedule");
		expect(rasterizer.renderFirstPage).toHaveBeenCalledTimes(1);
		expect(rasterizer.renderFirstPage).toHaveBeenCalledWith(pdfBuffer, 300, undefined);
		expect(ctx.rasterizedPages).toHaveLength(1);
		expect(Buffer.isBuffer(ctx.rasterizedPages[0])).toBe(true);
		expect(ctx.rasterizedPages[0]).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
	});

	it("passes AbortSignal to rasterizer and respects pre-aborted signal", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const controller = new AbortController();
		controller.abort();

		const job = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("%PDF-1.4"),
		});
		const ctx = new PipelineContext(job);

		await expect(preparer.prepare(ctx, controller.signal)).rejects.toThrow();
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("propagates cancellation if aborted while rasterizing PDF", async () => {
		const controller = new AbortController();
		const rasterizer = createMockRasterizer({
			renderFirstPage: vi.fn().mockImplementation((_buf, _dpi, signal) => {
				controller.abort();
				signal?.throwIfAborted();
				return Promise.resolve({
					pngBytes: new Uint8Array([1, 2, 3]),
					widthPixels: 100,
					heightPixels: 100,
					dpi: 300,
					elapsedMs: 5,
				});
			}),
		});
		const preparer = new ModalityPreparer(rasterizer);
		const job = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("%PDF-1.4"),
		});
		const ctx = new PipelineContext(job);

		await expect(preparer.prepare(ctx, controller.signal)).rejects.toThrow();
	});

	it("ignores non-image non-pdf media without rasterization", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const audioBuffer = Buffer.from("audio-bytes");
		const job = createJob({
			messageType: "media",
			mediaMimeType: "audio/ogg",
			mediaBuffer: audioBuffer,
			textBody: "Voice note caption",
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.normalizedTextBody).toBe("Voice note caption");
		expect(ctx.rasterizedPages).toEqual([]);
		expect(ctx.extractedPdfText).toBeNull();
		expect(rasterizer.renderFirstPage).not.toHaveBeenCalled();
	});

	it("populates extractedPdfText for PDF media when extractFirstPageText is supported", async () => {
		const rasterizer = createMockRasterizer({
			extractFirstPageText: vi.fn().mockResolvedValue("LOBIYA MASALA\nDAL METHI"),
		});
		const preparer = new ModalityPreparer(rasterizer);
		const job = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("%PDF-1.4"),
			textBody: "Weekly menu",
		});
		const ctx = new PipelineContext(job);

		await preparer.prepare(ctx);

		expect(ctx.rasterizedPages).toHaveLength(1);
		expect(ctx.extractedPdfText).toBe("LOBIYA MASALA\nDAL METHI");
		expect(rasterizer.extractFirstPageText).toHaveBeenCalledWith(job.mediaBuffer, undefined);
	});
});
