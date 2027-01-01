import { afterEach, describe, expect, it } from 'bun:test';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../plugins/fhold/scripts/activity.mjs';

const temporary: string[] = [];
const home = () => {
	const path = mkdtempSync(join(tmpdir(), 'fhold-runtime-test-'));
	temporary.push(path);
	return path;
};
afterEach(() => {
	for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('Assistant readiness and optional-feature degradation', () => {
	it('keeps a usable authenticated agent healthy when scheduling fails', async () => {
		const root = home();
		writeFileSync(join(root, 'fhold-keyring'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
		writeFileSync(join(root, 'fhold-keepalive'), `#!/bin/sh\nexec '${process.execPath}' '${new URL('../plugins/fhold/scripts/activity.mjs', import.meta.url).pathname}' "$@"\n`, { mode: 0o755 });
		initialize({}, root);
		const script = join(import.meta.dir, '../containers/assistant/healthcheck.sh');
		const server = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch: (request) =>
				request.headers.get('authorization') ===
				`Basic ${Buffer.from('opencode:fixture-only').toString('base64')}`
					? new Response('{}')
					: new Response('Unauthorized', { status: 401 })
		});
		const run = async (extra: Record<string, string> = {}) => {
			const child = Bun.spawn(['bash', script], {
				env: {
					...process.env,
					PATH: `${root}:${process.env.PATH}`,
					FH_RUNTIME_DIR: root,
					FH_SCHEDULER_ENABLED: '1',
					FH_RECOVERY_URL: '',
					FH_KEEPALIVE_URL: '',
					FH_CODEX_REMOTE: '0',
					FH_CLAUDE_REMOTE: '0',
					OPENCODE_PORT: String(server.port),
					OPENCODE_SERVER_PASSWORD: 'fixture-only',
					...extra
				},
				stdin: 'ignore',
				stdout: 'pipe',
				stderr: 'ignore',
				timeout: 2000,
				killSignal: 'SIGKILL'
			});
			const exitCode = await child.exited;
			// A killed or timed-out shell is not a successful unhealthy-state check.
			expect(child.signalCode).toBeNull();
			return { exitCode, output: await new Response(child.stdout).text() };
		};
		try {
			expect((await run()).exitCode).toBe(1);
			writeFileSync(join(root, 'assistant.pid'), String(process.pid));
			writeFileSync(join(root, 'scheduler.pid'), '999999999');
			const dead = await run();
			expect(dead.exitCode).toBe(0);
			expect(dead.output).toContain('degraded: Scheduled tasks');
			writeFileSync(join(root, 'scheduler.pid'), String(process.pid));
			expect(await run()).toEqual({ exitCode: 0, output: '' });
			// Every degraded diagnostic is reported, in a stable order.
			writeFileSync(join(root, 'degraded-activity'), 'activity warning');
			writeFileSync(join(root, 'degraded-akm-assets'), 'asset warning');
			writeFileSync(join(root, 'degraded-akm-index'), 'index warning');
			expect(await run()).toEqual({
				exitCode: 0,
				output:
					'fhold: degraded: activity warning\nfhold: degraded: asset warning\nfhold: degraded: index warning\n'
			});
			rmSync(join(root, 'degraded-activity'));
			rmSync(join(root, 'degraded-akm-assets'));
			rmSync(join(root, 'degraded-akm-index'));
			// The resolved policy, not a configured URL, controls heartbeat health.
			const env = { FH_SCHEDULER_ENABLED: '0', FH_KEEPALIVE_URL: 'https://example.invalid/' };
			rmSync(join(root, 'scheduler.pid'));
			for (const mode of [undefined, 'off']) {
				initialize({ ...env, FH_KEEPALIVE_MODE: mode }, root);
				expect(await run(env)).toEqual({ exitCode: 0, output: '' });
			}
			for (const mode of ['confirmed', 'aggressive']) {
				initialize({ ...env, FH_KEEPALIVE_MODE: mode }, root);
				writeFileSync(join(root, 'keepalive-status.json'), JSON.stringify({ activity: 'unknown', degraded: true, sent: mode === 'aggressive', checkedAt: new Date().toISOString() }));
				const unknown = await run(env);
				expect(unknown.exitCode).toBe(0);
				expect(unknown.output).toContain('Keep-alive needs attention');
				expect(unknown.output).toContain('Keep-alive is unavailable');
			}
			rmSync(join(root, 'keepalive.json'));
			expect((await run(env)).output).toContain('Keep-alive needs attention');
			writeFileSync(join(root, 'assistant.pid'), '999999999');
			expect((await run()).exitCode).not.toBe(0);
		} finally {
			server.stop(true);
		}
	});
});

describe('crontab shim', () => {
	it('replaces the watched crontab atomically and explains a missing spool', () => {
		const root = home();
		const spool = join(root, 'crontabs');
		const script = join(root, 'crontab');
		writeFileSync(
			script,
			readFileSync(join(import.meta.dir, '../containers/assistant/crontab.sh'), 'utf8').replace(
				'dir=/tmp/fhold-crontabs',
				`dir=${spool}`
			)
		);
		const crontab = (args: string[], stdin = '') =>
			Bun.spawnSync(['sh', script, ...args], { stdin: Buffer.from(stdin), stdout: 'pipe', stderr: 'pipe' });
		const missing = crontab(['-'], '* * * * * true\n');
		expect(missing.exitCode).toBe(1);
		expect(missing.stderr.toString()).toContain('is missing; the Assistant scheduler is not running');
		mkdirSync(spool);
		writeFileSync(join(spool, 'fhold'), 'old\n');
		const before = statSync(join(spool, 'fhold')).ino;
		expect(crontab(['-'], 'new\n').exitCode).toBe(0);
		expect(readFileSync(join(spool, 'fhold'), 'utf8')).toBe('new\n');
		// A new inode, never a truncated file that Supercronic could read half-written.
		expect(statSync(join(spool, 'fhold')).ino).not.toBe(before);
		writeFileSync(join(root, 'source'), 'from file\n');
		expect(crontab([join(root, 'source')]).exitCode).toBe(0);
		expect(crontab(['-l']).stdout.toString()).toBe('from file\n');
		expect(readdirSync(spool)).toEqual(['fhold']);
	});
});

describe('optional AKM integration failures', () => {
	const diagnostics = (root: string) =>
		readdirSync(root)
			.filter((name) => name.startsWith('degraded-knowledge-'))
			.map((name) => readFileSync(join(root, name), 'utf8'));
	async function plugin(
		upstream: string,
		run: (
			create: (
				directory?: string,
				hooks?: Map<string, (input: unknown) => unknown>
			) => Promise<() => Promise<void>>,
			hooks: Map<string, (input: unknown) => unknown>,
			root: string
		) => Promise<void>
	) {
		const root = home();
		const { createRequire } = await import('node:module');
		const require = createRequire(new URL('../plugins/fhold/package.json', import.meta.url));
		const effectPath = require.resolve('effect');
		const { Effect, Exit, Scope, Stream } = await import(effectPath);
		const dependency = join(root, 'upstream.mjs');
		writeFileSync(dependency, `import { Effect } from ${JSON.stringify(effectPath)};\n${upstream}`);
		const source = readFileSync(join(import.meta.dir, '../plugins/fhold/knowledge.js'), 'utf8')
			.replace(
				"'@opencode/plugin/effect'",
				JSON.stringify(
					import.meta.resolve('../plugins/fhold/node_modules/@opencode/plugin/dist/effect/index.js')
				)
			)
			.replace("'effect'", JSON.stringify(effectPath))
			.replace("'akm-opencode-v2'", JSON.stringify(dependency))
			.replace(
				"'./scripts/runtime.mjs'",
				JSON.stringify(new URL('../plugins/fhold/scripts/runtime.mjs', import.meta.url).href)
			);
		const entry = join(root, 'plugin.mjs');
		writeFileSync(entry, source);
		const previous = process.env.FH_RUNTIME_DIR;
		process.env.FH_RUNTIME_DIR = root;
		writeFileSync(join(root, 'assistant.pid'), `${process.pid}\n`);
		const hooks = new Map<string, (input: unknown) => unknown>();
		const closes = new Set<() => Promise<void>>();
		try {
			const definition = (await import(entry)).default;
			await run(
				async (directory = '/work', registered = hooks) => {
					const scope = await Effect.runPromise(Scope.make());
					const close = async () => {
						closes.delete(close);
						await Effect.runPromise(Scope.close(scope, Exit.void));
					};
					closes.add(close);
					const context = {
						location: { directory },
						event: { subscribe: () => Stream.never },
						session: {
							get: ({ sessionID }: { sessionID: string }) =>
								Effect.succeed({
									agent: 'custom',
									...(sessionID === 'remote'
										? { metadata: { fholdGuardian: {}, fholdGuardianKnowledge: false } }
										: {})
								}),
							hook: (name: string, hook: (input: unknown) => unknown) =>
								Effect.sync(() => registered.set(name, (input) => Effect.runPromise(hook(input))))
						}
					};
					await Effect.runPromise(Scope.provide(scope)(definition.effect(context)));
					return close;
				},
				hooks,
				root
			);
		} finally {
			for (const close of closes) await close();
			if (previous === undefined) delete process.env.FH_RUNTIME_DIR;
			else process.env.FH_RUNTIME_DIR = previous;
		}
	}
	it('reports failed initialization without rejecting native plugin startup', async () => {
		await plugin(
			'export default {effect: () => Effect.fail(Error("private-upstream-payload"))}',
			async (create, _hooks, root) => {
				await create();
				const [warning] = diagnostics(root);
				expect(warning).toContain('Knowledge integration is unavailable');
				expect(warning).not.toContain('private-upstream-payload');
			}
		);
	});
	it('isolates failed native hooks, preserves the warning when limited Guardian turns skip, and clears it on recovery', async () => {
		await plugin(
			'export default {effect: ctx => ctx.session.hook("context", input => input.fail ? Effect.fail(Error("private-upstream-payload")) : Effect.void)}',
			async (create, hooks, root) => {
				await create();
				const hook = hooks.get('context')!;
				await hook({ sessionID: 'owner', agent: 'build', fail: true });
				expect(diagnostics(root)).toHaveLength(1);
				await hook({ sessionID: 'remote', agent: 'remote' });
				expect(diagnostics(root)).toHaveLength(1);
				await hook({ sessionID: 'owner', agent: 'build' });
				expect(diagnostics(root)).toHaveLength(0);
			}
		);
	});
	it('keeps knowledge warnings with the managed plugin instance that recorded them', async () => {
		await plugin(
			'export default {effect: ctx => ctx.session.hook("context", input => input.fail ? Effect.fail(Error("private")) : Effect.void)}',
			async (create, hooks, root) => {
				const close = await create();
				const ownerHook = hooks.get('context')!;
				const other = new Map<string, (input: unknown) => unknown>();
				await ownerHook({ sessionID: 'owner', fail: true });
				await create('/other', other);
				await other.get('context')!({ sessionID: 'other' });
				expect(diagnostics(root)).toHaveLength(1);

				writeFileSync(join(root, 'assistant.pid'), `${process.pid + 1}\n`);
				await create('/work', other);
				await other.get('context')!({ sessionID: 'cli', fail: true });
				await other.get('context')!({ sessionID: 'cli' });
				expect(diagnostics(root)).toHaveLength(1);
				await close();
				// A hook already in flight when its location closed cannot restore the warning.
				await ownerHook({ sessionID: 'owner', fail: true });
				expect(diagnostics(root)).toHaveLength(0);
			}
		);
	});
});

describe('published AKM scheduler compatibility', () => {
	// Real native CLI calls each retain their 30s subprocess deadline;
	// Bun's default 5s whole-test deadline is too short under full-suite load.
	it('uses native host-local activation without modifying task source for pause/resume', () => {
		const root = home();
		const bin = join(root, 'bin');
		const config = join(root, 'config');
		const knowledge = join(root, 'knowledge');
		for (const path of [bin, config, knowledge]) mkdirSync(path);
		const settings = JSON.parse(
			readFileSync(join(import.meta.dir, '../packages/skeleton/config/akm/config.json'), 'utf8')
		);
		// The host fixture has its own content roots; the image uses /stash and
		// /fhold-bundle. Keep the same native bundle/component schema in both.
		settings.bundles.stash.path = knowledge;
		settings.bundles.fhold.path = join(import.meta.dir, '../packages/skeleton/system/assistant');
		writeFileSync(join(config, 'config.json'), JSON.stringify(settings));
		const crontab = join(bin, 'crontab');
		writeFileSync(
			crontab,
			`#!/usr/bin/env bun\nimport { existsSync, readFileSync, writeFileSync } from 'node:fs';\nconst path = process.env.FH_TEST_CRONTAB;\nconst arg = process.argv[2];\nif (arg === '-l') { if (existsSync(path)) process.stdout.write(readFileSync(path)); }\nelse { writeFileSync(path, arg === '-' ? await Bun.stdin.text() : readFileSync(arg)); }\n`
		);
		chmodSync(crontab, 0o755);
		const configFile = join(config, 'config.json');
		const helper = join(import.meta.dir, '../containers/assistant/fhold-task.mjs');
		const toolsBin = join(import.meta.dir, '../containers/assistant/tools/node_modules/.bin');
		const env = {
			...process.env,
			HOME: root,
			AKM_CONFIG_DIR: config,
			AKM_CACHE_DIR: join(root, 'cache'),
			AKM_DATA_DIR: join(root, 'data'),
			AKM_STATE_DIR: join(root, 'state'),
			PATH: `${bin}:${toolsBin}:${process.env.PATH ?? ''}`,
			FH_KNOWLEDGE_DIR: knowledge,
			FH_TEST_CRONTAB: join(root, 'crontab'),
			TZ: 'America/Chicago'
		};
		const runWith = (overrides: Record<string, string>, ...args: string[]) =>
			Bun.spawnSync([process.execPath, helper, ...args], {
				env: { ...env, ...overrides },
				stdout: 'pipe',
				stderr: 'pipe',
				timeout: 30000
			});
		const run = (...args: string[]) => runWith({}, ...args);
		const akm = (...args: string[]) =>
			Bun.spawnSync(['akm', ...args], { env, stdout: 'pipe', stderr: 'pipe', timeout: 30000 });
		// AKM's native crontab sync preserves the entrypoint's environment header
		// and keep-alive line.
		const header = '# fhold managed environment\nSHELL=/bin/bash';
		const keepalive = '*/20 * * * * * * /usr/local/bin/fhold-keepalive tick';
		writeFileSync(env.FH_TEST_CRONTAB, `${header}\n${keepalive}\n`);
		// The boot sync installs AKM's dispatch row; later task syncs keep it.
		const dispatch = '# akm:task dispatch BEGIN';
		expect(akm('doctor', 'scheduler', 'sync', '--dispatch', '--rebind').exitCode).toBe(0);
		expect(readFileSync(env.FH_TEST_CRONTAB, 'utf8')).toContain(dispatch);
		const created = run(
			'create',
			'published-check',
			'--schedule',
			'* * * * *',
			'--prompt',
			'Return an acceptance marker'
		);
		expect(new TextDecoder().decode(created.stderr)).not.toContain('error');
		expect(created.exitCode).toBe(0);
		// AKM reads never build the index and akm import --type task does not
		// index the file it writes; listing shows tasks as of the last build.
		expect(
			Bun.spawnSync(['akm', 'index', '--format', 'json', '-q'], {
				env,
				timeout: 30000
			}).exitCode
		).toBe(0);
		const listed = akm('search', '--type', 'task', '--format', 'json');
		expect(listed.stderr.toString()).not.toContain('error');
		expect(listed.exitCode).toBe(0);
		expect(listed.stdout.toString()).toContain('tasks/published-check');
		const source = readFileSync(join(knowledge, 'tasks', 'published-check.yml'), 'utf8');
		expect(source).not.toContain('enabled:');
		expect(Bun.YAML.parse(source)).toMatchObject({ version: '5-beta.1', prompt: 'Return an acceptance marker' });
		expect(run('create', 'published-check', '--schedule', '@daily', '--prompt', 'Must not overwrite').exitCode).not.toBe(0);
		expect(readFileSync(join(knowledge, 'tasks', 'published-check.yml'), 'utf8')).toBe(source);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toHaveLength(1);
		const ref = 'stash//tasks/published-check';
		const shown = akm('show', ref);
		expect(shown.exitCode).toBe(0);
		expect(shown.stdout.toString()).toContain('Return an acceptance marker');
		expect(akm('task', 'disable', ref).exitCode).toBe(0);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toEqual([]);
		expect(akm('task', 'enable', ref).exitCode).toBe(0);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toHaveLength(1);
		expect(readFileSync(join(knowledge, 'tasks', 'published-check.yml'), 'utf8')).toBe(source);
		mkdirSync(join(knowledge, 'imported-tasks'));
		const staged = join(knowledge, 'imported-tasks', 'adopted-check.yml');
		const quotedSource = source
			.replace(/^uses:.*$/m, 'uses: "akm/command"')
			.replace(/^engine:.*$/m, 'engine: "scheduled"');
		writeFileSync(staged, quotedSource);
		const adopted = run('adopt', staged);
		expect(adopted.stderr.toString()).not.toContain('fhold-task:');
		expect(adopted.exitCode).toBe(0);
		expect(readFileSync(staged, 'utf8')).toBe(quotedSource);
		expect(readFileSync(join(knowledge, 'tasks', 'adopted-check.yml'), 'utf8')).toBe(quotedSource);
		const activated = JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled as Array<
			string | { ref: string }
		>;
		expect(
			activated.some((entry) =>
				(typeof entry === 'string' ? entry : entry.ref).endsWith('/adopted-check')
			)
		).toBe(false);
		expect(run('adopt', staged).exitCode).not.toBe(0);
		expect(readFileSync(join(knowledge, 'tasks', 'adopted-check.yml'), 'utf8')).toBe(quotedSource);
		// Native grammar includes shell/workflow targets. Imports stay paused even
		// when a stale host-local choice still names the not-yet-present source.
		const marker = join(root, 'native-import-ran');
		const shell = join(knowledge, 'imported-tasks', 'native-shell.yml');
		const shellSource = `version: 4\nrun: ${JSON.stringify(`echo imported > ${marker}`)}\nschedule: "* * * * *"\n`;
		writeFileSync(shell, shellSource);
		const stale = JSON.parse(readFileSync(configFile, 'utf8'));
		stale.scheduler.enabled.push('stash//tasks/native-shell');
		writeFileSync(configFile, JSON.stringify(stale));
		expect(run('adopt', shell).exitCode).toBe(0);
		expect(existsSync(marker)).toBe(false);
		expect(readFileSync(shell, 'utf8')).toBe(shellSource);
		expect(readFileSync(join(knowledge, 'tasks', 'native-shell.yml'), 'utf8')).toBe(shellSource);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toEqual([ref]);
		expect(akm('run', 'tasks/native-shell').exitCode).toBe(0);
		expect(readFileSync(marker, 'utf8').trim()).toBe('imported');
		const history = akm('doctor', 'log', '--task', 'stash//tasks/native-shell', '--format', 'json');
		expect(history.exitCode).toBe(0);
		expect(JSON.parse(history.stdout.toString()).rows).toHaveLength(1);
		expect(history.stderr.toString()).not.toContain('deprecated');
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toEqual([ref]);
		for (const [name, invalid] of [
			['invalid-yaml', 'version: 4\nrun: [unterminated'],
			['invalid-native-source', source.replace(/^version:.*$/m, 'version: 999')]
		]) {
			const file = join(knowledge, 'imported-tasks', `${name}.yml`);
			writeFileSync(file, invalid);
			expect(run('adopt', file).exitCode).not.toBe(0);
			expect(readFileSync(file, 'utf8')).toBe(invalid);
			expect(existsSync(join(knowledge, 'tasks', `${name}.yml`))).toBe(false);
			expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toHaveLength(1);
		}
		expect(run('remove', 'published-check').exitCode).toBe(0);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toEqual([]);
		expect(existsSync(join(knowledge, 'tasks', 'published-check.yml'))).toBe(false);
		expect(readFileSync(env.FH_TEST_CRONTAB, 'utf8')).toContain(header);
		expect(readFileSync(env.FH_TEST_CRONTAB, 'utf8')).toContain(keepalive);
		expect(readFileSync(env.FH_TEST_CRONTAB, 'utf8')).toContain(dispatch);
		expect(readFileSync(env.FH_TEST_CRONTAB, 'utf8').match(/# akm:task \S+ BEGIN/g)).toEqual([dispatch]);
		// Native writes may target a different bundle from unqualified reads.
		// Creation must activate the imported ref, leaving the default untouched.
		const writeBundle = join(root, 'write-bundle');
		mkdirSync(writeBundle);
		const alternate = JSON.parse(readFileSync(configFile, 'utf8'));
		alternate.bundles.other = { path: writeBundle, writable: true, components: { main: { adapter: 'akm' } } };
		alternate.defaultWriteTarget = 'other';
		writeFileSync(configFile, JSON.stringify(alternate));
		const alternateCreated = run('create', 'alternate', '--schedule', '@daily', '--prompt', 'Use the native write target');
		expect(alternateCreated.exitCode).toBe(0);
		expect(existsSync(join(knowledge, 'tasks', 'alternate.yml'))).toBe(false);
		expect(existsSync(join(writeBundle, 'tasks', 'alternate.yml'))).toBe(true);
		expect(JSON.parse(readFileSync(configFile, 'utf8')).scheduler.enabled).toEqual(['other//tasks/alternate']);
		expect(akm('task', 'disable', 'other//tasks/alternate').exitCode).toBe(0);
		// Removal resolves the same native write bundle, not the knowledge root.
		expect(run('remove', 'alternate').exitCode).toBe(0);
		expect(existsSync(join(writeBundle, 'tasks', 'alternate.yml'))).toBe(false);
		expect(readdirSync(join(writeBundle, 'disabled-tasks'))).toEqual([
			expect.stringMatching(/^alternate-.*\.yml$/)
		]);
		expect(existsSync(join(knowledge, 'disabled-tasks'))).toBe(true);
		// Native enable returns sync failures as data. fhold create must also
		// check native sync's exit status and preserve the source for repair.
		const failed = runWith(
			{ FH_TEST_CRONTAB: join(root, 'missing', 'crontab') },
			'create', 'unschedulable', '--schedule', '@daily', '--prompt', 'Cannot be installed'
		);
		expect(failed.exitCode).not.toBe(0);
		expect(existsSync(join(writeBundle, 'tasks', 'unschedulable.yml'))).toBe(true);
		expect(akm('task', 'disable', 'other//tasks/unschedulable').exitCode).toBe(0);
		// Exercise the actual entrypoints used by passive host diagnostics. Usage
		// capture is left enabled, so suppressing it globally cannot hide writes.
		const snapshot = () => {
			const files: Record<string, string> = {};
			function visit(directory: string) {
				if (!existsSync(directory)) return;
				for (const entry of readdirSync(directory, { withFileTypes: true })) {
					const file = join(directory, entry.name);
					if (entry.isDirectory()) visit(file);
					else if (entry.isFile() && !entry.name.endsWith('-shm')) {
						const bytes = readFileSync(file);
						// SQLite read-only opens may create an empty WAL coordination
						// file. Nonempty WAL and every other durable byte must match.
						if (entry.name.endsWith('-wal') && bytes.length === 0) continue;
						files[file] = createHash('sha256').update(bytes).digest('hex');
					}
				}
			}
			for (const directory of [config, knowledge, writeBundle, env.AKM_DATA_DIR, env.AKM_STATE_DIR]) visit(directory);
			return files;
		};
		const before = snapshot();
		for (const command of [
			['akm', 'doctor', '--read-only', '--no-probe', '--format', 'json', '--quiet'],
			['akm', 'migrate', 'status', '--read-only', '--format', 'json', '--quiet']
		]) {
			const inspected = Bun.spawnSync(command, { env, cwd: root, stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
			expect([0, 1, 4]).toContain(inspected.exitCode);
			const report = JSON.parse(inspected.stdout.toString());
			const doctor = command[1] === 'doctor';
			expect(report.schemaVersion).toBe(doctor ? 3 : 1);
			if (doctor) {
				expect(report.scheduler.bindings).toBeArray();
				expect(report.scheduler.warnings).toBeArray();
			}
			expect(snapshot()).toEqual(before);
		}
	}, 160_000);
});
