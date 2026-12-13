/**
 * Terminal menu-display tool that resolves IST meal targets and caller default
 * vendor preferences, queries `MessRepositoryPort`, and renders WhatsApp cards.
 */

import { z } from "zod";
import { BaseTool } from "./BaseTool";
import {
	createMealDateSchema,
	resolveMealTarget,
	resolveUserDefaultVendor,
} from "./messToolHelpers";
import type { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import type { MessRepositoryPort } from "../core/ports/MessRepositoryPort";
import type { UserIdentityPort } from "../core/ports/UserIdentityPort";
import { MEAL_SLOTS, type MessMeal, VENDORS, type Vendor } from "../core/entities/MessMeal";
import {
	renderEmptyNotice,
	renderMultiVendorSlotDigest,
	renderSingleVendorFullDayDigest,
	renderSingleVendorSlotDetail,
} from "./MessCardRenderer";

function hasRenderableMeals(meals: readonly MessMeal[], vendor?: Vendor): boolean {
	return meals.some((meal) => (!vendor || meal.vendor === vendor) && meal.items.length > 0);
}

const displayMessCardSchema = z.object({
	mealDate: createMealDateSchema(
		"ISO calendar date in YYYY-MM-DD format. Provide ONLY for explicit non-today dates (e.g. yesterday, tomorrow, last Sunday); omit for 'today' or generic queries.",
	),
	mealSlot: z
		.enum([...MEAL_SLOTS, "all", "upcoming"])
		.default("upcoming")
		.describe(
			'Meal slot: "breakfast", "lunch", or "dinner" for a specific meal; "all" for a single-vendor full-day menu (also use when a date is named without a slot); "upcoming" (default) for bare menu queries with automatic cutoff rollover.',
		),
	vendor: z
		.enum([...VENDORS, "all"])
		.optional()
		.describe(
			'Mess caterer, or "all" ONLY when the user explicitly asks for all vendors/messes on a single meal slot (ignored for full-day queries). Omit to use the caller\'s default mess.',
		),
});

export class DisplayMessCardTool extends BaseTool<typeof displayMessCardSchema> {
	readonly name = "display_mess_card";
	readonly description =
		"Renders a formatted WhatsApp mess menu card directly to the user for a meal slot (single vendor or all-vendor comparison) or a single-vendor full day. Use this for menu display requests instead of query_mess_details.";
	protected readonly schema = displayMessCardSchema;

	constructor(
		private readonly messRepository: MessRepositoryPort,
		private readonly userIdentity: UserIdentityPort,
		private readonly getCurrentTime: () => Date = () => new Date(),
	) {
		super();
	}

	protected async run(
		args: z.infer<typeof displayMessCardSchema>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const now = this.getCurrentTime();
		const { targetDate, targetSlot } = resolveMealTarget(args.mealDate, args.mealSlot, now);
		const userDefault = await resolveUserDefaultVendor(this.userIdentity, context.userId);

		if (!targetSlot) {
			const vendor: Vendor = args.vendor && args.vendor !== "all" ? args.vendor : userDefault;
			return this.handleFullDay(targetDate, vendor, now);
		}

		const vendor: Vendor | undefined =
			args.vendor === "all" ? undefined : (args.vendor ?? userDefault);
		return this.handleSlotQuery(targetDate, targetSlot, vendor, userDefault, now);
	}

	private async handleFullDay(targetDate: string, vendor: Vendor, now: Date): Promise<ToolResult> {
		const res = await this.messRepository.getResolvedMeal({ mealDate: targetDate, vendor });
		if (!hasRenderableMeals(res.meals, vendor)) {
			return {
				content: renderEmptyNotice({
					mealDate: targetDate,
					now,
					vendor,
					activeUpdates: res.mealChanges,
				}),
				isTerminal: true,
			};
		}
		return {
			content: renderSingleVendorFullDayDigest({ info: res, vendor, now }),
			isTerminal: true,
		};
	}

	private async handleSlotQuery(
		targetDate: string,
		targetSlot: (typeof MEAL_SLOTS)[number],
		vendor: Vendor | undefined,
		userDefault: Vendor,
		now: Date,
	): Promise<ToolResult> {
		const res = await this.messRepository.getResolvedMeal({
			mealDate: targetDate,
			mealSlot: targetSlot,
			vendor,
		});

		if (!hasRenderableMeals(res.meals, vendor)) {
			return {
				content: renderEmptyNotice({
					mealDate: targetDate,
					now,
					vendor,
					mealSlot: targetSlot,
					activeUpdates: res.mealChanges,
				}),
				isTerminal: true,
			};
		}

		const content = vendor
			? renderSingleVendorSlotDetail({
					info: res,
					vendor,
					now,
					userDefaultVendor: userDefault,
				})
			: renderMultiVendorSlotDigest({ info: res, now });

		return { content, isTerminal: true };
	}
}
