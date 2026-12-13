/**
 * PostgreSQL-backed persistence for Baileys authentication credentials and Signal key store.
 * Preserves Node `Buffer` instances across `jsonb` via Baileys' `BufferJSON` and surfaces DB
 * errors instead of silently resetting credentials or returning missing keys.
 */
import { eq, and, inArray, sql } from "drizzle-orm";
import {
	AuthenticationState,
	AuthenticationCreds,
	SignalKeyStore,
	SignalDataSet,
	SignalDataTypeMap,
	BufferJSON,
	initAuthCreds,
	makeCacheableSignalKeyStore,
	proto,
} from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { Database, DatabaseTransaction } from "../databaseSchemas";
import { whatsappAuth } from "./postgres/schema";

export interface BaileysSession {
	readonly state: AuthenticationState;
	readonly saveCreds: () => Promise<void>;
}

export interface BaileysSessionManagerPort {
	initSession(): Promise<BaileysSession>;
	purgeSession(): Promise<void>;
}

interface AuthRowInsert {
	readonly sessionId: string;
	readonly key: string;
	readonly value: unknown;
}

function serializeAuthValue(value: unknown): unknown {
	// Baileys embeds Buffer/Uint8Array instances inside auth JSON; BufferJSON encodes them as
	// base64 markers so postgres-js jsonb does not flatten them into byte arrays or index maps.
	return JSON.parse(JSON.stringify(value, BufferJSON.replacer));
}

function reviveAuthValue<T>(value: unknown): T {
	return JSON.parse(JSON.stringify(value), BufferJSON.reviver) as T;
}

async function upsertAuthRows(
	executor: Database | DatabaseTransaction,
	rows: readonly AuthRowInsert[],
): Promise<void> {
	await executor
		.insert(whatsappAuth)
		.values([...rows])
		.onConflictDoUpdate({
			target: [whatsappAuth.sessionId, whatsappAuth.key],
			set: {
				value: sql`excluded.value`,
				updatedAt: sql`now()`,
			},
		});
}

export class PostgresBaileysSessionManager implements BaileysSessionManagerPort {
	constructor(
		private readonly db: Database,
		private readonly logger: LoggerPort,
		private readonly sessionId: string = "default",
	) {}

	async initSession(): Promise<BaileysSession> {
		const credsData = await this.readData<AuthenticationCreds>("creds");
		const creds: AuthenticationCreds = credsData ?? initAuthCreds();

		const rawKeyStore: SignalKeyStore = {
			get: async <T extends keyof SignalDataTypeMap>(
				type: T,
				ids: string[],
			): Promise<{ [id: string]: SignalDataTypeMap[T] }> => {
				const data: { [id: string]: SignalDataTypeMap[T] } = {};
				if (ids.length === 0) {
					return data;
				}

				const dbKeys = ids.map((id) => `${type}-${id}`);
				try {
					const rows = await this.db
						.select({ key: whatsappAuth.key, value: whatsappAuth.value })
						.from(whatsappAuth)
						.where(
							and(eq(whatsappAuth.sessionId, this.sessionId), inArray(whatsappAuth.key, dbKeys)),
						);

					for (const row of rows) {
						const id = row.key.slice(type.length + 1);
						let revived: unknown = reviveAuthValue(row.value);
						if (type === "app-state-sync-key" && revived) {
							// Baileys expects protobuf message instances (matching useMultiFileAuthState), not plain JSON.
							revived = proto.Message.AppStateSyncKeyData.fromObject(
								revived as proto.Message.IAppStateSyncKeyData,
							);
						}
						data[id] = revived as SignalDataTypeMap[T];
					}
					return data;
				} catch (err) {
					this.logger.error("Failed to get Signal keys from PostgreSQL", {
						error: err,
						type,
						idsCount: ids.length,
						sessionId: this.sessionId,
					});
					throw err;
				}
			},

			set: async (data: SignalDataSet) => {
				const toUpsert: AuthRowInsert[] = [];
				const toDelete: string[] = [];

				for (const [category, entries] of Object.entries(data)) {
					if (!entries) continue;
					for (const [id, value] of Object.entries(entries)) {
						const dbKey = `${category}-${id}`;
						if (value !== null && value !== undefined) {
							toUpsert.push({
								sessionId: this.sessionId,
								key: dbKey,
								value: serializeAuthValue(value),
							});
						} else {
							toDelete.push(dbKey);
						}
					}
				}

				if (toUpsert.length === 0 && toDelete.length === 0) {
					return;
				}

				try {
					await this.db.transaction(async (tx) => {
						if (toUpsert.length > 0) {
							await upsertAuthRows(tx, toUpsert);
						}
						if (toDelete.length > 0) {
							await tx
								.delete(whatsappAuth)
								.where(
									and(
										eq(whatsappAuth.sessionId, this.sessionId),
										inArray(whatsappAuth.key, toDelete),
									),
								);
						}
					});
				} catch (err) {
					this.logger.error("Failed to set Signal keys in PostgreSQL", {
						error: err,
						sessionId: this.sessionId,
						upsertCount: toUpsert.length,
						deleteCount: toDelete.length,
					});
					throw err;
				}
			},

			clear: async () => {
				await this.purgeSession();
			},
		};

		const cacheableKeys = makeCacheableSignalKeyStore(rawKeyStore);

		return {
			state: {
				creds,
				keys: {
					...cacheableKeys,
					get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
						const result = await cacheableKeys.get(type, ids);
						// makeCacheableSignalKeyStore.set() writes `null` into NodeCache on deletions
						// instead of evicting the entry, so strip cached nulls back to absent keys.
						for (const id of ids) {
							if ((result as Record<string, unknown>)[id] === null) {
								delete (result as Record<string, unknown>)[id];
							}
						}
						return result;
					},
				},
			},
			saveCreds: async () => {
				await this.writeData("creds", creds);
			},
		};
	}

	async purgeSession(): Promise<void> {
		try {
			await this.db.delete(whatsappAuth).where(eq(whatsappAuth.sessionId, this.sessionId));
			this.logger.info("WhatsApp session credentials purged successfully from PostgreSQL", {
				sessionId: this.sessionId,
			});
		} catch (err) {
			this.logger.error("Failed to purge session credentials from PostgreSQL", {
				error: err,
				sessionId: this.sessionId,
			});
			throw err;
		}
	}

	private async readData<T = unknown>(key: string): Promise<T | null> {
		try {
			const rows = await this.db
				.select({ value: whatsappAuth.value })
				.from(whatsappAuth)
				.where(and(eq(whatsappAuth.sessionId, this.sessionId), eq(whatsappAuth.key, key)))
				.limit(1);

			if (rows.length === 0) {
				return null;
			}

			return reviveAuthValue<T>(rows[0].value);
		} catch (err) {
			this.logger.error("Failed to read WhatsApp auth data from PostgreSQL", {
				error: err,
				key,
				sessionId: this.sessionId,
			});
			throw err;
		}
	}

	private async writeData(key: string, data: unknown): Promise<void> {
		const row: AuthRowInsert = {
			sessionId: this.sessionId,
			key,
			value: serializeAuthValue(data),
		};
		try {
			await upsertAuthRows(this.db, [row]);
		} catch (err) {
			this.logger.error("Failed to write WhatsApp auth data to PostgreSQL", {
				error: err,
				key,
				sessionId: this.sessionId,
			});
			throw err;
		}
	}
}
