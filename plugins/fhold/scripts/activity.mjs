#!/usr/bin/env node
// Native hooks report metadata only. No prompts, tool arguments or transcripts.
import { createHash, randomUUID } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { webActivity } from './akm-web.mjs';

export const harnesses = ['opencode', 'claude', 'codex'];
// The image's installed-package manifest is authoritative. Missing metadata
// remains conservative (all expected), never evidence that work is absent.
export function includedRemotes(manifest = '/opt/fhold/tools/package.json') {
	try {
		const { harnesses: included } = JSON.parse(readFileSync(manifest, 'utf8'));
		if (
			!Array.isArray(included) ||
			!included.includes('opencode') ||
			included.some((tool) => !harnesses.includes(tool))
		)
			return ['claude', 'codex'];
		return ['claude', 'codex'].filter((tool) => included.includes(tool));
	} catch {
		return ['claude', 'codex'];
	}
}
const hash = (value) => createHash('sha256').update(value).digest('hex');
const runtime = () => process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime';

function directory(root) {
	if (!root.startsWith('/') || resolve(root) !== root || root === '/')
		throw Error('Invalid runtime directory');
	for (let part = root; part !== '/'; part = dirname(part)) {
		if (existsSync(part) && lstatSync(part).isSymbolicLink())
			throw Error('Invalid runtime directory');
	}
	const path = join(root, 'activity');
	mkdirSync(path, { recursive: true, mode: 0o700 });
	if (lstatSync(path).isSymbolicLink()) throw Error('Invalid activity directory');
	return path;
}

function marker(tool, session, token, root) {
	if (
		!harnesses.includes(tool) ||
		typeof session !== 'string' ||
		!session ||
		session.length > 1024 ||
		typeof token !== 'string' ||
		token.length > 2048
	)
		throw Error('Invalid activity metadata');
	return join(directory(root), `${tool}-${hash(session)}-${hash(token)}`);
}

function remove(file) {
	try {
		unlinkSync(file);
	} catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}
}

export function observe(tool, session, token, active, root = runtime()) {
	const file = marker(tool, session, token, root);
	if (active) writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
	else remove(file);
}

// Idempotent creates let independent tools/subagents maintain separate markers
// without a read/modify/write race on one shared session counter.
export function activity(tool, session, token, active, root = runtime()) {
	try {
		observe(tool, session, token, active, root);
	} catch (error) {
		if (error.code !== 'EEXIST') throw error;
	}
}

export function endSession(tool, session, root = runtime()) {
	// Validate before deriving a prefix, including events without an active turn.
	marker(tool, session, 'turn', root);
	const path = directory(root);
	const prefix = `${tool}-${hash(session)}-`;
	for (const file of readdirSync(path)) if (file.startsWith(prefix)) remove(join(path, file));
	const unknown = `unknown-${tool}-${hash(session)}`;
	for (const file of readdirSync(path))
		if (file === unknown || file.startsWith(`${unknown}-`)) remove(join(path, file));
}

// Coverage belongs to a location and observer generation. Old cleanup cannot
// revoke its replacement or conceal another workspace's lost subscription.
function loseOpenCodeCoverage(root) {
	// An empty location inventory cannot reconstruct events missed during a gap:
	// native shells can outlive their location and disappear from its inventory.
	// Only a fresh container runtime establishes a trustworthy reset boundary.
	writeFileSync(join(directory(root), 'opencode-coverage-lost'), '', { mode: 0o600 });
}

export function openCodeCoverage(location, root = runtime()) {
	const file = join(
		directory(root),
		`opencode-observer-${hash(JSON.stringify([location.directory, location.workspaceID ?? null]))}`
	);
	const owner = randomUUID();
	publish(file, owner);
	coverage('opencode', true, root);
	return () => {
		if (JSON.parse(readFileSync(file, 'utf8')) === owner) loseOpenCodeCoverage(root);
	};
}

export function coverage(tool, ready, root = runtime()) {
	if (!harnesses.includes(tool)) throw Error('Invalid harness');
	const file = join(directory(root), `${tool}.ready`);
	if (ready) writeFileSync(file, '', { mode: 0o600 });
	else remove(file);
}

export function report(callback, root = runtime(), scope) {
	try {
		callback();
	} catch {
		// An observation failure must keep the monitor awake without preventing
		// the native agent from accepting a prompt or running its tool.
		try {
			const scoped =
				harnesses.includes(scope?.tool) &&
				typeof scope?.session === 'string' &&
				scope.session.length > 0 &&
				scope.session.length <= 1024;
			writeFileSync(
				join(directory(root), scoped ? `unknown-${scope.tool}-${hash(scope.session)}` : 'unknown'),
				'',
				{ mode: 0o600 }
			);
		} catch {
			/* Unreadable runtime state also evaluates to unknown. */
		}
		console.error('fhold: activity observation failed');
	}
}

export function nativeEvent(tool, input, root = runtime()) {
	if (!['claude', 'codex'].includes(tool)) throw Error('Invalid native harness');
	const session = input.session_id;
	const mark = (token, busy) => activity(tool, session, token, busy, root);
	const identity = (value) => {
		if (typeof value !== 'string' || !value || value.length > 1024)
			throw Error('Missing native activity identity');
		return value;
	};
	const turn = (busy) => {
		if (
			tool === 'codex' &&
			(typeof input.turn_id !== 'string' || !input.turn_id || input.turn_id.length > 1024)
		)
			throw Error('Invalid native turn identity');
		mark(tool === 'codex' ? `turn:${input.turn_id}` : 'turn', busy);
	};
	const background = (required = true) => {
		if (tool !== 'claude') return;
		// Missing task metadata cannot prove that background work finished.
		// SubagentStop does not guarantee parent inventory fields. Absence must
		// preserve the last observation, not invent new background work.
		for (const [field, token] of [
			['background_tasks', 'background'],
			['session_crons', 'native-schedules']
		]) {
			if (!required && input[field] === undefined) continue;
			marker(tool, session, token, root);
			const unknown = join(directory(root), `unknown-${tool}-${hash(session)}-${token}`);
			if (!Array.isArray(input[field])) writeFileSync(unknown, '', { mode: 0o600 });
			else {
				mark(token, input[field].length > 0);
				remove(unknown);
			}
		}
	};
	switch (input.hook_event_name) {
		case 'SessionStart':
			// Compaction/resume can happen during a turn. Never clear activity here.
			marker(tool, session, 'turn', root);
			if (tool === 'claude') coverage(tool, true, root);
			break;
		case 'UserPromptSubmit':
			turn(true);
			break;
		case 'PreToolUse':
			turn(true);
			// Codex PostToolUse reports successful calls only: cancellation,
			// permission rejection and tool errors have no balancing hook.
			// The native turn protects foreground calls and pending input;
			// separately started subagents retain their own observations.
			if (tool === 'codex') break;
			mark(`tool:${identity(input.tool_use_id)}`, true);
			break;
		case 'PostToolUse':
		case 'PostToolUseFailure':
			if (tool === 'claude') mark(`tool:${identity(input.tool_use_id)}`, false);
			break;
		case 'PostToolBatch':
			if (tool !== 'claude' || !Array.isArray(input.tool_calls)) throw Error('Invalid tool batch');
			// Permission denials and cancellations do not emit PostToolUseFailure.
			// Native batch completion covers those outcomes without reading results.
			for (const call of input.tool_calls) mark(`tool:${identity(call.tool_use_id)}`, false);
			break;
		case 'SubagentStart':
			// Codex dispatches this in the child's own session and turn. Child
			// turns can continue after the parent, or finish without a Stop hook.
			if (tool === 'codex') {
				turn(true);
				break;
			}
			mark(`agent:${identity(input.agent_id)}`, true);
			break;
		case 'SubagentStop':
			if (tool === 'codex') {
				turn(false);
				break;
			}
			mark(`agent:${identity(input.agent_id)}`, false);
			background(false);
			break;
		case 'Stop':
			background();
			turn(false);
			break;
		case 'StopFailure':
		case 'Interrupt':
			// Claude tools and native subagents need their own completion signals.
			turn(false);
			break;
		case 'SessionEnd':
			endSession(tool, session, root);
			break;
		default:
			throw Error('Unsupported activity event');
	}
}

export function activityObservation(root = runtime(), remotes = includedRemotes()) {
	const result = (activity, reason) => ({ activity, reason });
	try {
		const files = readdirSync(directory(root));
		if (files.length > 10000) return result('unknown', 'observation-limit');
		if (files.includes('opencode-coverage-lost'))
			return result('unknown', 'opencode-coverage-lost');
		if (files.some((name) => name === 'unknown' || name.startsWith('unknown-')))
			return result('unknown', 'hook-observation-failed');
		const busy = files.find((name) =>
			/^(opencode|claude|codex)-[a-f0-9]{64}-[a-f0-9]{64}$/.test(name)
		);
		let busyReason = busy ? `${busy.split('-')[0]}-work` : undefined;
		// A retained work marker cannot conceal loss of the observer that must
		// report its completion. Unknown stays degraded under either send policy.
		if (!files.includes('opencode.ready')) return result('unknown', 'opencode-unobserved');
		for (const tool of remotes) {
			const state = JSON.parse(readFileSync(join(root, 'remote', `${tool}.json`), 'utf8')).state;
			if (['stopped', 'waiting-to-retry', 'sign-in-needed'].includes(state)) continue;
			if (state !== 'process-running') return result('unknown', `${tool}-unobserved`);
			if (tool === 'codex') {
				const file = join(root, 'remote', 'codex-activity.json');
				const observation = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
				const age = Date.now() - Date.parse(observation.checkedAt);
				if (
					!Number.isFinite(age) ||
					age < 0 ||
					age > 60_000 ||
					!['busy', 'idle'].includes(observation.activity)
				)
					return result('unknown', 'codex-observation-unavailable');
				if (observation.activity === 'busy') busyReason ??= 'codex-native-work';
			} else if (!files.includes(`${tool}.ready`)) return result('unknown', `${tool}-unobserved`);
		}
		return busyReason ? result('busy', busyReason) : result('idle', 'native-idle');
	} catch {
		return result('unknown', 'observation-unavailable');
	}
}

export function activityStatus(root = runtime(), remotes = includedRemotes()) {
	return activityObservation(root, remotes).activity;
}

export function keepaliveConfig(env, installed = includedRemotes()) {
	const heartbeatMode = env.FH_KEEPALIVE_MODE || 'off';
	if (!['off', 'confirmed', 'aggressive', 'always'].includes(heartbeatMode))
		throw Error('FH_KEEPALIVE_MODE must be off, confirmed, aggressive or always');
	if (heartbeatMode === 'off' || !env.FH_KEEPALIVE_URL) return { enabled: false };
	let url;
	try {
		url = new URL(env.FH_KEEPALIVE_URL);
	} catch {
		throw Error('FH_KEEPALIVE_URL must be an absolute HTTP(S) URL');
	}
	if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
		throw Error('FH_KEEPALIVE_URL must be HTTP(S), without inline credentials or a fragment');
	const mode = env.FH_KEEPALIVE_AUTH || 'none';
	if (
		!['none', 'opencode'].includes(mode) ||
		(mode === 'opencode' && env.FH_KEEPALIVE_AUTHORIZATION_FILE)
	)
		throw Error('Choose FH_KEEPALIVE_AUTH=none|opencode or an authorization file');
	const opencodePort = heartbeatMode === 'always' ? 4096 : Number(env.OPENCODE_PORT || 4096);
	if (!Number.isInteger(opencodePort) || opencodePort < 1 || opencodePort > 65535)
		throw Error('Invalid native OpenCode port');
	// Store where the credentials live, never their values; each tick reads
	// them again, so a rotated file is used without a new boot.
	const config = {
		enabled: true,
		mode: heartbeatMode,
		url: url.href,
		auth: mode,
		...(env.FH_KEEPALIVE_AUTHORIZATION_FILE
			? { authorizationFile: env.FH_KEEPALIVE_AUTHORIZATION_FILE }
			: {}),
		...(env.OPENCODE_SERVER_PASSWORD_FILE
			? { passwordFile: env.OPENCODE_SERVER_PASSWORD_FILE }
			: {}),
		opencodePort,
		remotes: installed.filter((tool) => env[`FH_${tool.toUpperCase()}_REMOTE`] !== '0')
	};
	// Fail at boot, not on every tick, when a credential cannot be read.
	nativeAuthorization(config, env);
	heartbeatAuthorization(config, env);
	return config;
}

function nativeAuthorization(config, env) {
	if (config.mode === 'always' && config.auth !== 'opencode') return undefined;
	const password =
		env.OPENCODE_SERVER_PASSWORD ||
		(config.passwordFile && readFileSync(config.passwordFile, 'utf8').replace(/[\r\n]/g, ''));
	return password ? `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` : undefined;
}

function heartbeatAuthorization(config, env) {
	if (config.authorizationFile) {
		const authorization = readFileSync(config.authorizationFile, 'utf8').trim();
		if (!authorization || /[\r\n]/.test(authorization) || authorization.length > 8192)
			throw Error('Invalid keep-alive authorization file');
		return authorization;
	}
	if (config.auth !== 'opencode') return undefined;
	const authorization = nativeAuthorization(config, env);
	if (!authorization) throw Error('OpenCode keep-alive authentication requires its native password');
	return authorization;
}

// A normal idle unload preserves coverage, but its plugin can be disabled
// before the next load. Confirm every currently loaded location still has its
// observer before suppressing a heartbeat. The global list does not load a
// location; inventories are read only for locations already in that list.
export async function observedActivity(
	root,
	config,
	fetch = globalThis.fetch,
	probeWeb = webActivity,
	env = process.env
) {
	const initial = activityObservation(root, config.remotes);
	const lost = initial.reason === 'opencode-coverage-lost';
	if (initial.activity === 'unknown' && !lost) return initial;
	const unavailable = lost
		? initial
		: { activity: 'unknown', reason: 'native-inspection-unavailable' };
	const web = lost ? undefined : await probeWeb();
	if (web === 'unknown') return unavailable;
	try {
		const authorization = nativeAuthorization(config, env);
		if (!authorization) return unavailable;
		const signal = AbortSignal.timeout(5000);
		const read = async (path) => {
			const response = await fetch(`http://127.0.0.1:${config.opencodePort}/api${path}`, {
				method: 'GET',
				redirect: 'error',
				signal,
				headers: { Authorization: authorization }
			});
			if (!response.ok) {
				await response.body?.cancel();
				throw Error('Native inventory unavailable');
			}
			// Bound response memory as well as elapsed time; native inventories
			// can contain arbitrary plugin metadata, but are never retained.
			if (!response.body) throw Error('Native inventory unavailable');
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let size = 0,
				text = '';
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					size += value.byteLength;
					if (size > 1_048_576) throw Error('Native inventory too large');
					text += decoder.decode(value, { stream: true });
				}
				return JSON.parse(text + decoder.decode());
			} finally {
				await reader.cancel();
			}
		};
		const locations = async () => {
			const result = await read('/debug/location');
			if (
				!Array.isArray(result) ||
				result.length > 100 ||
				result.some((ref) => typeof ref?.directory !== 'string' || !ref.directory.startsWith('/'))
			)
				throw Error('Invalid native locations');
			const directories = result.map((ref) => ref.directory).sort();
			// Native public refs omit workspaceID. Ambiguous directory identities
			// cannot prove coverage of every internal workspace context.
			if (new Set(directories).size !== directories.length)
				throw Error('Ambiguous native locations');
			return directories;
		};
		// OpenCode owns shell execution; session.active alone omits shells.
		const runningShell = async (directory) => {
			const shells = await read(
				`/shell?${new URLSearchParams({ 'location[directory]': directory })}`
			);
			if (
				shells?.location?.directory !== directory ||
				!Array.isArray(shells.data) ||
				shells.data.some(
					(shell) =>
						typeof shell?.id !== 'string' ||
						!shell.id ||
						!['running', 'exited', 'timeout', 'killed'].includes(shell.status)
				)
			)
				throw Error('Invalid native shells');
			return shells.data.some((shell) => shell.status === 'running');
		};
		const runningSession = async () => {
			const sessions = await read('/session/active');
			if (
				!sessions?.data ||
				typeof sessions.data !== 'object' ||
				Array.isArray(sessions.data) ||
				Object.entries(sessions.data).some(([id, value]) => !id || value?.type !== 'running')
			)
				throw Error('Invalid native sessions');
			return Object.keys(sessions.data).length > 0;
		};
		// Agreed precedence after a latched OpenCode coverage gap (#126): work
		// that OpenCode's own inventories report as running is busy with
		// degraded coverage. The gap is kept: once none is visible the state is
		// unknown again, never idle. Activity markers are not consulted here;
		// the observer that would report their completion is the one that was lost.
		const visibleWork = async (gap) => {
			try {
				let running = await runningSession();
				for (const directory of await locations()) running ||= await runningShell(directory);
				return running ? { ...gap, activity: 'busy', degraded: true } : gap;
			} catch {
				return gap;
			}
		};
		if (lost) return await visibleWork(initial);
		const before = await locations();
		let nativeBusy = false;
		for (const directory of before) {
			const inventory = await read(
				`/plugin?${new URLSearchParams({ 'location[directory]': directory })}`
			);
			if (!Array.isArray(inventory?.data)) return unavailable;
			// OpenCode lists a starting location before its plugin host publishes:
			// until the native plugin.updated event the inventory has no rows at
			// all, not even built-in plugins, although the observer's setup may
			// already have run. That proves nothing about the observer, so it must
			// not latch a gap; the next observation sees the published inventory.
			if (!inventory.data.length)
				return { activity: 'unknown', reason: 'opencode-location-starting' };
			const observers = inventory.data.filter((plugin) => plugin?.id === 'fhold.activity');
			if (observers.length > 1) return unavailable;
			const status = observers[0]?.state?.status;
			if (observers.length && !['active', 'failed'].includes(status)) return unavailable;
			if (!observers.length) {
				// Prove absence before latching a gap. Native anonymous entries have
				// no id but do have a status; malformed rows remain transient errors.
				if (
					inventory.data.some((plugin) =>
						plugin?.id === undefined
							? !['active', 'failed'].includes(plugin?.state?.status)
							: typeof plugin.id !== 'string' || !plugin.id
					)
				)
					return unavailable;
			}
			if (status !== 'active') {
				loseOpenCodeCoverage(root);
				return await visibleWork({ activity: 'unknown', reason: 'opencode-coverage-lost' });
			}
			// Plugin presence cannot reconstruct starts missed during a reload.
			const shell = await runningShell(directory);
			nativeBusy ||= shell;
		}
		const session = await runningSession();
		nativeBusy ||= session;
		if (JSON.stringify(before) !== JSON.stringify(await locations())) return unavailable;
		// Native events or an observation failure may have arrived during I/O.
		const current = activityObservation(root, config.remotes);
		if (current.activity !== 'idle') return current;
		return web === 'busy' || nativeBusy ? { activity: 'busy', reason: 'native-work' } : current;
	} catch {
		return unavailable;
	}
}

function publish(file, value) {
	const temporary = `${file}.${randomUUID()}.tmp`;
	writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
	renameSync(temporary, file);
}

export function initialize(env = process.env, root = runtime()) {
	const config = keepaliveConfig(env);
	const path = directory(root);
	// Ephemeral observations belong to this boot, never to recovered home state.
	for (const file of readdirSync(path)) {
		if (
			/^(?:unknown(?:-(?:opencode|claude|codex)-[a-f0-9]{64}(?:-(?:background|native-schedules))?)?|opencode-coverage-lost|opencode-observer-[a-f0-9]{64}|(?:opencode|claude|codex)(?:\.ready|-[a-f0-9]{64}-[a-f0-9]{64}))$/.test(
				file
			)
		)
			remove(join(path, file));
	}
	publish(join(root, 'keepalive.json'), config);
	remove(join(root, 'keepalive-status.json'));
	remove(join(root, 'remote', 'codex-activity.json'));
	return { enabled: config.enabled };
}

export async function tick({
	root = runtime(),
	fetch = globalThis.fetch,
	nativeFetch = fetch,
	env = process.env
} = {}) {
	const config = JSON.parse(readFileSync(join(root, 'keepalive.json'), 'utf8'));
	if (!config.enabled) return { enabled: false };
	const observation =
		config.mode === 'always'
			? { activity: 'not-checked', reason: 'always-on' }
			: await observedActivity(root, config, nativeFetch, undefined, env);
	const state = observation.activity;
	const result = {
		enabled: true,
		mode: config.mode,
		...observation,
		degraded: state === 'unknown' || observation.degraded === true,
		sent: false,
		checkedAt: new Date().toISOString()
	};
	const shouldSend =
		config.mode === 'always' ||
		state === 'busy' ||
		(config.mode === 'aggressive' && state === 'unknown');
	if (shouldSend) {
		try {
			const authorization = heartbeatAuthorization(config, env);
			const response = await fetch(config.url, {
				method: 'GET',
				redirect: 'error',
				signal: AbortSignal.timeout(5000),
				headers: authorization ? { Authorization: authorization } : {}
			});
			await response.body?.cancel();
			result.sent = response.ok;
		} catch {
			/* Never include URLs, headers or upstream response bodies in diagnostics. */
		}
	}
	result.degraded ||= shouldSend && !result.sent;
	publish(join(root, 'keepalive-status.json'), result);
	return result;
}

// Read the scheduler receipt without probing native APIs or creating activity.
export function keepaliveStatus(root = runtime(), now = Date.now()) {
	const config = JSON.parse(readFileSync(join(root, 'keepalive.json'), 'utf8'));
	if (!config.enabled) return { enabled: false, activity: 'disabled', degraded: false };
	const file = join(root, 'keepalive-status.json');
	const last = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
	const age = now - Date.parse(last.checkedAt);
	const stale = !Number.isFinite(age) || age < 0 || age > 60_000;
	return {
		...last,
		enabled: true,
		mode: config.mode,
		degraded: stale || last.degraded === true,
		...(stale ? { activity: 'unknown', reason: 'heartbeat-not-observed' } : {})
	};
}

function invokedDirectly() {
	// Compiled native hosts can have a virtual argv entrypoint. Importing this
	// module as a plugin must not try to open that host's executable path.
	try {
		return (
			Boolean(process.argv[1]) &&
			import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
		);
	} catch {
		return false;
	}
}

if (invokedDirectly()) {
	const [command, tool] = process.argv.slice(2);
	try {
		if (command === 'hook') {
			let input = '';
			for await (const chunk of process.stdin) {
				input += chunk;
				if (input.length > 1048576) throw Error('Activity event too large');
			}
			const event = JSON.parse(input);
			report(() => nativeEvent(tool, event), undefined, { tool, session: event.session_id });
			console.log('{}');
		} else if (command === 'init') console.log(JSON.stringify(initialize()));
		else if (command === 'tick') {
			let previous;
			try {
				previous = JSON.parse(readFileSync(join(runtime(), 'keepalive-status.json'), 'utf8'));
			} catch {
				/* first tick or damaged receipt */
			}
			const result = await tick();
			const changed =
				previous?.activity !== result.activity ||
				previous?.reason !== result.reason ||
				previous?.sent !== result.sent;
			if (result.activity === 'unknown' && changed)
				console.error(
					`fhold: keep-alive observation unavailable (${result.reason}); ${result.mode === 'confirmed' ? 'confirmed mode suppresses heartbeats; running work may be interrupted by scale-in' : 'aggressive mode continues heartbeat attempts and may incur hosting costs'}`
				);
			if (
				result.enabled && result.activity !== 'idle' && !result.sent && changed &&
				!(result.mode === 'confirmed' && result.activity === 'unknown')
			)
				console.error('fhold: keep-alive request failed');
		} else if (command === 'status') {
			const status = keepaliveStatus();
			console.log(JSON.stringify(status));
			if (status.degraded) process.exitCode = 1;
		} else throw Error('Use init, tick, status or hook');
	} catch {
		if (command === 'hook') {
			report(() => {
				throw Error('Invalid activity event');
			});
			console.log('{}');
		}
		console.error(
			'fhold: activity reporting failed; check keep-alive configuration and native hook approval'
		);
		if (command !== 'hook') process.exitCode = 1;
	}
}
