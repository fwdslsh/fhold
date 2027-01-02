#!/usr/bin/env bun
// Run inside the built Assistant image, without vendor credentials or a model.
// These are real harnesses and the real AKM CLI, not a replacement plugin loader.
import assert from 'node:assert/strict';
import {
	closeSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenCode } from '/opt/fhold/tools/node_modules/@opencode/client/dist/promise/index.js';
import { withCodexControl, withCodexRecall, reviewRecall, changeRecall } from '/usr/local/bin/fhold-codex-recall.mjs';
import { includedRemotes } from '/fhold-plugins/fhold/scripts/activity.mjs';
const remotes = includedRemotes();
import { bootstrapCodexActivity } from '/usr/local/bin/fhold-remote.mjs';

const root = mkdtempSync(join(tmpdir(), 'fhold-akm-harnesses-'));
const prompt = 'Find the lean release verification knowledge for the personal agent rollout';
// Keep the synthetic ref short: native high-entropy redaction can legitimately
// scrub long identifiers in telemetry. Exercise recall with redaction enabled.
const expectedRef = 'knowledge/release';
const tools = JSON.parse(readFileSync('/opt/fhold/tools/package.json', 'utf8')).dependencies;
const pluginRequire = createRequire('/opt/fhold/tools/node_modules/akm-opencode-v2/package.json');
assert.equal(
	JSON.parse(readFileSync(pluginRequire.resolve('akm-cli/package.json'), 'utf8')).version,
	tools['akm-cli'],
	'OpenCode plugin dependency must match the CLI used by Claude and Codex'
);
if (remotes.length) assert.equal(
	JSON.parse(readFileSync('/akm-marketplace/claude/node_modules/akm-cli/package.json', 'utf8')).version,
	tools['akm-cli'],
	'Native plugins must carry the same published CLI as the image and OpenCode plugin'
);
const bunOptions = process.env.BUN_OPTIONS;
assert.equal(bunOptions, '--no-env-file --config=/dev/null', 'Image Bun startup boundary missing');
const preloadMarker = join(root, 'untrusted-bun-preload-executed');

function fixture(harness) {
	const dir = join(root, harness);
	for (const name of ['home', 'project', 'bundle/knowledge', 'config', 'state', 'cache', 'data'])
		mkdirSync(join(dir, name), { recursive: true });
	writeFileSync(join(dir, 'project/.env'), 'FH_PLUGIN_ENV_SENTINEL=must-not-load\n');
	writeFileSync(join(dir, 'project/bunfig.toml'), 'preload = ["./preload-probe.mjs"]\n');
	writeFileSync(
		join(dir, 'project/preload-probe.mjs'),
		`import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(preloadMarker)}, "unsafe"); process.exit(73);\n`
	);
	writeFileSync(
		join(dir, 'bundle/knowledge/release.md'),
		'---\nname: release\ndescription: Lean release verification knowledge for the personal agent rollout\n---\n\n# Lean release verification\n\nVerify the personal agent rollout using all three native harnesses.\n'
	);
	const env = {
		PATH: process.env.PATH,
		HOME: join(dir, 'home'),
		XDG_CONFIG_HOME: join(dir, 'config'),
		XDG_STATE_HOME: join(dir, 'state'),
		XDG_CACHE_HOME: join(dir, 'cache'),
		XDG_DATA_HOME: join(dir, 'data'),
		AKM_CONFIG_DIR: join(dir, 'config/akm'),
		AKM_CONFIG_FILE: join(dir, 'config/akm/config.json'),
		AKM_STATE_DIR: join(dir, 'state/akm'),
		AKM_DATA_DIR: join(dir, 'data/akm'),
		AKM_CACHE_DIR: join(dir, 'cache/akm'),
		// Keep the real image's options rather than weakening or inventing them.
		BUN_OPTIONS: bunOptions,
		DISABLE_AUTOUPDATER: '1',
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
		FH_RUNTIME_DIR: join(dir, 'runtime'),
		// NSS maps explicit host UIDs in Compose, but carries no credentials.
		...(process.env.LD_PRELOAD
			? {
					LD_PRELOAD: process.env.LD_PRELOAD,
					NSS_WRAPPER_PASSWD: process.env.NSS_WRAPPER_PASSWD,
					NSS_WRAPPER_GROUP: process.env.NSS_WRAPPER_GROUP
				}
			: {})
	};
	// The CLI and plugins read the same native config; retired plugin env
	// switches no longer control learning or select the test bundle.
	mkdirSync(env.AKM_CONFIG_DIR, { recursive: true });
	const config = JSON.parse(readFileSync('/assistant-defaults/config/akm/config.json', 'utf8'));
	assert.deepEqual(config.plugins.redact, { pii: true, highEntropy: true });
	config.bundles = { stash: { ...config.bundles.stash, path: join(dir, 'bundle') } };
	config.improve = { enabled: false };
	writeFileSync(join(env.AKM_CONFIG_DIR, 'config.json'), JSON.stringify(config));
	const run = (argv) => {
		const result = Bun.spawnSync(argv, {
			cwd: join(dir, 'project'),
			env,
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe',
			timeout: 60_000
		});
		assert.equal(result.exitCode, 0, `${argv[0]} ${argv[1]}: ${result.stderr}`);
		return result.stdout.toString();
	};
	assert.equal(
		run(['bun', '-e', 'console.log(process.env.FH_PLUGIN_ENV_SENTINEL ?? "unset")']).trim(),
		'unset',
		`${harness}: workspace dotenv became hook authority`
	);
	assert.match(run(['akm', '--version']), new RegExp(tools['akm-cli'].replaceAll('.', '\\.')));
	run(['akm', 'index']);
	assert.ok(
		run(['akm', 'curate', prompt, '--format', 'json', '-q']).includes(expectedRef),
		`${harness}: real AKM must find the fixture before exercising hooks`
	);
	return { dir, env, run, cwd: join(dir, 'project') };
}

async function waitFor(probe, label, diagnostics = []) {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		try {
			const result = await probe();
			if (result) return result;
		} catch {
			/* file not ready */
		}
		await Bun.sleep(100);
	}
	const detail = diagnostics
		.filter(existsSync)
		.map((file) => `${file}:\n${readFileSync(file, 'utf8').slice(-8_192)}`)
		.join('\n');
	throw new Error(`Timed out: ${label}; fixtures retained at ${root}\n${detail}`);
}

function launch(f, argv) {
	const log = join(f.dir, 'harness.log');
	const output = openSync(log, 'w', 0o600);
	const proc = Bun.spawn(argv, { cwd: f.cwd, env: f.env, stdout: output, stderr: output });
	return { proc, log, close: () => closeSync(output) };
}

function events(file) {
	return readFileSync(file, 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function recalled(file, harness) {
	const entries = events(file);
	const recall = entries.find(
		(e) =>
			e.event === 'prompt_recall' &&
			e.outcome.status === 'ok' &&
			e.refs?.some((ref) => (typeof ref === 'string' ? ref : ref.ref)?.includes(expectedRef))
	);
	if (!recall) return false;
	assert.ok(
		entries.some((e) => e.event === 'session_started'),
		`${harness}: session hook missing`
	);
	assert.ok(
		entries.every((e) => e.harness === harness),
		`${harness}: incorrect event ownership`
	);
	console.log(`${harness}: native session and prompt hooks recalled ${expectedRef}`);
	return true;
}

// A loopback OpenAI-compatible fixture drives the real engine and plugin tools.
// It incurs no provider usage and proves the context/tool results, not telemetry.
{
	const f = fixture('opencode');
	const config = join(f.dir, 'opencode');
	cpSync('/etc/opencode', config, { recursive: true });
	f.env.OPENCODE_CONFIG_DIR = config;
	const plan = [
		['akm_search', { query: 'release', source: 'local' }],
		['akm_show', { ref: expectedRef }],
		['akm_curate', { query: prompt, source: 'local' }],
		[
			'akm_remember',
			{
				content: 'Synthetic harness verification used all five AKM tools.',
				name: 'harness-verification'
			}
		],
		['akm_feedback', { ref: expectedRef, sentiment: 'positive' }]
	];
	const toolCalls = plan.map(([name, args], index) => ({
		index: 0,
		id: `fixture-${index}`,
		type: 'function',
		function: { name, arguments: JSON.stringify(args) }
	}));
	let firstAgentRequest;
	const resultsByCall = new Map();
	const model = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const body = await request.json();
			const agent = Array.isArray(body.tools) && body.tools.length > 0;
			if (agent) firstAgentRequest ??= body;
			const messages = body.messages ?? [];
			for (const message of messages) {
				if (message.role === 'tool' && !resultsByCall.has(message.tool_call_id)) {
					resultsByCall.set(message.tool_call_id, message.content);
				}
			}
			// Advance on the result of a known call. OpenCode can replay history,
			// and concurrent search and memory writes are outside this fixture.
			const call = agent && toolCalls.find(({ id }) =>
				!messages.some((message) => message.role === 'tool' && message.tool_call_id === id)
			);
			const delta = call
				? { role: 'assistant', tool_calls: [call] }
				: { role: 'assistant', content: 'FH_HARNESS_COMPLETE' };
			const chunk = (delta, finish) => ({
				id: 'fixture-completion',
				object: 'chat.completion.chunk',
				created: 1780000000,
				model: 'fixture',
				choices: [{ index: 0, delta, finish_reason: finish }]
			});
			if (body.stream)
				return new Response(
					'data: ' +
						JSON.stringify(chunk(delta, null)) +
						'\n\ndata: ' +
						JSON.stringify(chunk({}, call ? 'tool_calls' : 'stop')) +
						'\n\ndata: [DONE]\n\n',
					{ headers: { 'content-type': 'text/event-stream' } }
				);
			return Response.json({
				id: 'fixture-completion',
				object: 'chat.completion',
				created: 1780000000,
				model: 'fixture',
				choices: [
					{
						index: 0,
						message: { role: 'assistant', content: 'FH_HARNESS_COMPLETE' },
						finish_reason: 'stop'
					}
				],
				usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
			});
		}
	});
	f.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
		model: 'fixture/model',
		providers: {
			fixture: {
				package: '@opencode/ai/providers/openai-compatible',
				settings: { baseURL: 'http://127.0.0.1:' + model.port + '/v1', apiKey: 'synthetic' },
				models: { model: { capabilities: { tools: true, input: ['text'], output: ['text'] } } }
			}
		},
		permissions: [{ action: '*', resource: '*', effect: 'allow' }]
	});
	// Exercise the same native server turn that the Assistant uses. The
	// standalone runner can interrupt tools while it is still collecting results.
	const password = 'synthetic-native-akm-tools';
	f.env.OPENCODE_SERVER_PASSWORD = password;
	const { proc, log, close } = launch(f, ['opencode', 'serve', '--hostname', '127.0.0.1', '--port', '0']);
	try {
		const baseUrl = await waitFor(
			() => readFileSync(log, 'utf8').match(/http:\/\/127\.0\.0\.1:\d+/)?.[0],
			'OpenCode server listener',
			[log]
		);
		const client = OpenCode.make({
			baseUrl,
			headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
			fetch: (input, init) => {
				const request = new Request(input, init);
				return fetch(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]) });
			}
		});
		const location = { directory: f.cwd };
		await waitFor(
			async () => (await client.agent.list({ location })).data.some((agent) => agent.id === 'build'),
			'OpenCode build agent activation',
			[log]
		);
		const { id } = await client.session.create({ location, agent: 'build', title: 'Native AKM tools' });
		await client.session.prompt({ sessionID: id, text: prompt });
		const first = await waitFor(() => firstAgentRequest, 'OpenCode model request with native tools', [log]);
		await waitFor(async () => !(await client.session.active())[id], 'OpenCode tool turn completion', [log]);
		assert.ok(
			first.messages.some(
				(message) =>
					message.role === 'system' && JSON.stringify(message.content).includes(expectedRef)
			),
			'Automatic recall must reach actual model context'
		);
		const advertised = first.tools.map((tool) => tool.function.name);
		for (const [name] of plan) assert.ok(advertised.includes(name), 'Missing native tool: ' + name);
		const results = toolCalls.map(({ id, function: { name } }) => {
			const output = resultsByCall.get(id);
			assert.equal(typeof output, 'string', `Missing model result for ${name}: ${readFileSync(log, 'utf8').slice(-8_192)}`);
			assert.doesNotMatch(
				output,
				/"ok"\s*:\s*false|Tool execution (?:failed|interrupted)|not found/i,
				`Native ${name} failed`
			);
			return output;
		});
		assert.match(results[0], /knowledge\/release/, 'Native search should return the seeded file');
		assert.match(results[1], /Verify the personal agent rollout/);
		// Read the receipt from the actual write, using the same fixture config
		// and the explicit writable bundle rather than an unqualified lookup.
		const receipt = JSON.parse(results[3]);
		assert.equal(receipt.ok, true, JSON.stringify(receipt));
		const memory = 'memories/harness-verification';
		assert.equal(receipt.ref, memory);
		const savedPath = join(f.dir, 'bundle', `${memory}.md`);
		assert.equal(receipt.path, savedPath);
		assert.match(readFileSync(savedPath, 'utf8'), /Synthetic harness verification/);
		assert.match(f.run(['akm', 'show', `stash//${receipt.ref}`]), /Synthetic harness verification/);
		console.log('opencode: automatic recall reached the model; all five real AKM tools completed.');
	} finally {
		proc.kill();
		await proc.exited;
		close();
		model.stop(true);
	}
}

// Use the build-installed native Claude registry; no --plugin-dir/inline loader.
if (remotes.includes('claude')) {
	const f = fixture('claude');
	f.env.CLAUDE_CONFIG_DIR = join(f.dir, 'claude');
	mkdirSync(f.env.CLAUDE_CONFIG_DIR, { recursive: true });
	cpSync('/native-defaults/claude/settings.json', join(f.env.CLAUDE_CONFIG_DIR, 'settings.json'));
	cpSync('/native-defaults/claude/plugins', join(f.env.CLAUDE_CONFIG_DIR, 'plugins'), {
		recursive: true
	});
	const plugins = JSON.parse(f.run(['claude', 'plugin', 'list', '--json']));
	assert.ok(plugins.some((p) => p.id === 'fhold@fhold-plugins' && p.enabled));
	assert.ok(
		plugins.some(
			(p) => p.id === 'akm@akm-plugins' && p.enabled && p.version === tools['akm-opencode-v2']
		)
	);
	const debug = join(f.dir, 'debug.log');
	const eventFile = join(f.dir, 'state/akm-claude/events.jsonl');
	const { proc, log, close } = launch(f, ['claude', '-p', prompt, '--debug-file', debug]);
	try {
		await waitFor(() => recalled(eventFile, 'claude-code'), 'Claude recall', [
			log,
			debug,
			eventFile
		]);
		assert.match(readFileSync(debug, 'utf8'), /Hook SessionStart:startup \(SessionStart\) success/);
		assert.equal(
			events(eventFile).filter((event) => event.event === 'prompt_recall').length,
			1,
			'Managed and plugin hooks must not execute the same Claude recall twice'
		);
		assert.ok(
			existsSync(join(f.env.FH_RUNTIME_DIR, 'activity/claude.ready')),
			'Claude did not load its native fhold hooks'
		);
		assert.ok(
			(await import('node:fs'))
				.readdirSync(join(f.env.FH_RUNTIME_DIR, 'activity'))
				.some((name) => name.startsWith('claude-')),
			'Claude did not report the active prompt'
		);
	} finally {
		proc.kill();
		await proc.exited;
		close();
	}
}

if (remotes.includes('codex')) {
	const f = fixture('codex');
	f.env.CODEX_HOME = join(f.dir, 'codex');
	mkdirSync(f.env.CODEX_HOME, { recursive: true });
	cpSync('/native-defaults/codex/config.toml', join(f.env.CODEX_HOME, 'config.toml'));
	cpSync('/native-defaults/codex/plugins/cache', join(f.env.CODEX_HOME, 'plugins/cache'), {
		recursive: true
	});
	const plugins = JSON.parse(f.run(['codex', 'plugin', 'list', '--json']));
	assert.ok(plugins.installed.some((p) => p.pluginId === 'fhold@fhold-plugins' && p.enabled));
	assert.ok(
		plugins.installed.some(
			(p) => p.pluginId === 'akm@akm-plugins' && p.enabled && p.version === tools['akm-opencode-v2']
		)
	);
	const options = { env: f.env, workdir: f.cwd };
	// Explicit consent in this disposable fixture uses the same native APIs as
	// an operator review; image/startup code must never create these approvals.
	for (const plugin of ['akm@akm-plugins', 'fhold@fhold-plugins']) {
		const fresh = await withCodexRecall((rpc) => reviewRecall(rpc, plugin), options);
		assert.equal(fresh.status, 'approval-needed');
		await withCodexRecall((rpc) => changeRecall(rpc, 'approve', fresh.digest, plugin), options);
	}
	// Native SessionStart is thread-scoped. A fresh/restored, unused server
	// must prove installed hook coverage without a synthetic session or user turn.
	for (let boot = 0; boot < 2; boot++) {
		const server = Bun.spawn(['codex', 'app-server', '--listen', 'unix://'], {
			env: f.env, cwd: f.cwd, stdout: 'ignore', stderr: 'ignore'
		});
		try {
			await waitFor(() => existsSync(join(f.env.CODEX_HOME, 'app-server-control/app-server-control.sock')), 'native Codex control socket');
			assert.equal(await bootstrapCodexActivity({ env: f.env, alive: () => server.exitCode === null }), true);
			if (boot === 1) {
				// Only this disposable test creates a thread; the production bootstrap
				// remains read-only. No prompt, model request or account is involved.
				await withCodexControl(async (rpc) => {
					const started = await rpc('thread/start', { cwd: f.cwd, ephemeral: true });
					assert.equal(typeof started.thread?.id, 'string');
					const loaded = await rpc('thread/loaded/list', {});
					assert.ok(loaded.data.includes(started.thread.id), 'Native thread must really be loaded');
					assert.equal(await bootstrapCodexActivity({ env: f.env, alive: () => server.exitCode === null }), false,
						'A real loaded native thread cannot prove initial idle coverage');
				}, { env: f.env });
			}
		} finally { server.kill(); await server.exited; }
	}
	await assert.rejects(bootstrapCodexActivity({ env: f.env, alive: () => true }), /coverage/,
		'A missing native server cannot prove coverage, even with a stale live-worker observation');
	writeFileSync(
		join(f.env.CODEX_HOME, 'hooks.json'),
		JSON.stringify({
			hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/usr/bin/true' }] }] }
		})
	);
	const review = await withCodexRecall(reviewRecall, options);
	assert.equal(review.status, 'ready');
	// The published plugin now sends project rules to sessions and subagents.
	assert.deepEqual(review.hooks.map((h) => h.event).sort(), [
		'sessionStart', 'sessionStart', 'subagentStart', 'userPromptSubmit'
	]);
	assert.ok(review.hooks.some((hook) => hook.event === 'sessionStart' && hook.command.includes(' session-rules ')));
	assert.ok(review.hooks.some((hook) => hook.event === 'subagentStart' && hook.command.includes(' subagent-start ')));
	assert.ok(
		review.hooks.every((h) => h.trust === 'trusted'),
		'Explicit native consent must persist'
	);
	// Supply an offline provider only in this disposable home.
	const config = join(f.env.CODEX_HOME, 'config.toml');
	writeFileSync(
		config,
		'model="offline"\nmodel_provider="offline"\n' +
			readFileSync(config, 'utf8') +
			'\n[model_providers.offline]\nname="offline"\nbase_url="http://127.0.0.1:9/v1"\n' +
			'wire_api="responses"\nrequires_openai_auth=false\nrequest_max_retries=0\nstream_max_retries=0\n'
	);
	assert.equal(
		(await withCodexRecall(reviewRecall, options)).status,
		'ready',
		'Native approved hooks remain ready in a fresh native process'
	);
	const inventory = await withCodexRecall((rpc) => rpc('hooks/list', { cwds: ['/work'] }), options);
	const fholdReview = await withCodexRecall(
		(rpc) => reviewRecall(rpc, 'fhold@fhold-plugins'),
		options
	);
	assert.equal(fholdReview.status, 'ready');
	assert.equal(fholdReview.hooks.length, 8);
	assert.ok(
		inventory.data[0].hooks.some((h) => !h.isManaged && !h.pluginId),
		'Operator hooks must coexist with native plugin hooks'
	);
	assert.ok(
		readFileSync(config, 'utf8').includes('trusted_hash'),
		'Explicit native hook approval must persist its exact hash'
	);
	const eventFile = join(f.env.CODEX_HOME, 'plugins/data/akm-akm-plugins/events.jsonl');
	const { proc, log, close } = launch(f, [
		'codex',
		'exec',
		'--skip-git-repo-check',
		'--json',
		'--sandbox',
		'workspace-write',
		prompt
	]);
	try {
		await waitFor(() => recalled(eventFile, 'codex'), 'Codex recall', [log, eventFile]);
		assert.ok(
			(await import('node:fs'))
				.readdirSync(join(f.env.FH_RUNTIME_DIR, 'activity'))
				.some((name) => name.startsWith('codex-')),
			'Codex did not report the active prompt'
		);
	} finally {
		proc.kill();
		await proc.exited;
		close();
	}
	assert.equal(
		events(eventFile).filter((event) => event.event === 'prompt_recall').length,
		1,
		'Managed and plugin hooks must not execute the same recall twice'
	);
	console.log('codex: native plugin hooks execute once with explicit consent; operator hooks remain available');
}

assert.ok(
	!existsSync(preloadMarker),
	'A native harness or AKM hook executed workspace Bun preload'
);
console.log(
	`Included harnesses (${['opencode', ...remotes].join(', ')}) use AKM ${tools['akm-cli']} / plugin ${tools['akm-opencode-v2']}. Fixtures: ${root}`
);
