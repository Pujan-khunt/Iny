/**
 * Connects PostgreSQL test suites to the isolated `iny_test` database using the same
 * `postgres.js` + Drizzle stack as production. Suites run serially under `fileParallelism: false`
 * in `vitest.config.js` so `beforeEach` truncations never race across test files.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { applicationSchema } from "../../src/adapters/outbound/databaseSchemas";

const DEFAULT_TEST_DB_NAME = "iny_test";
const TEST_DB_POOL_MAX = 1;
const TEST_DB_CLOSE_TIMEOUT_SECONDS = 5;

function readNonEmptyEnv(name: string): string | undefined {
	const value = process.env[name]?.trim();
	return value ? value : undefined;
}

/**
 * Resolves the PostgreSQL test URL from `TEST_DATABASE_URL` or derives `/${DEFAULT_TEST_DB_NAME}`
 * from `DATABASE_URL`, refusing any database whose name does not end with `_test`.
 */
function resolveTestDatabaseUrl(): string {
	let testUrl = readNonEmptyEnv("TEST_DATABASE_URL");
	let databaseUrl = readNonEmptyEnv("DATABASE_URL");

	if (!testUrl && !databaseUrl) {
		try {
			process.loadEnvFile();
		} catch {
			// Ignore missing .env when environment variables are injected externally.
		}
		testUrl = readNonEmptyEnv("TEST_DATABASE_URL");
		databaseUrl = readNonEmptyEnv("DATABASE_URL");
	}

	let resolvedUrl: string;
	if (testUrl) {
		resolvedUrl = testUrl;
	} else if (databaseUrl) {
		const url = new URL(databaseUrl);
		url.pathname = `/${DEFAULT_TEST_DB_NAME}`;
		resolvedUrl = url.toString();
	} else {
		throw new Error("TEST_DATABASE_URL or DATABASE_URL must be set to run PostgreSQL tests");
	}

	const parsed = new URL(resolvedUrl);
	if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
		throw new Error(`Invalid PostgreSQL test URL protocol: "${parsed.protocol}"`);
	}

	const dbName = parsed.pathname.replace(/^\/+|\/+$/g, "");
	if (!dbName.endsWith("_test")) {
		throw new Error(`Refusing to run PostgreSQL tests against non-test database "${dbName}"`);
	}

	return resolvedUrl;
}

/**
 * Opens a single-connection Drizzle + `postgres.js` client against the isolated `*_test` database.
 * Silences Postgres `TRUNCATE ... CASCADE` notices and returns `close()` for `afterAll` teardown.
 */
export function createPostgresTestDb() {
	const sqlClient = postgres(resolveTestDatabaseUrl(), {
		max: TEST_DB_POOL_MAX,
		onnotice: () => {},
	});
	const db = drizzle(sqlClient, { schema: applicationSchema });

	return {
		db,
		sqlClient,
		close: () => sqlClient.end({ timeout: TEST_DB_CLOSE_TIMEOUT_SECONDS }),
	};
}
