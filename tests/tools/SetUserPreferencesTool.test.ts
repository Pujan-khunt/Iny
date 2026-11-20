import { describe, it, expect, vi, beforeEach } from "vitest";
import { SetUserPreferencesTool } from "../../src/tools/SetUserPreferencesTool";
import { UserIdentityPort, UserPreferences } from "../../src/core/ports/UserIdentityPort";

describe("SetUserPreferencesTool", () => {
	let mockUserPort: UserIdentityPort;

	const defaultUpdatedPreferences: UserPreferences = {
		batch: "2028 C",
		vendor: "tcb",
		name: "Student Name",
	};

	beforeEach(() => {
		mockUserPort = {
			resolveAndEnrollUser: vi.fn(),
			getUserPreferences: vi.fn(),
			setUserPreferences: vi.fn().mockResolvedValue(defaultUpdatedPreferences),
		};
	});

	it("exposes definition with correct name and schema", () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		expect(tool.name).toBe("set_user_preferences");
		expect(tool.description).toContain("batch cohort");
		expect(tool.definition.name).toBe("set_user_preferences");
	});

	it("rejects execution if no fields are provided in input", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({}, { userId: "42" });

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Invalid tool arguments");
		expect(mockUserPort.setUserPreferences).not.toHaveBeenCalled();
	});

	it("normalizes admission cohort 2024 C to 2028 C via BatchTokenNormalizer", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({ batch: "2024 C" }, { userId: "42" });

		expect(result.isTerminal).toBe(true);
		expect(mockUserPort.setUserPreferences).toHaveBeenCalledWith(42, {
			batch: "2028 C",
		});
		expect(result.content).toContain("Preferences updated successfully");
	});

	it("updates single vendor preference with isTerminal: true", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({ vendor: "cheftalk_regular" }, { userId: "42" });

		expect(result.isTerminal).toBe(true);
		expect(mockUserPort.setUserPreferences).toHaveBeenCalledWith(42, {
			vendor: "cheftalk_regular",
		});
		expect(result.content).toContain("Preferences updated successfully");
	});

	it("updates multiple fields simultaneously with isTerminal: true", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute(
			{ batch: "2024 batch a", vendor: "cheftalk_jain", name: "Alex" },
			{ userId: "42" },
		);

		expect(result.isTerminal).toBe(true);
		expect(mockUserPort.setUserPreferences).toHaveBeenCalledWith(42, {
			batch: "2028 A",
			vendor: "cheftalk_jain",
			name: "Alex",
		});
		expect(result.content).toContain("Preferences updated successfully");
	});

	it("returns error when execution context lacks userId", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({ vendor: "tcb" });

		expect(result.isTerminal).toBe(true);
		expect(result.content).toContain("Error: Valid user identity required");
		expect(mockUserPort.setUserPreferences).not.toHaveBeenCalled();
	});

	it("returns error when userId is not a valid number", async () => {
		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({ vendor: "tcb" }, { userId: "not_a_number" });

		expect(result.isTerminal).toBe(true);
		expect(result.content).toContain("Error: Valid user identity required");
		expect(mockUserPort.setUserPreferences).not.toHaveBeenCalled();
	});

	it("handles port errors gracefully returning error ToolResult", async () => {
		vi.mocked(mockUserPort.setUserPreferences).mockRejectedValueOnce(
			new Error("Database connection lost"),
		);

		const tool = new SetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({ vendor: "tcb" }, { userId: "42" });

		expect(result.isTerminal).toBe(true);
		expect(result.content).toContain("Error: Failed to update user preferences");
		expect(result.content).toContain("Database connection lost");
		expect(mockUserPort.setUserPreferences).toHaveBeenCalledWith(42, {
			vendor: "tcb",
		});
	});
});
