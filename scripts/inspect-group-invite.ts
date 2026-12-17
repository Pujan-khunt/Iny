/**
 * Operator CLI to inspect a WhatsApp group invite link/code or list participating groups
 * using Iny's persisted Baileys session, printing the `FOOD_ANNOUNCEMENTS_GROUP_JID` value.
 */

import type { WASocket } from "@whiskeysockets/baileys";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { applicationSchema } from "../src/adapters/outbound/databaseSchemas";
import {
	PinoLoggerAdapter,
	type LogLevel,
} from "../src/adapters/outbound/logger/PinoLoggerAdapter";
import { BaileysConnectionManager } from "../src/adapters/outbound/whatsapp/BaileysConnectionManager";
import { BaileysPairingManager } from "../src/adapters/outbound/whatsapp/BaileysPairingManager";
import { PostgresBaileysSessionManager } from "../src/adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import { suppressLibsignalLogs } from "../src/adapters/outbound/whatsapp/suppressLibsignalLogs";

const DB_POOL_MAX = 2;
const DB_IDLE_TIMEOUT_SECONDS = 10;
const DB_CONNECT_TIMEOUT_SECONDS = 10;
const DB_SHUTDOWN_TIMEOUT_SECONDS = 5;
const WHATSAPP_SESSION_ID = "default";
const SEPARATOR = "=".repeat(60);
const VALID_LOG_LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error", "fatal"]);

function readRequiredEnv(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(`${name} is required.`);
	}
	return value;
}

function resolveDatabaseUrl(): string {
	const databaseUrl = readRequiredEnv("DATABASE_URL");
	if (!databaseUrl.startsWith("postgres://") && !databaseUrl.startsWith("postgresql://")) {
		throw new Error("DATABASE_URL must be a valid PostgreSQL connection URI.");
	}
	return databaseUrl;
}

function resolveLogLevel(): LogLevel {
	const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
	if (raw !== undefined && VALID_LOG_LEVELS.has(raw)) {
		return raw as LogLevel;
	}
	return "info";
}

function parseInviteCode(rawInput: string | undefined): string | null {
	if (!rawInput) {
		return null;
	}
	const cleaned = rawInput
		.trim()
		.replace(/^https?:\/\/chat\.whatsapp\.com\//i, "")
		.replace(/[?#].*$/, "")
		.replace(/^\/+|\/+$/g, "")
		.trim();
	return cleaned === "" ? null : cleaned;
}

async function listParticipatingGroups(sock: WASocket): Promise<void> {
	console.log("\nFetching all participating groups for this account...\n");
	const groups = await sock.groupFetchAllParticipating();
	const entries = Object.entries(groups);

	if (entries.length === 0) {
		console.log("No groups found for this WhatsApp account.");
	} else {
		console.log(SEPARATOR);
		console.log("PARTICIPATING GROUPS FOUND:");
		console.log(SEPARATOR);
		for (const [jid, group] of entries) {
			console.log(`Title: ${group.subject}`);
			console.log(`JID:   ${jid}`);
			console.log("-".repeat(60));
		}
	}

	console.log("\nTo query a specific group by invite link, run:");
	console.log('npx tsx --env-file=.env scripts/inspect-group-invite.ts "<INVITE_LINK_OR_CODE>"\n');
}

async function inspectInviteCode(sock: WASocket, inviteCode: string): Promise<void> {
	console.log(`\nFetching group metadata for invite code: "${inviteCode}"...`);
	const info = await sock.groupGetInviteInfo(inviteCode);
	const groupJid = info.id.endsWith("@g.us") ? info.id : `${info.id}@g.us`;

	console.log(`\n${SEPARATOR}`);
	console.log("GROUP DETAILS RETRIEVED SUCCESSFULLY");
	console.log(SEPARATOR);
	console.log(`Group Name:   ${info.subject}`);
	console.log(`Group JID:    ${groupJid}`);
	if (info.size) console.log(`Members:      ${info.size}`);
	if (info.owner) console.log(`Owner:        ${info.owner}`);
	if (info.desc) console.log(`Description:  ${info.desc}`);
	console.log(SEPARATOR);
	console.log("\nUpdate your .env file with this JID:");
	console.log(`FOOD_ANNOUNCEMENTS_GROUP_JID=${groupJid}\n`);
}

async function main(): Promise<void> {
	const databaseUrl = resolveDatabaseUrl();
	const botPhoneNumber = readRequiredEnv("BOT_PHONE_NUMBER");
	const inviteCode = parseInviteCode(process.argv[2]);

	suppressLibsignalLogs();
	const logger = new PinoLoggerAdapter(resolveLogLevel());

	const sqlClient = postgres(databaseUrl, {
		max: DB_POOL_MAX,
		idle_timeout: DB_IDLE_TIMEOUT_SECONDS,
		connect_timeout: DB_CONNECT_TIMEOUT_SECONDS,
	});
	const db = drizzle(sqlClient, { schema: applicationSchema });

	const sessionManager = new PostgresBaileysSessionManager(db, logger, WHATSAPP_SESSION_ID);
	const pairingManager = new BaileysPairingManager(logger);
	const connectionManager = new BaileysConnectionManager(logger, pairingManager, sessionManager);

	const shutdownController = new AbortController();
	let cleanupPromise: Promise<void> | null = null;

	const detachSignalHandlers = (): void => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	};

	const cleanup = (): Promise<void> => {
		if (cleanupPromise !== null) {
			return cleanupPromise;
		}
		cleanupPromise = (async () => {
			detachSignalHandlers();
			shutdownController.abort();
			try {
				connectionManager.disconnect();
			} catch {
				// Ignore disconnect errors during teardown.
			}
			try {
				await sqlClient.end({ timeout: DB_SHUTDOWN_TIMEOUT_SECONDS });
			} catch {
				// Ignore DB pool close errors during teardown.
			}
		})();
		return cleanupPromise;
	};

	const onSignal = (): void => {
		void cleanup().finally(() => {
			process.exit(0);
		});
	};

	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	console.log("\nInitializing WhatsApp session...");
	const session = await sessionManager.initSession();

	let handled = false;
	connectionManager.subscribe("connection.update", async (update) => {
		if (update.connection !== "open" || handled) {
			return;
		}
		handled = true;
		console.log("\nWhatsApp connection established!");

		let exitCode = 0;
		try {
			const sock = connectionManager.getSocket();
			if (!sock) {
				throw new Error("Active socket not found.");
			}

			if (inviteCode === null) {
				await listParticipatingGroups(sock);
			} else {
				await inspectInviteCode(sock, inviteCode);
			}
		} catch (error) {
			exitCode = 1;
			const message = error instanceof Error ? error.message : String(error);
			console.error("\nFailed to inspect WhatsApp group:", message);
		} finally {
			await cleanup();
			process.exit(exitCode);
		}
	});

	await connectionManager.start({
		session,
		botPhoneNumber,
		signal: shutdownController.signal,
	});
}

if (require.main === module) {
	void main().catch((err) => {
		console.error("Fatal script error:", err instanceof Error ? err.message : err);
		process.exit(1);
	});
}
