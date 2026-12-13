/**
 * Coordinates first-time WhatsApp device pairing via phone-number pairing codes.
 * Strips non-digit characters before calling Baileys' `requestPairingCode` API.
 */
import type { LoggerPort } from "../../../core/ports/LoggerPort";

export interface PairingCapableSocket {
	requestPairingCode: (phone: string) => Promise<string>;
	authState: {
		creds: {
			registered: boolean;
		};
	};
}

export class BaileysPairingManager {
	constructor(private readonly logger: LoggerPort) {}

	/**
	 * Requests a WhatsApp pairing code when the socket's credentials are unregistered.
	 * Returns `null` if the device is already registered.
	 */
	async pair(sock: PairingCapableSocket, botPhoneNumber: string): Promise<string | null> {
		// Guard defensively in case pair() is invoked directly outside BaileysConnectionManager.
		if (sock.authState.creds.registered) {
			this.logger.debug("Device is already registered, skipping device pairing");
			return null;
		}

		const cleanPhone = botPhoneNumber.replace(/\D/g, "");
		if (cleanPhone === "") {
			throw new Error("Bot phone number must contain digits for WhatsApp pairing");
		}

		try {
			const code = await sock.requestPairingCode(cleanPhone);
			this.logger.info(
				"WhatsApp pairing code generated. Enter this in WhatsApp > Linked Devices > Link with phone number.",
				{ pairingCode: code },
			);
			return code;
		} catch (err) {
			this.logger.error("Failed to pair WhatsApp device", { error: err });
			throw err;
		}
	}
}
