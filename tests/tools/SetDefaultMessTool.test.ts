import { describe, it, expect, vi, beforeEach } from "vitest";
import { SetDefaultMessTool } from "../../src/tools/SetDefaultMessTool";
import { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";

describe("SetDefaultMessTool", () => {
	let mockUserIdentity: UserIdentityPort;

	beforeEach(() => {
		mockUserIdentity = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn(),
			setDefaultVendor: vi.fn().mockImplementation(async (_userId, vendor) => vendor),
		};
	});

	it("exposes definition with correct name and schema", () => {
		const tool = new SetDefaultMessTool(mockUserIdentity);
		expect(tool.name).toBe("set_default_mess");
		expect(tool.description).toContain("default mess");
		expect(tool.definition.name).toBe("set_default_mess");
	});

	const vendorCases = [
		{ vendor: "tcb", expectedLabel: "TCB" },
		{ vendor: "cheftalk_regular", expectedLabel: "Cheftalk" },
		{ vendor: "cheftalk_jain", expectedLabel: "Cheftalk Jain" },
	] as const;

	it.each(vendorCases)(
		"updates default vendor to $vendor and returns terminal confirmation",
		async ({ vendor, expectedLabel }) => {
			const tool = new SetDefaultMessTool(mockUserIdentity);
			const result = await tool.execute({ vendor }, { userId: 42 });

			expect(result.isTerminal).toBe(true);
			expect(result.content).toContain(`default vendor has been updated to *${expectedLabel}*`);
			expect(mockUserIdentity.setDefaultVendor).toHaveBeenCalledWith(42, vendor);
		},
	);

	it("returns terminal error message when execution context lacks userId", async () => {
		const tool = new SetDefaultMessTool(mockUserIdentity);
		const result = await tool.execute({ vendor: "tcb" });

		expect(result.isTerminal).toBe(true);
		expect(result.content).toContain("Error: No user identity found");
		expect(mockUserIdentity.setDefaultVendor).not.toHaveBeenCalled();
	});

	it("returns terminal error message when user record does not exist", async () => {
		vi.mocked(mockUserIdentity.setDefaultVendor).mockResolvedValueOnce(null);
		const tool = new SetDefaultMessTool(mockUserIdentity);
		const result = await tool.execute({ vendor: "tcb" }, { userId: 999_999 });

		expect(result.isTerminal).toBe(true);
		expect(result.content).toContain("Error: User record not found");
		expect(mockUserIdentity.setDefaultVendor).toHaveBeenCalledWith(999_999, "tcb");
	});

	it("returns validation error when invalid vendor argument is provided", async () => {
		const tool = new SetDefaultMessTool(mockUserIdentity);
		const result = await tool.execute({ vendor: "invalid_vendor" as any }, { userId: 42 });

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Invalid tool arguments");
		expect(mockUserIdentity.setDefaultVendor).not.toHaveBeenCalled();
	});
});
