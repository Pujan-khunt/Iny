/**
 * Pure domain entities representing individual conversation messages.
 * Models user input, assistant replies, assistant tool requests, and tool
 * outputs as a discriminated union keyed on `role`.
 */

import type { ToolCallRequest } from "./ToolCallRequest";

interface BaseMessage {
	readonly id: string;
	/** Canonical numeric identifier of the enrolled user this message belongs to. */
	readonly userId: number;
	readonly timestamp: Date;
}

/** An inbound message sent by the user. Always starts a DialogueTurn. */
export interface UserMessage extends BaseMessage {
	readonly role: "user";
	/** Transport routing address (e.g. WhatsApp JID) for replies and interactive feedback. */
	readonly replyTo: string;
	readonly content: string;
}

/**
 * A final natural language response from the assistant delivered to the user.
 * Always concludes a DialogueTurn.
 */
export interface AssistantTextMessage extends BaseMessage {
	readonly role: "assistant";
	readonly content: string;
	readonly reasoning?: string;
	// Enables narrowing AssistantMessage via `msg.toolCalls !== undefined`.
	readonly toolCalls?: never;
}

/**
 * An intermediate assistant response requesting one or more tool calls.
 * Never delivered to the user. Must be followed by ToolResultMessage results.
 */
export interface AssistantToolCallMessage extends BaseMessage {
	readonly role: "assistant";
	readonly content?: string;
	readonly reasoning?: string;
	readonly toolCalls: readonly ToolCallRequest[];
}

export type AssistantMessage = AssistantTextMessage | AssistantToolCallMessage;

/** The output of a tool execution fed back into the model context. */
export interface ToolResultMessage extends BaseMessage {
	readonly role: "tool";
	/** Links this execution result to the originating ToolCallRequest id. */
	readonly toolCallId: string;
	readonly name: string;
	readonly content: string;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;
