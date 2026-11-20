import type { MessInboxPort } from "../../../core/ports/MessInboxPort";
import type { IngestMessMessage } from "../../../core/use-cases/IngestMessMessage";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { MessInboxJob } from "../../../core/entities/MessInboxJob";

export interface ActiveJobEntry {
	abortController: AbortController;
	stage?: string;
}

/**
 * Background worker that continuously polls the mess inbox and executes
 * the ingestion pipeline with isolation and graceful cancellation.
 */
export class FoodIngestionWorker {
	private started = false;
	private stopped = false;
	private timer?: ReturnType<typeof setTimeout>;
	private active?: Promise<void>;

	/**
	 * Receives inbox port, ingestion use case, logger, optional active jobs registry,
	 * poll interval, worker identifier, and execution deadline.
	 */
	constructor(
		private readonly inbox: MessInboxPort,
		private readonly ingestMessMessage: IngestMessMessage,
		private readonly logger: LoggerPort,
		private readonly activeJobs?: Map<string, { abortController: AbortController; stage?: string }>,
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
			const job = await this.inbox.claimNextJob(this.workerId);
			if (job) {
				await this.processJob(job);
			}
		} catch (error) {
			this.logger.error("Food ingestion worker execution failed", error);
		} finally {
			this.schedule();
		}
	}

	private async processJob(job: MessInboxJob): Promise<void> {
		const controller = new AbortController();
		const deadline = setTimeout(() => controller.abort(), this.deadlineMs);
		this.activeJobs?.set(job.messageId, { abortController: controller });

		try {
			await this.ingestMessMessage.execute(job, controller.signal);
		} catch (error) {
			if (controller.signal.aborted) {
				this.logger.info("Food ingestion worker job aborted; yielding cleanly", {
					messageId: job.messageId,
				});
				return;
			}
			throw error;
		} finally {
			clearTimeout(deadline);
			this.activeJobs?.delete(job.messageId);
		}
	}
}
