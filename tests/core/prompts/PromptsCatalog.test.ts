import path from "node:path";
import { describe, it, expect } from "vitest";
import { scanDiskPrompts } from "../../../src/adapters/outbound/prompt-registry/promptDiskScanner";

describe("Prompts Catalog", () => {
	const prompts = scanDiskPrompts(path.join(process.cwd(), "prompts"));

	it("discovers only valid versioned markdown prompt files with non-empty bodies and changelogs", () => {
		expect(prompts.length).toBeGreaterThan(0);
		for (const prompt of prompts) {
			expect(prompt.body.trim().length).toBeGreaterThan(0);
			expect(prompt.changelog.length).toBeGreaterThan(0);
			expect(prompt.version).toBeGreaterThanOrEqual(1);
		}
	});

	it("tracks expected latest active versions for every agent and mess_ingestion prompt", () => {
		const latestByKey = new Map<string, number>();
		for (const prompt of prompts) {
			const key = `${prompt.subsystem}/${prompt.name}`;
			latestByKey.set(key, Math.max(latestByKey.get(key) ?? 0, prompt.version));
		}

		expect(latestByKey.get("agent/system")).toBe(1);
		expect(latestByKey.get("mess_ingestion/classify")).toBe(5);
		expect(latestByKey.get("mess_ingestion/extract_menu")).toBe(5);
		expect(latestByKey.get("mess_ingestion/extract_announcement")).toBe(4);
		expect(latestByKey.get("mess_ingestion/verify")).toBe(6);
		expect(latestByKey.get("mess_ingestion/repair")).toBe(4);
	});
});
