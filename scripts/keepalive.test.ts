import { afterEach, expect, test } from 'bun:test';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	activity,
	activityStatus,
	coverage,
	initialize,
	keepaliveConfig,
	keepaliveStatus,
	openCodeCoverage,
	report,
	includedRemotes,
	nativeEvent,
	tick as keepaliveTick
} from '../plugins/fhold/scripts/activity.mjs';
import openCodePlugin, { observeOpenCode } from '../plugins/fhold/opencode.js';

const roots: string[] = [];
// Event/heartbeat tests use an empty native location inventory. The inventory
// boundary itself is exercised separately below, including real image tests.
const tick = (options: Parameters<typeof keepaliveTick>[0]) =>
	keepaliveTick({
		nativeFetch: async (url: string) =>
			Response.json(new URL(url).pathname === '/api/session/active' ? { data: {} } : []),
		...options
	});
// The native password lives in a file, as in the shipped stack; ticks read it.
const passwordFile = (root: string) => join(root, 'opencode-password');
function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'fhold-activity-'));
	roots.push(root);
	writeFileSync(passwordFile(root), 'native-fixture\n', { mode: 0o600 });
	initialize(
		{
			FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://instance.example/api/info',
			OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root),
			FH_CODEX_REMOTE: '0',
			FH_CLAUDE_REMOTE: '0'
		},
		root
	);
	coverage('opencode', true, root);
	return root;
}
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const event = (root: string, name: string, extra = {}, tool = 'codex', session = 'session-a') =>
	nativeEvent(
		tool,
		{ session_id: session, turn_id: 'turn-a', hook_event_name: name, ...extra },
		root
	);

test('each edition observes included harnesses; omitted tools do not prevent proven idle', () => {
	for (const remotes of [[], ['claude'], ['codex'], ['claude', 'codex']]) {
		const root = fixture();
		const manifest = join(root, 'image.json');
		writeFileSync(manifest, JSON.stringify({ harnesses: ['opencode', ...remotes] }));
		expect(includedRemotes(manifest)).toEqual(remotes);
		const config = keepaliveConfig(
			{ FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://instance.example/api/info' },
			includedRemotes(manifest)
		);
		expect(config.remotes).toEqual(remotes);
		// An included harness with no trustworthy observation stays unknown.
		expect(activityStatus(root, config.remotes)).toBe(remotes.length ? 'unknown' : 'idle');
		mkdirSync(join(root, 'remote'), { recursive: true });
		for (const tool of remotes)
			writeFileSync(
				join(root, 'remote', tool + '.json'),
				JSON.stringify({ state: 'sign-in-needed' })
			);
		expect(activityStatus(root, config.remotes)).toBe('idle');
		// Local/native work still counts independently of supervisor selection.
		for (const tool of ['claude', 'codex']) {
			activity(tool, 'local-session', 'background', true, root);
			expect(activityStatus(root, config.remotes)).toBe('busy');
			activity(tool, 'local-session', 'background', false, root);
		}
	}
});

test('unreadable image inventory never proves absent observers or an idle runtime', () => {
	const root = fixture(),
		manifest = join(root, 'image.json');
	for (const value of ['', '{}', '{"harnesses":[]}', '{"harnesses":["opencode","future"]}']) {
		writeFileSync(manifest, value);
		const expected = includedRemotes(manifest);
		expect(expected).toEqual(['claude', 'codex']);
		expect(activityStatus(root, expected)).toBe('unknown');
	}
});

test('a quiet, observed runtime sends no request; a turn has no time-based expiry', async () => {
	const root = fixture();
	let requests = 0;
	const fetch = async () => {
		requests++;
		return new Response(null);
	};
	expect((await tick({ root, fetch })).activity).toBe('idle');
	expect(requests).toBe(0);
	event(root, 'UserPromptSubmit');
	const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
	for (const name of readdirSync(join(root, 'activity')))
		utimesSync(join(root, 'activity', name), yesterday, yesterday);
	for (let i = 0; i < 3; i++) expect((await tick({ root, fetch })).activity).toBe('busy');
	expect(requests).toBe(3);
	event(root, 'Stop');
	expect((await tick({ root, fetch })).activity).toBe('idle');
	expect(requests).toBe(3);
});

test('a native Codex child remains active after its parent ends, then clears its own tool turn', () => {
	const root = fixture();
	event(root, 'UserPromptSubmit');
	const child = (name: string) =>
		event(
			root,
			name,
			{ turn_id: 'child-turn', agent_id: 'child', tool_name: 'Bash', tool_use_id: 'shell' },
			'codex',
			'child'
		);
	child('SubagentStart');
	child('PreToolUse');
	event(root, 'Stop');
	expect(activityStatus(root, [])).toBe('busy');
	child('PostToolUse');
	expect(activityStatus(root, [])).toBe('busy');
	// Native children emit SubagentStop, not root Stop, in their own session.
	child('SubagentStop');
	expect(activityStatus(root, [])).toBe('idle');
});

test.each(['request_user_input', 'Bash', 'apply_patch', 'mcp__fixture__tool'])(
	'Codex %s cancellation needs no successful PostToolUse to return idle',
	(tool_name) => {
		const root = fixture();
		event(root, 'PreToolUse', { tool_name, tool_use_id: 'call-1' });
		expect(activityStatus(root, [])).toBe('busy');
		// Native cancellation emits Interrupt without successful PostToolUse.
		event(root, 'Interrupt');
		expect(activityStatus(root, [])).toBe('idle');

		event(root, 'PreToolUse', { tool_name: 'request_user_input', tool_use_id: 'question-2' });
		event(root, 'PreToolUse', { turn_id: 'newer', tool_name: 'Bash', tool_use_id: 'shell' });
		event(
			root,
			'SubagentStart',
			{ agent_id: 'independent-agent', turn_id: 'child-turn' },
			'codex',
			'child-session'
		);
		event(root, 'Interrupt');
		expect(activityStatus(root, [])).toBe('busy');
		event(root, 'PostToolUse', { tool_name: 'request_user_input', tool_use_id: 'question-2' });
		expect(activityStatus(root, [])).toBe('busy');
		event(root, 'Stop', { turn_id: 'newer' });
		expect(activityStatus(root, [])).toBe('busy');
		event(root, 'PostToolUse', { tool_use_id: 'shell' });
		expect(activityStatus(root, [])).toBe('busy');
		event(
			root,
			'SubagentStop',
			{ agent_id: 'independent-agent', turn_id: 'child-turn' },
			'codex',
			'child-session'
		);
		expect(activityStatus(root, [])).toBe('idle');
	}
);

test('a failed Codex tool is protected until its turn finishes without PostToolUse', () => {
	const root = fixture();
	event(root, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'failed' });
	expect(activityStatus(root, [])).toBe('busy');
	event(root, 'Stop');
	expect(activityStatus(root, [])).toBe('idle');
});

test('Claude tools still require their independent completion after interruption', () => {
	const root = fixture();
	event(root, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'independent' }, 'claude');
	event(root, 'Interrupt', {}, 'claude');
	expect(activityStatus(root, [])).toBe('busy');
	event(root, 'PostToolUseFailure', { tool_use_id: 'independent' }, 'claude');
	expect(activityStatus(root, [])).toBe('idle');
});

test('compaction and resume do not erase active work; duplicate notifications are idempotent', () => {
	const root = fixture();
	event(root, 'UserPromptSubmit');
	event(root, 'UserPromptSubmit');
	event(root, 'SessionStart', { source: 'compact' });
	event(root, 'SessionStart', { source: 'resume' });
	expect(activityStatus(root, [])).toBe('busy');
	event(root, 'Stop');
	event(root, 'Stop');
	expect(activityStatus(root, [])).toBe('idle');
});

test('Codex late completion cannot clear a newer turn and missing turn identity is refused', () => {
	const root = fixture();
	event(root, 'UserPromptSubmit', { turn_id: 'earlier' });
	event(root, 'UserPromptSubmit', { turn_id: 'newer' });
	event(root, 'Stop', { turn_id: 'earlier' });
	expect(activityStatus(root, [])).toBe('busy');
	for (const turn_id of [undefined, null, '', 7])
		expect(() => event(root, 'Stop', { turn_id })).toThrow('turn identity');
	expect(activityStatus(root, [])).toBe('busy');
	event(root, 'Stop', { turn_id: 'newer' });
	expect(activityStatus(root, [])).toBe('idle');
});

test('Claude background work, session wakeups and missing status keep the runtime awake', () => {
	const root = fixture();
	for (const extra of [
		{},
		{ background_tasks: [{ id: 'background' }], session_crons: [] },
		{ background_tasks: [], session_crons: [{ id: 'wakeup' }] }
	]) {
		event(root, 'UserPromptSubmit', {}, 'claude');
		event(root, 'Stop', extra, 'claude');
		expect(activityStatus(root, [])).toBe(Object.keys(extra).length ? 'busy' : 'unknown');
	}
	event(root, 'Stop', { background_tasks: [], session_crons: [] }, 'claude');
	expect(activityStatus(root, [])).toBe('idle');
});

test('native session end only removes that session; no prompt, tool argument or path is retained', () => {
	const root = fixture();
	event(
		root,
		'PreToolUse',
		{ tool_use_id: 'a', tool_input: { password: 'never-store-this' } },
		'codex',
		'../../private/session'
	);
	event(root, 'UserPromptSubmit', { prompt: 'never-store-this' }, 'claude', 'other-session');
	event(root, 'SessionEnd', {}, 'codex', '../../private/session');
	expect(activityStatus(root, [])).toBe('busy');
	for (const file of readdirSync(join(root, 'activity'))) {
		expect(file).not.toContain('private');
		expect(file).not.toContain('other-session');
		expect(readFileSync(join(root, 'activity', file), 'utf8')).toBe('');
	}
});

test('unknown startup, unobserved native workers and consent waits fail awake', async () => {
	const root = fixture();
	mkdirSync(join(root, 'remote'));
	initialize(
		{
			FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://instance.example/',
			FH_CLAUDE_REMOTE: '0',
			OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root)
		},
		root
	);
	let requests = 0;
	const fetch = async () => {
		requests++;
		return new Response(null);
	};
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	coverage('opencode', true, root);
	writeFileSync(join(root, 'remote/codex.json'), JSON.stringify({ state: 'process-running' }));
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	event(root, 'SessionStart');
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	writeFileSync(
		join(root, 'remote/codex-activity.json'),
		JSON.stringify({ activity: 'idle', checkedAt: new Date().toISOString() })
	);
	expect((await tick({ root, fetch })).activity).toBe('idle');
	writeFileSync(join(root, 'remote/codex.json'), JSON.stringify({ state: 'approval-needed' }));
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	writeFileSync(join(root, 'remote/codex.json'), JSON.stringify({ state: 'waiting-to-retry' }));
	expect((await tick({ root, fetch })).activity).toBe('idle');
	expect(requests).toBe(4);
});

test('unsigned-in remotes are inactive, but observed work and unknown activated coverage stay awake', async () => {
	const root = fixture();
	mkdirSync(join(root, 'remote'));
	initialize(
		{ FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://instance.example/', OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root) },
		root
	);
	coverage('opencode', true, root);
	for (const tool of ['claude', 'codex'])
		writeFileSync(
			join(root, 'remote', `${tool}.json`),
			JSON.stringify({ state: 'sign-in-needed' })
		);
	let requests = 0;
	const fetch = async () => {
		requests++;
		return new Response(null);
	};
	expect((await tick({ root, fetch })).activity).toBe('idle');
	expect(requests).toBe(0);
	// Genuine native work takes precedence even if a supervisor is waiting.
	event(root, 'UserPromptSubmit');
	expect((await tick({ root, fetch })).activity).toBe('busy');
	event(root, 'Stop');
	writeFileSync(join(root, 'remote/codex.json'), JSON.stringify({ state: 'process-running' }));
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	event(root, 'SessionStart');
	writeFileSync(
		join(root, 'remote/codex-activity.json'),
		JSON.stringify({ activity: 'idle', checkedAt: new Date().toISOString() })
	);
	expect((await tick({ root, fetch })).activity).toBe('idle');
	writeFileSync(join(root, 'remote/claude.json'), JSON.stringify({ state: 'approval-needed' }));
	expect((await tick({ root, fetch })).activity).toBe('unknown');
	expect(requests).toBe(3);
});

test('a hook-reporting error remains unknown until a new boot', () => {
	const root = fixture();
	writeFileSync(join(root, 'activity/unknown'), '');
	expect(activityStatus(root, [])).toBe('unknown');
	initialize({}, root);
	coverage('opencode', true, root);
	expect(activityStatus(root, [])).toBe('idle');
});

test('a new boot clears old keep-alive failures; status reports failures without credentials', async () => {
	const root = fixture();
	event(root, 'UserPromptSubmit');
	await tick({ root, fetch: async () => new Response(null, { status: 503 }) });
	event(root, 'Stop');
	const script = join(import.meta.dir, '../plugins/fhold/scripts/activity.mjs');
	const child = Bun.spawn(['node', script, 'status'], {
		env: { ...process.env, FH_RUNTIME_DIR: root },
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const status = JSON.parse(await new Response(child.stdout).text());
	expect(await child.exited).toBe(1);
	expect(status.degraded).toBe(true);
	// Status reads the last tick, without making a second native API probe.
	expect(status.activity).toBe('busy');
	expect(status).not.toHaveProperty('url');
	expect(status).not.toHaveProperty('authorization');
	initialize({}, root);
	expect(() => readFileSync(join(root, 'keepalive-status.json'))).toThrow();
});

async function withOpenCode(
	run: (observe: typeof observeOpenCode, root: string) => void | Promise<void>
) {
	const root = fixture();
	const previous = process.env.FH_RUNTIME_DIR;
	process.env.FH_RUNTIME_DIR = root;
	writeFileSync(join(root, 'assistant.pid'), `${process.pid}\n`);
	try {
		await run(observeOpenCode, root);
	} finally {
		if (previous === undefined) delete process.env.FH_RUNTIME_DIR;
		else process.env.FH_RUNTIME_DIR = previous;
	}
}

test('standalone OpenCode can report work without owning managed coverage or sessions', async () => {
	await withOpenCode(async (observe, root) => {
		const owner = join(root, 'assistant.pid');
		const original = openCodeCoverage({ directory: '/work' }, root);
		writeFileSync(owner, `${process.pid + 1}\n`);
		const cleanup = openCodePlugin.setup({
			location: { directory: '/work' },
			event: {
				async *subscribe() {
					yield { type: 'session.idle', data: { sessionID: 'shared' } };
				}
			}
		});
		observe({ type: 'session.execution.started', data: { sessionID: 'shared' } });
		await Bun.sleep(0);
		cleanup();
		expect(activityStatus(root, [])).toBe('busy');
		observe({ type: 'session.execution.started', data: { sessionID: 'shared' } }, false);
		observe({ type: 'session.idle', data: { sessionID: 'shared' } });
		expect(activityStatus(root, [])).toBe('busy');
		observe({ type: 'session.idle', data: { sessionID: 'shared' } }, false);
		expect(activityStatus(root, [])).toBe('idle');
		original();
		expect(activityStatus(root, [])).toBe('unknown');
	});
});

test.each([false, true])(
	'native OpenCode location shutdown preserves idle and does not retire active work (stream ends first: %s)',
	async (streamEnds) => {
		await withOpenCode(async (observe, root) => {
			const setup = () =>
				openCodePlugin.setup({
					location: { directory: '/work' },
					event: {
						async *subscribe({ signal }: { signal: AbortSignal }) {
							yield { type: 'location.shutdown', location: { directory: '/work' } };
							if (streamEnds) return;
							await new Promise<void>((resolve) =>
								signal.addEventListener('abort', () => resolve(), { once: true })
							);
						}
					}
				});
			const cleanup = setup();
			await Bun.sleep(0);
			cleanup();
			await Bun.sleep(0);
			expect(activityStatus(root, [])).toBe('idle');
			const nextCleanup = setup();
			observe({ type: 'session.execution.started', data: { sessionID: 'active' } });
			await Bun.sleep(0);
			nextCleanup();
			await Bun.sleep(0);
			expect(activityStatus(root, [])).toBe('busy');
		});
	}
);

for (const location of [
	undefined,
	{ directory: '/other' },
	{ directory: '/work', workspaceID: 'other' }
]) {
	test(`OpenCode plugin cleanup without its own location shutdown loses coverage (${JSON.stringify(location)})`, async () => {
		await withOpenCode(async (_observe, root) => {
			const cleanup = openCodePlugin.setup({
				location: { directory: '/work' },
				event: {
					async *subscribe({ signal }: { signal: AbortSignal }) {
						if (location) yield { type: 'location.shutdown', location };
						await new Promise<void>((resolve) =>
							signal.addEventListener('abort', () => resolve(), { once: true })
						);
					}
				}
			});
			await Bun.sleep(0);
			expect(activityStatus(root, [])).toBe('idle');
			cleanup();
			await Bun.sleep(0);
			expect(activityStatus(root, [])).toBe('unknown');
			let requests = 0;
			expect(
				(
					await tick({
						root,
						fetch: async () => {
							requests++;
							return new Response(null);
						}
					})
				).sent
			).toBe(true);
			expect(requests).toBe(1);
		});
	});
}

for (const failure of ['end', 'throw']) {
	test(`an unexpected OpenCode event stream ${failure} remains conservative after cleanup`, async () => {
		await withOpenCode(async (_observe, root) => {
			const cleanup = openCodePlugin.setup({
				location: { directory: '/work' },
				event: {
					async *subscribe() {
						yield { type: 'session.message.created', data: { sessionID: 'idle' } };
						if (failure === 'throw') throw Error('fixture observation failure');
					}
				}
			});
			await Bun.sleep(0);
			expect(activityStatus(root, [])).toBe('unknown');
			cleanup();
			expect(activityStatus(root, [])).toBe('unknown');
		});
	});
}

test('an OpenCode observation failure does not reject a native event', async () => {
	await withOpenCode((observe, root) => {
		observe({ type: 'session.shell.started', data: { sessionID: 'a' } });
		expect(activityStatus(root, [])).toBe('unknown');
		observe({ type: 'session.idle', data: { sessionID: 'still-works' } });
		expect(activityStatus(root, [])).toBe('unknown');
	});
});

test('OpenCode append-only messages do not invent active work', async () => {
	await withOpenCode((observe, root) => {
		observe({
			type: 'session.message.created',
			data: { sessionID: 'append-only', message: { type: 'user' } }
		});
		expect(activityStatus(root, [])).toBe('idle');
	});
});

test('OpenCode tools, shells and terminal events preserve overlapping work', async () => {
	await withOpenCode((observe, root) => {
		const tool = (id: string, type: string, sessionID = 'a') =>
			observe({ type, data: { id, sessionID } });
		tool('one', 'session.tool.called');
		tool('two', 'session.tool.called');
		expect(activityStatus(root, [])).toBe('busy');
		tool('one', 'session.tool.failed');
		expect(activityStatus(root, [])).toBe('busy');
		tool('two', 'session.tool.success');
		expect(activityStatus(root, [])).toBe('idle');
		observe({ type: 'session.execution.started', data: { sessionID: 'a' } });
		observe({ type: 'session.shell.started', data: { sessionID: 'b', shell: { id: 'shell' } } });
		observe({ type: 'session.execution.interrupted', data: { sessionID: 'a' } });
		expect(activityStatus(root, [])).toBe('busy');
		observe({ type: 'session.shell.ended', data: { sessionID: 'b', shell: { id: 'shell' } } });
		expect(activityStatus(root, [])).toBe('idle');
		for (const type of [
			'session.execution.succeeded',
			'session.execution.failed',
			'session.idle',
			'session.deleted'
		]) {
			observe({ type: 'session.execution.started', data: { sessionID: 'a' } });
			observe({ type, data: { sessionID: 'a' } });
			expect(activityStatus(root, [])).toBe('idle');
		}
	});
});

test('Claude batch completion releases denied and cancelled tools without ending the turn', () => {
	const root = fixture();
	event(root, 'PreToolUse', { tool_use_id: 'denied' }, 'claude');
	event(root, 'PreToolUse', { tool_use_id: 'cancelled' }, 'claude');
	event(
		root,
		'PostToolBatch',
		{ tool_calls: [{ tool_use_id: 'denied' }, { tool_use_id: 'cancelled' }] },
		'claude'
	);
	expect(activityStatus(root, [])).toBe('busy');
	event(root, 'Stop', { background_tasks: [], session_crons: [] }, 'claude');
	expect(activityStatus(root, [])).toBe('idle');
});

test('Claude subagent completion refreshes the parent background-work inventory', () => {
	const root = fixture();
	event(root, 'SubagentStart', { agent_id: 'child' }, 'claude');
	event(root, 'Stop', { background_tasks: [{ id: 'child' }], session_crons: [] }, 'claude');
	expect(activityStatus(root, [])).toBe('busy');
	event(
		root,
		'SubagentStop',
		{ agent_id: 'child', background_tasks: [], session_crons: [] },
		'claude'
	);
	expect(activityStatus(root, [])).toBe('idle');
});

test('boot observations are reset without touching native user state', () => {
	const root = fixture();
	writeFileSync(join(root, 'user-state'), 'preserve');
	activity('opencode', 'a', 'turn', true, root);
	initialize({}, root);
	expect(readdirSync(join(root, 'activity'))).toEqual([]);
	expect(readFileSync(join(root, 'user-state'), 'utf8')).toBe('preserve');
});

test.each([undefined, 'off'])('mode %s disables keep-alive even with a URL and unusable credentials', async (mode) => {
	const root = fixture();
	expect(initialize({
		FH_KEEPALIVE_MODE: mode,
		FH_KEEPALIVE_URL: 'not-a-valid-url',
		FH_KEEPALIVE_AUTHORIZATION_FILE: '/nonexistent/disabled-auth',
		OPENCODE_SERVER_PASSWORD_FILE: '/nonexistent/disabled-native-auth'
	}, root)).toEqual({ enabled: false });
	activity('opencode', 'work', 'turn', true, root);
	const unexpected = async () => { throw Error('disabled mode must not make requests'); };
	expect(await keepaliveTick({ root, fetch: unexpected, nativeFetch: unexpected })).toEqual({ enabled: false });
	expect(keepaliveStatus(root)).toEqual({ enabled: false, activity: 'disabled', degraded: false });
});

test.each(['confirmed', 'aggressive'])('%s keeps confirmed work alive and applies its uncertainty policy', async (mode) => {
	const root = fixture();
	initialize({ FH_KEEPALIVE_MODE: mode, FH_KEEPALIVE_URL: 'https://example.invalid/',
		OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root), FH_CODEX_REMOTE: '0', FH_CLAUDE_REMOTE: '0' }, root);
	let requests = 0;
	const fetch = async () => { requests++; return new Response(null); };
	for (const fault of ['initial-coverage', 'native-api']) {
		if (fault === 'native-api') coverage('opencode', true, root);
		const result = await tick({ root, fetch, ...(fault === 'native-api' ? {
			nativeFetch: async () => new Response(null, { status: 503 })
		} : {}) });
		expect(result).toMatchObject({ mode, activity: 'unknown', sent: mode === 'aggressive', degraded: true });
		expect(keepaliveStatus(root)).toMatchObject({ mode, activity: 'unknown', degraded: true });
	}
	expect(requests).toBe(mode === 'aggressive' ? 2 : 0);
	activity('opencode', 'work', 'turn', true, root);
	expect(await tick({ root, fetch })).toMatchObject({ activity: 'busy', sent: true, degraded: false });
	expect(await tick({ root, fetch: async () => new Response(null, { status: 503 }) })).toMatchObject({ activity: 'busy', sent: false, degraded: true });
	activity('opencode', 'work', 'turn', false, root);
	const beforeIdle = requests;
	expect(await tick({ root, fetch })).toMatchObject({ activity: 'idle', sent: false, degraded: false });
	expect(requests).toBe(beforeIdle);
	// Losing event coverage after confirmed work must not silently become idle.
	const lose = openCodeCoverage({ directory: '/work' }, root);
	lose();
	expect(await tick({ root, fetch })).toMatchObject({ activity: 'unknown', reason: 'opencode-coverage-lost', sent: mode === 'aggressive', degraded: true });
});

test('confirmed unknown diagnostics describe suppression without inventing a failed request', async () => {
	const root = fixture();
	initialize({ FH_KEEPALIVE_MODE: 'confirmed', FH_KEEPALIVE_URL: 'https://example.invalid/' }, root);
	const child = Bun.spawn([process.execPath, new URL('../plugins/fhold/scripts/activity.mjs', import.meta.url).pathname, 'tick'], {
		env: { ...process.env, FH_RUNTIME_DIR: root }, stdout: 'pipe', stderr: 'pipe'
	});
	expect(await child.exited).toBe(0);
	const diagnostic = await new Response(child.stderr).text();
	expect(diagnostic).toContain('confirmed mode suppresses heartbeats');
	expect(diagnostic).not.toContain('request failed');
	expect(diagnostic).not.toContain('example.invalid');
	expect(keepaliveStatus(root)).toMatchObject({ activity: 'unknown', sent: false, degraded: true });
});

test('enabled policies require a URL and reject unsupported mode names', () => {
	for (const mode of ['off', 'confirmed', 'aggressive', 'always']) {
		expect(keepaliveConfig({ FH_KEEPALIVE_MODE: mode })).toEqual({ enabled: false });
	}
	for (const mode of ['activity', 'passive', 'alway', 'CONFIRMED']) {
		expect(() => keepaliveConfig({ FH_KEEPALIVE_MODE: mode })).toThrow('FH_KEEPALIVE_MODE');
	}
});

test('always mode sends every tick without activity probes; a URL is also required', async () => {
	const root = fixture();
	expect(keepaliveConfig({ FH_KEEPALIVE_MODE: 'always' })).toEqual({ enabled: false });
	expect(() =>
		keepaliveConfig({ FH_KEEPALIVE_URL: 'https://example.invalid', FH_KEEPALIVE_MODE: 'alway' })
	).toThrow('MODE');
	expect(keepaliveConfig({ FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://example.invalid' }).mode).toBe('aggressive');
	initialize(
		{
			FH_KEEPALIVE_URL: 'https://example.invalid',
			FH_KEEPALIVE_MODE: 'always',
			OPENCODE_SERVER_PASSWORD_FILE: '/nonexistent/unused-native-password',
			OPENCODE_PORT: 'invalid-unused-port'
		},
		root
	);
	let requests = 0;
	const nativeFetch = async () => {
		throw Error('always mode must not inspect native activity');
	};
	for (const state of ['unobserved', 'busy', 'idle']) {
		if (state === 'busy') event(root, 'UserPromptSubmit');
		if (state === 'idle') {
			event(root, 'Stop');
			coverage('opencode', true, root);
		}
		const result = await keepaliveTick({
			root,
			nativeFetch,
			fetch: async () => {
				requests++;
				return new Response(null);
			}
		});
		expect(result).toMatchObject({
			mode: 'always',
			activity: 'not-checked',
			reason: 'always-on',
			sent: true,
			degraded: false
		});
	}
	expect(requests).toBe(3);
	expect(
		(
			await keepaliveTick({
				root,
				nativeFetch,
				fetch: async () => new Response(null, { status: 503 })
			})
		).degraded
	).toBe(true);
});

test('unknown activity is visibly degraded even when heartbeats succeed, and recovers on real coverage', async () => {
	const root = fixture();
	coverage('opencode', false, root);
	const fetch = async () => new Response(null);
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'unknown',
		reason: 'opencode-unobserved',
		sent: true,
		degraded: true
	});
	expect(keepaliveStatus(root).degraded).toBe(true);
	coverage('opencode', true, root);
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'idle',
		sent: false,
		degraded: false
	});
	expect(keepaliveStatus(root).degraded).toBe(false);
});

test('retained work cannot conceal a lost OpenCode subscription or failed native inspection', async () => {
	const root = fixture();
	const loseCoverage = openCodeCoverage({ directory: '/work' }, root);
	activity('opencode', 'active', 'turn', true, root);
	const fetch = async () => new Response(null);
	expect(
		await tick({ root, fetch, nativeFetch: async () => new Response(null, { status: 503 }) })
	).toMatchObject({ activity: 'unknown', sent: true, degraded: true });
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'busy',
		sent: true,
		degraded: false
	});
	loseCoverage();
	openCodeCoverage({ directory: '/work' }, root);
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'unknown',
		reason: 'opencode-coverage-lost',
		sent: true,
		degraded: true
	});
	activity('opencode', 'active', 'turn', false, root);
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'unknown',
		reason: 'opencode-coverage-lost',
		sent: true,
		degraded: true
	});
	initialize(
		{
			FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://instance.example/api/info',
			OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root),
			FH_CODEX_REMOTE: '0',
			FH_CLAUDE_REMOTE: '0'
		},
		root
	);
	openCodeCoverage({ directory: '/work' }, root);
	expect(await tick({ root, fetch })).toMatchObject({
		activity: 'idle',
		sent: false,
		degraded: false
	});
});

test('status detects absent, malformed, future and stale tick times without probing the runtime', () => {
	const root = fixture();
	expect(keepaliveStatus(root)).toMatchObject({ degraded: true, reason: 'heartbeat-not-observed' });
	const now = Date.now();
	for (const checkedAt of [
		undefined,
		'invalid',
		new Date(now + 1000).toISOString(),
		new Date(now - 61000).toISOString()
	]) {
		writeFileSync(
			join(root, 'keepalive-status.json'),
			JSON.stringify({ activity: 'idle', checkedAt, degraded: false })
		);
		expect(keepaliveStatus(root, now)).toMatchObject({ degraded: true, activity: 'unknown' });
	}
});

test('a session-scoped reporting error clears only after that exact session ends', () => {
	const root = fixture();
	report(
		() => {
			throw Error('private input');
		},
		root,
		{ tool: 'claude', session: 'bad' }
	);
	event(root, 'SessionEnd', {}, 'claude', 'other');
	expect(activityStatus(root, [])).toBe('unknown');
	event(root, 'SessionEnd', {}, 'claude', 'bad');
	expect(activityStatus(root, [])).toBe('idle');
});

test('Claude subagent stop without optional inventories does not invent permanent background work', () => {
	const root = fixture();
	event(root, 'SubagentStart', { agent_id: 'child' }, 'claude');
	event(root, 'SubagentStop', { agent_id: 'child' }, 'claude');
	expect(activityStatus(root, [])).toBe('idle');
	// Missing inventory cannot erase previously observed background tasks.
	event(root, 'Stop', { background_tasks: [{ id: 'other' }], session_crons: [] }, 'claude');
	event(root, 'SubagentStop', { agent_id: 'child' }, 'claude');
	expect(activityStatus(root, [])).toBe('busy');
});

test.each(['PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop'])(
	'Claude %s requires a matchable native identity',
	(name) => {
		const root = fixture();
		for (const id of [undefined, '', 42, 'a'.repeat(1025)]) {
			expect(() => event(root, name, { tool_use_id: id, agent_id: id }, 'claude')).toThrow();
		}
		// No placeholder tool/child can strand the session after actual completion.
		event(root, 'Stop', { background_tasks: [], session_crons: [] }, 'claude');
		expect(activityStatus(root, [])).toBe('idle');
	}
);

test('an OpenCode terminal event cannot clear an overlapping shell in the same session', async () => {
	await withOpenCode((observe, root) => {
		observe({ type: 'session.shell.started', data: { sessionID: 'a', shell: { id: 'shell' } } });
		observe({ type: 'session.execution.started', data: { sessionID: 'a' } });
		observe({ type: 'session.execution.succeeded', data: { sessionID: 'a' } });
		expect(activityStatus(root, [])).toBe('busy');
		observe({ type: 'session.idle', data: { sessionID: 'a' } });
		expect(activityStatus(root, [])).toBe('busy');
		observe({ type: 'session.shell.ended', data: { sessionID: 'a', shell: { id: 'shell' } } });
		expect(activityStatus(root, [])).toBe('idle');
	});
});

test('malformed OpenCode tool/shell identities cannot create permanent placeholder work', async () => {
	await withOpenCode((observe, root) => {
		for (const type of [
			'session.tool.called',
			'session.tool.success',
			'session.shell.started',
			'session.shell.ended'
		]) {
			observe({ type, data: { sessionID: 'bad' } });
			expect(activityStatus(root, [])).toBe('unknown');
			observe({ type: 'session.deleted', data: { sessionID: 'bad' } });
			expect(activityStatus(root, [])).toBe('idle');
		}
	});
});

test('OpenCode coverage loss is isolated by location and replacement generation', async () => {
	await withOpenCode(async (_observe, root) => {
		const setup = (directory: string) =>
			openCodePlugin.setup({
				location: { directory },
				event: {
					async *subscribe({ signal }: { signal: AbortSignal }) {
						await new Promise<void>((resolve) =>
							signal.addEventListener('abort', () => resolve(), { once: true })
						);
					}
				}
			});
		const first = setup('/first');
		const old = setup('/second');
		const replacement = setup('/second');
		old();
		expect(activityStatus(root, [])).toBe('idle');
		first();
		expect(activityStatus(root, [])).toBe('unknown');
		const restored = setup('/first');
		expect(activityStatus(root, [])).toBe('unknown');
		replacement();
		restored();
	});
});

test('Codex native busy observations override missing hook markers and stale observations cannot prove idle', () => {
	const root = fixture();
	mkdirSync(join(root, 'remote'));
	writeFileSync(join(root, 'remote/codex.json'), JSON.stringify({ state: 'process-running' }));
	// Native observation is the only readiness receipt; SessionStart is not required.
	expect(activityStatus(root, ['codex'])).toBe('unknown');
	const write = (activity: string, checkedAt = new Date().toISOString()) =>
		writeFileSync(
			join(root, 'remote/codex-activity.json'),
			JSON.stringify({ activity, checkedAt })
		);
	write('busy');
	expect(activityStatus(root, ['codex'])).toBe('busy');
	write('idle');
	expect(activityStatus(root, ['codex'])).toBe('idle');
	write('idle', new Date(Date.now() + 60_000).toISOString());
	expect(activityStatus(root, ['codex'])).toBe('unknown');
	write('idle', new Date(Date.now() - 61000).toISOString());
	expect(activityStatus(root, ['codex'])).toBe('unknown');
	activity('codex', 'active', 'turn:active', true, root);
	expect(activityStatus(root, ['codex'])).toBe('unknown');
	write('busy');
	expect(activityStatus(root, ['codex'])).toBe('busy');
	activity('codex', 'active', 'turn:active', false, root);
	write('unknown');
	event(root, 'SessionStart');
	expect(activityStatus(root, ['codex'])).toBe('unknown');
	write('idle');
	expect(activityStatus(root, ['codex'])).toBe('idle');
});

test('keep-alive is opt-in and never implicitly forwards the native password', async () => {
	expect(keepaliveConfig({ OPENCODE_SERVER_PASSWORD: 'secret' })).toEqual({ enabled: false });
	const root = fixture();
	const headers = async (env: Record<string, string>) => {
		initialize({ FH_KEEPALIVE_MODE: 'always', ...env }, root);
		let sent: RequestInit['headers'];
		await tick({
			root,
			fetch: async (_url: string, init: RequestInit) => {
				sent = init.headers;
				return new Response(null);
			}
		});
		return sent;
	};
	const native = { OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root) };
	expect(await headers({ ...native, FH_KEEPALIVE_URL: 'https://other.example/' })).toEqual({});
	expect(
		await headers({
			...native,
			FH_KEEPALIVE_URL: 'https://instance.example/api/info',
			FH_KEEPALIVE_AUTH: 'opencode'
		})
	).toEqual({ Authorization: `Basic ${Buffer.from('opencode:native-fixture').toString('base64')}` });
	for (const url of [
		'ftp://host/',
		'https://user:secret@host/',
		'https://host/#fragment',
		'/relative'
	])
		expect(() => keepaliveConfig({ FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: url })).toThrow();
});

test('keepalive.json keeps credential paths, and each tick reads the current credentials', async () => {
	const root = fixture();
	initialize(
		{
			FH_KEEPALIVE_MODE: 'always', FH_KEEPALIVE_URL: 'https://instance.example/api/info',
			FH_KEEPALIVE_AUTH: 'opencode',
			OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root)
		},
		root
	);
	const stored = readFileSync(join(root, 'keepalive.json'), 'utf8');
	expect(stored).toContain(passwordFile(root));
	expect(stored).not.toContain('native-fixture');
	expect(stored).not.toContain(Buffer.from('opencode:native-fixture').toString('base64'));
	const sent: unknown[] = [];
	const fetch = async (_url: string, init: RequestInit) => {
		sent.push(init.headers);
		return new Response(null);
	};
	await tick({ root, fetch });
	writeFileSync(passwordFile(root), 'rotated-fixture\n');
	await tick({ root, fetch });
	expect(sent).toEqual([
		{ Authorization: `Basic ${Buffer.from('opencode:native-fixture').toString('base64')}` },
		{ Authorization: `Basic ${Buffer.from('opencode:rotated-fixture').toString('base64')}` }
	]);

	// A password supplied only in the environment stays there.
	const env = { OPENCODE_SERVER_PASSWORD: 'environment-fixture' };
	initialize(
		{ FH_KEEPALIVE_MODE: 'always', FH_KEEPALIVE_URL: 'https://instance.example/api/info', FH_KEEPALIVE_AUTH: 'opencode', ...env },
		root
	);
	expect(readFileSync(join(root, 'keepalive.json'), 'utf8')).not.toContain('environment-fixture');
	sent.length = 0;
	await tick({ root, fetch, env });
	expect(sent).toEqual([
		{ Authorization: `Basic ${Buffer.from('opencode:environment-fixture').toString('base64')}` }
	]);

	const file = join(root, 'authorization');
	writeFileSync(file, 'Bearer first-synthetic\n', { mode: 0o600 });
	initialize(
		{ FH_KEEPALIVE_MODE: 'always', FH_KEEPALIVE_URL: 'https://example.invalid/', FH_KEEPALIVE_AUTHORIZATION_FILE: file },
		root
	);
	expect(readFileSync(join(root, 'keepalive.json'), 'utf8')).not.toContain('first-synthetic');
	sent.length = 0;
	await tick({ root, fetch });
	writeFileSync(file, 'Bearer second-synthetic\n');
	await tick({ root, fetch });
	expect(sent).toEqual([
		{ Authorization: 'Bearer first-synthetic' },
		{ Authorization: 'Bearer second-synthetic' }
	]);
	// An unreadable credential fails that heartbeat, not the next one.
	rmSync(file);
	expect(await tick({ root, fetch })).toMatchObject({ sent: false, degraded: true });
});

test('arbitrary endpoints accept a private authorization file; diagnostics never retain it', async () => {
	const root = fixture();
	const file = join(root, 'authorization');
	writeFileSync(file, 'Bearer synthetic-credential\n', { mode: 0o600 });
	initialize(
		{
			FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://example.invalid/?private=synthetic',
			FH_KEEPALIVE_AUTHORIZATION_FILE: file
		},
		root
	);
	let observed: RequestInit | undefined;
	const result = await tick({
		root,
		fetch: async (_url: string, init: RequestInit) => {
			observed = init;
			return new Response(null);
		}
	});
	expect(observed?.headers).toEqual({ Authorization: 'Bearer synthetic-credential' });
	expect(observed?.redirect).toBe('error');
	expect(observed?.signal).toBeInstanceOf(AbortSignal);
	expect(result.sent).toBe(true);
	expect(readFileSync(join(root, 'keepalive-status.json'), 'utf8')).not.toContain('synthetic');
	writeFileSync(file, 'Bearer a\nInjected: value');
	expect(() =>
		keepaliveConfig({
			FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'https://example.invalid/',
			FH_KEEPALIVE_AUTHORIZATION_FILE: file
		})
	).toThrow();
});

test('failed HTTP responses and network errors are redacted and retried on the next tick', async () => {
	const root = fixture();
	event(root, 'UserPromptSubmit');
	expect(
		(
			await tick({
				root,
				fetch: async () => new Response('private upstream error', { status: 503 })
			})
		).sent
	).toBe(false);
	expect(
		(
			await tick({
				root,
				fetch: async () => {
					throw Error('private network error');
				}
			})
		).sent
	).toBe(false);
	expect((await tick({ root, fetch: async () => new Response(null) })).sent).toBe(true);
	expect(readFileSync(join(root, 'keepalive-status.json'), 'utf8')).not.toContain('private');
});

test('an unloaded native runtime remains quiet without scoped requests or credential forwarding', async () => {
	const root = fixture();
	const paths: string[] = [];
	const result = await keepaliveTick({
		root,
		fetch: async (url: string, init: RequestInit) => {
			const target = new URL(url);
			expect(target.origin).toBe('http://127.0.0.1:4096');
			expect(init.headers).toEqual({
				Authorization: `Basic ${Buffer.from('opencode:native-fixture').toString('base64')}`
			});
			expect(init.redirect).toBe('error');
			expect(init.signal).toBeInstanceOf(AbortSignal);
			paths.push(target.pathname);
			return Response.json(target.pathname === '/api/session/active' ? { data: {} } : []);
		}
	});
	expect(paths).toEqual(['/api/debug/location', '/api/session/active', '/api/debug/location']);
	expect(result.activity).toBe('idle');
	expect(result.sent).toBe(false);
});

test('oversized native inventory is cancelled and reported as unknown', async () => {
	const root = fixture();
	let cancelled = false;
	const result = await tick({
		root,
		fetch: async () => new Response(null),
		nativeFetch: async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array(1_048_577));
					},
					cancel() {
						cancelled = true;
					}
				})
			)
	});
	expect(cancelled).toBe(true);
	expect(result).toMatchObject({ activity: 'unknown', degraded: true, sent: true });
});

test.each(['shell', 'turn', 'idle', 'unrelated-plugins', 'invalid-shell', 'invalid-turn'])(
	'native %s inventory protects work whose start hook was missed',
	async (state) => {
		const root = fixture();
		const result = await tick({
			root,
			fetch: async () => new Response(null),
			nativeFetch: async (url: string) => {
				const path = new URL(url).pathname;
				if (path === '/api/debug/location') return Response.json([{ directory: '/work' }]);
				if (path === '/api/plugin')
					return Response.json({
						data: [
							{ id: 'fhold.activity', state: { status: 'active' } },
							...(state === 'unrelated-plugins'
								? [null, {}, { id: 'other', state: { status: 'new-upstream-status' } }]
								: [])
						]
					});
				if (path === '/api/shell')
					return Response.json({
						location: { directory: '/work' },
						data:
							state === 'shell'
								? [{ id: 'shell', status: 'running' }]
								: state === 'invalid-shell'
									? [{}]
									: []
					});
				if (path === '/api/session/active')
					return Response.json({
						data:
							state === 'turn' ? { turn: { type: 'running' } } : state === 'invalid-turn' ? [] : {}
					});
				throw Error('Unexpected native endpoint');
			}
		});
		const idle = ['idle', 'unrelated-plugins'].includes(state);
		expect(result.activity).toBe(state.startsWith('invalid') ? 'unknown' : idle ? 'idle' : 'busy');
		expect(result.sent).toBe(!idle);
		expect(result.degraded).toBe(state.startsWith('invalid'));
	}
);

test.each([
	'starting',
	'missing-other',
	'anonymous',
	'duplicate',
	'failed',
	'malformed',
	'empty-row',
	'null-row',
	'invalid-id',
	'invalid-state',
	'http',
	'network',
	'changed',
	'ambiguous'
])('native plugin inventory %s cannot suppress a heartbeat', async (failure) => {
	const root = fixture();
	let lists = 0;
	let heartbeats = 0;
	const signals: AbortSignal[] = [];
	const result = await keepaliveTick({
		root,
		fetch: async (url: string, init: RequestInit) => {
			const target = new URL(url);
			if (target.hostname === 'instance.example') {
				heartbeats++;
				expect(init.headers).toEqual({});
				return new Response(null);
			}
			if (!(init.signal instanceof AbortSignal)) throw Error('Missing inventory deadline');
			signals.push(init.signal);
			if (failure === 'network') throw Error('private-native-path');
			if (failure === 'http') return new Response('private-native-path', { status: 401 });
			if (target.pathname === '/api/session/active') return Response.json({ data: {} });
			if (target.pathname === '/api/shell')
				return Response.json({
					location: { directory: target.searchParams.get('location[directory]') },
					data: []
				});
			if (target.pathname === '/api/debug/location') {
				lists++;
				if (failure === 'ambiguous')
					return Response.json([{ directory: '/work' }, { directory: '/work' }]);
				if (failure === 'changed' && lists > 1) return Response.json([{ directory: '/new-work' }]);
				return Response.json([{ directory: '/work' }, { directory: '/second' }]);
			}
			// A healthy primary observer cannot hide a missing secondary observer.
			if (target.searchParams.get('location[directory]') === '/work' || failure === 'changed')
				return Response.json({ data: [{ id: 'fhold.activity', state: { status: 'active' } }] });
			if (failure === 'malformed') return Response.json({ data: {} });
			if (failure === 'missing-other')
				return Response.json({ data: [{ id: 'other', state: { status: 'new-upstream-status' } }] });
			if (failure === 'anonymous')
				return Response.json({ data: [{ state: { status: 'active' } }] });
			if (failure === 'duplicate')
				return Response.json({
					data: [
						{ id: 'fhold.activity', state: { status: 'active' } },
						{ id: 'fhold.activity', state: { status: 'failed' } }
					]
				});
			if (failure === 'empty-row') return Response.json({ data: [{}] });
			if (failure === 'null-row') return Response.json({ data: [null] });
			if (failure === 'invalid-id')
				return Response.json({ data: [{ id: 1, state: { status: 'active' } }] });
			if (failure === 'invalid-state')
				return Response.json({ data: [{ id: 'fhold.activity', state: { status: 'invalid' } }] });
			return Response.json({
				data: failure === 'failed' ? [{ id: 'fhold.activity', state: { status: 'failed' } }] : []
			});
		}
	});
	expect(result.activity).toBe('unknown');
	expect(result.sent).toBe(true);
	expect(heartbeats).toBe(1);
	expect(new Set(signals).size).toBe(1);
	expect(readFileSync(join(root, 'keepalive-status.json'), 'utf8')).not.toContain('private');
	// Native unload can hide still-running shells. A known plugin gap stays
	// uncertain across empty inventories; transient read failures can recover.
	// A starting location's unpublished (empty) inventory proves no gap.
	const gap = ['missing-other', 'anonymous', 'failed'].includes(failure);
	expect(result.reason).toBe(
		gap
			? 'opencode-coverage-lost'
			: failure === 'starting'
				? 'opencode-location-starting'
				: 'native-inspection-unavailable'
	);
	expect(readdirSync(join(root, 'activity')).includes('opencode-coverage-lost')).toBe(gap);
	const recovered = await tick({ root, fetch: async () => new Response(null) });
	expect(recovered.activity).toBe(gap ? 'unknown' : 'idle');
	if (gap) expect(recovered.reason).toBe('opencode-coverage-lost');
});

// OpenCode 2.2.6 lists a location in /api/debug/location before its plugin host
// publishes: /api/plugin then returns no rows at all (not even built-ins) until
// the native plugin.updated event. Sequences below replay captured native traces.
const published = (...extra: unknown[]) => ({
	data: [
		{ id: 'opencode.agent', source: { type: 'builtin' }, state: { status: 'active' } },
		...extra
	]
});
const observer = { id: 'fhold.activity', source: { type: 'local' }, state: { status: 'active' } };
function native(state: {
	locations: string[];
	plugins: Record<string, unknown>;
	shells?: Record<string, unknown[]>;
	sessions?: Record<string, unknown>;
	requests?: string[];
}) {
	return async (url: string) => {
		const target = new URL(url);
		const directory = target.searchParams.get('location[directory]') ?? '';
		state.requests?.push(`${target.pathname} ${directory}`.trim());
		if (target.pathname === '/api/debug/location')
			return Response.json(state.locations.map((location) => ({ directory: location })));
		if (target.pathname === '/api/plugin') return Response.json(state.plugins[directory]);
		if (target.pathname === '/api/shell')
			return Response.json({ location: { directory }, data: state.shells?.[directory] ?? [] });
		if (target.pathname === '/api/session/active')
			return Response.json({ data: state.sessions ?? {} });
		throw Error('Unexpected native endpoint');
	};
}
const latched = (root: string) =>
	readdirSync(join(root, 'activity')).includes('opencode-coverage-lost');

test('a starting native location with an unpublished plugin inventory is not a coverage gap', async () => {
	const root = fixture();
	openCodeCoverage({ directory: '/work' }, root);
	// Captured order: location listed, observer setup, a real shell created, and
	// only then plugin.updated. The observer already exists during the window.
	const state = {
		locations: ['/work'],
		plugins: { '/work': { data: [] } } as Record<string, unknown>,
		shells: { '/work': [{ id: 'sh_long', status: 'running' }] } as Record<string, unknown[]>
	};
	const fetch = async () => new Response(null);
	const starting = await tick({ root, fetch, nativeFetch: native(state) });
	expect(starting).toMatchObject({
		activity: 'unknown',
		reason: 'opencode-location-starting',
		degraded: true
	});
	expect(latched(root)).toBe(false);
	state.plugins['/work'] = published(observer);
	expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
		activity: 'busy',
		reason: 'native-work',
		sent: true,
		degraded: false
	});
	state.shells['/work'] = [{ id: 'sh_long', status: 'killed' }];
	expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
		activity: 'idle',
		reason: 'native-idle',
		sent: false,
		degraded: false
	});
	expect(latched(root)).toBe(false);
});

// A native event stream the test drives in the captured order.
function eventSource() {
	const queue: unknown[] = [];
	let wake = () => {};
	return {
		emit(type: string, directory = '/work') {
			queue.push({ type, location: { directory }, data: {} });
			wake();
		},
		event: {
			async *subscribe({ signal }: { signal: AbortSignal }) {
				while (!signal.aborted) {
					while (queue.length) yield queue.shift();
					await new Promise<void>((resolve) => {
						wake = resolve;
						signal.addEventListener('abort', () => resolve(), { once: true });
					});
				}
			}
		}
	};
}
function load(directory = '/work') {
	const source = eventSource();
	return {
		emit: (type: string) => source.emit(type, directory),
		cleanup: openCodePlugin.setup({ location: { directory }, event: source.event })
	};
}

test('an ordinary idle unload and reload of a native location never latches a coverage gap', async () => {
	await withOpenCode(async (_observe, root) => {
		const fetch = async () => new Response(null);
		const state = {
			locations: ['/work'],
			plugins: { '/work': published(observer) } as Record<string, unknown>
		};
		const first = load();
		first.emit('plugin.updated');
		first.emit('config.updated');
		await Bun.sleep(0);
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'idle',
			degraded: false
		});
		// Native eviction delivers location.shutdown, then runs plugin cleanup.
		first.emit('location.shutdown');
		await Bun.sleep(0);
		first.cleanup();
		state.locations = [];
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'idle',
			sent: false
		});
		// Real work reloads the location: listed without published plugins, first
		// before the replacement observer's setup and then until plugin.updated.
		state.locations = ['/work'];
		state.plugins['/work'] = { data: [] };
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'unknown',
			reason: 'opencode-location-starting'
		});
		const second = load();
		await Bun.sleep(0);
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'unknown',
			reason: 'opencode-location-starting'
		});
		expect(latched(root)).toBe(false);
		state.plugins['/work'] = published(observer);
		second.emit('plugin.updated');
		await Bun.sleep(0);
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'idle',
			reason: 'native-idle',
			sent: false,
			degraded: false
		});
		expect(latched(root)).toBe(false);
		second.emit('location.shutdown');
		await Bun.sleep(0);
		second.cleanup();
	});
});

test('a location starting beside covered work in another location is transient; a published inventory without the observer is a gap', async () => {
	await withOpenCode(async (observe, root) => {
		const fetch = async () => new Response(null);
		const work = load('/work');
		await Bun.sleep(0);
		observe({ type: 'session.execution.started', data: { sessionID: 'active' } });
		const requests: string[] = [];
		const state = {
			locations: ['/second', '/work'],
			plugins: { '/work': published(observer), '/second': { data: [] } } as Record<string, unknown>,
			requests
		};
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'unknown',
			reason: 'opencode-location-starting',
			sent: true
		});
		expect(latched(root)).toBe(false);
		// Nothing is concluded from, or requested of, a location that has not published.
		expect(requests).toEqual(['/api/debug/location', '/api/plugin /second']);
		const second = load('/second');
		state.plugins['/second'] = published(observer);
		await Bun.sleep(0);
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'busy',
			reason: 'opencode-work',
			degraded: false
		});
		// The observer disabled while /second was unloaded: no cleanup ever runs,
		// but the published inventory proves its absence.
		second.emit('location.shutdown');
		await Bun.sleep(0);
		second.cleanup();
		state.plugins['/second'] = published();
		expect(await tick({ root, fetch, nativeFetch: native(state) })).toMatchObject({
			activity: 'unknown',
			reason: 'opencode-coverage-lost'
		});
		expect(latched(root)).toBe(true);
		// Neither re-registration nor an unpublished inventory resets a real gap.
		state.plugins['/second'] = { data: [] };
		expect((await tick({ root, fetch, nativeFetch: native(state) })).reason).toBe(
			'opencode-coverage-lost'
		);
		state.plugins['/second'] = published(observer);
		expect((await tick({ root, fetch, nativeFetch: native(state) })).reason).toBe(
			'opencode-coverage-lost'
		);
		work.emit('location.shutdown');
		await Bun.sleep(0);
		work.cleanup();
	});
});

test.each(['off', 'confirmed', 'aggressive', 'always'])(
	'%s policy holds through a starting location, recovery and a real coverage gap',
	async (mode) => {
		const root = fixture();
		initialize(
			{
				FH_KEEPALIVE_MODE: mode,
				FH_KEEPALIVE_URL: 'https://instance.example/api/info',
				OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root),
				FH_CODEX_REMOTE: '0',
				FH_CLAUDE_REMOTE: '0'
			},
			root
		);
		openCodeCoverage({ directory: '/work' }, root);
		let heartbeats = 0;
		const fetch = async () => {
			heartbeats++;
			return new Response(null);
		};
		const state = {
			locations: ['/work'],
			plugins: { '/work': { data: [] } } as Record<string, unknown>,
			shells: { '/work': [{ id: 'sh_long', status: 'running' }] } as Record<string, unknown[]>
		};
		const sent = async () => {
			const before = heartbeats;
			const result = await keepaliveTick({ root, fetch, nativeFetch: native(state) });
			expect(Boolean(result.sent)).toBe(heartbeats > before);
			return { ...result, sent: heartbeats > before };
		};
		const expected = (activity: string, send: boolean) =>
			mode === 'off'
				? { enabled: false, sent: false }
				: mode === 'always'
					? { activity: 'not-checked', sent: true }
					: { activity, sent: send };
		// Starting: genuinely uncertain for this one observation.
		expect(await sent()).toMatchObject(expected('unknown', mode === 'aggressive'));
		// Published: recovery without a restart, and the running job is confirmed.
		state.plugins['/work'] = published(observer);
		expect(await sent()).toMatchObject(expected('busy', true));
		state.shells['/work'] = [];
		expect(await sent()).toMatchObject(expected('idle', false));
		// The observer is really absent: uncertainty persists after re-registration.
		state.plugins['/work'] = published();
		expect(await sent()).toMatchObject(expected('unknown', mode === 'aggressive'));
		state.plugins['/work'] = published(observer);
		expect(await sent()).toMatchObject(expected('unknown', mode === 'aggressive'));
		expect(latched(root)).toBe(!['off', 'always'].includes(mode));
	}
);

// Agreed precedence after a latched OpenCode coverage gap (#126): work that
// OpenCode's own inventories report as running is busy with degraded coverage;
// once none is visible the state is unknown again, never idle.
test.each(['confirmed', 'aggressive'])(
	'%s: after a coverage gap, natively visible work is busy with degraded coverage and unknown once it ends',
	async (mode) => {
		const root = fixture();
		initialize(
			{
				FH_KEEPALIVE_MODE: mode,
				FH_KEEPALIVE_URL: 'https://instance.example/api/info',
				OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root),
				FH_CODEX_REMOTE: '0',
				FH_CLAUDE_REMOTE: '0'
			},
			root
		);
		openCodeCoverage({ directory: '/work' }, root);
		let heartbeats = 0;
		const fetch = async () => {
			heartbeats++;
			return new Response(null);
		};
		const requests: string[] = [];
		const state = {
			locations: ['/work'],
			// A published inventory without the observer: a real gap.
			plugins: { '/work': published() } as Record<string, unknown>,
			shells: { '/work': [{ id: 'sh_long', status: 'running' }] } as Record<string, unknown[]>,
			sessions: {} as Record<string, unknown>,
			requests
		};
		const sent = async (nativeFetch = native(state)) => {
			const before = heartbeats;
			const result = await keepaliveTick({ root, fetch, nativeFetch });
			expect(Boolean(result.sent)).toBe(heartbeats > before);
			return result;
		};
		const visible = {
			activity: 'busy',
			reason: 'opencode-coverage-lost',
			degraded: true,
			sent: true
		};
		const uncertain = {
			activity: 'unknown',
			reason: 'opencode-coverage-lost',
			degraded: true,
			sent: mode === 'aggressive'
		};
		// The observation that latches the gap already sees the running shell.
		expect(await sent()).toMatchObject(visible);
		expect(latched(root)).toBe(true);
		expect(keepaliveStatus(root)).toMatchObject({ activity: 'busy', degraded: true });
		// Under the gap only loaded locations' shells and active sessions are
		// read; the plugin inventory cannot restore coverage and is not consulted.
		requests.length = 0;
		expect(await sent()).toMatchObject(visible);
		expect(requests).toEqual(['/api/session/active', '/api/debug/location', '/api/shell /work']);
		// A running session without a shell is native work too.
		state.shells['/work'] = [];
		state.sessions = { ses_running: { type: 'running' } };
		expect(await sent()).toMatchObject(visible);
		// Nothing visible: the uncertainty returns and follows the policy.
		state.sessions = {};
		expect(await sent()).toMatchObject(uncertain);
		expect(keepaliveStatus(root)).toMatchObject({ activity: 'unknown', degraded: true });
		// A marker left behind by the lost observer is not evidence of work.
		activity('opencode', 'stale', 'turn', true, root);
		expect(await sent()).toMatchObject(uncertain);
		// Re-registration cannot reconstruct missed events.
		state.plugins['/work'] = published(observer);
		expect(await sent()).toMatchObject(uncertain);
		// Uninspectable or malformed inventories are not evidence of work.
		state.shells['/work'] = [{ id: 'sh_next', status: 'running' }];
		expect(await sent(async () => new Response(null, { status: 503 }))).toMatchObject(uncertain);
		state.shells['/work'] = [{ id: 'sh_next', status: 'running' }, {}];
		expect(await sent()).toMatchObject(uncertain);
		// Later work is visible again; an unloaded location shows none.
		state.shells['/work'] = [{ id: 'sh_next', status: 'running' }];
		expect(await sent()).toMatchObject(visible);
		state.locations = [];
		requests.length = 0;
		expect(await sent()).toMatchObject(uncertain);
		expect(requests).toEqual(['/api/session/active', '/api/debug/location']);
		expect(latched(root)).toBe(true);
	}
);

test.each(['confirmed', 'aggressive'])(
	'%s diagnostics report the uncertainty when degraded work ends',
	async (mode) => {
		const root = fixture();
		let running = true;
		const server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch(request) {
				const path = new URL(request.url).pathname;
				if (path === '/api/debug/location') return Response.json([{ directory: '/work' }]);
				if (path === '/api/shell')
					return Response.json({
						location: { directory: '/work' },
						data: running ? [{ id: 'sh_long', status: 'running' }] : []
					});
				if (path === '/api/session/active') return Response.json({ data: {} });
				return new Response(null);
			}
		});
		try {
			initialize(
				{
					FH_KEEPALIVE_MODE: mode,
					FH_KEEPALIVE_URL: `http://127.0.0.1:${server.port}/heartbeat`,
					OPENCODE_SERVER_PASSWORD_FILE: passwordFile(root),
					OPENCODE_PORT: String(server.port),
					FH_CODEX_REMOTE: '0',
					FH_CLAUDE_REMOTE: '0'
				},
				root
			);
			openCodeCoverage({ directory: '/work' }, root)();
			const run = async () => {
				const child = Bun.spawn(
					[
						process.execPath,
						new URL('../plugins/fhold/scripts/activity.mjs', import.meta.url).pathname,
						'tick'
					],
					{ env: { ...process.env, FH_RUNTIME_DIR: root }, stdout: 'pipe', stderr: 'pipe' }
				);
				expect(await child.exited).toBe(0);
				return await new Response(child.stderr).text();
			};
			expect(await run()).not.toContain('keep-alive');
			expect(keepaliveStatus(root)).toMatchObject({
				activity: 'busy',
				reason: 'opencode-coverage-lost',
				degraded: true,
				sent: true
			});
			running = false;
			const diagnostic = await run();
			expect(diagnostic).toContain('observation unavailable (opencode-coverage-lost)');
			expect(diagnostic).toContain(
				mode === 'confirmed'
					? 'confirmed mode suppresses heartbeats'
					: 'aggressive mode continues heartbeat attempts'
			);
			expect(diagnostic).not.toContain('request failed');
			expect(keepaliveStatus(root)).toMatchObject({
				activity: 'unknown',
				reason: 'opencode-coverage-lost',
				degraded: true,
				sent: mode === 'aggressive'
			});
		} finally {
			server.stop(true);
		}
	}
);

test.each(['busy', 'unknown', 'idle'])(
	'events during native inventory retain the final %s decision',
	async (state) => {
		const root = fixture();
		let lists = 0;
		const result = await tick({
			root,
			fetch: async () => new Response(null),
			nativeFetch: async (url: string) => {
				if (new URL(url).pathname === '/api/session/active') return Response.json({ data: {} });
				if (new URL(url).pathname === '/api/shell')
					return Response.json({ location: { directory: '/work' }, data: [] });
				if (new URL(url).pathname === '/api/plugin')
					return Response.json({ data: [{ id: 'fhold.activity', state: { status: 'active' } }] });
				if (++lists === 2) {
					if (state === 'busy') event(root, 'UserPromptSubmit');
					if (state === 'unknown') coverage('opencode', false, root);
				}
				return Response.json([{ directory: '/work' }]);
			}
		});
		expect(result.activity).toBe(state);
		expect(result.reason).toBe(
			state === 'unknown' ? 'opencode-unobserved' : state === 'busy' ? 'codex-work' : 'native-idle'
		);
		expect(result.sent).toBe(state !== 'idle');
	}
);
