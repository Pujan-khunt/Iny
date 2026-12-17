import { describe, it, expect } from "vitest";
import { extractTurnMetadata } from "../../../../src/adapters/outbound/dialogue-turn-repository/postgres/metadata";
import type { NewDialogueTurn } from "../../../../src/core/entities/DialogueTurn";

const baseTimestamp = new Date("2026-09-29T10:00:00Z");

function makeUserMessage(content: string) {
	return {
		id: "m1",
		userId: 1,
		replyTo: "919876543210@s.whatsapp.net",
		role: "user" as const,
		content,
		timestamp: baseTimestamp,
	};
}

describe("extractTurnMetadata", () => {
	it("extracts user query, assistant response, and empty toolNames/reasoning for standard turns", () => {
		const turn: NewDialogueTurn = {
			userId: 1,
			startedAt: baseTimestamp,
			completedAt: baseTimestamp,
			messages: [
				makeUserMessage("Hello Iny"),
				{
					role: "assistant",
					content: "Hello! How can I help?",
				},
			],
		};

		expect(extractTurnMetadata(turn)).toEqual({
			userQuery: "Hello Iny",
			assistantResponse: "Hello! How can I help?",
			toolNames: [],
			reasoning: [],
		});
	});

	it("extracts and deduplicates tool names across multiple assistant messages including malformed calls", () => {
		const turn: NewDialogueTurn = {
			userId: 1,
			startedAt: baseTimestamp,
			completedAt: baseTimestamp,
			messages: [
				makeUserMessage("Check lunch and dinner"),
				{
					role: "assistant",
					toolCalls: [
						{ type: "valid", id: "c1", name: "QueryMessDetailsTool", arguments: { slot: "lunch" } },
						{
							type: "valid",
							id: "c2",
							name: "QueryMessDetailsTool",
							arguments: { slot: "dinner" },
						},
					],
				},
				{ role: "tool", toolCallId: "c1", content: "Lunch menu" },
				{ role: "tool", toolCallId: "c2", content: "Dinner menu" },
				{
					role: "assistant",
					toolCalls: [
						{
							type: "malformed",
							id: "c3",
							name: "DisplayMessCardTool",
							rawArguments: "{bad",
							parseError: "Unexpected token",
						},
						{
							type: "valid",
							id: "c4",
							name: "QueryMessDetailsTool",
							arguments: { slot: "breakfast" },
						},
					],
				},
				{ role: "tool", toolCallId: "c3", content: "Invalid JSON" },
				{ role: "tool", toolCallId: "c4", content: "Breakfast menu" },
				{
					role: "assistant",
					content: "Here are the menus.",
				},
			],
		};

		const metadata = extractTurnMetadata(turn);
		expect(metadata.userQuery).toBe("Check lunch and dinner");
		expect(metadata.assistantResponse).toBe("Here are the menus.");
		expect(metadata.toolNames).toEqual(["QueryMessDetailsTool", "DisplayMessCardTool"]);
		expect(metadata.reasoning).toEqual([]);
	});

	it("extracts non-blank reasoning across intermediate and final assistant messages while ignoring blank reasoning", () => {
		const turn: NewDialogueTurn = {
			userId: 1,
			startedAt: baseTimestamp,
			completedAt: baseTimestamp,
			messages: [
				makeUserMessage("What is for lunch?"),
				{
					role: "assistant",
					reasoning: "Need to check lunch menu.",
					toolCalls: [{ type: "valid", id: "c1", name: "QueryMessDetailsTool", arguments: {} }],
				},
				{ role: "tool", toolCallId: "c1", content: "Dal rice" },
				{
					role: "assistant",
					reasoning: "   \n\t ",
					toolCalls: [{ type: "valid", id: "c2", name: "DisplayMessCardTool", arguments: {} }],
				},
				{ role: "tool", toolCallId: "c2", content: "Card sent" },
				{
					role: "assistant",
					reasoning: "",
					toolCalls: [{ type: "valid", id: "c3", name: "SetDefaultMessTool", arguments: {} }],
				},
				{ role: "tool", toolCallId: "c3", content: "Default set" },
				{
					role: "assistant",
					reasoning: "Synthesizing final summary.",
					content: "Lunch has dal rice.",
				},
			],
		};

		const metadata = extractTurnMetadata(turn);
		expect(metadata.reasoning).toEqual([
			"Need to check lunch menu.",
			"Synthesizing final summary.",
		]);
	});

	const invalidTurns: ReadonlyArray<{
		readonly label: string;
		readonly messages: NewDialogueTurn["messages"];
		readonly error: string;
	}> = [
		{
			label: "empty messages array",
			messages: [],
			error: "Invalid turn: first message must be a user message",
		},
		{
			label: "first message is not user",
			messages: [
				{ role: "assistant", content: "Hi" },
				{ role: "assistant", content: "Bye" },
			],
			error: "Invalid turn: first message must be a user message",
		},
		{
			label: "final message is AssistantToolCallMessage",
			messages: [
				makeUserMessage("Hi"),
				{
					role: "assistant",
					toolCalls: [{ type: "valid", id: "c1", name: "QueryMessDetailsTool", arguments: {} }],
				},
			],
			error: "Invalid turn: final message must be an assistant text message",
		},
		{
			label: "final message is ToolResultMessage",
			messages: [makeUserMessage("Hi"), { role: "tool", toolCallId: "c1", content: "result" }],
			error: "Invalid turn: final message must be an assistant text message",
		},
	];

	it.each(invalidTurns)("rejects invalid turn when $label", ({ messages, error }) => {
		const turn: NewDialogueTurn = {
			userId: 1,
			startedAt: baseTimestamp,
			completedAt: baseTimestamp,
			messages,
		};

		expect(() => extractTurnMetadata(turn)).toThrow(error);
	});
});
