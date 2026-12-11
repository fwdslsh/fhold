#!/usr/bin/env node
// Run existing black-box suites against one built image, with at most three
// concurrent suites. Each suite owns its own disposable homes and containers.
import { execFileSync, spawn } from 'node:child_process';
import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	writeFileSync,
	appendFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function runLanes(lanes, { directory, signal, env = process.env } = {}) {
	if (lanes.length < 1 || lanes.length > 3)
		throw new Error('Assistant verification requires one to three lanes');
	const expected = lanes.flat().map((suite) => suite.name);
	if (!expected.length || new Set(expected).size !== expected.length)
		throw new Error('Assistant suite names must be nonempty and unique');
	mkdirSync(directory, { recursive: true });
	const results = [];
	async function run(suite) {
		if (signal?.aborted) throw new Error('Assistant verification cancelled');
		const started = Date.now();
		const log = join(directory, `${suite.name}.log`);
		const fd = openSync(log, 'w', 0o600);
		console.log(`START ${suite.name}`);
		const result = await new Promise((finish) => {
			const child = spawn(suite.command[0], suite.command.slice(1), {
				env: { ...env, ...suite.env },
				stdio: ['ignore', fd, fd],
				detached: true
			});
			let failure;
			let stopping;
			const stop = () => {
				if (!child.pid || stopping) return;
				try {
					process.kill(-child.pid, 'SIGTERM');
				} catch {}
				// Wait for the group, even if its leader exits first. Never orphan
				// a test subprocess while reporting cancellation as complete.
				stopping = new Promise((done) =>
					setTimeout(() => {
						try {
							process.kill(-child.pid, 'SIGKILL');
						} catch {}
						done();
					}, 2000)
				);
			};
			signal?.addEventListener('abort', stop, { once: true });
			const timeout = setTimeout(() => {
				failure = 'timed out';
				stop();
			}, suite.timeoutMs ?? 900_000);
			child.once('error', (error) => {
				failure = error.message;
			});
			child.once('close', async (code, termination) => {
				clearTimeout(timeout);
				signal?.removeEventListener('abort', stop);
				await stopping;
				closeSync(fd);
				finish({
					name: suite.name,
					code,
					signal: termination,
					error: failure,
					seconds: (Date.now() - started) / 1000,
					log,
					passed: code === 0 && !failure && !signal?.aborted
				});
			});
			if (signal?.aborted) stop();
		});
		results.push(result);
		console.log(`${result.passed ? 'PASS' : 'FAIL'} ${suite.name} (${result.seconds}s)`);
		if (!result.passed) {
			console.error(readFileSync(log, 'utf8').slice(-12000));
			throw new Error(`${suite.name} failed: ${result.error ?? result.signal ?? result.code}`);
		}
	}
	const settled = await Promise.allSettled(
		lanes.map(async (lane) => {
			for (const suite of lane) await run(suite);
		})
	);
	const passed = results.length === expected.length && results.every((result) => result.passed);
	writeFileSync(
		join(directory, 'timings.json'),
		JSON.stringify({ passed, expected, results }, null, 2)
	);
	if (env.GITHUB_STEP_SUMMARY)
		appendFileSync(
			env.GITHUB_STEP_SUMMARY,
			`\n| Assistant suite | Result | Seconds |\n| --- | --- | --- |\n${results.map((r) => `| ${r.name} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.seconds} |`).join('\n')}\n`
		);
	if (!passed)
		throw new AggregateError(
			settled.filter((r) => r.status === 'rejected').map((r) => r.reason),
			'Assistant verification failed or was cancelled'
		);
	return results;
}

export function assistantLanes(image, nativeImage, profile = 'release') {
	if (!['release', 'edition', 'endurance'].includes(profile))
		throw new Error('Unknown Assistant test profile');
	const suite = (name, command, env) => ({ name, command, env });
	const recovery = { FH_RECOVERY_TEST_IMAGE: image };
	const source = 'fwdslsh/fhold-assistant:0.3.261006-beta';
	const keepalive = suite('keepalive', [
		'node',
		'scripts/smoke-keepalive.mjs',
		image,
		...(profile === 'endurance' ? ['--endurance'] : [])
	]);
	if (profile === 'endurance') {
		const historySource = 'fwdslsh/fhold-assistant:0.1.2610081904-beta.2';
		return [
			[
				suite('history-v1-source', ['docker', 'pull', historySource]),
				suite('history-v2-source', ['docker', 'pull', source]),
				suite('history', ['bun', 'test', 'scripts/native-transfer.test.ts'], {
					FH_NATIVE_TEST_IMAGE: nativeImage,
					FH_HISTORY_SOURCE_IMAGE: historySource,
					FH_HISTORY_V2_SOURCE_IMAGE: source
				})
			],
			[keepalive]
		];
	}
	const smoke = (phase) =>
		suite(`startup-${phase}`, ['bash', 'scripts/smoke-image.sh', image, 'assistant', phase]);
	const providers = suite(
		'providers-guardian-scheduler',
		['bun', 'test', 'scripts/provider-settings-native.test.ts'],
		{
			FH_NATIVE_PROVIDER_TESTS: '1',
			FH_NATIVE_PROVIDER_CLI: resolve('packages/cli/dist/fhold-cli'),
			FH_NATIVE_PROVIDER_IMAGE: nativeImage
		}
	);
	if (profile === 'edition') {
		// A second edition of the same build differs only in its harnesses,
		// baked assets and the startup paths that select them. Keep the suites
		// that exercise those; the full release profile on AIO covers the
		// shared recovery, upgrade, management and keep-alive code.
		return [
			[
				smoke('runtime'),
				suite('workload', ['node', 'scripts/smoke-workload-environment.mjs', image]),
				suite('native-policy', ['node', 'scripts/smoke-managed-policy.mjs', image])
			],
			[smoke('cache'), smoke('activity'), providers]
		];
	}
	// Keep-alive, Blob recovery and the startup lifecycle smoke are not run in
	// CI: they never caught a product bug there, only their own timing flakes.
	// Run them by hand when changing that code (scripts/smoke-keepalive.mjs,
	// scripts/smoke-blob-recovery.mjs, scripts/smoke-image.sh IMAGE assistant lifecycle).
	// Keep dependent upgrade cases after their source pull. Other suites own
	// separate homes/containers; no mutable native harness state crosses lanes.
	return [
		[
			smoke('runtime'),
			suite('workload', ['node', 'scripts/smoke-workload-environment.mjs', image]),
			suite('native-policy', ['node', 'scripts/smoke-managed-policy.mjs', image]),
			suite('directory-recovery', ['node', 'scripts/smoke-recovery.mjs'], recovery)
		],
		[
			smoke('cache'),
			smoke('activity'),
			suite(
				'native-management',
				['bun', 'test', 'packages/lib/src/control-plane/native-management-image.test.ts'],
				{ FH_NATIVE_MANAGEMENT_IMAGE: image }
			),
			suite(
				'checkpoint-package',
				['bun', 'test', 'packages/lib/src/control-plane/checkpoint-packages.test.ts'],
				{
					FH_CHECKPOINT_PACKAGE_IMAGE: nativeImage,
					FH_CHECKPOINT_PACKAGE_CLI: resolve('packages/cli/dist/fhold-cli')
				}
			)
		],
		[
			providers,
			suite('upgrade-source', ['docker', 'pull', source]),
			suite('upgrade-empty', ['node', 'scripts/smoke-recovery.mjs'], {
				...recovery,
				FH_RECOVERY_UPGRADE_FROM_IMAGE: source
			}),
			suite('upgrade-surviving', ['node', 'scripts/smoke-recovery.mjs'], {
				...recovery,
				FH_RECOVERY_UPGRADE_FROM_IMAGE: source,
				FH_RECOVERY_TEST_SURVIVING_HOME: '1'
			})
		]
	];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const image = process.argv[2];
	if (!image) throw new Error('Usage: smoke-assistant-ci.mjs IMAGE');
	const nativeImage = 'fhold/fhold-assistant:ci';
	execFileSync('docker', ['tag', image, nativeImage], { stdio: 'inherit' });
	execFileSync('bun', ['run', '--cwd', 'packages/cli', 'build'], { stdio: 'inherit' });
	const abort = new AbortController();
	for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => abort.abort());
	await runLanes(
		assistantLanes(
			image,
			nativeImage,
			process.argv.includes('--endurance')
				? 'endurance'
				: process.argv.includes('--edition')
					? 'edition'
					: 'release'
		),
		{
			directory: process.env.FH_CI_LOG_DIR || resolve('test-results/assistant-smokes'),
			signal: abort.signal
		}
	);
}
