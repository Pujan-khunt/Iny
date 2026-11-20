import type {
	PipelineContext,
	Pass1MenuSlot,
	Pass1AnnouncementItem,
} from "../entities/PipelineContext";
import {
	LocationSplitPayloadSchema,
	TimingAdjustmentPayloadSchema,
	DishUpdatePayloadSchema,
	MealSwapPayloadSchema,
} from "../entities/MessAnnouncementEntity";
import { daysBetweenISODates, getISTDateString, isValidISODate } from "../utils/Temporal";

const NON_VEG_REGEX = /\b(egg|eggs|omelet|omelette|chicken|fish|mutton|meat|prawn|keema)\b/i;

export class MessPipelinePass4Gate {
	execute(ctx: PipelineContext): void {
		if (ctx.classification === "unsupported") return;
		if (ctx.classification === "menu") return this.validateMenu(ctx);
		if (ctx.classification === "announcement") return this.validateAnnouncements(ctx);
		throw new Error(`Unsupported or missing classification: ${ctx.classification}`);
	}

	private validateTemporalBounds(dateStr: string, sentAt: Date): void {
		if (!isValidISODate(dateStr)) throw new Error(`Invalid ISO date format: ${dateStr}`);
		const diff = daysBetweenISODates(getISTDateString(new Date(sentAt)), dateStr);
		if (diff < -7 || diff > 14) {
			throw new Error(`Date ${dateStr} is outside [-7, +14] days of sentAt`);
		}
	}

	private validateSlot(slot: Pass1MenuSlot, sentAt: Date): boolean {
		if (!slot.items || slot.items.length === 0) {
			throw new Error("Meal slot must contain at least one dish item");
		}
		let hasNonVeg = false;
		for (const item of slot.items) {
			if (typeof item !== "string" || item.trim().length === 0) {
				throw new Error("Dish items must be non-empty strings");
			}
			if (NON_VEG_REGEX.test(item)) hasNonVeg = true;
		}
		this.validateTemporalBounds(slot.mealDate, sentAt);
		return hasNonVeg;
	}

	private validateMenu(ctx: PipelineContext): void {
		const menu = ctx.extractedMenu;
		if (!menu) throw new Error("Missing extracted menu in pipeline context");
		if (!menu.slots || menu.slots.length === 0) {
			throw new Error("Extracted menu must contain at least one meal slot");
		}
		let hasNonVeg = false;
		for (const slot of menu.slots) {
			if (this.validateSlot(slot, ctx.job.sentAt)) hasNonVeg = true;
		}
		if (hasNonVeg) menu.vendor = "cheftalk_regular";
	}

	private synthesizeReciprocalSwaps(announcements: Pass1AnnouncementItem[]): void {
		const swaps = announcements.filter((a) => a.announcementType === "meal_swap");
		if (swaps.length !== 1) return;
		const s = swaps[0]!;
		const d = MealSwapPayloadSchema.parse(s.details);
		s.details = d;
		announcements.push({
			announcementType: "meal_swap",
			mealDate: d.peerDate,
			mealSlot: d.peerSlot ?? s.mealSlot,
			vendor: s.vendor,
			details: {
				peerDate: s.mealDate,
				peerSlot: s.mealSlot ?? d.peerSlot,
				reason: d.reason ?? null,
			},
		});
	}

	private validateAnnouncement(ann: Pass1AnnouncementItem, sentAt: Date): void {
		this.validateTemporalBounds(ann.mealDate, sentAt);
		switch (ann.announcementType) {
			case "location_split":
				ann.details = LocationSplitPayloadSchema.parse(ann.details);
				break;
			case "timing_adjustment":
				ann.details = TimingAdjustmentPayloadSchema.parse(ann.details);
				break;
			case "dish_update":
				ann.details = DishUpdatePayloadSchema.parse(ann.details);
				break;
			case "meal_swap":
				ann.details = MealSwapPayloadSchema.parse(ann.details);
				this.validateTemporalBounds(ann.details.peerDate, sentAt);
				break;
			default:
				throw new Error(`Unsupported announcement type: ${ann.announcementType}`);
		}
	}

	private validateAnnouncements(ctx: PipelineContext): void {
		const data = ctx.extractedAnnouncements;
		if (!data || !data.announcements || data.announcements.length === 0) {
			throw new Error("Missing or empty extracted announcements in pipeline context");
		}
		this.synthesizeReciprocalSwaps(data.announcements);
		for (const ann of data.announcements) this.validateAnnouncement(ann, ctx.job.sentAt);
	}
}
