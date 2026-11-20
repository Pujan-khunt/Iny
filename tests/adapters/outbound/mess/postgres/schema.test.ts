import { describe, it, expect } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
	messInbox,
	messAudits,
	promptVersions,
	messAuditSteps,
	messMeals,
	messAnnouncements,
	messInboxStatusEnum,
	messInboxMessageTypeEnum,
	messIngestionOutcomeEnum,
	messIngestionPhaseEnum,
	messClassificationEnum,
	messSlotEnum,
	mealSlotEnum,
	messVendorEnum,
	vendorEnum,
	messMealStatusEnum,
	messAnnouncementTypeEnum,
} from "../../../../../src/adapters/outbound/mess/postgres/schema";
import {
	messInbox as dbMessInbox,
	messAudits as dbMessAudits,
	promptVersions as dbPromptVersions,
	messAuditSteps as dbMessAuditSteps,
	messMeals as dbMessMeals,
	messAnnouncements as dbMessAnnouncements,
	applicationSchema,
} from "../../../../../src/adapters/outbound/databaseSchemas";

describe("Food Ingestion Drizzle Schema", () => {
	describe("Schema Exports and Enums", () => {
		it("defines all 6 tables and exposes them in databaseSchemas and applicationSchema", () => {
			expect(messInbox).toBeDefined();
			expect(messAudits).toBeDefined();
			expect(promptVersions).toBeDefined();
			expect(messAuditSteps).toBeDefined();
			expect(messMeals).toBeDefined();
			expect(messAnnouncements).toBeDefined();

			expect(dbMessInbox).toBe(messInbox);
			expect(dbMessAudits).toBe(messAudits);
			expect(dbPromptVersions).toBe(promptVersions);
			expect(dbMessAuditSteps).toBe(messAuditSteps);
			expect(dbMessMeals).toBe(messMeals);
			expect(dbMessAnnouncements).toBe(messAnnouncements);

			expect(applicationSchema.messInbox).toBeDefined();
			expect(applicationSchema.messAudits).toBeDefined();
			expect(applicationSchema.promptVersions).toBeDefined();
			expect(applicationSchema.messAuditSteps).toBeDefined();
			expect(applicationSchema.messMeals).toBeDefined();
			expect(applicationSchema.messAnnouncements).toBeDefined();
		});

		it("defines native PostgreSQL enums with expected domain discriminators", () => {
			expect(messInboxStatusEnum.enumValues).toEqual([
				"queued",
				"processing",
				"completed",
				"failed",
				"deleted",
			]);
			expect(messInboxMessageTypeEnum.enumValues).toEqual(["text", "media"]);
			expect(messIngestionOutcomeEnum.enumValues).toEqual(["accepted", "rejected", "failed"]);
			expect(messIngestionPhaseEnum.enumValues).toEqual([
				"classify",
				"extract",
				"verify",
				"repair",
				"gate",
			]);
			expect(messClassificationEnum.enumValues).toEqual(["menu", "announcement", "unsupported"]);
			expect(messSlotEnum.enumValues).toEqual(["breakfast", "lunch", "dinner"]);
			expect(mealSlotEnum.enumValues).toEqual(["breakfast", "lunch", "dinner"]);
			expect(messVendorEnum.enumValues).toEqual(["cheftalk_regular", "cheftalk_jain", "tcb"]);
			expect(vendorEnum.enumValues).toEqual(["cheftalk_regular", "cheftalk_jain", "tcb"]);
			expect(messMealStatusEnum.enumValues).toEqual(["active", "superseded", "deleted"]);
			expect(messAnnouncementTypeEnum.enumValues).toEqual([
				"location_split",
				"timing_adjustment",
				"dish_update",
				"meal_swap",
			]);
		});
	});

	describe("mess_inbox Table Schema", () => {
		it("should define table name, column attributes, and payload check", () => {
			const config = getTableConfig(messInbox);
			expect(config.name).toBe("mess_inbox");

			const columns = getTableColumns(messInbox);
			expect(columns.id.primary).toBe(true);
			expect(columns.sender.notNull).toBe(true);
			expect(columns.sentAt.notNull).toBe(true);
			expect(columns.receivedAt.notNull).toBe(true);
			expect(columns.processedAt.notNull).toBe(false);
			expect(columns.editedAt.notNull).toBe(false);
			expect(columns.deletedAt.notNull).toBe(false);
			expect(columns.status.notNull).toBe(true);
			expect(columns.status.default).toBe("queued");
			expect(columns.attemptCount.notNull).toBe(true);
			expect(columns.attemptCount.default).toBe(0);
			expect(columns.messageType.notNull).toBe(true);
			expect(columns.textBody.notNull).toBe(false);
			expect(columns.mediaBuffer.notNull).toBe(false);
			expect(columns.mediaMimeType.notNull).toBe(false);

			const checkNames = config.checks.map((chk) => chk.name);
			expect(checkNames).toContain("chk_mess_inbox_payload");

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("idx_mess_inbox_queue");
		});
	});

	describe("mess_audits Table Schema", () => {
		it("should define table name, columns, and exclude physical cost_inr column", () => {
			const config = getTableConfig(messAudits);
			expect(config.name).toBe("mess_audits");

			const columns = getTableColumns(messAudits);
			expect(columns.id.primary).toBe(true);
			expect(columns.messageId.notNull).toBe(true);
			expect(columns.outcome.notNull).toBe(true);
			expect(columns.classification.notNull).toBe(false);
			expect(columns.terminalPhase.notNull).toBe(true);
			expect(columns.inputText.notNull).toBe(false);
			expect(columns.startedAt.notNull).toBe(true);
			expect(columns.processedAt.notNull).toBe(true);
			expect(columns.totalDurationMs.notNull).toBe(true);
			expect(columns.totalCostUsd.notNull).toBe(true);
			expect(columns.errorMessage.notNull).toBe(false);

			// Strict requirement: cost_usd only, no physical cost_inr column
			expect((columns as Record<string, unknown>).costInr).toBeUndefined();
			expect((columns as Record<string, unknown>).cost_inr).toBeUndefined();

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("idx_mess_audits_message_id");
			expect(indexNames).toContain("idx_mess_audits_processed_at");
		});
	});

	describe("prompt_versions Table Schema", () => {
		it("should define table name, columns, unique constraints, and checks", () => {
			const config = getTableConfig(promptVersions);
			expect(config.name).toBe("prompt_versions");

			const columns = getTableColumns(promptVersions);
			expect(columns.id.primary).toBe(true);
			expect(columns.subsystem.notNull).toBe(true);
			expect(columns.name.notNull).toBe(true);
			expect(columns.version.notNull).toBe(true);
			expect(columns.sha256.notNull).toBe(true);
			expect(columns.content.notNull).toBe(true);
			expect(columns.changelog.notNull).toBe(true);
			expect(columns.createdAt.notNull).toBe(true);

			const checkNames = config.checks.map((chk) => chk.name);
			expect(checkNames).toContain("chk_prompt_version_positive");
			expect(checkNames).toContain("chk_prompt_changelog_not_empty");

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("idx_prompt_versions_lookup");

			const uniqueConstraintNames = config.uniqueConstraints.map((uc) => uc.name);
			expect(uniqueConstraintNames).toContain("uq_prompt_subsystem_name_version");
			expect(uniqueConstraintNames).toContain("uq_prompt_subsystem_name_hash");
		});
	});

	describe("mess_audit_steps Table Schema", () => {
		it("should define table name, token accounting, generated columns, and foreign keys", () => {
			const config = getTableConfig(messAuditSteps);
			expect(config.name).toBe("mess_audit_steps");

			const columns = getTableColumns(messAuditSteps);
			expect(columns.id.primary).toBe(true);
			expect(columns.auditId.notNull).toBe(true);
			expect(columns.stepNumber.notNull).toBe(true);
			expect(columns.stepName.notNull).toBe(true);
			expect(columns.promptVersionId.notNull).toBe(true);
			expect(columns.model.notNull).toBe(true);
			expect(columns.startedAt.notNull).toBe(true);
			expect(columns.finishedAt.notNull).toBe(true);
			expect(columns.durationMs).toBeDefined();
			expect(columns.cachedPromptTokens.notNull).toBe(true);
			expect(columns.uncachedPromptTokens.notNull).toBe(true);
			expect(columns.reasoningTokens.notNull).toBe(true);
			expect(columns.outputTokens.notNull).toBe(true);
			expect(columns.totalTokens).toBeDefined();
			expect(columns.costUsd.notNull).toBe(true);
			expect(columns.finishReason.notNull).toBe(true);
			expect(columns.responseContent.notNull).toBe(true);
			expect(columns.reasoningContent.notNull).toBe(false);

			const uniqueConstraintNames = config.uniqueConstraints.map((uc) => uc.name);
			expect(uniqueConstraintNames).toContain("uq_mess_audit_step");

			const checkNames = config.checks.map((chk) => chk.name);
			expect(checkNames).toContain("chk_step_dates");

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("idx_mess_audit_steps_audit_id");
			expect(indexNames).toContain("idx_mess_audit_steps_prompt_version");
		});
	});

	describe("mess_meals Table Schema", () => {
		it("should define table name, column attributes, partial unique index, and lifecycle check", () => {
			const config = getTableConfig(messMeals);
			expect(config.name).toBe("mess_meals");

			const columns = getTableColumns(messMeals);
			expect(columns.id.primary).toBe(true);
			expect(columns.messageId.notNull).toBe(true);
			expect(columns.mealDate.notNull).toBe(true);
			expect(columns.mealDate.getSQLType()).toBe("date");
			expect(columns.mealSlot.notNull).toBe(true);
			expect(columns.vendor.notNull).toBe(true);
			expect(columns.items.notNull).toBe(true);
			expect(columns.status.notNull).toBe(true);
			expect(columns.status.default).toBe("active");
			expect(columns.ingestedAt.notNull).toBe(true);
			expect(columns.retiredAt.notNull).toBe(false);
			expect(columns.supersededBy.notNull).toBe(false);

			const checkNames = config.checks.map((chk) => chk.name);
			expect(checkNames).toContain("chk_mess_meals_items_non_empty");
			expect(checkNames).toContain("chk_mess_meals_lifecycle");

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("uq_mess_meals_active_slot");
			expect(indexNames).toContain("idx_mess_meals_message_id");
			expect(indexNames).toContain("idx_mess_meals_superseded_by");
			expect(indexNames).toContain("idx_mess_meals_active_lookup");

			const activeSlotIdx = config.indexes.find(
				(idx) => idx.config.name === "uq_mess_meals_active_slot",
			);
			expect(activeSlotIdx?.config.unique).toBe(true);
		});
	});

	describe("mess_announcements Table Schema", () => {
		it("should define table name, columns, indexes, and object check", () => {
			const config = getTableConfig(messAnnouncements);
			expect(config.name).toBe("mess_announcements");

			const columns = getTableColumns(messAnnouncements);
			expect(columns.id.primary).toBe(true);
			expect(columns.messageId.notNull).toBe(true);
			expect(columns.mealDate.notNull).toBe(true);
			expect(columns.mealDate.getSQLType()).toBe("date");
			expect(columns.mealSlot.notNull).toBe(true);
			expect(columns.vendor.notNull).toBe(false);
			expect(columns.announcementType.notNull).toBe(true);
			expect(columns.details.notNull).toBe(true);
			expect(columns.ingestedAt.notNull).toBe(true);
			expect(columns.deletedAt.notNull).toBe(false);

			const checkNames = config.checks.map((chk) => chk.name);
			expect(checkNames).toContain("chk_announcements_dates");
			expect(checkNames).toContain("chk_announcements_details_object");

			const indexNames = config.indexes.map((idx) => idx.config.name);
			expect(indexNames).toContain("idx_mess_announcements_active_lookup");
			expect(indexNames).toContain("idx_mess_announcements_message_id");
		});
	});
});
