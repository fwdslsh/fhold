import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	createFholdState,
	installHome,
	readStackConfig,
	restartStatus,
	writeStackConfig
} from '@fhold/lib';
import {
	requireRestart
} from '../../../lib/src/control-plane/restart-status.js';

const roots: string[] = [];
const repository = join(import.meta.dir, '../../../..');
const cli = join(import.meta.dir, '../main.ts');

function inventory(directory: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			result[`${entry.name}/`] = 'directory';
			for (const [child, hash] of Object.entries(inventory(path)))
				result[`${entry.name}/${child}`] = hash;
		} else
			result[entry.name] = entry.isSymbolicLink()
				? readlinkSync(path)
				: createHash('sha256').update(readFileSync(path)).digest('hex');
	}
	return result;
}

async function fixture(port = 4096) {
	const root = mkdtempSync(join(tmpdir(), 'fhold-task-lifecycle-'));
	roots.push(root);
	const home = join(root, 'home');
	await installHome({ homeDir: home, name: 'task-lifecycle-test', automaticPorts: true });
	const config = readStackConfig(home);
	if (!config.ok) throw new Error(config.error);
	config.config.assistant.timezone = 'Pacific/Honolulu';
	config.config.gateway.enabled = true;
	config.config.portals.slack.enabled = true;
	writeStackConfig(home, config.config);
	requireRestart(home);
	const staged = join(home, 'knowledge/imported-tasks');
	mkdirSync(staged, { recursive: true });
	writeFileSync(join(staged, 'sample.yml'), 'version: 4\nrun: echo sample\n');
	expect(restartStatus(home).required).toBe(true);
	const calls = join(root, 'docker-calls.jsonl');
	writeFileSync(calls, '');
	const docker = join(root, 'docker');
	// Real subprocess boundary: allow ownership inspection and execution only.
	// Any lifecycle/preflight path fails instead of touching the real daemon.
	writeFileSync(
		docker,
		`#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[0] === 'ps') { console.log('fixture-assistant'); process.exit(0); }
if (args[0] === 'inspect') {
  if (args.includes('{{json .State.Health.Log}}')) { console.log('[]'); process.exit(0); }
  if (args.some(arg => arg.includes('.NetworkSettings.Ports'))) {
    console.log(JSON.stringify({id:'fixture-assistant',home:${JSON.stringify(createFholdState(home).stackDir)},ports:{'4096/tcp':[{HostIp:'127.0.0.1',HostPort:${JSON.stringify(String(port))}}]}}));
    process.exit(0);
  }
  console.log(JSON.stringify({'com.docker.compose.project.working_dir': ${JSON.stringify(createFholdState(home).stackDir)}}));
  process.exit(0);
}
if (args[0] === 'compose' && args.includes('ps')) {
  console.log(JSON.stringify({Service:'assistant',State:process.env.TASK_TEST_RUNTIME === 'stopped' ? 'exited' : 'running',ID:'fixture-assistant',Image:'fixture:existing'}));
  process.exit(0);
}
if (args[0] === 'compose' && args.includes('logs') && !args.includes('exec')) { console.log('existing runtime log'); process.exit(0); }
if (args[0] === 'exec' && args.includes('fhold-remote-setup')) {
  console.log(JSON.stringify({error:'Fixture sign-in cancelled'})); process.exit(1);
}
if (args[0] !== 'compose' || !args.includes('exec')) {
  console.error('Unexpected lifecycle or reconciliation command'); process.exit(79);
}
if (process.env.TASK_TEST_RUNTIME === 'stopped') {
  console.error('service "assistant" is not running'); process.exit(1);
}
if (process.env.TASK_TEST_RUNTIME === 'failed') {
  console.error('native task lookup failed'); process.exit(7);
}
if (args.includes('printenv')) { console.log(process.env.TEST_REMOTE_STARTUP); process.exit(0); }
const start = args.findIndex((arg, index) => args[index - 1] === 'assistant' && (arg === 'fhold-task' || arg === 'akm'));
if (start < 0) {
  if (args.includes('fhold-codex-recall.mjs')) {
    console.log(JSON.stringify({status:'ready',digest:'a'.repeat(64),hooks:[{key:'akm',hash:'hash',event:'sessionStart',command:'fixture-hook',sourcePath:'/fixture',enabled:true,trust:'trusted'}]}));
  } else if (args.includes('fhold-remote') && args.includes('logs')) console.log('https://claude.ai/code/fixture');
  else console.log(JSON.stringify({state:'running',pairingCode:'synthetic-code'}));
  process.exit(0);
}
console.log(JSON.stringify({taskArguments: args.slice(start)}));
`,
		{ mode: 0o700 }
	);
	return { root, home, calls, docker, staged, liveRemote: '1', before: inventory(home) };
}

async function run(
	f: Awaited<ReturnType<typeof fixture>>,
	args: string[],
	runtime = 'running',
	task = true,
	interactive = false
) {
	const command = ['--name', f.home, ...(task ? ['task'] : []), ...args];
	const child = Bun.spawn({
		cmd: interactive
			? [
					process.execPath,
					'-e',
					`Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});const {main}=await import(${JSON.stringify(cli)});try{await main(${JSON.stringify(command)});}catch(error){console.error(error.message);process.exitCode=1;}`
				]
			: process.env.FH_TASK_TEST_CLI
				? [process.env.FH_TASK_TEST_CLI, ...command]
				: [process.execPath, cli, ...command],
		env: {
			...process.env,
			FH_REPO_ROOT: repository,
			FH_DOCKER_BIN: f.docker,
			TASK_TEST_RUNTIME: runtime,
			TEST_REMOTE_STARTUP: f.liveRemote
		},
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text()
	]);
	return { exitCode, stdout, stderr };
}

function manage(
	f: Awaited<ReturnType<typeof fixture>>,
	input: Record<string, unknown>,
	runtime: string
) {
	const result = Bun.spawnSync({
		cmd: process.env.FH_TASK_TEST_CLI
			? [process.env.FH_TASK_TEST_CLI, 'hosting', 'session']
			: [process.execPath, cli, 'hosting', 'session'],
		env: {
			...process.env,
			FH_REPO_ROOT: repository,
			FH_DOCKER_BIN: f.docker,
			TASK_TEST_RUNTIME: runtime
		},
		stdin: Buffer.from(
			`${JSON.stringify({ id: 1, homeDir: f.home, operation: 'agent.remote', input })}\n`
		),
		stdout: 'pipe',
		stderr: 'pipe'
	});
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	return result.stdout
		.toString()
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
		.find((value) => value.id === 1);
}

function unchanged(f: Awaited<ReturnType<typeof fixture>>, expectExec = true) {
	expect(inventory(f.home)).toEqual(f.before);
	expect(restartStatus(f.home).required).toBe(true);
	const commands = readFileSync(f.calls, 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
	if (expectExec) expect(commands.some((args) => args.includes('exec'))).toBe(true);
	expect(
		commands.every(
			(args) =>
				['ps', 'inspect'].includes(args[0]) ||
				(args[0] === 'compose' &&
					['exec', 'ps', 'logs'].some((command) => args.includes(command))) ||
				(args[0] === 'exec' && args.includes('fhold-remote-setup'))
		)
	).toBe(true);
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('inspection and account commands preserve container lifecycle', () => {
	for (const runtime of ['running', 'stopped']) {
		it(`provider list uses existing published ports when ${runtime}`, async () => {
			const requests: string[] = [];
			const server = Bun.serve({
				hostname: '127.0.0.1',
				port: 0,
				fetch(request) {
					const path = new URL(request.url).pathname;
					requests.push(`${request.method} ${path}`);
					if (path === '/api/config') return Response.json([]);
					if (path === '/api/model/default') return Response.json({ data: {} });
					if (['/api/provider', '/api/integration', '/api/model'].includes(path))
						return Response.json({ data: [] });
					return new Response('Unexpected request', { status: 500 });
				}
			});
			try {
				const f = await fixture(server.port);
				const result = await run(f, ['provider', 'list'], runtime, false);
				if (runtime === 'running') {
					expect(result.exitCode, result.stderr).toBe(0);
					expect(JSON.parse(result.stdout).providers).toEqual([]);
					expect(requests).toContain('GET /api/provider');
					expect(requests.every((request) => request.startsWith('GET '))).toBe(true);
				} else {
					expect(result.exitCode).not.toBe(0);
					expect(result.stderr).toContain('Start this instance before managing its AI services');
					expect(requests).toEqual([]);
				}
				unchanged(f, false);
			} finally {
				server.stop(true);
			}
		});
	}
	it('invalid provider commands fail before contacting Docker or applying settings', async () => {
		const f = await fixture();
		for (const args of [
			['provider', 'bogus'],
			['provider', 'key'],
			['provider', 'login'],
			['provider', 'list', '--bogus']
		]) {
			const result = await run(f, args, 'running', false);
			expect(result.exitCode).not.toBe(0);
		}
		expect(readFileSync(f.calls, 'utf8')).toBe('');
		unchanged(f, false);
	});
	it('provider mutations and tests also refuse a stopped runtime without deploying it', async () => {
		const f = await fixture();
		const keyFile = join(f.root, 'provider-key');
		writeFileSync(keyFile, 'synthetic-key', { mode: 0o600 });
		for (const args of [
			['provider', 'key', 'sample', '--key-file', keyFile],
			['provider', 'logout', 'sample'],
			['provider', 'login', 'sample'],
			['provider', 'test']
		]) {
			const result = await run(f, args, 'stopped', false);
			expect(result.exitCode).not.toBe(0);
			expect(result.stderr).toContain('Start this instance before managing its AI services');
			unchanged(f, false);
		}
	});
	for (const runtime of ['running', 'stopped'])
		it(`other passive CLI views do not apply pending settings (${runtime})`, async () => {
			const f = await fixture();
			for (const args of [
				['status'],
				['logs'],
				['config', 'show'],
				['config', 'path'],
				['config', 'web'],
				['config', 'oauth'],
				['credential', 'list'],
				['credential', 'show', 'owner'],
				['credential', 'mappings', 'oauth'],
				['portal', 'show', 'slack'],
				['portal', 'access', 'slack'],
				['recovery', 'show'],
				['recovery', 'status'],
				['remote', 'status', 'codex'],
				['remote', 'logs', 'codex'],
				['remote', 'recall', 'codex', '--status']
			]) {
				const result = await run(f, args, runtime, false);
				// Recall needs a running worker; other views can describe a stopped stack.
				expect(result.exitCode, `${args.join(' ')}: ${result.stderr}`).toBe(
					args.includes('recall') && runtime === 'stopped' ? 1 : 0
				);
				unchanged(f, false);
			}
		});
	for (const runtime of ['running', 'stopped']) {
		it(`Codex pairing does not reconcile a ${runtime} runtime`, async () => {
			const f = await fixture();
			const result = await run(f, ['remote', 'pair', 'codex'], runtime, false);
			expect(result.exitCode, result.stderr).toBe(runtime === 'running' ? 0 : 1);
			unchanged(f);
		});
	}
	it('interactive hook review leaves pending settings alone', async () => {
		const f = await fixture();
		const review = await run(f, ['remote', 'recall', 'codex'], 'running', false, true);
		expect(review.exitCode, review.stderr).toBe(0);
		expect(review.stdout).toContain('previous approval retained');
		unchanged(f);
	});
	it('failed guided enable leaves pending settings alone', async () => {
		const f = await fixture();
		const enable = await run(
			f,
			['remote', 'enable', 'codex', '--trust', '--no-browser'],
			'running',
			false,
			true
		);
		expect(enable.exitCode).not.toBe(0);
		expect(enable.stderr).toContain('Fixture sign-in cancelled');
		unchanged(f);
	});
	it('manual native sign-in uses the existing Assistant without applying settings', async () => {
		const f = await fixture();
		f.liveRemote = '0';
		const config = readStackConfig(f.home);
		if (!config.ok) throw new Error(config.error);
		config.config.assistant.codexRemote = false;
		config.config.assistant.claudeRemote = false;
		writeStackConfig(f.home, config.config);
		f.before = inventory(f.home);
		for (const tool of ['codex', 'claude']) {
			const result = await run(f, ['remote', 'setup', tool], 'running', false, true);
			expect(result.exitCode, result.stderr).toBe(0);
			unchanged(f);
		}
	});
	for (const client of ['cli', 'admin'])
		for (const runtime of ['running', 'stopped']) {
			it(`${client} disable saves only selected worker intent with Assistant ${runtime}`, async () => {
				const f = await fixture();
				const prior = readStackConfig(f.home);
				if (!prior.ok) throw new Error(prior.error);
				const expected = structuredClone(prior.config);
				for (const tool of ['codex', 'claude'] as const) {
					if (client === 'cli') {
						const result = await run(f, ['remote', 'disable', tool], runtime, false);
						expect(result.exitCode, result.stderr).toBe(0);
						expect(result.stdout).toContain('Running workers are unchanged');
					} else
						expect(manage(f, { action: 'disable', tool }, runtime)).toMatchObject({
							ok: true,
							value: { stage: 'saved', enabled: false }
						});
					expected.assistant[tool === 'codex' ? 'codexRemote' : 'claudeRemote'] = false;
					const saved = readStackConfig(f.home);
					expect(saved.ok && saved.config).toEqual(expected);
				}
				expect(readFileSync(f.calls, 'utf8')).toBe('');
				const after = inventory(f.home);
				const changed = [...new Set([...Object.keys(f.before), ...Object.keys(after)])].filter(
					(path) => f.before[path] !== after[path]
				);
				expect(changed.sort()).toEqual(['state/stack.env', 'state/stack.json']);
				expect(restartStatus(f.home).required).toBe(true);
				f.before = after;
				// Repeating disable is idempotent, and never contacts Docker either.
				expect((await run(f, ['remote', 'disable', 'codex'], runtime, false)).exitCode).toBe(0);
				unchanged(f, false);
			});
		}
	it('pending disable does not hide running worker status, logs or pairing', async () => {
		const f = await fixture();
		for (const tool of ['codex', 'claude']) {
			expect((await run(f, ['remote', 'disable', tool], 'running', false)).exitCode).toBe(0);
		}
		f.before = inventory(f.home);
		for (const tool of ['codex', 'claude']) {
			const status = await run(f, ['remote', 'status', tool], 'running', false);
			expect(status.exitCode, status.stderr).toBe(0);
			expect(status.stdout).toContain('"state":"running"');
			expect((await run(f, ['remote', 'logs', tool], 'running', false)).exitCode).toBe(0);
			const connection = manage(f, { action: 'connection', tool }, 'running');
			expect(connection.ok, JSON.stringify(connection)).toBe(true);
		}
		expect((await run(f, ['remote', 'pair', 'codex'], 'running', false)).exitCode).toBe(0);
		unchanged(f);
	});
	it('pending disable does not permit competing manual sign-in', async () => {
		const f = await fixture();
		for (const tool of ['codex', 'claude']) {
			expect((await run(f, ['remote', 'disable', tool], 'running', false)).exitCode).toBe(0);
		}
		f.before = inventory(f.home);
		for (const tool of ['codex', 'claude']) {
			const result = await run(f, ['remote', 'setup', tool], 'running', false, true);
			expect(result.exitCode).not.toBe(0);
			expect(result.stderr).toContain('explicitly apply with fhold restart');
		}
		const commands = readFileSync(f.calls, 'utf8');
		expect(commands).not.toContain('"login"');
		expect(commands).not.toContain('"fhold-codex-recall.mjs"');
		unchanged(f);
	});
	it('pending enable does not block manual sign-in when the actual worker startup is off', async () => {
		const f = await fixture();
		f.liveRemote = '0';
		for (const tool of ['codex', 'claude']) {
			const result = await run(f, ['remote', 'setup', tool], 'running', false, true);
			expect(result.exitCode, result.stderr).toBe(0);
		}
		unchanged(f);
	});
});

describe('task CLI never reconciles container lifecycle', () => {
	for (const [args, expected] of [
		[['list', '--json'], ['akm', 'search', '--type', 'task', '--format', 'json']],
		[['show', 'stash//tasks/sample'], ['akm', 'show', 'stash//tasks/sample']],
		[
			['history', 'stash//tasks/sample', '--limit', '2', '--json'],
			['akm', 'doctor', 'log', '--task', 'stash//tasks/sample', '--limit', '2', '--format', 'json']
		]
	]) {
		for (const runtime of ['running', 'stopped', 'failed']) {
			it(`${args[0]} preserves pending configuration when runtime is ${runtime}`, async () => {
				const f = await fixture();
				const result = await run(f, args, runtime);
				if (runtime === 'running') {
					expect(result.exitCode).toBe(0);
					expect(JSON.parse(result.stdout.toString()).taskArguments).toEqual(expected);
				} else {
					expect(result.exitCode).not.toBe(0);
					expect(result.stderr.toString()).toContain(
						runtime === 'stopped'
							? 'service "assistant" is not running'
							: 'native task lookup failed'
					);
				}
				unchanged(f);
			});
		}
	}

	it('task mutations also execute without deploying pending stack changes', async () => {
		const f = await fixture();
		for (const [args, expected] of [
			[['create', 'sample', '--schedule', '@daily', '--prompt', 'Summarize news'], ['fhold-task', 'create']],
			[['pause', 'sample'], ['akm', 'task', 'disable', 'sample']],
			[['resume', 'sample'], ['akm', 'task', 'enable', 'sample']],
			[['run', 'sample'], ['akm', 'run', 'tasks/sample']],
			[['remove', 'sample'], ['fhold-task', 'remove', 'sample']],
			[['adopt', join(f.staged, 'sample.yml')], ['fhold-task', 'adopt']]
		]) {
			const result = await run(f, args);
			expect(result.exitCode).toBe(0);
			expect(JSON.parse(result.stdout.toString()).taskArguments.slice(0, expected.length)).toEqual(expected);
			unchanged(f);
		}
	});
});
