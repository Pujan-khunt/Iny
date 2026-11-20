import path from "node:path";
import type { Sql } from "postgres";
import type { Config } from "../config";
import type { LoggerPort } from "../core/ports/LoggerPort";
import { runDatabaseMigrations } from "../adapters/outbound/dialogue-turn-repository/postgres/migrator";
import type { PostgresAccessControlAdapter } from "../adapters/outbound/access-control/postgres/PostgresAccessControlAdapter";
import type { PostgresPromptRegistryAdapter } from "../adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import type { PostgresFoodIngestionRepository } from "../adapters/outbound/mess/postgres/PostgresFoodIngestionRepository";
import type { BaileysConnectionManager } from "../adapters/outbound/whatsapp/BaileysConnectionManager";
import type { PostgresBaileysSessionManager } from "../adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import type { WhatsAppMessageRouter } from "../adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import type { FoodIngestionWorker } from "../adapters/inbound/workers/FoodIngestionWorker";
import { ApplicationLifecycle } from "./ApplicationLifecycle";
import { createRuntimeOperations } from "./RuntimeOperations";

export interface BootstrapDependencies {
	config: Config;
	logger: LoggerPort;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	db: any;
	sqlClient: Sql;
	access: PostgresAccessControlAdapter;
	connection: BaileysConnectionManager;
	sessions: PostgresBaileysSessionManager;
	router: WhatsAppMessageRouter;
	worker: FoodIngestionWorker;
	promptRegistry: PostgresPromptRegistryAdapter;
	food: PostgresFoodIngestionRepository;
}

/**
 * Boots the application runtime lifecycle operations and signal handlers.
 */
export function startApplication(deps: BootstrapDependencies): ApplicationLifecycle {
	const { config, logger, db, sqlClient, access, connection, sessions, router, worker } = deps;
	const operations = createRuntimeOperations({
		migrate: () => runDatabaseMigrations(db, logger),
		initFood: async () => {
			await deps.promptRegistry.syncFromDisk(path.join(process.cwd(), "prompts"));
			await deps.food.initialize(config.FOOD_ANNOUNCEMENTS_GROUP_JID);
		},
		subscribe: (h) => connection.subscribe("messages.upsert", h),
		handleUpsert: (u) => router.handleUpsert(u as Parameters<typeof router.handleUpsert>[0]),
		initSession: () => sessions.initSession(),
		startConnection: (s) =>
			connection.start({
				session: s as Parameters<typeof connection.start>[0]["session"],
				botPhoneNumber: config.BOT_PHONE_NUMBER,
			}),
		startWorker: () => worker.start(),
		stopWorker: () => worker.stop(),
	});

	const allowedUsers = config.ALLOWED_USERS.map((p, i) => ({
		phoneNumber: p,
		name: config.ALLOWED_USER_NAMES[i] || null,
	}));

	const lifecycle = new ApplicationLifecycle(
		logger,
		() => connection.disconnect(),
		(t) => sqlClient.end({ timeout: t }),
		process.exit,
		access,
		allowedUsers,
		operations,
	);

	lifecycle.attachSignalHandlers();
	lifecycle.start().catch((err) => lifecycle.startupFailure(err));
	return lifecycle;
}
