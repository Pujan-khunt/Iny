import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { proto, type SignalDataSet } from "@whiskeysockets/baileys";
import { eq, and, inArray } from "drizzle-orm";
import { PostgresBaileysSessionManager } from "../../../../src/adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import { whatsappAuth } from "../../../../src/adapters/outbound/whatsapp/postgres/schema";
import { createPostgresTestDb } from "../../../helpers/postgresTestDb";

describe("PostgresBaileysSessionManager", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	let manager: PostgresBaileysSessionManager;
	const mockLogger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn().mockReturnThis(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		await sqlClient`TRUNCATE TABLE whatsapp_auth RESTART IDENTITY CASCADE`;
		manager = new PostgresBaileysSessionManager(db, mockLogger, "default");
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await close();
	});

	describe("Session Initialization & Creds Persistence", () => {
		it("should generate initial credentials when starting with an empty database", async () => {
			const session = await manager.initSession();
			expect(session.state.creds).toBeDefined();
			expect(session.state.creds.noiseKey).toBeDefined();
			expect(Buffer.isBuffer(session.state.creds.noiseKey.private)).toBe(true);
			expect(session.state.creds.registered).toBe(false);
		});

		it("should persist credentials via saveCreds and restore them identically on subsequent initSession", async () => {
			const session1 = await manager.initSession();
			session1.state.creds.registered = true;
			session1.state.creds.me = { id: "15551234567@s.whatsapp.net", name: "Iny" };
			await session1.saveCreds();

			const session2 = await manager.initSession();
			expect(session2.state.creds.registered).toBe(true);
			expect(session2.state.creds.me).toEqual({ id: "15551234567@s.whatsapp.net", name: "Iny" });
			expect(Buffer.isBuffer(session2.state.creds.noiseKey.private)).toBe(true);
			expect(
				(session2.state.creds.noiseKey.private as Buffer).equals(
					session1.state.creds.noiseKey.private,
				),
			).toBe(true);
		});
	});

	describe("SignalKeyStore get & set Operations", () => {
		it("should return undefined for non-existent keys in batch get", async () => {
			const session = await manager.initSession();
			const result = await session.state.keys.get("pre-key", ["1", "2"]);
			expect(result["1"]).toBeUndefined();
			expect(result["2"]).toBeUndefined();
		});

		it("should batch insert keys and retrieve them with preserved Buffer prototypes", async () => {
			const session = await manager.initSession();
			const pubBuf = Buffer.from("public-key-bytes");
			const privBuf = Buffer.from("private-key-bytes");

			await session.state.keys.set({
				"pre-key": {
					"100": { public: pubBuf, private: privBuf },
				},
			});

			const keys = await session.state.keys.get("pre-key", ["100"]);
			expect(keys["100"]).toBeDefined();
			expect(Buffer.isBuffer(keys["100"].public)).toBe(true);
			expect(Buffer.isBuffer(keys["100"].private)).toBe(true);
			expect(Buffer.from(keys["100"].public).equals(pubBuf)).toBe(true);
			expect(Buffer.from(keys["100"].private).equals(privBuf)).toBe(true);
		});

		it("should revive app-state-sync-key as proto AppStateSyncKeyData instances", async () => {
			const session = await manager.initSession();
			const syncKeyData = proto.Message.AppStateSyncKeyData.fromObject({
				keyData: Buffer.from("sync-data-bytes"),
			});

			await session.state.keys.set({
				"app-state-sync-key": {
					"sync-1": syncKeyData,
				},
			});

			const keys = await session.state.keys.get("app-state-sync-key", ["sync-1"]);
			expect(keys["sync-1"]).toBeDefined();
			expect(keys["sync-1"]).toBeInstanceOf(proto.Message.AppStateSyncKeyData);
			expect(Buffer.isBuffer(keys["sync-1"].keyData)).toBe(true);
		});

		it("should delete keys when set is called with null or undefined values", async () => {
			const session = await manager.initSession();
			await session.state.keys.set({
				session: {
					"user-1": Buffer.from("active-session"),
				},
			});

			const before = await session.state.keys.get("session", ["user-1"]);
			expect(Buffer.from(before["user-1"]).toString()).toBe("active-session");

			await session.state.keys.set({
				session: {
					"user-1": null,
				},
			});

			const after = await session.state.keys.get("session", ["user-1"]);
			expect(after["user-1"]).toBeUndefined();
		});

		it("should properly upsert falsy non-null values and not delete them", async () => {
			const session = await manager.initSession();

			await session.state.keys.set({
				session: {
					"existing-bool": true,
				},
			} as unknown as SignalDataSet);

			await session.state.keys.set({
				session: {
					"existing-bool": false,
					"num-zero": 0,
					"empty-string": "",
				},
			} as unknown as SignalDataSet);

			const rows = await db
				.select()
				.from(whatsappAuth)
				.where(
					and(
						eq(whatsappAuth.sessionId, "default"),
						inArray(whatsappAuth.key, [
							"session-existing-bool",
							"session-num-zero",
							"session-empty-string",
						]),
					),
				);

			expect(rows).toHaveLength(3);
			const rowMap = new Map(rows.map((r) => [r.key, r.value]));
			expect(rowMap.get("session-existing-bool")).toBe(false);
			expect(rowMap.get("session-num-zero")).toBe(0);
			expect(rowMap.get("session-empty-string")).toBe("");
		});

		it("should serve hot keys from the in-memory cache without hitting the database", async () => {
			const session = await manager.initSession();
			await session.state.keys.set({
				"sender-key": {
					"group-1": Buffer.from("secret-bytes"),
				},
			});

			const selectSpy = vi.spyOn(db, "select");

			const result1 = await session.state.keys.get("sender-key", ["group-1"]);
			expect(result1["group-1"]).toBeDefined();
			expect(selectSpy).not.toHaveBeenCalled();

			const result2 = await session.state.keys.get("sender-key", ["group-1"]);
			expect(result2["group-1"]).toBeDefined();
			expect(selectSpy).not.toHaveBeenCalled();
		});
	});

	describe("Multi-Account Partitioning & Purge", () => {
		it("should isolate sessions by sessionId so accounts do not conflict", async () => {
			const managerA = new PostgresBaileysSessionManager(db, mockLogger, "account-a");
			const managerB = new PostgresBaileysSessionManager(db, mockLogger, "account-b");

			const sessionA = await managerA.initSession();
			const sessionB = await managerB.initSession();

			sessionA.state.creds.me = { id: "accountA@s.whatsapp.net", name: "Bot A" };
			sessionB.state.creds.me = { id: "accountB@s.whatsapp.net", name: "Bot B" };

			await sessionA.saveCreds();
			await sessionB.saveCreds();

			const reloadA = await managerA.initSession();
			const reloadB = await managerB.initSession();

			expect(reloadA.state.creds.me?.name).toBe("Bot A");
			expect(reloadB.state.creds.me?.name).toBe("Bot B");
		});

		it("should purge only the targeted session rows upon purgeSession", async () => {
			const managerA = new PostgresBaileysSessionManager(db, mockLogger, "account-a");
			const managerB = new PostgresBaileysSessionManager(db, mockLogger, "account-b");

			const sessionA = await managerA.initSession();
			const sessionB = await managerB.initSession();

			sessionA.state.creds.registered = true;
			sessionB.state.creds.registered = true;

			await sessionA.saveCreds();
			await sessionB.saveCreds();

			await managerA.purgeSession();

			const reloadedA = await managerA.initSession();
			expect(reloadedA.state.creds.registered).toBe(false);

			const reloadedB = await managerB.initSession();
			expect(reloadedB.state.creds.registered).toBe(true);
		});

		it("should invoke purgeSession when session.state.keys.clear is called", async () => {
			const session = await manager.initSession();
			session.state.creds.registered = true;
			await session.saveCreds();

			await session.state.keys.clear?.();

			const reloaded = await manager.initSession();
			expect(reloaded.state.creds.registered).toBe(false);
		});
	});

	describe("Edge Cases & Error Handling", () => {
		it("should handle empty ids array in SignalKeyStore.get without query", async () => {
			const session = await manager.initSession();
			const selectSpy = vi.spyOn(db, "select");
			const result = await session.state.keys.get("pre-key", []);
			expect(result).toEqual({});
			expect(selectSpy).not.toHaveBeenCalled();
		});

		it("should handle empty data object in SignalKeyStore.set without error", async () => {
			const session = await manager.initSession();
			const txSpy = vi.spyOn(db, "transaction");
			await session.state.keys.set({});
			expect(txSpy).not.toHaveBeenCalled();
		});

		it("should log error and rethrow when db fails during keys.get", async () => {
			const session = await manager.initSession();
			vi.spyOn(db, "select").mockImplementationOnce(() => {
				throw new Error("Database select failure");
			});

			await expect(session.state.keys.get("pre-key", ["err-id"])).rejects.toThrow(
				"Database select failure",
			);
			expect(mockLogger.error).toHaveBeenCalledWith(
				"Failed to get Signal keys from PostgreSQL",
				expect.objectContaining({
					error: expect.any(Error),
					type: "pre-key",
					idsCount: 1,
					sessionId: "default",
				}),
			);
		});

		it("should log error and rethrow when db fails during keys.set", async () => {
			const session = await manager.initSession();
			vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("Transaction failed"));

			await expect(
				session.state.keys.set({
					"lid-mapping": {
						"fail-id": "val",
					},
				}),
			).rejects.toThrow("Transaction failed");

			expect(mockLogger.error).toHaveBeenCalledWith(
				"Failed to set Signal keys in PostgreSQL",
				expect.objectContaining({
					error: expect.any(Error),
					sessionId: "default",
					upsertCount: 1,
					deleteCount: 0,
				}),
			);
		});

		it("should log error and rethrow when db fails during purgeSession", async () => {
			vi.spyOn(db, "delete").mockImplementationOnce(() => {
				throw new Error("Delete failed");
			});

			await expect(manager.purgeSession()).rejects.toThrow("Delete failed");
			expect(mockLogger.error).toHaveBeenCalledWith(
				"Failed to purge session credentials from PostgreSQL",
				expect.objectContaining({ error: expect.any(Error), sessionId: "default" }),
			);
		});

		it("should log error and rethrow when db fails during initSession creds read", async () => {
			vi.spyOn(db, "select").mockImplementationOnce(() => {
				throw new Error("Read error");
			});

			await expect(manager.initSession()).rejects.toThrow("Read error");
			expect(mockLogger.error).toHaveBeenCalledWith(
				"Failed to read WhatsApp auth data from PostgreSQL",
				expect.objectContaining({ error: expect.any(Error), key: "creds", sessionId: "default" }),
			);
		});

		it("should log error and rethrow when db fails during writeData", async () => {
			const session = await manager.initSession();
			vi.spyOn(db, "insert").mockImplementationOnce(() => {
				throw new Error("Insert error");
			});

			await expect(session.saveCreds()).rejects.toThrow("Insert error");
			expect(mockLogger.error).toHaveBeenCalledWith(
				"Failed to write WhatsApp auth data to PostgreSQL",
				expect.objectContaining({ error: expect.any(Error), key: "creds", sessionId: "default" }),
			);
		});
	});
});
