import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	parsePromptFile,
	scanDiskPrompts,
} from "../../../../src/adapters/outbound/prompt-registry/promptDiskScanner";

describe("promptDiskScanner", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-disk-scanner-test-"));
	});

	afterEach(() => {
		if (fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	describe("parsePromptFile", () => {
		it("parses multi-line YAML bullet changelog and trims CRLF/LF body", () => {
			const raw = [
				"---",
				"subsystem: mess_ingestion",
				"name: classify",
				"version: 1",
				"changelog:",
				'  - "Initial production classifier"',
				"  - 'Added few-shot examples'",
				"  - Unquoted change",
				"---",
				"",
				"  You are Iny Classifier.  ",
				"",
			].join("\r\n");

			expect(parsePromptFile(raw)).toEqual({
				body: "You are Iny Classifier.",
				changelog: ["Initial production classifier", "Added few-shot examples", "Unquoted change"],
			});
		});

		const singleLineCases: ReadonlyArray<{
			readonly label: string;
			readonly line: string;
			readonly expected: string;
		}> = [
			{
				label: "double-quoted",
				line: 'changelog: "Initial verifier"',
				expected: "Initial verifier",
			},
			{
				label: "single-quoted",
				line: "changelog: 'Initial verifier'",
				expected: "Initial verifier",
			},
			{
				label: "unquoted",
				line: "changelog: Initial verifier",
				expected: "Initial verifier",
			},
		];

		it.each(singleLineCases)("parses $label single-line changelog", ({ line, expected }) => {
			const raw = ["---", "version: 1", line, "---", "Verify prompt."].join("\n");
			expect(parsePromptFile(raw)).toEqual({
				body: "Verify prompt.",
				changelog: [expected],
			});
		});

		it("preserves unmatched or internal quotes in changelog entries", () => {
			const raw = [
				"---",
				"changelog:",
				'  - Added "json" keyword requirement',
				"  - Fixed 'single quote mismatch",
				"---",
				"Prompt body.",
			].join("\n");

			expect(parsePromptFile(raw)).toEqual({
				body: "Prompt body.",
				changelog: ['Added "json" keyword requirement', "Fixed 'single quote mismatch"],
			});
		});

		it("falls back to default changelog when frontmatter has no changelog key", () => {
			const raw = ["---", "subsystem: agent", "version: 1", "---", "System prompt."].join("\n");
			expect(parsePromptFile(raw)).toEqual({
				body: "System prompt.",
				changelog: ["initial version"],
			});
		});

		it("falls back to default changelog and trims body when frontmatter is absent", () => {
			expect(parsePromptFile("\n  Plain prompt body. \n")).toEqual({
				body: "Plain prompt body.",
				changelog: ["initial version"],
			});
		});
	});

	describe("scanDiskPrompts", () => {
		it("throws when prompts directory does not exist", () => {
			const missingDir = path.join(tempDir, "does-not-exist");
			expect(() => scanDiskPrompts(missingDir)).toThrow(
				`Prompts directory does not exist: ${missingDir}`,
			);
		});

		it("ignores non-versioned files, v0, and leading-zero filenames", () => {
			const subsystemDir = path.join(tempDir, "agent");
			fs.mkdirSync(subsystemDir, { recursive: true });
			fs.writeFileSync(path.join(subsystemDir, "README.md"), "# Docs");
			fs.writeFileSync(path.join(subsystemDir, "system.md"), "Unversioned");
			fs.writeFileSync(path.join(subsystemDir, "system.v0.md"), "Zero version");
			fs.writeFileSync(path.join(subsystemDir, "system.v01.md"), "Leading zero version");
			fs.writeFileSync(path.join(subsystemDir, "system.v1.md"), "Valid v1");

			const scanned = scanDiskPrompts(tempDir);
			expect(scanned).toHaveLength(1);
			expect(scanned[0].name).toBe("system");
			expect(scanned[0].version).toBe(1);
		});

		it("rejects prompt files with empty or whitespace-only bodies", () => {
			const subsystemDir = path.join(tempDir, "agent");
			fs.mkdirSync(subsystemDir, { recursive: true });
			const emptyFile = path.join(subsystemDir, "system.v1.md");
			fs.writeFileSync(emptyFile, ["---", "version: 1", "---", "   \n  "].join("\n"));

			expect(() => scanDiskPrompts(tempDir)).toThrow(`Prompt file has empty body: ${emptyFile}`);
		});

		it("supports root-level files and sorts output deterministically by subsystem, name, version", () => {
			const subB = path.join(tempDir, "zeta");
			const subA = path.join(tempDir, "alpha");
			fs.mkdirSync(subB, { recursive: true });
			fs.mkdirSync(subA, { recursive: true });

			fs.writeFileSync(path.join(subB, "b.v2.md"), "b2");
			fs.writeFileSync(path.join(subA, "z.v10.md"), "z10");
			fs.writeFileSync(path.join(subA, "z.v2.md"), "z2");
			fs.writeFileSync(path.join(subA, "a.v1.md"), "a1");
			fs.writeFileSync(path.join(tempDir, "root_only.v1.md"), "root");

			const scanned = scanDiskPrompts(tempDir);
			const rootSub = path.basename(tempDir);

			expect(scanned.map((p) => `${p.subsystem}/${p.name} v${p.version}`)).toEqual([
				"alpha/a v1",
				"alpha/z v2",
				"alpha/z v10",
				`${rootSub}/root_only v1`,
				"zeta/b v2",
			]);
		});

		it("ensures every latest production mess_ingestion prompt mentions JSON", () => {
			// DeepSeek JSON mode rejects requests with HTTP 400 unless the prompt explicitly mentions "json".
			const files = scanDiskPrompts(path.join(process.cwd(), "prompts")).filter(
				(file) => file.subsystem === "mess_ingestion",
			);
			const latestByPrompt = new Map<string, (typeof files)[number]>();
			for (const file of files) {
				const key = `${file.subsystem}:${file.name}`;
				const current = latestByPrompt.get(key);
				if (!current || file.version > current.version) {
					latestByPrompt.set(key, file);
				}
			}

			expect([...latestByPrompt.keys()].sort()).toEqual([
				"mess_ingestion:classify",
				"mess_ingestion:extract_announcement",
				"mess_ingestion:extract_menu",
				"mess_ingestion:repair",
				"mess_ingestion:verify",
			]);
			for (const [key, prompt] of latestByPrompt.entries()) {
				expect(prompt.body, `${key} v${prompt.version} must mention JSON`).toMatch(/\bjson\b/i);
			}
		});
	});
});
