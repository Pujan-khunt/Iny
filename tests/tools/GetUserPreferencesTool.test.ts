import { describe, it, expect, vi, beforeEach } from "vitest";
import { GetUserPreferencesTool } from "../../src/tools/GetUserPreferencesTool";
import { UserIdentityPort, UserPreferences } from "../../src/core/ports/UserIdentityPort";

describe("GetUserPreferencesTool", () => {
	let mockUserPort: UserIdentityPort;

	const mockPreferences: UserPreferences = {
		batch: "2028 C",
		vendor: "tcb",
		name: "Student Name",
	};

	beforeEach(() => {
		mockUserPort = {
			resolveAndEnrollUser: vi.fn(),
			getUserPreferences: vi.fn().mockResolvedValue(mockPreferences),
			setUserPreferences: vi.fn(),
		};
	});

	it("exposes definition with correct name and schema", () => {
		const tool = new GetUserPreferencesTool(mockUserPort);
		expect(tool.name).toBe("get_user_preferences");
		expect(tool.description).toContain("batch cohort");
		expect(tool.definition.name).toBe("get_user_preferences");
	});

	it("retrieves preferences for caller context.userId with isTerminal: false", async () => {
		const tool = new GetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({}, { userId: "42" });

		expect(result.isTerminal).toBe(false);
		expect(JSON.parse(result.content)).toEqual(mockPreferences);
		expect(mockUserPort.getUserPreferences).toHaveBeenCalledWith(42);
	});

	it("returns error result when execution context lacks userId", async () => {
		const tool = new GetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({});

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Valid user identity required");
		expect(mockUserPort.getUserPreferences).not.toHaveBeenCalled();
	});

	it("returns error result when userId is not a valid number", async () => {
		const tool = new GetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({}, { userId: "invalid_id" });

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Valid user identity required");
		expect(mockUserPort.getUserPreferences).not.toHaveBeenCalled();
	});

	it("handles port exceptions gracefully with error ToolResult", async () => {
		vi.mocked(mockUserPort.getUserPreferences).mockRejectedValueOnce(
			new Error("User not found in registry"),
		);

		const tool = new GetUserPreferencesTool(mockUserPort);
		const result = await tool.execute({}, { userId: "99" });

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Failed to retrieve user preferences");
		expect(result.content).toContain("User not found in registry");
		expect(mockUserPort.getUserPreferences).toHaveBeenCalledWith(99);
	});
});
