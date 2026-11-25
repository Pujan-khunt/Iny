import type { proto } from "@whiskeysockets/baileys";
import { AwaitReplyOptions, EvidenceEnvelope } from "./types";

/**
 * Creates a structured timeout error with attached duration and sentMessageId diagnostics.
 *
 * @param timeout Configured timeout in milliseconds.
 * @param startTime Monotonic start timestamp in milliseconds.
 * @param sentId Message ID of the dispatched message, if known.
 * @returns Error instance with diagnostic fields attached.
 */
export function createTimeoutError(
	timeout: number,
	startTime: number,
	sentId: string,
): Error & { durationMs: number; sentMessageId: string } {
	const durationMs = Date.now() - startTime;
	const err = new Error(
		`TIMEOUT: Timed out waiting for Iny bot reply after ${timeout}ms. Bot did not respond within the deadline.`,
	) as Error & { durationMs: number; sentMessageId: string };
	err.durationMs = durationMs;
	err.sentMessageId = sentId;
	return err;
}

/**
 * Builds the complete evidence envelope from resolved message and pending awaiter state.
 *
 * @param options Awaiting options with original sent timestamp and message ID.
 * @param text Substantive message text extracted from the reply.
 * @param msg Raw Baileys message info.
 * @param reaction Optional reaction emoji captured while waiting.
 * @returns Formatted EvidenceEnvelope instance.
 */
export function buildEvidenceEnvelope(
	options: AwaitReplyOptions,
	text: string,
	msg: proto.IWebMessageInfo,
	reaction?: string,
): EvidenceEnvelope {
	const now = new Date();
	return {
		success: true,
		replyText: text,
		reaction,
		durationMs: now.getTime() - options.sentTimestamp.getTime(),
		sentTimestamp: options.sentTimestamp.toISOString(),
		receivedTimestamp: now.toISOString(),
		sentMessageId: options.sentMessageId,
		replyMessageId: msg.key?.id || "",
		rawMessage: msg,
	};
}
