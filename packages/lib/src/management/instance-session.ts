import type { HostingSnapshot } from '../hosting/types.js';
import { createNativeAgentService } from '../control-plane/native-agent.js';
import type {
	InstanceManagement,
	ManagedSnapshot,
	ManagementOperation,
	ManagementOperationMap
} from './types.js';
import {
	operationDescription,
	supportedOperation,
	unsupportedOperation,
	type AgentOperations,
	type ApplicationObservations,
	type AppConnections,
	type AppObservations,
	type AppOperations,
	type ComposedInstanceSession,
	type DataObservations,
	type DataOperations,
	type DeploymentObservation,
	type InstanceLifecycle,
	type InstanceSessionBindings,
	type InstanceSnapshot,
	type Observation,
	type Operation
} from './contracts.js';
export type { ApplicationObservations, InstanceSessionBindings } from './contracts.js';

const NOT_INSPECTED_DATA: DataObservations = {
	recovery: {
		state: 'not-inspected',
		reason: 'Recovery configuration is not configured for this instance.'
	}
};

const NOT_INSPECTED_APPS: AppObservations = {
	config: {
		state: 'not-inspected',
		reason: 'App configuration is not configured for this instance.'
	},
	connections: {
		state: 'not-inspected',
		reason: 'Client links are not reported for this instance.'
	},
	status: {
		state: 'not-inspected',
		reason: 'App status is not configured for this instance.'
	}
};

function unavailableApps(): AppObservations {
	return {
		config: { state: 'unavailable', reason: 'App configuration could not be inspected.' },
		connections: {
			state: 'unavailable',
			reason: 'Client connection links could not be inspected.'
		},
		status: { state: 'unavailable', reason: 'App status could not be inspected.' }
	};
}
function unavailableData(): DataObservations {
	return {
		recovery: { state: 'unavailable', reason: 'Recovery configuration could not be inspected.' }
	};
}
function unavailableLifecycle(): Observation<InstanceLifecycle> {
	return { state: 'unavailable', reason: 'Installation state could not be inspected.' };
}

function isOperation(value: unknown): value is Operation<unknown, unknown> {
	return (
		value !== null &&
		typeof value === 'object' &&
		'support' in value &&
		typeof value.support === 'string'
	);
}

/** Derive the renderer catalog from the operation tree so slots cannot drift. */
export function describeOperations(
	tree: Record<string, unknown>,
	prefix = ''
): Record<string, import('./contracts.js').OperationDescription> {
	const descriptions: Record<string, import('./contracts.js').OperationDescription> = {};
	for (const [name, value] of Object.entries(tree)) {
		const key = prefix ? `${prefix}.${name}` : name;
		if (isOperation(value)) descriptions[key] = operationDescription(value);
		else if (value !== null && typeof value === 'object')
			Object.assign(descriptions, describeOperations(value as Record<string, unknown>, key));
	}
	return descriptions;
}

function hostDeployment(snapshot: HostingSnapshot): DeploymentObservation {
	const lifecycleCapabilities = Object.fromEntries(
		(['start', 'stop', 'restart'] as const).map((action) => {
			const capability = snapshot.capabilities[action];
			return [
				action,
				capability.supported
					? { state: 'ready' as const }
					: {
							state: 'unavailable' as const,
							reason:
								capability.reason ?? 'This lifecycle operation is unavailable for this target.'
						}
			];
		})
	) as NonNullable<DeploymentObservation['lifecycleCapabilities']>;
	return {
		...(snapshot.platformState ? { state: snapshot.platformState } : {}),
		warnings: snapshot.warnings,
		lifecycleCapabilities,
		...(snapshot.revisions ? { revisions: snapshot.revisions } : {}),
		...(snapshot.providerLabel ? { providerLabel: snapshot.providerLabel } : {}),
		...(snapshot.guidance ? { guidance: snapshot.guidance } : {}),
		...(snapshot.clientUrl ? { clientUrl: snapshot.clientUrl } : {}),
		...(snapshot.portalUrl ? { portalUrl: snapshot.portalUrl } : {}),
		...(snapshot.logSources ? { logSources: snapshot.logSources } : {}),
		...(snapshot.containers ? { containers: snapshot.containers } : {})
	};
}

function optionalObservation<T>(value: T | undefined, reason: string): Observation<T> {
	return value === undefined
		? { state: 'not-inspected', reason }
		: { state: 'known', value, observedAt: new Date().toISOString() };
}

/**
 * Composes existing host operations with independently optional app services.
 * Calling inspect never contacts an agent; agent operations own that.
 */
export function composeInstanceSession(bindings: InstanceSessionBindings): ComposedInstanceSession {
	const agentUnavailable = 'Native agent access is not configured for this instance.';
	const agent: AgentOperations = {
		browserLink: bindings.agent?.browserLink ?? unsupportedOperation(agentUnavailable),
		providers: bindings.agent?.providers ?? unsupportedOperation(agentUnavailable),
		setKey: bindings.agent?.setKey ?? unsupportedOperation(agentUnavailable),
		saveEndpoint: bindings.agent?.saveEndpoint ?? unsupportedOperation(agentUnavailable),
		discoverModels: bindings.agent?.discoverModels ?? unsupportedOperation(agentUnavailable),
		selectModel: bindings.agent?.selectModel ?? unsupportedOperation(agentUnavailable),
		removeProvider: bindings.agent?.removeProvider ?? unsupportedOperation(agentUnavailable),
		oauthStart: bindings.agent?.oauthStart ?? unsupportedOperation(agentUnavailable),
		oauthFinish: bindings.agent?.oauthFinish ?? unsupportedOperation(agentUnavailable),
		readiness: bindings.agent?.readiness ?? unsupportedOperation(agentUnavailable),
		assistantPassword: bindings.agent?.assistantPassword ?? unsupportedOperation(agentUnavailable),
		remote:
			bindings.agent?.remote ??
			unsupportedOperation('Native worker setup is not configured for this instance.'),
		codexRecall:
			bindings.agent?.codexRecall ??
			unsupportedOperation('Codex recall is not configured for this instance.'),
		custody: bindings.agent?.custody ?? unsupportedOperation('Credential custody requires Docker host administration.'),
		modelInventory: bindings.agent?.modelInventory ?? unsupportedOperation(agentUnavailable)
	};
	const apps: AppOperations = bindings.apps ?? {
		fhone: {
			choosePort: unsupportedOperation('The fhone gateway requires a Docker host.'),
			pair: unsupportedOperation('The fhone gateway requires a Docker host.')
		},
		credentials: {
			create: unsupportedOperation('Credential management is not configured for this instance.'),
			updatePolicy: unsupportedOperation(
				'Credential permissions are not configured for this instance.'
			),
			rotate: unsupportedOperation('Credential management is not configured for this instance.'),
			remove: unsupportedOperation('Credential management is not configured for this instance.'),
			revealKey: unsupportedOperation('Credential management is not configured for this instance.')
		},
		portal: {
			mapUser: unsupportedOperation('Portal management is not configured for this instance.'),
			saveToken: unsupportedOperation('Portal management is not configured for this instance.')
		}
	};
	const data: DataOperations = bindings.data ?? {
		knowledgeUi: unsupportedOperation('AKM UI requires a local or SSH Linux Docker instance.'),
		backup: unsupportedOperation('Data export is not configured for this instance.'),
		restoreData: unsupportedOperation('Data restore is not configured for this instance.'),
		restoreInstance: unsupportedOperation(
			'Whole-instance restore is not configured for this instance.'
		),
		recovery: {
			status: unsupportedOperation('Recovery management is not configured for this instance.'),
			package: unsupportedOperation(
				'Checkpoint package transfer is not configured for this instance.'
			),
			inspect: unsupportedOperation('Recovery management is not configured for this instance.'),
			initialize: unsupportedOperation('Recovery management is not configured for this instance.'),
			restore: unsupportedOperation('Recovery management is not configured for this instance.'),
			save: unsupportedOperation('Recovery management is not configured for this instance.'),
			setCredential: unsupportedOperation(
				'Recovery management is not configured for this instance.'
			)
		}
	};
	return {
		ref: bindings.ref,
		host: bindings.host,
		agent,
		apps,
		data,
		...(bindings.docker ? { docker: bindings.docker } : {}),
		async inspect(): Promise<InstanceSnapshot> {
			const observedAt = new Date().toISOString();
			const host = await bindings.inspectHost();
			let application: Partial<ApplicationObservations> = {};
			let applicationFailure: unknown;
			try {
				application = (await bindings.inspectApplication?.()) ?? {};
			} catch (error) {
				applicationFailure = error;
			}
			const unavailable = applicationFailure !== undefined;
			const inspectedApps = unavailable
				? unavailableApps()
				: (application.apps ?? {
						...NOT_INSPECTED_APPS,
						...(host.clientUrl
							? {
									connections: {
										state: 'known' as const,
										value: { opencode: { url: host.clientUrl, username: 'opencode', note: '' } },
										observedAt
									}
								}
							: {})
					});
			const inspectedData = unavailable
				? unavailableData()
				: (application.data ?? NOT_INSPECTED_DATA);
			const lifecycle = unavailable
				? unavailableLifecycle()
				: (application.lifecycle ?? {
						state: 'known' as const,
						value: 'deployed' as const,
						observedAt
					});
			const docker = unavailable ? undefined : application.docker;
			return {
				identity: { ref: host.ref, name: host.name, location: host.location },
				lifecycle,
				deployment: { state: 'known', value: hostDeployment(host), observedAt },
				services: host.serviceError
					? { state: 'unavailable', reason: host.serviceError }
					: { state: 'known', value: host.services, observedAt },
				operations: describeOperations({
					host: bindings.host,
					agent,
					apps,
					data,
					...(bindings.docker ? { docker: bindings.docker } : {})
				}),
				pendingChanges: optionalObservation(
					host.pendingRestart
						? {
								pending: host.pendingRestart.required,
								...(host.pendingRestart.error ? { detail: host.pendingRestart.error } : {})
							}
						: undefined,
					'No deployment-change observation is available for this provider.'
				),
				apps: inspectedApps,
				data: inspectedData,
				...(docker ? { docker } : {})
			};
		},
		busy: () => bindings.busy?.() === true,
		close: async () => bindings.close?.()
	};
}

/**
 * Binds named operation slots to the local or SSH management session. Both run
 * the same handler table; SSH carries `{operation, input, context}` over stdin.
 */
export function rpcManagementBindings(
	manager: InstanceManagement
): Pick<
	InstanceSessionBindings,
	'agent' | 'apps' | 'data' | 'docker' | 'inspectApplication' | 'busy' | 'close'
> {
	const lifetime = new AbortController();
	function publicConnections(value: ManagedSnapshot): AppConnections {
		const result: AppConnections = {};
		for (const name of ['opencode', 'mcp', 'claude'] as const) {
			const details = value.connectionDetails?.[name];
			if (details)
				result[name] = {
					url: details.url,
					note: details.note,
					...(details.username ? { username: details.username } : {}),
					...(details.credential ? { credential: details.credential } : {}),
					...(details.extension ? { extension: details.extension } : {}),
					...(details.sessionBound ? { sessionBound: details.sessionBound } : {})
				};
		}
		if (value.connectionError) result.error = value.connectionError;
		return result;
	}
	function operation<N extends ManagementOperation>(
		name: N
	): Operation<ManagementOperationMap[N]['input'], ManagementOperationMap[N]['result']> {
		return supportedOperation(async (input, context) => {
			context.signal?.throwIfAborted();
			return manager.call(name, input, context);
		});
	}
	async function snapshot(): Promise<ManagedSnapshot> {
		return manager.call('snapshot');
	}
	const agent: AgentOperations = {
		browserLink: supportedOperation(async (_input, context) => {
			lifetime.signal.throwIfAborted();
			// Never put the password in a browser URL or a public snapshot.
			const value = await snapshot();
			const route = value.connectionDetails?.opencode;
			if (!route?.url)
				throw new Error(value.connectionError || 'Start this instance before opening OpenCode.');
			lifetime.signal.throwIfAborted();
			const service = createNativeAgentService(
				{
					endpoint: route.url,
					authorization: async () => {
						const { password } = await manager.call('agent.assistantPassword');
						return `Basic ${Buffer.from(`${route.username || 'opencode'}:${password}`).toString('base64')}`;
					}
				},
				{ signal: lifetime.signal }
			);
			return service.browserLink({ signal: context.signal });
		}),
		providers: operation('agent.providers'),
		setKey: operation('agent.setKey'),
		saveEndpoint: operation('agent.saveEndpoint'),
		discoverModels: operation('agent.discoverModels'),
		selectModel: operation('agent.selectModel'),
		removeProvider: operation('agent.removeProvider'),
		oauthStart: operation('agent.oauthStart'),
		oauthFinish: operation('agent.oauthFinish'),
		readiness: operation('agent.readiness'),
		assistantPassword: operation('agent.assistantPassword'),
		remote: operation('agent.remote'),
		codexRecall: operation('agent.codexRecall'),
		custody: operation('agent.custody'),
		modelInventory: supportedOperation(
			async () => (await manager.call('agent.providers')).providers
		)
	};
	return {
		agent,
		apps: {
			fhone: {
				choosePort: supportedOperation((_input, context) => manager.call('apps.fhone.choosePort', undefined, context)),
				pair: operation('apps.fhone.pair')
			},
			credentials: {
				create: operation('apps.credentials.create'),
				updatePolicy: operation('apps.credentials.updatePolicy'),
				rotate: operation('apps.credentials.rotate'),
				remove: operation('apps.credentials.remove'),
				revealKey: operation('apps.credentials.revealKey')
			},
			portal: {
				mapUser: operation('apps.portal.mapUser'),
				saveToken: operation('apps.portal.saveToken')
			}
		},
		data: {
			knowledgeUi: supportedOperation(async () => {
				lifetime.signal.throwIfAborted();
				const result = await manager.call('data.knowledgeUi');
				lifetime.signal.throwIfAborted();
				return result;
			}),
			backup: operation('data.backup'),
			restoreData: operation('data.restoreData'),
			restoreInstance: operation('data.restoreInstance'),
			recovery: {
				package: operation('data.recovery.package'),
				status: operation('data.recovery.status'),
				inspect: operation('data.recovery.inspect'),
				initialize: operation('data.recovery.initialize'),
				restore: operation('data.recovery.restore'),
				save: operation('data.recovery.save'),
				setCredential: operation('data.recovery.setCredential')
			}
		},
		docker: {
			install: operation('docker.install'),
			saveConfig: operation('docker.saveConfig'),
			update: operation('docker.update'),
			directory: operation('docker.directory')
		},
		inspectApplication: async () => {
			const value = await snapshot();
			const connections = publicConnections(value);
			const observedAt = new Date().toISOString();
			const lifecycle: InstanceLifecycle =
				value.phase === 'not_installed'
					? 'not-installed'
					: value.phase === 'setup_incomplete'
						? 'setup-incomplete'
						: 'ready';
			return {
				apps: {
					connections: { state: 'known', value: connections, observedAt },
					config: {
						state: 'known',
						value: {
							credentials: Object.fromEntries(
								Object.entries(value.config.credentials).map(([name, credential]) => [
									name,
									{ policy: credential.policy }
								])
							),
							portalMappings: value.portalMappings,
							portalSecrets: value.portalSecrets
						},
						observedAt
					},
					status: {
						state: 'not-inspected',
						reason: 'App runtime status is provided by service inventory.'
					}
				},
				data: {
					recovery: value.recovery
						? { state: 'known', value: value.recovery, observedAt }
						: value.recoveryError
							? { state: 'unavailable', reason: value.recoveryError }
							: {
									state: 'not-inspected',
									reason: 'Recovery configuration is unavailable until the instance is initialized.'
								}
				},
				lifecycle: { state: 'known', value: lifecycle, observedAt },
				docker: {
					homeDir: value.homeDir,
					configPath: value.configPath,
					config: value.config,
					...(value.pendingRestart ? { pendingRestart: value.pendingRestart } : {}),
					...(value.updateImageTag ? { updateImageTag: value.updateImageTag } : {}),
					...(value.installationReadiness
						? { installationReadiness: value.installationReadiness }
						: {})
				}
			};
		},
		busy: () => manager.busy(),
		close: () => {
			lifetime.abort();
			return manager.close();
		}
	};
}
