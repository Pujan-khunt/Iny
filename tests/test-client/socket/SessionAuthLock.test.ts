import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionAuthLock } from "../../../src/test-client/socket/SessionAuthLock";

describe("SessionAuthLock", () => {
	let tempAuthDir: string;

	beforeEach(() => {
		tempAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-auth-lock-"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(tempAuthDir, { recursive: true, force: true });
	});

	it("acquires, stays idempotent for same instance, and releases the lockfile", () => {
		const lock = new SessionAuthLock(tempAuthDir);
		const lockPath = path.join(tempAuthDir, ".session.lock");

		expect(lock.acquire()).toEqual({ acquired: true });
		expect(lock.acquire()).toEqual({ acquired: true });
		expect(fs.existsSync(lockPath)).toBe(true);

		const parsed = JSON.parse(fs.readFileSync(lockPath, "utf-8")) as {
			pid: number;
			startedAt: string;
		};
		expect(parsed.pid).toBe(process.pid);
		expect(typeof parsed.startedAt).toBe("string");

		lock.release();
		expect(fs.existsSync(lockPath)).toBe(false);
	});

	it("blocks a second lock instance while active and ignores non-owner release()", () => {
		const owner = new SessionAuthLock(tempAuthDir);
		const contender = new SessionAuthLock(tempAuthDir);
		const lockPath = path.join(tempAuthDir, ".session.lock");

		expect(owner.acquire()).toEqual({ acquired: true });
		expect(contender.acquire()).toEqual({ acquired: false, ownerPid: process.pid });

		// Contender release must never unlink owner's lockfile
		contender.release();
		expect(fs.existsSync(lockPath)).toBe(true);

		owner.release();
		expect(contender.acquire()).toEqual({ acquired: true });
		contender.release();
	});

	it("treats EPERM process probe as an active owner", () => {
		const lockPath = path.join(tempAuthDir, ".session.lock");
		fs.writeFileSync(lockPath, JSON.stringify({ pid: 424242 }));

		vi.spyOn(process, "kill").mockImplementation(() => {
			const err = new Error("operation not permitted") as NodeJS.ErrnoException;
			err.code = "EPERM";
			throw err;
		});

		const contender = new SessionAuthLock(tempAuthDir);
		expect(contender.acquire()).toEqual({ acquired: false, ownerPid: 424242 });
		expect(fs.existsSync(lockPath)).toBe(true);
	});

	it("reclaims stale dead-PID and corrupt lockfiles", () => {
		const lockPath = path.join(tempAuthDir, ".session.lock");
		fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999 }));

		vi.spyOn(process, "kill").mockImplementation(() => {
			const err = new Error("no such process") as NodeJS.ErrnoException;
			err.code = "ESRCH";
			throw err;
		});

		const lockA = new SessionAuthLock(tempAuthDir);
		expect(lockA.acquire()).toEqual({ acquired: true });
		lockA.release();

		fs.writeFileSync(lockPath, "{corrupt-json");
		const lockB = new SessionAuthLock(tempAuthDir);
		expect(lockB.acquire()).toEqual({ acquired: true });
		lockB.release();
	});
});
