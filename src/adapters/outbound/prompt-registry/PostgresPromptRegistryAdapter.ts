/**
 * PostgreSQL and Drizzle adapter implementing `PromptRegistryPort`.
 * Syncs immutable versioned prompt templates from disk atomically on boot and serves active prompts from an in-memory cache.
 */

import { and, desc, eq } from "drizzle-orm";
import type { PromptRegistryPort, PromptVersion } from "../../../core/ports/PromptRegistryPort";
import type { Database, DatabaseTransaction } from "../databaseSchemas";
import { promptVersions } from "./postgres/schema";
import { scanDiskPrompts, type DiskPromptFile } from "./promptDiskScanner";

function toCacheKey(subsystem: string, name: string): string {
	return `${subsystem}:${name}`;
}

export class PostgresPromptRegistryAdapter implements PromptRegistryPort {
	private readonly cache = new Map<string, PromptVersion>();

	constructor(private readonly db: Database) {}

	/** Returns the highest version of `(subsystem, name)` from memory cache or PostgreSQL. */
	async getPrompt(subsystem: string, name: string): Promise<PromptVersion> {
		const key = toCacheKey(subsystem, name);
		const hit = this.cache.get(key);
		if (hit) return hit;

		const [row] = await this.db
			.select()
			.from(promptVersions)
			.where(and(eq(promptVersions.subsystem, subsystem), eq(promptVersions.name, name)))
			.orderBy(desc(promptVersions.version))
			.limit(1);

		if (!row) {
			throw new Error(`Prompt not found: ${subsystem}/${name}`);
		}

		const result: PromptVersion = {
			id: row.id,
			promptText: row.content,
			version: row.version,
			sha256: row.sha256,
		};
		this.cache.set(key, result);
		return result;
	}

	/** Atomically verifies SHA-256 checksums and inserts new prompt versions from `promptsDir`. */
	async syncFromDisk(promptsDir: string): Promise<void> {
		const files = scanDiskPrompts(promptsDir);
		if (files.length === 0) {
			throw new Error(`No versioned prompt files found in directory: ${promptsDir}`);
		}

		const synced = await this.db.transaction(async (tx) => {
			const entries: Array<{
				readonly subsystem: string;
				readonly name: string;
				readonly prompt: PromptVersion;
			}> = [];
			for (const file of files) {
				const prompt = await this.syncPromptRecord(tx, file);
				entries.push({ subsystem: file.subsystem, name: file.name, prompt });
			}
			return entries;
		});

		// Update the in-memory cache only after the DB transaction commits so failed syncs never pollute cache.
		for (const entry of synced) {
			this.cachePrompt(entry.subsystem, entry.name, entry.prompt);
		}
	}

	private async syncPromptRecord(
		tx: DatabaseTransaction,
		file: DiskPromptFile,
	): Promise<PromptVersion> {
		const [row] = await tx
			.select()
			.from(promptVersions)
			.where(
				and(
					eq(promptVersions.subsystem, file.subsystem),
					eq(promptVersions.name, file.name),
					eq(promptVersions.version, file.version),
				),
			);

		if (row) {
			if (row.sha256 !== file.sha256) {
				throw new Error(
					`Prompt tampering detected for ${file.subsystem}/${file.name} v${file.version}: prompt on disk was modified without bumping version number`,
				);
			}
			return {
				id: row.id,
				promptText: row.content,
				version: row.version,
				sha256: row.sha256,
			};
		}

		const [inserted] = await tx
			.insert(promptVersions)
			.values({
				subsystem: file.subsystem,
				name: file.name,
				version: file.version,
				sha256: file.sha256,
				content: file.body,
				changelog: [...file.changelog],
			})
			.returning({ id: promptVersions.id, version: promptVersions.version });

		return {
			id: inserted.id,
			promptText: file.body,
			version: inserted.version,
			sha256: file.sha256,
		};
	}

	private cachePrompt(subsystem: string, name: string, prompt: PromptVersion): void {
		const key = toCacheKey(subsystem, name);
		const current = this.cache.get(key);
		if (!current || prompt.version >= current.version) {
			this.cache.set(key, prompt);
		}
	}
}
