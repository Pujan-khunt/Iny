/**
 * Exclusive atomic PID lockfile manager preventing concurrent `test-client` processes from
 * opening competing Baileys sockets against the same `authDir`.
 */

import fs from "node:fs";
import path from "node:path";

interface LockPayload {
	readonly pid?: unknown;
}

type LockAcquireResult =
	{ readonly acquired: true } | { readonly acquired: false; readonly ownerPid: number | null };

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException | undefined)?.code;
		return code === "EPERM";
	}
}

/** Manages an exclusive `.session.lock` file inside `authDir` scoped to the current process. */
export class SessionAuthLock {
	private readonly lockPath: string;
	private acquired = false;

	constructor(private readonly authDir: string) {
		this.lockPath = path.join(authDir, ".session.lock");
	}

	/** Acquires the lock atomically, reclaiming stale or corrupt locks from dead processes. */
	public acquire(): LockAcquireResult {
		if (this.acquired) {
			return { acquired: true };
		}

		fs.mkdirSync(this.authDir, { recursive: true });
		if (this.tryCreateLock()) {
			return { acquired: true };
		}

		const ownerPid = this.readOwnerPid();
		if (ownerPid !== null && isProcessAlive(ownerPid)) {
			return { acquired: false, ownerPid };
		}

		fs.rmSync(this.lockPath, { force: true });
		if (this.tryCreateLock()) {
			return { acquired: true };
		}

		return { acquired: false, ownerPid: this.readOwnerPid() };
	}

	/** Releases the lockfile only when held by this instance. */
	public release(): void {
		if (!this.acquired) {
			return;
		}
		this.acquired = false;
		fs.rmSync(this.lockPath, { force: true });
	}

	private tryCreateLock(): boolean {
		try {
			const fd = fs.openSync(this.lockPath, "wx");
			try {
				const payload = JSON.stringify({
					pid: process.pid,
					startedAt: new Date().toISOString(),
				});
				fs.writeFileSync(fd, payload, "utf-8");
			} finally {
				fs.closeSync(fd);
			}
			this.acquired = true;
			return true;
		} catch (err: unknown) {
			const code = (err as NodeJS.ErrnoException | undefined)?.code;
			if (code === "EEXIST") {
				return false;
			}
			throw err;
		}
	}

	private readOwnerPid(): number | null {
		try {
			const raw = fs.readFileSync(this.lockPath, "utf-8");
			const parsed = JSON.parse(raw) as LockPayload;
			if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
				return parsed.pid;
			}
		} catch {
			// Treat corrupt, empty, or vanishing lockfiles as having no live owner.
		}
		return null;
	}
}
