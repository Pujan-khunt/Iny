# Iny Interactive Refactoring Playbook

This living document captures the universal principles guiding our manual refactoring of Iny. We update it as we uncover new lessons across subsystems so these standards persist across context compactions.

## 1. First-Principles, Block-by-Block Collaboration

- Work one subsystem and one small block at a time.
- Before walking through any file's lines or blocks, first explain what the file does, why it exists separately, its boundaries, and its end-to-end control/data flow (producers, propagation, and consumers) from first principles and fundamentals.
- Explain both how the higher-level module behaves as a single unit and how each line works from first principles, assuming zero hidden prerequisite magic.
- Once code shapes, helper names, and comments are agreed upon in chat, implement that exact design without silently compressing or deviating from it.
- **Discuss → finalize → apply → next block (no silent helpers):** Discuss proposed edits and any new helper or utility files (along with their alternatives) before creating them; once a block is finalized, apply the edit immediately so it can be inspected live before moving on.
- **Pause for review after every applied block:** After applying agreed changes and verifying them, report only what was changed and verified—do not jump ahead to the next file or group until the human owner has reviewed the changes and explicitly says to proceed.

## 2. Question the Design & Require Evidence

- Step back before refining syntax and ask whether the underlying data model, boundary, or abstraction itself is flawed.
- **Audit for split-brain & overlapping abstractions first:** Before polishing individual files, check across ports, schemas, and sibling modules for contradictory or duplicate abstractions and collapse to a single model.
- **Run an adversarial verification pass even when a design looks finished:** Before locking a schema, port, or flow that already feels clean, cross-check every field against the whole codebase, stress-test edge cases, and verify third-party library or protocol behavior directly before writing defensive code.
- **Fresh-eyes final review (merit over sunk cost):** After finishing a subsystem refactor, re-audit every file, line, name, comment, and test from scratch—ignoring earlier decisions—so every choice stands purely on merit.
- **Strict YAGNI grounded in evidence:** Keep only fields, methods, and defensive helpers justified by a real caller or empirically verified edge case today.
- Breaking changes are welcome when they replace awkward legacy workarounds with a cleaner representation.
- Delete dead code, obsolete configuration, and unnecessary pass-through wrapper files that only forward callbacks or erase types.
- **Evidence over cargo-culting:** Never preserve unproven workarounds without concrete measurement or documented evidence; inspect `git log` instead of rationalizing suspicious code.

## 3. Built-ins Before Custom Code

- Always check language standard libraries and installed packages for battle-tested built-in primitives before writing custom helpers.
- Write custom code only when built-ins cannot cleanly express the required behavior.

## 4. Architecture, Boundaries & Runtime Discipline

- **Keep runtime lifecycle methods off core domain ports:** Boot, teardown, sync, and flush methods (such as `flush()`, `syncFromDisk()`, `start()`, `stop()`) belong on concrete adapters and are wired into `ApplicationLifecycle` by the composition root (`src/index.ts`), never leaked onto core domain ports.
- **Keep port signatures library-agnostic:** Never bend a core port's method signature around a specific library's quirks (such as Pino's `err` key serializer); keep the port uniform and translate library conventions inside the adapter.
- **Ports abstract external I/O boundaries only:** An outbound port in `src/core/ports/` must abstract real external I/O (databases, APIs, transports, subprocesses)—never pure in-memory policy or wrappers over another port. Keep domain policy in `src/core/`.
- **Subsystem decoupling:** A subsystem must depend only on its own abstraction, never on the concrete details or domain knowledge of sibling subsystems.
- **Keep constructors inert:** Constructors should only wire dependencies in memory; start live I/O, network sockets, and background loops explicitly in lifecycle methods.
- **Logging ownership:** Each layer logs only the facts it owns (e.g., lifecycle logs boot/shutdown transitions and failures; subsystems log their own domain metrics) to avoid duplicate logs and tight coupling.
- **Return `null` for expected "not found" states; reserve `throw` for unexpected failures:** Lookup and targeted-update ports should return `T | null` when no record matches so TypeScript forces callers to handle missing states explicitly instead of hiding them behind untyped `try/catch` blocks.
- **Introduce domain error classes only when core branches on failure kinds:** Keep transient recovery (retries, reconnects) inside adapters and let opaque crashes bubble up; define domain error subclasses only when core makes different operational or product decisions based on _which_ failure occurred.
- **Define shared cross-cutting types once:** Export shared infrastructure or contract types from a single canonical module (e.g., `Database`) instead of repeating generic boilerplate or `any` unions across adapters.
- **Model mutually exclusive states as discriminated unions, not nullable bags:** Whenever fields only apply to specific variants (e.g., `Message` roles, `ToolCallRequest` valid/malformed, `MessInboxJob` text/media), use a discriminated union so TypeScript makes impossible states unrepresentable instead of forcing callers to guard nullable fields.
- **Match determinism to actual callers:** Inspect all callers before accepting locale-dependent or non-deterministic behavior (such as `toLocaleString`); user-facing outputs (e.g., WhatsApp cards) must be 100% deterministic, while locale formatting is acceptable only for internal prose (e.g., LLM prompt grounding) with a "why" comment.
- **Split ports by caller capability, not by backing provider:** When one provider serves distinct use cases (e.g., conversational chat vs structured JSON extraction), split it into separate focused ports (`ChatLLMPort`, `JsonLLMPort`) instead of one bloated interface with optional fields or generic wrappers.
- **Never let `src/core/ports/` import from `src/core/services/`:** Ports may only import from `src/core/entities/` or sibling ports. Pass plain domain DTOs across ports (e.g., `MessIngestionOutcome`), never internal service blackboards like `PipelineContext`.
- **Pass explicit stage-to-stage DTOs instead of mutable blackboards:** Multi-stage pipelines (e.g., `IngestMessMessage`) should orchestrate narrow, immutable stage outputs (`PreparedMedia` → `MessClassification` → `ExtractedPayload` → `VerificationResult` → `ValidatedPayload`) rather than mutating a shared context bag, keeping impossible states unrepresentable.
- **Validate untrusted LLM JSON at pass boundaries with Zod, and gate domain invariants deterministically:** Parse LLM JSON responses with Zod schemas carrying field-path diagnostics (`parseLlmJson`) and isolate prompt wire envelopes (e.g., `{ announcements }` in `toWireExtraction`) at the serialization boundary, while enforcing strict cross-field and temporal invariants in a pure deterministic gate.
- **Keep data structured until the adapter boundary:** Pass typed objects/records through core ports and serialize to wire strings (e.g., `JSON.stringify`, IST timestamps) at the adapter boundary instead of concatenating prompt strings early in core.
- **Prefer composition over inheritance for contract interfaces:** Compose metadata sub-objects (e.g., `Tool` composing `readonly definition: ToolDefinition`) instead of extending them.
- **Make always-wired dependencies mandatory:** Don't mark a dependency optional (e.g., `LoggerPort` in `InMemoryToolRegistry`) if it's always provided; making it required eliminates defensive `?.` clutter.
- **Resolve optional config fields to required internal fields with defaults:** Keep constructor config options optional for caller ergonomics, but assign concrete defaults in the constructor so internal class fields stay non-optional (e.g., `ttlMs: number` defaulted to `DEFAULT_TTL_MS`) and methods avoid unnecessary `undefined` branching.
- **Canonicalize at the entry boundary once:** Normalize transport identifiers and enforce payload invariants (e.g., stripping WhatsApp device suffixes in `WhatsAppMessageNormalizer`, guaranteeing non-null `text` on `WhatsAppTextContent`) at the entry boundary so downstream adapters don't repeat defensive normalization or `??` fallbacks.
- **Stage cache mutations after transaction commit:** When syncing or writing to both PostgreSQL and an in-memory cache (e.g., `PostgresPromptRegistryAdapter.syncFromDisk`), update the cache only after the database transaction commits so mid-batch rollbacks never leave stale entries in memory.
- **Keep operational scripts narrowly coupled to required env vars:** Standalone developer/operator scripts (`scripts/*`) should validate only the environment variables they actually need instead of pulling in full runtime `loadConfig()`, and must never commit hardcoded operational secrets or invite codes.
- **Preserve wrapper ordering when composing global process hooks:** When combining global console redirection with log filters (e.g., redirecting `console.log`/`console.info` to `stderr` for MCP stdio framing alongside `suppressLibsignalLogs()`), apply the transport redirect first so the suppression wrapper sits on top instead of being overwritten.

## 5. Readability, Naming & Documentation

- **Strict naming consistency:** Maintain uniform naming conventions across boolean flags, types, state variables, function verb prefixes, and equivalent parameter names across sibling functions (e.g., `get*` for canonical values vs `format*` for human-readable output—never break a module's convention for a one-off exception).
- **Prefer literal, self-describing names over abstract jargon:** Choose names that literally state what an operation does (e.g., `findOrCreateUser` over `resolveAndEnrollUser`) so readers understand the behavior without opening the implementation.
- **Extract repeated logic uniformly; eliminate unnecessary single-use helpers:** When a check, guard, or transformation repeats across multiple sites, extract a single shared helper and use it everywhere consistently. Inline single-use helpers that only add indirection; keep a single-use helper only when it isolates a self-contained sub-problem that keeps the caller readable.
- **Hoist fixed lookup tables to module-top `readonly` constants:** Declare static arrays and maps at the top of the file as `readonly` instead of scattering mutable mid-file constants or re-allocating them per call.
- Prefer named `function` declarations, explicit `if`/`else` control flow, and explicit comparisons over terse arrow chains, nested ternaries, or truthiness shortcuts.
- Prefer plain, self-explanatory predicates over cryptic regular expressions when both achieve the same validation.
- **Top-of-file purpose headers (Single Source of Truth):** Give refactored modules a concise 3–6 line header explaining their purpose and boundary, and avoid maintaining duplicate per-file markdown catalogs that rot out of sync. Omit top-of-file headers on single-interface port files where the interface JSDoc is already self-sufficient.
- **Months-later forgettability benchmark:** If a behavior, pattern, or indirect test assertion is subtle or hidden enough that you would forget how or why it works months later, either simplify it or document it explicitly.
- Write "why" comments explaining non-obvious invariants, domain standards, and library quirks behind the current implementation—never post-mortems of bugs already fixed, removed capabilities, or alternatives you chose not to write (this applies to top-of-file headers and JSDoc too).
- **Document non-obvious asymmetries:** Whenever sibling fields or operations are handled asymmetrically (e.g., validating bounds on year while only padding month/day because the runtime already guarantees their ranges), add a 1-line "why" comment explaining why the asymmetry is intentional.
- Keep parsing and transformation functions pure without hidden side effects; carry full diagnostic context in returned values or thrown errors.
- Treat file and function lengths as smell indicators, never as excuses to squeeze comments, break agreed formatting, or invent pass-through wrappers.
- **Plain interfaces + unexported base over type-level helpers:** For discriminated unions with shared fields (`NewMessJob`, `MessIngestionOutcome`), use plain `interface` declarations extending an unexported base interface rather than generic `Variant<K, T>` meta-types.
- **Uniform `readonly`, crisp 1-line JSDoc, and no 1-to-1 type aliases on ports:** Mark all port DTO fields and arrays `readonly`, drop `@param`/`@returns` boilerplate that merely restates TypeScript types, and avoid redundant 1-to-1 aliases (`SaveDialogueTurnParams = NewDialogueTurn`).

## 6. Testing Iny's Own Behavior

- **Test Iny's logic, not third-party libraries or database defaults:** Never write tests just to verify that installed dependencies (such as Zod, Drizzle, or Node built-ins) or database defaults (such as `DEFAULT now()` or identity sequences) behave as documented. If a test appears to check a built-in only because it guards against a specific runtime quirk (e.g., `Date.UTC` mapping years `0–99` to `1900–1999`), add a 1-line comment stating the quirk.
- **Test behavior and contracts, not brittle prose copy:** Assert routing, validation rules, schema structure, and domain invariants rather than locking exact prompt or tool-description wording.
- **Prefer real boundaries over brittle fakes for integration adapters:** When testing persistence or external-boundary adapters, run against an isolated real boundary (such as a dedicated `*_test` PostgreSQL database) rather than incomplete in-memory emulators (like `pg-mem`).
- Focus unit tests strictly on our own custom parsing, validation predicates, cross-field rules, state transitions, and regression-prone edge cases so tests prove Iny behaves the way we understand it to behave.
- **Cover every branch of our logic:** Ensure tests exercise every branch, line, and function we wrote (for example, both sides of an `||` condition). Treat coverage as a missing-branch detector in our own `src/` code, never as a reason to pad tests with built-in or empty-subclass checks.
- **Use co-located table-driven tests (`it.each`) for repetitive cases:** When testing multiple input/output or rejection variations against the same behavior, define the test-case array directly above its `it.each(...)` call (instead of separating table and assertion) so data and assertions stay readable together.
- **Keep test I/O isolated and deterministic:** Write filesystem test fixtures inside `os.tmpdir()` (cleaned up in `afterEach`) rather than `process.cwd()`, and synchronize async streams via explicit lifecycle hooks (such as `await logger.flush()`) instead of `setTimeout` sleeps.
- **Test protocol servers over real in-memory SDK transports:** Connect protocol clients over built-in in-memory transports (e.g., MCP SDK `Client` + `InMemoryTransport.createLinkedPair()`) so schemas, wire framing, and error envelopes are exercised end-to-end instead of adding test-only bypass methods or private-field reach-ins.

## 7. Pre-Decided Scope & Comprehension Gate

- Agree on the exact inventory of source and test files in scope before starting a refactor.
- A refactor is done only when three gates pass: the human owner can explain and modify every line by hand, code quality is clean, and mechanical checks (`vitest`, `eslint`, `prettier`, `tsc`) are green.
- **Targeted checks per block, full `npm run check:all` at the end:** Run Prettier + targeted Vitest files (and `tsc --noEmit` when types change) after each small block instead of running the full suite on untouched files every turn; reserve `npm run check:all` for the final subsystem gate.
- **Full subsystem inventory + hostile audit before committing:** Before committing a completed subsystem, list every file in scope (modified or not) for the owner's final read-through, run an independent line-by-line audit for bugs/bloat/inconsistencies, and commit in small, logical Conventional Commits.

## 8. Prompt Design & Production Trace Grounding

- **Ground prompt edits in real production traces and raw source data:** Inspect actual `reasoning_content`, dialogue logs, and real inbound messages (e.g., WhatsApp group exports) before editing prompts so every rule fixes an observed failure mode or wasted reasoning loop rather than a hypothetical one.
- **Never bend prompts to paper over architectural flaws:** Fix the code instead of explaining internal quirks in the prompt (e.g., pass `sentAt` in IST from `Temporal` instead of asking the LLM to convert UTC; fix `ConversationContextLoader` in code rather than warning the LLM about pruned tool history).
- **Single ownership between system prompt and tool descriptions:** Keep persona, formatting, cross-tool rules, and small static domain facts (`About Iny`) in the system prompt; keep per-tool parameter rules in each tool's Zod schema descriptions without duplicating them.
- **Protect Markdown prompts from formatter mangling and AI tells:** Prettier rewrites unquoted `*bold*` to `_bold_`, so quote literal WhatsApp syntax tokens in inline backticks (`` `*bold*` ``); avoid em dashes in bot output and prompts.
- **Immutable prompt versioning:** Never edit a prompt version already committed or synced to prod (SHA-256 history); bump to `v<N+1>.md` for synced prompts, and refine uncommitted new versions in place during review.
