# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Mess Ingestion Pipeline Services

- **Eliminate `src/core/services/PipelineContext.ts` entirely (agreed Option B):** Replace the mutable 11-field `PipelineContext` blackboard with typed stage-to-stage inputs and return values orchestrated by `IngestMessMessage`:
  - `ModalityPreparer.prepare(job, signal) -> PreparedMedia` (`{ textBody, rasterizedPages, extractedPdfText }`)
  - `Pass0.classify(job, media, accumulator, signal) -> MessClassification`
  - `Pass1.extract(job, media, classification, accumulator, signal) -> ExtractedPayload` (discriminated union `{ kind: "menu"; data: Pass1MenuExtractionOutput } | { kind: "announcement"; data: Pass1AnnouncementItem[] }`, eliminating the `{ announcements: [...] }` wrapper)
  - `Pass2.verify(job, media, extracted, accumulator, signal) -> VerificationResult` (`{ status, summary, discrepancies }`)
  - `Pass3.repair(job, media, extracted, verification, accumulator, signal) -> ExtractedPayload`
  - `Pass4.validate(sentAt, payload) -> ExtractedPayload`
  - _(Note: `MessIngestionRepositoryPort.recordOutcome(outcome)` already uses explicit typed discriminated-union DTOs with zero `PipelineContext` coupling.)_
- **Remove pass-through re-export in `MessPipelinePass2Verify.ts`:** Line 14 re-exports `VerificationStatus` and `Pass2Discrepancy` from `PipelineContext`; once `Pass2` owns `VerificationResult`, define those types cleanly at their owning boundary.
- **Replace manual LLM JSON parsing and unsafe `as` casts with Zod:** `zod` is permitted in `src/core/` as the sole schema-validation exception (see `AGENTS.md`), so Pass 0–4 can replace manual JSON checks and unsafe `as` casts with Zod schemas.
- **Remove dead `weekStartDate`/`weekEndDate` menu extraction fields:** `extract_menu.v4.md` no longer asks for `weekStartDate`/`weekEndDate` since nothing stores or reads them; remove the dead optional fields from `Pass1MenuExtractionOutput` in `src/core/services/PipelineContext.ts` and their normalization lines in `src/core/services/MessPipelineHelpers.ts`.

## Prompt Registry Outbound Adapter (`src/adapters/outbound/prompt-registry/`)

- **Remove unused `registerPrompt` write path:** Prompt registration uses `syncFromDisk()` on boot; remove `registerPrompt` and `findExistingPrompt` in `PostgresPromptRegistryAdapter` and `promptSyncHelper` once their tests are updated or retired.

## DialogueTurn Persistence & Memory

- **Audit persisted assistant/tool message fields:** At runtime, only `UserMessage` reads `id`, `userId`, and `timestamp` (and `ToolResultMessage.name` is not sent to OpenAI); verify whether those fields on assistant/tool messages are genuinely needed in `dialogue_turns.messages` JSONB or can be trimmed.
- **Evaluate `ConversationContextLoader` tool-call pruning:** Production reasoning traces showed the LLM repeatedly worrying that past menu cards without tool-call records were fabricated; evaluate keeping tool-call records or a cleaner representation during the Core Services pass.

## MessCardRenderer

- **Simplify and modularize card rendering:** Review `src/tools/MessCardRenderer.ts` in the Tools subsystem pass to simplify its helpers and improve readability (date formatting deduplication with `Temporal.formatNaturalDate` is already complete).

## LLM Outbound Adapter (`src/adapters/outbound/llm/`)

- **Audit `DeepseekLLMAdapter` helpers and mappers:** When refactoring the Outbound Adapters subsystem, audit `DeepseekRequestMapper` (including `[Sent: ...]` timestamp prefixing on historical user messages vs `[Current Time (IST): ...]` in the system prompt), `DeepseekResponseParser`, `DeepseekStructuredHelper` (prod reasoning traces showed confusion when `{"type":"json_object"}` phrasing appeared in response format instructions), `DeepseekToolCallParser`, `DeepseekToolMapper`, and `DeepseekErrorTranslator`.
