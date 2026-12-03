import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { PostgresPromptRegistryAdapter } from "../../../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { promptVersions } from "../../../../src/adapters/outbound/prompt-registry/postgres/schema";

describe("PostgresPromptRegistryAdapter", () => {
	let db: any;
	let adapter: PostgresPromptRegistryAdapter;
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prompts-registry-test-"));
		const memDb = newDb();
		memDb.public.none(`
			CREATE TABLE prompt_versions (
				id SERIAL PRIMARY KEY,
				subsystem VARCHAR(64) NOT NULL,
				name VARCHAR(64) NOT NULL,
				version INTEGER NOT NULL,
				sha256 VARCHAR(64) NOT NULL,
				content TEXT NOT NULL,
				changelog TEXT[] NOT NULL,
				created_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`);

		const { Pool } = memDb.adapters.createPg();
		const pool = new Pool();
		const origQuery = pool.query.bind(pool);
		pool.query = async function (queryTextOrConfig: any, values: any, callback: any) {
			let isRowModeArray = false;
			if (typeof queryTextOrConfig === "object" && queryTextOrConfig !== null) {
				if (queryTextOrConfig.rowMode === "array") {
					isRowModeArray = true;
					delete queryTextOrConfig.rowMode;
				}
				delete queryTextOrConfig.types;
			}
			const result = await origQuery(queryTextOrConfig, values, callback);
			if (isRowModeArray && result && Array.isArray(result.rows)) {
				result.rows = result.rows.map((row: any) => Object.values(row));
			}
			return result;
		};

		db = drizzle(pool);
		adapter = new PostgresPromptRegistryAdapter(db);
	});

	afterEach(() => {
		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	describe("registerPrompt", () => {
		it("assigns version 1 for a newly registered prompt", async () => {
			const res = await adapter.registerPrompt(
				"food_ingestion",
				"classify",
				"You are a classifier",
				"Initial version",
			);
			expect(res.version).toBe(1);
			expect(res.id).toBeDefined();

			const rows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "classify"));
			expect(rows).toHaveLength(1);
			expect(rows[0].version).toBe(1);
			expect(rows[0].changelog).toEqual(["Initial version"]);
		});

		it("is idempotent when registering identical prompt text (returns existing id & version)", async () => {
			const res1 = await adapter.registerPrompt(
				"food_ingestion",
				"classify",
				"You are a classifier",
			);
			const res2 = await adapter.registerPrompt(
				"food_ingestion",
				"classify",
				"You are a classifier",
			);

			expect(res1.id).toBe(res2.id);
			expect(res1.version).toBe(1);
			expect(res2.version).toBe(1);

			const rows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "classify"));
			expect(rows).toHaveLength(1);
		});

		it("assigns version 2 when registering modified prompt text", async () => {
			const res1 = await adapter.registerPrompt("food_ingestion", "classify", "Version 1 text");
			const res2 = await adapter.registerPrompt("food_ingestion", "classify", "Version 2 text", [
				"Changed classification criteria",
			]);

			expect(res1.version).toBe(1);
			expect(res2.version).toBe(2);
			expect(res2.id).not.toBe(res1.id);

			const rows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "classify"));
			expect(rows).toHaveLength(2);
		});
	});

	describe("getPrompt", () => {
		it("retrieves the latest version of a prompt", async () => {
			await adapter.registerPrompt("food_ingestion", "classify", "Version 1 prompt");
			await adapter.registerPrompt("food_ingestion", "classify", "Version 2 prompt");

			const latest = await adapter.getPrompt("food_ingestion", "classify");
			expect(latest.version).toBe(2);
			expect(latest.promptText).toBe("Version 2 prompt");
			expect(latest.sha256).toBeDefined();
		});

		it("serves subsequent requests from memory cache", async () => {
			await adapter.registerPrompt("food_ingestion", "extract", "Extract dishes");

			const first = await adapter.getPrompt("food_ingestion", "extract");
			// Empty the DB table to verify cache hit
			await db.delete(promptVersions);

			const second = await adapter.getPrompt("food_ingestion", "extract");
			expect(second).toEqual(first);
		});

		it("throws an error if prompt does not exist", async () => {
			await expect(adapter.getPrompt("nonexistent", "unknown")).rejects.toThrow(
				"Prompt not found: nonexistent/unknown",
			);
		});
	});

	describe("syncFromDisk", () => {
		it("scans directory, parses frontmatter and body, and auto-registers new prompts", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });

			const fileContent = [
				"---",
				"subsystem: food_ingestion",
				"name: classify",
				"version: 1",
				"changelog:",
				'  - "Initial production classifier prompt"',
				'  - "Added few-shot examples"',
				"---",
				"You are Iny Food Ingestion Classifier.",
			].join("\n");

			fs.writeFileSync(path.join(subsystemDir, "classify.v1.md"), fileContent);
			fs.writeFileSync(path.join(subsystemDir, "README.md"), "# Subsystem Documentation");

			await adapter.syncFromDisk(tempDir);

			const prompt = await adapter.getPrompt("food_ingestion", "classify");
			expect(prompt.version).toBe(1);
			expect(prompt.promptText).toBe("You are Iny Food Ingestion Classifier.");

			const rows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "classify"));
			expect(rows).toHaveLength(1);
			expect(rows[0].changelog).toEqual([
				"Initial production classifier prompt",
				"Added few-shot examples",
			]);
		});

		it("verifies sha256 checksums when prompt exists in DB", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });
			const promptBody = "You are Iny Food Ingestion Classifier.";
			fs.writeFileSync(path.join(subsystemDir, "classify.v1.md"), promptBody);

			await adapter.registerPrompt("food_ingestion", "classify", promptBody);

			await expect(adapter.syncFromDisk(tempDir)).resolves.not.toThrow();
		});

		it("throws error when disk file was modified without bumping version number", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });
			fs.writeFileSync(path.join(subsystemDir, "classify.v1.md"), "Original prompt body on disk");

			await adapter.registerPrompt(
				"food_ingestion",
				"classify",
				"Pre-registered body in DB with different hash",
			);

			await expect(adapter.syncFromDisk(tempDir)).rejects.toThrow(
				"Prompt tampering detected: prompt on disk was modified without bumping version number",
			);
		});
	});
});
