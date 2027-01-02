import { existsSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import {
	createFholdState,
	defaultFholdHome,
	resolveFholdHome
} from '../control-plane/foundation.js';
import { classifyInstall } from '../control-plane/state.js';
import { readStackConfig } from '../control-plane/stack-config.js';
import { runDocker } from '../control-plane/docker.js';
import { observeManagedImageUpdates } from '../control-plane/update.js';
import {
	inspectLocalInstance,
	localDockerManagementHost,
	localInstanceLogs,
	operateLocalInstance
} from '../control-plane/local-instance-host.js';
import { localInstanceManagement } from '../management/instance.js';
import { rpcManagementBindings } from '../management/instance-session.js';
import type { HostingProcess } from '../control-plane/process.js';
import type { InstanceInventoryStatus } from '../dto/hosting.js';
import { type HostingProvider, type InstanceSummary } from './types.js';

const inventoryFormat = '[{{json (.Label "com.docker.compose.project.working_dir")}},{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.service")}},{{json .State}},{{json .Status}},{{json .Image}}]';

type InventoryRow = { project: string; name: string; state: string; status: string; image: string };

function dockerInventoryStatus(rows: InventoryRow[], observedAt: string): InstanceInventoryStatus | undefined {
	const assistant = rows.find((row) => row.name === 'assistant');
	if (!assistant) return undefined;
	const observation = { observedAt, image: assistant.image || undefined };
	const unhealthy = rows.filter((row) => row.state === 'running' && /\(unhealthy\)/i.test(row.status));
	if (unhealthy.length)
		return {
			...observation,
			state: 'attention',
			issue: { kind: 'unhealthy', services: [...new Set(unhealthy.map((row) => row.name))] }
		};
	if (assistant.state === 'restarting' || /\(health: starting\)/i.test(assistant.status))
		return { ...observation, state: 'starting' };
	if (assistant.state === 'running') return { ...observation, state: 'running' };
	if (['exited', 'dead', 'created'].includes(assistant.state)) return { ...observation, state: 'stopped' };
	if (assistant.state === 'paused') return { ...observation, state: 'attention', issue: { kind: 'paused' } };
	return undefined;
}

/** Managed Compose labels plus bounded roots: never recursively scan user trees. */
export async function listLocalInstances(
	roots = [dirname(defaultFholdHome())],
	run: HostingProcess = async (_binary, args, options) => {
		const result = await runDocker(args, { timeoutMs: options?.timeoutMs });
		if (!result.ok) throw new Error(result.stderr);
		return result.stdout;
	}
): Promise<InstanceSummary[]> {
	const found = new Map<string, InstanceSummary>();
	const candidates = new Set<string>();
	const observed = new Map<string, InventoryRow[]>();
	let observedAt = '';
	for (const root of roots) {
		candidates.add(root);
		try {
			for (const item of readdirSync(root, { withFileTypes: true }).filter((item) =>
				item.isDirectory()
			)) {
				candidates.add(join(root, item.name));
				candidates.add(join(root, item.name, 'home'));
			}
		} catch {
			continue;
		}
	}
	try {
		const listing = await run(
			'docker',
			['ps', '-a', '--filter', 'label=com.docker.compose.project.working_dir', '--format', inventoryFormat],
			{ timeoutMs: 10_000 }
		);
		observedAt = new Date().toISOString();
		for (const line of listing.trim().split('\n').filter(Boolean)) {
			let columns: unknown;
			try { columns = JSON.parse(line); } catch { continue; }
			if (!Array.isArray(columns) || columns.length !== 6 ||
				!columns.every((column) => typeof column === 'string')) continue;
			const [path, project, name, state, status, image] = columns as string[];
			if (!isAbsolute(path) || !path.endsWith('/system/stack')) continue;
			candidates.add(dirname(dirname(path)));
			const rows = observed.get(path) ?? [];
			rows.push({ project, name, state: state.toLowerCase(), status, image });
			observed.set(path, rows);
		}
	} catch {
		/* Root discovery remains useful when Docker is stopped/unavailable. */
	}
	const updateReads: Promise<void>[] = [];
	for (const path of candidates) {
		if (
			!existsSync(join(path, 'state', 'stack.json')) ||
			classifyInstall(path) === 'incompatible_home'
		)
			continue;
		const config = readStackConfig(path);
		if (!config.ok) continue;
		const state = createFholdState(path);
		const { homeDir } = state;
		const project = config.config.deployment.projectName;
		const rows = (observed.get(state.stackDir) || []).filter((row) => row.project === project);
		const inventoryStatus = dockerInventoryStatus(rows, observedAt);
		const instance: InstanceSummary = {
			ref: { kind: 'local-docker', connectionId: 'local', homeDir },
			name: project,
			location: homeDir
		};
		found.set(homeDir, instance);
		if (!inventoryStatus) continue;
		instance.inventoryStatus = inventoryStatus;
		const tagged = rows.filter((row) => row.image && !/^(?:sha256:|[a-f0-9]{12,64}$)/i.test(row.image));
		updateReads.push(observeManagedImageUpdates(state, config.config, tagged)
			.then((updates) => {
				const candidate = updates.get('assistant') ?? updates.values().next().value;
				if (candidate) inventoryStatus.updateReference = candidate.reference;
			})
			.catch(() => {}));
	}
	await Promise.all(updateReads);
	return [...found.values()];
}

export { inspectLocalInstance, localInstanceLogs, operateLocalInstance };
export const localDockerProvider: HostingProvider = {
	listInstances: async () => listLocalInstances(),
	async selectInstance(selector) {
		return {
			kind: 'local-docker',
			connectionId: 'local',
			homeDir: resolveFholdHome(isAbsolute(selector) ? selector : defaultFholdHome(selector))
		};
	},
	open(ref) {
		if (ref.kind !== 'local-docker') throw new Error('Select a local Docker instance.');
		return {
			ref,
			actionEffects: {
				start: 'reconcile-deployment',
				stop: 'reconcile-deployment',
				restart: 'reconcile-deployment'
			},
			inspect: () => inspectLocalInstance(ref.homeDir),
			logs: (options) => localInstanceLogs(ref.homeDir, options),
			applicationBindings(options) {
				const management = localInstanceManagement(ref.homeDir, {
					...options,
					host: localDockerManagementHost(ref.homeDir)
				});
				return rpcManagementBindings(management);
			},
			async operate(action, confirmed, options) {
				if (options?.revision !== undefined)
					throw new Error('This instance has no deployment revision selector.');
				if (!confirmed)
					throw new Error('Confirm this lifecycle operation before changing containers.');
				await operateLocalInstance(ref.homeDir, action);
				return { snapshot: await inspectLocalInstance(ref.homeDir) };
			}
		};
	}
};
