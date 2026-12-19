import { describe, expect, it, vi } from "vitest";
import { crc32 } from "node:zlib";
import {
	XlsxExtractor,
	type RawXlsxSheet,
} from "../../../../../src/adapters/outbound/mess/extraction/XlsxExtractor";

const ZIP_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function fakeXlsxBuffer(extra = "dummy"): Buffer {
	return Buffer.concat([ZIP_HEADER, Buffer.from(extra)]);
}

function buildStoredZip(entries: Readonly<Record<string, string | Buffer>>): Buffer {
	const localChunks: Buffer[] = [];
	const centralChunks: Buffer[] = [];
	let offset = 0;

	for (const [name, rawContent] of Object.entries(entries)) {
		const nameBuf = Buffer.from(name, "utf8");
		const data = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(rawContent, "utf8");
		const crc = crc32(data) >>> 0;

		const localHeader = Buffer.alloc(30);
		localHeader.writeUInt32LE(0x04034b50, 0);
		localHeader.writeUInt16LE(20, 4);
		localHeader.writeUInt32LE(crc, 14);
		localHeader.writeUInt32LE(data.length, 18);
		localHeader.writeUInt32LE(data.length, 22);
		localHeader.writeUInt16LE(nameBuf.length, 26);

		localChunks.push(localHeader, nameBuf, data);

		const centralHeader = Buffer.alloc(46);
		centralHeader.writeUInt32LE(0x02014b50, 0);
		centralHeader.writeUInt16LE(20, 4);
		centralHeader.writeUInt16LE(20, 6);
		centralHeader.writeUInt32LE(crc, 16);
		centralHeader.writeUInt32LE(data.length, 20);
		centralHeader.writeUInt32LE(data.length, 24);
		centralHeader.writeUInt16LE(nameBuf.length, 28);
		centralHeader.writeUInt32LE(offset, 42);

		centralChunks.push(centralHeader, nameBuf);
		offset += localHeader.length + nameBuf.length + data.length;
	}

	const centralDir = Buffer.concat(centralChunks);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	const count = Object.keys(entries).length;
	eocd.writeUInt16LE(count, 8);
	eocd.writeUInt16LE(count, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);

	return Buffer.concat([...localChunks, centralDir, eocd]);
}

function buildMinimalXlsx(): Buffer {
	return buildStoredZip({
		"[Content_Types].xml":
			'<?xml version="1.0" encoding="UTF-8"?>' +
			'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
			'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
			'<Default Extension="xml" ContentType="application/xml"/>' +
			'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
			'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
			"</Types>",
		"_rels/.rels":
			'<?xml version="1.0" encoding="UTF-8"?>' +
			'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
			'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
			"</Relationships>",
		"xl/workbook.xml":
			'<?xml version="1.0" encoding="UTF-8"?>' +
			'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
			'<sheets><sheet name="Menu" sheetId="1" r:id="rId1"/></sheets>' +
			"</workbook>",
		"xl/_rels/workbook.xml.rels":
			'<?xml version="1.0" encoding="UTF-8"?>' +
			'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
			'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
			"</Relationships>",
		"xl/worksheets/sheet1.xml":
			'<?xml version="1.0" encoding="UTF-8"?>' +
			'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
			"<sheetData>" +
			'<row r="1"><c r="A1" t="inlineStr"><is><t>Cheftalk</t></is></c><c r="D1" t="inlineStr"><is><t>Jain Menu</t></is></c></row>' +
			'<row r="3"><c r="G3" t="inlineStr"><is><t>FRUITS</t></is></c><c r="H3"><v>42</v></c><c r="I3" t="b"><v>1</v></c></row>' +
			"</sheetData>" +
			"</worksheet>",
	});
}

describe("XlsxExtractor", () => {
	it.each([
		["empty buffer", Buffer.alloc(0)],
		["too short", Buffer.from([0x50, 0x4b, 0x03])],
		["non-zip signature", Buffer.from("%PDF-1.4")],
		["exceeds 10MB byte limit", Buffer.concat([ZIP_HEADER, Buffer.alloc(10 * 1024 * 1024 - 3)])],
	])("rejects invalid input: %s", async (_label, input) => {
		const reader = vi.fn();
		const extractor = new XlsxExtractor(reader);

		await expect(extractor.extractSheets(input)).rejects.toThrow(
			"Invalid XLSX input or byte limit exceeded",
		);
		expect(reader).not.toHaveBeenCalled();
	});

	it("accepts non-Buffer Uint8Array slices without copying extra surrounding bytes", async () => {
		const backing = new Uint8Array([0x00, 0x00, 0x50, 0x4b, 0x03, 0x04, 0x41, 0x42, 0xff]);
		const slice = backing.subarray(2, 8);
		const reader = vi.fn(async (buf: Buffer): Promise<readonly RawXlsxSheet[]> => {
			expect(Buffer.isBuffer(buf)).toBe(true);
			expect(buf.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x41, 0x42]))).toBe(true);
			return [{ sheet: "Sheet1", data: [["OK"]] }];
		});

		const sheets = await new XlsxExtractor(reader).extractSheets(slice);
		expect(sheets).toEqual([{ name: "Sheet1", rows: [{ row: 1, cells: { A: "OK" } }] }]);
	});

	it("respects pre-aborted and post-read AbortSignal", async () => {
		const preAborted = new AbortController();
		preAborted.abort();
		const reader = vi.fn();
		await expect(
			new XlsxExtractor(reader).extractSheets(fakeXlsxBuffer(), preAborted.signal),
		).rejects.toThrow();
		expect(reader).not.toHaveBeenCalled();

		const midFlight = new AbortController();
		const abortingReader = vi.fn(async () => {
			midFlight.abort();
			return [{ sheet: "Sheet1", data: [["POHA"]] }];
		});
		await expect(
			new XlsxExtractor(abortingReader).extractSheets(fakeXlsxBuffer(), midFlight.signal),
		).rejects.toThrow();
	});

	it("formats cell types, skips empty cells/rows/sheets, and preserves 1-based rows and column letters", async () => {
		const row29: unknown[] = new Array(28).fill(null);
		row29[0] = "  Poha\r\nSev  ";
		row29[25] = "ColZ";
		row29[26] = "ColAA";
		row29[27] = "ColAB";

		const extractor = new XlsxExtractor(async () => [
			{ sheet: "EmptySheet", data: [[null, "   ", "\r\n"]] },
			{
				sheet: "Menu",
				data: [
					[
						null,
						undefined,
						"   ",
						new Date("2026-12-20T00:00:00Z"),
						new Date("invalid"),
						0,
						42.5,
						Number.NaN,
						Number.POSITIVE_INFINITY,
						true,
						false,
						{ toString: () => " custom\r\nvalue " },
						{ toString: () => "   " },
					],
					[],
					row29,
				],
			},
		]);

		const sheets = await extractor.extractSheets(fakeXlsxBuffer());
		expect(sheets).toEqual([
			{
				name: "Menu",
				rows: [
					{
						row: 1,
						cells: {
							D: "2026-12-20",
							F: "0",
							G: "42.5",
							J: "TRUE",
							K: "FALSE",
							L: "custom\nvalue",
						},
					},
					{
						row: 3,
						cells: {
							A: "Poha\nSev",
							Z: "ColZ",
							AA: "ColAA",
							AB: "ColAB",
						},
					},
				],
			},
		]);
	});

	it("returns an empty array for workbooks with no non-empty sheets", async () => {
		const extractor = new XlsxExtractor(async () => []);
		expect(await extractor.extractSheets(fakeXlsxBuffer())).toEqual([]);
	});

	it("caps sheet count at 10 and rows per sheet at 500", async () => {
		const manySheets: RawXlsxSheet[] = Array.from({ length: 12 }, (_, sheetIdx) => ({
			sheet: `S${sheetIdx + 1}`,
			data: Array.from({ length: 505 }, (__, rowIdx) => [`R${rowIdx + 1}`]),
		}));

		const sheets = await new XlsxExtractor(async () => manySheets).extractSheets(fakeXlsxBuffer());
		expect(sheets).toHaveLength(10);
		expect(sheets[9]?.name).toBe("S10");
		expect(sheets[0]?.rows).toHaveLength(500);
		expect(sheets[0]?.rows[499]).toEqual({ row: 500, cells: { A: "R500" } });
	});

	it("stops cleanly at the 32000-char budget without emitting a partial row", async () => {
		const chunk10k = "x".repeat(10_000);
		const sheets = await new XlsxExtractor(async () => [
			{
				sheet: "S1",
				data: [[chunk10k], [chunk10k], [chunk10k], ["12345678901234567890", chunk10k]],
			},
			{
				sheet: "S2",
				data: [["should-not-appear"]],
			},
		]).extractSheets(fakeXlsxBuffer());

		expect(sheets).toEqual([
			{
				name: "S1",
				rows: [
					{ row: 1, cells: { A: chunk10k } },
					{ row: 2, cells: { A: chunk10k } },
					{ row: 3, cells: { A: chunk10k } },
				],
			},
		]);
	});

	it("parses a real minimal XLSX buffer end-to-end with read-excel-file/node", async () => {
		const sheets = await new XlsxExtractor().extractSheets(buildMinimalXlsx());
		expect(sheets).toEqual([
			{
				name: "Menu",
				rows: [
					{ row: 1, cells: { A: "Cheftalk", D: "Jain Menu" } },
					{ row: 3, cells: { G: "FRUITS", H: "42", I: "TRUE" } },
				],
			},
		]);
	});
});
