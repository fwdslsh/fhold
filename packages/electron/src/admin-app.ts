import {
	ensureDockerReady,
	hostingProvider,
	hostingConnectionSetup,
	openInstanceSession,
	LOCAL_CONNECTION,
	parseHostingConnection,
	connectionEndpoint,
	checkHostingConnection,
	invokeOperation as invoke,
	parseOperationInput as parseInput,
	parseRequestContext as confirmationContext,
	parseProvisioningRequest,
	type ComposedInstanceSession,
	type Operation,
	type OperationInputName
} from '@fhold/lib';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { AdminInstances } from './admin-instances.js';
import electronUpdater from 'electron-updater';
import { AdminSettingsStore } from './admin-settings.js';
import { AdminUpdates } from './admin-updates.js';
import { AdminDesktop } from './admin-desktop.js';
import { AdminKnowledge } from './admin-knowledge.js';
import { pendingChangeSummary } from './admin-pending-summary.js';

import {
	ADMIN_CHANNELS,
	ADMIN_OPERATIONS,
	type AdminOperation,
	type AdminSnapshot,
	type StackAction
} from './admin-types.js';
import {
	confirmedAdminAction,
	interruptionPrompt,
	externalAdminUrl,
	isAdminPageUrl
} from './admin-domain.js';

const adminDirectory = fileURLToPath(new URL('../admin', import.meta.url));
const adminIndexPath = join(adminDirectory, 'index.html');
const adminIndexUrl = pathToFileURL(adminIndexPath).href;
let instances: AdminInstances;
let updates: AdminUpdates;
let desktop: AdminDesktop;
let activeSession: { key: string; api: ComposedInstanceSession } | undefined;
let knowledge:
	| { owner: BrowserWindow; url: string; secret: string; browser: AdminKnowledge }
	| undefined;
let closingSession: Promise<void> | undefined;
// A native sign-in flow can request that Admin opens a browser after its IPC call
// has completed. Keep that callback bound to the selected session rather than the
// mutable current instance so a late event cannot escape to a newly selected host.
let managementGeneration = 0;
function session() {
	if (closingSession)
		throw new Error('The instance connection is changing. Try again when it finishes.');
	const target = instances.current();
	const key = JSON.stringify(target);
	if (activeSession?.key === key) return activeSession.api;
	const generation = managementGeneration;
	let api: ComposedInstanceSession | undefined;
	const openUrl = (url: string) => {
		if (
			managementGeneration !== generation ||
			activeSession?.key !== key ||
			activeSession?.api !== api
		)
			return;
		void shell.openExternal(externalAdminUrl(url)).catch(() => undefined);
	};
	const connection =
		target.kind === 'local'
			? LOCAL_CONNECTION
			: instances.hosting.connection(target.ref.connectionId);
	const ref =
		target.kind === 'local'
			? { kind: 'local-docker' as const, connectionId: 'local' as const, homeDir: target.homeDir }
			: target.ref;
	api = openInstanceSession(connection, ref, {
		setupName: instances.setupName,
		openUrl
	});
	activeSession = { key, api };
	return api;
}
function discardSession(changeSelection?: () => void): Promise<void> {
	if (closingSession) {
		if (changeSelection) throw new Error('The instance connection is already changing.');
		return closingSession;
	}
	managementGeneration++;
	const old = activeSession;
	activeSession = undefined;
	closingSession = Promise.resolve().then(async () => {
		try {
			knowledge?.browser.close();
			knowledge = undefined;
			await old?.api.close();
			// No status read may reopen the old target while native SSH closes.
			// Mutate the selection in this same lifetime before releasing it.
			changeSelection?.();
		} finally {
			closingSession = undefined;
		}
	});
	return closingSession;
}

function selectedConnection(id: string) {
	const target = instances.welcome().selectedInstance;
	return target?.kind === 'hosted' && target.ref.connectionId === id;
}
async function hostingInfo(id: string) {
	const provider = hostingProvider(instances.hosting.connection(id));
	// Local Docker uses the native folder picker and directory provisioning.
	// It deliberately has no remote directory-browser adapter.
	if (id === LOCAL_CONNECTION.id && provider.provisioning) {
		const options = await invoke(provider.provisioning.options, undefined);
		if (options.kind === 'directory')
			return { instancesDirectory: options.instancesDirectory, defaultHome: options.defaultHome };
	}
	const installation = provider.installation;
	if (!installation)
		throw Error(
			'This provider does not expose an instance-directory installer. Use its deployment tooling.'
		);
	return installation.info();
}

function handleAdmin(
	channel: string,
	handler: (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown
): void {
	ipcMain.handle(channel, (event, ...values: unknown[]) => {
		requireAdminSender(event);
		if (closingSession)
			throw new Error('The instance connection is changing. Try again when it finishes.');
		return instances.run(() => handler(event, ...values));
	});
}

/** Allowlisted slots that take no input; every other allowlisted name has a parser. */
const NO_INPUT_OPERATION_NAMES = [
	'host.deployment.inspect',
	'host.deployment.discard',
	'agent.providers',
	'agent.assistantPassword'
] as const satisfies readonly AdminOperation[];
// Compile-time proof that each allowlisted operation is parsed or takes no input.
type UnparsedOperation = Exclude<
	AdminOperation,
	OperationInputName | (typeof NO_INPUT_OPERATION_NAMES)[number]
>;
const everyOperationParsed: [UnparsedOperation] extends [never] ? true : UnparsedOperation = true;
void everyOperationParsed;
const NO_INPUT_OPERATIONS: ReadonlySet<string> = new Set(NO_INPUT_OPERATION_NAMES);

/** Invoke one allowlisted named operation on the selected instance session. */
function invokeAdminOperation(name: unknown, value: unknown, context: unknown): Promise<unknown> {
	if (typeof name !== 'string' || !(ADMIN_OPERATIONS as readonly string[]).includes(name))
		throw new Error('Unknown instance operation.');
	let operation: unknown = session();
	for (const key of name.split('.')) operation = (operation as Record<string, unknown>)[key];
	let input: unknown;
	if (NO_INPUT_OPERATIONS.has(name)) {
		if (value !== undefined) throw new Error(`Invalid ${name} request.`);
	} else input = parseInput(name as OperationInputName, value);
	return invoke(operation as Operation<unknown, unknown>, input, confirmationContext(context));
}

function requireSwitchable(): void {
	if (closingSession)
		throw new Error('The instance connection is changing. Try again when it finishes.');
	instances.assertIdle();
	if (activeSession?.api.busy())
		throw new Error('Finish or cancel native remote setup before switching instances.');
}

function requireAdminSender(event: IpcMainInvokeEvent): void {
	if (
		event.senderFrame !== event.sender.mainFrame ||
		!isAdminPageUrl(event.senderFrame?.url, adminIndexUrl)
	)
		throw new Error('Unauthorized admin IPC sender');
}

export async function adminSnapshot(): Promise<AdminSnapshot> {
	return session().inspect();
}
export async function runAdminAction(action: StackAction) {
	const result =
		action === 'restart'
			? await invoke(session().host.restart, undefined, { confirmed: true })
			: await invoke(session().host[action], undefined, { confirmed: true });
	const outcome =
		result.state === 'completed'
			? result.result.operation || {
					state: 'completed' as const,
					step: action,
					message: result.result.message
				}
			: result.state === 'accepted'
				? { state: 'submitted' as const, step: action, reference: result.reference }
				: { state: result.state, step: action, message: result.reason };
	return { snapshot: await adminSnapshot(), outcome };
}

export function registerAdminIpc(): void {
	instances = new AdminInstances();
	desktop = new AdminDesktop({
		platform: process.platform,
		packaged: app.isPackaged,
		appImage: process.env.APPIMAGE,
		home: app.getPath('home'),
		dataHome: process.env.XDG_DATA_HOME,
		icons: join(app.getAppPath(), 'assets/icons'),
		version: app.getVersion()
	});
	void desktop.refresh().catch((error: unknown) => {
		console.warn('[admin-desktop] Could not refresh installed menu artwork:', error);
	});
	updates = new AdminUpdates(new AdminSettingsStore(app.getPath('userData')), {
		version: app.getVersion(),
		unavailableReason: !app.isPackaged
			? 'Automatic updates are available in installed releases, not development builds.'
			: JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).fholdPreview ===
					true
				? 'Automatic updates are disabled in PR previews. Use a released Admin to receive updates.'
				: process.platform === 'linux' && !process.env.APPIMAGE
					? 'Run the AppImage to enable automatic updates, or download Admin from GitHub.'
					: process.platform !== 'linux'
						? 'Automatic updates are not yet published for Windows or macOS. Use a new native build to update Admin.'
						: undefined,
		createUpdater: () =>
			process.platform === 'win32'
				? new electronUpdater.NsisUpdater()
				: process.platform === 'darwin'
					? new electronUpdater.MacUpdater()
					: new electronUpdater.AppImageUpdater(),
		changed: (snapshot) => {
			for (const window of BrowserWindow.getAllWindows())
				if (!window.isDestroyed())
					window.webContents.send(ADMIN_CHANNELS.appUpdateChanged, snapshot);
		}
	});
	for (const [channel, operation] of [
		[ADMIN_CHANNELS.appSettings, () => updates.snapshot()],
		[ADMIN_CHANNELS.checkAppUpdate, () => updates.check()],
		[ADMIN_CHANNELS.downloadAppUpdate, () => updates.download()]
	] as const)
		ipcMain.handle(channel, (event) => {
			requireAdminSender(event);
			return operation();
		});
	ipcMain.handle(ADMIN_CHANNELS.saveAppSettings, (event, value: unknown) => {
		requireAdminSender(event);
		return updates.save(value);
	});
	ipcMain.handle(ADMIN_CHANNELS.installAppUpdate, async (event) => {
		requireAdminSender(event);
		requireSwitchable();
		const owner = BrowserWindow.fromWebContents(event.sender);
		const options = {
			type: 'question' as const,
			buttons: ['Later', 'Restart Admin'],
			defaultId: 0,
			cancelId: 0,
			message: 'Restart Admin to install its update?',
			detail:
				'Unsaved forms and unfinished sign-in steps in Admin will close. Your agents and containers keep running. No instance configuration or remote CLI is updated.'
		};
		const result = owner
			? await dialog.showMessageBox(owner, options)
			: await dialog.showMessageBox(options);
		if (result.response !== 1) return;
		await desktop.finish();
		requireSwitchable();
		updates.install();
	});
	updates.start();
	ipcMain.handle(ADMIN_CHANNELS.desktopStatus, (event) => {
		requireAdminSender(event);
		return desktop.status();
	});
	ipcMain.handle(ADMIN_CHANNELS.installDesktop, (event) => {
		requireAdminSender(event);
		if (['ready', 'installing'].includes(updates.snapshot().update.phase))
			throw Error(
				'Restart Admin to finish its downloaded update, then add it to your application menu.'
			);
		return desktop.install(async () => {
			const owner = BrowserWindow.fromWebContents(event.sender);
			const options = {
				type: 'question' as const,
				buttons: ['Cancel', 'Replace menu copy'],
				defaultId: 0,
				cancelId: 0,
				message: `Replace the menu copy with Admin ${app.getVersion()}?`,
				detail: `This replaces ${desktop.paths.appImage} with this running download. The menu copy may be newer, so this can downgrade Admin. To keep it, cancel and open Admin from your application menu. Your agents are not changed.`
			};
			const result = owner
				? await dialog.showMessageBox(owner, options)
				: await dialog.showMessageBox(options);
			return result.response === 1;
		});
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingFeatures, (event, id: string) => {
		requireAdminSender(event);
		const provider = hostingProvider(instances.hosting.connection(id));
		return {
			installation: !!provider.provisioning,
			directory: id === LOCAL_CONNECTION.id || !!provider.installation,
			emptyHint: provider.emptyHint
		};
	});
	ipcMain.handle(ADMIN_CHANNELS.provisioningOptions, (event, id: unknown) => {
		requireAdminSender(event);
		if (typeof id !== 'string') throw new Error('Choose a hosting connection.');
		return instances.runConnection(() => {
			const provisioning = hostingProvider(instances.hosting.connection(id)).provisioning;
			if (!provisioning) throw new Error('This connection does not support installation.');
			return invoke(provisioning.options, undefined);
		});
	});
	for (const action of ['preview', 'install', 'resume'] as const) {
		const channel =
			action === 'preview'
				? ADMIN_CHANNELS.provisioningPreview
				: action === 'install'
					? ADMIN_CHANNELS.provisioningInstall
					: ADMIN_CHANNELS.provisioningResume;
		ipcMain.handle(channel, (event, value: unknown) => {
			requireAdminSender(event);
			if (!value || typeof value !== 'object' || Array.isArray(value))
				throw new Error('Choose an installation request.');
			const input = value as Record<string, unknown>;
			if (typeof input.connectionId !== 'string') throw new Error('Choose a hosting connection.');
			const provisioning = hostingProvider(
				instances.hosting.connection(input.connectionId)
			).provisioning;
			if (!provisioning) throw new Error('This connection does not support installation.');
			return instances.runConnection(async () => {
				if (action === 'resume') {
					if (typeof input.reference !== 'string' || !input.reference.trim())
						throw new Error('Choose the saved installation reference.');
					if (input.retryFailedStep !== undefined && typeof input.retryFailedStep !== 'boolean')
						throw new Error('Choose whether to retry the failed installation step.');
					return invoke(
						provisioning.resume,
						{
							reference: input.reference,
							...(input.retryFailedStep === true ? { retryFailedStep: true } : {})
						},
						confirmationContext(value)
					);
				}
				const request = parseProvisioningRequest(input.request);
				return action === 'preview'
					? invoke(provisioning.preview, request)
					: invoke(provisioning.install, request, confirmationContext(value));
			});
		});
	}
	ipcMain.handle(ADMIN_CHANNELS.hostingSetup, (event, value: unknown) => {
		requireAdminSender(event);
		return instances.runConnection(async () => {
			if (!value || typeof value !== 'object' || Array.isArray(value))
				throw new Error('Choose a connection setup action.');
			const input = value as Record<string, unknown>;
			const setup = hostingConnectionSetup(input.provider);
			if (!setup) throw new Error('This hosting provider uses native host setup.');
			if (input.action === 'sign-in') {
				await setup.signIn();
				return;
			}
			if (input.action !== 'choices' || typeof input.field !== 'string')
				throw new Error('Choose a connection setup action.');
			const values = input.values ?? {};
			if (
				!values ||
				typeof values !== 'object' ||
				Array.isArray(values) ||
				Object.values(values).some((value) => typeof value !== 'string')
			)
				throw new Error('Connection scope values must be text.');
			return setup.choices(input.field, values as Record<string, string>);
		});
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingInfo, (event, id: string) => {
		requireAdminSender(event);
		return instances.runConnection(() => hostingInfo(id));
	});
	ipcMain.handle(
		ADMIN_CHANNELS.hostingDirectory,
		(event, value: { connectionId: string; path?: string }) => {
			requireAdminSender(event);
			return instances.runConnection(async () => {
				const installation = hostingProvider(
					instances.hosting.connection(value.connectionId)
				).installation;
				if (!installation) throw new Error('This provider has no instance-directory browser.');
				return installation.directory(value.path);
			});
		}
	);
	handleAdmin(ADMIN_CHANNELS.snapshot, () => adminSnapshot());
	handleAdmin(ADMIN_CHANNELS.action, (_event, value) =>
		runAdminAction(confirmedAdminAction(value))
	);
	handleAdmin(ADMIN_CHANNELS.operation, (_event, name, value, context) =>
		invokeAdminOperation(name, value, context)
	);
	handleAdmin(ADMIN_CHANNELS.openKnowledge, async (event) => {
		const selected = session();
		const { url, secret } = await invoke(selected.data.knowledgeUi, undefined);
		if (activeSession?.api !== selected)
			throw new Error('The selected instance changed. Try again.');
		const owner = BrowserWindow.fromWebContents(event.sender);
		if (!owner || owner.isDestroyed()) throw new Error('The Admin window is closed.');
		const origin = new URL(url).origin;
		if (knowledge?.owner !== owner || knowledge.url !== url || knowledge.secret !== secret) {
			knowledge?.browser.close();
			const browser = new AdminKnowledge(owner, origin, secret);
			knowledge = { owner, url, secret, browser };
			try {
				await browser.open(url);
			} catch (error) {
				if (knowledge?.browser === browser) knowledge = undefined;
				throw error;
			}
		} else {
			await knowledge.browser.sync();
		}
	});
	ipcMain.handle(ADMIN_CHANNELS.syncKnowledge, async (event) => {
		requireAdminSender(event);
		if (knowledge?.owner.webContents === event.sender) await knowledge.browser.sync();
	});
	handleAdmin(ADMIN_CHANNELS.openOpenCode, async () => {
		const selected = session();
		const { url } = await invoke(selected.agent.browserLink, undefined);
		if (activeSession?.api !== selected)
			throw new Error('The selected instance changed. Try again.');
		try {
			await shell.openExternal(externalAdminUrl(url));
		} catch {
			// OS launcher errors may include the private one-use link.
			throw new Error('Could not open your browser. Check your default browser and try again.');
		}
	});
	handleAdmin(ADMIN_CHANNELS.update, async (_event, value) => {
		const outcome = await invoke(
			session().host.deployment.update,
			parseInput('host.deployment.update', value ?? {}),
			confirmationContext(value)
		);
		return { snapshot: await adminSnapshot(), outcome };
	});
	handleAdmin(ADMIN_CHANNELS.applyDeployment, async (_event, value) => {
		const outcome = await invoke(
			session().host.deployment.apply,
			undefined,
			confirmationContext(value)
		);
		return { snapshot: await adminSnapshot(), outcome };
	});
	ipcMain.handle(ADMIN_CHANNELS.install, (event, config: unknown, automaticPorts: unknown) => {
		requireAdminSender(event);
		return instances.run(async () => {
			const ref = session().ref;
			if (ref.kind === 'azure-container-apps')
				throw new Error('Choose cloud placement before installation.');
			const provisioning = hostingProvider(
				instances.hosting.connection(ref.connectionId)
			).provisioning;
			if (!provisioning) throw new Error('This connection does not support installation.');
			const parsed = parseInput('docker.install', { config, automaticPorts });
			const result = await invoke(
				provisioning.install,
				{
					kind: 'directory',
					name: instances.setupName || parsed.config.deployment.projectName,
					directory: ref.kind === 'local-docker' ? ref.homeDir : ref.remoteHome,
					config: parsed.config,
					automaticPorts: parsed.automaticPorts
				},
				{
					confirmed: true
				}
			);
			if (result.state !== 'completed')
				throw new Error(result.message || `Installation ${result.state}: ${result.step}`);
			return adminSnapshot();
		});
	});
	handleAdmin(ADMIN_CHANNELS.saveConfig, async (_event, value) => {
		const operation = session().docker?.saveConfig;
		if (!operation) throw new Error('This instance does not expose deployment configuration.');
		await invoke(operation, parseInput('docker.saveConfig', value), { confirmed: true });
		return adminSnapshot();
	});
	app.on('before-quit', (event) => {
		if (!activeSession && !closingSession && !desktop.busy()) return;
		event.preventDefault();
		void Promise.all([discardSession(), desktop.finish()]).finally(() => app.quit());
	});
	async function confirmConnectionChange(
		event: IpcMainInvokeEvent,
		message: string,
		detail: string
	): Promise<boolean> {
		const owner = BrowserWindow.fromWebContents(event.sender);
		const options = {
			type: 'warning' as const,
			buttons: ['Cancel', 'Continue'],
			defaultId: 0,
			cancelId: 0,
			message,
			detail
		};
		return (
			(owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options))
				.response === 1
		);
	}
	ipcMain.handle(
		ADMIN_CHANNELS.hostingUpdateConnection,
		async (event, id: string, value: unknown) => {
			requireAdminSender(event);
			requireSwitchable();
			const previous = instances.hosting.connection(id);
			const next = parseHostingConnection(value);
			const retarget = connectionEndpoint(previous) !== connectionEndpoint(next);
			if (
				retarget &&
				!(await confirmConnectionChange(
					event,
					'Change this connection’s host?',
					'Saved recent instances for this connection will be cleared and its open view closed. No running containers or instance files will be changed.'
				))
			)
				return undefined;
			requireSwitchable();
			const result = instances.hosting.updateConnection(id, next);
			if (retarget) {
				if (selectedConnection(id))
					await discardSession(() => instances.forgetConnectionTargets(id));
				else instances.forgetConnectionTargets(id);
			}
			return result;
		}
	);
	ipcMain.handle(ADMIN_CHANNELS.hostingRemoveConnection, async (event, id: string) => {
		requireAdminSender(event);
		requireSwitchable();
		instances.hosting.connection(id);
		if (
			!(await confirmConnectionChange(
				event,
				'Remove this saved connection?',
				'Only connection metadata and its recent selections are removed. Instances remain running and no data is deleted.'
			))
		)
			return false;
		requireSwitchable();
		const remove = () => {
			instances.hosting.removeConnection(id);
			instances.forgetConnectionTargets(id);
		};
		if (selectedConnection(id)) await discardSession(remove);
		else remove();
		return true;
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingCheckConnection, (event, id: string) => {
		requireAdminSender(event);
		requireSwitchable();
		return instances.runConnection(() => checkHostingConnection(instances.hosting.connection(id)));
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingConnections, (event) => {
		requireAdminSender(event);
		return [
			LOCAL_CONNECTION,
			...instances.hosting.read().connections.filter((item) => item.id !== 'local')
		];
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingSaveConnection, (event, value: unknown) => {
		requireAdminSender(event);
		requireSwitchable();
		return instances.hosting.saveConnection(value);
	});
	ipcMain.handle(ADMIN_CHANNELS.hostingInstances, async (event, id: unknown) => {
		requireAdminSender(event);
		if (typeof id !== 'string') throw new Error('Choose a hosting connection.');
		// Independent read: a slow/offline host must not lock selection or block
		// discovery of the other connections. No selected session is touched.
		return hostingProvider(instances.hosting.connection(id)).listInstances();
	});
	ipcMain.handle(ADMIN_CHANNELS.welcome, (event) => {
		requireAdminSender(event);
		return instances.welcome();
	});
	ipcMain.handle(ADMIN_CHANNELS.installationReadiness, (event, id?: string) => {
		requireAdminSender(event);
		// Read-only host checks can run before any installation folder is selected.
		return id && id !== 'local'
			? checkHostingConnection(instances.hosting.connection(id)).then((result) => ({
					ok: result.ok,
					message: result.checks.find((item) => !item.ok)?.detail
				}))
			: ensureDockerReady();
	});
	ipcMain.handle(ADMIN_CHANNELS.openInstance, async (event, target: unknown) => {
		requireAdminSender(event);
		requireSwitchable();
		await discardSession(() => instances.open(target));
	});
	ipcMain.handle(ADMIN_CHANNELS.prepareNewInstance, async (event, target: unknown) => {
		requireAdminSender(event);
		requireSwitchable();
		await discardSession(() => instances.prepareNew(target));
	});
	ipcMain.handle(ADMIN_CHANNELS.closeInstance, async (event) => {
		requireAdminSender(event);
		requireSwitchable();
		await discardSession(() => instances.close());
	});

	ipcMain.handle(ADMIN_CHANNELS.selectedHome, (event) => {
		requireAdminSender(event);
		const welcome = instances.welcome();
		const target = welcome.selectedInstance;
		return target?.kind === 'hosted'
			? target.ref.kind === 'ssh-docker'
				? target.ref.remoteHome
				: target.ref.kind === 'azure-container-apps'
					? target.ref.resourceId
					: target.ref.homeDir
			: (target?.homeDir ?? welcome.defaultInstance.homeDir);
	});

	handleAdmin(ADMIN_CHANNELS.confirmRestart, async (event, action: unknown) => {
		const operation =
			action === 'start' || action === 'stop' || action === 'restart'
				? session().host[action]
				: action === 'update' || action === 'apply'
					? session().host.deployment[action]
					: undefined;
		const effect = operation?.support === 'supported' ? operation.effect : undefined;
		const options = {
			...interruptionPrompt(action, effect),
			type: 'question' as const,
			defaultId: 0,
			cancelId: 0,
			noLink: true
		};
		if (action === 'apply' || action === 'start' || action === 'restart') {
			const snapshot = await adminSnapshot();
			if (snapshot.pendingChanges.state === 'known' && snapshot.pendingChanges.value.pending) {
				const inspection = session().host.deployment.inspect;
				const settings =
					inspection.support === 'supported' ? await invoke(inspection, undefined) : undefined;
				options.detail += `\n\nAssistant: ${snapshot.identity.name}\n${snapshot.identity.location}\n\n${pendingChangeSummary(settings?.pending)}`;
			}
		}
		if (
			action === 'instance-export' ||
			action === 'instance-import' ||
			action === 'checkpoint-import'
		) {
			const snapshot = await adminSnapshot();
			const ref = snapshot.identity.ref;
			const connection =
				ref.kind === 'local-docker' ? undefined : instances.hosting.connection(ref.connectionId);
			const host = !connection
				? 'This computer'
				: connection.kind === 'ssh-docker'
					? `${connection.label} · ${connection.host}`
					: connection.kind === 'azure-container-apps'
						? `${connection.label} · ${connection.resourceGroup}`
						: connection.label;
			options.detail += `\n\nHost: ${host}\nAssistant: ${snapshot.identity.name}\nSelected instance folder: ${snapshot.docker?.homeDir || snapshot.identity.location}`;
		}
		const owner = BrowserWindow.fromWebContents(event.sender);
		const result = owner
			? await dialog.showMessageBox(owner, options)
			: await dialog.showMessageBox(options);
		return result.response === 1;
	});

	handleAdmin(ADMIN_CHANNELS.copyText, (_event, value: unknown) => {
		if (typeof value !== 'string' || value.length < 1 || value.length > 10_000) {
			throw new Error('Invalid clipboard value.');
		}
		clipboard.writeText(value);
	});
	handleAdmin(ADMIN_CHANNELS.openExternal, async (_event, value: unknown) => {
		await shell.openExternal(externalAdminUrl(value));
	});
	ipcMain.handle(ADMIN_CHANNELS.chooseDirectory, async (event, value: unknown) => {
		requireAdminSender(event);
		if (!value || typeof value !== 'object' || Array.isArray(value)) {
			throw new Error('Invalid directory selection request.');
		}
		const purpose = (value as { purpose?: unknown }).purpose;
		if (
			purpose !== 'backup' &&
			purpose !== 'restore' &&
			purpose !== 'instance' &&
			purpose !== 'recovery' &&
			purpose !== 'new-instance'
		) {
			throw new Error(
				'Directory purpose must be instance, new-instance, backup, recovery or restore.'
			);
		}
		const options: OpenDialogOptions = {
			title:
				purpose === 'new-instance'
					? 'Choose a folder for the new fhold instance'
					: purpose === 'instance'
						? 'Open a fhold folder'
						: purpose === 'recovery'
							? 'Choose a private checkpoint directory'
							: purpose === 'backup'
								? 'Choose an empty export directory'
								: 'Choose an fhold export',
			buttonLabel:
				purpose === 'new-instance'
					? 'Use this folder'
					: purpose === 'instance'
						? 'Open instance'
						: purpose === 'recovery'
							? 'Use for recovery'
							: purpose === 'backup'
								? 'Use for export'
								: 'Use this export',
			properties: purpose === 'restore' ? ['openDirectory'] : ['openDirectory', 'createDirectory']
		};
		const owner = BrowserWindow.fromWebContents(event.sender);
		const result = owner
			? await dialog.showOpenDialog(owner, options)
			: await dialog.showOpenDialog(options);
		return result.canceled ? undefined : result.filePaths[0];
	});
}

export function createAdminWindow(options: { show?: boolean } = {}): BrowserWindow {
	// Initial size only. Setup, navigation and instance reloads never resize it.
	const window = new BrowserWindow({
		width: 1120,
		height: 780,
		minWidth: 640,
		minHeight: 540,
		title: 'fhold Admin',
		icon: join(app.getAppPath(), 'assets/icon.png'),
		backgroundColor: '#0d1117',
		show: options.show ?? true,
		webPreferences: {
			preload: join(import.meta.dirname, 'admin-preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true
		}
	});
	window.on('closed', () => {
		void discardSession();
	});
	window.on('focus', () => {
		void updates?.backgroundCheck();
	});
	window.webContents.setWindowOpenHandler(({ url }) => {
		try {
			void shell.openExternal(externalAdminUrl(url)).catch(() => undefined);
		} catch {
			// Keep untrusted or malformed renderer navigation inside the deny-only boundary.
		}
		return { action: 'deny' };
	});
	window.webContents.on('will-navigate', (event, url) => {
		if (!isAdminPageUrl(url, adminIndexUrl)) event.preventDefault();
	});
	void window.loadFile(adminIndexPath);
	return window;
}
