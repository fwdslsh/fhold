import { defineCommand } from 'citty';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
	chooseFhonePort,
	createFholdState,
	parseStackConfig,
	isAssistantEdition,
	mutateStack,
	requireRestart,
	saveStackIntent,
	OAUTH_ALGORITHMS,
	readOAuthConfig,
	readStackConfig,
	requireInstall,
	runDocker,
	stackConfigFile,
	writeOAuthConfig,
	withDockerMachineOutput,
	type OAuthAlgorithm,
	type OAuthConfig,
	type StackConfig
} from '@fhold/lib';

import { runRestartAction } from './lifecycle.js';

/** Read the selected installed instance's stack intent and its save baseline. */
export function current(homeDir: string) {
	requireInstall(homeDir);
	const result = readStackConfig(homeDir);
	if (!result.ok) throw new Error(result.error);
	return { homeDir, config: result.config, baseline: structuredClone(result.config) };
}

function isLoopback(address: string): boolean {
	return address === '::1' || address.startsWith('127.');
}

function warnExposure(label: string, address: string): void {
	if (isLoopback(address)) return;
	console.warn(
		`Warning: ${label} will be reachable beyond loopback at ${address}. Use a trusted network and TLS termination.`
	);
}

async function save(homeDir: string, config: StackConfig, apply: boolean, baseline: StackConfig): Promise<StackConfig> {
	const parsed = parseStackConfig(config);
	if (!parsed.ok) throw new Error(parsed.error);
	saveStackIntent(homeDir, parsed.config, baseline);
	if (apply) await runRestartAction(homeDir);
	return parsed.config;
}

const show = (homeDir: string) => defineCommand({
	meta: { name: 'show', description: 'Print the effective stack configuration JSON' },
	run() {
		console.log(JSON.stringify(current(homeDir).config, null, 2));
	}
});

const path = (homeDir: string) => defineCommand({
	meta: { name: 'path', description: 'Print the authoritative stack config path' },
	run() {
		console.log(stackConfigFile(homeDir));
	}
});

export const guardianConfig = (homeDir: string) => defineCommand({
	meta: { name: 'configure', description: 'Set the Guardian MCP bind address or port' },
	args: {
		bind: { type: 'string', description: 'exact IPv4 or IPv6 address' },
		port: { type: 'string', description: 'TCP port (1-65535)' },
		apply: {
			type: 'boolean',
			description: 'Apply the stack immediately (use --no-apply to defer)',
			default: true
		}
	},
	async run({ args }) {
		if (!args.bind && !args.port) throw new Error('Pass --bind, --port, or both.');
		const { config, baseline } = current(homeDir);
		if (args.bind) config.gateway.bindAddress = String(args.bind);
		if (args.port) config.gateway.port = Number(args.port);
		warnExposure('Guardian MCP', config.gateway.bindAddress);
		const written = await save(homeDir, config, args.apply !== false, baseline);
		console.log(JSON.stringify(written.gateway, null, 2));
	}
});

const assistant = (homeDir: string) => defineCommand({
	meta: {
		name: 'assistant',
		description: 'Set Assistant access or schedule timezone'
	},
	args: {
		bind: { type: 'string', description: 'exact IPv4 or IPv6 address' },
		port: { type: 'string', description: 'TCP port (1-65535)' },
		timezone: {
			type: 'string',
			description: 'IANA schedule timezone, for example America/Chicago'
		},
		edition: { type: 'string', description: 'Assistant image: aio or slim (claude/codex are manual-build editions)' },
		apply: {
			type: 'boolean',
			description: 'Apply the stack immediately (use --no-apply to defer)',
			default: true
		}
	},
	async run({ args }) {
		if (!args.bind && !args.port && !args.timezone && !args.edition)
			throw new Error('Pass --bind, --port, --timezone, or --edition.');
		const { config, baseline } = current(homeDir);
		if (args.bind) config.assistant.bindAddress = String(args.bind);
		if (args.port) config.assistant.port = Number(args.port);
		if (args.timezone) config.assistant.timezone = String(args.timezone);
		if (args.edition) {
			const edition = String(args.edition);
			if (!isAssistantEdition(edition)) throw new Error('Choose aio, slim, claude or codex');
			config.assistant.edition = edition;
		}
		warnExposure('the native OpenCode API', config.assistant.bindAddress);
		const written = await save(homeDir, config, args.apply !== false, baseline);
		console.log(JSON.stringify(written.assistant, null, 2));
	}
});

export const portalCredential = (homeDir: string) => defineCommand({
	meta: { name: 'credential', description: 'Select the named credential used by a portal' },
	args: {
		name: {
			type: 'positional',
			required: true,
			description: 'discord or slack'
		},
		credential: {
			type: 'string',
			required: true,
			description: 'named credential username'
		},
		apply: {
			type: 'boolean',
			description: 'Apply the stack immediately (use --no-apply to defer)',
			default: true
		}
	},
	async run({ args }) {
		const name = String(args._?.[0] ?? '');
		if (name !== 'discord' && name !== 'slack') {
			throw new Error('Unknown portal. Choose: discord or slack.');
		}
		const credential = String(args.credential ?? '');
		const { config, baseline } = current(homeDir);
		if (!Object.hasOwn(config.credentials, credential)) {
			throw new Error(`Unknown credential: ${credential}. Create it first.`);
		}
		config.portals[name].credential = credential;
		const written = await save(homeDir, config, args.apply !== false, baseline);
		console.log(`${name}: ${written.portals[name].credential}`);
	}
});

function commaList(value: unknown): string[] {
	return String(value)
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean);
}

const oauth = (homeDir: string) => defineCommand({
	meta: { name: 'oauth', description: 'Configure Guardian as an OAuth MCP resource server' },
	args: {
		disable: { type: 'boolean', description: 'disable OAuth bearer-token authentication' },
		resource: { type: 'string', description: 'public HTTPS MCP resource URL' },
		issuer: { type: 'string', description: 'authorization server issuer URL' },
		jwksUrl: { type: 'string', description: 'authorization server JWKS URL' },
		audience: { type: 'string', description: 'required access-token audience' },
		scopes: { type: 'string', description: 'comma-separated required scopes' },
		algorithms: { type: 'string', description: 'comma-separated JWT algorithms' },
		apply: {
			type: 'boolean',
			description: 'recreate the stack immediately (use --no-apply to defer)',
			default: true
		}
	},
	async run({ args }) {
		current(homeDir);
		const existing = readOAuthConfig(homeDir);
		const hasSettings = Boolean(
			args.resource ||
				args.issuer ||
				args.jwksUrl ||
				args.audience ||
				args.scopes ||
				args.algorithms
		);
		if (!args.disable && !hasSettings) {
			console.log(JSON.stringify(existing, null, 2));
			return;
		}
		if (args.disable && hasSettings) {
			throw new Error('Use --disable by itself; OAuth settings are ignored only after removal.');
		}
		let next: OAuthConfig;
		if (args.disable) {
			next = { version: 1, enabled: false };
		} else {
			const previous = existing.enabled ? existing : null;
			const resource = String(args.resource ?? previous?.resource ?? '');
			const issuer = String(args.issuer ?? previous?.issuer ?? '');
			const jwksUrl = String(args.jwksUrl ?? previous?.jwksUrl ?? '');
			if (!resource || !issuer || !jwksUrl) {
				throw new Error('Enabling OAuth requires --resource, --issuer, and --jwks-url.');
			}
			const algorithms = args.algorithms
				? commaList(args.algorithms)
				: (previous?.algorithms ?? ['RS256']);
			if (!algorithms.every((value) => OAUTH_ALGORITHMS.includes(value as OAuthAlgorithm))) {
				throw new Error(`Algorithms must be one of: ${OAUTH_ALGORITHMS.join(', ')}.`);
			}
			next = {
				version: 1,
				enabled: true,
				resource,
				issuer,
				jwksUrl,
				audience: String(args.audience ?? previous?.audience ?? resource),
				scopes: args.scopes ? commaList(args.scopes) : (previous?.scopes ?? ['fhold']),
				algorithms: algorithms as OAuthAlgorithm[]
			};
		}
		const written = mutateStack(homeDir, () => {
			if (JSON.stringify(readOAuthConfig(homeDir)) !== JSON.stringify(existing)) throw new Error('OAuth settings changed since read. Review the current settings before saving.');
			const saved = writeOAuthConfig(homeDir, next);
			requireRestart(homeDir);
			return saved;
		});
		console.log(JSON.stringify(written, null, 2));
		if (args.apply !== false) await runRestartAction(homeDir);
	}
});

const web = (homeDir: string) => defineCommand({
	meta: { name: 'web', description: 'Configure optional persistent AKM Web hosting' },
	args: {
		enable: { type: 'boolean', description: 'Enable persistent hosting' },
		disable: { type: 'boolean', description: 'Disable persistent hosting' },
		origin: { type: 'string', description: 'Browser-facing HTTP(S) origin, without a path' },
		publish: { type: 'boolean', description: 'Publish a host port (use --no-publish for proxy-only access)' },
		bind: { type: 'string', description: 'Host publication IP address; defaults to loopback' },
		port: { type: 'string', description: 'Host publication port; defaults to 3811' },
		apply: { type: 'boolean', description: 'Apply immediately (use --no-apply to defer)', default: true }
	},
	async run({ args }) {
		if (args.enable && args.disable) throw new Error('Choose --enable or --disable.');
		const { config, baseline } = current(homeDir);
		const settings = config.assistant.web ?? { enabled: false, origin: '', publish: false, bindAddress: '127.0.0.1', port: 3811 };
		const changed = args.enable || args.disable || args.origin !== undefined || args.publish !== undefined || args.bind !== undefined || args.port !== undefined;
		if (!changed) { console.log(JSON.stringify(settings, null, 2)); return; }
		config.assistant.web = {
			...settings,
			...(args.enable ? { enabled: true } : args.disable ? { enabled: false } : {}),
			...(args.origin !== undefined ? { origin: String(args.origin) } : {}),
			...(args.publish !== undefined ? { publish: args.publish } : {}),
			...(args.bind !== undefined ? { bindAddress: String(args.bind) } : {}),
			...(args.port !== undefined ? { port: Number(args.port) } : {})
		};
		const written = await save(homeDir, config, args.apply !== false, baseline);
		console.log(JSON.stringify(written.assistant.web, null, 2));
	}
});

const fhone = (homeDir: string) => defineCommand({
	meta: { name: 'fhone', description: 'Inspect or enable the existing Assistant’s fhone gateway' },
	args: {
		enable: { type: 'boolean', description: 'Enable the local fhone gateway' },
		confirm: { type: 'boolean', description: 'Confirm restarting this instance' },
		container: { type: 'string', description: 'Full ID of the running Assistant selected for the restart' }
	},
	async run({ args }) {
		const { config, baseline } = current(homeDir);
		const { stackDir } = createFholdState(homeDir);
		if (!existsSync(join(stackDir, 'fhone.compose.yml')))
			throw new Error('Update this fHold installation to a release that includes the fhone gateway.');
		if (args.enable) {
			if (!args.confirm) throw new Error('Confirm restarting this fHold instance to enable fhone.');
			const id = args.container;
			if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Provide the full ID of the running Assistant.');
			const format = '[{{json .State.Running}},{{json .Config.Labels}},{{json (index .NetworkSettings.Ports "4174/tcp")}}]';
			const result = await runDocker(['inspect', '--type', 'container', '--format', format, id], { timeoutMs: 5_000 });
			if (!result.ok) throw new Error('The selected Assistant is unavailable. Find it again before enabling fhone.');
			const [running, labels, ports] = JSON.parse(result.stdout) as [
				boolean,
				Record<string, string> | null,
				{ HostIp: string; HostPort: string }[] | null
			];
			if (!running || labels?.['com.docker.compose.service'] !== 'assistant' ||
				labels['com.docker.compose.project.working_dir'] !== stackDir ||
				labels['com.docker.compose.project'] !== config.deployment.projectName ||
				labels['org.opencontainers.image.source'] !== 'https://github.com/fwdslsh/fhold')
				throw new Error('The running container does not belong to the selected fHold instance.');
			if (!ports?.some(port => port.HostIp === '127.0.0.1' && port.HostPort === String(config.assistant.fhonePort))) {
				const supported = await runDocker(['exec', id, 'test', '-x', '/usr/local/bin/fhold-fhone-pair'], { timeoutMs: 5_000 });
				if (!supported.ok) throw new Error('Update the Assistant image to one that includes fhone before enabling it.');
				config.assistant.fhonePort = await chooseFhonePort(config);
				await withDockerMachineOutput(() => save(homeDir, config, true, baseline));
			}
		}
		console.log(JSON.stringify({ port: config.assistant.fhonePort ?? null }));
	}
});

export default (homeDir: string) => defineCommand({
	meta: { name: 'config', description: 'Inspect or change the stack intent' },
	subCommands: { show: show(homeDir), path: path(homeDir), assistant: assistant(homeDir), oauth: oauth(homeDir), web: web(homeDir), fhone: fhone(homeDir) }
});
