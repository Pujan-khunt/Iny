import { z } from "zod";
import { BaseTool } from "./BaseTool";
import { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import { UserIdentityPort, UserPreferences } from "../core/ports/UserIdentityPort";
import { BatchTokenNormalizer } from "../core/services/BatchTokenNormalizer";

const setUserPreferencesSchema = z
	.object({
		batch: z.string().trim().min(1).optional(),
		vendor: z.enum(["cheftalk_regular", "cheftalk_jain", "tcb"]).optional(),
		name: z.string().trim().min(1).max(64).optional(),
	})
	.refine((d) => d.batch !== undefined || d.vendor !== undefined || d.name !== undefined, {
		message: "At least one field (batch, vendor, or name) must be provided",
	});

type SetUserPreferencesInput = z.infer<typeof setUserPreferencesSchema>;

/**
 * Tool for updating student preferences in PostgreSQL.
 * Modifies batch cohort, preferred caterer, or display name.
 */
export class SetUserPreferencesTool extends BaseTool<typeof setUserPreferencesSchema> {
	readonly name = "set_user_preferences";
	readonly description =
		"Updates student's batch cohort, caterer, or name in PostgreSQL. " +
		"Trigger when student explicitly requests preference updates.";
	readonly schema = setUserPreferencesSchema as typeof setUserPreferencesSchema &
		Record<string, unknown>;

	constructor(private readonly userPort: UserIdentityPort) {
		super();
	}

	protected async run(
		args: SetUserPreferencesInput,
		context?: ToolExecutionContext,
	): Promise<ToolResult> {
		const userId = Number(context?.userId);
		if (!context?.userId || Number.isNaN(userId)) {
			return {
				content: "Error: Valid user identity required in execution context.",
				isTerminal: true,
			};
		}

		const updates: Partial<UserPreferences> = {
			...(args.batch !== undefined && {
				batch: BatchTokenNormalizer.normalize(args.batch),
			}),
			...(args.vendor !== undefined && { vendor: args.vendor }),
			...(args.name !== undefined && { name: args.name }),
		};

		try {
			const updated = await this.userPort.setUserPreferences(userId, updates);
			return {
				content: `Preferences updated successfully (batch: ${updated.batch}, mess: ${updated.vendor}).`,
				isTerminal: true,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				content: `Error: Failed to update user preferences: ${message}`,
				isTerminal: true,
			};
		}
	}
}
