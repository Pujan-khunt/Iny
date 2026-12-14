/**
 * Background polling worker claiming FIFO `mess_inbox` jobs and executing `IngestMessMessage`
 * with a per-job deadline `AbortController` and graceful shutdown draining.
 */
import type { MessInboxJob } from "../../../core/entities/MessInboxJob";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { MessInboxPort } from "../../../core/ports/MessInboxPort";
import type { IngestMessMessage } from "../../../core/use-cases/IngestMessMessage";

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_WORKER_ID = "worker-1";
const DEFAULT_DEADLINE_MS = 420_000;

type WorkerState = "idle" | "running" | "stopping" | "stopped";

/** Dependencies and runtime tuning options for `FoodIngestionWorker`. */
export interface FoodIngestionWorkerOptions {
	readonly inbox: MessInboxPort;
	readonly ingestMessMessage: IngestMessMessage;
	readonly logger: LoggerPort;
	readonly pollIntervalMs?: number;
	readonly workerId?: string;
	readonly deadlineMs?: number;
}

export class FoodIngestionWorker {
	private readonly inbox: MessInboxPort;
	private readonly ingestMessMessage: IngestMessMessage;
	private readonly logger: LoggerPort;
	private readonly pollIntervalMs: number;
	private readonly workerId: string;
	private readonly deadlineMs: number;

	private state: WorkerState = "idle";
	private timer?: ReturnType<typeof setTimeout>;
	private active?: Promise<void>;
	private stopPromise?: Promise<void>;

	constructor(options: FoodIngestionWorkerOptions) {
		this.inbox = options.inbox;
		this.ingestMessMessage = options.ingestMessMessage;
		this.logger = options.logger;
		this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
		this.workerId = options.workerId ?? DEFAULT_WORKER_ID;
		this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
	}

	/** Starts the polling loop once. Duplicate or post-stop calls have no effect. */
	start(): void {
		if (this.state !== "idle") return;
		this.state = "running";
		this.logger.info("Food ingestion worker started", { workerId: this.workerId });
		this.schedule();
	}

	/** Stops polling, clears pending timers, and awaits any in-flight execution. */
	stop(): Promise<void> {
		if (this.state === "idle" || this.state === "stopped") {
			this.state = "stopped";
			return Promise.resolve();
		}
		if (this.stopPromise) {
			return this.stopPromise;
		}

		this.state = "stopping";
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.stopPromise = this.drain();
		return this.stopPromise;
	}

	private async drain(): Promise<void> {
		this.logger.info("Food ingestion worker stopping", { workerId: this.workerId });
		await this.active;
		this.state = "stopped";
		this.logger.info("Food ingestion worker stopped", { workerId: this.workerId });
	}

	private schedule(): void {
		if (this.state !== "running") return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.active = this.run().finally(() => {
				this.active = undefined;
			});
		}, this.pollIntervalMs);
	}

	private async run(): Promise<void> {
		if (this.state !== "running") return;
		let jobId: string | undefined;
		try {
			const job = await this.inbox.claimNextJob();
			if (job) {
				jobId = job.id;
				await this.processJob(job);
			}
		} catch (error) {
			this.logger.error("Food ingestion worker execution failed", {
				error,
				workerId: this.workerId,
				...(jobId !== undefined ? { jobId } : {}),
			});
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
