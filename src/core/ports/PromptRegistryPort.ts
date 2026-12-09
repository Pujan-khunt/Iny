export interface PromptVersion {
	readonly id: number;
	readonly promptText: string;
	readonly version: number;
	readonly sha256: string;
}

/** Outbound read port for fetching active versioned prompt templates. */
export interface PromptRegistryPort {
	getPrompt(subsystem: string, name: string): Promise<PromptVersion>;
}
