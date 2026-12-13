import { describe, it, expect, vi, beforeEach } from "vitest";
import { DisplayMessCardTool } from "../../src/tools/DisplayMessCardTool";
import type { MessRepositoryPort } from "../../src/core/ports/MessRepositoryPort";
import type { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";
import type { MessMeal, ResolvedMealInfo } from "../../src/core/entities/MessMeal";

const NOON_IST = new Date("2026-10-08T06:30:00Z"); // 12:00 PM IST on 2026-10-08

function createResolvedMeal(overrides: Partial<ResolvedMealInfo> = {}): ResolvedMealInfo {
	const defaultMeals: MessMeal[] = [
		{
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Rajma", "Rice", "Roti"],
		},
		{
			mealDate: "2026-10-08",
			mealSlot: "lunch",
			vendor: "tcb",
			items: ["Chole", "Bhature"],
		},
	];
	return {
		mealDate: "2026-10-08",
		mealSlot: "lunch",
		meals: defaultMeals,
		locationDetail: null,
		timingExtensions: [],
		mealChanges: [],
		...overrides,
	};
}

describe("DisplayMessCardTool", () => {
	let mockMessRepo: MessRepositoryPort;
	let mockUserIdentity: UserIdentityPort;

	beforeEach(() => {
		mockMessRepo = {
			getResolvedMeal: vi.fn().mockResolvedValue(createResolvedMeal()),
		};
		mockUserIdentity = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn().mockResolvedValue(null),
			setDefaultVendor: vi.fn(),
		};
	});

	describe("Slot Queries", () => {
		it("renders multi-vendor digest when vendor is 'all' even when caller has a default vendor", async () => {
			vi.mocked(mockUserIdentity.getDefaultVendor).mockResolvedValueOnce("tcb");
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const result = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "lunch", vendor: "all" },
				{ userId: 42 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toContain("🍽️ *Lunch Menu*");
			expect(result.content).toContain("🍛 *Cheftalk:*");
			expect(result.content).toContain("☕ *TCB:*");
			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: undefined,
			});
		});

		it("uses caller's defaultVendor when vendor is omitted and omits switch tip", async () => {
			vi.mocked(mockUserIdentity.getDefaultVendor).mockResolvedValueOnce("tcb");
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const result = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "lunch" },
				{ userId: 42 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toContain("🍽️ *TCB Lunch*");
			expect(result.content).not.toContain("_Tip: Say");
			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: "tcb",
			});
		});

		it("renders explicit vendor slot detail with switch tip when it differs from caller's default", async () => {
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const result = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "lunch", vendor: "tcb" },
				{ userId: 1 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toContain("🍽️ *TCB Lunch*");
			expect(result.content).toContain('_Tip: Say "set default to TCB"');
			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: "tcb",
			});
		});
	});

	describe("Upcoming Rollover", () => {
		it("resolves active upcoming slot and falls back to cheftalk_regular when user has no default", async () => {
			const tenAmIST = new Date("2026-10-08T04:30:00Z"); // 10:00 AM IST -> lunch
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => tenAmIST);

			const result = await tool.execute({}, { userId: 1 });

			expect(result.isTerminal).toBe(true);
			expect(mockUserIdentity.getDefaultVendor).toHaveBeenCalledWith(1);
			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
			});
		});

		it("rolls over to next day breakfast after dinner cutoff and honors caller defaultVendor", async () => {
			vi.mocked(mockUserIdentity.getDefaultVendor).mockResolvedValueOnce("tcb");
			const tenPmIST = new Date("2026-10-08T16:30:00Z"); // 10:00 PM IST -> tomorrow breakfast
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => tenPmIST);

			await tool.execute({}, { userId: 42 });

			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-09",
				mealSlot: "breakfast",
				vendor: "tcb",
			});
		});

		it("resolves upcoming slot to breakfast when a future date is requested", async () => {
			const afternoonIST = new Date("2026-10-08T09:30:00Z"); // 3:00 PM IST -> today's upcoming is dinner
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => afternoonIST);

			await tool.execute({ mealDate: "2026-10-09", vendor: "cheftalk_regular" }, { userId: 1 });

			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-09",
				mealSlot: "breakfast",
				vendor: "cheftalk_regular",
			});
		});
	});

	describe("Full-Day Queries (mealSlot: 'all')", () => {
		const fullDayInfo = createResolvedMeal({
			mealSlot: null,
			meals: [
				{ mealDate: "2026-10-08", mealSlot: "breakfast", vendor: "tcb", items: ["Idli"] },
				{ mealDate: "2026-10-08", mealSlot: "lunch", vendor: "tcb", items: ["Rajma"] },
			],
		});

		it("renders full-day digest for explicit vendor", async () => {
			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValueOnce(fullDayInfo);
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const result = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "all", vendor: "tcb" },
				{ userId: 1 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toContain("🍽️ *TCB Full Day Menu*");
			expect(mockMessRepo.getResolvedMeal).toHaveBeenCalledWith({
				mealDate: "2026-10-08",
				vendor: "tcb",
			});
		});

		it("falls back to caller defaultVendor when vendor is omitted or 'all'", async () => {
			vi.mocked(mockUserIdentity.getDefaultVendor).mockResolvedValue("tcb");
			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValue(fullDayInfo);
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const omittedResult = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "all" },
				{ userId: 42 },
			);
			const allResult = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "all", vendor: "all" },
				{ userId: 42 },
			);

			expect(omittedResult.content).toContain("🍽️ *TCB Full Day Menu*");
			expect(allResult.content).toContain("🍽️ *TCB Full Day Menu*");
			expect(mockMessRepo.getResolvedMeal).toHaveBeenNthCalledWith(1, {
				mealDate: "2026-10-08",
				vendor: "tcb",
			});
			expect(mockMessRepo.getResolvedMeal).toHaveBeenNthCalledWith(2, {
				mealDate: "2026-10-08",
				vendor: "tcb",
			});
		});

		it("returns empty notice when no meals exist for full-day query", async () => {
			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValueOnce(
				createResolvedMeal({ mealSlot: null, meals: [] }),
			);
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const result = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "all", vendor: "cheftalk_regular" },
				{ userId: 1 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk on Today, Thursday, 8th Oct.",
			);
		});
	});

	describe("Empty Notices & Argument Validation", () => {
		it("returns empty notice for multi-vendor slot and when matching vendor has empty items", async () => {
			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValueOnce(
				createResolvedMeal({ meals: [] }),
			);
			const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity, () => NOON_IST);

			const multiResult = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "lunch", vendor: "all" },
				{ userId: 1 },
			);
			expect(multiResult.isTerminal).toBe(true);
			expect(multiResult.content).toBe(
				"ℹ️ No menu data is currently loaded for the mess lunch on Today, Thursday, 8th Oct.",
			);

			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValueOnce(
				createResolvedMeal({
					meals: [
						{
							mealDate: "2026-10-08",
							mealSlot: "lunch",
							vendor: "cheftalk_regular",
							items: [],
						},
					],
				}),
			);
			const emptyItemsResult = await tool.execute(
				{ mealDate: "2026-10-08", mealSlot: "lunch", vendor: "cheftalk_regular" },
				{ userId: 1 },
			);
			expect(emptyItemsResult.isTerminal).toBe(true);
			expect(emptyItemsResult.content).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk lunch on Today, Thursday, 8th Oct.",
			);
		});

		it("includes only matching or global active updates on empty notice", async () => {
			vi.mocked(mockMessRepo.getResolvedMeal).mockResolvedValueOnce(
				createResolvedMeal({
					mealDate: "2026-11-01",
					meals: [],
					mealChanges: [
						{
							mealDate: "2026-11-01",
							mealSlot: "lunch",
							targetVendor: null,
							changeType: "meal_swap",
							affectedItem: "Dinner menu from 2026-11-02 (Chhath Puja)",
							originalItem: "Lunch menu",
						},
						{
							mealDate: "2026-11-01",
							mealSlot: "lunch",
							targetVendor: "tcb",
							changeType: "addition",
							affectedItem: "Sweet Curd",
							originalItem: null,
						},
					],
				}),
			);

			const tool = new DisplayMessCardTool(
				mockMessRepo,
				mockUserIdentity,
				() => new Date("2026-10-31T17:53:00Z"),
			);
			const result = await tool.execute(
				{ mealDate: "2026-11-01", mealSlot: "lunch", vendor: "cheftalk_regular" },
				{ userId: 1 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk lunch on Tomorrow, Sunday, 1st Nov.\n\n" +
					"📢 *Active Updates:* Swapped with Dinner menu from Monday, 2nd Nov (Chhath Puja)",
			);
			expect(result.content).not.toContain("Sweet Curd");
		});

		it.each(["08-10-2026", "2026-02-30"])(
			"rejects invalid mealDate %s before querying the repository",
			async (badDate) => {
				const tool = new DisplayMessCardTool(mockMessRepo, mockUserIdentity);
				const result = await tool.execute({ mealDate: badDate }, { userId: 1 });

				expect(result.isTerminal).toBe(false);
				expect(result.content).toContain("Error: Invalid tool arguments");
				expect(mockMessRepo.getResolvedMeal).not.toHaveBeenCalled();
			},
		);
	});
});
