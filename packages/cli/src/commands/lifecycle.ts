import { defineCommand } from 'citty';
import {
	buildComposeCliArgs,
	buildComposeOptions,
	createFholdState,
	operateLocalInstance,
	runComposeStreaming
} from '@fhold/lib';

export async function runStartAction(homeDir: string): Promise<void> {
	await operateLocalInstance(homeDir, 'start');
}

export async function runStopAction(homeDir: string): Promise<void> {
	await operateLocalInstance(homeDir, 'stop');
}

export async function runRestartAction(homeDir: string): Promise<void> {
	await operateLocalInstance(homeDir, 'restart');
}

/** Run `docker compose exec <execArgs>` in the selected instance's Compose project. */
export async function execAssistant(homeDir: string, execArgs: string[]): Promise<void> {
	const state = createFholdState(homeDir);
	await runComposeStreaming([...buildComposeCliArgs(state), 'exec', ...execArgs], {
		envFiles: buildComposeOptions(state).envFiles
	});
}

export const startCommand = (homeDir: string) => defineCommand({
	meta: { name: 'start', description: 'Start the configured stack' },
	run: () => runStartAction(homeDir)
});

export const stopCommand = (homeDir: string) => defineCommand({
	meta: { name: 'stop', description: 'Stop the stack without deleting volumes' },
	run: () => runStopAction(homeDir)
});

export const restartCommand = (homeDir: string) => defineCommand({
	meta: { name: 'restart', description: 'Recreate the configured stack' },
	run: () => runRestartAction(homeDir)
});
