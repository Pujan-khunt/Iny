import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { loadConfig } from "./config";
import { runDatabaseMigrations } from "./adapters/outbound/dialogue-turn-repository/postgres/migrator";
import { applicationSchema } from "./adapters/outbound/databaseSchemas";
import { PinoLoggerAdapter } from "./adapters/outbound/logger/PinoLoggerAdapter";
import { InMemoryToolRegistry } from "./adapters/outbound/tool-registry/InMemoryToolRegistry";
import { DeepseekLLMAdapter } from "./adapters/outbound/llm/DeepseekLLMAdapter";
import { PostgresDialogueTurnRepository } from "./adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import { PostgresUserIdentityAdapter } from "./adapters/outbound/user-identity/postgres/PostgresUserIdentityAdapter";
import { PostgresBaileysSessionManager } from "./adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import { BaileysPairingManager } from "./adapters/outbound/whatsapp/BaileysPairingManager";
import { BaileysConnectionManager } from "./adapters/outbound/whatsapp/BaileysConnectionManager";
import { BaileysMessageSenderAdapter } from "./adapters/outbound/whatsapp/BaileysMessageSenderAdapter";
import { BaileysMessageFeedbackAdapter } from "./adapters/outbound/whatsapp/BaileysMessageFeedbackAdapter";
import { suppressLibsignalLogs } from "./adapters/outbound/whatsapp/suppressLibsignalLogs";
import { PostgresMessInboxAdapter } from "./adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { PostgresMessIngestionRepository } from "./adapters/outbound/mess/postgres/PostgresMessIngestionRepository";
import { PostgresMessRepository } from "./adapters/outbound/mess/postgres/PostgresMessRepository";
import { PostgresPromptRegistryAdapter } from "./adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { PdfRasterizer } from "./adapters/outbound/mess/extraction/PdfRasterizer";
import { MessPipelinePass0Classify } from "./core/services/mess-ingestion/MessPipelinePass0Classify";
import { MessPipelinePass1Extract } from "./core/services/mess-ingestion/MessPipelinePass1Extract";
import { MessPipelinePass2Verify } from "./core/services/mess-ingestion/MessPipelinePass2Verify";
import { MessPipelinePass3Repair } from "./core/services/mess-ingestion/MessPipelinePass3Repair";
import { MessPipelinePass4Gate } from "./core/services/mess-ingestion/MessPipelinePass4Gate";
import { ModalityPreparer } from "./core/services/mess-ingestion/ModalityPreparer";
import { AgentLoop } from "./core/services/AgentLoop";
import { IngestMessMessage } from "./core/use-cases/IngestMessMessage";
import { HandleIncomingUserMessage } from "./core/use-cases/HandleIncomingUserMessage";
import { ConversationContextLoader } from "./core/services/ConversationContextLoader";
import { DisplayMessCardTool } from "./tools/DisplayMessCardTool";
import { QueryMessDetailsTool } from "./tools/QueryMessDetailsTool";
import { SetDefaultMessTool } from "./tools/SetDefaultMessTool";
import { DirectMessageInboundAdapter } from "./adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { FoodAnnouncementInboundAdapter } from "./adapters/inbound/whatsapp/FoodAnnouncementInboundAdapter";
import { WhatsAppMessageContentExtractor } from "./adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";
import { WhatsAppMessageNormalizer } from "./adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
import { WhatsAppMessageRouter } from "./adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import { FoodIngestionWorker } from "./adapters/inbound/workers/FoodIngestionWorker";
import { ApplicationLifecycle } from "./runtime/ApplicationLifecycle";

const config = loadConfig();
suppressLibsignalLogs();
const logger = PinoLoggerAdapter.createFromConfig(config),
	logMod = (m: string) => logger.child({ module: m }),
	registry = new InMemoryToolRegistry(logger);
const sqlClient = postgres(config.DATABASE_URL, {
		max: config.DB_MAX_CONNECTIONS,
		idle_timeout: 20,
		connect_timeout: 10,
		onnotice: () => {},
	}),
	db = drizzle(sqlClient, { schema: applicationSchema });
const turns = new PostgresDialogueTurnRepository(db, logger),
	messRepository = new PostgresMessRepository(db, logMod("mess-repository"));
const deepseekLLMAdapter = new DeepseekLLMAdapter(config.DEEPSEEK_API_KEY, logger, {
	baseURL: config.DEEPSEEK_BASE_URL,
	model: config.DEEPSEEK_MODEL,
});
const messInboxAdapter = new PostgresMessInboxAdapter(db),
	messIngestionRepository = new PostgresMessIngestionRepository(db),
	promptRegistryAdapter = new PostgresPromptRegistryAdapter(db),
	userIdentityAdapter = new PostgresUserIdentityAdapter(db);
const ingestMessMessage = new IngestMessMessage(
	new ModalityPreparer(new PdfRasterizer(promisify(execFile))),
	new MessPipelinePass0Classify(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass1Extract(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass2Verify(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass3Repair(deepseekLLMAdapter, promptRegistryAdapter),
	new MessPipelinePass4Gate(),
	messIngestionRepository,
	logMod("food-ingestion"),
);
const workerLogger = logMod("food-worker");
const worker = new FoodIngestionWorker({
	inbox: messInboxAdapter,
	ingestMessMessage,
	logger: workerLogger,
	deadlineMs: config.FOOD_WORKER_DEADLINE_MS,
});
[
	new DisplayMessCardTool(messRepository, userIdentityAdapter),
	new QueryMessDetailsTool(messRepository, userIdentityAdapter),
	new SetDefaultMessTool(userIdentityAdapter),
].forEach((t) => registry.register(t));
const sessions = new PostgresBaileysSessionManager(db, logger, "default"),
	pairing = new BaileysPairingManager(logger),
	connection = new BaileysConnectionManager(logger, pairing, sessions),
	sender = new BaileysMessageSenderAdapter(connection),
	feedback = new BaileysMessageFeedbackAdapter(connection);
const loop = new AgentLoop(deepseekLLMAdapter, registry, promptRegistryAdapter, {
	maxToolIterations: config.MAX_TOOL_ITERATIONS,
});
const context = new ConversationContextLoader(turns, {
	maxTurns: config.MAX_HISTORY_TURNS,
	ttlMs: config.HISTORY_TTL_HOURS * 3_600_000,
});
const handleUser = new HandleIncomingUserMessage(sender, feedback, turns, context, loop, logger);
const foodAnnouncementAdapter = new FoodAnnouncementInboundAdapter({
	targetGroupJid: config.FOOD_ANNOUNCEMENTS_GROUP_JID,
	inbox: messInboxAdapter,
	logger: logMod("food-announcements"),
});
const router = new WhatsAppMessageRouter(
	new WhatsAppMessageNormalizer(
		logMod("normalizer"),
		new WhatsAppMessageContentExtractor(logMod("content-extractor")),
	),
	logMod("router"),
)
	.register(foodAnnouncementAdapter)
	.register(
		new DirectMessageInboundAdapter(
			handleUser,
			userIdentityAdapter,
			async (pnJid) =>
				(await connection.getSocket()?.signalRepository.lidMapping.getLIDForPN(pnJid)) ?? null,
			logMod("direct-message"),
		),
	);

const lifecycle = new ApplicationLifecycle({
	logger,
	exit: (code) => process.exit(code),
	flushLogs: () => logger.flush(),
	startupSteps: [
		{
			name: "migrations",
			run: () => runDatabaseMigrations(db, logger),
		},
		{
			name: "prompts",
			run: () => promptRegistryAdapter.syncFromDisk(path.join(process.cwd(), "prompts")),
		},
		{
			name: "food-worker",
			run: async () => {
				const recovered = await messInboxAdapter.recoverStaleProcessingJobs();
				if (recovered.requeued > 0 || recovered.failed > 0) {
					workerLogger.info("Recovered orphaned mess_inbox processing jobs on startup", {
						requeued: recovered.requeued,
						failed: recovered.failed,
					});
				}
				worker.start();
			},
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
			run: () => sqlClient.end({ timeout: 5 }),
		},
	],
});

lifecycle.attachSignalHandlers();
lifecycle.start().catch((error) => lifecycle.fatal("startup", error));
