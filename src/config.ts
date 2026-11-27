/**
 * Single startup trust boundary for environment configuration.
 * Parses `process.env` once into a strongly-typed `Config` and fails fast on invalid values
 * so no other module needs to read or validate `process.env` directly.
 */

import { z } from "zod";

/**
 * Authorized user entry parsed from the `ALLOWED_USERS` environment variable.
 */
interface AllowedUser {
	phoneNumber: string;
	name: string | null;
}

/**
 * Replaces empty or whitespace-only strings (such as `LOG_LEVEL=` in a `.env` file)
 * with `undefined` before Zod validates the object, so `.default()` and `.optional()`
 * trigger instead of failing on `""`.
 */
function normalizeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const normalized: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string" && value.trim() === "") {
			normalized[key] = undefined;
		} else {
			normalized[key] = value;
		}
	}
	return normalized;
}

/**
 * Validates phone numbers against the E.164 international phone number standard
 * (7 to 15 digits including country code). Requires raw digits only with no `+` or spaces
 * because Baileys' WhatsApp pairing API rejects formatted numbers.
 */
function isValidPhoneNumber(phone: string): boolean {
	return (
		phone.length >= 7 && phone.length <= 15 && [...phone].every((ch) => ch >= "0" && ch <= "9")
	);
}

/**
 * Validates that a display name contains only English letters (A-Z, a-z) and spaces.
 */
function isValidUserName(name: string): boolean {
	return (
		name.length > 0 &&
		[...name].every((ch) => (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === " ")
	);
}

/**
 * Parses comma-separated `phone` or `phone:name` entries (where `:name` is optional)
 * into structured user objects.
 */
function parseAllowedUsers(raw: string): AllowedUser[] {
	return raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "")
		.map((entry) => {
			const colonIndex = entry.indexOf(":");
			if (colonIndex === -1) {
				return { phoneNumber: entry, name: null };
			}
			const phoneNumber = entry.slice(0, colonIndex).trim();
			const name = entry.slice(colonIndex + 1).trim();
			if (name === "") {
				return { phoneNumber, name: null };
			}
			return { phoneNumber, name };
		});
}

// prettier-ignore
const allowedUserSchema = z.object({
  phoneNumber: z
    .string()
    .refine(isValidPhoneNumber, "Each ALLOWED_USERS phone number must be 7 to 15 digits (E.164)"),
  name: z
    .string()
    .refine(isValidUserName, "Each ALLOWED_USERS name must contain only letters and spaces")
    .nullable(),
});

// prettier-ignore
const baseEnvSchema = z.object({
  DEEPSEEK_API_KEY: z
    .string({ error: "DEEPSEEK_API_KEY is required" })
    .trim()
    .min(3, "DEEPSEEK_API_KEY must be at least 3 characters"),
  BOT_PHONE_NUMBER: z
    .string({ error: "BOT_PHONE_NUMBER is required" })
    .trim()
    .refine(isValidPhoneNumber, "BOT_PHONE_NUMBER must contain 7 to 15 digits including country code (e.g. 15551234567)"),
  DATABASE_URL: z
    .string({ error: "DATABASE_URL is required" })
    .trim()
    .refine((url) => url.startsWith("postgres://") || url.startsWith("postgresql://"), "DATABASE_URL must be a valid PostgreSQL connection URI (postgres:// or postgresql://)"),
  FOOD_ANNOUNCEMENTS_GROUP_JID: z
    .string({ error: "FOOD_ANNOUNCEMENTS_GROUP_JID is required" })
    .trim()
    .refine((jid) => jid.endsWith("@g.us") && jid.length > "@g.us".length, "Must be a valid WhatsApp group JID ending in @g.us"),
  ALLOWED_USERS: z
    .string({ error: "ALLOWED_USERS is required" })
    .trim()
    .transform(parseAllowedUsers)
    .pipe(
      z
        .array(allowedUserSchema)
        .min(1, "ALLOWED_USERS must contain at least one user"),
    ),
  DB_MAX_CONNECTIONS: z
    .coerce.number()
    .int()
    .positive()
    .default(10),
  DEEPSEEK_BASE_URL: z
    .url()
    .default("https://api.deepseek.com"),
  DEEPSEEK_MODEL: z
    .string()
    .min(1)
    .default("deepseek-flash"),
  LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error", "fatal"])
    .default("info"),
  MAX_TOOL_ITERATIONS: z
    .coerce.number()
    .int()
    .positive()
    .max(20)
    .default(5),
  MAX_HISTORY_TURNS: z
    .coerce.number()
    .int()
    .positive()
    .max(100)
    .default(10),
  HISTORY_TTL_HOURS: z
    .coerce.number()
    .positive()
    .default(24),
  FOOD_WORKER_DEADLINE_MS: z
    .coerce.number()
    .int()
    .positive()
    .default(420_000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  LOG_TO_FILE: z
    .stringbool()
    .optional(),
  LOG_DIR: z
    .string()
    .min(1)
    .default("logs"),
  LOG_RETENTION_DAYS: z
    .coerce.number()
    .int()
    .positive()
    .default(7),
  LOG_PRETTY_CONSOLE: z
    .stringbool()
    .optional(),
});

type RawEnvConfig = z.infer<typeof baseEnvSchema>;

/**
 * Resolves logging defaults that depend on `NODE_ENV` after individual fields pass validation.
 * Uses `??` (nullish coalescing) so an explicit `false` in development is preserved, while
 * omitted values default to `true` in development and `false` in test or production.
 */
function applyEnvironmentDefaults(data: RawEnvConfig) {
	const isDevelopment = data.NODE_ENV === "development";
	return {
		...data,
		LOG_TO_FILE: data.LOG_TO_FILE ?? isDevelopment,
		LOG_PRETTY_CONSOLE: data.LOG_PRETTY_CONSOLE ?? isDevelopment,
	};
}

const envSchema = baseEnvSchema.transform(applyEnvironmentDefaults);

/**
 * Validated application configuration derived directly from `envSchema`.
 * `typeof envSchema` grabs the runtime schema's TypeScript type, and `z.infer<...>` extracts
 * its post-transform output shape so we never maintain a duplicate `interface Config` by hand.
 *
 * Example:
 *   Input schema fields:
 *     DB_MAX_CONNECTIONS: z.coerce.number().default(10)
 *     ALLOWED_USERS:      z.string().transform(parseAllowedUsers).pipe(...)
 *     LOG_TO_FILE:        z.stringbool().optional()  // resolved by applyEnvironmentDefaults
 *   Inferred `Config` output type:
 *     {
 *       DB_MAX_CONNECTIONS: number;
 *       ALLOWED_USERS: { phoneNumber: string; name: string | null }[];
 *       LOG_TO_FILE: boolean;
 *       ...
 *     }
 */
export type Config = z.infer<typeof envSchema>;

/**
 * Validates and loads environment configuration from `env` (defaulting to `process.env`).
 * @param env Raw environment key-value map to validate.
 * @returns Strongly-typed validated configuration with resolved defaults.
 * @throws Error containing formatted Zod validation details when configuration is invalid.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const result = envSchema.safeParse(normalizeEnv(env));
	if (!result.success) {
		throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
	}
	return result.data;
}
