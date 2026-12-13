/**
 * Analytical read-only tool returning raw structured mess data (`ResolvedMealInfo`
 * plus the caller's default vendor) so the LLM can answer dietary or comparative questions.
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
import { MEAL_SLOTS, vendorSchema } from "../core/entities/MessMeal";

const queryMessDetailsSchema = z.object({
	mealDate: createMealDateSchema(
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
			'Optional mess caterer. Omit to query across all vendors or when asking about "my mess" / "our mess" (returns the caller\'s default vendor alongside meals).',
		),
});

export class QueryMessDetailsTool extends BaseTool<typeof queryMessDetailsSchema> {
	readonly name = "query_mess_details";
	readonly description =
		'Queries raw structured mess meal data (dishes, seating locations, extensions, live substitutions) strictly for specific dietary, ingredient, or comparative questions (e.g. "is there paneer in lunch?", "who is serving chicken today?"). Do NOT use this tool for showing general menus or meal cards (use display_mess_card instead).';
	protected readonly schema = queryMessDetailsSchema;

	constructor(
		private readonly messRepository: MessRepositoryPort,
		private readonly userIdentity: UserIdentityPort,
		private readonly getCurrentTime: () => Date = () => new Date(),
	) {
		super();
	}

	protected async run(
		args: z.infer<typeof queryMessDetailsSchema>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const now = this.getCurrentTime();
		const { targetDate, targetSlot } = resolveMealTarget(args.mealDate, args.mealSlot, now);
		const userDefaultVendor = await resolveUserDefaultVendor(this.userIdentity, context.userId);

		const resolved = await this.messRepository.getResolvedMeal({
			mealDate: targetDate,
			mealSlot: targetSlot,
			vendor: args.vendor,
		});

		return {
			content: JSON.stringify({ userDefaultVendor, ...resolved }),
			isTerminal: false,
		};
	}
}
