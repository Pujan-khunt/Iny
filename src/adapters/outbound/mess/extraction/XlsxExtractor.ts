/**
 * `read-excel-file`-backed implementation of `SpreadsheetExtractionPort`.
 * Enforces ZIP signature, byte/sheet/row/character bounds, UTC ISO date formatting,
 * and sparse column-letter cell coordinates outside `src/core/`.
 */

import readXlsxFile from "read-excel-file/node";
import type {
	SpreadsheetExtractionPort,
	SpreadsheetRow,
	SpreadsheetSheet,
} from "../../../../core/ports/SpreadsheetExtractionPort";

export interface RawXlsxSheet {
	readonly sheet: string;
	readonly data: readonly (readonly unknown[])[];
}

/** Injected workbook reader returning all sheets and raw cell rows from an XLSX buffer. */
export type XlsxReader = (xlsx: Buffer) => Promise<readonly RawXlsxSheet[]>;

const BYTE_LIMIT = 10 * 1024 * 1024;
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MAX_SHEETS = 10;
const MAX_ROWS_PER_SHEET = 500;
const MAX_TOTAL_CHARS = 32_000;

function columnIndexToLetter(index: number): string {
	let col = index + 1;
	let letters = "";
	while (col > 0) {
		const remainder = (col - 1) % 26;
		letters = String.fromCharCode(65 + remainder) + letters;
		col = Math.floor((col - 1) / 26);
	}
	return letters;
}

// read-excel-file parses Excel date cells into UTC midnight Date instances.
function formatUtcISODate(date: Date): string {
	const year = String(date.getUTCFullYear()).padStart(4, "0");
	const month = String(date.getUTCMonth() + 1).padStart(2, "0");
	const day = String(date.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function formatCellValue(value: unknown): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === "string") {
		const trimmed = value.replace(/\r\n/g, "\n").trim();
		return trimmed.length === 0 ? null : trimmed;
	}
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : formatUtcISODate(value);
	}
	if (typeof value === "number") {
		return Number.isFinite(value) ? String(value) : null;
	}
	if (typeof value === "boolean") {
		return value ? "TRUE" : "FALSE";
	}
	const fallback = String(value).replace(/\r\n/g, "\n").trim();
	return fallback.length === 0 ? null : fallback;
}

/** Extracts bounded, sparse column-indexed sheet data from `.xlsx` buffers. */
export class XlsxExtractor implements SpreadsheetExtractionPort {
	constructor(private readonly reader: XlsxReader = (xlsx) => readXlsxFile(xlsx)) {}

	/** Validates XLSX bounds and extracts non-empty sheets with 1-based row numbers. */
	async extractSheets(
		xlsx: Uint8Array,
		signal?: AbortSignal,
	): Promise<readonly SpreadsheetSheet[]> {
		signal?.throwIfAborted();
		if (
			xlsx.byteLength < ZIP_SIGNATURE.length ||
			xlsx.byteLength > BYTE_LIMIT ||
			!Buffer.from(xlsx.subarray(0, ZIP_SIGNATURE.length)).equals(ZIP_SIGNATURE)
		) {
			throw new Error("Invalid XLSX input or byte limit exceeded");
		}

		const buffer = Buffer.isBuffer(xlsx)
			? xlsx
			: Buffer.from(xlsx.buffer, xlsx.byteOffset, xlsx.byteLength);
		const rawSheets = await this.reader(buffer);
		signal?.throwIfAborted();

		const sheets: SpreadsheetSheet[] = [];
		let totalChars = 0;
		let budgetExhausted = false;

		for (const rawSheet of rawSheets.slice(0, MAX_SHEETS)) {
			signal?.throwIfAborted();
			const rows: SpreadsheetRow[] = [];

			for (let rowIndex = 0; rowIndex < rawSheet.data.length; rowIndex++) {
				if (rows.length >= MAX_ROWS_PER_SHEET) {
					break;
				}
				const rawRow = rawSheet.data[rowIndex];
				const cells: Record<string, string> = {};
				let rowChars = 0;

				for (let colIndex = 0; colIndex < rawRow.length; colIndex++) {
					const formatted = formatCellValue(rawRow[colIndex]);
					if (formatted === null) {
						continue;
					}
					cells[columnIndexToLetter(colIndex)] = formatted;
					rowChars += formatted.length;
				}

				if (rowChars === 0) {
					continue;
				}
				if (totalChars + rowChars > MAX_TOTAL_CHARS) {
					budgetExhausted = true;
					break;
				}

				totalChars += rowChars;
				rows.push({ row: rowIndex + 1, cells });
			}

			if (rows.length > 0) {
				sheets.push({ name: rawSheet.sheet, rows });
			}
			if (budgetExhausted) {
				break;
			}
		}

		return sheets;
	}
}
