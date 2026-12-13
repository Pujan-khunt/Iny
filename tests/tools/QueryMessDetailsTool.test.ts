import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryMessDetailsTool } from "../../src/tools/QueryMessDetailsTool";
import type { MessRepositoryPort } from "../../src/core/ports/MessRepositoryPort";
import type { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";
import type { ResolvedMealInfo } from "../../src/core/entities/MessMeal";

describe("QueryMessDetailsTool", () => {
	let mockMessRepo: MessRepositoryPort;
	let mockUserIdentity: UserIdentityPort;

	const sampleResolved: ResolvedMealInfo = {
		mealDate: "2026-10-08",
		mealSlot: "lunch",
		meals: [
			{
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Paneer Butter Masala", "Jeera Rice"],
			},
		],
		locationDetail: null,
		timingExtensions: [],
		mealChanges: [],
	};

	beforeEach(() => {
		mockMessRepo = {
			getResolvedMeal: vi.fn().mockResolvedValue(sampleResolved),
		};
		mockUserIdentity = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn().mockResolvedValue(null),
			setDefaultVendor: vi.fn(),
		};
	});

	it("returns non-terminal JSON payload with fallback default vendor and resolved meals", async () => {
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity);

		const result = await tool.execute(
			{
				mealDate: "2026-10-08",
				mealSlot: "lunch",
			},
			{ userId: 1 },
		);

		expect(result.isTerminal).toBe(false);
		expect(JSON.parse(result.content)).toEqual({
			userDefaultVendor: "cheftalk_regular",
			...sampleResolved,
		});
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: undefined,
		});
	});

	it("defaults mealDate to IST date when omitted", async () => {
		const fixedNow = new Date("2026-10-08T06:30:00Z"); // 12:00 PM IST on 2026-10-08
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity, () => fixedNow);

		const result = await tool.execute({ mealSlot: "dinner" }, { userId: 1 });

		expect(result.isTerminal).toBe(false);
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "dinner",
			vendor: undefined,
		});
	});

	it("passes vendor filter when provided", async () => {
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity);

		await tool.execute(
			{
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
			},
			{ userId: 1 },
		);

		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});
	});

	it("defaults mealSlot to 'all' and queries all slots (mealSlot: undefined) when omitted", async () => {
		const fixedNow = new Date("2026-10-08T06:30:00Z");
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity, () => fixedNow);

		const result = await tool.execute({}, { userId: 1 });

		expect(result.isTerminal).toBe(false);
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: undefined,
			vendor: undefined,
		});
	});

	it("resolves next upcoming meal slot when mealSlot is 'upcoming'", async () => {
		// 10:00 AM IST on 2026-10-08 -> active/upcoming slot is lunch
		const fixedNow = new Date("2026-10-08T04:30:00Z");
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity, () => fixedNow);

		const result = await tool.execute({ mealSlot: "upcoming" }, { userId: 1 });

		expect(result.isTerminal).toBe(false);
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: undefined,
		});
	});

	it("resolves upcoming slot to breakfast when a future date is queried", async () => {
		// 3:00 PM IST on 2026-10-08 -> active/upcoming slot today is dinner
		const fixedNow = new Date("2026-10-08T09:30:00Z");
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity, () => fixedNow);

		const result = await tool.execute(
			{
				mealDate: "2026-10-09",
				mealSlot: "upcoming",
			},
			{ userId: 1 },
		);

		expect(result.isTerminal).toBe(false);
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-09",
			mealSlot: "breakfast",
			vendor: undefined,
		});
	});

	it("includes caller userDefaultVendor from UserIdentityPort", async () => {
		vi.mocked(mockUserIdentity.getDefaultVendor).mockResolvedValueOnce("tcb");
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity);

		const result = await tool.execute(
			{
				mealDate: "2026-10-08",
				mealSlot: "lunch",
			},
			{ userId: 42 },
		);

		expect(result.isTerminal).toBe(false);
		expect(mockUserIdentity.getDefaultVendor).toHaveBeenCalledWith(42);
		expect(JSON.parse(result.content)).toMatchObject({
			userDefaultVendor: "tcb",
			mealSlot: "lunch",
		});
	});

	it("rejects impossible calendar dates before querying the repository", async () => {
		const tool = new QueryMessDetailsTool(mockMessRepo, mockUserIdentity);

		const result = await tool.execute({ mealDate: "2026-02-30" }, { userId: 1 });

		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Invalid tool arguments");
		expect(mockMessRepo.getResolvedMeal).not.toHaveBeenCalled();
	});
});
