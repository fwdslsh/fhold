import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { buildComposeCliArgs, buildComposeOptions } from './compose.js';
import { composeProcessEnvironment, runDocker } from './docker.js';
import { asRecord as record, createFholdState, writeFileAtomic } from './foundation.js';
import { withStackLock } from './lock.js';
import {
	localNativeAgent,
	type ProviderSummary,
	type NativeAgentRequestOptions
} from './opencode.js';
import {
	editNativePreferenceJsonc,
	readNativePreferences,
	type NativeSettingsWriteResult
} from './provider-files.js';
import type { NativeAgentService } from './native-agent.js';

/** Agent-owned settings, independent of a Docker home or a hosting provider. */
export type NativeProviderSettingsPort = {
	agent: NativeAgentService;
	readPreferences(): Promise<Record<string, unknown>>;
	readPolicy(): Promise<Record<string, unknown>>;
	writePreferences(patch: Record<string, unknown>): Promise<NativeSettingsWriteResult>;
	withLock<T>(run: () => Promise<T>): Promise<T>;
	discoverModels(input: { url: string; key?: string }): Promise<string[]>;
};
type SettingsTarget = string | NativeProviderSettingsPort;

/** A Docker home's native preferences, stack lock and container network, over the given route. */
export function localProviderSettings(
	home: string,
	agent: NativeAgentService
): NativeProviderSettingsPort {
	return {
		agent,
		readPreferences: async () => readNativePreferences(home).value,
		readPolicy: async () => readNativePreferences(home, POLICY_FILE).value,
		async writePreferences(patch) {
			// v2 watches native preferences; its shell-only PATCH is not a generic settings API.
			const saved = readNativePreferences(home);
			const text = editNativePreferenceJsonc(saved.text, patch);
			// Like the remote path: refuse a concurrent change and keep the operator's file mode.
			if (readNativePreferences(home).text !== saved.text)
				throw new Error('Native preferences changed. Refresh before saving.');
			writeFileAtomic(saved.path, text, (lstatSync(saved.path, { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777);
			return { saved: true, effective: 'unconfirmed' };
		},
		withLock: (run) => withStackLock(join(home, 'data'), run),
		discoverModels: (input) => discoverLocalModels(home, input)
	};
}
/** A home path uses its configured loopback route. */
function port(target: SettingsTarget): NativeProviderSettingsPort {
	return typeof target === 'string'
		? localProviderSettings(target, localNativeAgent(target))
		: target;
}

export type ProviderSettings = {
	providers: ProviderSummary[];
	currentModel?: { provider: string; model: string };
	configurationIssue?: string;
	inventoryUnavailable?: boolean;
	write?: NativeSettingsWriteResult & { credential?: 'saved' | 'unconfirmed' };
};
export type ProviderEndpointInput = {
	provider: string;
	name: string;
	url: string;
	model?: string;
	key?: string;
};
type Options = NativeAgentRequestOptions;
type ConfigFile = { value: Record<string, unknown> };
const POLICY_FILE = 'system/assistant/opencode.json';

function id(value: string): string {
	if (
		!/^[A-Za-z0-9._-]{1,128}$/.test(value) ||
		['__proto__', 'constructor', 'prototype'].includes(value)
	)
		throw new Error('Invalid AI service identifier.');
	return value;
}
function modelId(value: string): string {
	if (
		!value ||
		value.length > 512 ||
		invalidCharacters(value) ||
		['__proto__', 'constructor', 'prototype'].includes(value)
	)
		throw new Error('Enter a valid model ID.');
	return value;
}
function invalidCharacters(value: string, spaces = false): boolean {
	return [...value].some(
		(character) =>
			character.charCodeAt(0) < (spaces ? 33 : 32) ||
			character.charCodeAt(0) === 127 ||
			'{}'.includes(character)
	);
}
function safeFailureReason(error: unknown): string {
	const message = error instanceof Error ? error.message : 'The agent returned an unknown error.';
	return message
		.replace(/(authorization|api[_ -]?key|token|password)\s*[:=]\s*\S+/gi, '$1: [redacted]')
		.replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
		.slice(0, 500);
}
function endpointUrl(value: string): string {
	if (value.length > 4_096 || invalidCharacters(value, true))
		throw new Error('Enter a valid server URL.');
	const url = new URL(value);
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		throw new Error('Use an HTTP or HTTPS server URL without credentials, query or fragment.');
	return url.href.replace(/\/+$/, '');
}
async function configurations(
	home: NativeProviderSettingsPort
): Promise<{ users: ConfigFile[]; policy: ConfigFile }> {
	const [value, policy] = await Promise.all([home.readPreferences(), home.readPolicy()]);
	return { users: [{ value }], policy: { value: policy } };
}
function definition(file: ConfigFile, provider: string): Record<string, unknown> | undefined {
	return (
		record(record(file.value.providers)?.[provider]) ??
		record(record(file.value.provider)?.[provider])
	);
}
function editableEndpoint(value: Record<string, unknown> | undefined, managed: boolean): boolean {
	const options = record(value?.settings) ?? record(value?.options);
	return (
		Boolean(value) &&
		!managed &&
		(!value?.package || value.package === '@opencode/ai/providers/openai-compatible') &&
		(!value?.npm || value.npm === '@ai-sdk/openai-compatible') &&
		!Object.hasOwn(options ?? {}, 'apiKey') &&
		typeof options?.baseURL === 'string' &&
		!/[{}]/.test(options.baseURL)
	);
}

/** Saved sign-ins, resolved native model and operator config; never a connection test. */
export async function listProviderSettings(
	target: SettingsTarget,
	options: Options = {}
): Promise<ProviderSettings> {
	const home = port(target);
	const [providers, resolved] = await Promise.all([
		home.agent.listProviders(options),
		home.agent.readConfig(options)
	]);
	const disabled = new Map(providerPolicies(resolved).map((rule) => [rule.resource, rule.effect]));
	let configurationIssue: string | undefined;
	try {
		const { users, policy } = await configurations(home);
		for (const file of [...users, policy]) {
			for (const [provider, raw] of Object.entries({
				...record(file.value.provider),
				...record(file.value.providers)
			})) {
				const value = record(raw);
				if (!value) continue;
				try {
					id(provider);
				} catch {
					continue;
				}
				let summary = providers.find((item) => item.id === provider);
				if (!summary) {
					summary = {
						id: provider,
						name: provider,
						source: 'config',
						modelCount: 0,
						models: [],
						configured: true,
						connected: false,
						authenticated: false,
						authMethods: []
					};
					providers.push(summary);
				}
				summary.configured = true;
				const baseURL = (record(value.settings) ?? record(value.options))?.baseURL;
				if (typeof baseURL !== 'string' || /[{}]/.test(baseURL)) continue;
				// Never return inline credential fields or URLs with embedded secrets.
				try {
					endpointUrl(baseURL);
				} catch {
					continue;
				}
				summary.endpoint = {
					url: baseURL,
					name: typeof value.name === 'string' ? value.name : summary.name,
					models: Object.keys(record(value.models) ?? {}),
					editable: editableEndpoint(
						value,
						file === policy || Boolean(definition(policy, provider))
					)
				};
			}
		}
	} catch (error) {
		configurationIssue = error instanceof Error ? error.message : 'Cannot read saved AI settings.';
	}
	for (const provider of providers) {
		provider.disabled = disabled.get(provider.id) === 'deny';
		if (provider.disabled) {
			provider.connected = false;
			provider.models = [];
			provider.modelCount = 0;
		}
	}
	const model = record(resolved.model);
	const selection =
		typeof resolved.model === 'string'
			? resolved.model
			: typeof model?.providerID === 'string' && typeof model.model === 'string'
				? `${model.providerID}/${model.model}`
				: '';
	const separator = selection.indexOf('/');
	return {
		providers: providers.sort((left, right) => left.name.localeCompare(right.name)),
		...(separator > 0 && separator < selection.length - 1
			? {
					currentModel: {
						provider: selection.slice(0, separator),
						model: selection.slice(separator + 1)
					}
				}
			: {}),
		...(configurationIssue ? { configurationIssue } : {})
	};
}

function providerPolicies(
	config: Record<string, unknown>
): Array<{ action: string; resource: string; effect: 'allow' | 'deny' }> {
	const policies = config.policies ?? record(config.experimental)?.policies;
	return Array.isArray(policies)
		? policies.flatMap((item) => {
				const rule = record(item);
				return rule?.action === 'provider.use' &&
					typeof rule.resource === 'string' &&
					(rule.effect === 'deny' || rule.effect === 'allow')
					? [{ action: rule.action, resource: rule.resource, effect: rule.effect }]
					: [];
			})
		: [];
}
function activation(
	config: Record<string, unknown>,
	provider: string,
	enabled: boolean
): Record<string, unknown> {
	// New preferences use the promoted native field. Preserve existing files'
	// still-supported experimental form instead of rewriting unrelated settings.
	const legacy =
		!Object.hasOwn(config, 'policies') && Array.isArray(record(config.experimental)?.policies);
	const policies = legacy ? record(config.experimental)?.policies : config.policies;
	const remaining = Array.isArray(policies)
		? policies.filter((item) => {
				const rule = record(item);
				return rule?.action !== 'provider.use' || rule.resource !== provider;
			})
		: [];
	const next = [
		...remaining,
		{ action: 'provider.use', resource: provider, effect: enabled ? 'allow' : 'deny' }
	];
	return legacy ? { experimental: { policies: next } } : { policies: next };
}
async function applyConfigChange(
	home: NativeProviderSettingsPort,
	patch: Record<string, unknown>,
	options: Options,
	matches: (value: Record<string, unknown>) => boolean
): Promise<NativeSettingsWriteResult> {
	await home.writePreferences(patch);
	// Native watchers apply the file asynchronously. Read back normalization;
	// no reload API or process restart is involved. Slow hosts can take several
	// seconds; a confirmed change returns as soon as it is observed.
	const deadline = Date.now() + Math.min(15_000, options.timeoutMs ?? 15_000);
	let lastFailure: string | undefined;
	do {
		try {
			const effective = await home.agent.readConfig(options);
			lastFailure = undefined;
			if (matches(effective)) return { saved: true, effective: 'verified' };
		} catch (error) {
			options.signal?.throwIfAborted();
			lastFailure = safeFailureReason(error);
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	} while (Date.now() < deadline);
	return {
		saved: true,
		effective: 'unconfirmed',
		detail:
			'Preferences were saved, but their effective settings could not be confirmed. Check the agent and higher-priority managed configuration before testing or using this model.' +
			(lastFailure ? ` Native API: ${lastFailure}` : '')
	};
}

async function settingsAfterWrite(
	home: NativeProviderSettingsPort,
	options: Options,
	write: NonNullable<ProviderSettings['write']>
): Promise<ProviderSettings> {
	try {
		return { ...(await listProviderSettings(home, options)), write };
	} catch (error) {
		options.signal?.throwIfAborted();
		return {
			providers: [],
			inventoryUnavailable: true,
			configurationIssue: `Preferences were saved, but the current AI account inventory could not be read: ${safeFailureReason(error)}`,
			write
		};
	}
}

/** Edit watched native user preferences, never managed policy. */
export async function saveProviderEndpoint(
	target: SettingsTarget,
	input: ProviderEndpointInput,
	options: Options = {}
): Promise<ProviderSettings> {
	const home = port(target);
	const provider = id(input.provider);
	const model = input.model === undefined ? undefined : modelId(input.model);
	const url = endpointUrl(input.url);
	if (!input.name.trim() || input.name.length > 128 || invalidCharacters(input.name))
		throw new Error('Enter a service name of up to 128 characters.');
	if (
		input.key !== undefined &&
		(!input.key || input.key.length > 16_384 || /[\r\n]/.test(input.key))
	)
		throw new Error('Enter a valid one-line API key, or leave it blank.');
	return home.withLock(async () => {
		const { users, policy } = await configurations(home);
		if (definition(policy, provider))
			throw new Error(
				'This service is controlled by release-managed system/assistant/opencode.json. For a deliberate policy override, supply an operator-owned native settings mount through config/stack/custom.compose.yml; maintain it separately from release updates.'
			);
		const existing = [...users].reverse().find((file) => definition(file, provider));
		if (!existing && !model) throw new Error('Choose a model for the new connection.');
		const native = (await home.agent.listProviders(options)).find((item) => item.id === provider);
		if (
			(native && !existing) ||
			(existing && !editableEndpoint(definition(existing, provider), false))
		)
			throw new Error(
				'Choose a new service identifier. This existing native or advanced service cannot be replaced by an endpoint form.'
			);
		const global = await home.readPreferences();
		const effective = await home.agent.readConfig(options);
		const previous = model
			? record(record(record(effective.providers)?.[provider])?.models)?.[model]
			: undefined;
		const patch = {
			providers: {
				[provider]: {
					name: input.name.trim(),
					package: '@opencode/ai/providers/openai-compatible',
					settings: { baseURL: url },
					...(model
						? {
								models: {
									[model]: record(previous) ?? {
										name: model,
										capabilities: { tools: true, input: ['text'], output: ['text'] }
									}
								}
							}
						: {})
				}
			},
			...activation(global, provider, true)
		};
		const write: NonNullable<ProviderSettings['write']> = await applyConfigChange(
			home,
			patch,
			options,
			(value) => {
				const effective = record(record(value.providers)?.[provider]);
				return (
					record(effective?.settings)?.baseURL === url &&
					(!model || Boolean(record(effective?.models)?.[model])) &&
					providerPolicies(value)
						.slice()
						.reverse()
						.find((rule) => rule.resource === provider)?.effect !== 'deny'
				);
			}
		);
		if (input.key !== undefined) {
			write.credential = 'unconfirmed';
			if (write.effective === 'verified') {
				try {
					await home.agent.setProviderApiKey(provider, input.key, options);
					write.credential = 'saved';
				} catch (error) {
					options.signal?.throwIfAborted();
					write.detail = `The endpoint preferences were saved, but its sign-in could not be confirmed: ${safeFailureReason(error)}`;
				}
			} else {
				write.detail =
					'The endpoint preferences were saved, but the endpoint is not effective yet. Its API key was not submitted; sign in after the endpoint is available.';
			}
		}
		return settingsAfterWrite(home, options, write);
	});
}

export async function useProviderModel(
	target: SettingsTarget,
	providerId: string,
	selectedModel: string,
	options: Options = {}
): Promise<ProviderSettings> {
	const home = port(target);
	const provider = id(providerId);
	const model = modelId(selectedModel);
	return home.withLock(async () => {
		const native = (await home.agent.listProviders(options)).find((item) => item.id === provider);
		if (!native?.models?.some((item) => item.id === model))
			throw new Error('Choose an available model that supports text and agent tools.');
		const { policy } = await configurations(home);
		const selection = `${provider}/${model}`;
		const managedModel = record(policy.value.model);
		if (
			policy.value.model !== undefined &&
			policy.value.model !== selection &&
			!(managedModel?.providerID === provider && managedModel.model === model)
		)
			throw new Error(
				'The default model is controlled by release-managed system/assistant/opencode.json. For a deliberate policy override, supply an operator-owned native settings mount through config/stack/custom.compose.yml; maintain it separately from release updates.'
			);
		const write = await applyConfigChange(
			home,
			{ model: selection },
			options,
			(value) =>
				value.model === selection ||
				(record(value.model)?.providerID === provider && record(value.model)?.model === model)
		);
		return settingsAfterWrite(home, options, write);
	});
}

export async function removeProviderSetup(
	target: SettingsTarget,
	providerId: string,
	options: Options & { endpoint?: boolean } = {}
): Promise<ProviderSettings> {
	const home = port(target);
	const provider = id(providerId);
	return home.withLock(async () => {
		const settings = await listProviderSettings(home, options);
		if (settings.currentModel?.provider === provider)
			throw new Error('Choose another model for your agent before removing this setup.');
		let write: NativeSettingsWriteResult | undefined;
		if (options.endpoint) {
			const { users, policy } = await configurations(home);
			if (definition(policy, provider))
				throw new Error(
					'This endpoint is controlled by release-managed system/assistant/opencode.json. For a deliberate policy override, supply an operator-owned native settings mount through config/stack/custom.compose.yml; maintain it separately from release updates.'
				);
			const files = users.filter((file) => definition(file, provider));
			if (
				!files.length ||
				files.some((file) => !editableEndpoint(definition(file, provider), false))
			)
				throw new Error('This advanced endpoint cannot be disabled by the simple service form.');
			const global = await home.readPreferences();
			write = await applyConfigChange(
				home,
				activation(global, provider, false),
				options,
				(value) =>
					providerPolicies(value)
						.slice()
						.reverse()
						.find((rule) => rule.resource === provider)?.effect === 'deny'
			);
		}
		if (!options.endpoint) await home.agent.removeProviderAuth(provider, options);
		return write ? settingsAfterWrite(home, options, write) : listProviderSettings(home, options);
	});
}

// Run model discovery in the same network namespace as inference. This is an
// ordinary one-shot Node request, not a installed runtime script or new service.
export const DISCOVER_MODELS = `import { readFileSync } from 'node:fs';
const {url,key}=JSON.parse(readFileSync(0,'utf8'));
try {
 const response=await fetch(url+'/models',{headers:key?{authorization:'Bearer '+key}:{},signal:AbortSignal.timeout(8000),redirect:'error'});
 if(!response.ok){console.log(JSON.stringify({error:'Server returned HTTP '+response.status+'. Check its URL and API key.'}));process.exit(1);}
 const reader=response.body.getReader();let size=0;const chunks=[];
 for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>1048576){await reader.cancel();throw new Error('Response too large');}chunks.push(Buffer.from(value));}
 const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 const models=Array.isArray(body.data)?body.data.flatMap(item=>typeof item.id==='string'&&item.id.length>0&&item.id.length<=512&&!/[\\x00-\\x1f\\x7f{}]/.test(item.id)?[item.id]:[]).slice(0,1000):[];
 console.log(JSON.stringify({models:[...new Set(models)].sort()}));
} catch { console.log(JSON.stringify({error:'The agent could not read models from this server. Check its address, network access and OpenAI-compatible /models API, or enter a model ID manually.'}));process.exit(1); }`;

export async function discoverProviderModels(
	home: SettingsTarget,
	input: { url: string; key?: string },
	options: { run?: typeof runDocker } = {}
): Promise<string[]> {
	const url = endpointUrl(input.url);
	if (input.key !== undefined && (input.key.length > 16_384 || /[\r\n]/.test(input.key)))
		throw new Error('Invalid API key.');
	const request = { url, ...(input.key ? { key: input.key } : {}) };
	return typeof home === 'string'
		? discoverLocalModels(home, request, options.run)
		: home.discoverModels(request);
}

async function discoverLocalModels(
	home: string,
	request: { url: string; key?: string },
	run: typeof runDocker = runDocker
): Promise<string[]> {
	const state = createFholdState(home);
	const result = await run(
		[
			'compose',
			...buildComposeCliArgs(state),
			'exec',
			'-T',
			'assistant',
			'node',
			'--input-type=module',
			'-e',
			DISCOVER_MODELS
		],
		{
			timeoutMs: 12_000,
			maxOutputBytes: 1024 * 1024,
			env: composeProcessEnvironment(buildComposeOptions(state).envFiles),
			input: JSON.stringify(request)
		}
	);
	let value: Record<string, unknown> | undefined;
	try {
		value = record(JSON.parse(result.stdout) as unknown);
	} catch {
		/* never expose raw server or command output */
	}
	if (!result.ok || !Array.isArray(value?.models))
		throw new Error(
			typeof value?.error === 'string'
				? value.error
				: 'Model discovery could not run. Start the agent and check that the server is reachable from its container.'
		);
	return value.models.filter((item): item is string => typeof item === 'string').map(modelId);
}
