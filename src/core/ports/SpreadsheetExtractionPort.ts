/** Outbound port for extracting structured sheet rows from spreadsheet workbooks. */

export interface SpreadsheetRow {
	readonly row: number;
	readonly cells: Readonly<Record<string, string>>;
}

export interface SpreadsheetSheet {
	readonly name: string;
	readonly rows: readonly SpreadsheetRow[];
}

export interface SpreadsheetExtractionPort {
	/** Extracts non-empty sheets and sparse rows with 1-based Excel row indices. */
	extractSheets(xlsx: Uint8Array, signal?: AbortSignal): Promise<readonly SpreadsheetSheet[]>;
}
