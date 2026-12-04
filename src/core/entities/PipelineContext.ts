/**
 * Mutable execution context passed across all 5 passes of the food ingestion pipeline
 * and consumed atomically by `MessAdmissionCommitterPort`.
 */

import { MessInboxJob } from "./MessInboxJob";
import type { MealSlot, Vendor } from "./MessMeal";
import type {
	MessAnnouncementType,
	LocationSplitPayload,
	TimingAdjustmentPayload,
	DishUpdatePayload,
	MealSwapPayload,
} from "./MessAnnouncementEntity";
import { ExecutionAccumulator } from "../services/ExecutionAccumulator";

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
	details: LocationSplitPayload | TimingAdjustmentPayload | DishUpdatePayload | MealSwapPayload;
}

export interface Pass1AnnouncementExtractionOutput {
	announcements: Pass1AnnouncementItem[];
}

export type Pass2IssueType =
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

export class PipelineContext {
	public normalizedTextBody: string | null;
	public classification: MessClassification | null = null;
	public rasterizedPages: Buffer[] = [];
	public extractedPdfText: string | null = null;
	public extractedMenu: Pass1MenuExtractionOutput | null = null;
	public extractedAnnouncements: Pass1AnnouncementExtractionOutput | null = null;
	public verificationStatus: VerificationStatus | null = null;
	public verificationSummary = "";
	public discrepancies: Pass2Discrepancy[] = [];
	public readonly accumulator: ExecutionAccumulator;

	constructor(public readonly job: MessInboxJob) {
		this.normalizedTextBody = job.textBody;
		this.accumulator = new ExecutionAccumulator();
	}

	isNoise(): boolean {
		return this.classification === "unsupported";
	}

	requiresRepair(): boolean {
		return this.verificationStatus === "repair_required";
	}

	isUnfixable(): boolean {
		return this.verificationStatus === "unfixable";
	}
}
