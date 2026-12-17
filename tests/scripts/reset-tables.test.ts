import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSelection, resetSelectedTables } from "../../scripts/reset-tables";

const TABLES = ["dialogue_turns", "mess_meals", "users"];

function createDependencies() {
	return {
		listTables: vi.fn().mockResolvedValue(TABLES),
		truncateTables: vi.fn().mockResolvedValue(undefined),
	};
}

describe("parseSelection", () => {
	const validCases: ReadonlyArray<readonly [string, string, number[]]> = [
		["single number", "2", [2]],
		["comma-separated numbers with whitespace", " 3, 1 ", [1, 3]],
		["numeric range", "1-3", [1, 2, 3]],
		["overlapping selections deduplicated and sorted", "3,1-2,2", [1, 2, 3]],
	];

	it.each(validCases)("parses %s (%j)", (_label, input, expected) => {
		expect(parseSelection(input, 3)).toEqual(expected);
	});

	const invalidCases: ReadonlyArray<readonly [string, string, RegExp]> = [
		["empty input", "   ", /at least one/i],
		["non-numeric token", "1,abc", /invalid/i],
		["zero selection", "0", /out of range/i],
		["above-count selection", "4", /out of range/i],
		["inverted range", "3-1", /invalid range/i],
	];

	it.each(invalidCases)("rejects %s (%j)", (_label, input, pattern) => {
		expect(() => parseSelection(input, 3)).toThrow(pattern);
	});
});

describe("resetSelectedTables", () => {
	const originalNodeEnv = process.env.NODE_ENV;

	beforeEach(() => {
		process.env.NODE_ENV = "test";
	});

	afterEach(() => {
		process.env.NODE_ENV = originalNodeEnv;
	});

	async function run(overrides: Partial<Parameters<typeof resetSelectedTables>[0]> = {}) {
		const dependencies = createDependencies();
		const prints: string[] = [];
		const prompts: string[] = [];
		const answers = ["1,3"];

		const selected = await resetSelectedTables({
			nodeEnv: "development",
			databaseUrl: "postgres://operator:secret@db.host.internal:5432/iny_dev",
			confirmDatabaseName: "iny_dev",
			io: {
				print: (msg) => prints.push(msg),
				prompt: async (query) => {
					prompts.push(query);
					return answers.shift() ?? "";
				},
			},
			dependencies,
			...overrides,
		});

		return { selected, dependencies, prints, prompts };
	}

	it("refuses to run in production before touching the database", async () => {
		const dependencies = createDependencies();

		await expect(
			resetSelectedTables({
				nodeEnv: "production",
				databaseUrl: "postgres://localhost/iny_prod",
				confirmDatabaseName: "iny_prod",
				dependencies,
			}),
		).rejects.toThrow(/production/i);

		expect(dependencies.listTables).not.toHaveBeenCalled();
		expect(dependencies.truncateTables).not.toHaveBeenCalled();
	});

	it("falls back to process.env.NODE_ENV for the production guard", async () => {
		process.env.NODE_ENV = "production";
		const dependencies = createDependencies();

		await expect(
			resetSelectedTables({
				databaseUrl: "postgres://localhost/iny_prod",
				confirmDatabaseName: "iny_prod",
				dependencies,
			}),
		).rejects.toThrow(/production/i);

		expect(dependencies.listTables).not.toHaveBeenCalled();
	});

	it.each([
		["missing databaseUrl", "", /DATABASE_URL is required/i],
		["malformed URL", "not-a-url", /Invalid database URL:/i],
		["non-postgres protocol", "http://localhost:5432/iny_dev", /protocol/i],
		["missing database name", "postgres://localhost:5432/", /extract database name/i],
	])("rejects %s", async (_label, databaseUrl, pattern) => {
		const dependencies = createDependencies();

		await expect(
			resetSelectedTables({
				nodeEnv: "development",
				databaseUrl,
				dependencies,
			}),
		).rejects.toThrow(pattern);

		expect(dependencies.listTables).not.toHaveBeenCalled();
	});

	it("prints the target host and database before destructive work", async () => {
		const { prints } = await run();

		expect(prints.some((p) => p.includes("db.host.internal:5432") && p.includes("iny_dev"))).toBe(
			true,
		);
	});

	it("lists tables with numbers and truncates only selected tables", async () => {
		const { selected, dependencies, prints } = await run();

		expect(selected).toEqual(["dialogue_turns", "users"]);
		expect(dependencies.truncateTables).toHaveBeenCalledWith(["dialogue_turns", "users"]);
		expect(prints.some((p) => p.includes("1. public.dialogue_turns"))).toBe(true);
		expect(prints.some((p) => p.includes("2. public.mess_meals"))).toBe(true);
		expect(prints).toContain("Selected tables:");
		expect(prints).toContain("  - public.dialogue_turns");
		expect(prints).toContain("  - public.users");
	});

	it("requires an interactive prompt to select tables", async () => {
		const dependencies = createDependencies();

		await expect(
			resetSelectedTables({
				nodeEnv: "development",
				databaseUrl: "postgres://localhost:5432/iny_dev",
				confirmDatabaseName: "iny_dev",
				io: { print: () => {} },
				dependencies,
			}),
		).rejects.toThrow(/Interactive prompt is required/i);

		expect(dependencies.truncateTables).not.toHaveBeenCalled();
	});

	it("prompts for the database name and succeeds when confirmation matches", async () => {
		const dependencies = createDependencies();
		const prompts: string[] = [];

		const selected = await resetSelectedTables({
			nodeEnv: "development",
			databaseUrl: "postgres://localhost:5432/iny_dev",
			io: {
				print: () => {},
				prompt: async (query) => {
					prompts.push(query);
					if (query.includes("Select tables")) return "2";
					return " iny_dev ";
				},
			},
			dependencies,
		});

		expect(selected).toEqual(["mess_meals"]);
		expect(prompts.some((q) => q.includes('"iny_dev"'))).toBe(true);
		expect(dependencies.truncateTables).toHaveBeenCalledWith(["mess_meals"]);
	});

	it("prompts for the database name and aborts on a mismatch", async () => {
		const dependencies = createDependencies();

		await expect(
			resetSelectedTables({
				nodeEnv: "development",
				databaseUrl: "postgres://localhost:5432/iny_dev",
				io: {
					print: () => {},
					prompt: async (query) => {
						if (query.includes("Select tables")) return "1";
						return "wrong_name";
					},
				},
				dependencies,
			}),
		).rejects.toThrow(/does not match/i);

		expect(dependencies.truncateTables).not.toHaveBeenCalled();
	});

	it("warns that cascade may clear dependent tables", async () => {
		const { prints } = await run();

		expect(prints.some((p) => p.toUpperCase().includes("CASCADE"))).toBe(true);
	});

	it("fails when the database has no listable tables", async () => {
		const dependencies = createDependencies();
		dependencies.listTables.mockResolvedValue([]);

		await expect(
			resetSelectedTables({
				nodeEnv: "development",
				databaseUrl: "postgres://localhost/iny_dev",
				confirmDatabaseName: "iny_dev",
				dependencies,
			}),
		).rejects.toThrow(/no tables/i);
	});
});
