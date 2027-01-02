import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { activateComposeCommand } from './activation.js';
import { buildComposeCliArgs, buildComposeOptions } from './compose.js';
import {
	assertProjectOwnership,
	composeProjectName,
	composeProcessEnvironment,
	composePs,
	parseComposePsRows,
	runDocker
} from './docker.js';
import type { FholdState } from './foundation.js';
import { withStackLock } from './lock.js';
import {
	isCodexSandbox,
	readStackConfig,
	writeStackConfig,
	type StackConfig
} from './stack-config.js';
import { ensureRuntime, requireInstall } from './state.js';
import { requireRestart } from './restart-status.js';
import { mutateStack } from './operations.js';

export type RemoteTool = 'claude' | 'codex';
export type CodexSandbox = StackConfig['assistant']['codexSandbox'];
export type RemoteConnection =
	| { kind: 'claude-link'; url: string }
	| { kind: 'codex-code'; code?: string; pairingCode?: string; expiresAt: number }
	| { kind: 'sign-in-needed' | 'approval-needed' | 'unavailable' };
export type RemoteProgress = {
	tool: RemoteTool;
	stage: string;
	output: string;
	running: boolean;
	enabled: boolean;
	error?: string;
	connection?: RemoteConnection;
};
export type RemoteEnableSession = {
	snapshot(): RemoteProgress;
	input(value: string): void;
	cancel(): void;
	done: Promise<RemoteProgress>;
};

export function remoteTool(value: unknown): RemoteTool {
	if (value !== 'claude' && value !== 'codex') throw new Error('Choose codex or claude.');
	return value;
}

/** Only native vendor sign-in and pairing pages may be opened automatically. */
export function remoteBrowserUrls(text: string): string[] {
	const result = new Set<string>();
	for (const match of text.matchAll(/https:\/\/[^\s<>"']+(?=\s)/g)) {
		try {
			if ([...match[0]].some((char) => char.charCodeAt(0) < 32)) continue;
			const url = new URL(match[0]);
			if (url.username || url.password || url.port) continue;
			if (
				(url.hostname === 'auth.openai.com' && url.pathname === '/codex/device') ||
				(url.hostname === 'claude.com' && url.pathname === '/cai/oauth/authorize') ||
				(['claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(url.hostname) &&
					url.pathname === '/oauth/authorize') ||
				(['claude.ai', 'claude.com'].includes(url.hostname) && url.pathname.startsWith('/code/'))
			)
				result.add(url.href);
		} catch {
			/* incomplete native output */
		}
	}
	return [...result];
}

export function readRemoteConnection(tool: RemoteTool, output: string): RemoteConnection {
	if (tool === 'claude') {
		const url = remoteBrowserUrls(output).reverse().find((value) => new URL(value).pathname.startsWith('/code/'));
		return url ? { kind: 'claude-link', url } : { kind: 'unavailable' };
	}
	try {
		const response = JSON.parse(output) as {
			manualPairingCode?: unknown;
			pairingCode?: unknown;
			expiresAt?: unknown;
		};
		const code = typeof response.manualPairingCode === 'string' &&
			/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(response.manualPairingCode)
			? response.manualPairingCode : undefined;
		const pairingCode = typeof response.pairingCode === 'string' &&
			/^[!-~]{1,512}$/.test(response.pairingCode)
			? response.pairingCode : undefined;
		if (
			(code || pairingCode) &&
			typeof response.expiresAt === 'number' &&
			Number.isSafeInteger(response.expiresAt) &&
			response.expiresAt > Date.now() / 1000
		)
			return { kind: 'codex-code', code, pairingCode, expiresAt: response.expiresAt };
	} catch {
		/* Never relay unexpected output from a credential-bearing command. */
	}
	return { kind: 'unavailable' };
}

export function remoteWorkerStatus(output: string): RemoteConnection | undefined {
	try {
		const { state } = JSON.parse(output);
		if (state === 'sign-in-needed' || state === 'approval-needed') return { kind: state };
		if (state === 'process-running') return undefined;
	} catch {
		/* Missing or invalid worker state cannot establish a live connection. */
	}
	return { kind: 'unavailable' };
}

/** Return the actionable native state and only the pairing data used by Admin. */
export async function remoteConnection(state: FholdState, value: unknown): Promise<RemoteConnection> {
	const tool = remoteTool(value);
	requireInstall(state.homeDir);
	const compose = buildComposeOptions(state);
	await assertProjectOwnership(composeProjectName(compose), state.stackDir);
	const exec = (args: string[]) => runDocker(
		[
			'compose',
			...buildComposeCliArgs(state),
			'exec',
			'-T',
			'assistant',
			...args
		],
		{ env: composeProcessEnvironment(buildComposeOptions(state).envFiles), timeoutMs: 10_000 }
	);
	const status = await exec(['fhold-remote', tool, 'status']);
	const blocked = remoteWorkerStatus(status.ok ? status.stdout : '');
	if (blocked) return blocked;
	const result = await exec(tool === 'codex'
		? ['codex', 'remote-control', 'pair', '--json']
		: ['fhold-remote', 'claude', 'logs']);
	return result.ok ? readRemoteConnection(tool, result.stdout.slice(-65_536)) : { kind: 'unavailable' };
}

/** Save startup intent only. Runtime changes belong to explicit lifecycle apply. */
export async function disableRemote(state: FholdState, value: unknown): Promise<void> {
	const tool = remoteTool(value);
	mutateStack(state.homeDir, (config) => {
		config.assistant[tool === 'codex' ? 'codexRemote' : 'claudeRemote'] = false;
		writeStackConfig(state.homeDir, config);
		requireRestart(state.homeDir);
	});
}

/** Bind a native login to the actual running writer, not a movable service name. */
async function runningAssistantId(state: FholdState): Promise<string> {
	const compose = buildComposeOptions(state);
	await assertProjectOwnership(composeProjectName(compose), state.stackDir);
	const result = await composePs(compose);
	const assistants = result.ok
		? parseComposePsRows(result.stdout).filter(
				(row) => row.service === 'assistant' && row.state === 'running' && row.id
			)
		: [];
	if (assistants.length !== 1)
		throw new Error(
			'Start one Assistant before native sign-in. Its running container could not be selected.'
		);
	return assistants[0]!.id;
}

/**
 * Start only the temporary native sign-in process. Deployment intent is changed
 * once, after native setup succeeds; closing/cancelling this session never
 * recreates containers or changes worker enablement/isolation.
 */
export async function beginRemoteEnable(
	state: FholdState,
	value: unknown,
	options: {
		sandbox?: CodexSandbox;
		trusted: boolean;
		update?: (progress: RemoteProgress) => void;
		signal?: AbortSignal;
	}
): Promise<RemoteEnableSession> {
	options.signal?.throwIfAborted();
	const tool = remoteTool(value);
	if (options.trusted !== true)
		throw new Error('Confirm trusted native workspace access; it bypasses Guardian policies.');
	if (options.sandbox !== undefined && !isCodexSandbox(options.sandbox))
		throw new Error(
			'Choose workspace-write, read-only, or explicit danger-full-access container isolation.'
		);
	requireInstall(state.homeDir);
	const field = tool === 'codex' ? 'codexRemote' : 'claudeRemote';
	const parsed = readStackConfig(state.homeDir);
	if (!parsed.ok) throw new Error(parsed.error);
	const sandbox = options.sandbox ?? parsed.config.assistant.codexSandbox;
	const runtimeId = await runningAssistantId(state);
	options.signal?.throwIfAborted();
	const progress: RemoteProgress = {
		tool,
		stage: 'starting',
		output: '',
		running: true,
		enabled: parsed.config.assistant[field]
	};
	const publish = () => options.update?.({ ...progress });
	// Native setup is intentionally against the currently selected runtime.
	// Do not stage a disable/apply: a cancelled or switched client must leave
	// existing worker intent and isolation untouched.
	publish();
	const compose = buildComposeOptions(state);
	const child = spawn(
		process.env.FH_DOCKER_BIN?.trim() || 'docker',
		['exec', '--interactive', '--workdir', '/work', runtimeId, 'fhold-remote-setup', tool, sandbox],
		{ env: composeProcessEnvironment(compose.envFiles), stdio: ['pipe', 'pipe', 'pipe'] }
	);
	let ready = false;
	let cancelled = false;
	let protocolError = false;
	let buffer = '';
	const decoder = new StringDecoder('utf8');
	const cancel = () => {
		cancelled = true;
		if (!child.stdin.destroyed) child.stdin.end(`${JSON.stringify({ cancel: true })}\n`);
	};
	options.signal?.addEventListener('abort', cancel, { once: true });
	if (options.signal?.aborted) cancel();
	child.stdin.on('error', () => {
		/* native process exited */
	});
	const deadline = setTimeout(cancel, 900_000);
	child.stdout.on('data', (chunk: Buffer) => {
		buffer += decoder.write(chunk);
		if (buffer.length > 262_144) {
			protocolError = true;
			cancel();
			return;
		}
		while (buffer.includes('\n')) {
			const end = buffer.indexOf('\n');
			const line = buffer.slice(0, end);
			buffer = buffer.slice(end + 1);
			try {
				const event: unknown = JSON.parse(line);
				if (!event || typeof event !== 'object') throw new Error('Invalid native setup output');
				const item = event as Record<string, unknown>;
				if (typeof item.stage === 'string') progress.stage = item.stage;
				if (typeof item.output === 'string')
					progress.output =
						item.replace === true
							? item.output.slice(-65_536)
							: `${progress.output}${item.output}`.slice(-65_536);
				if (typeof item.error === 'string') progress.error = item.error;
				if (item.ready === true) ready = true;
				publish();
			} catch {
				protocolError = true;
				cancel();
			}
		}
	});
	child.stderr.on('data', (chunk: Buffer) => {
		progress.output = `${progress.output}${chunk.toString('utf8')}`.slice(-65_536);
		publish();
	});
	const done = new Promise<number>((resolve) => {
		child.once('error', () => resolve(127));
		child.once('close', (code) => resolve(code ?? 1));
	}).then(async (code) => {
		buffer += decoder.end();
		if (buffer.trim()) protocolError = true;
		try {
			if (code !== 0 || !ready || cancelled || protocolError || progress.error)
				throw new Error(
					progress.error ??
						(cancelled
							? 'Setup cancelled. Existing remote startup settings were not changed.'
							: 'Native setup failed. Update to an image with guided remote setup and review the output.')
				);
			progress.stage = 'enabling';
			publish();
			if (cancelled)
				throw new Error('Setup cancelled. Existing remote startup settings were not changed.');
			// Applying startup intent is an explicit successful workflow step,
			// not a cleanup side effect. Recheck and lock immediately before it.
			await withStackLock(state.dataDir, async (lock) => {
				if (cancelled)
					throw new Error('Setup cancelled. Existing remote startup settings were not changed.');
				if ((await runningAssistantId(state)) !== runtimeId)
					throw new Error(
						'The Assistant was replaced during native sign-in. Reopen setup for its current container; startup settings were not changed.'
					);
				if (cancelled)
					throw new Error('Setup cancelled. Existing remote startup settings were not changed.');
				const current = readStackConfig(state.homeDir);
				if (!current.ok) throw new Error(current.error);
				requireRestart(state.homeDir);
				current.config.assistant[field] = true;
				if (tool === 'codex') current.config.assistant.codexSandbox = sandbox;
				writeStackConfig(state.homeDir, current.config);
				progress.enabled = true;
				ensureRuntime(state);
				await activateComposeCommand(state, ['up', '-d', '--wait'], { lock });
				if ((await runningAssistantId(state)) === runtimeId) {
					// A successful sign-in on an already enabled worker leaves its
					// supervisor waiting for the signed-out retry interval.
					const args = buildComposeCliArgs(state);
					const env = composeProcessEnvironment(buildComposeOptions(state).envFiles);
					const status = await runDocker(
						['compose', ...args, 'exec', '-T', 'assistant', 'fhold-remote', tool, 'status'],
						{ env, timeoutMs: 5_000 }
					);
					if (status.ok && remoteWorkerStatus(status.stdout)?.kind === 'sign-in-needed')
						await runDocker(
							['compose', ...args, 'exec', '-T', 'assistant', 'fhold-remote', tool, 'restart'],
							{ env, timeoutMs: 5_000 }
						);
				}
			});
			progress.stage = 'pairing';
			publish();
			const pairingDeadline = Date.now() + 20_000;
			while (true) {
				if (cancelled) throw new Error('Setup cancelled after startup settings were applied.');
				const connection = await remoteConnection(state, tool);
				if (connection.kind !== 'unavailable' || Date.now() >= pairingDeadline) {
					progress.connection = connection;
					progress.output = '';
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
			if (cancelled) throw new Error('Setup cancelled after startup settings were applied.');
			progress.enabled = true;
			progress.stage = 'enabled';
		} catch (error) {
			progress.error = error instanceof Error ? error.message : String(error);
			progress.stage = 'failed';
		} finally {
			clearTimeout(deadline);
			options.signal?.removeEventListener('abort', cancel);
			progress.running = false;
			publish();
		}
		return { ...progress };
	});
	return {
		snapshot: () => ({ ...progress }),
		input(input) {
			if (
				!progress.running ||
				!['sign-in', 'trust-and-consent'].includes(progress.stage) ||
				typeof input !== 'string' ||
				input.length > 2048 ||
				[...input].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
			)
				throw new Error('Enter one native prompt answer, at most 2048 characters.');
			child.stdin.write(`${JSON.stringify({ input })}\n`);
		},
		cancel,
		done
	};
}
