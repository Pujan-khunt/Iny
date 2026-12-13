import { describe, it, expect } from "vitest";
import { WhatsAppJid } from "../../../../src/adapters/common/whatsapp/WhatsAppJid";

describe("WhatsAppJid", () => {
	describe("normalize", () => {
		const cases: ReadonlyArray<readonly [string, string | null]> = [
			["919876543210", "919876543210@s.whatsapp.net"],
			["+91 (987) 654-3210", "919876543210@s.whatsapp.net"],
			["  919876543210@s.whatsapp.net  ", "919876543210@s.whatsapp.net"],
			["919876543210@S.WHATSAPP.NET", "919876543210@s.whatsapp.net"],
			["919876543210@c.us", "919876543210@s.whatsapp.net"],
			["919876543210:2@s.whatsapp.net", "919876543210@s.whatsapp.net"],
			["123456789012345@lid", "123456789012345@lid"],
			["123456789012345:1@lid", "123456789012345@lid"],
			["1234567", "1234567@s.whatsapp.net"],
			["123456789012345", "123456789012345@s.whatsapp.net"],
			["123456789-987654@g.us", null],
			["status@broadcast", null],
			["someone@example.com", null],
			["@s.whatsapp.net", null],
			["@lid", null],
			["", null],
			["   ", null],
			["not-a-number", null],
			["+++---()", null],
			["123456", null],
			["1234567890123456", null],
		];

		it.each(cases)("normalizes %j to %j", (input, expected) => {
			expect(WhatsAppJid.normalize(input)).toBe(expected);
		});
	});

	describe("classification predicates", () => {
		const cases: ReadonlyArray<
			readonly [string, { pn: boolean; lid: boolean; group: boolean; broadcast: boolean }]
		> = [
			["919876543210@s.whatsapp.net", { pn: true, lid: false, group: false, broadcast: false }],
			["919876543210:2@S.WHATSAPP.NET", { pn: true, lid: false, group: false, broadcast: false }],
			["919876543210@c.us", { pn: true, lid: false, group: false, broadcast: false }],
			["123456789012345@lid", { pn: false, lid: true, group: false, broadcast: false }],
			["123456789-987654@g.us", { pn: false, lid: false, group: true, broadcast: false }],
			["status@broadcast", { pn: false, lid: false, group: false, broadcast: true }],
			["@s.whatsapp.net", { pn: false, lid: false, group: false, broadcast: false }],
			["@g.us", { pn: false, lid: false, group: false, broadcast: false }],
			["919876543210", { pn: false, lid: false, group: false, broadcast: false }],
			["", { pn: false, lid: false, group: false, broadcast: false }],
		];

		it.each(cases)("classifies %j", (jid, expected) => {
			expect(WhatsAppJid.isPnUser(jid)).toBe(expected.pn);
			expect(WhatsAppJid.isLidUser(jid)).toBe(expected.lid);
			expect(WhatsAppJid.isGroup(jid)).toBe(expected.group);
			expect(WhatsAppJid.isBroadcast(jid)).toBe(expected.broadcast);
		});
	});

	describe("toPhoneNumber", () => {
		const cases: ReadonlyArray<readonly [string, string | null]> = [
			["919876543210@s.whatsapp.net", "919876543210"],
			["919876543210:2@s.whatsapp.net", "919876543210"],
			["+91 (987) 654-3210", "919876543210"],
			["123456789012345@lid", null],
			["123456789@g.us", null],
			["", null],
		];

		it.each(cases)("extracts phone digits from %j -> %j", (input, expected) => {
			expect(WhatsAppJid.toPhoneNumber(input)).toBe(expected);
		});
	});

	describe("isSameJid", () => {
		const cases: ReadonlyArray<readonly [string, string, boolean]> = [
			["919876543210:2@s.whatsapp.net", "919876543210@s.whatsapp.net", true],
			["+91 9876543210", "919876543210@s.whatsapp.net", true],
			["123456789012345:1@lid", "123456789012345@lid", true],
			["123456789-987654@g.us", "123456789-987654@G.US", true],
			["1234567@s.whatsapp.net", "1234567@lid", false],
			["123@g.us", "456@g.us", false],
			["", "", false],
			["invalid_a", "invalid_a", false],
		];

		it.each(cases)("compares %j and %j -> %s", (jid1, jid2, expected) => {
			expect(WhatsAppJid.isSameJid(jid1, jid2)).toBe(expected);
		});
	});
});
