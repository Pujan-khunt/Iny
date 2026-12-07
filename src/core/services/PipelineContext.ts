/**
 * Mutable execution context passed across all stages of the food ingestion pipeline
 * and consumed atomically by `MessAdmissionCommitterPort`.
 */

import type { MessAnnouncementPayload, MessAnnouncementType } from "../entities/MessAnnouncement";
import type { MessInboxJob } from "../entities/MessInboxJob";
import type { MealSlot, Vendor } from "../entities/MessMeal";
import { ExecutionAccumulator } from "./ExecutionAccumulator";

export type MessClassification = "menu" | "announcement" | "unsupported";
export type VerificationStatus = "no_issues" | "repair_required" | "unfixable";

export interface Pass1MenuSlot {
	mealDate: string;
	mealSlot: MealSlot;
	items: string[];
}

export interface Pass1MenuExtractionOutput {
	vendor: Vendor;
	weekStartDate?: string;
	weekEndDate?: string;
	slots: Pass1MenuSlot[];
}

export interface Pass1AnnouncementItem {
	announcementType: MessAnnouncementType;
	mealDate: string;
	mealSlot: MealSlot | null;
	vendor: Vendor | null;
	details: MessAnnouncementPayload;
}

interface Pass1AnnouncementExtractionOutput {
	announcements: Pass1AnnouncementItem[];
}

type Pass2IssueType =
	| "omission"
	| "hallucination"
	| "transcription_error"
	| "date_mismatch"
	| "incomplete_source"
	| "illegible_source"
	| "semantic_contradiction";

export interface Pass2Discrepancy {
	field: string;
	issueType: Pass2IssueType;
	observation: string;
	fixSuggestion?: string;
}

export interface PipelineContext {
	readonly job: MessInboxJob;
	normalizedTextBody: string | null;
	classification: MessClassification | null;
	rasterizedPages: Buffer[];
	extractedPdfText: string | null;
	extractedMenu: Pass1MenuExtractionOutput | null;
	extractedAnnouncements: Pass1AnnouncementExtractionOutput | null;
	verificationStatus: VerificationStatus | null;
	verificationSummary: string;
	discrepancies: Pass2Discrepancy[];
	readonly accumulator: ExecutionAccumulator;
}

/** Creates an initialized execution context for a claimed `MessInboxJob`. */
export function createPipelineContext(job: MessInboxJob): PipelineContext {
	return {
		job,
		normalizedTextBody: job.textBody,
		classification: null,
		rasterizedPages: [],
		extractedPdfText: null,
		extractedMenu: null,
		extractedAnnouncements: null,
		verificationStatus: null,
		verificationSummary: "",
		discrepancies: [],
		accumulator: new ExecutionAccumulator(),
	};
}
