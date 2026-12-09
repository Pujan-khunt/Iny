/** Outbound port for PDF rasterization and embedded text extraction. */
export interface PdfRasterizationPort {
	/** Rasterizes the first PDF page into PNG bytes. */
	rasterize(pdf: Uint8Array, dpi?: number, signal?: AbortSignal): Promise<Buffer>;
	/** Extracts embedded text from the first PDF page, or returns `null` if unavailable or empty. */
	extractText(pdf: Uint8Array, signal?: AbortSignal): Promise<string | null>;
}
