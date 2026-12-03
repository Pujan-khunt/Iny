# Iny Interactive Refactoring Playbook

This living document captures the universal principles guiding our manual refactoring of Iny. We update it as we uncover new lessons across subsystems so these standards persist across context compactions.

## 1. First-Principles, Block-by-Block Collaboration

- Work one subsystem and one small block at a time.
- Before walking through any file's lines or blocks, first explain what the file does, why it exists separately, and its boundaries from first principles.
- Explain both how the higher-level module behaves as a single unit and how each line works from first principles, assuming zero hidden prerequisite magic.
- Once code shapes, helper names, and comments are agreed upon in chat, implement that exact design without silently compressing or deviating from it.
- **Discuss → finalize → apply → next block (no silent helpers):** Discuss proposed edits and any new helper or utility files (along with their alternatives) before creating them; once a block is finalized, apply the edit immediately so it can be inspected live before moving on.

## 2. Question the Design & Require Evidence

- Step back before refining syntax and ask whether the underlying data model, boundary, or abstraction itself is flawed.
- **Audit for split-brain & overlapping abstractions first:** Before polishing individual files, check across ports, schemas, and sibling modules for contradictory or duplicate abstractions and collapse to a single model.
- **Run an adversarial verification pass even when a design looks finished:** Before locking a schema, port, or flow that already feels clean, cross-check every field against the whole codebase, stress-test edge cases, and verify third-party library or protocol behavior directly before writing defensive code.
- **Strict YAGNI grounded in evidence:** Keep only fields, methods, and defensive helpers justified by a real caller or empirically verified edge case today.
- Breaking changes are welcome when they replace awkward legacy workarounds with a cleaner representation.
- Delete dead code, obsolete configuration, and unnecessary pass-through wrapper files that only forward callbacks or erase types.
- **Evidence over cargo-culting:** Never preserve unproven workarounds without concrete measurement or documented evidence; inspect `git log` instead of rationalizing suspicious code.

## 3. Built-ins Before Custom Code

- Always check language standard libraries and installed packages for battle-tested built-in primitives before writing custom helpers.
- Write custom code only when built-ins cannot cleanly express the required behavior.

## 4. Architecture, Boundaries & Runtime Discipline

- **Subsystem decoupling:** A subsystem must depend only on its own abstraction, never on the concrete details or domain knowledge of sibling subsystems.
- **Keep constructors inert:** Constructors should only wire dependencies in memory; start live I/O, network sockets, and background loops explicitly in lifecycle methods.
- **Logging ownership:** Each layer logs only the facts it owns (e.g., lifecycle logs boot/shutdown transitions and failures; subsystems log their own domain metrics) to avoid duplicate logs and tight coupling.
- **Return `null` for expected "not found" states; reserve `throw` for unexpected failures:** Lookup and targeted-update ports should return `T | null` when no record matches so TypeScript forces callers to handle missing states explicitly instead of hiding them behind untyped `try/catch` blocks.
- **Define shared cross-cutting types once:** Export shared infrastructure or contract types from a single canonical module (e.g., `Database`) instead of repeating generic boilerplate or `any` unions across adapters.

## 5. Readability, Naming & Documentation

- **Strict naming consistency:** Maintain uniform naming conventions across boolean flags, types, state variables, and methods (never mix styles like `started` alongside `isShuttingDown`).
- **Prefer literal, self-describing names over abstract jargon:** Choose names that literally state what an operation does (e.g., `findOrCreateUser` over `resolveAndEnrollUser`) so readers understand the behavior without opening the implementation.
- Prefer named `function` declarations, explicit `if`/`else` control flow, and explicit comparisons over terse arrow chains, nested ternaries, or truthiness shortcuts.
- Prefer plain, self-explanatory predicates over cryptic regular expressions when both achieve the same validation.
- **Top-of-file purpose headers (Single Source of Truth):** Give each refactored file a concise 3–6 line header explaining its purpose and boundary, and avoid maintaining duplicate per-file markdown catalogs that rot out of sync.
- **Months-later forgettability benchmark:** If a behavior, pattern, or indirect test assertion is subtle or hidden enough that you would forget how or why it works months later, either simplify it or document it explicitly.
- Write "why" comments explaining non-obvious invariants, domain standards, and library quirks so a reader months later understands the reasoning immediately.
- Keep parsing and transformation functions pure without hidden side effects; carry full diagnostic context in returned values or thrown errors.
- Treat file and function lengths as smell indicators, never as excuses to squeeze comments, break agreed formatting, or invent pass-through wrappers.

## 6. Testing Iny's Own Behavior

- **Test Iny's logic, not third-party libraries or database defaults:** Never write tests just to verify that installed dependencies (such as Zod, Drizzle, or Node built-ins) or database defaults (such as `DEFAULT now()` or identity sequences) behave as documented.
- **Prefer real boundaries over brittle fakes for integration adapters:** When testing persistence or external-boundary adapters, run against an isolated real boundary (such as a dedicated `*_test` PostgreSQL database) rather than incomplete in-memory emulators (like `pg-mem`).
- Focus unit tests strictly on our own custom parsing, validation predicates, cross-field rules, state transitions, and regression-prone edge cases so tests prove Iny behaves the way we understand it to behave.
- **Cover every branch of our logic:** Ensure tests exercise every branch, line, and function we wrote (for example, both sides of an `||` condition).
- **Use co-located table-driven tests (`it.each`) for repetitive cases:** When testing multiple input/output or rejection variations against the same behavior, define the test-case array directly above its `it.each(...)` call (instead of separating table and assertion) so data and assertions stay readable together.

## 7. Pre-Decided Scope & Comprehension Gate

- Agree on the exact inventory of source and test files in scope before starting a refactor.
- A refactor is done only when three gates pass: the human owner can explain and modify every line by hand, code quality is clean, and mechanical checks (`vitest`, `eslint`, `prettier`, `tsc`) are green.
