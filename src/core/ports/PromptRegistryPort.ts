export interface PromptRecord {
	id: number;
	subsystem: string;
	name: string;
	version: number;
	sha256: string;
	promptText: string;
	changelog?: string[];
}

export interface RegisterPromptResult {
	id: number;
	version: number;
}

export interface PromptRegistryPort {
	getPrompt(
		subsystem: string,
		name: string,
	): Promise<{ id: number; promptText: string; version: number; sha256: string }>;
	registerPrompt(
		subsystem: string,
		name: string,
		promptText: string,
		changelog?: string | string[],
	): Promise<{ id: number; version: number }>;
}
