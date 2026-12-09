import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresPromptRegistryAdapter } from "../../../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { scanDiskPrompts } from "../../../../src/adapters/outbound/prompt-registry/promptDiskScanner";
import { promptVersions } from "../../../../src/adapters/outbound/prompt-registry/postgres/schema";
import { createPostgresTestDb } from "../../../helpers/postgresTestDb";

describe("PostgresPromptRegistryAdapter", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	let adapter: PostgresPromptRegistryAdapter;
	let tempDir: string;

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prompts-registry-test-"));
		await sqlClient`TRUNCATE TABLE prompt_versions RESTART IDENTITY CASCADE`;
		adapter = new PostgresPromptRegistryAdapter(db);
	});

	afterEach(() => {
		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	afterAll(async () => {
		await close();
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

		it("throws when prompts directory does not exist", async () => {
			const missingDir = path.join(tempDir, "does-not-exist");

			await expect(adapter.syncFromDisk(missingDir)).rejects.toThrow(
				`Prompts directory does not exist: ${missingDir}`,
			);
		});

		it("throws when prompts directory contains no versioned prompt files", async () => {
			fs.writeFileSync(path.join(tempDir, "README.md"), "# Empty prompts dir");

			await expect(adapter.syncFromDisk(tempDir)).rejects.toThrow(
				`No versioned prompt files found in directory: ${tempDir}`,
			);
		});

		it("registers multiple versions from disk and serves the highest version", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });
			fs.writeFileSync(
				path.join(subsystemDir, "verify.v1.md"),
				[
					"---",
					"subsystem: food_ingestion",
					"name: verify",
					"version: 1",
					'changelog: "Initial verifier"',
					"---",
					"Verify prompt v1.",
				].join("\n"),
			);
			fs.writeFileSync(
				path.join(subsystemDir, "verify.v2.md"),
				[
					"---",
					"subsystem: food_ingestion",
					"name: verify",
					"version: 2",
					'changelog: "Prefer media over caption"',
					"---",
					"Verify prompt v2.",
				].join("\n"),
			);

			await adapter.syncFromDisk(tempDir);

			const rows = await db.select().from(promptVersions).where(eq(promptVersions.name, "verify"));
			expect(rows).toHaveLength(2);

			const active = await adapter.getPrompt("food_ingestion", "verify");
			expect(active.version).toBe(2);
			expect(active.promptText).toBe("Verify prompt v2.");
		});

		it("ensures every latest production mess_ingestion prompt mentions JSON", () => {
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
