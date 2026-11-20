export interface UserPreferences {
	readonly batch: string;
	readonly vendor: "cheftalk_regular" | "cheftalk_jain" | "tcb";
	readonly name: string | null;
}

export interface ResolveAndEnrollParams {
	lidJid: string;
	pnJid?: string | null;
	phoneNumber?: string | null;
	name?: string | null;
}

export interface UserIdentityPort {
	resolveAndEnrollUser(params: ResolveAndEnrollParams): Promise<{
		id: number;
		status: "active" | "blocked";
	}>;
	getUserPreferences(userId: number): Promise<UserPreferences>;
	setUserPreferences(userId: number, updates: Partial<UserPreferences>): Promise<UserPreferences>;
}
