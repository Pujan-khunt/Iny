/**
 * Background polling worker claiming FIFO mess_inbox jobs and running IngestMessMessage
 * with a per-job deadline AbortController and graceful shutdown draining.
 */
import type { MessInboxJob } from "../../../core/entities/MessInboxJob";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { MessInboxPort } from "../../../core/ports/MessInboxPort";
import type { IngestMessMessage } from "../../../core/use-cases/IngestMessMessage";

export class FoodIngestionWorker {
	private started = false;
	private stopped = false;
	private timer?: ReturnType<typeof setTimeout>;
	private active?: Promise<void>;

	/**
	 * Receives inbox port, ingestion use case, logger, poll interval, worker ID, and deadline.
	 */
	constructor(
		private readonly inbox: MessInboxPort,
		private readonly ingestMessMessage: IngestMessMessage,
		private readonly logger: LoggerPort,
		private readonly pollIntervalMs = 1_000,
		private readonly workerId = "worker-1",
		private readonly deadlineMs = 420_000,
	) {}

	/**
	 * Starts the polling loop once. Duplicate or post-stop calls have no effect.
	 */
	start(): void {
		if (this.started || this.stopped) return;
		this.started = true;
		this.logger.info("Food ingestion worker started", { workerId: this.workerId });
		this.schedule();
	}

	/**
	 * Stops polling, clears scheduled timers, and awaits in-flight execution.
	 */
	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.timer);
		this.logger.info("Food ingestion worker stopping", { workerId: this.workerId });
		await this.active;
		this.logger.info("Food ingestion worker stopped", { workerId: this.workerId });
	}

	private schedule(): void {
		if (this.stopped) return;
		this.timer = setTimeout(() => {
			this.active = this.run();
		}, this.pollIntervalMs);
	}

	private async run(): Promise<void> {
		if (this.stopped) return;
		try {
			const job = await this.inbox.claimNextJob();
			if (job) {
				await this.processJob(job);
			}
		} catch (error) {
			this.logger.error("Food ingestion worker execution failed", { error });
		} finally {
			this.schedule();
		}
	}

	private async processJob(job: MessInboxJob): Promise<void> {
		const controller = new AbortController();
		const deadline = setTimeout(
			() => controller.abort(new Error(`Food ingestion deadline (${this.deadlineMs}ms) exceeded`)),
			this.deadlineMs,
		);

		try {
			await this.ingestMessMessage.execute(job, controller.signal);
		} finally {
			clearTimeout(deadline);
		}
	}
}
