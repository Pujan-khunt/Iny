/**
 * Prepares multimodal inputs (`PreparedMedia`) from a claimed `MessInboxJob` by normalizing
 * text bodies, passing through images, and rasterizing/extracting text from PDFs without
 * mutating the source job.
 */
import type { MessInboxJob } from "../../entities/MessInboxJob";
import type { PdfRasterizationPort } from "../../ports/PdfRasterizationPort";

const PDF_RASTER_DPI = 300;

export interface PreparedMedia {
	readonly textBody: string | null;
	readonly rasterizedPages: readonly Buffer[];
	readonly extractedPdfText: string | null;
}

function normalizeText(text: string): string {
	return text.trim().replace(/\r\n/g, "\n");
}

export class ModalityPreparer {
	constructor(private readonly rasterizer: PdfRasterizationPort) {}

	async prepare(job: MessInboxJob, signal?: AbortSignal): Promise<PreparedMedia> {
		signal?.throwIfAborted();

		const textBody = job.textBody === null ? null : normalizeText(job.textBody);
		if (job.messageType !== "media") {
			return { textBody, rasterizedPages: [], extractedPdfText: null };
		}

		if (job.mediaMimeType === "application/pdf") {
			const pngBytes = await this.rasterizer.rasterize(job.mediaBuffer, PDF_RASTER_DPI, signal);
			signal?.throwIfAborted();
			const extractedPdfText = await this.rasterizer.extractText(job.mediaBuffer, signal);
			signal?.throwIfAborted();
			return { textBody, rasterizedPages: [pngBytes], extractedPdfText };
		}

		if (job.mediaMimeType.startsWith("image/")) {
			return { textBody, rasterizedPages: [job.mediaBuffer], extractedPdfText: null };
		}

		return { textBody, rasterizedPages: [], extractedPdfText: null };
	}
}
