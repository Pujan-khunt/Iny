import { describe, expect, it, vi } from "vitest";
import type {
	MediaMessInboxJob,
	MessInboxJob,
	TextMessInboxJob,
} from "../../../../src/core/entities/MessInboxJob";
import type { PdfRasterizationPort } from "../../../../src/core/ports/PdfRasterizationPort";
import type {
	SpreadsheetExtractionPort,
	SpreadsheetSheet,
} from "../../../../src/core/ports/SpreadsheetExtractionPort";
import { ModalityPreparer } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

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

function createMockSpreadsheetExtractor(
	overrides: Partial<SpreadsheetExtractionPort> = {},
): SpreadsheetExtractionPort {
	return {
		extractSheets: vi.fn().mockResolvedValue([]),
		...overrides,
	};
}

describe("ModalityPreparer", () => {
	it("normalizes text body without mutating source job and preserves null textBody", async () => {
		const rasterizer = createMockRasterizer();
		const spreadsheetExtractor = createMockSpreadsheetExtractor();
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);

		const textJob = createJob({
			messageType: "text",
			textBody: "  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n",
		});
		const preparedText = await preparer.prepare(textJob);
		expect(preparedText).toEqual({
			textBody: "Breakfast: Poha \n Lunch: Rice and Dal",
			rasterizedPages: [],
			extractedDocument: null,
		});
		expect(textJob.textBody).toBe("  Breakfast: Poha \r\n Lunch: Rice and Dal \r\n");

		const nullTextJob = createJob({ messageType: "text", textBody: null });
		expect(await preparer.prepare(nullTextJob)).toEqual({
			textBody: null,
			rasterizedPages: [],
			extractedDocument: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
		expect(spreadsheetExtractor.extractSheets).not.toHaveBeenCalled();
	});

	it("passes through image buffers for image/* media with optional caption", async () => {
		const rasterizer = createMockRasterizer();
		const spreadsheetExtractor = createMockSpreadsheetExtractor();
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);
		const imageBuffer = Buffer.from("fake-jpeg-data");

		const withCaption = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: "IMAGE/JPEG; charset=binary",
				mediaBuffer: imageBuffer,
				textBody: "\r\n Special Dinner Menu  \r\n",
			}),
		);
		expect(withCaption).toEqual({
			textBody: "Special Dinner Menu",
			rasterizedPages: [imageBuffer],
			extractedDocument: null,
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
			extractedDocument: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
		expect(spreadsheetExtractor.extractSheets).not.toHaveBeenCalled();
	});

	it("rasterizes PDF at 300 DPI and wraps non-empty embedded text as pdf_text", async () => {
		const renderedPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
		const rasterizer = createMockRasterizer({
			rasterize: vi.fn().mockResolvedValue(renderedPng),
			extractText: vi.fn().mockResolvedValue("LOBIYA MASALA\nDAL METHI"),
		});
		const spreadsheetExtractor = createMockSpreadsheetExtractor();
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);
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
			extractedDocument: { kind: "pdf_text", text: "LOBIYA MASALA\nDAL METHI" },
		});
		expect(spreadsheetExtractor.extractSheets).not.toHaveBeenCalled();
	});

	it("sets extractedDocument to null when PDF embedded text is null or empty", async () => {
		const renderedPng = Buffer.from([137, 80, 78, 71]);
		const pdfBuffer = Buffer.from("%PDF-1.4");

		for (const pdfText of [null, ""]) {
			const preparer = new ModalityPreparer(
				createMockRasterizer({
					rasterize: vi.fn().mockResolvedValue(renderedPng),
					extractText: vi.fn().mockResolvedValue(pdfText),
				}),
				createMockSpreadsheetExtractor(),
			);
			const prepared = await preparer.prepare(
				createJob({
					messageType: "media",
					mediaMimeType: "application/pdf",
					mediaBuffer: pdfBuffer,
				}),
			);
			expect(prepared.extractedDocument).toBeNull();
			expect(prepared.rasterizedPages).toEqual([renderedPng]);
		}
	});

	it("extracts XLSX spreadsheets using normalized MIME type without rasterizing pages", async () => {
		const sampleSheets: readonly SpreadsheetSheet[] = [
			{
				name: "Sheet1",
				rows: [
					{ row: 1, cells: { A: "Cheftalk Food and Hospitaliya Pvt Ltd" } },
					{ row: 2, cells: { D: "Jain Menu" } },
				],
			},
		];
		const rasterizer = createMockRasterizer();
		const spreadsheetExtractor = createMockSpreadsheetExtractor({
			extractSheets: vi.fn().mockResolvedValue(sampleSheets),
		});
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);
		const xlsxBuffer = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

		const prepared = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: `${XLSX_MIME.toUpperCase()}; charset=binary`,
				mediaBuffer: xlsxBuffer,
				textBody: "  Jain Menu for next week \r\n",
			}),
		);

		expect(spreadsheetExtractor.extractSheets).toHaveBeenCalledWith(xlsxBuffer, undefined);
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
		expect(prepared).toEqual({
			textBody: "Jain Menu for next week",
			rasterizedPages: [],
			extractedDocument: { kind: "spreadsheet", sheets: sampleSheets },
		});
	});

	it("sets extractedDocument to null when XLSX workbook has no non-empty sheets", async () => {
		const preparer = new ModalityPreparer(
			createMockRasterizer(),
			createMockSpreadsheetExtractor({ extractSheets: vi.fn().mockResolvedValue([]) }),
		);

		const prepared = await preparer.prepare(
			createJob({
				messageType: "media",
				mediaMimeType: XLSX_MIME,
				mediaBuffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
				textBody: "Empty workbook",
			}),
		);

		expect(prepared).toEqual({
			textBody: "Empty workbook",
			rasterizedPages: [],
			extractedDocument: null,
		});
	});

	it("ignores unsupported media MIME types without invoking extractors", async () => {
		const rasterizer = createMockRasterizer();
		const spreadsheetExtractor = createMockSpreadsheetExtractor();
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);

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
			extractedDocument: null,
		});
		expect(rasterizer.rasterize).not.toHaveBeenCalled();
		expect(spreadsheetExtractor.extractSheets).not.toHaveBeenCalled();
	});

	it("respects pre-aborted signal and mid-flight aborts for PDF and XLSX", async () => {
		const preAborted = new AbortController();
		preAborted.abort();
		const rasterizer = createMockRasterizer();
		const spreadsheetExtractor = createMockSpreadsheetExtractor();
		const preparer = new ModalityPreparer(rasterizer, spreadsheetExtractor);
		const pdfJob = createJob({
			messageType: "media",
			mediaMimeType: "application/pdf",
			mediaBuffer: Buffer.from("%PDF-1.4"),
		});

		await expect(preparer.prepare(pdfJob, preAborted.signal)).rejects.toThrow();
		expect(rasterizer.rasterize).not.toHaveBeenCalled();

		const midPdf = new AbortController();
		const midPdfRasterizer = createMockRasterizer({
			rasterize: vi.fn().mockImplementation(async () => {
				midPdf.abort();
				return Buffer.from([1, 2, 3]);
			}),
		});
		await expect(
			new ModalityPreparer(midPdfRasterizer, spreadsheetExtractor).prepare(pdfJob, midPdf.signal),
		).rejects.toThrow();
		expect(midPdfRasterizer.extractText).not.toHaveBeenCalled();

		const midPdfText = new AbortController();
		const midPdfTextRasterizer = createMockRasterizer({
			extractText: vi.fn().mockImplementation(async () => {
				midPdfText.abort();
				return "TEXT";
			}),
		});
		await expect(
			new ModalityPreparer(midPdfTextRasterizer, spreadsheetExtractor).prepare(
				pdfJob,
				midPdfText.signal,
			),
		).rejects.toThrow();

		const midXlsx = new AbortController();
		const xlsxJob = createJob({
			messageType: "media",
			mediaMimeType: XLSX_MIME,
			mediaBuffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
		});
		const midXlsxExtractor = createMockSpreadsheetExtractor({
			extractSheets: vi.fn().mockImplementation(async () => {
				midXlsx.abort();
				return [{ name: "Sheet1", rows: [{ row: 1, cells: { A: "POHA" } }] }];
			}),
		});
		await expect(
			new ModalityPreparer(rasterizer, midXlsxExtractor).prepare(xlsxJob, midXlsx.signal),
		).rejects.toThrow();
	});
});
