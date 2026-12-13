import { describe, it, expect, vi, beforeEach } from "vitest";
import { SetDefaultMessTool } from "../../src/tools/SetDefaultMessTool";
import type { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";

describe("SetDefaultMessTool", () => {
	let mockUserIdentity: UserIdentityPort;

	beforeEach(() => {
		mockUserIdentity = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn(),
			setDefaultVendor: vi.fn().mockImplementation(async (_userId, vendor) => vendor),
		};
	});

	it("exposes definition with expected tool name and vendor property", () => {
		const tool = new SetDefaultMessTool(mockUserIdentity);
		expect(tool.definition.name).toBe("set_default_mess");
		expect(tool.definition.schema).toMatchObject({
			type: "object",
			properties: {
				vendor: { type: "string" },
			},
		});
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

	it("throws when user record does not exist", async () => {
		vi.mocked(mockUserIdentity.setDefaultVendor).mockResolvedValueOnce(null);
		const tool = new SetDefaultMessTool(mockUserIdentity);

		await expect(tool.execute({ vendor: "tcb" }, { userId: 999_999 })).rejects.toThrow(
			"User 999999 not found when updating default mess.",
		);
		expect(mockUserIdentity.setDefaultVendor).toHaveBeenCalledWith(999_999, "tcb");
	});
});
