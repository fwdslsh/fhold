import { defineCommand } from 'citty';
import { lstatSync, readFileSync } from 'node:fs';
import {
	directoryRecoveryDestination,
	recoverySnapshot,
	recoveryStatus,
	runRecoveryOperation,
	saveRecoveryCredential,
	saveRecoverySettings
} from '@fhold/lib';

function inputFile(path: string, limit: number): string {
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit)
		throw new Error('Choose a regular, non-linked input file within the supported size.');
	return readFileSync(path, 'utf8');
}

const configure = (homeDir: string) => defineCommand({
	meta: {
		name: 'configure',
		description: 'Save runtime recovery settings without restarting containers'
	},
	args: {
		directory: {
			type: 'string',
			description: 'absolute local or mounted backup directory, outside the instance home'
		},
		to: {
			type: 'string',
			description: 'credential-free file: recovery URL (azblob: remains supported but deprecated)'
		},
		instanceId: { type: 'string', description: 'stable recovery instance ID' },
		interval: { type: 'string', description: 'checkpoint cadence in seconds' },
		maxUnsaved: {
			type: 'string',
			description: 'warn when the last checkpoint is older than this many seconds'
		},
		timeout: { type: 'string', description: 'operation timeout in seconds' },
		akmIndexCapture: {
			type: 'string',
			description:
				'EXPERIMENTAL: 0 or 1 captures an optional AKM index cache; may change or be removed'
		},
		akmIndexRestore: {
			type: 'string',
			description:
				'EXPERIMENTAL: 0 or 1 restores an eligible AKM index cache; may change or be removed'
		},
		selectionFile: {
			type: 'string',
			description: 'reviewed recovery include/mount policy JSON file'
		},
		managedIdentity: {
			type: 'boolean',
			description: 'use the deployment managed identity, not a host account'
		},
		connectionString: {
			type: 'boolean',
			description: 'use the private connection-string credential file'
		},
		clientId: { type: 'string', description: 'optional managed identity UUID' }
	},
	run({ args }) {
		if (args.directory && args.to) throw new Error('Use --directory or --to, not both.');
		if (args.managedIdentity && args.connectionString)
			throw new Error('Choose one storage authentication source.');
		const current = recoverySnapshot(homeDir);
		const settings = { ...current.settings };
		if (args.directory || args.to) {
			settings.destination = args.directory
				? directoryRecoveryDestination(String(args.directory))
				: String(args.to);
			settings.enabled = true;
		}
		if (args.instanceId) settings.instanceId = String(args.instanceId);
		for (const key of ['akmIndexCapture', 'akmIndexRestore'] as const) {
			if (args[key] === undefined) continue;
			if (!['0', '1'].includes(String(args[key]))) throw new Error(`--${key} must be 0 or 1.`);
			settings[key] = args[key] === '1';
		}
		for (const [flag, key] of [
			['interval', 'intervalSeconds'],
			['maxUnsaved', 'maxUnsavedSeconds'],
			['timeout', 'operationTimeoutSeconds']
		] as const)
			if (args[flag] !== undefined) settings[key] = Number(args[flag]);
		if (args.managedIdentity) settings.authentication = 'managed-identity';
		if (args.connectionString) settings.authentication = 'connection-string';
		if (args.clientId !== undefined) settings.clientId = String(args.clientId);
		const selection = args.selectionFile
			? (JSON.parse(inputFile(String(args.selectionFile), 4 * 1024 * 1024)) as unknown)
			: current.selection;
		const saved = saveRecoverySettings(homeDir, {
			settings,
			selection,
			baselineDigest: current.digest
		});
		console.log(JSON.stringify(saved, null, 2));
		console.log(
			'Saved only. Stop the instance and explicitly initialize a new namespace once, or restart to resume an existing namespace.'
		);
	}
});

const disable = (homeDir: string) => defineCommand({
	meta: {
		name: 'disable',
		description: 'Disable recovery on the next restart; preserve all checkpoints and credentials'
	},
	run() {
		const current = recoverySnapshot(homeDir);
		saveRecoverySettings(homeDir, {
			settings: { ...current.settings, enabled: false },
			selection: current.selection,
			baselineDigest: current.digest
		});
		console.log(
			'Recovery disabled in saved settings. Restart to apply; checkpoints and local data were kept.'
		);
	}
});

const credential = (homeDir: string) => defineCommand({
	meta: {
		name: 'credential',
		description: 'Store a private standard Blob connection-string file without displaying it'
	},
	args: {
		from: { type: 'string', required: true, description: 'private regular connection-string file' }
	},
	run({ args }) {
		const path = String(args.from);
		if ((lstatSync(path).mode & 0o077) !== 0)
			throw new Error('The storage credential input must be private (mode 600 or 400).');
		saveRecoveryCredential(homeDir, inputFile(path, 16_384));
		console.log('Private recovery credential saved. Restart to apply; the value was not printed.');
	}
});

const inspect = (homeDir: string) => defineCommand({
	meta: {
		name: 'inspect',
		description: 'Read-only private inspection of saved container coverage'
	},
	async run() {
		console.log(await runRecoveryOperation(homeDir, 'inspect'));
	}
});
const status = (homeDir: string) => defineCommand({
	meta: { name: 'status', description: 'Read-only current Assistant checkpoint status' },
	async run() {
		console.log(JSON.stringify(await recoveryStatus(homeDir), null, 2));
	}
});
const show = (homeDir: string) => defineCommand({
	meta: {
		name: 'show',
		description: 'Show recovery settings, selection and credential presence, never its value'
	},
	run() {
		console.log(JSON.stringify(recoverySnapshot(homeDir), null, 2));
	}
});
const init = (homeDir: string) => defineCommand({
	meta: {
		name: 'init',
		description: 'Initialize a genuinely unused recovery namespace while the instance is stopped'
	},
	args: {
		confirmNewInstance: {
			type: 'boolean',
			description: 'explicitly confirm a new destination/identity namespace'
		}
	},
	async run({ args }) {
		console.log(
			await runRecoveryOperation(homeDir, 'init', args.confirmNewInstance === true)
		);
	}
});
const restore = (homeDir: string) => defineCommand({
	meta: {
		name: 'restore',
		description:
			'Validate/restore the same instance offline without starting writers or overwriting local data'
	},
	args: {
		confirmStopped: {
			type: 'boolean',
			description: 'explicitly confirm the old writers are stopped'
		}
	},
	async run({ args }) {
		console.log(
			await runRecoveryOperation(homeDir, 'restore', args.confirmStopped === true)
		);
	}
});

export default (homeDir: string) => defineCommand({
	meta: {
		name: 'recovery',
		description: 'Configure Assistant backups or export, preview and import checkpoint packages'
	},
	subCommands: {
		configure: configure(homeDir),
		disable: disable(homeDir),
		credential: credential(homeDir),
		show: show(homeDir),
		inspect: inspect(homeDir),
		status: status(homeDir),
		init: init(homeDir),
		restore: restore(homeDir)
	}
});
