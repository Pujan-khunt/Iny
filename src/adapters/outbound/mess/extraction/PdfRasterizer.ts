/**
 * Poppler-backed implementation of `PdfRasterizationPort`.
 * Isolates temporary PDF files, subprocess timeouts, `AbortSignal` cancellation,
 * pixel/byte limits, and PNG header validation outside `src/core/`.
 */

import type { ExecFileOptions } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import type { PdfRasterizationPort } from "../../../../core/ports/PdfRasterizationPort";

/** Injected Poppler execution with bounded duration, output, and invocation cancellation. */
export type CommandRunner = (
	file: string,
	args: readonly string[],
	options: ExecFileOptions & { timeout: number; signal?: AbortSignal },
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

interface PdfInspection {
	readonly widthPoints: number;
	readonly heightPoints: number;
}

const BYTE_LIMIT = 32 * 1024 * 1024;
const PIXEL_LIMIT = 50_000_000;
const MAX_EXTRACTED_TEXT_CHARS = 16_000;
const COMMAND_TIMEOUT_MS = 30_000;
const PDF_INFO_MAX_BUFFER_BYTES = 64 * 1024;
const PDF_TEXT_MAX_BUFFER_BYTES = 128 * 1024;
const PNG_SIGNATURE_HEX = "89504e470d0a1a0a";
const PNG_IEND_CHUNK_HEX = "0000000049454e44ae426082";

/**
 * Valid PNG bit depths indexed by IHDR color type (RFC 2083):
 * 0 = grayscale, 2 = RGB, 3 = indexed palette, 4 = grayscale+alpha, 6 = RGBA.
 */
const ALLOWED_PNG_BIT_DEPTHS_BY_COLOR_TYPE: readonly (readonly number[])[] = [
	[1, 2, 4, 8, 16],
	[],
	[8, 16],
	[1, 2, 4, 8],
	[8, 16],
	[],
	[8, 16],
];

class MissingPopplerBinaryError extends Error {
	constructor(binary: string) {
		super(`${binary} binary not found; install poppler-utils`);
	}
}

function isEnoentError(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Renders complete first PDF pages and extracts first-page embedded text via native Poppler tools. */
export class PdfRasterizer implements PdfRasterizationPort {
	constructor(private readonly runner: CommandRunner) {}

	/** Rasterizes the first PDF page into bounded PNG bytes at the requested DPI (default 600). */
	async rasterize(pdf: Uint8Array, dpi = 600, signal?: AbortSignal): Promise<Buffer> {
		if (!Number.isFinite(dpi) || dpi <= 0) {
			throw new Error("Invalid PDF render DPI");
		}
		return this.withPdf(pdf, signal, async (pdfPath) => {
			const inspection = await this.inspectPath(pdfPath, signal);
			// pdfinfo rounds both MediaBox endpoints to 0.01 points, so each extent has ±0.01 uncertainty.
			const ranges = [inspection.widthPoints, inspection.heightPoints].map((points) =>
				[-0.01, 0.01].map((delta) => Math.max(1, Math.ceil(((points + delta) * dpi) / 72))),
			);
			this.checkPixels(ranges[0][1], ranges[1][1]);
			const prefix = path.join(path.dirname(pdfPath), "page");
			await this.run(
				"pdftoppm",
				["-png", "-r", String(dpi), "-f", "1", "-l", "1", "-singlefile", pdfPath, prefix],
				signal,
			);
			const pngPath = `${prefix}.png`;
			if ((await fs.stat(pngPath)).size > BYTE_LIMIT) {
				throw new Error("PNG byte limit exceeded");
			}
			const pngBytes = await fs.readFile(pngPath, { signal });
			const [widthPixels, heightPixels] = this.readPng(pngBytes);
			const pixels = [widthPixels, heightPixels];
			if (pixels.some((value, axis) => value < ranges[axis][0] || value > ranges[axis][1])) {
				throw new Error("PNG geometry mismatch");
			}
			return pngBytes;
		});
	}

	/**
	 * Extracts embedded text from the first PDF page via `pdftotext` as a best-effort spelling reference.
	 * Returns `null` for image-only/scanned PDFs or non-fatal extraction errors; rethrows cancellation
	 * and missing-binary errors.
	 */
	async extractText(pdf: Uint8Array, signal?: AbortSignal): Promise<string | null> {
		return this.withPdf(pdf, signal, async (pdfPath) => {
			try {
				const raw = await this.run(
					"pdftotext",
					["-f", "1", "-l", "1", "-layout", pdfPath, "-"],
					signal,
					PDF_TEXT_MAX_BUFFER_BYTES,
				);
				const normalized = raw.replace(/\r\n/g, "\n").trim();
				if (normalized.length === 0) {
					return null;
				}
				return normalized.length > MAX_EXTRACTED_TEXT_CHARS
					? normalized.slice(0, MAX_EXTRACTED_TEXT_CHARS)
					: normalized;
			} catch (error) {
				if (signal?.aborted || error instanceof MissingPopplerBinaryError) {
					throw error;
				}
				return null;
			}
		});
	}

	private async withPdf<T>(
		pdf: Uint8Array,
		signal: AbortSignal | undefined,
		operation: (pdfPath: string) => Promise<T>,
	): Promise<T> {
		signal?.throwIfAborted();
		if (
			pdf.byteLength < 5 ||
			pdf.byteLength > BYTE_LIMIT ||
			Buffer.from(pdf.subarray(0, 5)).toString("ascii") !== "%PDF-"
		) {
			throw new Error("Invalid PDF input or byte limit exceeded");
		}
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "iny-pdf-"));
		try {
			const pdfPath = path.join(directory, "input.pdf");
			await fs.writeFile(pdfPath, pdf, { signal });
			return await operation(pdfPath);
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	}

	private async run(
		file: string,
		args: readonly string[],
		signal?: AbortSignal,
		maxBuffer = PDF_INFO_MAX_BUFFER_BYTES,
	): Promise<string> {
		signal?.throwIfAborted();
		try {
			const result = await this.runner(file, args, {
				timeout: COMMAND_TIMEOUT_MS,
				signal,
				maxBuffer,
				killSignal: "SIGKILL",
				env: { ...process.env, LC_ALL: "C" },
			});
			signal?.throwIfAborted();
			return result.stdout.toString();
		} catch (error) {
			if (isEnoentError(error)) {
				throw new MissingPopplerBinaryError(file);
			}
			throw error;
		}
	}

	private async inspectPath(pdfPath: string, signal?: AbortSignal): Promise<PdfInspection> {
		const output = await this.run("pdfinfo", ["-f", "1", "-l", "1", "-box", pdfPath], signal);
		const field = (pattern: RegExp) => pattern.exec(output)?.[1] ?? "";
		const pageCount = Number.parseInt(field(/^Pages:\s+(\d+)\s*$/m), 10);
		const rawMediaBox = field(/^Page\s+1 MediaBox:\s+(.+)$/m).trim();
		const box = rawMediaBox.length > 0 ? rawMediaBox.split(/\s+/).map(Number) : [];
		const rotation = Number.parseInt(field(/^Page\s+1 rot:\s+(-?\d+)\s*$/m), 10);
		if (
			!Number.isSafeInteger(pageCount) ||
			pageCount < 1 ||
			box.length !== 4 ||
			!box.every(Number.isFinite) ||
			!Number.isSafeInteger(rotation) ||
			rotation % 90 !== 0
		) {
			throw new Error("Invalid PDF inspection metadata");
		}
		const width = box[2] - box[0];
		const height = box[3] - box[1];
		if (width <= 0 || height <= 0) {
			throw new Error("Invalid PDF geometry");
		}
		const [widthPoints, heightPoints] = rotation % 180 !== 0 ? [height, width] : [width, height];
		return { widthPoints, heightPoints };
	}

	private checkPixels(width: number, height: number): void {
		if (
			![width, height].every((value) => Number.isSafeInteger(value) && value > 0) ||
			width * height > PIXEL_LIMIT
		) {
			throw new Error("PDF/PNG pixel limit exceeded");
		}
	}

	private readPng(png: Buffer): readonly [number, number] {
		// Minimum valid PNG: 8-byte signature + 25-byte IHDR chunk + 12-byte IEND chunk = 45 bytes.
		if (
			png.length < 45 ||
			png.subarray(0, 8).toString("hex") !== PNG_SIGNATURE_HEX ||
			png.readUInt32BE(8) !== 13 ||
			png.toString("ascii", 12, 16) !== "IHDR"
		) {
			throw new Error("Invalid PNG metadata");
		}
		if (
			crc32(png.subarray(12, 29)) !== png.readUInt32BE(29) ||
			png.subarray(-12).toString("hex") !== PNG_IEND_CHUNK_HEX
		) {
			throw new Error("Invalid PNG metadata");
		}
		this.checkPngFormat(png);
		const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
		this.checkPixels(width, height);
		return [width, height];
	}

	private checkPngFormat(png: Buffer): void {
		// IHDR payload offsets inside the full file: 24=bit depth, 25=color type, 26=compression(0), 27=filter(0), 28=interlace(0|1).
		const bitDepth = png[24];
		const colorType = png[25];
		const compression = png[26];
		const filter = png[27];
		const interlace = png[28];
		if (
			!ALLOWED_PNG_BIT_DEPTHS_BY_COLOR_TYPE[colorType]?.includes(bitDepth) ||
			compression !== 0 ||
			filter !== 0 ||
			interlace > 1
		) {
			throw new Error("Invalid PNG metadata");
		}
	}
}
