// ESLint flat config: recommended rules for JavaScript, TypeScript and Vue. Prettier owns
// formatting, so no stylistic rules are enabled here.
import js from "@eslint/js";
import pluginVue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
	{
		ignores: [
			"**/dist/**",
			"**/node_modules/**",
			"**/test-results/**",
			"coverage/**",
			"LICENSES.json",
		],
	},
	js.configs.recommended,
	...tseslint.configs.recommended,
	...pluginVue.configs["flat/recommended"],
	{
		files: ["**/*.vue"],
		languageOptions: { parserOptions: { parser: tseslint.parser } },
	},
	{
		files: ["**/*.cjs"],
		languageOptions: { sourceType: "commonjs" },
		rules: { "@typescript-eslint/no-require-imports": "off" },
	},
	{
		// Checks that need types, on source files only: promises that are dropped or misused,
		// switches that miss a case, and casts that change nothing. `require-await` is left out:
		// an async method that implements a promise-returning interface needs no await.
		files: ["{apps,packages,plugins}/*/src/**/*.ts"],
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
		rules: {
			"@typescript-eslint/await-thenable": "error",
			"@typescript-eslint/no-floating-promises": "error",
			"@typescript-eslint/no-misused-promises": [
				"error",
				{ checksVoidReturn: { arguments: false, attributes: false } },
			],
			"@typescript-eslint/return-await": ["error", "in-try-catch"],
			"@typescript-eslint/no-unnecessary-type-assertion": "error",
			"@typescript-eslint/switch-exhaustiveness-check": [
				"error",
				{ considerDefaultExhaustiveForUnions: true },
			],
		},
	},
	{
		languageOptions: {
			globals: { ...globals.browser, ...globals.node, Temporal: "readonly" },
		},
		rules: {
			// Formatting is Prettier's job.
			"vue/max-attributes-per-line": "off",
			"vue/singleline-html-element-content-newline": "off",
			"vue/multiline-html-element-content-newline": "off",
			"vue/html-indent": "off",
			"vue/html-self-closing": "off",
			"vue/html-closing-bracket-newline": "off",
			"vue/first-attribute-linebreak": "off",
			"vue/attributes-order": "off",
			// Optional props are typed as optional in TypeScript; a default is not needed.
			"vue/require-default-prop": "off",
			// Allowed where a narrow interface must accept untyped JSON or library objects.
			"@typescript-eslint/no-explicit-any": "warn",
			"@typescript-eslint/no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
			],
		},
	},
);
