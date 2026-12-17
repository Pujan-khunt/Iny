import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresPromptRegistryAdapter } from "../../../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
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
		if (fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	afterAll(async () => {
		await close();
	});

	describe("getPrompt", () => {
		it("retrieves the latest version of a prompt from PostgreSQL on cold cache", async () => {
			await db.insert(promptVersions).values([
				{
					subsystem: "food_ingestion",
					name: "classify",
					version: 1,
					sha256: crypto.createHash("sha256").update("Version 1 prompt").digest("hex"),
					content: "Version 1 prompt",
					changelog: ["Initial"],
				},
				{
					subsystem: "food_ingestion",
					name: "classify",
					version: 2,
					sha256: crypto.createHash("sha256").update("Version 2 prompt").digest("hex"),
					content: "Version 2 prompt",
					changelog: ["Updated"],
				},
			]);

			const latest = await adapter.getPrompt("food_ingestion", "classify");
			expect(latest.version).toBe(2);
			expect(latest.promptText).toBe("Version 2 prompt");
			expect(latest.sha256).toBe(
				crypto.createHash("sha256").update("Version 2 prompt").digest("hex"),
			);
		});

		it("serves subsequent requests from memory cache", async () => {
			await db.insert(promptVersions).values({
				subsystem: "food_ingestion",
				name: "extract",
				version: 1,
				sha256: crypto.createHash("sha256").update("Extract dishes").digest("hex"),
				content: "Extract dishes",
				changelog: ["Initial"],
			});

			const first = await adapter.getPrompt("food_ingestion", "extract");
			await db.delete(promptVersions);

			const second = await adapter.getPrompt("food_ingestion", "extract");
			expect(second).toEqual(first);
		});

		it("throws when prompt does not exist", async () => {
			await expect(adapter.getPrompt("nonexistent", "unknown")).rejects.toThrow(
				"Prompt not found: nonexistent/unknown",
			);
		});
	});

	describe("syncFromDisk", () => {
		it("scans directory, parses frontmatter and body, and registers new prompts", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });

			fs.writeFileSync(
				path.join(subsystemDir, "classify.v1.md"),
				[
					"---",
					"subsystem: food_ingestion",
					"name: classify",
					"version: 1",
					"changelog:",
					'  - "Initial production classifier prompt"',
					'  - "Added few-shot examples"',
					"---",
					"You are Iny Food Ingestion Classifier.",
				].join("\n"),
			);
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

		it("is idempotent when re-syncing identical prompt files", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });
			fs.writeFileSync(
				path.join(subsystemDir, "classify.v1.md"),
				"You are Iny Food Ingestion Classifier.",
			);

			await adapter.syncFromDisk(tempDir);
			await expect(adapter.syncFromDisk(tempDir)).resolves.not.toThrow();

			const rows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "classify"));
			expect(rows).toHaveLength(1);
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

		it("throws diagnostic tamper error and rolls back transaction & cache when disk content changes without version bump", async () => {
			const subsystemDir = path.join(tempDir, "food_ingestion");
			fs.mkdirSync(subsystemDir, { recursive: true });

			await db.insert(promptVersions).values({
				subsystem: "food_ingestion",
				name: "tampered",
				version: 1,
				sha256: crypto
					.createHash("sha256")
					.update("Pre-registered body in DB with different hash")
					.digest("hex"),
				content: "Pre-registered body in DB with different hash",
				changelog: ["Initial"],
			});

			// Alphabetically precedes tampered.v1.md so it inserts inside the tx before the tamper error throws.
			fs.writeFileSync(path.join(subsystemDir, "aaa_valid.v1.md"), "Valid new prompt body.");
			fs.writeFileSync(path.join(subsystemDir, "tampered.v1.md"), "Modified disk prompt body.");

			await expect(adapter.syncFromDisk(tempDir)).rejects.toThrow(
				"Prompt tampering detected for food_ingestion/tampered v1: prompt on disk was modified without bumping version number",
			);

			const validRows = await db
				.select()
				.from(promptVersions)
				.where(eq(promptVersions.name, "aaa_valid"));
			expect(validRows).toHaveLength(0);
			await expect(adapter.getPrompt("food_ingestion", "aaa_valid")).rejects.toThrow(
				"Prompt not found: food_ingestion/aaa_valid",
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

		it("syncs all production prompts idempotently against PostgreSQL", async () => {
			const promptsDir = path.join(process.cwd(), "prompts");
			await adapter.syncFromDisk(promptsDir);
			await expect(adapter.syncFromDisk(promptsDir)).resolves.not.toThrow();

			const systemPrompt = await adapter.getPrompt("agent", "system");
			expect(systemPrompt.version).toBeGreaterThanOrEqual(1);
		});
	});
});
