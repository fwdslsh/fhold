import { defineCommand } from 'citty';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

import { requireInstall } from '@fhold/lib';

import { execAssistant } from './lifecycle.js';

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Reject an invalid id before executing the task command. */
function id(value: unknown): string {
	const parsed = String(value ?? '');
	if (!TASK_ID_RE.test(parsed)) {
		throw new Error('Task id must contain only letters, digits, dot, underscore, or dash.');
	}
	return parsed;
}

async function runTask(homeDir: string, args: string[]): Promise<void> {
	requireInstall(homeDir);
	// Task operations use the existing runtime; only explicit lifecycle actions reconcile it.
	await execAssistant(homeDir, ['-T', 'assistant', 'fhold-task', ...args]);
}

async function runAkm(homeDir: string, args: string[]): Promise<void> {
	requireInstall(homeDir);
	await execAssistant(homeDir, ['-T', 'assistant', 'akm', ...args]);
}

/** Preserve the short-id convenience; AKM owns full ref resolution. */
function ref(value: unknown): string {
	const parsed = String(value ?? '');
	return parsed.includes('/') ? parsed : `tasks/${parsed}`;
}

function positional(args: { _?: unknown[] }, index = 0): unknown {
	return args._?.[index];
}

const list = (homeDir: string) => defineCommand({
	meta: { name: 'list', description: 'List recurring tasks' },
	args: { json: { type: 'boolean', description: 'print JSON' } },
	run: async ({ args }) => runAkm(homeDir, ['search', '--type', 'task', ...(args.json ? ['--format', 'json'] : [])])
});

const create = (homeDir: string) => defineCommand({
	meta: { name: 'create', description: 'Create and schedule an autonomous prompt task' },
	args: {
		id: { type: 'positional', required: true, description: 'stable task id' },
		schedule: { type: 'string', required: true, description: 'cron schedule, such as 0 8 * * *' },
		prompt: { type: 'string', required: true, description: 'plain-language request' },
		harness: {
			type: 'string',
			description: 'native AKM harness (otherwise AKM selects its default)'
		}
	},
	run: async ({ args }) =>
		runTask(homeDir, [
			'create',
			id(positional(args)),
			'--schedule',
			String(args.schedule),
			'--prompt',
			String(args.prompt),
			...(args.harness ? ['--harness', String(args.harness)] : [])
		])
});

const show = (homeDir: string) => defineCommand({
	meta: { name: 'show', description: 'Show one task definition' },
	args: { id: { type: 'positional', required: true, description: 'task id or native AKM ref' } },
	run: async ({ args }) => runAkm(homeDir, ['show', ref(positional(args))])
});

function oneIdCommand(homeDir: string, name: string, description: string, akm: (ref: string) => string[]) {
	return defineCommand({
		meta: { name, description },
		args: { id: { type: 'positional', required: true, description: 'task id or native AKM ref' } },
		run: async ({ args }) => runAkm(homeDir, akm(String(positional(args))))
	});
}

const history = (homeDir: string) => defineCommand({
	meta: { name: 'history', description: 'Show durable task run history' },
	args: {
		id: { type: 'positional', required: true, description: 'task id or native AKM ref' },
		limit: { type: 'string', description: 'maximum history entries' },
		json: { type: 'boolean', description: 'print JSON' }
	},
	run: async ({ args }) => {
		const command = ['doctor', 'log', '--task', String(positional(args))];
		if (args.limit) command.push('--limit', String(args.limit));
		if (args.json) command.push('--format', 'json');
		await runAkm(homeDir, command);
	}
});

const remove = (homeDir: string) => defineCommand({
	meta: { name: 'remove', description: 'Unschedule a task and preserve its definition' },
	args: { id: { type: 'positional', required: true, description: 'task id' } },
	run: async ({ args }) => runTask(homeDir, ['remove', id(positional(args))])
});

const adopt = (homeDir: string) => defineCommand({
	meta: {
		name: 'adopt',
		description: 'Validate and adopt one staged imported task in paused state'
	},
	args: { file: { type: 'positional', required: true, description: 'staged task file' } },
	run: async ({ args }) => {
		const stagedRoot = realpathSync(join(homeDir, 'knowledge', 'imported-tasks'));
		const requested = resolve(String(positional(args) ?? ''));
		if (!existsSync(requested) || !lstatSync(requested).isFile()) {
			throw new Error(`Staged task file not found: ${requested}`);
		}
		const source = realpathSync(requested);
		const path = relative(stagedRoot, source);
		if (path === '..' || path.startsWith(`..${sep}`) || path.includes(sep)) {
			throw new Error('Task adoption is limited to files directly under knowledge/imported-tasks.');
		}
		await runTask(homeDir, ['adopt', `/stash/imported-tasks/${basename(source)}`]);
	}
});

export default (homeDir: string) => defineCommand({
	meta: { name: 'task', description: 'Create and manage durable recurring Assistant tasks' },
	subCommands: {
		list: list(homeDir),
		create: create(homeDir),
		show: show(homeDir),
		pause: oneIdCommand(homeDir, 'pause', 'Pause a task without deleting its history', (value) => ['task', 'disable', value]),
		resume: oneIdCommand(homeDir, 'resume', 'Enable a paused task', (value) => ['task', 'enable', value]),
		run: oneIdCommand(homeDir, 'run', 'Run a task now and retain its result', (value) => ['run', ref(value)]),
		history: history(homeDir),
		remove: remove(homeDir),
		adopt: adopt(homeDir)
	}
});
