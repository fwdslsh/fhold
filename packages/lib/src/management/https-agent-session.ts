import {
	createHttpsNativeAgentService,
	httpsNativeAgentAccess,
	type NativeAgentService
} from '../control-plane/native-agent.js';
import { createNativeManagement } from '../control-plane/native-management.js';
import type { NativePtyOptions, NativePtySession } from '../control-plane/native-pty.js';
import type { RemoteProgress } from '../control-plane/remote.js';
import type { InstanceSessionBindings } from './instance-session.js';
import { AgentServices } from './agent-services.js';
import {
	supportedOperation,
	unsupportedOperation,
	type AgentOperations,
	type RequestContext
} from './contracts.js';
import type { Operation } from './contracts.js';

type Options = {
	fetch?: typeof fetch;
	webSocket?: NativePtyOptions['webSocket'];
	resolveAccess(): Promise<{ endpoint: string; password: string }>;
	readinessTimeoutMs?: number;
	recoveryEnvironment?(): Promise<Record<string, string>>;
};
/** Native HTTP capabilities using the deployment's own password, read on first use. */
export function httpsAgentBindings(options: Options): Pick<
	InstanceSessionBindings,
	'agent' | 'close' | 'busy'
> & {
	recoveryStatus: Operation<void, Record<string, unknown>>;
	recoveryInspect: Operation<void, string>;
} {
	const lifetime = new AbortController();
	let opened:
		| { service: NativeAgentService; management: ReturnType<typeof createNativeManagement> }
		| undefined;
	const services = new AgentServices({
		bind: async (context) => (await connect(context)).management.settings
	});
	let remote:
		| {
				session?: NativePtySession;
				startup?: AbortController;
				progress: RemoteProgress;
		  }
		| undefined;
	async function connect(context: RequestContext) {
		lifetime.signal.throwIfAborted();
		if (!opened) {
			const access = await options.resolveAccess();
			lifetime.signal.throwIfAborted();
			const http = { fetch: options.fetch, signal: lifetime.signal };
			const service = createHttpsNativeAgentService({ ...access, ...http });
			opened ??= {
				service,
				management: createNativeManagement(httpsNativeAgentAccess(access), service, {
					...http,
					webSocket: options.webSocket
				})
			};
		}
		// An idle app scales to zero; the first request wakes it.
		await opened.service.waitForReady({
			timeoutMs: options.readinessTimeoutMs ?? 300_000,
			signal: context.signal
		});
		return opened;
	}
	const agent: Partial<AgentOperations> = {
		browserLink: supportedOperation(async (_input, context) =>
			(await connect(context)).service.browserLink({ signal: context.signal })
		),
		providers: supportedOperation((_input, context) => services.providers(context)),
		modelInventory: supportedOperation(
			async (_input, context) => (await services.providers(context)).providers
		),
		setKey: supportedOperation((input, context) => services.setKey(input, context)),
		removeProvider: supportedOperation((input, context) => services.remove(input, context)),
		oauthStart: supportedOperation((input, context) => services.oauthStart(input, context)),
		oauthFinish: supportedOperation((input, context) => services.oauthFinish(input, context)),
		readiness: supportedOperation((input, context) => services.readiness(input, context)),
		selectModel: supportedOperation((input, context) => services.use(input, context)),
		saveEndpoint: supportedOperation((input, context) => services.endpoint(input, context)),
		discoverModels: supportedOperation((input, context) => services.models(input, context)),
		remote: supportedOperation(async (input, context) => {
			if (!['claude', 'codex'].includes(input.tool)) throw new Error('Choose claude or codex.');
			if (input.action === 'disable')
				throw new Error(
					'Change native worker startup in deployment settings and apply it explicitly. Cancelling sign-in never changes startup intent.'
				);
			if (input.action === 'connection') {
				const selected = (await connect(context)).management;
				const settings = await selected.remoteSettings();
				if (!settings[input.tool])
					throw new Error('Enable the worker in deployment settings first.');
				return {
					tool: input.tool,
					stage: 'connection',
					connection: await selected.remoteConnection(input.tool),
					output: '',
					running: false,
					enabled: true
				};
			}
			if (input.action !== 'enable') {
				if (!remote || remote.progress.tool !== input.tool)
					throw new Error('Start native setup for this worker first.');
				if (input.action === 'cancel') {
					remote.startup?.abort();
					await remote.session?.cancel();
				} else if (input.action === 'input') {
					if (
						input.input === undefined ||
						input.input.length > 2_048 ||
						[...input.input].some((character) => {
							const code = character.charCodeAt(0);
							return code < 32 || code === 127;
						})
					)
						throw new Error('Enter a single native setup response.');
					remote.session?.input(JSON.stringify({ input: input.input }) + '\n');
				}
				return { ...remote.progress };
			}
			if (input.trusted !== true)
				throw new Error('Confirm trusted native access; it bypasses Guardian.');
			if (remote?.progress.running)
				throw new Error('Finish or cancel the existing native setup first.');
			const selected = (await connect(context)).management;
			const settings = await selected.remoteSettings();
			const sandbox = input.sandbox ?? settings.sandbox;
			if (!['read-only', 'workspace-write', 'danger-full-access'].includes(sandbox))
				throw new Error('Choose a supported native Codex isolation mode.');
			if (input.tool === 'codex' && sandbox !== settings.sandbox)
				throw new Error(
					'Save and apply the chosen native isolation mode in deployment settings before sign-in.'
				);
			const startup = new AbortController();
			const current: {
				progress: RemoteProgress;
				session?: NativePtySession;
				startup?: AbortController;
			} = {
				progress: {
					tool: input.tool,
					stage: 'starting',
					output: '',
					running: true,
					enabled: settings[input.tool]
				} as RemoteProgress,
				startup
			};
			remote = current;
			let buffer = '',
				ready = false;
			try {
				current.session = await selected.remoteSetup(
					input.tool,
					sandbox,
					(text) => {
						buffer += text;
						while (buffer.includes('\n')) {
							const end = buffer.indexOf('\n'),
								line = buffer.slice(0, end).trim();
							buffer = buffer.slice(end + 1);
							if (!line) continue;
							try {
								const item = JSON.parse(line) as Record<string, unknown>;
								if (typeof item.stage === 'string') current.progress.stage = item.stage;
								if (typeof item.output === 'string')
									current.progress.output = (
										item.replace === true ? item.output : current.progress.output + item.output
									).slice(-65_536);
								if (typeof item.error === 'string') current.progress.error = item.error;
								if (item.ready === true) ready = true;
							} catch {
								current.progress.error = 'Native setup output was invalid; setup was interrupted.';
								void current.session?.cancel();
							}
						}
					},
					{
						signal: AbortSignal.any(
							[context.signal, startup.signal].filter(
								(value): value is AbortSignal => value instanceof AbortSignal
							)
						)
					}
				);
				current.startup = undefined;
				void current.session.done
					.then(({ exitCode }) => {
						current.progress.running = false;
						current.progress.stage =
							exitCode === 0 && ready && !current.progress.error ? 'complete' : 'failed';
						if (current.progress.stage === 'failed')
							current.progress.error ??=
								'Native setup did not complete. Review its output; startup settings were preserved.';
					})
					.catch(() => {
						current.progress.running = false;
						current.progress.stage = 'interrupted';
						current.progress.error =
							'Native setup disconnected or was cancelled. Input was not replayed and deployment settings were preserved.';
					});
			} catch (error) {
				current.progress.running = false;
				throw error;
			}
			return { ...current.progress };
		}),
		codexRecall: unsupportedOperation(
			'Native hook inspection requires a qualified runtime command session.'
		)
	};
	return {
		agent,
		recoveryStatus: supportedOperation(async (_input, context) =>
			(await connect(context)).management.recoveryStatus()
		),
		recoveryInspect: options.recoveryEnvironment
			? supportedOperation(async (_input, context) =>
					(await connect(context)).management.recoveryInspect(await options.recoveryEnvironment!())
				)
			: unsupportedOperation(
					'Native coverage inspection requires the selected deployment’s recovery configuration.'
				),
		busy: () => remote?.progress.running === true,
		async close() {
			services.close();
			lifetime.abort(new Error('This instance session is closed. Open the instance again.'));
		}
	};
}
