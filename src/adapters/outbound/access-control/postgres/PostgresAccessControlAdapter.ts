import { eq, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { users } from "./schema";
import type {
	AccessControlPort,
	AccessControlAdminPort,
	UserRecord,
	UserStatus,
	SeedUserEntry,
} from "../../../../core/ports/AccessControlPort";
import type { Vendor } from "../../../../core/entities/MessMeal";
import { WhatsAppJid } from "../../../common/whatsapp/WhatsAppJid";
import type { LoggerPort } from "../../../../core/ports/LoggerPort";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;

export class PostgresAccessControlAdapter implements AccessControlPort, AccessControlAdminPort {
	constructor(
		private readonly db: PgDb,
		private readonly log: LoggerPort,
	) {}

	async authenticate(address: string, companionLidJid?: string | null): Promise<UserRecord | null> {
		const user = await this.getUser(address);
		if (!user) return null;
		if (user.status !== "active") {
			const meta = { phoneNumber: user.phoneNumber, status: user.status, address };
			this.log.warn("Blocked interaction from inactive user", undefined, meta);
			return null;
		}
		if (!user.lidJid && companionLidJid) await this.tryCacheLid(user, companionLidJid);
		return user;
	}

	async getUser(address: string): Promise<UserRecord | null> {
		const query = this.buildAddressQuery(address);
		if (!query) return null;
		const [row] = await this.db.select().from(users).where(query).limit(1);
		if (!row) return null;
		return {
			phoneNumber: row.phoneNumber ?? "",
			pnJid: row.pnJid ?? "",
			lidJid: row.lidJid.startsWith("seed_") ? null : row.lidJid,
			name: row.name,
			role: "admin",
			status: row.status as unknown as UserStatus,
			defaultVendor: row.vendor,
			createdAt: row.createdAt,
			updatedAt: row.createdAt,
		};
	}

	async setDefaultVendor(address: string, vendor: Vendor): Promise<void> {
		const query = this.buildAddressQuery(address);
		if (!query) throw new Error(`Invalid address for setDefaultVendor: ${address}`);
		await this.db.update(users).set({ vendor }).where(query);
	}

	async seedUsers(entries: SeedUserEntry[]): Promise<void> {
		for (const entry of entries) {
			const pnJid = WhatsAppJid.normalize(entry.phoneNumber);
			const phone = WhatsAppJid.toPhoneNumber(entry.phoneNumber);
			if (!pnJid || !phone) {
				this.log.warn("Skipping invalid access control entry during seeding", undefined, {
					entry,
				});
				continue;
			}
			const values = {
				lidJid: `seed_${phone}@lid`,
				phoneNumber: phone,
				pnJid,
				name: entry.name || null,
			};
			await this.db.insert(users).values(values).onConflictDoNothing({ target: users.phoneNumber });
		}
	}

	async countActiveUsers(): Promise<number> {
		const [res] = await this.db
			.select({ count: sql<number>`count(*)::int` })
			.from(users)
			.where(eq(users.status, "active"));
		return res?.count ?? 0;
	}

	private buildAddressQuery(address: string) {
		const norm = WhatsAppJid.normalize(address);
		if (!norm) return null;
		if (WhatsAppJid.isLidUser(norm)) return eq(users.lidJid, norm);
		if (!WhatsAppJid.isPnUser(norm)) return null;
		const phone = WhatsAppJid.toPhoneNumber(address);
		return phone ? or(eq(users.pnJid, norm), eq(users.phoneNumber, phone)) : eq(users.pnJid, norm);
	}

	private async tryCacheLid(user: UserRecord, companionLidJid: string): Promise<void> {
		const norm = WhatsAppJid.normalize(companionLidJid);
		if (!norm || !WhatsAppJid.isLidUser(norm)) return;
		const meta = { phoneNumber: user.phoneNumber, lidJid: norm };
		try {
			await this.cacheLidJid(user.phoneNumber, norm);
			this.log.info("Cached linked identity (LID) for user", meta);
			user.lidJid = norm;
		} catch (err) {
			this.log.warn("Failed to cache user LID", err, meta);
		}
	}

	private async cacheLidJid(phoneNumber: string, lidJid: string): Promise<void> {
		await this.db.update(users).set({ lidJid }).where(eq(users.phoneNumber, phoneNumber));
	}
}
