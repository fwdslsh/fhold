import { refresh, showFatalError } from './snapshot.js';
import { state } from './state.js';
import { all, byId, message, notice, setBusy, setSkipTarget, setText, showView } from './ui.js';
import { targetKey, targetLocation, loadSetupHosts, changeSetupHost } from './hosting.js';
import { chooseManagedDirectory } from './directories.js';
import { resetProviderState } from './providers.js';
import { renderInstallPlacement } from './provisioning.js';
import { loadInstanceLibrary, renderInstanceLibrary } from './library.js';
import { openDetail, rememberNavigation, navigationOrigin, returnToNavigation } from './navigation.js';
import { renderPhase } from './runtime.js';
import { instanceCapability } from './instance-presentation.js';
import { requestStackAction } from './restart.js';

let setupOrigin;

/** Setup is a draft until a native submission, not a new selected assistant. */
export async function beginSetupTask() {
	if (state.operationInFlight || state.knowledgeOpening) return false;
	const route = JSON.stringify(globalThis.history?.state);
	const phase = document.body.dataset.phase;
	await state.snapshotPromise;
	await state.providerLoadPromise?.catch(() => {});
	if (
		state.operationInFlight ||
		state.knowledgeOpening ||
		route !== JSON.stringify(globalThis.history?.state) ||
		phase !== document.body.dataset.phase
	)
		return false;
	if (!setupOrigin)
		setupOrigin = {
			navigation: navigationOrigin(),
			snapshot: state.currentSnapshot,
			surface: !byId('instance-welcome').hidden ? 'instance-welcome' : 'app-shell',
			phase: document.body.dataset.phase,
			focus: document.activeElement,
			targetChanged: false
		};
	return true;
}

export async function prepareSetupTarget(target) {
	if (state.knowledgeOpening)
		throw Error('Wait for Knowledge to finish opening before changing assistants.');
	await state.api.prepareNewInstance(target);
	if (setupOrigin) setupOrigin.targetChanged = true;
}

/** The existing discard confirmation belongs at submission, not task browsing. */
export function commitSetupTask() {
	if (!confirmInstanceSwitch()) return false;
	setupOrigin = undefined;
	state.currentSnapshot = null;
	state.currentConfig = null;
	state.awaitingSetupFinish = false;
	state.dirtyForms.clear();
	resetProviderState();
	return true;
}

export async function cancelSetupTask({ ifActiveOnly = false, confirmDiscard = false } = {}) {
	if (state.operationInFlight) return false;
	const origin = setupOrigin;
	if (!origin) return ifActiveOnly ? true : showInstances();
	if (
		confirmDiscard &&
		origin.dirty &&
		!window.confirm(
			'Discard the unfinished setup choices and return? No assistant will be installed or started.'
		)
	)
		return false;
	let canceled = false;
	setBusy(true);
	try {
		if (origin.targetChanged) {
			const ref = origin.snapshot?.identity?.ref;
			if (ref)
				await state.api.openInstance(
					ref.kind === 'local-docker'
						? { kind: 'local', homeDir: ref.homeDir }
						: { kind: 'hosted', ref }
				);
			else await state.api.closeInstance();
		}
		setupOrigin = undefined;
		for (const id of [
			'install-section',
			'instance-import-section',
			'instance-welcome',
			'app-shell'
		])
			byId(id).hidden = id !== origin.surface;
		state.importContentAfterInstall = false;
		state.installConnection = undefined;
		state.installOptions = null;
		state.installPreview = null;
		state.installContinuation = null;
		byId('install-form').reset();
		byId('instance-restore-form').reset();
		document.body.dataset.phase = origin.phase;
		setSkipTarget(origin.surface === 'app-shell' ? 'main-content' : origin.surface);
		origin.focus?.focus();
		canceled = true;
		return true;
	} catch (error) {
		notice(
			`Could not return to the previous assistant: ${message(error)}. Your setup choices are kept.`,
			'error',
			{ persist: true }
		);
		return false;
	} finally {
		setBusy(false);
		if (canceled && !returnToNavigation(origin.navigation, origin.focus)) rememberNavigation();
	}
}

function instanceName(target) {
	const parts = targetLocation(target)?.split(/[\\/]/).filter(Boolean) || [];
	const fallback =
		target.kind === 'hosted' && parts.at(-1) === 'home' ? parts.at(-2) : parts.at(-1);
	const name = target.name || fallback || 'Saved assistant';
	return target.kind === 'hosted' ? `${name} · ${target.ref.connectionId}` : name;
}

export function renderInstancePicker(snapshot) {
	const { ref, name } = snapshot.identity;
	setText(
		'active-assistant-name',
		ref.kind === 'local-docker' ? name : instanceName({ kind: 'hosted', ref, name })
	);
	byId('instance-picker').title = 'Back to all assistants';
	byId('instance-picker').disabled = state.operationInFlight || state.knowledgeOpening;
}

export function confirmInstanceSwitch() {
	if (state.knowledgeOpening) return false;
	return (
		!(state.dirtyForms.size || state.activeOAuth) ||
		window.confirm(
			'Switch assistants? Unsaved changes and unfinished sign-in steps will be discarded. Running assistants will not be stopped.'
		)
	);
}

function showInstanceError(error) {
	notice(message(error), 'error', { persist: true });
	if (!byId('instance-welcome').hidden) {
		setText('instance-preference-warning', message(error));
		byId('instance-preference-warning').hidden = false;
		byId('instance-preference-warning').setAttribute('role', 'alert');
	}
}

function suggestInstanceHome() {
	const name = byId('install-instance-name').value.trim();
	const field = byId('install-home');
	if (state.instancesDirectory && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
		const suggested = `${state.instancesDirectory}/${name}`;
		if (!field.value || field.value === field.dataset.suggestedHome) field.value = suggested;
		field.dataset.suggestedHome = suggested;
	}
}

// A validation message stays under its field; the native bubble covers the
// help text and disappears.
const inlineErrors = {
	'install-instance-name': ['install-instance-name-error', ''],
	'install-home': ['install-home-error', ''],
	'install-assistant-port': ['install-ports-error', 'Assistant port: '],
	'install-gateway-port': ['install-ports-error', 'Guardian MCP port: ']
};
function bindInlineValidation() {
	const fields = byId('install-configure');
	fields.addEventListener(
		'invalid',
		(event) => {
			const input = event.target;
			const [errorId, prefix] = inlineErrors[input.id] || [];
			if (!errorId) return;
			event.preventDefault();
			setText(
				errorId,
				prefix +
					(input.validity.patternMismatch && input.title ? input.title : input.validationMessage)
			);
			byId(errorId).hidden = false;
			if (
				byId('install-form').querySelector('input:invalid, select:invalid, textarea:invalid') ===
				input
			)
				input.focus();
		},
		true
	);
	fields.addEventListener('input', (event) => {
		const [errorId] = inlineErrors[event.target.id] || [];
		if (errorId && event.target.validity.valid) byId(errorId).hidden = true;
	});
	byId('install-form').addEventListener('reset', () => {
		for (const [errorId] of Object.values(inlineErrors)) byId(errorId).hidden = true;
	});
}

export function renderInstallationReadiness(readiness) {
	state.installationReadiness = readiness;
	byId('install-cloud-retry').hidden =
		state.installOptions?.kind !== 'azure-container-apps' || readiness?.ok === true;
	const ready = readiness?.ok === true;
	const failed = readiness?.ok === false;
	for (const requirements of all('[data-install-requirements]')) {
		requirements.hidden = ready;
		requirements.className = `install-requirements${failed ? ' warning' : ''}`;
		requirements.setAttribute('role', failed ? 'alert' : 'status');
		const cloud = state.installOptions?.kind === 'azure-container-apps';
		requirements.querySelector('[data-requirement-title]').hidden = !failed;
		requirements.querySelector('[data-requirement-title]').textContent = cloud
			? 'Host needs attention'
			: 'Docker needs attention';
		requirements.querySelector('[data-requirement-guidance]').hidden = !failed || cloud;
		requirements.querySelector('[data-requirement-message]').textContent = ready
			? ''
			: readiness?.message || 'Checking installation requirements…';
		requirements.querySelector('[data-requirement-message]').className = readiness
			? ''
			: 'loading-status';
		requirements.querySelector('[data-check-prerequisites]').hidden = !readiness || ready;
	}
	byId('install').disabled = state.operationInFlight || !ready || !!state.installContinuation;
	byId('preview-instance-restore').disabled = state.operationInFlight || !ready;
	byId('apply-instance-restore').disabled =
		state.operationInFlight || !ready || !state.instanceRestorePreview;
}

export async function checkInstallationReadiness() {
	if (state.setupCheckPromise) return state.setupCheckPromise;
	renderInstallationReadiness(undefined);
	state.setupCheckPromise = (async () => {
		try {
			renderInstallationReadiness(
				await state.api.installationReadiness(state.installConnection?.id)
			);
		} catch (error) {
			renderInstallationReadiness({ ok: false, message: message(error) });
		} finally {
			state.setupCheckPromise = undefined;
		}
	})();
	return state.setupCheckPromise;
}

export function showNewInstanceSetup() {
	if (state.operationInFlight) return;
	renderInstallPlacement();
	suggestInstanceHome();
	byId('instance-welcome').hidden = true;
	byId('instance-import-section').hidden = true;
	byId('app-shell').hidden = true;
	byId('install-section').hidden = false;
	document.body.dataset.phase = 'not_installed';
	setSkipTarget('install-section');
	notice('');
	byId('install-instance-name').focus();
	if (state.installationReadiness?.ok) renderInstallationReadiness(state.installationReadiness);
	else void checkInstallationReadiness();
	rememberNavigation();
}

export async function prepareInstallTarget() {
	try {
		const homeDir = byId('install-home').value.trim();
		await prepareSetupTarget(
			state.installConnection?.kind === 'ssh-docker'
				? {
						kind: 'hosted',
						ref: {
							kind: 'ssh-docker',
							connectionId: state.installConnection.id,
							remoteHome: homeDir
						},
						name: byId('install-instance-name').value.trim()
					}
				: { kind: 'local', homeDir, name: byId('install-instance-name').value.trim() }
		);
	} catch (error) {
		byId('install-home').focus();
		throw error;
	}
}

export function restoreInstanceSurface(library, { focus = true, replaceHistory = false } = {}) {
	if (!library && !state.currentSnapshot) return;
	byId('loading-state').hidden = true;
	byId('error-state').hidden = true;
	byId('install-section').hidden = true;
	byId('instance-import-section').hidden = true;
	byId('app-shell').hidden = library;
	byId('instance-welcome').hidden = !library;
	if (library) {
		document.body.dataset.phase = 'welcome';
		setSkipTarget('instance-welcome');
		byId('library-back').hidden = !state.currentSnapshot;
		if (focus) byId('instance-library-title').focus();
	} else {
		renderPhase(state.currentSnapshot.lifecycle?.value);
		if (focus) byId('instance-picker').focus();
	}
	rememberNavigation({ replace: replaceHistory });
}

export function renderWelcome(welcome, { replaceHistory = false } = {}) {
	state.pinnedAssistants = welcome.pinnedInstances || [];
	state.importContentAfterInstall = false;
	state.instancesDirectory = welcome.instancesDirectory || '';
	suggestInstanceHome();
	restoreInstanceSurface(true, { focus: false, replaceHistory });
	setText('instance-library-title', 'Assistants');
	byId('instance-options').hidden = false;
	byId('recent-instances-section').hidden = false;
	byId('library-back').hidden = !state.currentSnapshot;
	void loadInstanceLibrary(welcome);
	setText('instance-preference-warning', welcome.preferenceError || '');
	byId('instance-preference-warning').hidden = !welcome.preferenceError;
}

export async function showInstanceLibrary() {
	if (state.operationInFlight) return;
	await state.snapshotPromise;
	await state.providerLoadPromise?.catch(() => {});
	if (state.operationInFlight) return;
	try {
		const welcome = await state.api.welcome();
		if (state.operationInFlight) return;
		renderWelcome(welcome);
		byId('instance-library-title').focus();
	} catch (error) {
		showInstanceError(error);
	}
}

export async function openInstance(target, action) {
	if (state.operationInFlight || !confirmInstanceSwitch()) return;
	setBusy(true);
	try {
		await state.snapshotPromise;
		await state.providerLoadPromise?.catch(() => {});
		await state.api.openInstance(target);
		// Reload all renderer modules: no forms, keys, OAuth or restore previews
		// from the previously managed instance survive a switch. Keep the library
		// as its own history entry, separate from opening the selected assistant.
		globalThis.history?.pushState(
			action ? { assistantShortcut: { action, target: targetKey(target) } } : null,
			''
		);
		window.location.reload();
	} catch (error) {
		showInstanceError(error);
	} finally {
		setBusy(false);
	}
}

export async function showInstances() {
	if (state.operationInFlight || !confirmInstanceSwitch()) return;
	setBusy(true);
	try {
		await state.snapshotPromise;
		// Finish the tracked background account lookup before changing its target.
		await state.providerLoadPromise?.catch(() => {});
		await state.api.closeInstance();
		window.location.reload();
	} catch (error) {
		notice(message(error), 'error', { persist: true });
	} finally {
		setBusy(false);
	}
}

export async function openNewInstanceTask({ importContent = false } = {}) {
	if (!(await beginSetupTask())) return false;
	state.importContentAfterInstall = importContent;
	state.installConnection = undefined;
	state.installOptions = null;
	state.installPreview = null;
	state.installContinuation = null;
	state.installationReadiness = undefined;
	showNewInstanceSetup();
	void loadSetupHosts('install-host');
	return true;
}

export function bindInstanceEvents() {
	for (const id of ['install-form', 'instance-restore-form'])
		for (const event of ['input', 'change'])
			byId(id).addEventListener(event, () => {
				if (setupOrigin) setupOrigin.dirty = true;
			});
	for (const id of ['begin-new-instance', 'begin-portable-import'])
		byId(id).addEventListener('click', () =>
			openNewInstanceTask({ importContent: id === 'begin-portable-import' })
		);
	for (const id of ['install-cancel', 'instance-import-cancel'])
		byId(id).addEventListener('click', () => void cancelSetupTask());
	for (const button of all('[data-add-host]'))
		button.addEventListener('click', async () => {
			const { openAdminSettings } = await import('./settings.js');
			await openAdminSettings('add-host', {
				onClose: async () => {
					if (!byId('install-section').hidden) await loadSetupHosts('install-host');
					else if (!byId('instance-import-section').hidden)
						await loadSetupHosts('instance-import-host');
				}
			});
		});
	byId('retry-startup').addEventListener('click', () => void initializeAdmin());
	byId('install-host').addEventListener('change', async () => {
		const home = byId('install-home');
		const hasDraft =
			state.installOptions?.kind === 'azure-container-apps' ||
			!!state.installPreview ||
			!!state.installContinuation ||
			(!!home.value && home.value !== home.dataset.suggestedHome);
		if (!(await changeSetupHost('install-host', false, hasDraft))) return;
		home.value = '';
		delete home.dataset.suggestedHome;
		showNewInstanceSetup();
	});
	byId('instance-picker').addEventListener('click', () => showInstanceLibrary());
	byId('instance-welcome').addEventListener('library-refresh', () => {
		if (!byId('instance-welcome').hidden) void showInstanceLibrary();
	});
	byId('instance-search').addEventListener('input', renderInstanceLibrary);
	byId('instance-clear-search').addEventListener('click', () => {
		byId('instance-search').value = '';
		renderInstanceLibrary();
		byId('instance-search').focus();
	});
	byId('library-back').addEventListener('click', () => {
		const entry = globalThis.history?.state;
		const origin = navigationOrigin();
		if (
			origin &&
			!entry.fholdPrevious?.library &&
			!entry.fholdPrevious?.setup &&
			!entry.fholdPrevious?.settings &&
			entry.fholdPrevious?.instance === origin.instance &&
			returnToNavigation({ ...origin, index: origin.index - 1 }, byId('instance-picker'))
		)
			return;
		restoreInstanceSurface(false);
	});
	byId('install-instance-name').addEventListener('input', suggestInstanceHome);
	byId('install-home').addEventListener('input', suggestInstanceHome);
	bindInlineValidation();
	byId('choose-instance').addEventListener('click', async () => {
		if (state.operationInFlight) return;
		let directory;
		setBusy(true);
		try {
			directory = await state.api.chooseDirectory({ purpose: 'instance' });
		} catch (error) {
			showInstanceError(error);
		} finally {
			setBusy(false);
		}
		if (directory) await openInstance({ kind: 'local', homeDir: directory });
	});
	byId('install-browse').addEventListener('click', async () => {
		if (state.operationInFlight) return;
		setBusy(true);
		try {
			const directory = await chooseManagedDirectory('new-instance');
			if (directory) {
				byId('install-home').value = directory;
				suggestInstanceHome();
			}
		} catch (error) {
			notice(message(error), 'error', { persist: true });
		} finally {
			setBusy(false);
			// The button was disabled while the dialog was open, so focus could not return by itself.
			byId('install-browse').focus();
		}
	});
	for (const button of all('[data-instance-switch]'))
		button.addEventListener('click', () => void showInstances());
}

export async function initializeAdmin() {
	const entry = globalThis.history?.state;
	const restoreLibrary = Boolean(entry?.fholdNavigation?.library);
	const shortcut = entry?.assistantShortcut;
	if (shortcut) globalThis.history.replaceState(null, '');
	byId('retry-startup').hidden = true;
	byId('retry-snapshot').hidden = false;
	byId('error-choose-instance').hidden = false;
	setText('error-title', 'Can’t open this assistant');
	try {
		const welcome = await state.api.welcome();
		state.recentInstances = welcome.recentInstances;
		state.pinnedAssistants = welcome.pinnedInstances || [];
		state.instancesDirectory = welcome.instancesDirectory || '';
		if (welcome.selectedInstance && !restoreLibrary) {
			await refresh();
			if (shortcut?.target === targetKey(welcome.selectedInstance))
				await openAssistantShortcut(shortcut.action);
		} else {
			renderWelcome(welcome, { replaceHistory: restoreLibrary });
		}
	} catch (error) {
		await showFatalError(error);
		setText('error-title', 'Can’t load assistants');
		byId('retry-startup').hidden = false;
		byId('retry-snapshot').hidden = true;
		byId('error-choose-instance').hidden = true;
	}
}

async function openAssistantShortcut(action) {
	const snapshot = state.currentSnapshot;
	if (!snapshot || byId('app-shell').hidden) return;
	if (action === 'logs') {
		if (!instanceCapability('host.logs').supported) {
			notice('Logs are unavailable for this assistant.', 'warning', { persist: true });
			return;
		}
		showView('system', { history: false, reset: true });
		if (state.currentView === 'system') openDetail('recent-logs', { replaceHistory: true });
	}
	if (action === 'start') {
		const assistant = snapshot.services?.state === 'known'
			? snapshot.services.value.find((service) => service.name === 'assistant')
			: undefined;
		const deployment = snapshot.deployment;
		const stopped = snapshot.identity?.ref?.kind === 'azure-container-apps'
			? deployment?.state === 'known' && deployment.value.state === 'Stopped'
			: ['exited', 'stopped', 'created', 'dead'].includes(assistant?.state?.toLowerCase());
		if (!instanceCapability('host.start').supported || !stopped) {
			notice('Start is no longer available from the assistant list. Check the service status.', 'warning', { persist: true });
			return;
		}
		await requestStackAction('host.start', byId('overview-start'));
	}
}
