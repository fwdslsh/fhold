import { state } from './state.js';
import { rememberNavigation, navigationOrigin, returnToNavigation } from './navigation.js';
import { all, byId, message, setSkipTarget, setText } from './ui.js';
import { loadHostingConnections, beginHostConnection, showHostingLoadError } from './hosting.js';

const appSurfaces = [
	'loading-state',
	'instance-welcome',
	'error-state',
	'install-section',
	'instance-import-section',
	'app-shell'
];
let returnFocus;
let returnScroll;
let previousSkip;
let preferencesDirty = false;
let updateAction = false;
let desktopAction;
let desktopStatus;
let desktopError;
let preferencesKnown = false;
let preferencesRead;
let returnAction;
let origin;
let dismissedUpdate;
let updateActionError;

const updateCommands = {
	idle: { label: 'Check for updates', method: 'checkAppUpdate' },
	available: { label: 'Download update', method: 'downloadAppUpdate' },
	ready: { label: 'Install update', method: 'installAppUpdate' }
};

function preferencesUnavailable(error) {
	preferencesKnown = false;
	if (!state.appSettingsSnapshot) {
		byId('admin-update-channel').value = '';
		byId('admin-update-automatic').indeterminate = true;
	}
	for (const id of ['admin-update-channel', 'admin-update-automatic']) byId(id).disabled = true;
	byId('admin-update-action').hidden = true;
	byId('admin-update-preferences').hidden = true;
	byId('admin-settings-retry').hidden = !error;
	const status = byId('admin-update-status');
	status.hidden = false;
	status.textContent = error ? `Could not load update settings. ${message(error)}` : 'Loading update settings…';
	status.className = error ? 'error-note' : 'help-text';
	status.setAttribute('role', error ? 'alert' : 'status');
}

async function loadPreferences() {
	if (preferencesRead) return preferencesRead;
	const previous = state.appSettingsSnapshot;
	if (!preferencesKnown) preferencesUnavailable();
	preferencesRead = (async () => {
		try {
			const snapshot = await state.api.appSettings();
			if (state.appSettingsSnapshot === previous) renderAdminSettings(snapshot);
		} catch (error) {
			// A newer native update event may have supplied a valid snapshot.
			if (state.appSettingsSnapshot === previous) preferencesUnavailable(error);
		} finally {
			preferencesRead = undefined;
		}
	})();
	return preferencesRead;
}

async function loadDesktop() {
	if (desktopAction) return;
	desktopAction = 'checking';
	desktopError = undefined;
	renderDesktop();
	try {
		desktopStatus = await state.api.desktopStatus();
	} catch (error) {
		desktopStatus = undefined;
		desktopError = `Could not check the menu shortcut. ${message(error)}`;
	} finally {
		desktopAction = undefined;
		renderDesktop();
	}
}

function desktopStatusText(updateBlocked) {
	if (desktopError) return desktopError;
	if (desktopAction === 'checking') return 'Checking the application menu…';
	if (desktopAction === 'installing') return 'Updating the application menu…';
	if (updateBlocked) return 'Install the update above before changing the menu copy.';
	if (desktopStatus.installed) return desktopStatus.replacesExistingCopy && !desktopStatus.menuUpdated
		? 'The application menu opens a separate copy of Admin.'
		: 'Added to the application menu.';
	return desktopStatus.replacesExistingCopy
		? 'A copy of Admin already exists.'
		: 'Add a shortcut to open Admin from the application menu.';
}

function renderDesktop() {
	const status = desktopStatus;
	const section = byId('admin-desktop-section');
	section.hidden = status?.supported === false || (!status && !desktopAction && !desktopError);
	if (section.hidden) return;
	const action = byId('admin-desktop-install');
	const updateBusy = ['ready', 'installing'].includes(state.appSettingsSnapshot?.update.phase);
	const canInstall = status && (!status.installed || (status.replacesExistingCopy && !status.menuUpdated));
	action.hidden = !canInstall || updateBusy;
	action.disabled = Boolean(desktopAction);
	action.textContent = status?.replacesExistingCopy ? 'Replace menu copy' : 'Add to menu';
	byId('admin-desktop-retry').hidden = Boolean(status || desktopAction || !desktopError);
	const text = byId('admin-desktop-status');
	text.textContent = desktopStatusText(canInstall && updateBusy);
	text.className = desktopError ? 'error-note' : 'help-text';
	text.setAttribute('role', desktopError ? 'alert' : 'status');
}

function settingsMessage(value, error = false) {
	const element = byId('admin-settings-message');
	element.textContent = value || '';
	element.className = error ? 'error-note' : 'sr-only';
	element.setAttribute('role', error ? 'alert' : 'status');
}

function updateStatusText(update) {
	return {
		idle: update.checkedAt ? 'No update available.' : '',
		checking: 'Checking for updates…',
		available: `Admin ${update.availableVersion} is available.`,
		downloading: `Downloading Admin ${update.availableVersion}…`,
		ready: `Admin ${update.availableVersion} is ready to install.`,
		installing: 'Installing the update and restarting Admin…'
	}[update.phase];
}

function renderUpdateNotice(update, busy) {
	const action = updateCommands[update.phase];
	const active = ['available', 'downloading', 'ready'].includes(update.phase);
	const notice = byId('admin-update-notice');
	notice.hidden = !update.supported || !update.availableVersion || !active ||
		dismissedUpdate === `${update.availableVersion}:${update.phase}`;
	if (notice.hidden) return;
	const status = byId('admin-update-notice-text');
	const text = update.error || updateActionError || updateStatusText(update);
	if (status.textContent !== text) status.textContent = text;
	const button = byId('admin-update-notice-action');
	button.hidden = !action;
	button.disabled = busy || (update.phase === 'ready' && desktopAction === 'installing');
	button.textContent = action?.label ?? '';
}

export function renderAdminSettings(snapshot) {
	const wasUnknown = !preferencesKnown;
	preferencesKnown = true;
	byId('admin-update-automatic').indeterminate = false;
	byId('admin-settings-retry').hidden = true;
	if (wasUnknown) settingsMessage('');
	const previous = state.appSettingsSnapshot?.update;
	if (previous && (previous.phase !== snapshot.update.phase || previous.availableVersion !== snapshot.update.availableVersion))
		updateActionError = undefined;
	state.appSettingsSnapshot = snapshot;
	const { settings, update } = snapshot;
	if (!preferencesDirty) {
		byId('admin-update-channel').value = settings.updates.channel;
		byId('admin-update-automatic').checked = settings.updates.automatic;
	}
	const version = byId('admin-app-version');
	version.textContent = `Version ${update.version}${update.preview ? ' (preview)' : ''}`;
	version.hidden = false;
	byId('admin-update-preferences').hidden = !update.supported;
	const busy = updateAction || ['checking', 'downloading', 'installing'].includes(update.phase);
	renderUpdateNotice(update, busy);
	renderDesktop();
	for (const id of ['admin-update-channel', 'admin-update-automatic'])
		byId(id).disabled = busy || !update.supported;
	const command = updateCommands[update.phase];
	const action = byId('admin-update-action');
	action.hidden = !update.supported || !command;
	action.disabled = busy || (update.phase === 'ready' && desktopAction === 'installing');
	action.textContent = command?.label ?? '';
	action.className = update.phase === 'ready' ? 'primary' : 'secondary';
	const status = byId('admin-update-status');
	const error = update.error || updateActionError;
	status.textContent = error || update.unavailableReason ||
		(update.phase === 'ready' && !update.preview
			? `${update.availableVersion} is ready. It installs when Admin closes.`
			: updateStatusText(update));
	status.hidden = !status.textContent;
	status.className = error ? 'error-note' : 'help-text';
	status.setAttribute('role', error ? 'alert' : 'status');
	const progress = byId('admin-update-progress');
	progress.hidden = update.phase !== 'downloading';
	if (update.progress === undefined) progress.removeAttribute('value');
	else progress.value = update.progress;
	for (const badge of all('[data-admin-update-badge]')) badge.hidden = update.phase !== 'ready';
	if (snapshot.settingsError) settingsMessage(snapshot.settingsError, true);
}

export async function openAdminSettings(section, { onClose } = {}) {
	if (!state.adminSettingsOpen) {
		origin = navigationOrigin();
		returnFocus = document.activeElement;
		const workspace = byId('workspace');
		returnScroll = {
			left: window.scrollX,
			top: window.scrollY,
			workspace: { left: workspace.scrollLeft, top: workspace.scrollTop }
		};
		previousSkip = byId('skip-link').getAttribute('href');
	}
	state.adminSettingsOpen = true;
	if (onClose) returnAction = onClose;
	document.body.dataset.adminSettings = 'true';
	byId('admin-settings').hidden = false;
	for (const id of appSurfaces) byId(id).inert = true;
	setSkipTarget('admin-settings');
	byId('admin-settings-title').focus();
	rememberNavigation();
	settingsMessage('');
	if (section === 'connections') byId('hosting-manager-title').focus();
	if (section === 'add-host') beginHostConnection();
	await Promise.allSettled([
		loadPreferences(),
		loadDesktop(),
		loadHostingConnections().catch(showHostingLoadError)
	]);
}

export function isAdminSettingsReturn(entry) {
	return Boolean(origin && origin.instance === entry?.fholdNavigation?.instance && origin.index === entry.fholdIndex);
}

export function closeAdminSettings(options = {}) {
	state.adminSettingsOpen = false;
	delete document.body.dataset.adminSettings;
	byId('admin-settings').hidden = true;
	for (const id of appSurfaces) byId(id).inert = false;
	if (previousSkip) byId('skip-link').setAttribute('href', previousSkip);
	if (options.restore !== false) {
		returnFocus?.focus({ preventScroll: true });
		byId('instance-welcome').dispatchEvent(new Event('library-refresh'));
	}
	// Settings temporarily hides the workspace. Restore its reading position for
	// both Done and browser Back; route restoration must not refocus the page top.
	if (returnScroll) {
		window.scrollTo?.({ left: returnScroll.left, top: returnScroll.top });
		byId('workspace').scrollTo(returnScroll.workspace);
	}
	const callback = returnAction;
	returnAction = undefined;
	if (callback) void callback();
	if (options.restore === false || !returnToNavigation(origin, returnFocus, { preserveScroll: true }))
		rememberNavigation();
}

async function updateOperation(action, { preferences = false } = {}) {
	if (updateAction) return;
	updateAction = true;
	updateActionError = undefined;
	settingsMessage('');
	if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
	try {
		const result = await action();
		if (result) renderAdminSettings(result);
	} catch (error) {
		if (preferences) settingsMessage(message(error), true);
		else updateActionError = message(error);
	} finally {
		updateAction = false;
		if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
	}
}

async function runUpdateCommand(event) {
	const update = state.appSettingsSnapshot?.update;
	const command = updateCommands[update?.phase];
	if (!preferencesKnown || !update?.supported || !command || (update.phase === 'ready' && desktopAction === 'installing')) return;
	const button = event.currentTarget;
	const restoreFocus = button === document.activeElement;
	await updateOperation(() => state.api[command.method]());
	if (restoreFocus && document.activeElement === document.body && !button.hidden && !button.disabled)
		button.focus();
}

export function bindAdminSettingsEvents() {
	preferencesUnavailable();
	byId('admin-settings-retry').addEventListener('click', () => void loadPreferences());
	byId('admin-desktop-retry').addEventListener('click', () => void loadDesktop());
	byId('admin-desktop-install').addEventListener('click', async (event) => {
		if (desktopAction) return;
		const button = event.currentTarget;
		const restoreFocus = button === document.activeElement;
		desktopAction = 'installing';
		desktopError = undefined;
		if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
		else renderDesktop();
		try {
			desktopStatus = await state.api.installDesktop();
		} catch (error) {
			desktopError = message(error);
		} finally {
			desktopAction = undefined;
			renderDesktop();
			if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
			if (restoreFocus && document.activeElement === document.body)
				(button.hidden ? byId('admin-desktop-status') : button).focus();
		}
	});
	for (const button of all('[data-admin-settings]'))
		button.addEventListener('click', () => void openAdminSettings());
	byId('admin-settings-back').addEventListener('click', closeAdminSettings);
	const savePreferences = () => {
		if (updateAction || !preferencesKnown) return;
		preferencesDirty = true;
		void updateOperation(async () => {
			try {
				const snapshot = await state.api.saveAppSettings({
					updates: {
						channel: byId('admin-update-channel').value,
						automatic: byId('admin-update-automatic').checked
					}
				});
				settingsMessage('Saved.');
				return snapshot;
			} finally {
				preferencesDirty = false;
			}
		}, { preferences: true });
	};
	for (const id of ['admin-update-channel', 'admin-update-automatic'])
		byId(id).addEventListener('change', savePreferences);
	byId('admin-update-action').addEventListener('click', runUpdateCommand);
	byId('admin-update-notice-action').addEventListener('click', runUpdateCommand);
	byId('admin-update-notice-dismiss').addEventListener('click', () => {
		const { update } = state.appSettingsSnapshot;
		dismissedUpdate = `${update.availableVersion}:${update.phase}`;
		byId('admin-update-notice').hidden = true;
		const settings = all('[data-admin-settings]').find((button) => button.checkVisibility());
		const main = all('main[tabindex]').find((page) => page.checkVisibility());
		(settings || main)?.focus({ preventScroll: true });
	});
	state.api.onAppUpdate?.(renderAdminSettings);
	void loadPreferences();
}
