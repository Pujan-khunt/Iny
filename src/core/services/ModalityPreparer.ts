/**
 * Pass-preparation step normalizing inbound text and rasterizing first-page PDF/image buffers
 * onto PipelineContext without mutating the source MessInboxJob.
 */
import type { PdfRasterizationPort } from "../ports/PdfRasterizationPort";
import type { PipelineContext } from "../entities/PipelineContext";

function normalizeText(text: string): string {
	return text.trim().replace(/\r\n/g, "\n");
}

export class ModalityPreparer {
	constructor(private readonly rasterizer: PdfRasterizationPort) {}

	async prepare(ctx: PipelineContext, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();

		const job = ctx.job;
		ctx.normalizedTextBody = job.textBody === null ? null : normalizeText(job.textBody);

		if (job.messageType === "media" && job.mediaBuffer) {
			if (job.mediaMimeType === "application/pdf") {
				const render = await this.rasterizer.renderFirstPage(job.mediaBuffer, 300, signal);
				signal?.throwIfAborted();
				ctx.rasterizedPages = [Buffer.from(render.pngBytes)];
				if (this.rasterizer.extractFirstPageText) {
					ctx.extractedPdfText = await this.rasterizer.extractFirstPageText(
						job.mediaBuffer,
						signal,
					);
					signal?.throwIfAborted();
				}
			} else if (job.mediaMimeType?.startsWith("image/")) {
				ctx.rasterizedPages = [job.mediaBuffer];
			}
		}
	}
}
