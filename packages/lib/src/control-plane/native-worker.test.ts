import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeWorker } from './native-worker.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('the one SQLite snapshot copies committed WAL rows privately and refuses links', async () => {
	const root = mkdtempSync(join(tmpdir(), 'fhold-native-worker-test-')); roots.push(root);
	const source = join(root, 'opencode.db');
	const db = new Database(source);
	db.run('PRAGMA journal_mode=WAL');
	db.run('CREATE TABLE session (id TEXT PRIMARY KEY)');
	db.run("INSERT INTO session VALUES ('kept')");
	symlinkSync(source, join(root, 'linked.db'));
	try {
		await nativeWorker(async ({ snapshot }) => {
			snapshot(source, join(root, 'copy.sqlite'));
			expect(() => snapshot(join(root, 'linked.db'), join(root, 'linked.sqlite'))).toThrow('regular file');
		});
	} finally { db.close(); }
	expect(statSync(join(root, 'copy.sqlite')).mode & 0o777).toBe(0o600);
	const copy = new Database(join(root, 'copy.sqlite'), { readonly: true });
	try { expect(copy.query('SELECT id FROM session').all()).toEqual([{ id: 'kept' }]); }
	finally { copy.close(); }
});
