/**
 * Prepares multimodal inputs (`PreparedMedia`) from a claimed `MessInboxJob` by normalizing
 * text bodies, passing through images, rasterizing/extracting text from PDFs, and extracting
 * sparse sheet rows from `.xlsx` spreadsheets without mutating the source job.
 */
import type { MessInboxJob } from "../../entities/MessInboxJob";
import type { PdfRasterizationPort } from "../../ports/PdfRasterizationPort";
import type {
	SpreadsheetExtractionPort,
	SpreadsheetSheet,
} from "../../ports/SpreadsheetExtractionPort";

const PDF_RASTER_DPI = 300;
const PDF_MIME_TYPE = "application/pdf";
const XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type ExtractedDocument =
	| { readonly kind: "pdf_text"; readonly text: string }
	| { readonly kind: "spreadsheet"; readonly sheets: readonly SpreadsheetSheet[] };

export interface PreparedMedia {
	readonly textBody: string | null;
	readonly rasterizedPages: readonly Buffer[];
	readonly extractedDocument: ExtractedDocument | null;
}

function normalizeText(text: string): string {
	return text.trim().replace(/\r\n/g, "\n");
}

function normalizeMimeType(mimeType: string): string {
	return mimeType.split(";", 1)[0].trim().toLowerCase();
}

export class ModalityPreparer {
	constructor(
		private readonly rasterizer: PdfRasterizationPort,
		private readonly spreadsheetExtractor: SpreadsheetExtractionPort,
	) {}

	async prepare(job: MessInboxJob, signal?: AbortSignal): Promise<PreparedMedia> {
		signal?.throwIfAborted();

		const textBody = job.textBody === null ? null : normalizeText(job.textBody);
		if (job.messageType !== "media") {
			return { textBody, rasterizedPages: [], extractedDocument: null };
		}

		const mimeType = normalizeMimeType(job.mediaMimeType);

		if (mimeType === PDF_MIME_TYPE) {
			const pngBytes = await this.rasterizer.rasterize(job.mediaBuffer, PDF_RASTER_DPI, signal);
			signal?.throwIfAborted();
			const pdfText = await this.rasterizer.extractText(job.mediaBuffer, signal);
			signal?.throwIfAborted();
			const extractedDocument: ExtractedDocument | null =
				pdfText !== null && pdfText.length > 0 ? { kind: "pdf_text", text: pdfText } : null;
			return { textBody, rasterizedPages: [pngBytes], extractedDocument };
		}

		if (mimeType === XLSX_MIME_TYPE) {
			const sheets = await this.spreadsheetExtractor.extractSheets(job.mediaBuffer, signal);
			signal?.throwIfAborted();
			const extractedDocument: ExtractedDocument | null =
				sheets.length > 0 ? { kind: "spreadsheet", sheets } : null;
			return { textBody, rasterizedPages: [], extractedDocument };
		}

		if (mimeType.startsWith("image/")) {
			return { textBody, rasterizedPages: [job.mediaBuffer], extractedDocument: null };
		}

		return { textBody, rasterizedPages: [], extractedDocument: null };
	}
}
