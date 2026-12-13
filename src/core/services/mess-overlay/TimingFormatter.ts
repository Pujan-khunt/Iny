/**
 * Pure 12-hour timing formatter for mess `timing_adjustment` announcement payloads.
 */
import type { TimingAdjustmentPayload } from "../../entities/MessAnnouncement";

function formatClockTime12h(clock24: string): string {
	const trimmed = clock24.trim();
	const match = /^(\d{1,2}):([0-5]\d)$/.exec(trimmed);
	if (!match) {
		return trimmed;
	}
	const hours24 = Number.parseInt(match[1], 10);
	if (hours24 > 23) {
		return trimmed;
	}
	const minutes = match[2];
	const period = hours24 >= 12 ? "PM" : "AM";
	const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
	return `${hours12}:${minutes} ${period}`;
}

/** Formats a `timing_adjustment` payload into concise 12-hour text. */
export function formatTimingAdjustment(payload: TimingAdjustmentPayload): string {
	const opens = payload.opensAt ? formatClockTime12h(payload.opensAt) : null;
	const closes = payload.closesAt ? formatClockTime12h(payload.closesAt) : null;
	const reason = payload.reason?.trim() || null;

	let timeLabel: string | null = null;
	if (opens && closes) {
		timeLabel = `${opens} - ${closes}`;
	} else if (opens) {
		timeLabel = `Opens at ${opens}`;
	} else if (closes) {
		timeLabel = `Open until ${closes}`;
	}

	if (timeLabel) {
		return reason ? `${timeLabel} (${reason})` : timeLabel;
	}
	return reason ?? "Timing adjusted";
}
