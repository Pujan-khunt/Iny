/**
 * Terminal tool that updates a student's persistent default mess caterer
 * via `UserIdentityPort` and formats a WhatsApp confirmation message.
 */

import { z } from "zod";
import { BaseTool } from "./BaseTool";
import { VENDOR_DISPLAY_NAMES } from "./MessCardRenderer";
import type { ToolExecutionContext, ToolResult } from "../core/ports/ToolRegistryPort";
import type { UserIdentityPort } from "../core/ports/UserIdentityPort";
import { vendorSchema } from "../core/entities/MessMeal";

const setDefaultMessSchema = z.object({
	vendor: vendorSchema.describe("Mess caterer to set as default."),
});

export class SetDefaultMessTool extends BaseTool<typeof setDefaultMessSchema> {
	readonly name = "set_default_mess";
	readonly description =
		"Updates the user's persistent default mess caterer when they explicitly ask to change or set their default mess.";
	protected readonly schema = setDefaultMessSchema;

	constructor(private readonly userIdentity: UserIdentityPort) {
		super();
	}

	protected async run(
		args: z.infer<typeof setDefaultMessSchema>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const updated = await this.userIdentity.setDefaultVendor(context.userId, args.vendor);
		if (!updated) {
			throw new Error(`User ${context.userId} not found when updating default mess.`);
		}
		const label = VENDOR_DISPLAY_NAMES[updated];
		return {
			content: `✅ Your default vendor has been updated to *${label}*. When you ask for "menu", you'll see ${label} by default.`,
			isTerminal: true,
		};
	}
}
