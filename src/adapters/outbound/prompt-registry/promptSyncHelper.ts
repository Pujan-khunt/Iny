/* eslint-disable @typescript-eslint/no-explicit-any */
import { and, eq } from "drizzle-orm";
import { promptVersions } from "../mess/postgres/schema";
import type { DiskPromptFile } from "./promptDiskScanner";

export interface SyncedPromptResult {
	id: number;
	promptText: string;
	version: number;
	sha256: string;
}

export async function findExistingPrompt(
	db: any,
	subsystem: string,
	name: string,
	sha256: string,
): Promise<{ id: number; version: number } | null> {
	const [dup] = await db
		.select({ id: promptVersions.id, version: promptVersions.version })
		.from(promptVersions)
		.where(
			and(
				eq(promptVersions.subsystem, subsystem),
				eq(promptVersions.name, name),
				eq(promptVersions.sha256, sha256),
			),
		);
	return dup ?? null;
}

export async function syncPromptRecord(
	db: any,
	f: DiskPromptFile,
	onCache: (prompt: SyncedPromptResult) => void,
): Promise<void> {
	const [row] = await db
		.select()
		.from(promptVersions)
		.where(
			and(
				eq(promptVersions.subsystem, f.subsystem),
				eq(promptVersions.name, f.name),
				eq(promptVersions.version, f.version),
			),
		);
	if (row) {
		if (row.sha256 !== f.sha256) {
			throw new Error(
				"Prompt tampering detected: prompt on disk was modified without bumping version number",
			);
		}
		onCache({ id: row.id, promptText: row.content, version: row.version, sha256: f.sha256 });
		return;
	}
	const [ins] = await db
		.insert(promptVersions)
		.values({
			subsystem: f.subsystem,
			name: f.name,
			version: f.version,
			sha256: f.sha256,
			content: f.body,
			changelog: f.changelog,
		})
		.returning({ id: promptVersions.id, version: promptVersions.version });
	onCache({ id: ins.id, promptText: f.body, version: ins.version, sha256: f.sha256 });
}
