# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Mess Ingestion Pipeline Services & `MessAdmissionCommitterPort`

- **Eliminate `src/core/services/PipelineContext.ts` entirely (agreed Option B):** Replace the mutable 11-field `PipelineContext` blackboard with typed stage-to-stage inputs and return values orchestrated by `IngestMessMessage`:
  - `ModalityPreparer.prepare(job, signal) -> PreparedMedia` (`{ textBody, rasterizedPages, extractedPdfText }`)
  - `Pass0.classify(job, media, accumulator, signal) -> MessClassification`
  - `Pass1.extract(job, media, classification, accumulator, signal) -> ExtractedPayload` (discriminated union `{ kind: "menu"; data: Pass1MenuExtractionOutput } | { kind: "announcement"; data: Pass1AnnouncementItem[] }`, eliminating the `{ announcements: [...] }` wrapper)
  - `Pass2.verify(job, media, extracted, accumulator, signal) -> VerificationResult` (`{ status, summary, discrepancies }`)
  - `Pass3.repair(job, media, extracted, verification, accumulator, signal) -> ExtractedPayload`
  - `Pass4.validate(sentAt, payload) -> ExtractedPayload`
  - `MessAdmissionCommitterPort` accepts explicit typed commit/failure DTOs instead of `PipelineContext`, which also resolves the current `src/core/ports/ -> src/core/services/` layering inversion.
- **Remove pass-through re-export in `MessPipelinePass2Verify.ts`:** Line 14 re-exports `VerificationStatus` and `Pass2Discrepancy` from `PipelineContext`; once `Pass2` owns `VerificationResult`, define those types cleanly at their owning boundary.
- **Replace manual LLM JSON parsing and unsafe `as` casts with Zod:** `zod` is permitted in `src/core/` as the sole schema-validation exception (see `AGENTS.md`), so Pass 0–4 can replace manual JSON checks and unsafe `as` casts with Zod schemas.

## DialogueTurn Persistence & Memory

- **Unify `userId` type:** `Message.userId` is canonical numeric `number`, while `DialogueTurn.userId` is still `string` (`dialogue_turns.user_id` is `varchar(128)` in `src/adapters/outbound/dialogue-turn-repository/postgres/schema.ts`, forcing `String(message.userId)` casts in `HandleIncomingUserMessage`). Migrate `dialogue_turns.user_id` and `DialogueTurn.userId` to `number`.
- **Audit persisted assistant/tool message fields:** At runtime, only `UserMessage` reads `id`, `userId`, and `timestamp` (and `ToolResultMessage.name` is not sent to OpenAI); verify whether those fields on assistant/tool messages are genuinely needed in `dialogue_turns.messages` JSONB or can be trimmed.

## MessCardRenderer

- **Deduplicate date formatting:** `src/adapters/outbound/mess/formatting/MessCardRenderer.ts` contains a near-duplicate `formatDateIST` beside `Temporal.formatNaturalDate`. Consolidate to one canonical formatter.

## LLM Outbound Adapter

- **Audit `DeepseekRequestMapper` timestamp prefixing:** Verify whether prefixing only historical user messages with `[Sent: ...]` (leaving the latest user message unprefixed because `[Current Time (IST): ...]` is in the system prompt) is still the clearest design, and review `DeepseekToolCallParser` / `DeepseekAdapter` helpers.
