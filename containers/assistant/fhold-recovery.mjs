#!/usr/bin/env -S bun --no-env-file
// Image-only same-instance recovery. Host deployment and lifecycle stay external.
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	checkpointPackageIdentity,
	createEngine,
	DEFAULT_LIMITS,
	sanitizeRecoveryError
} from './recovery/engine.mjs';
import { canonicalPath, readSelection } from './recovery/catalog.mjs';
import { assertNoLinks, readRegular } from './recovery/directory-store.mjs';
import { createRecoveryStore } from './recovery/storage.mjs';
import { editionManifest } from './fhold-remote.mjs';

export function integerSetting(env, name, fallback, min, max, warnings = []) {
	const text = env[name] ?? String(fallback);
	const value = Number(text);
	if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
		const warning = `${name} is invalid; using the default ${fallback}. Correct the setting and restart.`;
		warnings.push(warning);
		console.error(`fhold: degraded: ${warning}`);
		return fallback;
	}
	return value;
}

export function recoveryConfig(env = process.env, manifest) {
	if (!env.FH_RECOVERY_URL) throw new Error('FH_RECOVERY_URL is required');
	const url = new URL(env.FH_RECOVERY_URL);
	if (url.search || url.hash || url.username || url.password)
		throw new Error('Recovery URLs cannot contain credentials or query strings');
	if (!['file:', 'azblob:'].includes(url.protocol))
		throw new Error('Unsupported recovery transport');
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(env.FH_INSTANCE_ID ?? ''))
		throw new Error('FH_INSTANCE_ID is required and must be a stable slug');
	const runtimeDir = env.FH_RUNTIME_DIR || '/tmp/fhold-runtime';
	const privateDir =
		env.FH_RECOVERY_STATE_DIR || join(env.HOME || '/home/fhold', '.fhold-recovery');
	for (const value of [runtimeDir, privateDir]) {
		if (!isAbsolute(value) || resolve(value) !== value || value === '/')
			throw new Error('Recovery paths must be canonical absolute private directories');
	}
	const includeFile = env.FH_RECOVERY_INCLUDE_FILE;
	if (includeFile !== undefined && !canonicalPath(includeFile))
		throw new Error('recovery include file must be an absolute path');
	const warnings = [];
	if (url.protocol === 'azblob:')
		console.error(
			'fhold: deprecated: Azure Blob recovery is superseded by local checkpoints copied to a mounted backup directory. Existing Blob recovery remains supported.'
		);
	const optionalSwitch = (name) => {
		if (env[name] === '1') return true;
		if (env[name] !== undefined && env[name] !== '0') {
			const warning = `${name} is invalid; experimental AKM cache action disabled.`;
			warnings.push(warning);
			console.error(`fhold: degraded: ${warning}`);
		}
		return false;
	};
	const akmIndexCapture = optionalSwitch('FH_RECOVERY_AKM_INDEX_CAPTURE');
	const akmIndexRestore = optionalSwitch('FH_RECOVERY_AKM_INDEX_RESTORE');
	const intervalSeconds = integerSetting(
		env,
		'FH_RECOVERY_INTERVAL_SECONDS',
		60,
		1,
		86_400,
		warnings
	);
	const maxUnsavedSeconds = integerSetting(
		env,
		'FH_RECOVERY_MAX_UNSAVED_SECONDS',
		300,
		5,
		604_800,
		warnings
	);
	const operationSeconds = integerSetting(
		env,
		'FH_RECOVERY_OPERATION_TIMEOUT_SECONDS',
		120,
		1,
		3_600,
		warnings
	);
	let probePort = integerSetting(env, 'FH_RECOVERY_PROBE_PORT', 0, 0, 65_535, warnings);
	if (probePort === Number(env.OPENCODE_PORT || 4096)) {
		warnings.push(
			'Recovery probe conflicts with the Assistant port; the optional probe is disabled. Correct its port and restart.'
		);
		probePort = 0;
	}
	let dependencies = editionManifest(manifest)?.dependencies;
	if (!dependencies)
		warnings.push(
			'Native package provenance is unavailable; recovery still operates. Review the Assistant image.'
		);
	dependencies ??= {};
	return {
		// Let the transport validate the original text, including dot segments and
		// escapes; URL normalization must not silently select another namespace.
		url: env.FH_RECOVERY_URL,
		instanceId: env.FH_INSTANCE_ID,
		privateDir,
		runtimeDir,
		includeFile,
		intervalSeconds,
		maxUnsavedSeconds,
		operationSeconds,
		akmIndexCapture,
		akmIndexRestore,
		probePort,
		warnings,
		versions: Object.fromEntries([
			...[
				'@opencode/cli',
				'akm-cli',
				'akm-opencode-v2',
				'@openai/codex',
				'@anthropic-ai/claude-code'
			].map((name) => [name, dependencies[name]]),
			['bun', Bun.version]
		]),
		image: env.PLATFORM_VERSION || 'development'
	};
}

async function privateDirectory(path) {
	await assertNoLinks(path);
	await fs.mkdir(path, { recursive: true, mode: 0o700 });
	await fs.chmod(path, 0o700);
}

async function writeStatus(path, value) {
	await assertNoLinks(path);
	const temp = `${path}.${process.pid}.tmp`;
	await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
	await fs.rename(temp, path);
}

export async function readRecoveryStatus(path) {
	await assertNoLinks(path);
	const handle = await fs.open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
	);
	try {
		const limit = 8_192;
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > limit)
			throw new Error('recovery status file type/size rejected');
		const buffer = Buffer.alloc(limit + 1);
		let length = 0;
		while (length < buffer.length) {
			const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
			if (!bytesRead) break;
			length += bytesRead;
		}
		if (length > limit) throw new Error('recovery status file exceeds limit');
		// The publisher replaces the whole file atomically. This pinned descriptor
		// reads one complete publication even when rename unlinks its inode and
		// changes ctime. Ordinary backup files still use stricter capture checks.
		return JSON.parse(buffer.subarray(0, length).toString());
	} finally {
		await handle.close();
	}
}

async function nativeReady(env) {
	try {
		const password =
			env.OPENCODE_PASSWORD ||
			env.OPENCODE_SERVER_PASSWORD ||
			(
				await readRegular(
					env.OPENCODE_SERVER_PASSWORD_FILE || '/run/secrets/opencode_server_password',
					16_384
				)
			)
				.toString()
				.trim();
		if (!password) return false;
		const response = await fetch(`http://127.0.0.1:${env.OPENCODE_PORT || 4096}/api/info`, {
			headers: {
				Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
			},
			signal: AbortSignal.timeout(2_000)
		});
		return response.ok;
	} catch {
		return false;
	}
}

async function configuredEngine(config, env) {
	const selection = config.includeFile
		? await readSelection(config.includeFile, DEFAULT_LIMITS.maxManifestBytes)
		: undefined;
	const store = await createRecoveryStore(config.url, { env });
	return createEngine(
		{ ...config, selection },
		{ store, env, limits: { operationTimeoutMs: config.operationSeconds * 1_000 } }
	);
}

export async function runRecovery(config, { env = process.env, engine } = {}) {
	engine ??= await configuredEngine(config, env);
	process.umask(0o077);
	await privateDirectory(config.runtimeDir);
	const statusFile = join(config.runtimeDir, 'recovery-status.json');
	const restoredFile = join(config.runtimeDir, 'recovery-restored');
	const writersFile = join(config.runtimeDir, 'recovery-writers-started');
	const hookComplete = join(config.runtimeDir, 'pre-start-complete');
	let prepared = !env.FH_PRE_START_HOOK;
	const began = performance.now();
	let stopping = false;
	let owner = false;
	let failure = false;
	let failureCause;
	let lastLoggedFailure;
	let nextCapture = 0;
	let lastAttemptFailed = false;
	let state = 'restoring';
	let wake;
	let timer;
	let renewal;
	let renewing;
	let statusWrite = Promise.resolve();
	let probe;
	let statusReportingFailed = false;
	let lastCacheDiagnostic;
	const warnings = [...(config.warnings ?? [])];
	const stop = () => {
		stopping = true;
		clearInterval(renewal);
		clearTimeout(timer);
		wake?.();
	};
	process.on('SIGTERM', stop);
	process.on('SIGINT', stop);
	// Clock corrections must not hide an overdue-backup warning.
	// The engine owns accepted publication state; health must not keep a
	// second clock that can diverge from committed manifests and receipts.
	const age = () => (performance.now() - (engine.status().lastCheckpointTick ?? began)) / 1_000;
	const healthy = () => owner && !failure && !stopping && state === 'running';
	const publishStatus = () => {
		const checkpoint = engine.status();
		const cache = checkpoint.akmIndexCache;
		const cacheDiagnostic =
			cache?.state === 'degraded'
				? `Experimental AKM index cache unavailable (${cache.reason}); the boot index build rebuilds it. Settings may change or be removed.`
				: null;
		if (cacheDiagnostic && cacheDiagnostic !== lastCacheDiagnostic)
			console.error(`fhold: degraded: ${cacheDiagnostic}`);
		lastCacheDiagnostic = cacheDiagnostic;
		const value = {
			format: 1,
			state,
			healthy: healthy(),
			durable:
				healthy() &&
				!lastAttemptFailed &&
				Number.isFinite(checkpoint.lastCheckpointTick) &&
				age() < config.maxUnsavedSeconds,
			updatedAt: Date.now(),
			lastPublishedAt: checkpoint.lastCheckpointTick === null ? null : checkpoint.lastCheckpointAt,
			lastAttemptFailed,
			warnings,
			failure: failureCause ? sanitizeRecoveryError(failureCause) : engine.status().failure,
			checkpointFailure: checkpoint.checkpointFailure ?? null,
			akmIndexCache: checkpoint.akmIndexCache ?? null,
			maxUnsavedSeconds: config.maxUnsavedSeconds
		};
		// Observation must not masquerade as storage-ownership loss.
		statusWrite = statusWrite
			.then(async () => {
				const diagnostic = join(config.runtimeDir, 'degraded-akm-index-cache');
				try {
					await assertNoLinks(diagnostic);
					if (cacheDiagnostic) await fs.writeFile(diagnostic, cacheDiagnostic, { mode: 0o600 });
					else await fs.rm(diagnostic, { force: true });
				} catch {
					// Console and structured status retain this optional warning even
					// when its health-log marker cannot be written or removed.
				}
			})
			.then(() => writeStatus(statusFile, value))
			.then(() => {
				statusReportingFailed = false;
			})
			.catch(() => {
				if (!statusReportingFailed)
					console.error(
						'fhold: degraded: Recovery status could not be written. Check private runtime permissions; recovery continues and status publication retries.'
					);
				statusReportingFailed = true;
			});
		return statusWrite;
	};
	const captureFailed = (error) => {
		lastAttemptFailed = true;
		const reason = sanitizeRecoveryError(error);
		if (reason !== lastLoggedFailure) {
			process.stderr.write(`fhold recovery: checkpoint failed (${reason}).\n`);
			lastLoggedFailure = reason;
		}
	};
	if (config.probePort) {
		try {
			probe = Bun.serve({
				hostname: '0.0.0.0',
				port: config.probePort,
				fetch: async (request) => {
					const route = new URL(request.url).pathname;
					if (!['/live', '/ready'].includes(route))
						return new Response('Not found', { status: 404 });
					const ready =
						route === '/live' ? !failure && !stopping : healthy() && (await nativeReady(env));
					return new Response(ready ? 'ok' : 'not ready', { status: ready ? 200 : 503 });
				}
			});
		} catch {
			const warning =
				'Recovery readiness probe is unavailable. Check its port; recovery and the agent continue.';
			warnings.push(warning);
			console.error(`fhold: degraded: ${warning}`);
		}
	}
	try {
		await publishStatus();
		await engine.acquireRestore();
		owner = true;
		await fs.writeFile(restoredFile, 'restored\n', { mode: 0o600, flag: 'wx' });
		state = 'waiting-for-writers';
		await publishStatus();
		// Renewal never shares the synchronous SQLite subprocess's event loop.
		const failClosed = (error) => {
			failure = true;
			failureCause ??= error;
			state = 'failed';
			// Stop native writers promptly even while a bounded capture is in flight.
			const parent = Number(env.FH_RECOVERY_PARENT_PID);
			if (Number.isSafeInteger(parent) && parent === process.ppid && parent > 1) {
				try {
					process.kill(parent, 'SIGTERM');
					if (!prepared) {
						// Wait for the entrypoint's TERM after it drains hook descendants.
						// A failed mount check can leave an otherwise valid owner.
						clearInterval(renewal);
						return;
					}
				} catch {
					/* already stopping */
				}
			}
			stop();
		};
		const renew = async () => {
			const confirm =
				!prepared &&
				(await fs.lstat(hookComplete).then(
					(stat) => stat.isFile(),
					() => false
				));
			await engine.renew();
			if (confirm && !stopping) {
				await fs.writeFile(join(config.runtimeDir, 'pre-start-accepted'), 'ready\n', { flag: 'wx' });
				prepared = true;
			}
			await publishStatus();
		};
		renewal = setInterval(() => {
			if (renewing || stopping) return;
			renewing = renew()
				.catch(failClosed)
				.finally(() => {
					renewing = undefined;
				});
		}, 1_000);
		while (!stopping) {
			if (failure && process.ppid !== Number(env.FH_RECOVERY_PARENT_PID)) break;
			if (
				prepared &&
				await fs
					.lstat(writersFile)
					.then((stat) => stat.isFile() && !stat.isSymbolicLink())
					.catch(() => false)
			) {
				state = 'running';
				if (performance.now() >= nextCapture) {
					try {
						await engine.checkpoint();
						lastAttemptFailed = false;
						lastLoggedFailure = undefined;
					} catch (error) {
						captureFailed(error);
					}
					nextCapture = performance.now() + config.intervalSeconds * 1_000;
				}
			}
			await publishStatus();
			if (!stopping)
				await new Promise((resolveWait) => {
					wake = resolveWait;
					timer = setTimeout(resolveWait, 250);
				});
		}
		// A renewal must finish while this process still owns the checkpoint.
		// Releasing first can turn successful shutdown into a late ownership loss.
		await renewing;
		// A cancelled or failed hook may have made only part of its edits.
		// Release ownership without replacing the last accepted generation.
		if (!prepared && !failure) {
			failure = true;
			warnings.push('Assistant pre-start did not complete. Inspect local edits before retrying.');
		}
		state = failure ? 'failed' : 'stopping';
		await publishStatus();
		// Entrypoint sends TERM here only after all state-writing descendants stop.
		if (!failure) {
			try {
				await engine.checkpoint();
				lastAttemptFailed = false;
			} catch (error) {
				failure = true;
				failureCause ??= error;
				captureFailed(error);
			}
		}
	} catch (error) {
		failure = true;
		failureCause ??= error;
	} finally {
		clearInterval(renewal);
		await renewing;
		clearTimeout(timer);
		if (owner) {
			try {
				await engine.release();
			} catch (error) {
				failure = true;
				failureCause ??= error;
			}
		}
		state = failure ? 'failed' : 'stopped';
		await publishStatus().catch(() => {});
		probe?.stop(true);
		process.off('SIGTERM', stop);
		process.off('SIGINT', stop);
	}
	if (failure)
		throw failureCause ?? new Error('Recovery failed; no unsafe checkpoint was accepted');
}

async function main() {
	const command = process.argv[2];
	if (['export-package', 'preview-package', 'import-package'].includes(command)) {
		const directory = process.argv[3];
		if (!canonicalPath(directory)) throw new Error('checkpoint package path must be absolute');
		const importing = command === 'import-package';
		if (
			importing
				? process.argv.length !== 7 ||
					process.argv[4] !== '--confirm-stopped' ||
					process.argv[5] !== '--preview-digest' ||
					!/^[a-f0-9]{64}$/.test(process.argv[6])
				: process.argv.length !== 4
		)
			throw new Error('Invalid checkpoint package command');
		let scratch;
		let engine;
		try {
			let env = process.env;
			if (command === 'preview-package' || (command === 'export-package' && !env.FH_RECOVERY_URL)) {
				scratch = await fs.mkdtemp('/tmp/fhold-package-operation-');
				env = {
					...env,
					FH_RECOVERY_URL: pathToFileURL(join(scratch, 'backup')).href,
					FH_RECOVERY_STATE_DIR: join(scratch, 'state'),
					FH_RECOVERY_CREDENTIAL_FILE: '',
					AZURE_CLIENT_ID: '',
					...(command === 'preview-package'
						? {
								FH_INSTANCE_ID: await checkpointPackageIdentity(directory),
								FH_RECOVERY_INCLUDE_FILE: undefined
							}
						: {})
				};
			}
			engine = await configuredEngine(recoveryConfig(env), env);
			let result;
			if (command === 'preview-package') result = await engine.previewPackage(directory);
			else if (importing)
				result = await engine.importPackage(directory, {
					confirmedStopped: true,
					previewDigest: process.argv[6]
				});
			else {
				if (scratch) {
					// A one-off backup reuses the normal native capture pipeline. It
					// never enables recurring backups or adopts their configured store.
					await engine.initialize();
					await engine.acquireRestore();
					await engine.checkpoint();
				}
				result = await engine.exportPackage(directory);
			}
			process.stdout.write(`${JSON.stringify(result)}\n`);
		} finally {
			await engine?.release();
			if (scratch) await fs.rm(scratch, { recursive: true });
		}
		return;
	}
	if (command === 'status') {
		const status = await readRecoveryStatus(
			join(process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime', 'recovery-status.json')
		);
		// Path-bearing failure evidence stays in the mode-0600 runtime file;
		// ordinary CLI/Admin status and public diagnostics remain sanitized.
		delete status.checkpointFailure;
		const now = Date.now();
		const healthy =
			status.healthy === true &&
			Number.isFinite(status.updatedAt) &&
			now - status.updatedAt < 5_000;
		process.stdout.write(`${JSON.stringify({ ...status, healthy })}\n`);
		for (const warning of status.warnings ?? []) console.error(`fhold: degraded: ${warning}`);
		if (status.durable === false)
			console.error(
				'fhold: degraded: Recovery backups need attention. Review checkpoint status and storage access; captures retry without stopping the agent.'
			);
		if (!healthy) process.exitCode = 1;
		return;
	}
	const config = recoveryConfig();
	if (
		(command === 'inspect' && process.argv[3] === '--ownership' && process.argv.length === 4) ||
		command === 'repair'
	) {
		if (!config.url.startsWith('file:'))
			throw new Error('ownership inspection and repair require directory recovery');
		let repair;
		if (command === 'repair') {
			const [confirmation, flag, observation, ownerFlag, owner] = process.argv.slice(3);
			if (
				confirmation !== '--confirm-stopped' ||
				flag !== '--observed' ||
				!(process.argv.length === 6 || (process.argv.length === 8 && ownerFlag === '--owner'))
			)
				throw new Error('usage: repair --confirm-stopped --observed <digest> [--owner <nonce>]');
			repair = { confirmedStopped: true, observation, owner };
		}
		const engine = await configuredEngine(config, process.env);
		process.stdout.write(`${JSON.stringify(await engine.ownership(repair))}\n`);
		return;
	}
	if (command === 'inspect' && process.argv.length === 3) {
		process.stdout.write(
			`${JSON.stringify(await (await configuredEngine(config, process.env)).inspect())}\n`
		);
		return;
	}
	if (
		command === 'restore' &&
		process.argv[3] === '--confirm-stopped' &&
		process.argv.length === 4
	) {
		const engine = await configuredEngine(config, process.env);
		try {
			await engine.acquireRestore();
			process.stdout.write('Recovery restored and validated without starting native writers.\n');
		} finally {
			await engine.release();
		}
		return;
	}
	if (
		command === 'init' &&
		process.argv[3] === '--confirm-new-instance' &&
		process.argv.length === 4
	) {
		await (await configuredEngine(config, process.env)).initialize();
		process.stdout.write(
			'Recovery namespace initialized. Start the instance to publish its first checkpoint.\n'
		);
		return;
	}
	if (
		command === 'unlock' &&
		process.argv[3] === '--confirm-stopped' &&
		process.argv[4] === '--owner' &&
		process.argv.length === 6
	) {
		await (await createRecoveryStore(config.url, { env: process.env })).breakOwnership(
			process.argv[5],
			config.instanceId,
			{ confirmedStopped: true }
		);
		process.stdout.write(
			'Confirmed stopped owner released. The next start must validate recovery normally.\n'
		);
		return;
	}
	if (command !== 'run' || process.argv.length !== 3)
		throw new Error(
			'Usage: fhold-recovery init --confirm-new-instance | inspect | restore --confirm-stopped | run | status | unlock --confirm-stopped --owner <nonce>'
		);
	await runRecovery(config);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((error) => {
		process.stderr.write(
			`fhold recovery: ${sanitizeRecoveryError(error)}; check private recovery status and destination access.\n`
		);
		process.exitCode = 1;
	});
}
