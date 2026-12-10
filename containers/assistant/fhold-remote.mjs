#!/usr/bin/env -S bun --no-env-file
// Optional vendor-native agents. Their failures never stop OpenCode or cron.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';

export const remoteDirectory = join(process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime', 'remote');
export const codexSandboxes = ['workspace-write', 'read-only', 'danger-full-access'];
// The image's edition manifest, without a development fallback. Missing or
// invalid metadata includes no optional harness and no package provenance;
// entrypoint.sh native_included and healthcheck.sh fail closed the same way.
export function editionManifest(manifest = '/opt/fhold/tools/package.json') {
	try {
		return JSON.parse(readFileSync(manifest, 'utf8'));
	} catch {
		return undefined;
	}
}
export function remoteIncluded(tool, manifest) {
	const harnesses = editionManifest(manifest)?.harnesses;
	return Array.isArray(harnesses) && harnesses.includes(tool);
}
export function remoteCommand(tool, sandbox = process.env.FH_CODEX_SANDBOX ?? 'workspace-write') {
	if (!codexSandboxes.includes(sandbox))
		throw new Error('Invalid Codex sandbox');
	if (tool === 'codex')
		return [
			'codex',
			'app-server',
			'--remote-control',
			'--listen',
			'unix://',
			'-c',
			`sandbox_mode="${sandbox}"`
		];
	if (tool === 'claude')
		return [
			'claude',
			'remote-control',
			'--spawn',
			'same-dir',
			'--capacity',
			'1',
			'--no-chrome'
		];
	throw new Error('Remote agent must be codex or claude.');
}

// TERM a native process group; KILL it if it is still running after the grace period.
export function stopGroup(pid, onKill, graceMs = 3_000) {
	try { process.kill(-pid, 'SIGTERM'); } catch { return; }
	return setTimeout(() => {
		onKill?.();
		try { process.kill(-pid, 'SIGKILL'); } catch { /* already stopped */ }
	}, graceMs);
}

export function remoteEnvironment(source) {
	const env = { ...source };
	// Native sessions use their own account sign-in, never the Assistant API password.
	for (const key of Object.keys(env)) {
		if (/^(OPENCODE_|GUARDIAN_|PORTAL_|DISCORD_|SLACK_|FH_|AZURE_|IDENTITY_|MSI_|IMDS_)/.test(key))
			delete env[key];
	}
	// Remote sessions require native account sign-in, not ambient provider keys.
	for (const key of [
		'OPENAI_API_KEY',
		'ANTHROPIC_API_KEY',
		'CODEX_API_KEY',
		'CLAUDE_CODE_OAUTH_TOKEN'
	])
		delete env[key];
	// Suppress vendor self-updates: runtime software is release-pinned and image-baked.
	env.DISABLE_AUTOUPDATER = '1';
	// Non-secret location for shared, per-boot native activity observations.
	if (source.FH_RUNTIME_DIR) env.FH_RUNTIME_DIR = source.FH_RUNTIME_DIR;
	return env;
}

// Ask the installed CLI, not its credential files. Account presence is not
// token validity, remote consent, client readiness or activity coverage.
export function remoteAccount(tool, { env = process.env, workdir = '/work', run = Bun.spawnSync } = {}) {
	try {
		const result = run(tool === 'claude' ? ['claude', 'auth', 'status'] : ['codex', 'login', 'status'], {
			cwd: workdir, env: remoteEnvironment(env), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 5000
		});
		if (result.signalCode) return 'unknown';
		if (tool === 'claude') {
			const account = JSON.parse(result.stdout.toString());
			if (account.loggedIn === false) return 'signed-out';
			if (result.exitCode === 0 && account.loggedIn === true) {
				if (account.authMethod === 'claude.ai') return 'signed-in';
				if (account.authMethod === 'api_key') return 'signed-out';
			}
		} else {
			const output = `${result.stdout}\n${result.stderr}`;
			if (result.exitCode === 0 && /^Logged in using ChatGPT\s*$/m.test(output)) return 'signed-in';
			if ((result.exitCode === 1 && /^Not logged in\s*$/m.test(output)) ||
				(result.exitCode === 0 && /^Logged in (?:using|with) an API key\b/m.test(output))) return 'signed-out';
		}
	} catch { /* Failed diagnostics are not proof of an inactive worker. */ }
	return 'unknown';
}

export function claudePrompt(text) {
	const trust = text.lastIndexOf('Trust ');
	const consent = text.lastIndexOf('Enable Remote Control?');
	const link = Math.max(text.lastIndexOf('https://claude.ai/code/'), text.lastIndexOf('https://claude.com/code/'));
	if (consent > link) return { kind: 'remote-control-consent', position: consent };
	if (trust > link && /Trust [^\r\n]+\? \[y\/N\]/.test(text.slice(trust)))
		return { kind: 'workspace-trust', position: trust };
}

// SessionStart is a thread hook, not an app-server startup event. Before the
// first thread, prove that the running server has the natively approved activity hooks
// armed and no loaded sessions. Never infer idle from its PID or missing busy
// markers, and never create a synthetic session or approve native hooks.
export async function inspectCodexActivity({ env, alive, signal, inspect, finishedTurns = false } = {}) {
	const { withCodexControl, reviewRecall } = await import('./fhold-codex-recall.mjs');
	const check = async (rpc) => {
		const hooks = await reviewRecall(rpc, 'fhold@fhold-plugins');
		if (hooks.status !== 'ready') return { known: false };
		const loaded = await rpc('thread/loaded/list', {});
		if (!Array.isArray(loaded?.data) || loaded.nextCursor !== null || loaded.data.length > 1000 ||
			loaded.data.some((id) => typeof id !== 'string' || !id || id.length > 1024)) return { known: false };
		const finished = [];
		let idle = finishedTurns || loaded.data.length === 0;
		if (finishedTurns) for (const threadId of loaded.data) {
			// The native runtime status can re-establish coverage after a transient
			// inspection failure, even when completed conversations remain loaded.
			// Do not hydrate turns/items or retain the metadata response.
			const { thread } = await rpc('thread/read', { threadId, includeTurns: false });
			if (thread?.id !== threadId || !['idle', 'active', 'systemError'].includes(thread.status?.type) ||
				(thread.status.type === 'active' && !Array.isArray(thread.status.activeFlags))) return { known: false };
			// Native systemError is terminal, without running work or pending input.
			if (thread.status.type === 'active') idle = false;
			// A bounded page retires only terminal turns it positively identifies;
			// omitted/older turns retain their conservative observations.
			const turns = await rpc('thread/turns/list', { threadId, limit: 100, itemsView: 'notLoaded' });
			if (!Array.isArray(turns?.data) || turns.data.length > 100) return { known: false };
			for (const turn of turns.data) {
				if (typeof turn?.id !== 'string' || !turn.id || turn.id.length > 1024 ||
					!['failed', 'completed', 'interrupted', 'inProgress'].includes(turn.status)) return { known: false };
				// Prefer positive active evidence if native observations overlap a transition.
				if (turn.status === 'inProgress') idle = false;
				if (turn.status !== 'inProgress') finished.push({ threadId, turnId: turn.id });
			}
		}
		if (!alive()) return { known: false };
		return { known: true, empty: loaded.data.length === 0, idle, finished };
	};
	return inspect ? inspect(check) : withCodexControl(check, { env, signal });
}

export async function bootstrapCodexActivity(options = {}) {
	const result = await inspectCodexActivity(options);
	return result.known === true && result.empty === true;
}

export function retireFinishedCodexTurns(finished, root) {
	const hash = (value) => createHash('sha256').update(value).digest('hex');
	for (const { threadId, turnId } of finished) {
		// The exact native session/turn key cannot clear a newer prompt or an
		// independently running child, including when no terminal hook fired.
		try { unlinkSync(join(root, 'activity', `codex-${hash(threadId)}-${hash(`turn:${turnId}`)}`)); }
		catch (error) { if (error.code !== 'ENOENT') throw error; }
	}
}

export async function monitorCodexActivity({ env, alive, signal, root }) {
	if (!env.FH_KEEPALIVE_URL || !['aggressive', 'confirmed'].includes(env.FH_KEEPALIVE_MODE)) return;
	const control = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
	const observationFile = join(root, 'remote', 'codex-activity.json');
	mkdirSync(dirname(observationFile), { recursive: true, mode: 0o700 });
	const recordActivity = (activity) => {
		const temporary = `${observationFile}.tmp`;
		writeFileSync(temporary, JSON.stringify({ activity, checkedAt: new Date().toISOString() }), {
			mode: 0o600
		});
		renameSync(temporary, observationFile);
	};
	try {
		while (control && alive()) {
			if (!existsSync(join(control, 'app-server-control', 'app-server-control.sock'))) {
				recordActivity('unknown');
				await pause(250, undefined, { signal });
				continue;
			}
			try {
				const observation = await inspectCodexActivity({ env, alive, signal, finishedTurns: true });
				if (!alive()) return;
				if (!observation.known) throw Error('Native observation unavailable');
				retireFinishedCodexTurns(observation.finished, root);
				recordActivity(observation.idle ? 'idle' : 'busy');
			} catch {
				// Losing native coverage is conservative, even after an earlier success.
				recordActivity('unknown');
			}
			await pause(20_000, undefined, { signal });
		}
	} catch (error) {
		if (!signal?.aborted) {
			recordActivity('unknown');
			throw error;
		}
	}
}

export async function superviseRemote(
	tool,
	{ directory = remoteDirectory, retryMs = 300_000, env = process.env, workdir = '/work' } = {}
) {
	const [binary, ...args] = remoteCommand(tool, env.FH_CODEX_SANDBOX ?? 'workspace-write');
	process.umask(0o077);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	chmodSync(directory, 0o700);
	const statusFile = join(directory, `${tool}.json`);
	const logFile = join(directory, `${tool}.log`);
	const answerFile = join(directory, `${tool}.answer`);
	let child;
	let answeredPrompt;
	let lastStatus;
	let restartRequested = false;
	let stopping = false;
	let wake;
	let timer;
	let childDeadline;
	let bootstrap;
	let bootstrapAbort;
	let groupForced = false;
	let log = Buffer.alloc(0);
	const status = (state, details = {}) => {
		lastStatus = { tool, state, supervisorPid: process.pid, ...details };
		writeFileSync(`${statusFile}.tmp`, JSON.stringify(lastStatus), {
			mode: 0o600
		});
		chmodSync(`${statusFile}.tmp`, 0o600);
		renameSync(`${statusFile}.tmp`, statusFile);
	};
	const waitForRetry = async (state, details = {}) => {
		status(state, { ...details, retryAt: new Date(Date.now() + retryMs).toISOString() });
		await new Promise((resolve) => {
			wake = resolve;
			timer = setTimeout(resolve, retryMs);
		});
	};
	const record = (chunk) => {
		// Pairing links can be sensitive. Keep bounded output in a private file,
		// never in Docker logs or the scheduler's durable history.
		log = Buffer.concat([log, Buffer.from(chunk)]).subarray(-65_536);
		writeFileSync(logFile, log, { mode: 0o600 });
		chmodSync(logFile, 0o600);
		if (tool === 'claude' && child?.pid) {
			const prompt = claudePrompt(stripVTControlCharacters(log.toString('utf8')));
			if (prompt && JSON.stringify(prompt) !== answeredPrompt)
				status('approval-needed', { pid: child.pid, approval: prompt.kind });
			else status('process-running', { pid: child.pid });
		}
	};
	const restart = () => {
		restartRequested = true;
		bootstrapAbort?.abort();
		clearTimeout(timer);
		wake?.();
		if (child?.pid) timer = stopGroup(child.pid);
	};
	const answer = () => {
		try {
			const request = JSON.parse(readFileSync(answerFile, 'utf8'));
			const value = request.answer;
			unlinkSync(answerFile);
			const prompt = claudePrompt(stripVTControlCharacters(log.toString('utf8')));
			if (tool !== 'claude' || !child?.terminal || !prompt || lastStatus?.state !== 'approval-needed' || request.pid !== child.pid || request.approval !== prompt.kind || !['y', 'n'].includes(value)) return;
			answeredPrompt = JSON.stringify(prompt);
			// Relay only the operator's explicit answer to the existing native PTY.
			// No trust/config writes and no second Claude server.
			child.terminal.write(`${value}\r`);
			status('process-running', { pid: child.pid });
		} catch { /* no pending answer or worker already exited */ }
	};
	const stop = () => {
		stopping = true;
		bootstrapAbort?.abort();
		clearTimeout(timer);
		wake?.();
		// A wedged vendor process must not delay Assistant shutdown indefinitely.
		if (child?.pid) timer = stopGroup(child.pid, () => { groupForced = true; });
	};
	process.on('SIGTERM', stop);
	process.on('SIGINT', stop);
	process.on('SIGUSR1', restart);
	process.on('SIGUSR2', answer);
	try {
		while (!stopping) {
			const observationFile = tool === 'codex'
				? join(directory, 'codex-activity.json')
				: join(dirname(directory), 'activity', `${tool}.ready`);
			try { unlinkSync(observationFile); }
			catch (error) { if (error.code !== 'ENOENT') throw error; }
			child = undefined;
			answeredPrompt = undefined;
			groupForced = false;
			log = Buffer.alloc(0);
			record('');
			if (remoteAccount(tool, { env, workdir }) === 'signed-out') {
				record(`Native ${tool} account sign-in is needed. Use its built-in setup skill or host CLI/Admin.\n`);
				await waitForRetry('sign-in-needed');
				restartRequested = false;
				continue;
			}
			const code = tool === 'claude' ? await (async () => {
				child = Bun.spawn([binary, ...args], {
					cwd: workdir,
					env: { ...remoteEnvironment(env), TERM: 'dumb' },
					terminal: { cols: 4096, rows: 32, data(_terminal, data) { record(stripVTControlCharacters(Buffer.from(data).toString('utf8'))); } }
				});
				status('process-running', { pid: child.pid });
				const result = await child.exited;
				child.terminal.close();
				return result;
			})() : await new Promise((resolve) => {
				child = spawn(binary, args, {
					cwd: workdir,
					env: remoteEnvironment(env),
					detached: true,
					stdio: ['ignore', 'pipe', 'pipe']
				});
				child.stdout.on('data', record);
				child.stderr.on('data', record);
				child.on('spawn', () => {
					status('process-running', { pid: child.pid });
					const worker = child;
					bootstrapAbort = new AbortController();
					const alive = () => !stopping && !restartRequested && child === worker && worker.exitCode === null && worker.signalCode === null;
					// Codex 0.164 does not emit Stop when a model request fails.
					// Recheck this same worker after startup/consent and terminal failures.
					bootstrap = monitorCodexActivity({ env, alive, signal: bootstrapAbort.signal, root: dirname(directory) })
						.catch(() => { /* An optional observer failure must not stop the worker. */ });
				});
				child.on('error', () => resolve(127));
				child.on('exit', () => {
					bootstrapAbort?.abort();
					// Descendants may keep stdout open after their leader exits;
					// waiting for close alone would hang instead of retrying.
					childDeadline = stopGroup(child.pid, () => { groupForced = true; });
				});
				child.on('close', (exitCode) => resolve(exitCode ?? 1));
			});
			await bootstrap;
			bootstrap = undefined;
			// The leader can exit before its session children. Do not cancel the
			// shutdown deadline or start another attempt while descendants survive.
			if (child?.pid) {
				let groupExists = false;
				try {
					process.kill(-child.pid, 0);
					groupExists = true;
				} catch {
					/* reaped */
				}
				if (groupExists) {
					if (!groupForced) await new Promise((resolve) => setTimeout(resolve, 3_000));
					try {
						process.kill(-child.pid, 'SIGKILL');
					} catch {
						/* reaped */
					}
				}
			}
			clearTimeout(childDeadline);
			clearTimeout(timer);
			child = undefined;
			if (restartRequested && !stopping) {
				restartRequested = false;
				continue;
			}
			if (!stopping) {
				await waitForRetry('waiting-to-retry', { exitCode: code });
			}
		}
	} finally {
		clearTimeout(timer);
		clearTimeout(childDeadline);
		process.off('SIGTERM', stop);
		process.off('SIGINT', stop);
		process.off('SIGUSR1', restart);
		process.off('SIGUSR2', answer);
		status('stopped');
	}
}

if (import.meta.main) {
	const [tool, action] = process.argv.slice(2);
	remoteCommand(tool);
	if (!remoteIncluded(tool)) {
		console.log(JSON.stringify({ tool, state: 'not-included', message: `${tool} is not included in this Assistant edition. Select an edition containing it.` }));
		process.exit(action === 'status' ? 0 : 1);
	}
	if (action === 'status' || action === 'logs') {
		try {
			process.stdout.write(
				`${readFileSync(join(remoteDirectory, `${tool}.${action === 'status' ? 'json' : 'log'}`), 'utf8')}\n`
			);
		} catch {
			console.log(
				action === 'status'
					? JSON.stringify({ tool, state: 'not-started' })
					: 'No remote output. Enable startup and check status first.'
			);
		}
	} else if (action === 'answer' || action === 'restart') {
		const current = JSON.parse(readFileSync(join(remoteDirectory, `${tool}.json`), 'utf8'));
		if (!Number.isInteger(current.supervisorPid) || current.state === 'stopped') throw new Error('The managed worker is not running. Use host CLI/Admin or the external hosting app to enable it.');
		if (action === 'answer') {
			if (tool !== 'claude' || current.state !== 'approval-needed') throw new Error('Claude is not waiting for native trust or Remote Control consent.');
			const value = (await Bun.stdin.text()).trim();
			if (!['y', 'n'].includes(value)) throw new Error('Provide the operator-approved y or n on stdin.');
			writeFileSync(join(remoteDirectory, `${tool}.answer`), JSON.stringify({ answer: value, pid: current.pid, approval: current.approval }), { mode: 0o600, flag: 'wx' });
		}
		process.kill(current.supervisorPid, action === 'answer' ? 'SIGUSR2' : 'SIGUSR1');
	} else if (action === undefined) {
		await superviseRemote(tool);
	} else throw new Error('Use status, logs, answer or restart, or omit the action to run remote control.');
}
