import fs from "fs";
import path from "path";
import type { WASocket } from "@whiskeysockets/baileys";

/**
 * Extracts digits-only phone number from active socket user or stored auth credentials.
 *
 * @param socket Active Baileys socket instance, if connected.
 * @param authDir Host directory where creds.json is stored.
 * @returns Clean phone number digits, or undefined if unavailable.
 */
export function extractPhoneNumber(socket: WASocket | null, authDir: string): string | undefined {
	const userJid = socket?.user?.id;
	if (userJid) {
		return userJid.split(":")[0].split("@")[0];
	}
	try {
		const credsPath = path.join(authDir, "creds.json");
		if (fs.existsSync(credsPath)) {
			const raw = JSON.parse(fs.readFileSync(credsPath, "utf-8"));
			const id = raw?.me?.id;
			if (id) return id.split(":")[0].split("@")[0];
		}
	} catch {
		// Ignore disk read or parse errors
	}
	return undefined;
}
