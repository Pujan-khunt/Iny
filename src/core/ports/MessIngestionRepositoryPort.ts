import type { MessAnnouncement } from "../entities/MessAnnouncement";
import type { IngestionAuditSummary, IngestionTerminalPhase } from "../entities/MessIngestionAudit";
import type { MessMeal } from "../entities/MessMeal";

interface TerminalOutcome {
	readonly messageId: string;
	readonly audit: IngestionAuditSummary;
}

interface AcceptedMenuOutcome extends TerminalOutcome {
	readonly kind: "accepted_menu";
	readonly meals: readonly MessMeal[];
}

interface AcceptedAnnouncementsOutcome extends TerminalOutcome {
	readonly kind: "accepted_announcements";
	readonly announcements: readonly MessAnnouncement[];
}

interface RejectedOutcome extends TerminalOutcome {
	readonly kind: "rejected";
	readonly reason: string;
}

interface FailedOutcome extends TerminalOutcome {
	readonly kind: "failed";
	readonly terminalPhase: IngestionTerminalPhase;
	readonly errorReason: string;
}

interface RetryOutcome {
	readonly kind: "retry";
	readonly messageId: string;
	readonly attemptCount: number;
}

export type MessIngestionOutcome =
	| AcceptedMenuOutcome
	| AcceptedAnnouncementsOutcome
	| RejectedOutcome
	| FailedOutcome
	| RetryOutcome;

/** Transactional repository port for persisting food ingestion outcomes, audits, and inbox state. */
export interface MessIngestionRepositoryPort {
	recordOutcome(outcome: MessIngestionOutcome): Promise<void>;
}
