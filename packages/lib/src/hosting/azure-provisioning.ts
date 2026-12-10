import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
	supportedOperation,
	type ProvisioningOperations,
	type ProvisioningPreview,
	type ProvisioningRequest,
	type ProvisioningResult
} from '../management/contracts.js';
import { instanceKey, type HostingConnection, type InstanceRef } from './types.js';
import { azureClient, type AzureManagement, type AzurePoller } from './azure-client.js';
import { HostingPreferencesStore } from './preferences.js';
import { parseProvisioningRequest } from './provisioning.js';
import {
	AZURE_ASSISTANT_IMAGE,
	azureApplicationTemplate,
	azureInfrastructureTemplate,
	azureInstallNames,
	type AzureInstallRequest
} from './azure-template.js';
import { azureObject } from './azure-deployment.js';

/**
 * A redacted Azure failure: HTTP status, ARM/SDK code or credential error name only;
 * SDK messages can carry request details and are never recorded. Sign-in, permission
 * and validation failures are definite; anything else may be a lost response.
 */
function azureFailure(error: unknown): { definite: boolean; cause: string } {
	const value = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
	const status = typeof value.statusCode === 'number' ? value.statusCode : undefined;
	const code =
		typeof value.code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value.code)
			? value.code
			: undefined;
	const credential =
		typeof value.name === 'string' &&
		['CredentialUnavailableError', 'AuthenticationRequiredError', 'AuthenticationError'].includes(
			value.name
		)
			? value.name
			: undefined;
	return {
		definite: credential !== undefined || [400, 401, 403, 422].includes(status ?? 0),
		cause:
			[status === undefined ? undefined : `HTTP ${status}`, code ?? credential]
				.filter(Boolean)
				.join(', ') || 'no Azure status'
	};
}

export function azureProvisioning(
	connection: Extract<HostingConnection, { kind: 'azure-container-apps' }>,
	management: () => Promise<AzureManagement>,
	client: ReturnType<typeof azureClient>,
	store = new HostingPreferencesStore(),
	timing: { executionWaitMs?: number; pollIntervalMs?: number } = {}
): ProvisioningOperations {
	const scope = [
		'--subscription',
		connection.subscriptionId,
		'--resource-group',
		connection.resourceGroup
	];
	function request(value: ProvisioningRequest): AzureInstallRequest {
		const parsed = parseProvisioningRequest(value);
		if (parsed.kind !== 'azure-container-apps') throw new Error('Choose Azure placement settings.');
		return parsed;
	}
	function ref(input: AzureInstallRequest): InstanceRef {
		return {
			kind: 'azure-container-apps',
			connectionId: connection.id,
			resourceId: azureInstallNames(connection, input).app
		};
	}
	async function exists(id: string, apiVersion?: string): Promise<boolean> {
		try {
			await (await management()).get(id, apiVersion);
			return true;
		} catch (error) {
			if (error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404)
				return false;
			throw error;
		}
	}
	async function preview(value: ProvisioningRequest): Promise<ProvisioningPreview> {
		const input = request(value),
			names = azureInstallNames(connection, input);
		if (await exists(names.app))
			throw new Error(
				'This Container App already exists. Open it to manage or update it; fresh installation does not replace an existing app.'
			);
		for (const [id, version] of [
			...(input.recovery === 'azblob'
				? [[names.identity, '2023-01-31']]
				: [[names.backupStorage, '2026-07-01']]),
			[names.app.replace(/containerApps\/[^/]+$/, `jobs/${names.job}`), '2026-07-01'],
			[
				input.recovery === 'azblob'
					? `${names.storage}/blobServices/default/containers/${names.container}`
					: `${names.storage}/fileServices/default/shares/${names.share}`,
				'2025-06-01'
			]
		])
			if (await exists(id!, version))
				throw new Error(
					`A resource required for fresh installation already exists: ${id}. Choose a different instance name; existing resources were not replaced.`
				);
		for (const [selection, id, version] of [
			[input.environment, names.environment, '2026-07-01'],
			[input.storage, names.storage, '2025-06-01']
		] as const) {
			const found = await exists(id, version);
			if (found === selection.create)
				throw new Error(
					found
						? `${selection.name} already exists. Choose reuse to preserve it.`
						: `${selection.name} does not exist. Choose create or an existing resource.`
				);
		}
		return {
			ref: ref(input),
			image: input.image ?? AZURE_ASSISTANT_IMAGE,
			summary: `Install ${input.name} in ${connection.resourceGroup}, ${input.location}. Azure compute and storage charges apply.`,
			resources: [
				{ name: input.name, type: 'Container App', action: 'create' },
				{
					name: input.environment.name,
					type: 'Container Apps environment',
					action: input.environment.create ? 'create' : 'reuse'
				},
				{
					name: input.storage.name,
					type: 'Storage account',
					action: input.storage.create ? 'create' : 'reuse'
				},
				...(input.recovery === 'azblob'
					? [
							{
								name: names.container,
								type: 'Deprecated private Blob container',
								action: 'create' as const
							},
							{
								name: `${input.name}-identity`,
								type: 'User-assigned managed identity and container-scoped Blob role',
								action: 'create' as const
							}
						]
					: [
							{ name: names.share, type: 'Azure Files backup share', action: 'create' as const },
							{
								name: `fhold-${input.name}-backup`,
								type: 'Environment backup storage mount',
								action: 'create' as const
							}
						]),
				{ name: names.job, type: 'Temporary recovery initialization job', action: 'create' },
				...(input.mounts ?? []).map((item) => ({
					name: item.storageName,
					type: `Existing environment Files mount at ${item.mountPath}`,
					action: 'reuse' as const
				}))
			],
			warnings: [
				...(input.recovery === 'azblob'
					? [
							'Blob recovery is deprecated and superseded by local checkpoints copied to an Azure Files backup share. Existing Blob backups remain supported.'
						]
					: []),
				'Experimental Azure support. Use a test assistant first and keep an independent backup of important work.',
				'Recovery checkpoints cover selected native state, not the full Azure deployment or independent Files mounts. Forced termination may lose changes since the last accepted checkpoint.',
				...(input.availability === 'on-demand'
					? [
							'On demand disables user scheduling for this fresh instance. Outbound Claude/Codex connections cannot wake a zero-replica app.'
						]
					: ['Always running keeps one replica available and incurs continuous compute charges.'])
			]
		};
	}
	function save(result: ProvisioningResult) {
		store.saveInstallation(result);
		return result;
	}
	async function submit(saved: ProvisioningResult, input: AzureInstallRequest) {
		const sdk = await management();
		let initial: { status: number; code?: string } | undefined;
		let poller: AzurePoller | undefined;
		// Clear the old rejection before sending; a crash or lost response is uncertain.
		saved = save({ ...saved, state: 'submitted', initialRejected: undefined });
		try {
			poller = sdk.deploy(
				saved.step === 'infrastructure' ? saved.reference! : `${saved.reference}-app`,
				saved.step === 'infrastructure'
					? azureInfrastructureTemplate(connection, input)
					: azureApplicationTemplate(connection, input),
				saved.step === 'application'
					? {
						password: { value: randomBytes(32).toString('base64url') },
						keyringPassword: { value: randomBytes(32).toString('base64url') }
					}
					: undefined,
				(response) => {
					initial ??= response;
				}
			);
			await poller.pollUntilDone({ abortSignal: AbortSignal.timeout(20 * 60_000) });
			return saved;
		} catch (error) {
			const failure = azureFailure(error);
			// Without an initial response, a definite sign-in, permission or validation
			// failure means Azure never accepted the request.
			const rejected = initial
				? initial.status >= 400 && initial.status < 500 && initial.status !== 408
				: failure.definite;
			const terminalFailure =
				initial &&
				initial.status >= 200 &&
				initial.status < 300 &&
				['failed', 'canceled'].includes(poller?.operationState?.status ?? '');
			return save({
				...saved,
				state: rejected || terminalFailure ? 'failed' : 'unknown',
				...(rejected ? { initialRejected: true } : {}),
				message: rejected
					? `Azure rejected the initial deployment request (${initial ? `HTTP ${initial.status}${initial.code ? `, ${initial.code}` : ''}` : failure.cause}). Inspect the Azure deployment or activity log for details, correct the problem, and explicitly retry the failed step.`
					: terminalFailure
						? 'Azure reported the deployment failed or was canceled. Inspect the Azure deployment or activity log. Explicit retry reuses the recorded settings; correct an external cause first, or choose a new installation target if those settings are invalid.'
						: `Deployment submission/completion is unconfirmed (${failure.cause}). Resume observes the named deployment without replaying it.`
			});
		}
	}
	async function advance(
		saved: ProvisioningResult,
		signal?: AbortSignal,
		retryFailedStep = false
	): Promise<ProvisioningResult> {
		const reference = saved.reference!;
		const sdk = await management();
		let deployment: Record<string, unknown>;
		let missingInitialDeployment = false;
		try {
			deployment = await sdk.deployment(reference);
		} catch (error) {
			if (
				saved.initialRejected &&
				saved.step === 'infrastructure' &&
				error &&
				typeof error === 'object' &&
				'statusCode' in error &&
				error.statusCode === 404
			) {
				deployment = { properties: { provisioningState: 'Failed' } };
				missingInitialDeployment = true;
			} else if (saved.initialRejected && saved.state === 'failed') {
				if (retryFailedStep)
					throw new Error('Azure deployment inspection is unavailable. No retry was submitted.');
				return saved;
			} else
				return save({
					...saved,
					state: 'unknown',
					message:
						'Infrastructure submission cannot be confirmed. Inspect the named Azure deployment; do not reinstall or initialize again.'
				});
		}
		const properties = azureObject(deployment.properties);
		if (missingInitialDeployment && !retryFailedStep) return saved;
		if (
			retryFailedStep &&
			(saved.state !== 'failed' ||
				!['infrastructure', 'initialization', 'application'].includes(saved.step))
		)
			throw new Error('Only a confirmed failed installation step can be deliberately retried.');
		if (retryFailedStep && (saved.step === 'infrastructure' || saved.step === 'application')) {
			const input = request(saved.request as ProvisioningRequest);
			if (
				saved.ref.kind !== 'azure-container-apps' ||
				saved.ref.resourceId.toLowerCase() !==
					azureInstallNames(connection, input).app.toLowerCase()
			)
				throw new Error('The recorded installation request does not match this target.');
			let native = saved.step === 'infrastructure' ? properties : undefined;
			let missingAppDeployment = false;
			if (!native) {
				try {
					native = azureObject((await sdk.deployment(`${reference}-app`)).properties);
				} catch (error) {
					if (
						saved.initialRejected &&
						error &&
						typeof error === 'object' &&
						'statusCode' in error &&
						error.statusCode === 404
					) {
						native = { provisioningState: 'Failed' };
						missingAppDeployment = true;
					} else
						throw new Error('Azure deployment inspection is unavailable. No retry was submitted.');
				}
			}
			if (!['Failed', 'Canceled'].includes(String(native.provisioningState)))
				throw new Error('Azure does not confirm this step failed. No deployment was replayed.');
			if (missingInitialDeployment) await preview(input);
			if (missingAppDeployment && (await exists(azureInstallNames(connection, input).app)))
				throw new Error(
					'An app appeared before retry. Open it for management; the install template was not applied.'
				);
			signal?.throwIfAborted();
			saved = await submit(saved, input);
			if (saved.state !== 'submitted') return saved;
			return advance(saved, signal);
		}
		if (properties.provisioningState !== 'Succeeded')
			return save({
				...saved,
				state: ['Failed', 'Canceled'].includes(String(properties.provisioningState))
					? 'failed'
					: 'in-progress',
				step: 'infrastructure',
				message: `Azure deployment ${reference}: ${String(properties.provisioningState)}. No application writers have been started.`
			});
		const input = request(
				saved.request ??
					(azureObject(azureObject(properties.outputs).request).value as ProvisioningRequest)
			),
			names = azureInstallNames(connection, input);
		if (
			saved.ref.kind !== 'azure-container-apps' ||
			saved.ref.resourceId.toLowerCase() !== names.app.toLowerCase()
		)
			throw new Error('The deployment continuation does not match this selected instance.');
		if (retryFailedStep && saved.step === 'initialization') {
			const executions = await sdk.jobExecutions(names.job);
			if (
				!executions.length ||
				executions.some((item) => !item.name || !['Failed', 'Canceled'].includes(item.status ?? ''))
			)
				throw new Error(
					'Native executions do not confirm failure. Inspect existing executions; no retry was submitted.'
				);
			saved = {
				...saved,
				step: 'infrastructure',
				previousInitializationExecutions: executions.map((item) => item.name!)
			};
		}
		if (saved.step === 'infrastructure') {
			signal?.throwIfAborted();
			// Record intent before sending. A lost start response is reconciled from executions, never replayed.
			saved = save({ ...saved, state: 'submitted', step: 'initialization' });
			try {
				await sdk.startJob(names.job).pollUntilDone({ abortSignal: AbortSignal.timeout(120_000) });
			} catch (error) {
				const failure = azureFailure(error);
				return save({
					...saved,
					state: failure.definite ? 'failed' : 'unknown',
					message: failure.definite
						? `Azure refused to start initialization (${failure.cause}). Correct the sign-in, permission or request problem; resume inspects the existing job executions without starting another.`
						: `Initialization submission is unconfirmed (${failure.cause}). Resume inspects the existing job executions without starting another.`
				});
			}
		}
		if (saved.step === 'initialization') {
			const deadline = Date.now() + (timing.executionWaitMs ?? 20 * 60_000);
			let executions: Awaited<ReturnType<AzureManagement['jobExecutions']>>;
			try {
				do {
					executions = (await sdk.jobExecutions(names.job)).filter(
						(item) => !saved.previousInitializationExecutions?.includes(item.name ?? '')
					);
					if (
						executions.length > 1 ||
						['Succeeded', 'Failed', 'Canceled'].includes(executions[0]?.status ?? '')
					)
						break;
					await delay(
						Math.min(timing.pollIntervalMs ?? 3000, Math.max(0, deadline - Date.now())),
						undefined,
						{ signal }
					);
				} while (Date.now() < deadline);
			} catch (error) {
				const failure = azureFailure(error);
				return save({
					...saved,
					state: failure.definite ? 'failed' : 'unknown',
					message: failure.definite
						? `Azure refused to show initialization executions (${failure.cause}). Correct the sign-in or permission problem; resume inspects the existing execution and does not start another.`
						: `Initialization observation ended (${failure.cause}). Resume inspects the existing execution; it does not start another.`
				});
			}
			if (executions.length !== 1)
				return save({
					...saved,
					state: 'unknown',
					message:
						'Expected one new initialization execution. Inspect the native job; initialization is never replayed automatically.'
				});
			const status = executions[0]?.status;
			if (status !== 'Succeeded')
				return save({
					...saved,
					state: status === 'Failed' || status === 'Canceled' ? 'failed' : 'in-progress',
					message: `Recovery initialization is ${status ?? 'unknown'}. Failed jobs are retained for diagnostics; correct identity/mount access before explicit Retry failed step. ARM role assignment completion does not prove Blob permissions have propagated.`
				});
			if (await exists(names.app))
				return save({
					...saved,
					state: 'unknown',
					message:
						'An app appeared before fresh deployment. Open it for management; the install template was not applied.'
				});
			saved = save({ ...saved, state: 'submitted', step: 'application' });
			saved = await submit(saved, input);
			if (saved.state !== 'submitted') return saved;
		}
		if (saved.step === 'application') {
			let deployed: Record<string, unknown>;
			try {
				deployed = await sdk.deployment(`${reference}-app`);
			} catch (error) {
				if (saved.initialRejected && saved.state === 'failed') return saved;
				const failure = azureFailure(error);
				return save({
					...saved,
					state: failure.definite ? 'failed' : 'unknown',
					message: failure.definite
						? `Azure refused to show the application deployment (${failure.cause}). Correct the sign-in or permission problem, then inspect the named Azure deployment before further action.`
						: `Application submission is unconfirmed (${failure.cause}). Inspect the named Azure deployment before further action.`
				});
			}
			const status = azureObject(deployed.properties).provisioningState;
			if (status !== 'Succeeded')
				return save({
					...saved,
					state: status === 'Failed' || status === 'Canceled' ? 'failed' : 'in-progress',
					message: `Application deployment is ${String(status)}.`
				});
			// This exact generated job was shown in preview. Data/identity/infrastructure are retained.
			try {
				await sdk.deleteJob(names.job).pollUntilDone({ abortSignal: AbortSignal.timeout(120_000) });
			} catch (error) {
				return save({
					...saved,
					state: 'completed',
					step: 'deployed',
					message: `Assistant deployed. Temporary job ${names.job} remains (${azureFailure(error).cause}); review its cleanup in Azure. Connect explicitly to verify native readiness.`
				});
			}
			return save({
				...saved,
				state: 'completed',
				step: 'deployed',
				message:
					'Assistant deployed. Connect explicitly for native account setup and readiness; deployment success does not prove provider or worker sign-in.'
			});
		}
		return saved;
	}
	return {
		options: supportedOperation(async () => {
			const [group, environments, storage] = await Promise.all([
				client.json(['group', 'show', ...scope, '--query', '{location:location}']),
				client.json([
					'containerapp',
					'env',
					'list',
					...scope,
					'--query',
					'[].{value:name,label:name}'
				]),
				client.json([
					'storage',
					'account',
					'list',
					...scope,
					'--query',
					"[?kind=='StorageV2'].{value:name,label:name}"
				])
			]);
			function choices(value: unknown) {
				if (!Array.isArray(value)) throw new Error('Azure choices are unavailable.');
				return value.map((entry) => {
					const item = azureObject(entry);
					return { value: String(item.value), label: String(item.label) };
				});
			}
			return {
				kind: 'azure-container-apps',
				location: String(azureObject(group).location),
				image: AZURE_ASSISTANT_IMAGE,
				timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
				environments: choices(environments),
				storageAccounts: choices(storage),
				continuations: store.installations(connection.id)
			};
		}),
		preview: supportedOperation(preview),
		install: supportedOperation(async (value, context) => {
			if (!context.confirmed)
				throw new Error('Confirm the previewed Azure resources and charges before installation.');
			context.signal?.throwIfAborted();
			const input = request(value);
			input.image ??= AZURE_ASSISTANT_IMAGE;
			const pending = store
				.installations(connection.id)
				.find(
					(item) =>
						item.ref.kind === 'azure-container-apps' &&
						instanceKey(item.ref) === instanceKey(ref(input))
				);
			if (pending) return pending;
			await preview(input);
			const reference = `fhold-${input.name}-${randomBytes(4).toString('hex')}`;
			const result: ProvisioningResult = {
				ref: ref(input),
				reference,
				state: 'submitted',
				step: 'infrastructure',
				request: input
			};
			save(result);
			const submitted = await submit(result, input);
			if (submitted.state !== 'submitted') return submitted;
			return advance(submitted, context.signal);
		}),
		resume: supportedOperation(async ({ reference, retryFailedStep }, context) => {
			if (!context.confirmed) throw new Error('Confirm continuation of this installation.');
			const saved = store.installations(connection.id).find((item) => item.reference === reference);
			if (!saved) throw new Error('Choose this connection’s recorded installation continuation.');
			return advance(saved, context.signal, retryFailedStep);
		})
	};
}
