import { describe, expect, it } from "vitest";
import { LLMAuthenticationError, LLMError } from "../../../src/core/errors/LLMErrors";

describe("LLMErrors", () => {
	it("attaches status, code, and cause when provided", () => {
		const rootCause = new Error("socket reset");
		const error = new LLMError("Request failed", {
			status: 502,
			code: "bad_gateway",
			cause: rootCause,
		});

		expect(error.name).toBe("LLMError");
		expect(error.status).toBe(502);
		expect(error.code).toBe("bad_gateway");
		expect(error.cause).toBe(rootCause);
	});

	const omitCauseCases = [
		{ label: "options omitted", options: undefined },
		{ label: "options without cause", options: { status: 401, code: "invalid_key" } },
		{ label: "options with undefined cause", options: { status: 401, cause: undefined } },
	];
	it.each(omitCauseCases)("omits the cause property when $label", ({ options }) => {
		const error = new LLMError("Failure", options);

		expect("cause" in error).toBe(false);
	});

	it("sets name from the concrete subclass constructor", () => {
		const error = new LLMAuthenticationError("Invalid API key", { status: 401 });

		expect(error.name).toBe("LLMAuthenticationError");
		expect(error.status).toBe(401);
	});
});
