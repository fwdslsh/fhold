import { defineCommand } from 'citty';

import {
	classifyInstall,
	assertProjectOwnership,
	createFholdState,
	defaultStackConfig,
	ensureDockerReady,
	assertInstallInstanceName,
	installHome,
	parseStackConfig,
	isAssistantEdition,
	type AssistantEdition
} from '@fhold/lib';

import { useEmbeddedSkeleton } from '../lib/embedded-assets.js';
import { completeSetup } from './setup.js';

export type InstallOptions = {
	start: boolean;
	configFile?: string;
	edition?: AssistantEdition;
};

async function readConfigFile(path: string): Promise<unknown> {
	const file = Bun.file(path);
	if (!(await file.exists())) throw new Error(`Stack config file not found: ${path}`);
	try {
		return JSON.parse(await file.text());
	} catch (error) {
		throw new Error(
			`Invalid stack config JSON: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

export async function bootstrapInstall(homeDir: string, options: InstallOptions): Promise<void> {
	// Validate operator input before writing any installation state, so a typo
	// remains a retryable fresh install rather than a half-materialized home.
	const supplied = options.configFile
		? parseStackConfig(await readConfigFile(options.configFile))
		: null;
	if (supplied && !supplied.ok) throw new Error(supplied.error);
	const name = supplied?.ok ? supplied.config.deployment.projectName : process.env.FH_PROJECT_NAME?.trim() || undefined;
	if (name !== undefined) assertInstallInstanceName(name);
	const state = createFholdState(homeDir);
	if (classifyInstall(state.homeDir) !== 'not_installed') {
		throw new Error('fhold is already installed. Use `fhold update` to refresh it.');
	}

	if (options.start) {
		const docker = await ensureDockerReady();
		if (!docker.ok) throw new Error(docker.message);
		await assertProjectOwnership(
			name ?? defaultStackConfig(state.homeDir).deployment.projectName
		);
	}

	await useEmbeddedSkeleton();
	await installHome({
		homeDir: state.homeDir,
		edition: options.edition,
		...(supplied?.ok ? { config: supplied.config } : {})
	});

	if (options.start) await completeSetup({ homeDir: state.homeDir });
	const configPath = `${state.homeDir}/state/stack.json`;
	console.log(`fhold installed at ${state.homeDir}`);
	console.log(`Stack intent: ${configPath}`);
	console.log(
		options.start
			? 'Assistant and provider are ready.'
			: 'Run `fhold setup` from this directory, or select it with `--name` (or `-n`), to start and verify your provider.'
	);
}

export default (homeDir: string) => defineCommand({
	meta: {
		name: 'install',
		description: 'Install fhold and guide provider readiness'
	},
	args: {
		start: {
			type: 'boolean',
			description: 'Start the stack after writing configuration (use --no-start to skip)',
			default: true
		},
		edition: { type: 'string', description: 'Assistant edition: aio (default), slim; claude/codex require manually built images' },
		config: {
			type: 'string',
			alias: 'f',
			description: 'stack configuration JSON file'
		}
	},
	async run({ args }) {
		if (args.edition !== undefined && !isAssistantEdition(args.edition)) throw new Error('Unknown Assistant edition. Use aio, slim, claude or codex.');
		await bootstrapInstall(homeDir, {
			start: args.start !== false,
			edition: args.edition as AssistantEdition | undefined,
			configFile: args.config ? String(args.config) : undefined
		});
	}
});
