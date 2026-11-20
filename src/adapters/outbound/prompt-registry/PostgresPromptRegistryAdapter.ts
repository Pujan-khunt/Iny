/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PromptRegistryPort } from "../../../core/ports/PromptRegistryPort";
import { promptVersions } from "../mess/postgres/schema";
import { scanDiskPrompts } from "./promptDiskScanner";
import { findExistingPrompt, syncPromptRecord, type SyncedPromptResult } from "./promptSyncHelper";

type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;

export class PostgresPromptRegistryAdapter implements PromptRegistryPort {
	private readonly cache = new Map<string, SyncedPromptResult>();

	constructor(private readonly db: PgDb) {}

	async getPrompt(subsystem: string, name: string): Promise<SyncedPromptResult> {
		const key = `${subsystem}:${name}`;
		const hit = this.cache.get(key);
		if (hit) return hit;
		const [row] = await (this.db as any)
			.select()
			.from(promptVersions)
			.where(and(eq(promptVersions.subsystem, subsystem), eq(promptVersions.name, name)))
			.orderBy(desc(promptVersions.version))
			.limit(1);
		if (!row) throw new Error(`Prompt not found: ${subsystem}/${name}`);
		const result = {
			id: row.id,
			promptText: row.content,
			version: row.version,
			sha256: row.sha256,
		};
		this.cache.set(key, result);
		return result;
	}

	async registerPrompt(
		subsystem: string,
		name: string,
		promptText: string,
		changelog?: string | string[],
	): Promise<{ id: number; version: number }> {
		const sha256 = crypto.createHash("sha256").update(promptText).digest("hex");
		const existing = await findExistingPrompt(this.db, subsystem, name, sha256);
		if (existing) {
			this.cachePrompt(subsystem, name, existing.id, promptText, existing.version, sha256);
			return { id: existing.id, version: existing.version };
		}
		return this.insertPrompt(subsystem, name, promptText, sha256, changelog);
	}

	private async insertPrompt(
		subsystem: string,
		name: string,
		promptText: string,
		sha256: string,
		changelog?: string | string[],
	): Promise<{ id: number; version: number }> {
		const [latest] = await (this.db as any)
			.select({ version: promptVersions.version })
			.from(promptVersions)
			.where(and(eq(promptVersions.subsystem, subsystem), eq(promptVersions.name, name)))
			.orderBy(desc(promptVersions.version))
			.limit(1);
		const version = latest ? latest.version + 1 : 1;
		const cl = Array.isArray(changelog)
			? changelog.length
				? changelog
				: ["initial version"]
			: [changelog ?? "initial version"];
		const [inserted] = await (this.db as any)
			.insert(promptVersions)
			.values({ subsystem, name, version, sha256, content: promptText, changelog: cl })
			.returning({ id: promptVersions.id, version: promptVersions.version });
		this.cachePrompt(subsystem, name, inserted.id, promptText, inserted.version, sha256);
		return { id: inserted.id, version: inserted.version };
	}

	async syncFromDisk(promptsDir: string): Promise<void> {
		for (const file of scanDiskPrompts(promptsDir)) {
			await syncPromptRecord(this.db, file, (p) =>
				this.cachePrompt(file.subsystem, file.name, p.id, p.promptText, p.version, p.sha256),
			);
		}
	}

	private cachePrompt(
		sub: string,
		name: string,
		id: number,
		text: string,
		ver: number,
		hash: string,
	): void {
		const key = `${sub}:${name}`;
		const cur = this.cache.get(key);
		if (!cur || ver >= cur.version)
			this.cache.set(key, { id, promptText: text, version: ver, sha256: hash });
	}
}
