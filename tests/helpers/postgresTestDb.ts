/**
 * Connects PostgreSQL adapter test suites to the dedicated `iny_test` Docker database
 * using the same `postgres.js` + Drizzle stack used in production, avoiding `pg-mem` fakes.
 */

import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { applicationSchema } from "../../src/adapters/outbound/databaseSchemas";

/**
 * Resolves the PostgreSQL connection string for isolated database tests.
 * - Loads `.env` via `process.loadEnvFile()` if neither `TEST_DATABASE_URL` nor `DATABASE_URL` is set.
 * - Uses `TEST_DATABASE_URL` directly when provided, or derives `/iny_test` from `DATABASE_URL`.
 * - Throws if the target database name does not end with `_test` so tests can never truncate the dev/prod database.
 *
 * @returns Validated PostgreSQL connection URL pointing to a `*_test` database.
 * @throws Error When no database URL is configured or the target database name does not end with `_test`.
 */
function resolveTestDatabaseUrl(): string {
	if (!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL) {
		try {
			process.loadEnvFile();
		} catch {
			// Ignore missing .env when environment variables are injected externally.
		}
	}

	let resolvedUrl: string;
	if (process.env.TEST_DATABASE_URL) {
		resolvedUrl = process.env.TEST_DATABASE_URL;
	} else if (process.env.DATABASE_URL) {
		const url = new URL(process.env.DATABASE_URL);
		url.pathname = "/iny_test";
		resolvedUrl = url.toString();
	} else {
		throw new Error("TEST_DATABASE_URL or DATABASE_URL must be set to run PostgreSQL tests");
	}

	const dbName = new URL(resolvedUrl).pathname.replace(/^\//, "");
	if (!dbName.endsWith("_test")) {
		throw new Error(`Refusing to run PostgreSQL tests against non-test database "${dbName}"`);
	}

	return resolvedUrl;
}

/**
 * Opens a Drizzle + `postgres.js` client against the isolated `*_test` database for a test suite.
 * Uses `max: 1` (a single connection per suite is enough and avoids exhausting pool slots across files)
 * and `onnotice: () => {}` (silences noisy Postgres `TRUNCATE ... CASCADE` notices during `beforeEach`).
 * Call `close()` inside Vitest's `afterAll` hook so open sockets do not keep the test runner alive.
 *
 * @returns An object with `{ db, sqlClient, close }`:
 * - `db`: Drizzle `postgres-js` database instance to pass into Postgres adapters and run test assertions.
 * - `sqlClient`: Underlying `postgres.js` tagged-template client for table truncation in `beforeEach`.
 * - `close`: Closes the connection gracefully (with a 5-second timeout) in `afterAll`.
 */
export function createPostgresTestDb() {
	const sqlClient = postgres(resolveTestDatabaseUrl(), {
		max: 1,
		onnotice: () => {},
	});
	const db = drizzle(sqlClient, { schema: applicationSchema });

	return {
		db,
		sqlClient,
		close: () => sqlClient.end({ timeout: 5 }),
	};
}
