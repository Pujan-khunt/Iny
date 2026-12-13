import { describe, it, expect } from "vitest";
import { translateAndThrowDeepseekError } from "../../../../src/adapters/outbound/llm/DeepseekErrorTranslator";
import {
	LLMAuthenticationError,
	LLMError,
	LLMInsufficientBalanceError,
	LLMRateLimitError,
	LLMServerOverloadedError,
} from "../../../../src/core/errors/LLMErrors";

function captureThrown(fn: () => never): unknown {
	try {
		fn();
	} catch (err) {
		return err;
	}
	throw new Error("Expected function to throw");
}

describe("DeepseekErrorTranslator", () => {
	const mappedStatusCases = [
		{ status: 401, expectedClass: LLMAuthenticationError, message: "Unauthorized" },
		{ status: 402, expectedClass: LLMInsufficientBalanceError, message: "No credits" },
		{ status: 429, expectedClass: LLMRateLimitError, message: "Too many requests" },
		{ status: 503, expectedClass: LLMServerOverloadedError, message: "Overloaded" },
	] as const;

	it.each(mappedStatusCases)(
		"translates HTTP $status to $expectedClass.name while preserving metadata and cause",
		({ status, expectedClass, message }) => {
			const raw = { status, code: "err_code", message };
			const thrown = captureThrown(() => translateAndThrowDeepseekError(raw));

			expect(thrown).toBeInstanceOf(expectedClass);
			const err = thrown as LLMError;
			expect(err.message).toBe(message);
			expect(err.status).toBe(status);
			expect(err.code).toBe("err_code");
			expect(err.cause).toBe(raw);
		},
	);

	const fallbackCases = [
		{ label: "HTTP 400", raw: { status: 400, message: "Bad request" }, expectedStatus: 400 },
		{ label: "HTTP 422", raw: { status: 422, message: "Unprocessable" }, expectedStatus: 422 },
		{ label: "HTTP 500", raw: { status: 500, message: "Server err" }, expectedStatus: 500 },
		{ label: "HTTP 502", raw: { status: 502, message: "Bad Gateway" }, expectedStatus: 502 },
		{
			label: "generic Error",
			raw: new Error("Unknown network glitch"),
			expectedStatus: undefined,
		},
	] as const;

	it.each(fallbackCases)(
		"translates $label to base LLMError (not a subclass)",
		({ raw, expectedStatus }) => {
			const thrown = captureThrown(() => translateAndThrowDeepseekError(raw));

			expect(thrown).toBeInstanceOf(LLMError);
			expect((thrown as Error).constructor).toBe(LLMError);
			expect((thrown as LLMError).status).toBe(expectedStatus);
			expect((thrown as LLMError).cause).toBe(raw);
		},
	);

	it("normalizes null code, non-numeric status, blank message, and primitive throws", () => {
		const sdkLike = { status: "503", code: null, message: "   " };
		const fromSdkLike = captureThrown(() => translateAndThrowDeepseekError(sdkLike)) as LLMError;
		expect(fromSdkLike.constructor).toBe(LLMError);
		expect(fromSdkLike.status).toBeUndefined();
		expect(fromSdkLike.code).toBeUndefined();
		expect(fromSdkLike.message).toBe("Error occurred while communicating with LLM provider");
		expect(fromSdkLike.cause).toBe(sdkLike);

		const fromPrimitive = captureThrown(() =>
			translateAndThrowDeepseekError("raw failure"),
		) as LLMError;
		expect(fromPrimitive.constructor).toBe(LLMError);
		expect(fromPrimitive.message).toBe("Error occurred while communicating with LLM provider");
		expect(fromPrimitive.cause).toBe("raw failure");
	});

	it("rethrows an existing LLMError instance without wrapping", () => {
		const existing = new LLMError("Custom error");
		const thrown = captureThrown(() => translateAndThrowDeepseekError(existing));
		expect(thrown).toBe(existing);
	});
});
