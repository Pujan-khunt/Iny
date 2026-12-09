import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryMessDetailsTool } from "../../src/tools/QueryMessDetailsTool";
import { MessRepositoryPort } from "../../src/core/ports/MessRepositoryPort";
import { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";
import { ResolvedMealInfo } from "../../src/core/entities/MessMeal";

describe("QueryMessDetailsTool", () => {
	let mockMessRepo: MessRepositoryPort;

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
	});

	it("exposes definition with correct name and non-terminal execution", async () => {
		const tool = new QueryMessDetailsTool(mockMessRepo);
		expect(tool.name).toBe("query_mess_details");
		expect(tool.description).toBeDefined();

		const result = await tool.execute(
			{
				mealDate: "2026-10-08",
				mealSlot: "lunch",
			},
			{ userId: 1 },
		);

		expect(result.isTerminal).toBe(false);
		expect(result.content).toBe(JSON.stringify(sampleResolved));
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: undefined,
		});
	});

	it("defaults mealDate to IST date if omitted", async () => {
		const fixedNow = new Date("2026-10-08T06:30:00Z"); // 12:00 PM IST on 2026-10-08
		const tool = new QueryMessDetailsTool(mockMessRepo, () => fixedNow);

		const result = await tool.execute(
			{
				mealSlot: "dinner",
			},
			{ userId: 1 },
		);

		expect(result.isTerminal).toBe(false);
		expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
			mealDate: "2026-10-08",
			mealSlot: "dinner",
			vendor: undefined,
		});
	});

	it("passes vendor filter when provided", async () => {
		const tool = new QueryMessDetailsTool(mockMessRepo);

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
		const tool = new QueryMessDetailsTool(mockMessRepo, () => fixedNow);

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
		const tool = new QueryMessDetailsTool(mockMessRepo, () => fixedNow);

		const result = await tool.execute(
			{
				mealSlot: "upcoming",
			},
			{ userId: 1 },
		);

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
		const tool = new QueryMessDetailsTool(mockMessRepo, () => fixedNow);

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

	it("resolves caller userDefaultVendor when userIdentity and userId are provided", async () => {
		const mockUserIdentity: UserIdentityPort = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn().mockResolvedValue("tcb"),
			setDefaultVendor: vi.fn(),
		};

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
		const parsed = JSON.parse(result.content);
		expect(parsed.userDefaultVendor).toBe("tcb");
		expect(parsed.mealSlot).toBe("lunch");
	});
});
