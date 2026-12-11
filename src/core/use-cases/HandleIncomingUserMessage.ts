/**
 * Orchestrating use case for inbound direct user messages.
 * Coordinates best-effort chat feedback, conversation context loading,
 * agent reasoning execution, reply delivery, and dialogue turn persistence.
 */

import type { NewDialogueTurn } from "../entities/DialogueTurn";
import type { UserMessage } from "../entities/Message";
import {
	LLMAuthenticationError,
	LLMError,
	LLMInsufficientBalanceError,
	LLMRateLimitError,
	LLMServerOverloadedError,
} from "../errors/LLMErrors";
import type { DialogueTurnRepositoryPort } from "../ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../ports/LoggerPort";
import type { MessageFeedbackPort } from "../ports/MessageFeedbackPort";
import type { MessageSenderPort } from "../ports/MessageSenderPort";
import type { AgentLoop, AgentLoopResult } from "../services/AgentLoop";
import type { ConversationContextLoader } from "../services/ConversationContextLoader";

const PROCESSING_REACTION = "👀";
const RATE_LIMIT_FALLBACK_TEXT =
	"Iny is experiencing heavy traffic right now. Please try again in a moment.";
const GENERIC_ERROR_FALLBACK_TEXT = "An error occurred during processing.";

function getFallbackText(error: unknown): string {
	if (error instanceof LLMRateLimitError || error instanceof LLMServerOverloadedError) {
		return RATE_LIMIT_FALLBACK_TEXT;
	}
	return GENERIC_ERROR_FALLBACK_TEXT;
}

export class HandleIncomingUserMessage {
	constructor(
		private readonly sender: MessageSenderPort,
		private readonly feedback: MessageFeedbackPort,
		private readonly dialogueTurnRepository: DialogueTurnRepositoryPort,
		private readonly contextLoader: ConversationContextLoader,
		private readonly agentLoop: AgentLoop,
		private readonly logger: LoggerPort,
	) {}

	/** Executes the end-to-end processing pipeline for an incoming user message. */
	async execute(message: UserMessage): Promise<void> {
		const startedAt = new Date();
		const log = this.logger.child({ userId: message.userId, messageId: message.id });
		log.info("Processing incoming message");

		await this.safeInitialFeedback(message.replyTo, message.id, log);
		const history = await this.contextLoader.loadContext(message.userId, log);

		let loopResult: AgentLoopResult;
		try {
			loopResult = await this.agentLoop.run(message, history, log);
		} catch (reasoningError) {
			this.logReasoningError(reasoningError, log);
			await this.safeFinalFeedback(message.replyTo, message.id, log);
			await this.sendFallbackReply(message.replyTo, reasoningError, log);
			return;
		}

		let completedAt: Date;
		try {
			await this.sender.sendMessage(message.replyTo, loopResult.finalText);
			completedAt = new Date();
		} catch (deliveryError) {
			log.error("Failed to deliver message to user via transport", { error: deliveryError });
			throw deliveryError;
		} finally {
			await this.safeFinalFeedback(message.replyTo, message.id, log);
		}

		const turn: NewDialogueTurn = {
			userId: message.userId,
			messages: loopResult.sessionMessages,
			startedAt,
			completedAt,
		};
		await this.safeSaveTurn(turn, log);
	}

	private async safeSaveTurn(turn: NewDialogueTurn, log: LoggerPort): Promise<void> {
		try {
			await this.dialogueTurnRepository.saveTurn(turn);
			log.info("Message processed successfully");
		} catch (persistenceError) {
			log.error("Failed to persist dialogue turn", { error: persistenceError });
		}
	}

	private logReasoningError(error: unknown, log: LoggerPort): void {
		const isAuth =
			error instanceof LLMAuthenticationError || error instanceof LLMInsufficientBalanceError;
		const ctx = {
			error,
			...(error instanceof LLMError ? { status: error.status, code: error.code } : {}),
		};
		if (isAuth) {
			log.fatal("Unrecoverable LLM account or authentication failure", ctx);
		} else {
			log.error("Failed during reasoning loop", ctx);
		}
	}

	private async sendFallbackReply(replyTo: string, error: unknown, log: LoggerPort): Promise<void> {
		try {
			await this.sender.sendMessage(replyTo, getFallbackText(error));
		} catch (fallbackError) {
			log.error("Failed to send error notification to user", { error: fallbackError });
			throw fallbackError;
		}
	}

	private async safeInitialFeedback(
		replyTo: string,
		messageId: string,
		log: LoggerPort,
	): Promise<void> {
		const results = await Promise.allSettled([
			this.feedback.sendReadReceipt(replyTo, messageId),
			this.feedback.sendTypingIndicator(replyTo, "typing"),
			this.feedback.sendReaction(replyTo, messageId, PROCESSING_REACTION),
		]);
		this.logSettledErrors(results, "Auxiliary initial message feedback failed", log);
	}

	private async safeFinalFeedback(
		replyTo: string,
		messageId: string,
		log: LoggerPort,
	): Promise<void> {
		const results = await Promise.allSettled([
			this.feedback.sendTypingIndicator(replyTo, "paused"),
			this.feedback.clearReaction(replyTo, messageId),
		]);
		this.logSettledErrors(results, "Auxiliary final message feedback failed", log);
	}

	private logSettledErrors(
		results: PromiseSettledResult<void>[],
		message: string,
		log: LoggerPort,
	): void {
		for (const result of results) {
			if (result.status === "rejected") {
				log.warn(message, { error: result.reason });
			}
		}
	}
}
