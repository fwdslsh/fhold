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
	recordAppliedRuntime,
	runtimeRevision
} from '../../../lib/src/control-plane/runtime-revision.js';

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

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'fhold-task-lifecycle-'));
	roots.push(root);
	const home = join(root, 'home');
	await installHome({ homeDir: home, name: 'task-lifecycle-test', automaticPorts: true });
	recordAppliedRuntime(home, runtimeRevision(home));
	const config = readStackConfig(home);
	if (!config.ok) throw new Error(config.error);
	config.config.assistant.timezone = 'Pacific/Honolulu';
	config.config.gateway.enabled = true;
	config.config.portals.slack.enabled = true;
	writeStackConfig(home, config.config);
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
  console.log(JSON.stringify({'com.docker.compose.project.working_dir': ${JSON.stringify(createFholdState(home).stackDir)}}));
  process.exit(0);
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
const start = args.indexOf('fhold-task');
if (start < 0) process.exit(80);
console.log(JSON.stringify({taskArguments: args.slice(start + 1)}));
`,
		{ mode: 0o700 }
	);
	return { root, home, calls, docker, staged, before: inventory(home) };
}

function run(f: Awaited<ReturnType<typeof fixture>>, args: string[], runtime = 'running') {
	return Bun.spawnSync({
		cmd: process.env.FH_TASK_TEST_CLI
			? [process.env.FH_TASK_TEST_CLI, '--name', f.home, 'task', ...args]
			: [process.execPath, cli, '--name', f.home, 'task', ...args],
		env: {
			...process.env,
			FH_REPO_ROOT: repository,
			FH_DOCKER_BIN: f.docker,
			TASK_TEST_RUNTIME: runtime
		},
		stdout: 'pipe',
		stderr: 'pipe'
	});
}

function unchanged(f: Awaited<ReturnType<typeof fixture>>) {
	expect(inventory(f.home)).toEqual(f.before);
	expect(restartStatus(f.home).required).toBe(true);
	const commands = readFileSync(f.calls, 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line) as string[]);
	expect(commands.some((args) => args.includes('exec'))).toBe(true);
	expect(
		commands.every(
			(args) =>
				['ps', 'inspect'].includes(args[0]) || (args[0] === 'compose' && args.includes('exec'))
		)
	).toBe(true);
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task CLI never reconciles container lifecycle', () => {
	for (const args of [
		['list', '--json'],
		['show', 'stash//tasks/sample'],
		['history', 'stash//tasks/sample', '--limit', '2', '--json']
	]) {
		for (const runtime of ['running', 'stopped', 'failed']) {
			it(`${args[0]} preserves pending configuration when runtime is ${runtime}`, async () => {
				const f = await fixture();
				const result = run(f, args, runtime);
				if (runtime === 'running') {
					expect(result.exitCode).toBe(0);
					expect(JSON.parse(result.stdout.toString()).taskArguments).toEqual(
						args.flatMap((arg) => (arg === '--json' ? ['--format', 'json'] : [arg]))
					);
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
		for (const args of [
			['create', 'sample', '--schedule', '@daily', '--prompt', 'Summarize news'],
			['pause', 'sample'],
			['resume', 'sample'],
			['run', 'sample'],
			['remove', 'sample'],
			['adopt', join(f.staged, 'sample.yml')]
		]) {
			const result = run(f, args);
			expect(result.exitCode).toBe(0);
			expect(JSON.parse(result.stdout.toString()).taskArguments[0]).toBe(args[0]);
			unchanged(f);
		}
	});
});
