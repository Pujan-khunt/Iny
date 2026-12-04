import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface DiskPromptFile {
	subsystem: string;
	name: string;
	version: number;
	body: string;
	changelog: string[];
	sha256: string;
}

export function parsePromptFile(raw: string): { body: string; changelog: string[] } {
	const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!fm) return { body: raw, changelog: ["initial version"] };
	const changelog: string[] = [];
	const listMatch = fm[1].match(/changelog:\s*\n((?:[ \t]*-[^\n]+\r?\n?)+)/);
	if (listMatch) {
		for (const line of listMatch[1].split(/\r?\n/)) {
			const item = line.replace(/^[ \t]*-[ \t]*["']?|["']?[ \t]*$/g, "").trim();
			if (item) changelog.push(item);
		}
	} else {
		const single = fm[1].match(/changelog:\s*["']?([^\n"']+)["']?/);
		if (single?.[1]?.trim()) changelog.push(single[1].trim());
	}
	return {
		body: fm[2].trim(),
		changelog: changelog.length > 0 ? changelog : ["initial version"],
	};
}

export function scanDiskPrompts(promptsDir: string): DiskPromptFile[] {
	if (!fs.existsSync(promptsDir)) {
		throw new Error(`Prompts directory does not exist: ${promptsDir}`);
	}
	const results: DiskPromptFile[] = [];
	for (const entry of fs.readdirSync(promptsDir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			results.push(...scanDir(path.join(promptsDir, entry.name), entry.name));
		} else if (entry.isFile()) {
			const prompt = readDiskPrompt(
				path.join(promptsDir, entry.name),
				path.basename(promptsDir),
				entry.name,
			);
			if (prompt) results.push(prompt);
		}
	}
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
	const match = fileName.match(/^(.+)\.v(\d+)\.md$/);
	if (!match) return null;
	const [, name, verStr] = match;
	const version = parseInt(verStr, 10);
	const raw = fs.readFileSync(filePath, "utf-8");
	const { body, changelog } = parsePromptFile(raw);
	const sha256 = crypto.createHash("sha256").update(body).digest("hex");
	return { subsystem, name, version, body, changelog, sha256 };
}
