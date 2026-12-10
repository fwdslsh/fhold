import {
	closeSync,
	constants,
	lstatSync,
	mkdirSync,
	linkSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeSync
} from 'node:fs';
import { join } from 'node:path';

export type StackLock = { path: string };

function holderIsAlive(path: string): boolean {
	try {
		const pid = Number.parseInt(readFileSync(path, 'utf8').split(/\r?\n/, 1)[0] ?? '', 10);
		if (!Number.isInteger(pid) || pid <= 0) return true;
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}

function create(path: string): boolean {
	try {
		const descriptor = openSync(
			path,
			constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
			0o600
		);
		try {
			writeSync(descriptor, `${process.pid}\n${Date.now()}\n`);
		} finally {
			closeSync(descriptor);
		}
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
		throw error;
	}
}

export function acquireStackLock(dataDir: string): StackLock | null {
	const existing = lstatSync(dataDir, { throwIfNoEntry: false });
	if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('Refusing unsafe lifecycle lock directory');
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, '.lifecycle.lock');
	if (create(path)) return { path };
	if (holderIsAlive(path)) return null;
	// Lifecycle lock files are generated coordination state, never user data.
	// Move the stale file aside atomically, then verify what was moved: another
	// process may have taken it over first, and its live lock must be restored.
	const stale = `${path}.${process.pid}.stale`;
	try {
		renameSync(path, stale);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		return create(path) ? { path } : null;
	}
	if (holderIsAlive(stale)) {
		try {
			linkSync(stale, path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		} finally {
			rmSync(stale, { force: true });
		}
		return null;
	}
	rmSync(stale, { force: true });
	return create(path) ? { path } : null;
}

export function releaseStackLock(lock: StackLock | null): void {
	if (lock) rmSync(lock.path, { force: true });
}

/** Run one lifecycle operation under the per-home lock, releasing it when done. */
export function withStackLock<T>(dataDir: string, fn: (lock: StackLock) => T): T {
	const lock = acquireStackLock(dataDir);
	if (!lock) throw new Error('lifecycle_in_progress: Another stack operation is running.');
	let pending = false;
	try {
		const result = fn(lock);
		if (result instanceof Promise) {
			pending = true;
			return result.finally(() => releaseStackLock(lock)) as T;
		}
		return result;
	} finally {
		if (!pending) releaseStackLock(lock);
	}
}
