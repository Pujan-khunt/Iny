/**
 * Domain representation of tool invocations requested by an LLM.
 * Models parsed ('valid') and unparseable ('malformed') tool calls as a discriminated
 * union so AgentLoop can feed JSON syntax errors back to the model for self-correction.
 */

/** A tool call whose raw arguments parsed into a plain JSON object. */
export interface ValidToolCallRequest {
	readonly type: "valid";
	readonly id: string;
	readonly name: string;
	/** Parsed JSON object; validated against the tool's schema during execution, not here. */
	readonly arguments: Record<string, unknown>;
}

/** A tool call whose arguments failed JSON parsing or did not produce a JSON object. */
export interface MalformedToolCallRequest {
	readonly type: "malformed";
	readonly id: string;
	readonly name: string;
	/** Preserved verbatim so conversation history replays what the model actually emitted. */
	readonly rawArguments: string;
	readonly parseError: string;
}

export type ToolCallRequest = ValidToolCallRequest | MalformedToolCallRequest;
