import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './foundation.js';
import { assertSafePortablePath } from './provider-files.js';

export type RestartStatus = { required: boolean; error?: string };

function flag(homeDir: string): string {
	assertSafePortablePath(homeDir, 'state/restart-required', true);
	return join(homeDir, 'state/restart-required');
}

/** Saving a setting that only takes effect at startup sets this flag. */
export function requireRestart(homeDir: string): void {
	writeFileAtomic(flag(homeDir), '', 0o600);
}

/** Only a successful start, restart or update clears it. */
export function clearRestartRequired(homeDir: string): void {
	rmSync(flag(homeDir), { force: true });
}

export function restartStatus(homeDir: string): RestartStatus {
	return { required: existsSync(flag(homeDir)) };
}
