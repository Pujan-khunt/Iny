import { describe, expect, it, vi } from "vitest";
import type {
	MediaMessInboxJob,
	MessInboxJob,
	TextMessInboxJob,
} from "../../../../src/core/entities/MessInboxJob";
import type { PdfRasterizationPort } from "../../../../src/core/ports/PdfRasterizationPort";
import { ModalityPreparer } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

function createJob(
	overrides: Partial<TextMessInboxJob> | Partial<MediaMessInboxJob> = {},
): MessInboxJob {
	const base = {
		id: overrides.id ?? "wamid-test-123",
		textBody:
			overrides.textBody !== undefined
				? overrides.textBody
				: "Today lunch in hostel for all batches",
		sentAt: overrides.sentAt ?? new Date("2026-11-20T10:00:00Z"),
		attemptCount: overrides.attemptCount ?? 1,
	};
	if (overrides.messageType === "media") {
		return {
			...base,
			messageType: "media",
			mediaBuffer: overrides.mediaBuffer ?? Buffer.from(""),
			mediaMimeType: overrides.mediaMimeType ?? "application/octet-stream",
		};
	}
	return { ...base, messageType: "text" };
}

function createMockRasterizer(overrides: Partial<PdfRasterizationPort> = {}): PdfRasterizationPort {
	return {
		rasterize: vi.fn().mockResolvedValue(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
		extractText: vi.fn().mockResolvedValue(null),
		...overrides,
	};
}

describe("ModalityPreparer", () => {
	it("normalizes text body without mutating source job and preserves null textBody", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);

		const textJob = createJob({
			messageType: "text",
			textBody: "  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n",
		});
		const preparedText = await preparer.prepare(textJob);
		expect(preparedText).toEqual({
			textBody: "Breakfast: Poha \n Lunch: Rice and Dal",
			rasterizedPages: [],
			extractedPdfText: null,
		});
		expect(textJob.textBody).toBe("  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n");

		const nullTextJob = createJob({ messageType: "text", textBody: null });
		expect(await preparer.prepare(nullTextJob)).toEqual({
			textBody: null,
			rasterizedPages: [],
			extractedPdfText: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
	});

	it("passes through image buffers for image/* media with optional caption", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const imageBuffer = Buffer.from("fake-jpeg-data");

		const withCaption = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: "image/jpeg",
				mediaBuffer: imageBuffer,
				textBody: "\r\n Special Dinner Menu  \r\n",
			}),
		);
		expect(withCaption).toEqual({
			textBody: "Special Dinner Menu",
			rasterizedPages: [imageBuffer],
			extractedPdfText: null,
		});

		const withoutCaption = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: "image/png",
				mediaBuffer: imageBuffer,
				textBody: null,
			}),
		);
		expect(withoutCaption).toEqual({
			textBody: null,
			rasterizedPages: [imageBuffer],
			extractedPdfText: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
	});

	it("rasterizes PDF at 300 DPI and extracts embedded text", async () => {
		const renderedPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
		const rasterizer = createMockRasterizer({
			rasterize: vi.fn().mockResolvedValue(renderedPng),
			extractText: vi.fn().mockResolvedValue("LOBIYA MASALA\nDAL METHI"),
		});
		const preparer = new ModalityPreparer(rasterizer);
		const pdfBuffer = Buffer.from("%PDF-1.4 mock content");

		const prepared = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: "application/pdf",
				mediaBuffer: pdfBuffer,
				textBody: "  Weekly mess schedule \r\n",
			}),
		);

		expect(rasterizer.rasterize).toHaveBeenCalledWith(pdfBuffer, 300, undefined);
		expect(rasterizer.extractText).toHaveBeenCalledWith(pdfBuffer, undefined);
		expect(prepared).toEqual({
			textBody: "Weekly mess schedule",
			rasterizedPages: [renderedPng],
			extractedPdfText: "LOBIYA MASALA\nDAL METHI",
		});
	});

	it("ignores non-image non-pdf media without rasterization", async () => {
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);

		const prepared = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: "audio/ogg",
				mediaBuffer: Buffer.from("audio-bytes"),
				textBody: "Voice note caption",
			}),
		);

		expect(prepared).toEqual({
			textBody: "Voice note caption",
			rasterizedPages: [],
			extractedPdfText: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
	});

	it("respects pre-aborted signal and aborts between rasterize and extractText", async () => {
		const preAborted = new AbortController();
		preAborted.abort();
		const rasterizer = createMockRasterizer();
		const preparer = new ModalityPreparer(rasterizer);
		const pdfJob = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("%PDF-1.4"),
		});

		await expect(preparer.prepare(pdfJob, preAborted.signal)).rejects.toThrow();
		expect(rasterizer.rasterize).not.toHaveBeenCalled();

		const midFlight = new AbortController();
		const midFlightRasterizer = createMockRasterizer({
			rasterize: vi.fn().mockImplementation(async () => {
				midFlight.abort();
				return Buffer.from([1, 2, 3]);
			}),
		});
		await expect(
			new ModalityPreparer(midFlightRasterizer).prepare(pdfJob, midFlight.signal),
		).rejects.toThrow();
		expect(midFlightRasterizer.extractText).not.toHaveBeenCalled();
	});
});
