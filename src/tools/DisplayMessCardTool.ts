import { z } from "zod";
import { BaseTool } from "./BaseTool";
import { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import { MessRepositoryPort } from "../core/ports/MessRepositoryPort";
import { UserIdentityPort } from "../core/ports/UserIdentityPort";
import {
	MEAL_SLOTS,
	MealSlot,
	MessMealChange,
	VENDORS,
	Vendor,
	getNextUpcomingMealSlot,
} from "../core/entities/MessMeal";
import { getISTISODate } from "../core/utils/Temporal";
import {
	renderEmptyNotice,
	renderMultiVendorSlotDigest,
	renderSingleVendorFullDayDigest,
	renderSingleVendorSlotDetail,
} from "./MessCardRenderer";

function filterVendorChanges(
	changes: readonly MessMealChange[],
	vendor?: Vendor,
): readonly MessMealChange[] {
	if (!vendor) {
		return changes;
	}
	return changes.filter((change) => change.targetVendor === vendor || change.targetVendor === null);
}

const displayMessCardSchema = z.object({
	mealDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "Must be ISO YYYY-MM-DD")
		.optional()
		.describe(
			"Provide ONLY when the user explicitly specifies a non-today calendar or relative date (YYYY-MM-DD, e.g. yesterday, tomorrow, last Sunday). Omit for 'today' or generic queries.",
		),
	mealSlot: z
		.enum([...MEAL_SLOTS, "all", "upcoming"])
		.default("upcoming")
		.describe(
			'Meal slot: "breakfast", "lunch", or "dinner" for specific meals; "all" when the user asks for a full day menu, all slots, or names a date without a meal slot (e.g. "today\'s menu", "what was last Sunday"); "upcoming" (default) for bare "menu"/"food" queries with automatic cutoff rollover.',
		),
	vendor: z
		.enum([...VENDORS, "all"])
		.optional()
		.describe(
			'Caterer: "cheftalk_regular", "cheftalk_jain", "tcb" (The Craving Brew / Uniworld), or "all" ONLY when the user explicitly asks to see all vendors/messes. Omit to use the caller\'s default mess.',
		),
});

type DisplayMessCardInput = z.infer<typeof displayMessCardSchema>;

/**
 * Terminal presentation tool serving mess meals with automatic cutoff and upcoming meal rollover.
 */
export class DisplayMessCardTool extends BaseTool<typeof displayMessCardSchema> {
	readonly name = "display_mess_card";
	readonly description =
		'Renders formatted WhatsApp mess meal cards: (1) Explicit all-vendor slot digest (e.g. "all vendor lunch", "compare all messes for dinner") -> pass mealSlot and vendor: "all" to render all caterers in one card; (2) Single-vendor or default-mess slot (e.g. "what\'s for dinner", "lunch menu", "cheftalk lunch") -> pass mealSlot and omit vendor (uses caller\'s default mess) or pass explicit vendor; (3) Generic menu or single-vendor menu (e.g. "menu", "food", "cheftalk menu") -> pass mealSlot: "upcoming" (default) for automatic cutoff, upcoming meal rollover, and caller\'s default mess; (4) Full day menu (e.g. "full day menu", "cheftalk full day menu") -> pass mealSlot: "all" (always single-vendor: explicit vendor or caller\'s default mess; vendor: "all" falls back to caller\'s default mess). Output is terminal. Call at most once per turn; never call speculatively in parallel.';
	protected readonly schema = displayMessCardSchema;

	private readonly userIdentity?: UserIdentityPort;
	private readonly getCurrentTime: () => Date;

	constructor(
		private readonly messRepository: MessRepositoryPort,
		userIdentityOrTime?: UserIdentityPort | (() => Date),
		getCurrentTime?: () => Date,
	) {
		super();
		const isFn = typeof userIdentityOrTime === "function";
		this.userIdentity = isFn ? undefined : userIdentityOrTime;
		this.getCurrentTime = isFn ? userIdentityOrTime : (getCurrentTime ?? (() => new Date()));
	}

	protected async run(
		args: DisplayMessCardInput,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const now = this.getCurrentTime();
		if (args.mealSlot === "all") {
			const vendor: Vendor =
				args.vendor && args.vendor !== "all"
					? args.vendor
					: await this.resolveUserDefaultVendor(context.userId);
			return this.handleFullDay(args.mealDate, vendor, now);
		}
		return this.handleSlotQuery(args, now, context);
	}

	private async handleFullDay(
		date: string | undefined,
		vendor: Vendor,
		now: Date,
	): Promise<ToolResult> {
		const targetDate = date ?? getISTISODate(now);
		const res = await this.messRepository.getResolvedMeal({ mealDate: targetDate, vendor });
		if (res.meals.length === 0 || !res.meals.some((m) => m.vendor === vendor)) {
			return {
				content: renderEmptyNotice({
					mealDate: targetDate,
					now,
					vendor,
					activeUpdates: filterVendorChanges(res.mealChanges, vendor),
				}),
				isTerminal: true,
			};
		}
		const content = renderSingleVendorFullDayDigest({ info: res, vendor, now });
		return { content, isTerminal: true };
	}

	private async handleSlotQuery(
		args: DisplayMessCardInput,
		now: Date,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const userDefault = await this.resolveUserDefaultVendor(context.userId);
		const vendor: Vendor | undefined =
			args.vendor === "all" ? undefined : (args.vendor ?? userDefault);
		const tipUserDefault = this.userIdentity ? userDefault : undefined;
		const { targetDate, targetSlot } = this.resolveSlotTarget(args, now);
		const res = await this.messRepository.getResolvedMeal({
			mealDate: targetDate,
			mealSlot: targetSlot,
			vendor,
		});

		if (res.meals.length === 0 || (vendor && !res.meals.some((m) => m.vendor === vendor))) {
			return {
				content: renderEmptyNotice({
					mealDate: targetDate,
					now,
					vendor,
					mealSlot: targetSlot,
					activeUpdates: filterVendorChanges(res.mealChanges, vendor),
				}),
				isTerminal: true,
			};
		}

		const content = vendor
			? renderSingleVendorSlotDetail({
					info: res,
					vendor,
					now,
					userDefaultVendor: tipUserDefault,
				})
			: renderMultiVendorSlotDigest({ info: res, now });

		return { content, isTerminal: true };
	}

	private async resolveUserDefaultVendor(userId: number): Promise<Vendor> {
		if (this.userIdentity) {
			const defaultVendor = await this.userIdentity.getDefaultVendor(userId);
			if (defaultVendor) return defaultVendor;
		}
		return "cheftalk_regular";
	}

	private resolveSlotTarget(
		args: DisplayMessCardInput,
		now: Date,
	): { targetDate: string; targetSlot: MealSlot } {
		if (args.mealSlot !== "upcoming") {
			return {
				targetDate: args.mealDate ?? getISTISODate(now),
				targetSlot: args.mealSlot as MealSlot,
			};
		}
		const upcoming = getNextUpcomingMealSlot(now);
		const targetDate = args.mealDate ?? upcoming.mealDate;
		const targetSlot =
			!args.mealDate || args.mealDate === upcoming.mealDate ? upcoming.mealSlot : "breakfast";
		return { targetDate, targetSlot };
	}
}
