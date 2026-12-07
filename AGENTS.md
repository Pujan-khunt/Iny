# Iny Agent Guidelines

## 1. Working Mode & Source of Truth

- `src/` is the current source of truth. Do not rely on deleted or archived specs as authority.
- Follow `.agents/refactor-playbook.md` for how we collaborate and evaluate code quality: work interactively one block at a time, question the design before polishing, and verify the human owner understands every line.
- Do not introduce heavyweight spec/plan ceremonies or launch autonomous multi-file coding subagents unless explicitly asked.

## 2. Architectural Boundaries

- **Domain Core (`src/core/`)**: Pure TypeScript with zero I/O or infrastructure dependencies; `zod` is the sole permitted runtime library for schema validation.
- **Adapters (`src/adapters/`)**: Inbound drivers in `src/adapters/inbound/`, outbound port implementations in `src/adapters/outbound/`.
- **Tools (`src/tools/`)**: Depend only on `src/core/ports/` and `BaseTool`.
- **Composition Root (`src/index.ts`)**: Wire runtime adapters and dependencies cleanly without `any` shortcuts.

## 3. Git & Commits

- Never commit changes without explicit user approval.
- Use Conventional Commits (`<type>[scope]: <imperative lowercase subject without trailing dot>`) with a body explaining _why_ and contrasting previous behavior, wrapped at 72 characters.
