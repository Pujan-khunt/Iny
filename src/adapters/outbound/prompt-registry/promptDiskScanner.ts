/**
 * Pure filesystem scanner and frontmatter parser for versioned Markdown prompt files.
 * Discovers `<name>.v<N>.md` templates, extracts `changelog` metadata, and hashes bodies with SHA-256.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_CHANGELOG: readonly string[] = ["initial version"];
const PROMPT_FILENAME_PATTERN = /^(.+)\.v([1-9]\d*)\.md$/;
const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export interface DiskPromptFile {
	readonly subsystem: string;
	readonly name: string;
	readonly version: number;
	readonly body: string;
	readonly changelog: readonly string[];
	readonly sha256: string;
}

function compareStrings(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function stripMatchingQuotes(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2) {
		const first = trimmed[0];
		const last = trimmed[trimmed.length - 1];
		if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
			return trimmed.slice(1, -1).trim();
		}
	}
	return trimmed;
}

/** Parses optional YAML frontmatter `changelog` entries and trims the Markdown prompt body. */
export function parsePromptFile(raw: string): {
	readonly body: string;
	readonly changelog: readonly string[];
} {
	const fm = raw.match(FRONTMATTER_PATTERN);
	if (!fm) {
		return { body: raw.trim(), changelog: [...DEFAULT_CHANGELOG] };
	}

	const frontmatter = fm[1];
	const body = fm[2].trim();
	const changelog: string[] = [];
	const lines = frontmatter.split(/\r?\n/);

	for (let i = 0; i < lines.length; i++) {
		const headerMatch = lines[i].match(/^changelog:[ \t]*(.*)$/);
		if (!headerMatch) continue;

		const inlineValue = headerMatch[1].trim();
		if (inlineValue !== "") {
			const item = stripMatchingQuotes(inlineValue);
			if (item !== "") changelog.push(item);
			break;
		}

		for (let j = i + 1; j < lines.length; j++) {
			const line = lines[j];
			if (line.trim() === "") continue;
			const bulletMatch = line.match(/^[ \t]*-[ \t]+(.+)$/);
			if (!bulletMatch) break;
			const item = stripMatchingQuotes(bulletMatch[1]);
			if (item !== "") changelog.push(item);
		}
		break;
	}

	return {
		body,
		changelog: changelog.length > 0 ? changelog : [...DEFAULT_CHANGELOG],
	};
}

/** Recursively scans `promptsDir` for versioned prompt files sorted deterministically. */
export function scanDiskPrompts(promptsDir: string): DiskPromptFile[] {
	if (!fs.existsSync(promptsDir)) {
		throw new Error(`Prompts directory does not exist: ${promptsDir}`);
	}

	const results: DiskPromptFile[] = [];
	for (const entry of fs.readdirSync(promptsDir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			results.push(...scanDir(path.join(promptsDir, entry.name), entry.name));
		} else if (entry.isFile()) {
			// Supports pointing directly at a single subsystem directory as well as the root prompts/ folder.
			const prompt = readDiskPrompt(
				path.join(promptsDir, entry.name),
				path.basename(promptsDir),
				entry.name,
			);
			if (prompt) results.push(prompt);
		}
	}

	results.sort((a, b) => {
		const subCmp = compareStrings(a.subsystem, b.subsystem);
		if (subCmp !== 0) return subCmp;
		const nameCmp = compareStrings(a.name, b.name);
		if (nameCmp !== 0) return nameCmp;
		return a.version - b.version;
	});

	return results;
}

function scanDir(dirPath: string, subsystem: string): DiskPromptFile[] {
	const results: DiskPromptFile[] = [];
	for (const file of fs.readdirSync(dirPath, { withFileTypes: true })) {
		if (!file.isFile()) continue;
		const prompt = readDiskPrompt(path.join(dirPath, file.name), subsystem, file.name);
		if (prompt) results.push(prompt);
	}
	return results;
}

function readDiskPrompt(
	filePath: string,
	subsystem: string,
	fileName: string,
): DiskPromptFile | null {
	const match = fileName.match(PROMPT_FILENAME_PATTERN);
	if (!match) return null;

	const [, name, verStr] = match;
	const version = Number.parseInt(verStr, 10);
	const raw = fs.readFileSync(filePath, "utf-8");
	const { body, changelog } = parsePromptFile(raw);
	if (body === "") {
		throw new Error(`Prompt file has empty body: ${filePath}`);
	}

	const sha256 = crypto.createHash("sha256").update(body).digest("hex");
	return { subsystem, name, version, body, changelog, sha256 };
}
