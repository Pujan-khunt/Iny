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
import { DeepseekAdapter } from "./adapters/outbound/llm/DeepseekAdapter";
import { PostgresDialogueTurnRepository } from "./adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import * as ac from "./adapters/outbound/access-control/postgres";
import * as wa from "./adapters/outbound/whatsapp";
import * as mess from "./adapters/outbound/mess/postgres";
import { PostgresPromptRegistryAdapter } from "./adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { PdfRasterizer } from "./adapters/outbound/mess/extraction/PdfRasterizer";
import { defaultMessCardPresenter } from "./adapters/outbound/mess/formatting/MessCardRenderer";
import * as passes from "./core/services/pipelinePasses";
import { AgentLoop } from "./core/services/AgentLoop";
import { SYSTEM_PROMPT } from "./core/prompts/SystemPrompt";
import { IngestMessMessage } from "./core/use-cases/IngestMessMessage";
import { HandleInboundMessNotice } from "./core/use-cases/HandleInboundMessNotice";
import { HandleIncomingUserMessage } from "./core/use-cases/HandleIncomingUserMessage";
import { DialogueTurnContextRetrievalAdapter } from "./adapters/outbound/context-retrieval/DialogueTurnContextRetrievalAdapter";
import * as tools from "./tools";
import { DirectMessageInboundAdapter } from "./adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { FoodAnnouncementInboundAdapter } from "./adapters/inbound/whatsapp/FoodAnnouncementInboundAdapter";
import { StageIncomingFoodAnnouncement } from "./core/use-cases/StageIncomingFoodAnnouncement";
import * as rMod from "./adapters/inbound/whatsapp/router";
import { FoodIngestionWorker } from "./adapters/inbound/workers/FoodIngestionWorker";
import { ApplicationLifecycle } from "./runtime/ApplicationLifecycle";

const config = loadConfig();
wa.suppressLibsignalLogs();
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
	messRepository = new mess.PostgresMessRepository(db, logMod("mess-repository")),
	{ food } = mess.createMessPersistence(db, logger);
const deepseekAdapter = new DeepseekAdapter(config.DEEPSEEK_API_KEY, {
	baseURL: config.DEEPSEEK_BASE_URL,
	model: config.DEEPSEEK_MODEL,
	logger,
});
const messInboxAdapter = new mess.PostgresMessInboxAdapter(db),
	messMealAdapter = new mess.PostgresMessMealAdapter(db),
	messAnnouncementAdapter = new mess.PostgresMessAnnouncementAdapter(db),
	messAuditAdapter = new mess.PostgresMessAuditAdapter(db),
	messCommitterAdapter = new mess.PostgresMessAdmissionCommitterAdapter(db),
	promptRegistryAdapter = new PostgresPromptRegistryAdapter(db),
	userIdentityAdapter = new ac.PostgresUserIdentityAdapter(db);
const pList = [
	new passes.ModalityPreparer(new PdfRasterizer(promisify(execFile))),
	new passes.MessPipelinePass0Classify(deepseekAdapter, promptRegistryAdapter),
	new passes.MessPipelinePass1Extract(deepseekAdapter, promptRegistryAdapter),
	new passes.MessPipelinePass2Verify(deepseekAdapter, promptRegistryAdapter),
	new passes.MessPipelinePass3Repair(deepseekAdapter, promptRegistryAdapter),
	new passes.MessPipelinePass4Gate(),
] as const;
const activeJobs = new Map<string, { abortController: AbortController; stage?: string }>();
const ingestMessMessage = new IngestMessMessage(
	...pList,
	messCommitterAdapter,
	logMod("food-ingestion"),
);
const handleInboundNotice = new HandleInboundMessNotice(
	messInboxAdapter,
	messMealAdapter,
	messAnnouncementAdapter,
	messAuditAdapter,
	activeJobs,
	logMod("inbound-notice"),
);
void handleInboundNotice;
const worker = new FoodIngestionWorker(
	messInboxAdapter,
	ingestMessMessage,
	logMod("food-worker"),
	activeJobs,
	1000,
	"worker-1",
	config.FOOD_WORKER_DEADLINE_MS,
);
const access = new ac.PostgresAccessControlAdapter(db, logMod("access-control"));
[
	new tools.DisplayMessCardTool(messRepository, defaultMessCardPresenter, access),
	new tools.QueryMessDetailsTool(messRepository, access),
	new tools.SetDefaultMessTool(access),
	new tools.GetUserPreferencesTool(userIdentityAdapter),
	new tools.SetUserPreferencesTool(userIdentityAdapter),
].forEach((t) => registry.register(t));
const sessions = new wa.PostgresBaileysSessionManager(db, logger, "default"),
	pairing = new wa.BaileysPairingManager(logger),
	connection = new wa.BaileysConnectionManager(logger, pairing, sessions),
	sender = new wa.BaileysMessageSenderAdapter(connection, logger),
	feedback = new wa.BaileysMessageFeedbackAdapter(connection, logger);
const loop = new AgentLoop(deepseekAdapter, registry, {
	maxToolIterations: config.MAX_TOOL_ITERATIONS,
	systemPrompt: SYSTEM_PROMPT,
});
const context = new DialogueTurnContextRetrievalAdapter(turns, logger, {
	maxTurns: config.MAX_HISTORY_TURNS,
	ttlMs: config.HISTORY_TTL_HOURS * 3_600_000,
});
const handleUser = new HandleIncomingUserMessage(
	sender,
	feedback,
	turns,
	context,
	loop,
	registry,
	logger,
);
const foodAnnouncementAdapter = new FoodAnnouncementInboundAdapter({
	targetGroupJid: config.FOOD_ANNOUNCEMENTS_GROUP_JID,
	useCase: new StageIncomingFoodAnnouncement(food, logMod("food-announcements")),
	logger: logMod("food-announcements"),
});
const router = new rMod.WhatsAppMessageRouter(
	new rMod.WhatsAppMessageNormalizer(
		logMod("normalizer"),
		new rMod.WhatsAppMessageContentExtractor(logMod("content-extractor")),
	),
	logMod("router"),
)
	.register(foodAnnouncementAdapter)
	.register(new DirectMessageInboundAdapter(handleUser, access, logMod("direct-message")))
	.register(new rMod.CatchAllLoggingHandler(logMod("catch-all-handler")));

const lifecycle = new ApplicationLifecycle({
	logger,
	exit: (code) => process.exit(code),
	startupSteps: [
		{
			name: "migrations",
			run: () => runDatabaseMigrations(db, logger),
		},
		{
			name: "access-control",
			run: async () => {
				await access.seedUsers(config.ALLOWED_USERS);
				const activeUsers = await access.countActiveUsers();
				if (activeUsers === 0) {
					throw new Error("No active authorized users found. Iny cannot start.");
				}
				logMod("access-control").info("Access control initialized", { activeUsers });
			},
		},
		{
			name: "prompts",
			run: () => promptRegistryAdapter.syncFromDisk(path.join(process.cwd(), "prompts")),
		},
		{
			name: "food-ingestion",
			run: async () => {
				await food.initialize(config.FOOD_ANNOUNCEMENTS_GROUP_JID);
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
