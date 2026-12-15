import { describe, expect, test, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { constants } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import {
	mkdtemp,
	mkdir,
	writeFile,
	readFile,
	rm,
	symlink,
	chmod,
	stat,
	readdir,
	rename,
	copyFile
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { createServer } from 'node:net';
// Image-baked ESM runtime is also exercised directly by Bun fixtures.
import { createEngine, DEFAULT_LIMITS } from '../containers/assistant/recovery/engine.mjs';
import { createDirectoryStore } from '../containers/assistant/recovery/directory-store.mjs';
import { readMountInfo } from '../containers/assistant/recovery/mounts.mjs';
import {
	normalizeSelection,
	readSelection,
	createCatalog
} from '../containers/assistant/recovery/catalog.mjs';
import {
	parseBlobDestination,
	createBlobStore
} from '../containers/assistant/recovery/blob-store.mjs';

async function fixture() {
	const dir = await mkdtemp('/tmp/fhold-recovery-test-');
	const roots = Object.fromEntries(
		['home', 'stash', 'work', 'akmData', 'akmConfig'].map((key) => [
			key,
			path.join(dir, 'live', key)
		])
	);
	await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
	const versions = {
		image: 'synthetic',
		opencode: '1.18.34',
		akm: '0.9.24',
		codex: '0.160.0',
		claude: '2.1.289'
	};
	const config = {
		url: pathToFileURL(path.join(dir, 'backup')).href,
		instanceId: 'fixture-instance',
		versions,
		privateDir: path.join(roots.home, '.fhold-recovery')
	};
	const options = { roots, bunPath: process.execPath };
	return { dir, roots, config, options, engine: () => createEngine(config, options) };
}

async function savedManifest(f: Awaited<ReturnType<typeof fixture>>) {
	const head = await createDirectoryStore(f.config.url).readDescriptor();
	if (!head) throw new Error('fixture has no recovery descriptor');
	const manifest = JSON.parse(
		await readFile(path.join(f.dir, 'backup/manifests', head.value.generation), 'utf8')
	);
	return { head, manifest };
}

describe('offline directory ownership', () => {
	const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
	const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
	async function setup() {
		const f = await fixture();
		const store = createDirectoryStore(f.config.url);
		const owner = path.join(store.root, 'owner');
		const nonce = path.join(owner, 'nonce');
		const guard = path.join(store.root, 'descriptor-mutation');
		const descriptor = path.join(store.root, 'descriptor.json');
		await f.engine().initialize();
		const inspect = () => f.engine().ownership();
		const repair = (observation: string, owner?: string) =>
			f.engine().ownership({ confirmedStopped: true, observation, owner });
		return { ...f, store, owner, nonce, guard, descriptor, inspect, repair };
	}

	test('repairs interrupted acquire, claim, release and mutation without changing accepted bytes', async () => {
		const f = await setup();
		try {
			const note = path.join(f.roots.work, 'note');
			await writeFile(note, 'accepted');
			const engine = f.engine();
			await engine.acquireRestore();
			await engine.checkpoint();
			await engine.release();
			const accepted = await readFile(f.descriptor);
			const clean = await f.inspect();
			expect(clean.state).toBe('clear');
			expect(clean.descriptorOwner).toBeTruthy();
			expect(clean.generation).toBeTruthy();
			await expect(f.repair(clean.observation)).rejects.toThrow('refused');
			for (const [state, nonce, mutation] of [
				['empty-owner', null, false],
				['empty-nonce', '', false],
				['unclaimed-nonce', first, false],
				['unclaimed-nonce', first, true],
				['matching-owner', clean.descriptorOwner, true],
				['matching-owner', clean.descriptorOwner, false],
				['empty-owner', null, true],
				['mutation-only', null, true]
			] as const) {
				if (state !== 'mutation-only') await mkdir(f.owner);
				if (nonce !== null) await writeFile(f.nonce, nonce);
				if (mutation) await mkdir(f.guard);
				const status = await f.inspect();
				expect(status.state).toBe(state);
				expect(status.mutation).toBe(mutation ? 'present' : 'absent');
				expect(status.ownerNonce).toBe(nonce || null);
				expect(await f.inspect()).toEqual(status);
				if (nonce) await expect(f.repair(status.observation)).rejects.toThrow('refused');
				expect(await f.repair(status.observation, nonce || undefined)).toEqual(clean);
				expect(await readFile(f.descriptor)).toEqual(accepted);
			}
			await rm(path.join(f.dir, 'live'), { recursive: true });
			const restored = f.engine();
			await restored.acquireRestore();
			expect(await readFile(note, 'utf8')).toBe('accepted');
			await restored.release();
		} finally {
			await rm(f.dir, { recursive: true });
		}
	});

	test('requires a fresh observation after record replacement and interrupted repair', async () => {
		const f = await setup();
		try {
			await mkdir(f.owner);
			await writeFile(f.nonce, first);
			await mkdir(f.guard);
			const before = await f.inspect();
			await rename(f.guard, path.join(f.dir, 'old-guard'));
			await mkdir(f.guard);
			await expect(f.repair(before.observation, first)).rejects.toThrow('refused');
			const acquired = await f.inspect();
			await writeFile(f.nonce, second);
			await expect(f.repair(acquired.observation, second)).rejects.toThrow('refused');
			const updated = await f.inspect();
			const head = await f.store.readDescriptor();
			await writeFile(f.descriptor, JSON.stringify({ ...head.value, epoch: 1 }));
			await expect(f.repair(updated.observation, second)).rejects.toThrow('refused');
			expect(await readFile(f.nonce, 'utf8')).toBe(second);
			const matched = await f.inspect();
			await rm(f.nonce);
			await expect(f.repair(matched.observation, second)).rejects.toThrow('refused');
			expect((await f.repair((await f.inspect()).observation)).state).toBe('clear');
		} finally {
			await rm(f.dir, { recursive: true });
		}
	});

	test('rechecks the nonce under the mutation guard', async () => {
		const f = await setup();
		await mkdir(f.owner);
		await writeFile(f.nonce, first);
		const before = await f.inspect();
		const create = fsPromises.mkdir;
		const race = spyOn(fsPromises, 'mkdir').mockImplementation(async (...args) => {
			const result = await create(...args);
			if (args[0] === f.guard) await writeFile(f.nonce, second);
			return result;
		});
		try {
			await expect(f.repair(before.observation, first)).rejects.toThrow('refused');
			expect(await readFile(f.nonce, 'utf8')).toBe(second);
		} finally {
			race.mockRestore();
			await rm(f.dir, { recursive: true });
		}
	});

	test('leaves malformed, linked and unexpected ownership records alone', async () => {
		const f = await setup();
		try {
			const outside = path.join(f.dir, 'operator');
			await writeFile(outside, first);
			await mkdir(f.guard);
			await mkdir(f.owner);
			const refuse = async () => {
				const status = await f.inspect();
				expect(status.state).toBe('ambiguous');
				expect(status.observation).toBeUndefined();
				await expect(f.repair(status.observation)).rejects.toThrow('refused');
			};
			for (const file of [
				path.join(f.guard, 'unrelated'),
				path.join(f.owner, 'unexpected'),
				f.nonce
			]) {
				await writeFile(file, 'partial');
				await refuse();
				expect(await readFile(file, 'utf8')).toBe('partial');
				await rm(file);
			}
			for (const link of [fsPromises.link, symlink]) {
				await link(outside, f.nonce);
				await refuse();
				await rm(f.nonce);
			}
			const duplicate = path.join(f.dir, 'linked-descriptor');
			await fsPromises.link(f.descriptor, duplicate);
			await refuse();
			await rm(duplicate);
			await fsPromises.rmdir(f.guard);
			await symlink(f.owner, f.guard);
			await refuse();
			await rm(f.guard);
			await fsPromises.rmdir(f.owner);
			await symlink(f.dir, f.owner);
			await refuse();
			expect(await readFile(outside, 'utf8')).toBe(first);
		} finally {
			await rm(f.dir, { recursive: true });
		}
	});

	test('private image commands require confirmation, identity, observation and exact nonce', async () => {
		const f = await setup();
		const run = (args: string[], instance = f.config.instanceId, url = f.config.url) =>
			spawnSync(
				process.execPath,
				['--no-env-file', path.resolve('containers/assistant/fhold-recovery.mjs'), ...args],
				{
					encoding: 'utf8',
					env: {
						PATH: process.env.PATH,
						FH_RECOVERY_URL: url,
						FH_INSTANCE_ID: instance,
						FH_RECOVERY_STATE_DIR: f.config.privateDir
					}
				}
			);
		try {
			await mkdir(f.owner);
			await writeFile(f.nonce, first);
			const inspect = ['inspect', '--ownership'];
			const report = run(inspect);
			expect(report.status).toBe(0);
			const status = JSON.parse(report.stdout);
			expect(status.ownerNonce).toBe(first);
			const args = ['repair', '--confirm-stopped', '--observed', status.observation];
			const exact = [...args, '--owner', first];
			for (const failed of [
				run(inspect, f.config.instanceId, 'azblob://example/container'),
				run(exact, 'other-instance'),
				run(['repair', ...exact.slice(2)]),
				run(args),
				run([...args, '--owner', second])
			]) {
				expect(failed.status).toBe(1);
				expect(failed.stdout).toBe('');
				expect(failed.stderr).not.toContain(first);
			}
			expect(await readFile(f.nonce, 'utf8')).toBe(first);
			const cleared = run(exact);
			expect(cleared.status).toBe(0);
			expect(JSON.parse(cleared.stdout).state).toBe('clear');
			expect(run(exact).status).toBe(1);
		} finally {
			await rm(f.dir, { recursive: true });
		}
	});
});

describe('native transient process state recovery boundary', () => {
	const uuid = '12345678-1234-1234-1234-123456789abc';
	const locks = [
		['home', '.claude/bridge-spawn/session-fixture/append-system-prompt.txt'],
		['home', '.claude/backups/.claude.json.backup.1793143699072'],
		['akmData', 'index.rebuild.lock'],
		['akmData', 'index.db.write.lock'],
		['akmData', 'akm.lock.lck'],
		['akmData', `index.rebuild.lock.tmp-123-${uuid}`],
		['akmData', `akm.lock.lck.stale-123-${uuid}`],
		['akmData', 'state/locks/bundle/improve.lock'],
		['akmData', 'state/locks/scheduler.lock'],
		['akmData', 'secret-locks/secret.lock'],
		['akmData', 'extract-locks/extract-session.lock'],
		['akmData', 'workflow-run-locks/run.lock'],
		['akmConfig', 'config.json.lck'],
		['akmConfig', `config.json.lck.tmp-123-${uuid}`]
	];
	const durable = [
		['home', '.local/share/keyrings/login.keyring'],
		['home', '.local/share/keyrings/default'],
		['home', '.claude.json'],
		['home', '.claude/projects/fixture/session.jsonl'],
		['home', '.claude/.credentials.json'],
		['home', '.claude/bridge-spawn-notes/append-system-prompt.txt'],
		['home', '.claude/backups/.claude.json.corrupted.1793143699072'],
		['home', '.claude/backups/.claude.json.backup.manual'],
		['home', '.claude/backups/.claude.json.backup.1793143699072.notes'],
		['home', '.claude/backups/operator-note'],
		['home', '.claude/backups/subdir/.claude.json.backup.1793143699072'],
		['akmData', 'akm.lock'],
		['akmData', 'index.rebuild.lock.notes'],
		['akmData', 'akm.lock.lck.backup'],
		['akmData', 'state/locks-notes/improve.lock'],
		['akmData', 'state/notes.lock'],
		['akmConfig', 'config.json'],
		['akmConfig', 'config.json.lck.notes'],
		['work', 'index.rebuild.lock']
	];
	for (const explicitParents of [false, true])
		test(`capture prunes native locks before traversal and preserves durable state (parents ${explicitParents})`, async () => {
			const f = await fixture();
			const config = {
				...f.config,
				selection: explicitParents ? { version: 1, paths: [f.roots.home, f.roots.akmData, f.roots.akmConfig] } : { version: 1 }
			};
			for (const [root, name] of durable) {
				const target = path.join(f.roots[root], name);
				await mkdir(path.dirname(target), { recursive: true });
				await writeFile(target, `durable ${name}`);
			}
			for (const [root, name] of locks) {
				const target = path.join(f.roots[root], name);
				await mkdir(path.dirname(target), { recursive: true });
				// Links would fail ordinary traversal; native lock paths must be pruned first.
				await symlink('/does-not-exist', target);
				for (const key of ['paths', 'sqlite'])
					expect(() =>
						createEngine({ ...f.config, selection: { version: 1, [key]: [target] } }, f.options)
					).toThrow('protected state');
			}
			const db = new Database(path.join(f.roots.akmData, 'state.db'));
			db.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('durable-state')");
			db.close();
			const engine = createEngine(config, f.options);
			await engine.initialize();
			await engine.acquireRestore();
			await engine.checkpoint();
			await engine.release();
			const { manifest } = await savedManifest(f);
			expect(manifest.members.filter((m) => m.kind === 'file')).toHaveLength(durable.length);
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const replacement = createEngine(config, f.options);
			await replacement.acquireRestore();
			for (const [root, name] of locks)
				expect(await stat(path.join(f.roots[root], name)).catch(() => null)).toBeNull();
			for (const [root, name] of durable)
				expect(await readFile(path.join(f.roots[root], name), 'utf8')).toBe(`durable ${name}`);
			const restored = new Database(path.join(f.roots.akmData, 'state.db'), { readonly: true });
			expect(restored.query('SELECT value FROM marker').get()).toEqual({ value: 'durable-state' });
			restored.close();
			await replacement.release();
		});

	for (const variant of ['default', 'exact', 'claude-backup', 'sqlite', 'alias', 'versioned'])
		test(`old ${variant} checkpoints omit locks without losing required state`, async () => {
			const f = await fixture();
			await writeFile(path.join(f.roots.akmData, 'akm.lock'), 'resolved-bundles');
			const original = f.engine();
			await original.initialize();
			await original.acquireRestore();
			await original.checkpoint();
			await original.release();
			const { head, manifest } = await savedManifest(f);
			const selection =
				variant === 'exact'
					? { version: 1, paths: [path.join(f.roots.akmData, 'index.rebuild.lock')] }
					: variant === 'claude-backup'
						? { version: 1, paths: [path.join(f.roots.home, '.claude/backups/.claude.json.backup.1793143699072')] }
					: variant === 'sqlite'
						? { version: 1, sqlite: [path.join(f.roots.akmData, 'index.rebuild.lock')] }
						: variant === 'alias'
							? { version: 1, paths: [path.join(f.dir, 'live')] }
							: variant === 'versioned'
								? { version: 1, paths: [f.roots.akmData] }
								: { version: 1 };
			const saved = createCatalog(f.roots, selection, { historicalProcessState: true });
			Object.assign(manifest, saved.metadata);
			manifest.selection = saved.selection;
			manifest.networkMounts = [];
			for (const [root, name] of locks) {
				// index writer lock only had historical coverage through an explicit parent.
				if (name.startsWith('index.db.') && variant !== 'versioned' && variant !== 'alias')
					continue;
				const registered = saved.databases.find(
					([, dbRoot, dbName]) => dbRoot === root && dbName === name
				);
				let bytes = Buffer.from('synthetic-native-lock');
				if (registered) {
					const database = path.join(f.dir, 'synthetic-lock.sqlite');
					const db = new Database(database);
					db.exec('CREATE TABLE fixture(value TEXT)');
					db.close();
					bytes = await readFile(database);
					manifest.presence[registered[0]] = true;
				}
				const hash = createHash('sha256').update(bytes).digest('hex');
				await writeFile(path.join(f.dir, 'backup/objects', hash), bytes);
				const customRoot = Object.keys(saved.roots).find((key) => key.startsWith('custom-'));
				const location =
					variant === 'alias'
						? {
								root: customRoot,
								path: path.relative(saved.roots[customRoot], path.join(f.roots[root], name))
							}
						: { root, path: name };
				manifest.members.push({
					...location,
					kind: registered ? 'sqlite' : 'file',
					...(registered ? { id: registered[0] } : {}),
					mode: 0o600,
					hash,
					bytes: bytes.length
				});
			}
			const bytes = JSON.stringify(manifest);
			const generation = createHash('sha256').update(bytes).digest('hex');
			await writeFile(path.join(f.dir, 'backup/manifests', generation), bytes);
			await writeFile(
				path.join(f.dir, 'backup/descriptor.json'),
				JSON.stringify({ ...head.value, ...saved.metadata, generation })
			);
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const replacement = f.engine();
			await replacement.acquireRestore();
			expect(await readFile(path.join(f.roots.akmData, 'akm.lock'), 'utf8')).toBe(
				'resolved-bundles'
			);
			for (const [root, name] of locks)
				expect(await stat(path.join(f.roots[root], name)).catch(() => null)).toBeNull();
			await replacement.checkpoint();
			await replacement.release();
			expect((await savedManifest(f)).manifest.members.map((m) => m.path)).toEqual(['akm.lock']);
		});

	for (const fault of ['mode', 'protected', 'object'])
		test(`historical lock compatibility still fails closed on invalid ${fault}`, async () => {
			const f = await fixture();
			await writeFile(path.join(f.roots.akmData, 'akm.lock'), 'durable');
			const original = f.engine();
			await original.initialize();
			await original.acquireRestore();
			await original.checkpoint();
			await original.release();
			const { head, manifest } = await savedManifest(f);
			const lock = { ...manifest.members[0], path: 'index.rebuild.lock' };
			manifest.members.push(lock);
			if (fault === 'mode') lock.mode = 0o777;
			if (fault === 'protected') manifest.members.push({ ...lock, path: 'locks/process' });
			if (fault === 'object')
				await writeFile(path.join(f.dir, 'backup/objects', lock.hash), 'corrupt');
			const bytes = JSON.stringify(manifest);
			const generation = createHash('sha256').update(bytes).digest('hex');
			await writeFile(path.join(f.dir, 'backup/manifests', generation), bytes);
			await writeFile(
				path.join(f.dir, 'backup/descriptor.json'),
				JSON.stringify({ ...head.value, generation })
			);
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const replacement = f.engine();
			await expect(replacement.acquireRestore()).rejects.toThrow(
				fault === 'mode'
					? 'mode rejected'
					: fault === 'protected'
						? 'catalog mismatch'
						: 'checksum mismatch'
			);
			expect(replacement.status().ready).toBe(false);
			expect(replacement.status().owned).toBe(false);
			expect(await stat(path.join(f.roots.akmData, 'akm.lock')).catch(() => null)).toBeNull();
		});
});

describe('Claude transient capture', () => {
	for (const [label, transientPath] of [
		['temporary bridge', '.claude/bridge-spawn/fixture/append-system-prompt.txt'],
		['rotating config backup', '.claude/backups/.claude.json.backup.1793143699072']
	]) test(`${label} cleanup cannot prevent saving and restoring the latest completed reply`, async () => {
		const f = await fixture();
		const transient = path.join(f.roots.home, transientPath);
		const history = path.join(f.roots.home, '.claude/projects/fixture/session.jsonl');
		const control = path.join(f.roots.home, '.claude/aaa-control');
		for (const file of [transient, history]) await mkdir(path.dirname(file), { recursive: true });
		const previous = [{ uuid: 'first', type: 'assistant', message: { content: 'earlier reply' } }];
		const latest = [
			...previous,
			{
				uuid: 'latest',
				type: 'assistant',
				message: { content: 'completed reply immediately before Stop' }
			}
		];
		await writeFile(transient, 'synthetic native transient state');
		await writeFile(control, 'before');
		await writeFile(history, previous.map((message) => JSON.stringify(message)).join('\n'));
		const store = createDirectoryStore(f.config.url);
		let stopping = false;
		let removed = false;
		const engine = createEngine(f.config, {
			...f.options,
			store: {
				...store,
				async createImmutable(key, bytes, owner, options) {
					if (stopping && bytes.toString() === 'after') {
						// Inventory is complete. Reproduce native cleanup before the next
						// member read, without changing the engine or weakening ENOENT.
						await rm(transient);
						removed = true;
					}
					return store.createImmutable(key, bytes, owner, options);
				}
			}
		});
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		const priorGeneration = engine.status().generation;
		await writeFile(history, latest.map((message) => JSON.stringify(message)).join('\n'));
		await writeFile(control, 'after');
		stopping = true;
		await engine.checkpoint();
		expect(removed).toBe(true);
		expect(engine.status().generation).not.toBe(priorGeneration);
		expect(engine.status().checkpointFailure).toBeNull();
		await engine.release();
		expect(
			(await savedManifest(f)).manifest.members.some((member) =>
				member.path === transientPath
			)
		).toBe(false);
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const replacement = f.engine();
		await replacement.acquireRestore();
		expect((await readFile(history, 'utf8')).split('\n').map((line) => JSON.parse(line))).toEqual(latest);
		expect(await stat(transient).catch(() => null)).toBeNull();
		await replacement.release();
	});
});

	describe('ordinary recovery image upgrades', () => {
	test('retrying an interrupted ownership claim does not invalidate a surviving receipt', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'checkpoint');
		const original = f.engine();
		await original.initialize();
		await original.acquireRestore();
		await original.checkpoint();
		await original.release();
		await writeFile(path.join(f.roots.work, 'note'), 'newer-local');
		const store = createDirectoryStore(f.config.url);
		const interrupted = createEngine(f.config, { ...f.options, store: {
			...store,
			async claim(...args) {
				await store.claim(...args);
				throw new Error('synthetic failure after successful claim');
			}
		} });
		await expect(interrupted.acquireRestore()).rejects.toThrow('synthetic failure');
		const retry = f.engine();
		await retry.acquireRestore();
		expect(await readFile(path.join(f.roots.work, 'note'), 'utf8')).toBe('newer-local');
		await retry.release();
	});

	test('retrying first startup preserves provisioned data before any checkpoint exists', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'provisioned-local-data');
		await f.engine().initialize();
		const store = createDirectoryStore(f.config.url);
		const interrupted = createEngine(f.config, { ...f.options, store: {
			...store,
			async claim(...args) {
				await store.claim(...args);
				throw new Error('synthetic failure after successful claim');
			}
		} });
		await expect(interrupted.acquireRestore()).rejects.toThrow('synthetic failure');
		const retry = f.engine();
		await retry.acquireRestore();
		expect(await readFile(path.join(f.roots.work, 'note'), 'utf8')).toBe('provisioned-local-data');
		await retry.checkpoint();
		await retry.release();
	});

	for (const limits of [{ maxFileBytes: 8 }, { maxFiles: 2 }])
		test(`capture limit ${Object.keys(limits)[0]} does not block a receipted local restart`, async () => {
			const f = await fixture();
			await writeFile(path.join(f.roots.work, 'note'), 'safe');
			const original = f.engine();
			await original.initialize();
			await original.acquireRestore();
			await original.checkpoint();
			await original.release();
			const accepted = (await savedManifest(f)).head.value.generation;
			for (let i = 0; i < 3; i++)
				await writeFile(path.join(f.roots.work, `new-${i}`), 'newer local content over the capture limit');
			const replacement = createEngine(f.config, { ...f.options, limits });
			await replacement.acquireRestore();
			expect(replacement.status().ready).toBe(true);
			expect(await readFile(path.join(f.roots.work, 'new-0'), 'utf8')).toBe('newer local content over the capture limit');
			await expect(replacement.checkpoint()).rejects.toThrow('budget');
			expect(replacement.status().ready).toBe(true);
			expect((await savedManifest(f)).head.value.generation).toBe(accepted);
			await replacement.release();
		});

	for (const invalid of ['format', 'catalog', 'instanceId'] as const)
		test(`still rejects an unsupported or wrong ${invalid} before claiming or restoring`, async () => {
			const f = await fixture();
			await f.engine().initialize();
			const store = createDirectoryStore(f.config.url);
			const head = await store.readDescriptor();
			head.value[invalid] = invalid === 'instanceId' ? 'another-instance' : 999;
			await writeFile(path.join(f.dir, 'backup/descriptor.json'), JSON.stringify(head.value));
			const engine = f.engine();
			await expect(engine.acquireRestore()).rejects.toThrow('identity/format');
			expect(engine.status().owned).toBe(false);
			expect(await stat(f.config.privateDir).catch(() => null)).toBeNull();
		});

	for (const invalid of ['format', 'catalog', 'instanceId'] as const)
		test(`still rejects a manifest with an unsupported or wrong ${invalid}`, async () => {
			const f = await fixture();
			await writeFile(path.join(f.roots.work, 'note'), 'keep-original');
			const original = f.engine();
			await original.initialize();
			await original.acquireRestore();
			await original.checkpoint();
			await original.release();
			const { head, manifest } = await savedManifest(f);
			manifest[invalid] = invalid === 'instanceId' ? 'another-instance' : 999;
			const bytes = JSON.stringify(manifest);
			const generation = createHash('sha256').update(bytes).digest('hex');
			await writeFile(path.join(f.dir, 'backup/manifests', generation), bytes);
			await writeFile(path.join(f.dir, 'backup/descriptor.json'), JSON.stringify({ ...head.value, generation }));
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const replacement = f.engine();
			await expect(replacement.acquireRestore()).rejects.toThrow('manifest rejected');
			expect(replacement.status().owned).toBe(false);
			expect(await stat(f.config.privateDir).catch(() => null)).toBeNull();
		});

	for (const survivingDisk of [false, true])
		test(`restores across dependency upgrades with ${survivingDisk ? 'a surviving local receipt' : 'empty ephemeral storage'}`, async () => {
			const f = await fixture();
			const database = path.join(f.roots.akmData, 'state.db');
			const db = new Database(database);
			db.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('conversation-history')");
			db.close();
			await mkdir(path.join(f.roots.home, '.codex'), { recursive: true });
			await mkdir(path.join(f.roots.home, '.claude'), { recursive: true });
			const files = new Map([
				[path.join(f.roots.home, '.codex/auth.json'), 'synthetic-codex-sign-in'],
				[path.join(f.roots.home, '.codex/config.toml'), '# native approval decision'],
				[path.join(f.roots.home, '.claude/.credentials.json'), 'synthetic-claude-sign-in'],
				[path.join(f.roots.stash, 'task.yaml'), 'enabled: true\n'],
				[path.join(f.roots.work, 'note'), 'checkpoint-workspace']
			]);
			for (const [file, value] of files) await writeFile(file, value);
			const original = f.engine();
			await original.initialize();
			await original.acquireRestore();
			await original.checkpoint();
			await original.release();
			const prior = await savedManifest(f);
			if (survivingDisk) {
				await writeFile(path.join(f.roots.work, 'note'), 'newer-local-workspace');
				await rename(path.join(f.roots.home, '.claude'), path.join(f.dir, 'retained-claude'));
			} else await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			// All native versions may change, and property order is not compatibility.
			const versions = { claude: 'next', codex: 'next', akm: '0.9.26', opencode: 'next', bun: 'next' };
			const replacement = createEngine({ ...f.config, versions }, f.options);
			await replacement.acquireRestore();
			for (const [file, value] of files)
				expect(await readFile(file, 'utf8')).toBe(survivingDisk && file.endsWith('/note') ? 'newer-local-workspace' : value);
			const restored = new Database(database, { readonly: true });
			expect(restored.query('SELECT value FROM marker').get()).toEqual({ value: 'conversation-history' });
			restored.close();
			expect(prior.manifest.versions).toEqual(f.config.versions);
			await replacement.checkpoint();
			await replacement.release();
			const upgraded = await savedManifest(f);
			expect(upgraded.manifest.versions).toEqual(versions);
			expect(upgraded.head.value.versions).toEqual(versions);
			expect(JSON.parse(await readFile(path.join(f.config.privateDir, 'receipt.json'), 'utf8')).versions).toEqual(versions);
			const restart = createEngine({ ...f.config, versions }, f.options);
			await restart.acquireRestore();
			expect(restart.status().ready).toBe(true);
			await restart.release();
		});

	test('automatically snapshots new native and workspace SQLite databases including WAL', async () => {
		const f = await fixture();
		await mkdir(path.join(f.roots.home, '.codex'), { recursive: true });
		const oldPath = path.join(f.roots.home, '.codex/state_5.sqlite');
		const old = new Database(oldPath);
		old.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('native-migration')");
		old.close();
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		const paths = [path.join(f.roots.home, '.codex/state_6.sqlite'), path.join(f.roots.work, 'plugin-state'), path.join(f.roots.work, 'extra.sqlite')];
		await rename(oldPath, paths[0]);
		const databases = paths.map((file, index) => {
			const db = new Database(file);
			db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE IF NOT EXISTS marker(value TEXT)');
			db.query('INSERT INTO marker VALUES(?)').run(`committed-wal-${index}`);
			return db;
		});
		await writeFile(path.join(f.roots.work, 'ordinary.db'), 'ordinary text despite the extension');
		await engine.checkpoint();
		await engine.release();
		const { manifest } = await savedManifest(f);
		expect(manifest.members.filter((member) => member.kind === 'sqlite')).toHaveLength(3);
		expect(manifest.members.some((member) => /-wal$|-shm$/.test(member.path))).toBe(false);
		expect(manifest.members.find((member) => member.path === 'ordinary.db').kind).toBe('file');
		for (const db of databases) db.close();
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const replacement = f.engine();
		await replacement.acquireRestore();
		for (const [index, file] of paths.entries()) {
			const db = new Database(file, { readonly: true });
			expect(db.query('SELECT value FROM marker WHERE value=?').get(`committed-wal-${index}`)).toEqual({ value: `committed-wal-${index}` });
			expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
			db.close();
		}
		await replacement.checkpoint();
		await replacement.release();
	});

	test('operator coverage edits skip removed and independently persistent paths without resetting recovery', async () => {
		const f = await fixture();
		const extra = path.join(f.dir, 'extra');
		const independent = path.join(f.roots.work, 'independent');
		await mkdir(extra);
		await mkdir(independent);
		await writeFile(path.join(extra, 'note'), 'no-longer-selected');
		await writeFile(path.join(independent, 'note'), 'old-drive-content');
		await writeFile(path.join(f.roots.work, 'note'), 'keep-selected');
		const original = createEngine({ ...f.config, selection: { version: 1, paths: [extra] } }, f.options);
		await original.initialize();
		await original.acquireRestore();
		await original.checkpoint();
		await original.release();
		await rename(extra, `${extra}-retained`);
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		await mkdir(independent, { recursive: true });
		await writeFile(path.join(independent, 'note'), 'newer-independent-content');
		const config = { ...f.config, selection: { version: 1, excludePaths: [independent] } };
		const replacement = createEngine(config, f.options);
		await replacement.acquireRestore();
		expect(await stat(extra).catch(() => null)).toBeNull();
		expect(await readFile(path.join(independent, 'note'), 'utf8')).toBe('newer-independent-content');
		expect(await readFile(path.join(f.roots.work, 'note'), 'utf8')).toBe('keep-selected');
		await replacement.checkpoint();
		await replacement.release();
		expect((await savedManifest(f)).manifest.members.map((member) => member.path)).toEqual(['note']);
		const restart = createEngine(config, f.options);
		await restart.acquireRestore();
		await restart.release();
	});
});

describe('operator-selected recovery paths and SQLite databases', () => {
	test('uses one strict literal-path JSON format and deduplicates lists deterministically', async () => {
		const f = await fixture();
		const configFile = path.join(f.dir, 'include.json');
		await writeFile(
			configFile,
			JSON.stringify({ version: 1, paths: ['/custom/b', '/custom/a', '/custom/b'], sqlite: ['/custom/db'] })
		);
		expect(await readSelection(configFile, 4096)).toEqual({
			version: 1,
			paths: ['/custom/a', '/custom/b'],
			sqlite: ['/custom/db'],
			excludePaths: [],
			externalMounts: [],
			autoExcludeNetworkMounts: false,
			recoverMounts: []
		});
		for (const value of [
			null,
			[],
			{},
			{ paths: [], sqlite: [] },
			{ version: 2, paths: [] },
			{ version: 1, folders: [] },
			{ version: 1, paths: null },
			{ version: 1, sqlite: 'db' },
			{ version: 1, paths: ['relative'] },
			{ version: 1, paths: ['/'] },
			{ version: 1, paths: ['/custom/../else'] },
			{ version: 1, paths: ['/custom//a'] },
			{ version: 1, paths: ['/custom/a/'] },
			{ version: 1, paths: ['/custom/line\nbreak'] },
			{ version: 1, sqlite: ['/custom\\alias'] }
		])
			expect(() => normalizeSelection(value)).toThrow();
		await writeFile(configFile, '{broken-json');
		await expect(readSelection(configFile, 4096)).rejects.toThrow('valid JSON');
		await writeFile(configFile, '{}');
		await symlink(configFile, path.join(f.dir, 'linked-include'));
		await expect(readSelection(path.join(f.dir, 'linked-include'), 4096)).rejects.toThrow('link');
		await expect(readSelection(f.dir, 4096)).rejects.toThrow('type/size');
		await expect(readSelection(configFile, 1)).rejects.toThrow('type/size');
	});

	test('restores overlapping directories, individual files, optional paths and several WAL-backed databases', async () => {
		const f = await fixture();
		const extra = path.join(f.dir, 'extra with spaces');
		const individual = path.join(f.dir, "individual's settings.json");
		const plugin = path.join(f.roots.home, '.vendor');
		await mkdir(path.join(extra, 'nested'), { recursive: true });
		await mkdir(plugin, { recursive: true });
		await writeFile(path.join(extra, 'nested/note'), 'extra-note', { mode: 0o700 });
		await writeFile(individual, 'individual-file');
		await writeFile(path.join(plugin, 'auth.json'), 'synthetic-private-account', { mode: 0o600 });
		await writeFile(path.join(f.roots.home, 'not-selected'), 'do-not-include');
		const dbPaths = [
			path.join(extra, 'nested/custom.db'),
			path.join(f.roots.work, 'workspace.sqlite'),
			path.join(f.dir, 'standalone.sqlite')
		];
		const databases = dbPaths.map((file, index) => {
			const db = new Database(file);
			db.exec(
				'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE marker(id INTEGER PRIMARY KEY, value TEXT)'
			);
			db.query('INSERT INTO marker(value) VALUES(?)').run(`committed-wal-${index}`);
			return db;
		});
		const config = {
			...f.config,
			selection: {
				version: 1,
				paths: [
					extra,
					individual,
					plugin,
					path.join(extra, 'nested'),
					path.join(f.dir, 'not-yet-created')
				],
				sqlite: [...dbPaths, dbPaths[0]]
			}
		};
		const engine = createEngine(config, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		const { head, manifest } = await savedManifest(f);
		expect(head.value.catalog).toBe(3);
		expect(head.value.selectionHash).toBe(manifest.selectionHash);
		expect(manifest.members.filter((member) => member.kind === 'sqlite')).toHaveLength(3);
		expect(manifest.members.some((member) => /-wal$|-shm$|not-selected/.test(member.path))).toBe(
			false
		);
		expect(manifest.members.filter((member) => member.path.endsWith('note'))).toHaveLength(1);
		for (const db of databases) db.close();
		// Retain generated source data; the replacement uses the same container paths.
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		await rename(extra, `${extra}-retained`);
		await rename(individual, `${individual}-retained`);
		await rename(dbPaths[2], `${dbPaths[2]}-retained`);
		const replacement = createEngine(
			{
				...config,
				selection: { version: 1, paths: [...config.selection.paths].reverse(), sqlite: [...dbPaths].reverse() }
			},
			f.options
		);
		await replacement.acquireRestore();
		expect(await readFile(path.join(extra, 'nested/note'), 'utf8')).toBe('extra-note');
		expect((await stat(path.join(extra, 'nested/note'))).mode & 0o777).toBe(0o700);
		expect(await readFile(individual, 'utf8')).toBe('individual-file');
		expect(await readFile(path.join(plugin, 'auth.json'), 'utf8')).toBe(
			'synthetic-private-account'
		);
		expect((await stat(path.join(plugin, 'auth.json'))).mode & 0o777).toBe(0o600);
		for (const [index, file] of dbPaths.entries()) {
			const restored = new Database(file, { readonly: true });
			expect(restored.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
			expect(restored.query('SELECT value FROM marker').get()).toEqual({
				value: `committed-wal-${index}`
			});
			restored.close();
		}
		expect(await stat(path.join(f.roots.home, 'not-selected')).catch(() => null)).toBeNull();
		await replacement.checkpoint();
		await replacement.release();
	});

	test('has no fixed list-length cap and keeps the descriptor compact', async () => {
		const f = await fixture();
		const paths = Array.from({ length: 300 }, (_, i) => path.join(f.dir, `custom-${i}.txt`));
		const sqlite = Array.from({ length: 300 }, (_, i) => path.join(f.dir, `optional-${i}.sqlite`));
		await Promise.all(paths.map((file) => writeFile(file, file)));
		const engine = createEngine({ ...f.config, selection: { version: 1, paths, sqlite } }, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		const { head, manifest } = await savedManifest(f);
		expect(manifest.members).toHaveLength(300);
		expect(manifest.selection.paths).toHaveLength(300);
		expect(manifest.selection.sqlite).toHaveLength(300);
		expect(Object.keys(manifest.presence)).toHaveLength(309);
		expect(JSON.stringify(head.value).length).toBeLessThan(4096);
		const retained = path.join(f.dir, 'retained-custom');
		await mkdir(retained);
		await Promise.all(paths.map((file) => rename(file, path.join(retained, path.basename(file)))));
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const replacement = createEngine({ ...f.config, selection: { version: 1, paths, sqlite } }, f.options);
		await replacement.acquireRestore();
		for (const file of paths) expect(await readFile(file, 'utf8')).toBe(file);
		await replacement.release();
	}, 30_000); // Real 300-file capture/restore; the five-second unit default is too short.

	test('lets an existing checkpoint gain additional selections without reinitialization', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'original'), 'preserve-original');
		const original = f.engine();
		await original.initialize();
		await original.acquireRestore();
		await original.checkpoint();
		await original.release();
		expect((await savedManifest(f)).head.value.catalog).toBe(3);
		const extra = path.join(f.dir, 'extra');
		await mkdir(extra);
		await writeFile(path.join(extra, 'first'), 'newly-included');
		let config = {
			...f.config,
			selection: { version: 1, paths: [path.join(extra, 'first')], sqlite: [] as string[] }
		};
		const firstAddition = createEngine(config, f.options);
		await firstAddition.acquireRestore();
		await firstAddition.checkpoint();
		await firstAddition.release();
		expect((await savedManifest(f)).head.value.catalog).toBe(3);
		const databasePath = path.join(extra, 'app.db');
		const db = new Database(databasePath);
		db.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('new-db')");
		db.close();
		config = { ...config, selection: { version: 1, paths: [extra], sqlite: [databasePath] } };
		const secondAddition = createEngine(config, f.options);
		await secondAddition.acquireRestore();
		await secondAddition.checkpoint();
		await secondAddition.release();
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		await rename(extra, `${extra}-retained`);
		const replacement = createEngine(config, f.options);
		await replacement.acquireRestore();
		expect(await readFile(path.join(f.roots.work, 'original'), 'utf8')).toBe('preserve-original');
		expect(await readFile(path.join(extra, 'first'), 'utf8')).toBe('newly-included');
		const restored = new Database(databasePath, { readonly: true });
		expect(restored.query('SELECT value FROM marker').get()).toEqual({ value: 'new-db' });
		restored.close();
		await replacement.release();
	});

	test('cold restores a previous selection while admitting newly added missing paths', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'original'), 'previous-checkpoint');
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const config = {
			...f.config,
			selection: {
				version: 1,
				paths: [path.join(f.dir, 'new-directory')],
				sqlite: [path.join(f.dir, 'new.sqlite')]
			}
		};
		const replacement = createEngine(config, f.options);
		await replacement.acquireRestore();
		expect(await readFile(path.join(f.roots.work, 'original'), 'utf8')).toBe('previous-checkpoint');
		await replacement.checkpoint();
		await replacement.release();
		expect((await savedManifest(f)).head.value.catalog).toBe(3);
	});

	test('rejects forged saved selection identity before claiming or restoring', async () => {
		const f = await fixture();
		const extra = path.join(f.dir, 'extra');
		await mkdir(extra);
		await writeFile(path.join(extra, 'note'), 'keep-me');
		const databasePath = path.join(f.dir, 'custom.sqlite');
		const db = new Database(databasePath);
		db.exec('CREATE TABLE marker(value TEXT)');
		db.close();
		const config = { ...f.config, selection: { version: 1, paths: [extra], sqlite: [databasePath] } };
		const engine = createEngine(config, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		await rename(extra, `${extra}-retained`);
		await rename(databasePath, `${databasePath}-retained`);
		const { head } = await savedManifest(f);
		head.value.selectionHash = 'f'.repeat(64);
		await writeFile(path.join(f.dir, 'backup/descriptor.json'), JSON.stringify(head.value));
		await expect(createEngine(config, f.options).acquireRestore()).rejects.toThrow(
			'selection identity'
		);
		expect(await stat(extra).catch(() => null)).toBeNull();
	});

	test('rejects checkpoints written with the pre-alpha.5 catalog formats', async () => {
		for (const catalog of [1, 2]) {
			const f = await fixture();
			const engine = f.engine();
			await engine.initialize();
			await engine.acquireRestore();
			await engine.checkpoint();
			await engine.release();
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const { head } = await savedManifest(f);
			head.value.catalog = catalog;
			await writeFile(path.join(f.dir, 'backup/descriptor.json'), JSON.stringify(head.value));
			await expect(f.engine().acquireRestore()).rejects.toThrow('identity/format rejected');
		}
	});

	test('rejects protected paths, destinations, transport credentials and inclusion of its own config', async () => {
		const f = await fixture();
		const store = createDirectoryStore(f.config.url);
		const secret = path.join(f.dir, 'secrets/transport');
		const includeFile = path.join(f.dir, 'settings/include.json');
		const runtimeDir = path.join(f.dir, 'runtime');
		for (const selected of [
			'/proc',
			'/dev/random',
			'/sys',
			f.config.privateDir,
			path.join(f.config.privateDir, 'receipt.json'),
			runtimeDir,
			path.join(runtimeDir, 'status'),
			path.join(f.dir, 'backup'),
			path.join(f.dir, 'backup/objects'),
			secret,
			path.dirname(secret),
			includeFile,
			path.dirname(includeFile),
			f.dir
		]) {
			for (const key of ['paths', 'sqlite'])
				expect(() =>
					createEngine(
						{ ...f.config, runtimeDir, includeFile, selection: { version: 1, [key]: [selected] } },
						{ ...f.options, store: { ...store, privatePaths: [secret] } }
					)
				).toThrow('protected state');
		}
		expect(() =>
			createEngine({ ...f.config, includeFile: path.join(f.roots.work, 'include.json') }, f.options)
		).toThrow('protected state');
	});

	test('native coordination remains excluded while explicit native homes include plugin payloads', async () => {
		const f = await fixture();
		const cache = path.join(f.roots.home, '.codex/plugins/cache/plugin/skill.md');
		await mkdir(path.dirname(cache), { recursive: true });
		await writeFile(cache, 'persistent plugin payload');
		const transient = ['.codex/tmp', '.codex/.tmp', '.codex/locks', '.codex/thread-writer-locks'];
		for (const name of transient) {
			const folder = path.join(f.roots.home, name);
			await mkdir(folder, { recursive: true });
			await symlink(cache, path.join(folder, 'native-wrapper'));
			for (const key of ['paths', 'sqlite'])
				expect(() => createEngine({ ...f.config, selection: { version: 1, [key]: [path.join(folder, 'native-wrapper')] } }, f.options)).toThrow('protected state');
		}
		const akmLock = path.join(f.roots.akmData, 'locks');
		await mkdir(akmLock);
		await symlink(cache, path.join(akmLock, 'process'));
		const config = { ...f.config, selection: { version: 1, paths: [f.roots.home, f.roots.akmData] } };
		const engine = createEngine(config, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		const { manifest } = await savedManifest(f);
		expect(manifest.members.map((member) => member.path)).toEqual(['.codex/plugins/cache/plugin/skill.md']);
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const restored = createEngine(config, f.options);
		await restored.acquireRestore();
		expect(await readFile(cache, 'utf8')).toBe('persistent plugin payload');
		for (const name of transient) expect(await stat(path.join(f.roots.home, name)).catch(() => null)).toBeNull();
		expect(await stat(akmLock).catch(() => null)).toBeNull();
		await restored.release();
	});

	test('a deliberate home selection still excludes private engine and runtime state', async () => {
		const f = await fixture();
		const runtimeDir = path.join(f.roots.home, 'runtime');
		await mkdir(runtimeDir);
		await writeFile(path.join(runtimeDir, 'status'), 'never-capture');
		await mkdir(f.config.privateDir);
		const includeFile = path.join(f.config.privateDir, 'include.json');
		await writeFile(includeFile, JSON.stringify({ version: 1, paths: [f.roots.home] }));
		await writeFile(path.join(f.roots.home, 'custom-file'), 'included');
		const engine = createEngine(
			{ ...f.config, runtimeDir, includeFile, selection: { version: 1, paths: [f.roots.home] } },
			f.options
		);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		const { manifest } = await savedManifest(f);
		expect(manifest.members.map((member) => member.path)).toEqual(['custom-file']);
	});

	test('discovers unregistered SQLite while still rejecting sidecar links and required database disappearance', async () => {
		const f = await fixture();
		const extra = path.join(f.dir, 'extra');
		await mkdir(extra);
		const file = path.join(extra, 'opaque-state');
		const db = new Database(file);
		db.exec('CREATE TABLE marker(value TEXT)');
		db.close();
		const unknown = createEngine({ ...f.config, selection: { version: 1, paths: [extra] } }, f.options);
		await unknown.initialize();
		await unknown.acquireRestore();
		await unknown.checkpoint();
		await unknown.release();
		expect((await savedManifest(f)).manifest.members[0].kind).toBe('sqlite');
		const config = {
			...f.config,
			selection: { version: 1, paths: [extra], sqlite: [file] }
		};
		const engine = createEngine(config, f.options);
		await engine.acquireRestore();
		await engine.checkpoint();
		await symlink(path.join(f.dir, 'outside-wal'), `${file}-wal`);
		await expect(engine.checkpoint()).rejects.toThrow('link');
		await rename(`${file}-wal`, `${file}-wal-retained`);
		await rename(file, `${file}-retained`);
		await expect(engine.checkpoint()).rejects.toThrow('initialized required SQLite');
		await engine.release();
	});

	test('rejects malformed custom SQLite and enforces ordinary-file and catalog budgets', async () => {
		const f = await fixture();
		const file = path.join(f.dir, 'invalid.sqlite');
		await writeFile(file, 'not a SQLite database');
		const engine = createEngine({ ...f.config, selection: { version: 1, sqlite: [file] } }, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await expect(engine.checkpoint()).rejects.toThrow('snapshot/validation');
		await engine.release();
		expect(() =>
			createEngine(
				{ ...f.config, selection: { version: 1, paths: [file] } },
				{ ...f.options, limits: { maxManifestBytes: 5 } }
			)
		).toThrow('manifest exceeds budget');
		const bounded = createEngine(
			{
				...f.config,
				url: pathToFileURL(path.join(f.dir, 'bounded-backup')).href,
				privateDir: path.join(f.dir, 'bounded-private'),
				selection: { version: 1, paths: [path.join(f.dir, 'oversized-file')] }
			},
			{ ...f.options, limits: { maxFileBytes: 5 } }
		);
		// Separate checkpoint state keeps this capture-limit fixture independent.
		await writeFile(path.join(f.dir, 'oversized-file'), 'too-large');
		await bounded.initialize();
		await bounded.acquireRestore();
		await expect(bounded.checkpoint()).rejects.toThrow('member exceeds budget');
		expect(bounded.status().ready).toBe(true);
		await bounded.release();
	});

	test('does not publish a file that changes into unregistered SQLite after inventory', async () => {
		const f = await fixture();
		const original = path.join(f.roots.work, 'b-state');
		await writeFile(path.join(f.roots.work, 'a-note'), 'first');
		await writeFile(original, 'ordinary-file');
		const source = path.join(f.dir, 'generated-sqlite');
		const db = new Database(source);
		db.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('new-database')");
		db.close();
		const store = createDirectoryStore(f.config.url);
		const engine = createEngine(f.config, { ...f.options, store });
		await engine.initialize();
		await engine.acquireRestore();
		const open = fsPromises.open;
		const capture = spyOn(fsPromises, 'open').mockImplementation(async (target, flags, ...rest) => {
			if (target === path.join(f.roots.work, 'a-note') && typeof flags === 'number' && (flags & constants.O_NONBLOCK)) {
				await rename(original, `${original}-retained`);
				await copyFile(source, original);
			}
			return open(target, flags, ...rest);
		});
		try {
			await expect(engine.checkpoint()).rejects.toThrow('uncataloged SQLite');
		} finally { capture.mockRestore(); }
		expect((await store.readDescriptor())?.value.generation).toBeNull();
		await engine.release();
	});

	test('derives external roots from selections and rejects duplicate physical restore targets', async () => {
		const f = await fixture();
		const extra = path.join(f.dir, 'extra');
		await mkdir(path.join(extra, 'nested'), { recursive: true });
		await writeFile(path.join(extra, 'nested/note'), 'one-target');
		const config = { ...f.config, selection: { version: 1, paths: [extra, path.join(extra, 'nested')] } };
		const engine = createEngine(config, f.options);
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		const { head, manifest } = await savedManifest(f);
		const catalog = createCatalog(f.roots, config.selection, {
			privateDir: f.config.privateDir,
			store: createDirectoryStore(f.config.url)
		});
		const alias = catalog.trees.find(
			([root, name]) => catalog.native(root, name) === path.join(extra, 'nested')
		);
		if (!alias) throw new Error('fixture has no expected alias');
		manifest.members.push({ ...manifest.members[0], root: alias[0], path: `${alias[1]}/note` });
		const bytes = Buffer.from(JSON.stringify(manifest));
		const generation = createHash('sha256').update(bytes).digest('hex');
		await writeFile(path.join(f.dir, 'backup/manifests', generation), bytes);
		head.value.generation = generation;
		await writeFile(path.join(f.dir, 'backup/descriptor.json'), JSON.stringify(head.value));
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		await rename(extra, `${extra}-retained`);
		await expect(createEngine(config, f.options).acquireRestore()).rejects.toThrow(
			'member rejected'
		);
		expect(await stat(extra).catch(() => null)).toBeNull();
		expect((await createDirectoryStore(f.config.url).readDescriptor())?.value).toEqual(head.value);
		expect(await stat(path.join(f.dir, 'backup/owner/nonce')).catch(() => null)).toBeNull();
	});
});

describe('same-instance local recovery engine', () => {
	test('failed partial share write cleans its temporary file without advancing the accepted checkpoint', async () => {
		const f = await fixture();
		const note = path.join(f.roots.work, 'note');
		await writeFile(note, 'accepted');
		const engine = f.engine();
		await engine.initialize(); await engine.acquireRestore(); await engine.checkpoint();
		const accepted = (await savedManifest(f)).head.value.generation;
		await writeFile(note, 'failed-partial-copy');
		const open = fsPromises.open;
		const spy = spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
			const handle = await open(...args);
			if (String(args[0]).endsWith('.upload')) {
				const write = handle.writeFile.bind(handle);
				handle.writeFile = async (bytes) => {
					await write(Buffer.from(bytes).subarray(0, 4));
					throw Object.assign(new Error('synthetic partial copy ENOSPC'), { code: 'ENOSPC' });
				};
			}
			return handle;
		});
		try { await expect(engine.checkpoint()).rejects.toThrow('synthetic partial copy ENOSPC'); }
		finally { spy.mockRestore(); }
		expect((await savedManifest(f)).head.value.generation).toBe(accepted);
		expect((await readdir(path.join(f.dir, 'backup'))).filter(name => name.endsWith('.upload'))).toEqual([]);
		await engine.checkpoint(); await engine.release();
	});
	test('finishes local capture before copying and restores without hard links', async () => {
		const f = await fixture();
		const note = path.join(f.roots.work, 'note');
		await writeFile(note, 'completed-local-snapshot');
		const store = createDirectoryStore(f.config.url);
		let copies = 0;
		const engine = createEngine(f.config, { ...f.options, store: {
			...store,
			async createImmutable(...args) {
				if (++copies === 1) await writeFile(note, 'changed-during-copy');
				return store.createImmutable(...args);
			}
		} });
		const link = spyOn(fsPromises, 'link').mockImplementation(async () => {
			throw Object.assign(new Error('SMB hard links unsupported'), { code: 'EOPNOTSUPP' });
		});
		try {
			await engine.initialize();
			await engine.acquireRestore();
			await engine.checkpoint();
			expect(copies).toBeGreaterThan(0);
			await engine.release();
			await rm(note);
			const replacement = f.engine();
			await replacement.acquireRestore();
			expect(await readFile(note, 'utf8')).toBe('completed-local-snapshot');
			await replacement.release();
			expect(link).not.toHaveBeenCalled();
		} finally { link.mockRestore(); }
	});
	test('failed local capture copies no objects; failed copy retains the last accepted generation', async () => {
		const f = await fixture();
		const note = path.join(f.roots.work, 'note');
		await writeFile(note, 'accepted');
		const store = createDirectoryStore(f.config.url);
		let failCopy = false, copies = 0;
		const engine = createEngine(f.config, { ...f.options, store: {
			...store,
			async createImmutable(...args) {
				copies++;
				if (failCopy) throw new Error('interrupted share copy');
				return store.createImmutable(...args);
			}
		} });
		await engine.initialize(); await engine.acquireRestore(); await engine.checkpoint();
		const accepted = (await store.readDescriptor()).value.generation;
		copies = 0;
		await symlink('/not-a-backup-source', path.join(f.roots.work, 'bad-link'));
		await expect(engine.checkpoint()).rejects.toThrow('link');
		expect(copies).toBe(0);
		await rm(path.join(f.roots.work, 'bad-link'));
		await writeFile(note, 'new-capture');
		failCopy = true;
		await expect(engine.checkpoint()).rejects.toThrow('interrupted share copy');
		expect((await store.readDescriptor()).value.generation).toBe(accepted);
		failCopy = false;
		await engine.checkpoint();
		expect((await store.readDescriptor()).value.generation).not.toBe(accepted);
		await engine.release();
	});
	test('late startup deadline releases ownership and never reports ready', async () => {
		const f = await fixture();
		const store = createDirectoryStore(f.config.url);
		const engine = createEngine(f.config, {
			...f.options,
			limits: { operationTimeoutMs: 100 },
			store: {
				...store,
				async claim(...args) {
					const result = await store.claim(...args);
					await new Promise((resolve) => setTimeout(resolve, 150));
					return result;
				}
			}
		});
		await engine.initialize();
		await expect(engine.acquireRestore()).rejects.toThrow('deadline');
		expect(engine.status().ready).toBe(false);
		expect(engine.status().owned).toBe(false);
		const retry = f.engine();
		await retry.acquireRestore();
		await retry.release();
	});
	test('deadline after successful startup work still revokes readiness and releases owner', async () => {
		const f = await fixture();
		const engine = createEngine(f.config, { ...f.options, limits: { operationTimeoutMs: 100 } });
		const monotonic = spyOn(performance, 'now').mockImplementation(() =>
			engine.status().ready ? 200 : 0
		);
		try {
			await engine.initialize();
			await expect(engine.acquireRestore()).rejects.toThrow('deadline');
			expect(engine.status().ready).toBe(false);
			expect(engine.status().owned).toBe(false);
		} finally {
			monotonic.mockRestore();
		}
		const retry = f.engine();
		await retry.acquireRestore();
		await retry.release();
	});
	test('default SQLite deadline is finite and transport credential paths cannot enter captures', async () => {
		const f = await fixture();
		expect(() =>
			createEngine({ ...f.config, privateDir: `${f.roots.home}/../../live/work` }, f.options)
		).toThrow('private recovery path');
		expect(() =>
			createEngine(f.config, {
				...f.options,
				roots: { ...f.roots, work: `${f.roots.work}/../work` }
			})
		).toThrow('native recovery root');
		expect(DEFAULT_LIMITS.sqliteTimeoutMs).toBe(120000);
		const store = createDirectoryStore(f.config.url);
		for (const secret of [
			path.join(f.roots.work, 'credentials'),
			path.join(f.roots.stash, 'credentials'),
			path.join(f.roots.home, '.config/opencode/credentials'),
			`${f.dir}/other/../live/work/credentials`,
			path.join(f.dir, 'live')
		])
			expect(() =>
				createEngine(f.config, { ...f.options, store: { ...store, privatePaths: [secret] } })
			).toThrow('secret overlaps');
		for (const secret of [
			'/run/secrets/fhold-recovery',
			path.join(f.config.privateDir, 'credentials')
		])
			expect(() =>
				createEngine(f.config, { ...f.options, store: { ...store, privatePaths: [secret] } })
			).not.toThrow();
	});
	test('Blob destination parser refuses secret and normalized path aliases', () => {
		expect(parseBlobDestination('azblob://devstoreaccount1/recovery-test/native')).toEqual({
			account: 'devstoreaccount1',
			container: 'recovery-test',
			prefix: 'native/'
		});
		for (const url of [
			'azblob://account/container?sig=synthetic',
			'azblob://user:secret@account/container',
			'azblob://account/container/prefix/../escape',
			'azblob://account/container/%2e%2e',
			'azblob://Account/container',
			'https://account.blob.core.windows.net/container'
		])
			expect(() => parseBlobDestination(url)).toThrow();
	});
	test('pinned Codex 0.160.0 catalog preserves all six native SQLite files and identity', async () => {
		const f = await fixture();
		const codex = path.join(f.roots.home, '.codex');
		await mkdir(path.join(codex, '.tmp'), { recursive: true });
		await symlink('/synthetic/generated-target', path.join(codex, '.tmp/generated-link'));
		for (const name of [
			'state_5.sqlite',
			'logs_2.sqlite',
			'goals_1.sqlite',
			'thread_history_1.sqlite',
			'memories_1.sqlite',
			'queue_1.sqlite'
		]) {
			const database = new Database(path.join(codex, name));
			database.exec(
				'PRAGMA journal_mode=WAL; CREATE TABLE marker(id INTEGER PRIMARY KEY, value TEXT)'
			);
			database.query('INSERT INTO marker(value) VALUES(?)').run(name);
			database.close();
		}
		for (const name of ['installation_id', '.sandbox_migration', 'hooks.json', 'auth.json'])
			await writeFile(path.join(codex, name), `synthetic-${name}`);
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		await rm(path.join(f.dir, 'live'), { recursive: true });
		const replacement = f.engine();
		await replacement.acquireRestore();
		for (const name of [
			'state_5.sqlite',
			'logs_2.sqlite',
			'goals_1.sqlite',
			'thread_history_1.sqlite',
			'memories_1.sqlite',
			'queue_1.sqlite'
		]) {
			const database = new Database(path.join(codex, name), { readonly: true });
			expect(database.query('SELECT value FROM marker').get()).toEqual({ value: name });
			database.close();
		}
		for (const name of ['installation_id', '.sandbox_migration', 'hooks.json', 'auth.json'])
			expect(await readFile(path.join(codex, name), 'utf8')).toBe(`synthetic-${name}`);
		await replacement.release();
	});
	for (const includeHome of [false, true]) test(`preserves existing native control metadata and excludes live sockets (whole-home selection: ${includeHome})`, async () => {
		const f = await fixture();
		const config = { ...f.config, ...(includeHome ? { selection: { version: 1, paths: [f.roots.home], sqlite: [] } } : {}) };
		const control = path.join(f.roots.home, '.codex/app-server-control');
		await mkdir(control, { recursive: true });
		await writeFile(path.join(control, 'app-server-startup.lock'), '');
		await writeFile(path.join(f.roots.home, '.codex/auth.json'), 'synthetic native account');
		const previous = createEngine(config, f.options);
		await previous.initialize(); await previous.acquireRestore(); await previous.checkpoint(); await previous.release();
		// Earlier native checkpoints contain a regular startup lock, never a live
		// socket. Restoring that format must still work before any writer starts.
		await rm(path.join(f.dir, 'live'), { recursive: true });
		const engine = createEngine(config, f.options); await engine.acquireRestore();
		expect(await readFile(path.join(control, 'app-server-startup.lock'), 'utf8')).toBe('');
		const server = createServer();
		await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path.join(control, 'app-server-control.sock'), resolve); });
		try {
			await engine.checkpoint(); await engine.release();
			const { manifest } = await savedManifest(f);
			expect(manifest.members.some((file: { path: string }) => file.path.endsWith('app-server-control.sock'))).toBe(false);
			expect(manifest.members.some((file: { path: string }) => file.path.endsWith('app-server-startup.lock'))).toBe(true);
		} finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
		await rm(path.join(f.dir, 'live'), { recursive: true });
		const restored = createEngine(config, f.options); await restored.acquireRestore();
		expect(await readFile(path.join(f.roots.home, '.codex/auth.json'), 'utf8')).toBe('synthetic native account');
		expect(await readFile(path.join(control, 'app-server-startup.lock'), 'utf8')).toBe('');
		expect(await stat(path.join(control, 'app-server-control.sock')).catch(() => null)).toBeNull();
		await restored.release();
	});
	test('excludes only the pinned generated OpenCode dependency tree', async () => {
		const f = await fixture();
		const configRoot = path.join(f.roots.home, '.config/opencode');
		await mkdir(path.join(configRoot, 'node_modules/.bin'), { recursive: true });
		await symlink('../../uuid/bin/uuid', path.join(configRoot, 'node_modules/.bin/uuid'));
		await writeFile(path.join(configRoot, 'opencode.json'), '{"model":"synthetic/provider"}');
		await mkdir(path.join(f.roots.home, '.local/share/opencode'), { recursive: true });
		await writeFile(
			path.join(f.roots.home, '.local/share/opencode/auth.json'),
			'{"fixture":"synthetic"}'
		);
		await mkdir(path.join(f.roots.work, 'node_modules'), { recursive: true });
		await writeFile(path.join(f.roots.work, 'node_modules/operator-file'), 'user-owned');
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await engine.release();
		await rm(path.join(f.dir, 'live'), { recursive: true });
		const replacement = f.engine();
		await replacement.acquireRestore();
		expect(await readFile(path.join(configRoot, 'opencode.json'), 'utf8')).toContain(
			'synthetic/provider'
		);
		expect(
			await readFile(path.join(f.roots.home, '.local/share/opencode/auth.json'), 'utf8')
		).toContain('synthetic');
		expect(await readFile(path.join(f.roots.work, 'node_modules/operator-file'), 'utf8')).toBe(
			'user-owned'
		);
		expect(await stat(path.join(configRoot, 'node_modules')).catch(() => null)).toBeNull();
		await replacement.release();
	});
	test('paused owner is never timed out; confirmed break fences its stale publisher', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'checkpoint');
		const first = f.engine();
		await first.initialize();
		await first.acquireRestore();
		await first.checkpoint();
		const second = f.engine();
		await expect(second.acquireRestore()).rejects.toThrow('owner exists');
		const store = createDirectoryStore(f.config.url);
		const descriptor = await store.readDescriptor();
		await expect(store.breakOwnership(descriptor.value.owner, f.config.instanceId)).rejects.toThrow(
			'confirmed'
		);
		await expect(
			store.breakOwnership(descriptor.value.owner, 'different-instance', { confirmedStopped: true })
		).rejects.toThrow('mismatch');
		// Synthetic operator confirms the fixture has no running native writers.
		await store.breakOwnership(descriptor.value.owner, f.config.instanceId, {
			confirmedStopped: true
		});
		await expect(first.checkpoint()).rejects.toThrow();
		await second.acquireRestore();
		expect(second.status().ready).toBe(true);
		await second.release();
	});
	test('preserves WAL commits, private auth, executable files, repo state and deletions after replacement', async () => {
		const f = await fixture();
		const db = new Database(path.join(f.roots.akmData, 'state.db'));
		db.exec(
			"PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE records(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO records(value) VALUES ('wal-marker')"
		);
		await mkdir(path.join(f.roots.home, '.local/share/opencode'), { recursive: true });
		await writeFile(
			path.join(f.roots.home, '.local/share/opencode/auth.json'),
			'{"synthetic":"not-a-secret"}'
		);
		await mkdir(path.join(f.roots.work, '.git'), { recursive: true });
		await writeFile(path.join(f.roots.work, '.git/HEAD'), 'ref: refs/heads/main');
		await writeFile(path.join(f.roots.work, 'script.sh'), '#!/bin/sh\nexit 0\n');
		await chmod(path.join(f.roots.work, 'script.sh'), 0o700);
		await writeFile(path.join(f.roots.work, 'dependency.lock'), 'preserved');
		await writeFile(path.join(f.roots.stash, 'deleted.txt'), 'delete-before-checkpoint');
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await rm(path.join(f.roots.stash, 'deleted.txt'));
		await engine.checkpoint();
		await engine.release();
		db.close();
		// Only this generated disposable fixture is replaced.
		await rm(path.join(f.dir, 'live'), { recursive: true });
		const replacement = f.engine();
		await replacement.acquireRestore();
		const restored = new Database(path.join(f.roots.akmData, 'state.db'), { readonly: true });
		expect(restored.query('SELECT value FROM records').get()).toEqual({ value: 'wal-marker' });
		restored.close();
		expect(
			await readFile(path.join(f.roots.home, '.local/share/opencode/auth.json'), 'utf8')
		).toContain('not-a-secret');
		expect((await stat(path.join(f.roots.work, 'script.sh'))).mode & 0o700).toBe(0o700);
		expect(await readFile(path.join(f.roots.work, '.git/HEAD'), 'utf8')).toContain('main');
		expect(await readFile(path.join(f.roots.work, 'dependency.lock'), 'utf8')).toBe('preserved');
		expect(await stat(path.join(f.roots.stash, 'deleted.txt')).catch(() => null)).toBeNull();
		await replacement.release();
	});
	test('surviving local state is newer and must not be overwritten', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note.txt'), 'old');
		const first = f.engine();
		await first.initialize();
		await first.acquireRestore();
		await first.checkpoint();
		await writeFile(path.join(f.roots.work, 'note.txt'), 'newer unsaved');
		await first.release();
		const second = f.engine();
		await second.acquireRestore();
		expect(await readFile(path.join(f.roots.work, 'note.txt'), 'utf8')).toBe('newer unsaved');
		await second.release();
	});
	test('receipted mixed storage restores missing files/databases and preserves newer surviving state', async () => {
		const f = await fixture();
		const ephemeral = path.join(f.dir, 'ephemeral');
		await mkdir(ephemeral);
		const extraDatabase = path.join(ephemeral, 'client.sqlite');
		const durableDatabase = path.join(f.roots.akmData, 'state.db');
		for (const file of [extraDatabase, durableDatabase]) {
			const db = new Database(file);
			db.exec("CREATE TABLE marker(value TEXT); INSERT INTO marker VALUES('checkpoint')");
			db.close();
		}
		await writeFile(path.join(ephemeral, 'settings.json'), 'restore this missing account-style file');
		await writeFile(path.join(f.roots.work, 'note.txt'), 'checkpoint');
		const config = { ...f.config, selection: { version: 1, paths: [ephemeral], sqlite: [extraDatabase] } };
		const first = createEngine(config, f.options);
		await first.initialize(); await first.acquireRestore(); await first.checkpoint(); await first.release();
		const newer = new Database(durableDatabase);
		newer.exec("INSERT INTO marker VALUES('newer local commit')"); newer.close();
		await writeFile(path.join(f.roots.work, 'note.txt'), 'newer local text');
		const durableBytes = await readFile(durableDatabase);
		// Only the generated ephemeral portion disappears; native data and the exact receipt survive.
		await rm(ephemeral, { recursive: true });
		const replacement = createEngine(config, f.options);
		await replacement.acquireRestore();
		expect(await readFile(path.join(ephemeral, 'settings.json'), 'utf8')).toBe('restore this missing account-style file');
		expect(await readFile(durableDatabase)).toEqual(durableBytes);
		expect(await readFile(path.join(f.roots.work, 'note.txt'), 'utf8')).toBe('newer local text');
		const restored = new Database(extraDatabase, { readonly: true });
		expect(restored.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
		expect(restored.query('SELECT value FROM marker').get()).toEqual({ value: 'checkpoint' });
		restored.close();
		await replacement.checkpoint(); await replacement.release();
		const { manifest } = await savedManifest(f);
		expect(Object.values(manifest.presence).filter(Boolean)).toHaveLength(2);
	});
	for (const failure of ['unreceipted', 'orphaned SQLite sidecar', 'corrupt object'])
		test(`mixed-storage restore refuses ${failure} before filling any missing target`, async () => {
			const f = await fixture();
			const ephemeral = path.join(f.dir, 'ephemeral'); await mkdir(ephemeral);
			const extraDatabase = path.join(ephemeral, 'client.sqlite');
			const db = new Database(extraDatabase); db.exec('CREATE TABLE marker(value TEXT)'); db.close();
			await writeFile(path.join(ephemeral, 'settings.json'), 'checkpoint');
			await writeFile(path.join(f.roots.work, 'note.txt'), 'checkpoint');
			const config = { ...f.config, selection: { version: 1, paths: [ephemeral], sqlite: [extraDatabase] } };
			const first = createEngine(config, f.options);
			await first.initialize(); await first.acquireRestore(); await first.checkpoint(); await first.release();
			await rm(ephemeral, { recursive: true });
			await writeFile(path.join(f.roots.work, 'note.txt'), 'keep newer surviving content');
			if (failure === 'unreceipted') await rm(f.config.privateDir, { recursive: true });
			else if (failure === 'orphaned SQLite sidecar') {
				await mkdir(ephemeral); await writeFile(`${extraDatabase}-wal`, 'unresolved local WAL');
			} else {
				const { manifest } = await savedManifest(f);
				const member = manifest.members.find((member: { path: string }) => member.path.endsWith('settings.json'));
				await writeFile(path.join(f.dir, 'backup/objects', member.hash), 'corrupted');
			}
			const replacement = createEngine(config, f.options);
			await expect(replacement.acquireRestore()).rejects.toThrow(failure === 'unreceipted' ? 'unreceipted' : failure === 'orphaned SQLite sidecar' ? 'SQLite input type' : 'checksum');
			expect(await stat(extraDatabase).catch(() => null)).toBeNull();
			expect(await stat(path.join(ephemeral, 'settings.json')).catch(() => null)).toBeNull();
			expect(await readFile(path.join(f.roots.work, 'note.txt'), 'utf8')).toBe('keep newer surviving content');
			expect(replacement.status().ready).toBe(false);
		});
	test('initialized database disappearance fails closed', async () => {
		const f = await fixture();
		const db = new Database(path.join(f.roots.akmData, 'state.db'));
		db.exec('CREATE TABLE records(id INTEGER PRIMARY KEY)');
		db.close();
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		await rm(path.join(f.roots.akmData, 'state.db'));
		await expect(engine.checkpoint()).rejects.toThrow('disappeared');
		await engine.release();
	});
	test('new workspace databases are snapshotted; links and invalid instance IDs are rejected', async () => {
		const f = await fixture();
		expect(() => createEngine({ ...f.config, instanceId: '../escape' }, f.options)).toThrow(
			'identity'
		);
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await symlink('/etc/passwd', path.join(f.roots.work, 'escape'));
		await expect(engine.checkpoint()).rejects.toThrow('link');
		await rm(path.join(f.roots.work, 'escape'));
		const db = new Database(path.join(f.roots.work, 'arbitrary.data'));
		db.exec('CREATE TABLE records(id INTEGER PRIMARY KEY)');
		db.close();
		await engine.checkpoint();
		expect((await savedManifest(f)).manifest.members[0].kind).toBe('sqlite');
		await engine.release();
	});
	test('publication failure retains previously accepted generation', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'first');
		const engine = f.engine();
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		const original = engine.status().generation;
		await writeFile(path.join(f.roots.work, 'note'), 'second');
		await mkdir(path.join(f.dir, 'backup/descriptor-mutation'));
		await expect(engine.checkpoint()).rejects.toThrow('busy');
		expect(
			JSON.parse(await readFile(path.join(f.dir, 'backup/descriptor.json'), 'utf8')).generation
		).toBe(original);
		await rm(path.join(f.dir, 'backup/descriptor-mutation'), { recursive: true });
		await engine.release();
	});
	test('a disappearing captured member retains its private ENOENT and the previous accepted checkpoint', async () => {
		const f = await fixture();
		const first = path.join(f.roots.work, 'a-note');
		const missing = path.join(f.roots.work, 'b-private-note');
		await writeFile(first, 'first');
		await writeFile(missing, 'preserved old note');
		const store = createDirectoryStore(f.config.url);
		const engine = createEngine(f.config, { ...f.options, store });
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		const accepted = engine.status().generation;
		const publishedAt = engine.status().lastCheckpointAt;
		await writeFile(first, 'newer content');
		const open = fsPromises.open;
		const capture = spyOn(fsPromises, 'open').mockImplementation(async (target, flags, ...rest) => {
			if (target === first && typeof flags === 'number' && (flags & constants.O_NONBLOCK)) await rm(missing);
			return open(target, flags, ...rest);
		});
		try { await expect(engine.checkpoint()).rejects.toThrow('ENOENT'); }
		finally { capture.mockRestore(); }
		expect(engine.status()).toMatchObject({
			ready: true,
			owned: true,
			generation: accepted,
			lastCheckpointAt: publishedAt,
			failure: 'recovery filesystem failure (ENOENT)',
			checkpointFailure: {
				phase: 'file-capture',
				publication: 'not-attempted',
				previousGeneration: accepted,
				code: 'ENOENT',
				syscall: 'open',
				path: missing,
				memberPath: missing
			}
		});
		expect((await savedManifest(f)).head.value.generation).toBe(accepted);
		await engine.release();
		await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
		const replacement = f.engine();
		await replacement.acquireRestore();
		expect(await readFile(missing, 'utf8')).toBe('preserved old note');
		await replacement.release();
	});
	for (const failurePoint of ['receipt', 'cleanup', 'cas-response'])
		test(`reports ${failurePoint} failure truthfully after descriptor acceptance and restores the accepted content`, async () => {
			const f = await fixture();
			const note = path.join(f.roots.work, 'note');
			await writeFile(note, 'old accepted content');
			const store = createDirectoryStore(f.config.url);
			let inject = false;
			const engine = createEngine(f.config, {
				...f.options,
				store: {
					...store,
					async compareAndSwap(...args) {
						const result = await store.compareAndSwap(...args);
						if (inject) {
							inject = false;
							if (failurePoint === 'receipt')
								await rename(f.config.privateDir, path.join(f.dir, 'retained-private'));
							else if (failurePoint === 'cas-response')
								throw new Error('recovery publication readback failed');
							else {
								// Remove the real capture staging directory after CAS. The
								// explicit non-force cleanup must still report its ENOENT.
								const { readdir } = await import('node:fs/promises');
								for (const name of await readdir(f.config.privateDir))
									if (name.startsWith('capture-'))
										await rm(path.join(f.config.privateDir, name), { recursive: true });
							}
						}
						return result;
					}
				}
			});
			await engine.initialize();
			await engine.acquireRestore();
			await engine.checkpoint();
			const previous = engine.status().generation;
			const previousTick = engine.status().lastCheckpointTick;
			await writeFile(note, 'newly accepted complete content');
			inject = true;
			await expect(engine.checkpoint()).rejects.toThrow(
				failurePoint === 'cas-response' ? 'readback' : 'ENOENT'
			);
			const { head, manifest } = await savedManifest(f);
			expect(head.value.generation).not.toBe(previous);
			expect(engine.status().checkpointFailure).toMatchObject({
				phase:
					failurePoint === 'cleanup'
						? 'staging-cleanup'
						: failurePoint === 'receipt'
							? 'receipt'
							: 'descriptor-publication',
				publication: failurePoint === 'cas-response' ? 'unconfirmed' : 'accepted',
				previousGeneration: previous,
				attemptedGeneration: head.value.generation
			});
			if (failurePoint !== 'cas-response') {
				expect(engine.status().lastCheckpointAt).toBe(manifest.finishedAt);
				expect(engine.status().lastCheckpointTick).toBeGreaterThan(previousTick);
				expect(engine.status().generation).toBe(head.value.generation);
			} else expect(engine.status().generation).toBe(previous);
			await engine.release();
			expect(await stat(path.join(f.dir, 'backup/owner/nonce')).catch(() => null)).toBeNull();
			await rename(path.join(f.dir, 'live'), path.join(f.dir, 'retained-live'));
			const replacement = f.engine();
			await replacement.acquireRestore();
			expect(await readFile(note, 'utf8')).toBe('newly accepted complete content');
			await replacement.checkpoint();
			expect(replacement.status().checkpointFailure).toBeNull();
			await replacement.release();
		});
	test('reports outer operation cleanup failure after successful publication, receipt and explicit staging removal', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'old accepted content');
		const store = createDirectoryStore(f.config.url);
		let inject = false;
		let stage: string | undefined;
		const engine = createEngine(f.config, {
			...f.options,
			store: {
				...store,
				async compareAndSwap(...args) {
					const result = await store.compareAndSwap(...args);
					if (inject) {
						const name = (await readdir(f.config.privateDir)).find((entry) => entry.startsWith('capture-'));
						if (!name) throw new Error('Fixture requires capture staging before publication');
						stage = path.join(f.config.privateDir, name);
					}
					return result;
				}
			},
			async readMounts() {
				// The final boundary check runs after explicit stage removal, but
				// before the outer operation's force-cleanup of its tracked paths.
				if (inject && stage && !(await stat(stage).catch(() => null))) {
					inject = false;
					await chmod(f.config.privateDir, 0o000);
				}
				return readMountInfo();
			}
		});
		await engine.initialize();
		await engine.acquireRestore();
		await engine.checkpoint();
		const previous = engine.status().generation;
		const previousTick = engine.status().lastCheckpointTick;
		await writeFile(path.join(f.roots.work, 'note'), 'new accepted content');
		inject = true;
		try {
			await expect(engine.checkpoint()).rejects.toThrow('EACCES');
			expect(inject).toBe(false);
			const { head, manifest } = await savedManifest(f);
			expect(head.value.generation).not.toBe(previous);
			expect(engine.status()).toMatchObject({
				ready: true, owned: true, generation: head.value.generation,
				lastCheckpointAt: manifest.finishedAt,
				checkpointFailure: { phase: 'operation-cleanup', publication: 'accepted', code: 'EACCES', previousGeneration: previous, attemptedGeneration: head.value.generation }
			});
			expect(engine.status().lastCheckpointTick).toBeGreaterThan(previousTick);
		} finally {
			await chmod(f.config.privateDir, 0o700);
		}
		expect(JSON.parse(await readFile(path.join(f.config.privateDir, 'receipt.json'), 'utf8')).generation).toBe(engine.status().generation);
		await engine.release();
	});
	test('bounds private paths and preserves the original failure when cleanup also fails', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'private data');
		const store = createDirectoryStore(f.config.url);
		const original = Object.assign(new Error('transport-secret-must-not-be-recorded'), {
			code: 'ENOSPC', syscall: 'write', path: `/${'private-'.repeat(2_000)}`,
			dest: 'https://user:secret@example.invalid/path'
		});
		let inject = true;
		const engine = createEngine(f.config, { ...f.options, store: {
			...store,
			async createImmutable(...args) {
				if (inject) {
					inject = false;
					await chmod(f.config.privateDir, 0o000);
					throw original;
				}
				return store.createImmutable(...args);
			}
		} });
		await engine.initialize();
		await engine.acquireRestore();
		try {
			await expect(engine.checkpoint()).rejects.toBe(original);
			expect(engine.status().checkpointFailure).toMatchObject({
				phase: 'object-upload', publication: 'not-attempted', code: 'ENOSPC', syscall: 'write', truncated: true
			});
			const detail = JSON.stringify(engine.status().checkpointFailure);
			expect(Buffer.byteLength(detail)).toBeLessThan(8_192);
			expect(detail).not.toContain('transport-secret');
			expect(detail).not.toContain('https:');
		} finally {
			await chmod(f.config.privateDir, 0o700);
		}
		await engine.checkpoint();
		expect(engine.status().checkpointFailure).toBeNull();
		await engine.release();
	});
	test('essential capture timeout rejects publication without poisoning valid renewal', async () => {
		const f = await fixture();
		await writeFile(path.join(f.roots.work, 'note'), 'essential state');
		const store = createDirectoryStore(f.config.url);
		let renewalError: unknown;
		const engine = createEngine(f.config, {
			...f.options,
			limits: { operationTimeoutMs: 1_500 },
			store: {
				...store,
				async createImmutable(...args) {
					await Bun.sleep(1_600);
					try {
						await engine.renew();
					} catch (error) {
						renewalError = error;
					}
					return store.createImmutable(...args);
				}
			}
		});
		await engine.initialize();
		await engine.acquireRestore();
		await expect(engine.checkpoint()).rejects.toThrow('recovery operation deadline exceeded');
		expect(renewalError).toBeUndefined();
		expect(engine.status().ready).toBe(true);
		expect(engine.status().generation).toBeNull();
		expect((await store.readDescriptor()).value.generation).toBeNull();
		await engine.release();
	});
	test('bounded SQLite subprocess rejects a busy source without publishing', async () => {
		const f = await fixture();
		const db = new Database(path.join(f.roots.akmData, 'state.db'));
		db.exec('CREATE TABLE records(id INTEGER PRIMARY KEY); INSERT INTO records VALUES(1)');
		const engine = createEngine(f.config, { ...f.options, limits: { sqliteTimeoutMs: 30 } });
		await engine.initialize();
		await engine.acquireRestore();
		db.exec('BEGIN EXCLUSIVE; INSERT INTO records VALUES(2)');
		await expect(engine.checkpoint()).rejects.toThrow('deadline');
		expect(engine.status().generation).toBeNull();
		db.exec('ROLLBACK');
		expect(db.query('SELECT COUNT(*) as count FROM records').get()).toEqual({ count: 1 });
		db.close();
		await engine.release();
	});
});

// Fault-injection unit evidence only. Real SDK constructors still parse the
// disposable synthetic account; a scoped client-method spy prevents any network.
async function blobFaultFixture() {
	const dir = await mkdtemp('/tmp/fhold-blob-fault-test-');
	const credential = path.join(dir, 'credential');
	await writeFile(
		credential,
		'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Zml4dHVyZS1rZXk=;BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;',
		{ mode: 0o600 }
	);
	let value = { instanceId: 'fault-fixture', owner: null, epoch: 0, generation: null };
	let token = 1;
	let failRead = false;
	let unknownUpload = false;
	let alreadyAborted = false;
	let uploads = 0;
	let renewals = 0;
	let blockOptionalUpload = false;
	let blockRenewal = false;
	const waitForAbort = (signal) => new Promise((_resolve, reject) => {
		if (signal.aborted) reject({ name: 'AbortError' });
		else signal.addEventListener('abort', () => reject({ name: 'AbortError' }), { once: true });
	});
	const client = {
		async download() {
			if (failRead) throw { statusCode: 500 };
			if (alreadyAborted) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				return {
					contentLength: 1,
					etag: String(token),
					readableStreamBody: new Readable({ read() {} })
				};
			}
			const bytes = Buffer.from(JSON.stringify(value));
			return {
				contentLength: bytes.length,
				etag: String(token),
				readableStreamBody: Readable.from([bytes])
			};
		},
		async upload(bytes, _length, options) {
			if (blockOptionalUpload && options.conditions.ifNoneMatch === '*')
				return waitForAbort(options.abortSignal);
			if (options.conditions.ifMatch !== String(token)) throw { statusCode: 412 };
			uploads++;
			value = JSON.parse(bytes.toString());
			token++;
			if (unknownUpload) {
				unknownUpload = false;
				throw { name: 'AbortError' };
			}
		},
		getBlobLeaseClient() {
			return {
				async acquireLease() {},
				async renewLease(options) {
					renewals++;
					if (blockRenewal) await waitForAbort(options.abortSignal);
				},
				async releaseLease() {}
			};
		}
	};
	const require = createRequire(
		new URL('../containers/assistant/tools/package.json', import.meta.url)
	);
	const { BlobServiceClient } = require('@azure/storage-blob');
	const spy = spyOn(BlobServiceClient.prototype, 'getContainerClient').mockImplementation(() => ({
		getBlockBlobClient: () => client
	}));
	const create = (operationTimeoutMs = 10000) =>
		createBlobStore('azblob://devstoreaccount1/fault-fixture', {
			env: { FH_RECOVERY_CREDENTIAL_FILE: credential, FH_RECOVERY_ALLOW_INSECURE: '1' },
			operationTimeoutMs
		});
	return {
		create,
		restore: () => spy.mockRestore(),
		value: () => value,
		uploads: () => uploads,
		renewals: () => renewals,
		blockOptionalUpload: () => { blockOptionalUpload = true; },
		blockRenewal: () => { blockRenewal = true; },
		failRead: (enabled) => {
			failRead = enabled;
		},
		unknownUpload: () => {
			unknownUpload = true;
		},
		alreadyAborted: () => {
			alreadyAborted = true;
		}
	};
}

describe('Blob ownership fault regressions (no-network unit evidence)', () => {
	test('optional transfers do not wait on a hanging essential renewal; later ownership uncertainty stays fail-closed', async () => {
		const fixture = await blobFaultFixture();
		let now = 0;
		const monotonic = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const store = await fixture.create(30);
			const owner = await store.acquire(); const head = await store.readDescriptor(); await store.claim(head.token, owner);
			now = 11_000; fixture.blockRenewal(); fixture.blockOptionalUpload();
			const bytes = Buffer.from('optional-cache'); const hash = createHash('sha256').update(bytes).digest('hex');
			const began = Date.now();
			await expect(store.createImmutable(`objects/${hash}`, bytes, owner, { signal: AbortSignal.timeout(5) })).rejects.toThrow();
			expect(Date.now() - began).toBeLessThan(500);
			expect(fixture.renewals()).toBe(0);
			// Essential renewal retries its own bounded attempts within the
			// remaining ownership window, independent of the optional transfer.
			now = 44_900;
			const renewalBegan = Date.now();
			await expect(store.renew(owner)).rejects.toThrow();
			expect(fixture.renewals()).toBeGreaterThan(1);
			expect(Date.now() - renewalBegan).toBeLessThan(500);
			await expect(store.compareAndSwap(String(head.token), { ...head.value, generation: 'unsafe' }, owner)).rejects.toThrow('ownership lost');
			expect(fixture.value().generation).toBeNull();
		} finally { monotonic.mockRestore(); fixture.restore(); }
	});
	test('a paused owner crossing its monotonic safety window cannot publish, clear HEAD or reacquire', async () => {
		const fixture = await blobFaultFixture();
		let now = 0;
		const monotonic = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const store = await fixture.create();
			const owner = await store.acquire();
			let head = await store.readDescriptor();
			head = await store.claim(head.token, owner);
			now = 45001;
			await expect(
				store.compareAndSwap(head.token, { ...head.value, generation: 'stale' }, owner)
			).rejects.toThrow('ownership lost');
			await expect(store.release(owner)).rejects.toThrow('ownership lost');
			expect(fixture.value().owner).toBe(owner.nonce);
			expect(fixture.uploads()).toBe(1);
			const replacement = await fixture.create();
			await expect(replacement.acquire()).rejects.toThrow('no automatic takeover');
		} finally {
			monotonic.mockRestore();
			fixture.restore();
		}
	});
	test('wrong owner does not poison the valid owner and unknown-success CAS is reconciled', async () => {
		const fixture = await blobFaultFixture();
		let store: Awaited<ReturnType<typeof createBlobStore>> | undefined;
		let owner: { nonce: string } | undefined;
		try {
			store = await fixture.create();
			owner = await store.acquire();
			let head = await store.readDescriptor();
			head = await store.claim(head.token, owner);
			await expect(store.renew({ nonce: 'not-the-owner' })).rejects.toThrow('ownership lost');
			await expect(store.renew(owner)).resolves.toEqual(owner);
			fixture.unknownUpload();
			const accepted = await store.compareAndSwap(
				head.token,
				{ ...head.value, generation: 'synthetic-generation' },
				owner
			);
			expect(accepted.value.generation).toBe('synthetic-generation');
			expect(fixture.uploads()).toBe(2);
		} finally {
			if (store && owner) await store.release(owner);
			fixture.restore();
		}
	});
	test('failed release stops own renewal and expired owners cannot publish or clear HEAD', async () => {
		const fixture = await blobFaultFixture();
		let store: Awaited<ReturnType<typeof createBlobStore>> | undefined;
		let owner: { nonce: string } | undefined;
		try {
			store = await fixture.create();
			owner = await store.acquire();
			const head = await store.readDescriptor();
			await store.claim(head.token, owner);
			fixture.failRead(true);
			await expect(store.release(owner)).rejects.toThrow('unavailable');
			fixture.failRead(false);
			await expect(store.renew(owner)).rejects.toThrow('ownership lost');
			expect(fixture.value().owner).toBe(owner.nonce);
			expect(fixture.uploads()).toBe(1);
		} finally {
			fixture.restore();
		}
	});
	test('an already-aborted download signal destroys an otherwise hanging body', async () => {
		const fixture = await blobFaultFixture();
		try {
			const store = await fixture.create(1);
			fixture.alreadyAborted();
			await expect(store.readDescriptor()).rejects.toThrow('deadline');
		} finally {
			fixture.restore();
		}
	}, 1000);
});
