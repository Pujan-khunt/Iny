/**
 * Production Composition Root for Iny.
 * Loads validated environment configuration, wires all concrete adapters, domain services,
 * tools, and inbound drivers, and registers ordered boot/shutdown steps with ApplicationLifecycle.
 */

import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { FoodAnnouncementInboundAdapter } from "./adapters/inbound/whatsapp/FoodAnnouncementInboundAdapter";
import { DirectMessageInboundAdapter } from "./adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { WhatsAppMessageContentExtractor } from "./adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";
import { WhatsAppMessageNormalizer } from "./adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
import { WhatsAppMessageRouter } from "./adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import { FoodIngestionWorker } from "./adapters/inbound/workers/FoodIngestionWorker";
import { applicationSchema } from "./adapters/outbound/databaseSchemas";
import { PostgresDialogueTurnRepository } from "./adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import { DeepseekLLMAdapter } from "./adapters/outbound/llm/DeepseekLLMAdapter";
import { PinoLoggerAdapter } from "./adapters/outbound/logger/PinoLoggerAdapter";
import { PdfRasterizer } from "./adapters/outbound/mess/extraction/PdfRasterizer";
import { XlsxExtractor } from "./adapters/outbound/mess/extraction/XlsxExtractor";
import { PostgresMessInboxAdapter } from "./adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { PostgresMessIngestionRepository } from "./adapters/outbound/mess/postgres/PostgresMessIngestionRepository";
import { PostgresMessRepository } from "./adapters/outbound/mess/postgres/PostgresMessRepository";
import { PostgresPromptRegistryAdapter } from "./adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { InMemoryToolRegistry } from "./adapters/outbound/tool-registry/InMemoryToolRegistry";
import { PostgresUserIdentityAdapter } from "./adapters/outbound/user-identity/postgres/PostgresUserIdentityAdapter";
import { BaileysConnectionManager } from "./adapters/outbound/whatsapp/BaileysConnectionManager";
import { BaileysMessageFeedbackAdapter } from "./adapters/outbound/whatsapp/BaileysMessageFeedbackAdapter";
import { BaileysMessageSenderAdapter } from "./adapters/outbound/whatsapp/BaileysMessageSenderAdapter";
import { BaileysPairingManager } from "./adapters/outbound/whatsapp/BaileysPairingManager";
import { PostgresBaileysSessionManager } from "./adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import { suppressLibsignalLogs } from "./adapters/outbound/whatsapp/suppressLibsignalLogs";
import { loadConfig } from "./config";
import type { LoggerPort } from "./core/ports/LoggerPort";
import { AgentLoop } from "./core/services/AgentLoop";
import { ConversationContextLoader } from "./core/services/ConversationContextLoader";
import { MessPipelinePass0Classify } from "./core/services/mess-ingestion/MessPipelinePass0Classify";
import { MessPipelinePass1Extract } from "./core/services/mess-ingestion/MessPipelinePass1Extract";
import { MessPipelinePass2Verify } from "./core/services/mess-ingestion/MessPipelinePass2Verify";
import { MessPipelinePass3Repair } from "./core/services/mess-ingestion/MessPipelinePass3Repair";
import { MessPipelinePass4Gate } from "./core/services/mess-ingestion/MessPipelinePass4Gate";
import { ModalityPreparer } from "./core/services/mess-ingestion/ModalityPreparer";
import { HandleIncomingUserMessage } from "./core/use-cases/HandleIncomingUserMessage";
import { IngestMessMessage } from "./core/use-cases/IngestMessMessage";
import { ApplicationLifecycle } from "./runtime/ApplicationLifecycle";
import { DisplayMessCardTool } from "./tools/DisplayMessCardTool";
import { QueryMessDetailsTool } from "./tools/QueryMessDetailsTool";
import { SetDefaultMessTool } from "./tools/SetDefaultMessTool";

const DB_IDLE_TIMEOUT_SECONDS = 20;
const DB_CONNECT_TIMEOUT_SECONDS = 10;
const DB_SHUTDOWN_TIMEOUT_SECONDS = 5;
const MS_PER_HOUR = 3_600_000;
const WHATSAPP_SESSION_ID = "default";
const MIGRATIONS_DIR = path.join(process.cwd(), "drizzle", "migrations");
const PROMPTS_DIR = path.join(process.cwd(), "prompts");

// --- Runtime & Database ---

const config = loadConfig();
suppressLibsignalLogs();

const logger = PinoLoggerAdapter.createFromConfig(config);

function createModuleLogger(module: string): LoggerPort {
	return logger.child({ module });
}

const sqlClient = postgres(config.DATABASE_URL, {
	max: config.DB_MAX_CONNECTIONS,
	idle_timeout: DB_IDLE_TIMEOUT_SECONDS,
	connect_timeout: DB_CONNECT_TIMEOUT_SECONDS,
	onnotice: () => {},
});
const db = drizzle(sqlClient, { schema: applicationSchema });

// --- Outbound Adapters ---

const turns = new PostgresDialogueTurnRepository(db, createModuleLogger("dialogue-turns"));
const messRepository = new PostgresMessRepository(db, createModuleLogger("mess-repository"));
const messInboxAdapter = new PostgresMessInboxAdapter(db);
const messIngestionRepository = new PostgresMessIngestionRepository(db);
const promptRegistryAdapter = new PostgresPromptRegistryAdapter(db);
const userIdentityAdapter = new PostgresUserIdentityAdapter(db);
const deepseekLLMAdapter = new DeepseekLLMAdapter(
	config.DEEPSEEK_API_KEY,
	createModuleLogger("llm"),
	{
		baseURL: config.DEEPSEEK_BASE_URL,
		model: config.DEEPSEEK_MODEL,
	},
);

// --- Food Ingestion Pipeline ---

const ingestMessMessage = new IngestMessMessage(
	new ModalityPreparer(new PdfRasterizer(promisify(execFile)), new XlsxExtractor()),
	new MessPipelinePass0Classify(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass1Extract(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass2Verify(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass3Repair(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass4Gate(),
	messIngestionRepository,
	createModuleLogger("food-ingestion"),
);
const workerLogger = createModuleLogger("food-worker");
const worker = new FoodIngestionWorker({
	inbox: messInboxAdapter,
	ingestMessMessage,
	logger: workerLogger,
	deadlineMs: config.FOOD_WORKER_DEADLINE_MS,
});

// --- Tools & Dialogue Pipeline ---

const registry = new InMemoryToolRegistry(createModuleLogger("tool-registry"));
for (const tool of [
	new DisplayMessCardTool(messRepository, userIdentityAdapter),
	new QueryMessDetailsTool(messRepository, userIdentityAdapter),
	new SetDefaultMessTool(userIdentityAdapter),
]) {
	registry.register(tool);
}

const loop = new AgentLoop(deepseekLLMAdapter, registry, promptRegistryAdapter, {
	maxToolIterations: config.MAX_TOOL_ITERATIONS,
});
const context = new ConversationContextLoader(turns, {
	maxTurns: config.MAX_HISTORY_TURNS,
	ttlMs: config.HISTORY_TTL_HOURS * MS_PER_HOUR,
});

// --- WhatsApp Transport & Routing ---

const sessions = new PostgresBaileysSessionManager(
	db,
	createModuleLogger("whatsapp-session"),
	WHATSAPP_SESSION_ID,
);
const pairing = new BaileysPairingManager(createModuleLogger("whatsapp-pairing"));
const connection = new BaileysConnectionManager(
	createModuleLogger("whatsapp-connection"),
	pairing,
	sessions,
	{
		onFatalDisconnect: (reason, error) => {
			void lifecycle.fatal(reason, error);
		},
	},
);
const sender = new BaileysMessageSenderAdapter(connection);
const feedback = new BaileysMessageFeedbackAdapter(connection);
const handleUser = new HandleIncomingUserMessage(
	sender,
	feedback,
	turns,
	context,
	loop,
	createModuleLogger("handle-user-message"),
);

async function resolveLidForPn(pnJid: string): Promise<string | null> {
	return (await connection.getSocket()?.signalRepository.lidMapping.getLIDForPN(pnJid)) ?? null;
}

const foodAnnouncementAdapter = new FoodAnnouncementInboundAdapter({
	targetGroupJid: config.FOOD_ANNOUNCEMENTS_GROUP_JID,
	inbox: messInboxAdapter,
	logger: createModuleLogger("food-announcements"),
});
const directMessageAdapter = new DirectMessageInboundAdapter(
	handleUser,
	userIdentityAdapter,
	resolveLidForPn,
	createModuleLogger("direct-message"),
);
const router = new WhatsAppMessageRouter(
	new WhatsAppMessageNormalizer(
		createModuleLogger("normalizer"),
		new WhatsAppMessageContentExtractor(createModuleLogger("content-extractor")),
	),
	createModuleLogger("router"),
)
	.register(foodAnnouncementAdapter)
	.register(directMessageAdapter);

// --- Process Lifecycle ---

const lifecycle = new ApplicationLifecycle({
	logger,
	exit: (code) => process.exit(code),
	flushLogs: () => logger.flush(),
	startupSteps: [
		{
			name: "migrations",
			run: () => migrate(db, { migrationsFolder: MIGRATIONS_DIR }),
		},
		{
			name: "prompts",
			run: () => promptRegistryAdapter.syncFromDisk(PROMPTS_DIR),
		},
		{
			name: "food-inbox-recovery",
			run: async () => {
				const recovered = await messInboxAdapter.recoverStaleProcessingJobs();
				if (recovered.requeued > 0 || recovered.failed > 0) {
					workerLogger.info("Recovered orphaned mess_inbox processing jobs on startup", {
						requeued: recovered.requeued,
						failed: recovered.failed,
					});
				}
			},
		},
		{
			name: "food-worker",
			run: () => worker.start(),
		},
		{
			name: "whatsapp-router",
			run: () => {
				connection.subscribe("messages.upsert", (upsert) => router.handleUpsert(upsert));
			},
		},
		{
			name: "whatsapp-connection",
			run: async (signal) => {
				const session = await sessions.initSession();
				signal.throwIfAborted();
				await connection.start({
					session,
					botPhoneNumber: config.BOT_PHONE_NUMBER,
					signal,
				});
			},
		},
	],
	shutdownSteps: [
		{
			name: "whatsapp-connection",
			run: () => connection.disconnect(),
		},
		{
			name: "food-worker",
			run: () => worker.stop(),
		},
		{
			name: "database-pool",
			run: () => sqlClient.end({ timeout: DB_SHUTDOWN_TIMEOUT_SECONDS }),
		},
	],
});

lifecycle.attachSignalHandlers();
void lifecycle.start().catch((error) => lifecycle.fatal("startup", error));
