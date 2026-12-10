import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireStackLock, releaseStackLock, withStackLock } from './lock.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const DEAD_PID = 2147483646;

test('a stale holder is replaced by a new lock', () => {
	const dataDir = mkdtempSync(join(tmpdir(), 'fhold-lock-test-')); roots.push(dataDir);
	const path = join(dataDir, '.lifecycle.lock');
	writeFileSync(path, `${DEAD_PID}\n0\n`);
	const kill = spyOn(process, 'kill').mockImplementation(((pid: number) => {
		if (pid === DEAD_PID) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
		return true;
	}) as typeof process.kill);
	try {
		const lock = acquireStackLock(dataDir);
		expect(lock).not.toBeNull();
		expect(readFileSync(path, 'utf8').split('\n')[0]).toBe(String(process.pid));
		releaseStackLock(lock);
	} finally { kill.mockRestore(); }
});

test('stale-holder takeover never removes a lock another process took over first', () => {
	const dataDir = mkdtempSync(join(tmpdir(), 'fhold-lock-test-')); roots.push(dataDir);
	const path = join(dataDir, '.lifecycle.lock');
	const otherPid = process.ppid;
	writeFileSync(path, `${DEAD_PID}\n0\n`);
	const kill = spyOn(process, 'kill').mockImplementation(((pid: number) => {
		if (pid !== DEAD_PID) return true;
		// Between this process's stale check and its takeover, another process
		// replaces the stale lock with its own live one.
		rmSync(path);
		writeFileSync(path, `${otherPid}\n1\n`);
		throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
	}) as typeof process.kill);
	try {
		expect(acquireStackLock(dataDir)).toBeNull();
	} finally { kill.mockRestore(); }
	expect(readFileSync(path, 'utf8')).toBe(`${otherPid}\n1\n`);
	expect(readdirSync(dataDir)).toEqual(['.lifecycle.lock']);
	expect(existsSync(`${path}.${process.pid}.stale`)).toBe(false);
});

test('withStackLock releases after sync and async work and refuses a held lock', async () => {
	const dataDir = mkdtempSync(join(tmpdir(), 'fhold-lock-test-')); roots.push(dataDir);
	const path = join(dataDir, '.lifecycle.lock');
	expect(withStackLock(dataDir, () => existsSync(path))).toBe(true);
	expect(existsSync(path)).toBe(false);
	await expect(withStackLock(dataDir, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
	expect(existsSync(path)).toBe(false);
	const held = acquireStackLock(dataDir);
	try {
		expect(() => withStackLock(dataDir, () => 1)).toThrow('lifecycle_in_progress: Another stack operation is running.');
	} finally { releaseStackLock(held); }
});
