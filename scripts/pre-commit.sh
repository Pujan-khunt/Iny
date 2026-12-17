#!/usr/bin/env bash
# Pre-commit hook: verifies Prettier formatting on all staged files and ESLint on staged TypeScript files.
set -euo pipefail

mapfile -d '' -t STAGED_FILES < <(git diff --cached --name-only -z --diff-filter=d)

if [ "${#STAGED_FILES[@]}" -eq 0 ]; then
	exit 0
fi

echo "Running pre-commit formatting check on staged files..."
npx prettier --check --ignore-unknown "${STAGED_FILES[@]}"

STAGED_TS_FILES=()
for file in "${STAGED_FILES[@]}"; do
	if [[ "$file" == *.ts ]]; then
		STAGED_TS_FILES+=("$file")
	fi
done

if [ "${#STAGED_TS_FILES[@]}" -eq 0 ]; then
	exit 0
fi

echo "Running pre-commit lint check on staged TypeScript files..."
npx eslint --no-warn-ignored "${STAGED_TS_FILES[@]}"
