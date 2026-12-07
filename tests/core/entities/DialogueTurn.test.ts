import { describe, expect, it } from "vitest";
import {
	assertValidDialogueTurn,
	type DialogueTurn,
} from "../../../src/core/entities/DialogueTurn";
import type { AssistantTextMessage, UserMessage } from "../../../src/core/entities/Message";

describe("assertValidDialogueTurn", () => {
	const userMessage: UserMessage = {
		id: "m1",
		userId: 1,
		replyTo: "15551234567@s.whatsapp.net",
		role: "user",
		content: "What is 5+5?",
		timestamp: new Date("2026-09-29T10:00:00Z"),
	};

	const assistantMessage: AssistantTextMessage = {
		id: "m2",
		userId: 1,
		role: "assistant",
		content: "It is 10.",
		timestamp: new Date("2026-09-29T10:00:02Z"),
	};

	const validTurn: DialogueTurn = {
		id: "turn-1",
		userId: "15551234567@s.whatsapp.net",
		startedAt: new Date("2026-09-29T10:00:00Z"),
		completedAt: new Date("2026-09-29T10:00:02Z"),
		messages: [userMessage, assistantMessage],
	};

	it("accepts a valid dialogue turn", () => {
		expect(() => assertValidDialogueTurn(validTurn)).not.toThrow();
	});

	const invalidCases: ReadonlyArray<{
		readonly label: string;
		readonly turn: DialogueTurn;
		readonly expectedError: string;
	}> = [
		{
			label: "fewer than 2 messages",
			turn: { ...validTurn, messages: [userMessage] },
			expectedError: "Invalid turn: expected at least 2 messages, got 1",
		},
		{
			label: "first message is not a UserMessage",
			turn: { ...validTurn, messages: [assistantMessage, assistantMessage] },
			expectedError: "first message must be UserMessage, got role 'assistant'",
		},
		{
			label: "final message is a ToolResultMessage",
			turn: {
				...validTurn,
				messages: [
					userMessage,
					{
						id: "m2",
						userId: 1,
						role: "tool",
						toolCallId: "t1",
						name: "calc",
						content: "10",
						timestamp: new Date("2026-09-29T10:00:01Z"),
					},
				],
			},
			expectedError: "final message must be AssistantTextMessage, got role 'tool'",
		},
		{
			label: "final message is an AssistantToolCallMessage",
			turn: {
				...validTurn,
				messages: [
					userMessage,
					{
						id: "m2",
						userId: 1,
						role: "assistant",
						toolCalls: [{ type: "valid", id: "c1", name: "calc", arguments: {} }],
						timestamp: new Date("2026-09-29T10:00:01Z"),
					},
				],
			},
			expectedError: "final message must be AssistantTextMessage, got AssistantToolCallMessage",
		},
		{
			label: "startedAt is an Invalid Date",
			turn: { ...validTurn, startedAt: new Date("invalid") },
			expectedError: "startedAt and completedAt must be valid Dates",
		},
		{
			label: "completedAt is an Invalid Date",
			turn: { ...validTurn, completedAt: new Date("invalid") },
			expectedError: "startedAt and completedAt must be valid Dates",
		},
		{
			label: "completedAt precedes startedAt",
			turn: {
				...validTurn,
				startedAt: new Date("2026-09-29T10:00:05Z"),
				completedAt: new Date("2026-09-29T10:00:01Z"),
			},
			expectedError: "completedAt cannot precede startedAt",
		},
	];

	it.each(invalidCases)("rejects when $label", ({ turn, expectedError }) => {
		expect(() => assertValidDialogueTurn(turn)).toThrow(expectedError);
	});
});
