import { describe, it, expect, vi, beforeEach } from "vitest";
import { HandleInboundMessNotice } from "../../../src/core/use-cases/HandleInboundMessNotice";
import type { MessInboxPort, EnqueueMessJobParams } from "../../../src/core/ports/MessInboxPort";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";

describe("HandleInboundMessNotice", () => {
	let inbox: MessInboxPort;
	let logger: LoggerPort;
	let handler: HandleInboundMessNotice;

	const samplePayload: EnqueueMessJobParams = {
		messageId: "msg-123",
		senderJid: "sender@s.whatsapp.net",
		messageType: "text",
		textBody: "Today's lunch menu",
		sentAt: new Date("2026-11-20T12:00:00Z"),
	};

	beforeEach(() => {
		inbox = {
			claimNextJob: vi.fn(),
			enqueueJob: vi.fn().mockResolvedValue("job-1"),
			recoverStaleProcessingJobs: vi.fn().mockResolvedValue({ requeued: 0, failed: 0 }),
		};
		logger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};

		handler = new HandleInboundMessNotice(inbox, logger);
	});

	it("enqueues new job, logs, and returns messageId on onNewMessage", async () => {
		const result = await handler.onNewMessage(samplePayload);

		expect(inbox.enqueueJob).toHaveBeenCalledWith(samplePayload);
		expect(logger.info).toHaveBeenCalledWith(
			expect.stringContaining("Enqueuing new mess job"),
			expect.objectContaining({ messageId: "msg-123" }),
		);
		expect(result).toBe("msg-123");
	});
});
