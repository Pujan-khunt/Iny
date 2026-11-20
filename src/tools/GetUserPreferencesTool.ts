import { z } from "zod";
import { BaseTool } from "./BaseTool";
import { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import { UserIdentityPort } from "../core/ports/UserIdentityPort";

const getUserPreferencesSchema = z.object({});

type GetUserPreferencesInput = z.infer<typeof getUserPreferencesSchema>;

/**
 * Tool for retrieving a student's persistent preferences.
 * Fetches batch cohort, preferred caterer, and name from the user identity store.
 */
export class GetUserPreferencesTool extends BaseTool<typeof getUserPreferencesSchema> {
	readonly name = "get_user_preferences";
	readonly description =
		"Retrieves student's saved batch cohort, preferred caterer, and name. " +
		"Trigger when answering meal or seating questions.";
	readonly schema = getUserPreferencesSchema as typeof getUserPreferencesSchema &
		Record<string, unknown>;

	constructor(private readonly userPort: UserIdentityPort) {
		super();
	}

	protected async run(
		_args: GetUserPreferencesInput,
		context?: ToolExecutionContext,
	): Promise<ToolResult> {
		const userId = Number(context?.userId);
		if (!context?.userId || Number.isNaN(userId)) {
			return {
				content: "Error: Valid user identity required in execution context.",
				isTerminal: false,
			};
		}

		try {
			const preferences = await this.userPort.getUserPreferences(userId);
			return {
				content: JSON.stringify(preferences),
				isTerminal: false,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				content: `Error: Failed to retrieve user preferences: ${message}`,
				isTerminal: false,
			};
		}
	}
}
