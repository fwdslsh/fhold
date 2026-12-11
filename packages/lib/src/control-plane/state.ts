import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
	createFholdState,
	ensureHomeDirs,
	managedComposeFile,
	readEnvFile,
	resolveFholdHome,
	stackConfigFile,
	stackEnvFile,
	stateSecretFile,
	updateEnvFile,
	writeFileAtomic,
	type FholdState
} from './foundation.js';
import { ensureCredentialKeys } from './credential-store.js';
import { ensureOAuthFiles } from './oauth-store.js';
import { syncPortalCredentialBundles } from './portal-credential-store.js';
import { ensureStackConfig, readStackConfig } from './stack-config.js';
import { assertSafePortablePath, nativePreferencesFile } from './provider-files.js';
import { recoveryDirectory } from './recovery-config.js';
import { FH_RELEASE_VERSION } from './release.js';

const PRIVATE_FILE_MODE = 0o600;

export type InstallState =
	| 'not_installed'
	| 'incompatible_home'
	| 'setup_incomplete'
	| 'installed';

export { createFholdState };

export function readStackEnv(homeDir: string): Record<string, string> {
	assertSafePortablePath(homeDir, 'state/stack.env', true);
	return readEnvFile(stackEnvFile(homeDir));
}

function inspectHome(homeDir: string): { state: InstallState; reason?: string } {
	const incompatible = (reason: string) => ({ state: 'incompatible_home' as const, reason });
	if (!existsSync(homeDir)) return { state: 'not_installed' };
	if (!lstatSync(homeDir).isDirectory()) return incompatible('it is not a folder.');
	// A failed/interrupted whole-instance import must never admit native writers.
	if (lstatSync(join(homeDir, 'data/.instance-restore.json'), { throwIfNoEntry: false }))
		return incompatible('a restore into it did not finish.');
	if (!existsSync(managedComposeFile(homeDir)))
		return readdirSync(homeDir).length === 0
			? { state: 'not_installed' }
			: incompatible('it contains files that are not an fhold install. For a new install, choose an empty folder with --name.');
	const config = readStackConfig(homeDir);
	if (!config.ok) return incompatible(config.error);
	try {
		return { state: readStackEnv(homeDir).FH_SETUP_COMPLETE === 'true' ? 'installed' : 'setup_incomplete' };
	} catch (error) {
		return incompatible(error instanceof Error ? error.message : String(error));
	}
}

export function classifyInstall(homeDir = resolveFholdHome()): InstallState {
	return inspectHome(homeDir).state;
}

/** The release that last updated this home, when it is newer than this build. */
function newerRelease(homeDir: string): string | undefined {
	let release: unknown;
	try {
		// instance-backup owns the validated receipt but imports this module.
		release = JSON.parse(readFileSync(join(homeDir, 'state/installation.json'), 'utf8'))?.release;
	} catch { return undefined; }
	if (typeof release !== 'string') return undefined;
	const version = (value: string) => /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(value)?.slice(1).map(Number);
	const theirs = version(release);
	const ours = version(FH_RELEASE_VERSION);
	if (!theirs || !ours) return undefined;
	const differs = theirs.findIndex((part, index) => part !== ours[index]);
	return differs >= 0 && theirs[differs]! > ours[differs]! ? release : undefined;
}

export function requireInstall(homeDir = resolveFholdHome()): void {
	const { state, reason } = inspectHome(homeDir);
	if (state === 'not_installed') {
		throw new Error(`fhold is not installed at ${homeDir}. Run \`fhold install\` first.`);
	}
	if (state === 'incompatible_home') {
		const release = newerRelease(homeDir);
		if (release)
			throw new Error(
				`The fhold install at ${homeDir} was last updated by fhold ${release}, but this tool is ${FH_RELEASE_VERSION}. Update the fhold CLI, then try again.`
			);
		throw new Error(`Cannot open the fhold home at ${homeDir}: ${reason}`);
	}
}

function validId(value: string | undefined): number | null {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function operatorIds(
	homeDir: string,
	current: Record<string, string>
): { uid: number; gid: number } | null {
	if (process.platform === 'win32') return null;
	const pinnedUid = validId(current.FH_UID);
	const pinnedGid = validId(current.FH_GID);
	if (pinnedUid !== null && pinnedGid !== null) return { uid: pinnedUid, gid: pinnedGid };

	let disk: { uid: number; gid: number } | null = null;
	try {
		const stat = statSync(homeDir);
		disk = { uid: stat.uid, gid: stat.gid };
	} catch {
		// A first install may not have created FH_HOME yet.
	}
	const processUid = process.getuid?.();
	const processGid = process.getgid?.();
	const uid = disk && disk.uid !== 0 ? disk.uid : (processUid ?? disk?.uid);
	const gid = disk && disk.gid !== 0 ? disk.gid : (processGid ?? disk?.gid);
	if (uid === undefined || gid === undefined) return null;
	if (uid === 0 || gid === 0) {
		throw new Error(
			'Refusing to run managed containers as root. Install and operate fhold with a non-root account.'
		);
	}
	return { uid, gid };
}

function ensureStackEnv(state: FholdState): void {
	const path = stackEnvFile(state.homeDir);
	const current = readEnvFile(path);
	const ids = operatorIds(state.homeDir, current);
	const updates: Record<string, string> = {
		FH_HOME: state.homeDir,
		FH_OPENCODE_PREFERENCES_FILE: nativePreferencesFile(state.homeDir),
		FH_SETUP_COMPLETE: current.FH_SETUP_COMPLETE === 'true' ? 'true' : 'false'
	};
	if (ids) {
		updates.FH_UID = String(ids.uid);
		updates.FH_GID = String(ids.gid);
	}
	updateEnvFile(path, updates);
}

function ensureRegularFile(path: string, initialValue: string): void {
	if (existsSync(path)) {
		if (!lstatSync(path).isFile()) throw new Error(`Refusing to replace non-file path: ${path}`);
		chmodSync(path, PRIVATE_FILE_MODE);
		return;
	}
	writeFileAtomic(path, initialValue, PRIVATE_FILE_MODE);
}

function randomSecret(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
}

function ensureSecrets(homeDir: string): void {
	// GNOME Keyring consumes every password-file byte, including newlines.
	ensureRegularFile(stateSecretFile(homeDir, 'fhold_keyring_password'), randomSecret());
	for (const name of ['fhold_opencode_password', 'fhold_guardian_handle_key']) {
		ensureRegularFile(stateSecretFile(homeDir, name), `${randomSecret()}\n`);
	}
	for (const name of ['discord_bot_token', 'slack_bot_token', 'slack_app_token']) {
		ensureRegularFile(stateSecretFile(homeDir, name), '\n');
	}
}

export function ensureRuntime(state: FholdState): void {
	// Reject unsupported/foreign intent before any directory, key or derived write.
	if (existsSync(stackConfigFile(state.homeDir))) {
		const current = readStackConfig(state.homeDir);
		if (!current.ok) throw new Error(current.error);
	}
	ensureHomeDirs(state.homeDir);
	ensureRegularFile(join(state.homeDir, 'config', 'assistant', nativePreferencesFile(state.homeDir)), '{}\n');
	const composePath = managedComposeFile(state.homeDir);
	if (!existsSync(composePath)) throw new Error(`Managed stack file is missing: ${composePath}`);
	ensureStackEnv(state);
	const config = ensureStackConfig(state.homeDir);
	const destination = recoveryDirectory(state.homeDir, config.recovery);
	if (!existsSync(destination)) {
		// Directory initialization remains explicit; this prepares only the bind root.
		// Never chmod an existing operator/network directory.
		mkdirSync(destination, { recursive: true, mode: 0o700 });
	}
	if (!lstatSync(destination).isDirectory() || lstatSync(destination).isSymbolicLink()) throw new Error('Recovery backup directory must be a real directory.');
	updateEnvFile(stackEnvFile(state.homeDir), { FH_RECOVERY_DIRECTORY: destination });
	ensureCredentialKeys(state.homeDir, config);
	ensureOAuthFiles(state.homeDir);
	syncPortalCredentialBundles(state.homeDir, config);
	ensureRegularFile(join(state.homeDir, 'knowledge', 'env', 'user.env'), '');
	ensureSecrets(state.homeDir);
	ensureRegularFile(stateSecretFile(state.homeDir, 'fhold_recovery_connection_string'), '\n');
}

export function markInstalled(homeDir: string): void {
	updateEnvFile(stackEnvFile(homeDir), {
		FH_SETUP_COMPLETE: 'true'
	});
}
