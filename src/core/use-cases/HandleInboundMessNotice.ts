import type { MessInboxPort, EnqueueMessJobParams } from "../ports/MessInboxPort";
import type { MessMealRepositoryPort } from "../ports/MessMealRepositoryPort";
import type { MessAnnouncementRepositoryPort } from "../ports/MessAnnouncementRepositoryPort";
import type { MessAuditRepositoryPort } from "../ports/MessAuditRepositoryPort";
import type { LoggerPort } from "../ports/LoggerPort";

export interface ActiveJobEntry {
	abortController: AbortController;
	stage?: string;
}

/**
 * Coordinates inbound WhatsApp notice events.
 * Handles job enqueueing, in-flight cancellation for edits,
 * and cascading rollbacks for message revocations.
 */
export class HandleInboundMessNotice {
	constructor(
		private readonly inbox: MessInboxPort,
		private readonly meals: MessMealRepositoryPort,
		private readonly announcements: MessAnnouncementRepositoryPort,
		private readonly audits: MessAuditRepositoryPort,
		private readonly activeJobs: Map<string, ActiveJobEntry>,
		private readonly logger: LoggerPort,
	) {}

	/**
	 * Enqueues a newly received message notice into the inbox.
	 *
	 * @param payload Message payload for job creation.
	 * @returns The message identifier of the enqueued job.
	 */
	async onNewMessage(payload: EnqueueMessJobParams): Promise<string> {
		this.logger.info("Enqueuing new mess job", { messageId: payload.messageId });
		await this.inbox.enqueueJob(payload);
		return payload.messageId;
	}

	/**
	 * Handles edited message notice by canceling active execution and re-enqueuing.
	 *
	 * @param payload Updated message payload.
	 */
	async onMessageEdit(payload: EnqueueMessJobParams): Promise<void> {
		this.abortIfActive(payload.messageId, "edit");
		this.logger.info("Re-enqueuing edited mess job", { messageId: payload.messageId });
		await this.inbox.enqueueJob(payload);
	}

	/**
	 * Handles revoked message notice by canceling active execution, soft deleting inbox,
	 * rolling back superseded meals, and soft deleting announcements.
	 *
	 * @param messageId WhatsApp message ID being revoked.
	 */
	async onMessageRevoke(messageId: string): Promise<void> {
		this.abortIfActive(messageId, "revoke");
		this.logger.info("Processing message revocation cascade", { messageId });
		await this.inbox.softDeleteByMessageId(messageId);
		await this.meals.rollbackRevokedMeals(messageId);
		await this.announcements.softDeleteByMessageId(messageId);
	}

	/**
	 * Cancels in-flight execution for a message if currently active.
	 */
	private abortIfActive(messageId: string, reason: string): void {
		void this.audits;
		const active = this.activeJobs.get(messageId);
		if (active) {
			this.logger.info(`Aborting in-flight job due to message ${reason}`, { messageId });
			active.abortController.abort();
			this.activeJobs.delete(messageId);
		}
	}
}
