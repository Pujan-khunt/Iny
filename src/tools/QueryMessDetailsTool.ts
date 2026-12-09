import { z } from "zod";
import { BaseTool } from "./BaseTool";
import { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import { MessRepositoryPort } from "../core/ports/MessRepositoryPort";
import { UserIdentityPort } from "../core/ports/UserIdentityPort";
import {
	MEAL_SLOTS,
	MealSlot,
	Vendor,
	getNextUpcomingMealSlot,
	vendorSchema,
} from "../core/entities/MessMeal";
import { getISTISODate } from "../core/utils/Temporal";

const queryMessDetailsSchema = z.object({
	mealDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "Must be ISO YYYY-MM-DD")
		.optional()
		.describe(
			"ISO calendar date in YYYY-MM-DD format. Provide only for non-today dates; omit for 'today' or generic queries.",
		),
	mealSlot: z
		.enum([...MEAL_SLOTS, "all", "upcoming"])
		.default("all")
		.describe(
			'Meal slot: "breakfast", "lunch", or "dinner" for specific meals; "all" (default) to inspect dishes across all slots of the day; "upcoming" for the current/upcoming active meal.',
		),
	vendor: vendorSchema
		.optional()
		.describe(
			'Optional vendor caterer: "cheftalk_regular", "cheftalk_jain", or "tcb". Omit to query across all vendors or when the user asks about "my mess" / "our mess" (includes caller\'s default vendor alongside meals).',
		),
});

type QueryMessDetailsInput = z.infer<typeof queryMessDetailsSchema>;

/**
 * Conversational tool serving analytical or specific dietary questions.
 * Returns raw structured JSON of ResolvedMealInfo with isTerminal: false.
 */
export class QueryMessDetailsTool extends BaseTool<typeof queryMessDetailsSchema> {
	readonly name = "query_mess_details";
	readonly description =
		'Queries raw structured mess meal data (dishes, seating locations, extensions, live substitutions) strictly for specific dietary, ingredient, or comparative questions (e.g. "is there paneer in lunch?", "who is serving chicken today?"). Do NOT use this tool for showing general menus or meal cards (use display_mess_card instead).';
	protected readonly schema = queryMessDetailsSchema;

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
		args: QueryMessDetailsInput,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const now = this.getCurrentTime();
		const { targetDate, targetSlot } = this.resolveTarget(args, now);
		const userDefaultVendor = await this.resolveUserDefaultVendor(context.userId);

		const resolved = await this.messRepository.getResolvedMeal({
			mealDate: targetDate,
			mealSlot: targetSlot,
			vendor: args.vendor,
		});

		const payload = userDefaultVendor ? { userDefaultVendor, ...resolved } : resolved;

		return {
			content: JSON.stringify(payload),
			isTerminal: false,
		};
	}

	private async resolveUserDefaultVendor(userId: number): Promise<Vendor | undefined> {
		if (this.userIdentity) {
			return (await this.userIdentity.getDefaultVendor(userId)) ?? "cheftalk_regular";
		}
		return undefined;
	}

	private resolveTarget(
		args: QueryMessDetailsInput,
		now: Date,
	): { targetDate: string; targetSlot?: MealSlot } {
		if (args.mealSlot === "upcoming") {
			const upcoming = getNextUpcomingMealSlot(now);
			const targetDate = args.mealDate ?? upcoming.mealDate;
			const targetSlot =
				!args.mealDate || args.mealDate === upcoming.mealDate ? upcoming.mealSlot : "breakfast";
			return { targetDate, targetSlot };
		}
		if (args.mealSlot === "all") {
			return {
				targetDate: args.mealDate ?? getISTISODate(now),
				targetSlot: undefined,
			};
		}
		return {
			targetDate: args.mealDate ?? getISTISODate(now),
			targetSlot: args.mealSlot,
		};
	}
}
