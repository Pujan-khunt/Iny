import js from "@eslint/js";
import tseslint from "typescript-eslint";
import importPlugin from "eslint-plugin-import";

export default tseslint.config(
	{
		ignores: [
			"dist/**",
			"node_modules/**",
			"coverage/**",
			".worktrees/**",
			".superpowers/**",
			"drizzle/**",
		],
	},
	js.configs.recommended,
	...tseslint.configs.recommended,
	{
		files: [
			"src/**/*.ts",
			"tests/**/*.ts",
			".agents/plugins/iny-whatsapp-tester/src/**/*.ts",
			"drizzle.config.ts",
		],
		plugins: {
			import: importPlugin,
		},
		rules: {
			"@typescript-eslint/no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
			],
			"@typescript-eslint/no-explicit-any": "warn",
			"import/no-cycle": ["error", { maxDepth: Infinity }],
			"no-restricted-syntax": [
				"error",
				{
					selector: "ImportDeclaration[source.value=/\\.js$/]",
					message: "Do not include .js extension in TypeScript imports.",
				},
				{
					selector: "ImportDeclaration[source.value=/\\.ts$/]",
					message: "Do not include .ts extension in TypeScript imports.",
				},
			],
		},
	},
	{
		files: ["tests/**/*.ts", ".agents/plugins/iny-whatsapp-tester/src/**/*.ts"],
		rules: {
			"@typescript-eslint/no-explicit-any": "off",
		},
	},
);
