/**
 * Coordinates inbound WhatsApp food announcement capture by enqueueing new
 * messages into `MessInboxPort` for asynchronous pipeline execution.
 */

import type { MessInboxPort, NewMessJob } from "../ports/MessInboxPort";
import type { LoggerPort } from "../ports/LoggerPort";

export class HandleInboundMessNotice {
	constructor(
		private readonly inbox: MessInboxPort,
		private readonly logger: LoggerPort,
	) {}

	/**
	 * Enqueues a newly received message notice into the inbox.
	 *
	 * @param payload Message payload for job creation.
	 * @returns The message identifier of the enqueued job.
	 */
	async onNewMessage(payload: NewMessJob): Promise<string> {
		this.logger.info("Enqueuing new mess job", { messageId: payload.messageId });
		await this.inbox.addJob(payload);
		return payload.messageId;
	}
}
