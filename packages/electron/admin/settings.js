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
let desktopAction = false;
let preferencesKnown = false;
let preferencesRead;
let returnAction;
let origin;
let dismissedUpdate;
let updateActionError;

function preferencesUnavailable(error) {
	preferencesKnown = false;
	if (!state.appSettingsSnapshot) {
		byId('admin-update-channel').value = '';
		byId('admin-update-automatic').indeterminate = true;
	}
	for (const id of [
		'admin-update-channel',
		'admin-update-automatic',
		'admin-update-check',
		'admin-update-download',
		'admin-update-install'
	])
		byId(id).disabled = true;
	byId('admin-settings-retry').hidden = !error;
	settingsMessage(
		error
			? `Update preferences could not be read. ${message(error)}`
			: 'Loading update preferences…',
		!!error
	);
}

async function loadPreferences() {
	if (preferencesRead) return preferencesRead;
	const previous = state.appSettingsSnapshot;
	preferencesUnavailable();
	preferencesRead = (async () => {
		try {
			renderAdminSettings(await state.api.appSettings());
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
	try {
		renderDesktop(await state.api.desktopStatus());
		byId('admin-desktop-retry').hidden = true;
	} catch (error) {
		byId('admin-desktop-section').hidden = false;
		byId('admin-desktop-install').hidden = true;
		byId('admin-desktop-retry').hidden = false;
		setText('admin-desktop-status', `Menu status could not be read. ${message(error)}`);
		byId('admin-desktop-status').className = 'error-note';
		byId('admin-desktop-status').setAttribute('role', 'alert');
	}
}

function renderDesktop(status) {
	byId('admin-desktop-section').hidden = !status.supported;
	byId('admin-desktop-install').hidden = !status.supported;
	byId('admin-desktop-status').className = 'help-text';
	byId('admin-desktop-status').setAttribute('role', 'status');
	setText('admin-desktop-path', status.appImage);
	setText(
		'admin-desktop-status',
		status.replacesExistingCopy
			? `The menu copy may be newer. Replace it only if you want to use this running version (${status.version}).`
			: status.installed
				? status.runningInstalledCopy
					? 'Installed.'
					: 'Installed. You’re running a different app copy.'
				: 'Not installed in your application menu.'
	);
	setText(
		'admin-desktop-install',
		status.replacesExistingCopy
			? `Replace menu copy with ${status.version}`
			: status.installed
				? 'Refresh menu entry'
				: 'Add to application menu'
	);
}

export function settingsMessage(value, error = false) {
	const element = byId('admin-settings-message');
	element.textContent = value || '';
	element.hidden = !value;
	element.className = error ? 'error-note' : 'help-text';
	element.setAttribute('role', error ? 'alert' : 'status');
	if (value) byId('admin-update-status').hidden = true;
}

function renderUpdateNotice(update, busy) {
	const action = {
		available: 'Download update',
		ready: 'Restart Admin'
	}[update.phase];
	const label = {
		available: `Admin ${update.availableVersion} is available.`,
		downloading: `Downloading Admin ${update.availableVersion}…`,
		ready: `Admin ${update.availableVersion} is ready to install.`
	}[update.phase];
	const notice = byId('admin-update-notice');
	notice.hidden = !update.supported || !update.availableVersion || !label ||
		dismissedUpdate === `${update.availableVersion}:${update.phase}`;
	if (notice.hidden) return;
	const status = byId('admin-update-notice-text');
	const text = update.error || updateActionError || label;
	if (status.textContent !== text) status.textContent = text;
	const button = byId('admin-update-notice-action');
	button.hidden = !action;
	button.disabled = busy || (update.phase === 'ready' && desktopAction);
	button.textContent = action ?? '';
}

export function renderAdminSettings(snapshot) {
	const wasUnknown = !preferencesKnown;
	preferencesKnown = true;
	byId('admin-update-automatic').indeterminate = false;
	byId('admin-settings-retry').hidden = true;
	if (wasUnknown) settingsMessage('');
	const previous = state.appSettingsSnapshot?.update;
	if (
		previous &&
		(previous.phase !== snapshot.update.phase || previous.error !== snapshot.update.error)
	)
		settingsMessage('');
	state.appSettingsSnapshot = snapshot;
	const { settings, update } = snapshot;
	if (!preferencesDirty) {
		byId('admin-update-channel').value = settings.updates.channel;
		byId('admin-update-automatic').checked = settings.updates.automatic;
	}
	setText('admin-app-version', `Version ${update.version}`);
	setText('admin-update-automatic-help', update.preview
		? 'Restart from the update notice to replace this preview.'
		: 'Downloaded updates install when Admin closes.');
	setText(
		'admin-update-channel-help',
		{
			stable: '',
			beta: 'Includes beta releases, which may have unfinished features.',
			alpha: 'Includes experimental alpha and beta releases.'
		}[byId('admin-update-channel').value]
	);
	byId('admin-update-channel-help').hidden = !byId('admin-update-channel-help').textContent;
	const busy = updateAction || ['checking', 'downloading', 'installing'].includes(update.phase);
	renderUpdateNotice(update, busy);
	byId('admin-desktop-install').disabled =
		desktopAction || ['ready', 'installing'].includes(update.phase);
	byId('admin-desktop-update-notice').hidden = !['ready', 'installing'].includes(update.phase);
	for (const id of ['admin-update-channel', 'admin-update-automatic']) byId(id).disabled = busy;
	byId('admin-update-check').disabled = busy || !update.supported || update.phase === 'ready';
	byId('admin-update-check').hidden =
		!update.supported || ['available', 'ready', 'downloading', 'installing'].includes(update.phase);
	byId('admin-update-download').hidden = update.phase !== 'available';
	byId('admin-update-download').disabled = busy;
	byId('admin-update-install').hidden = update.phase !== 'ready';
	byId('admin-update-install').disabled = busy || desktopAction;
	const status = byId('admin-update-status');
	status.textContent =
		update.error ||
		update.unavailableReason ||
		{
			idle: update.checkedAt
				? `No newer update found on the ${settings.updates.channel} channel.`
				: '',
			checking: `Checking the ${settings.updates.channel} channel…`,
			available: `Admin ${update.availableVersion} is available.`,
			downloading: `Downloading Admin ${update.availableVersion}…`,
			ready: update.preview
				? `Admin ${update.availableVersion} is ready. Restart Admin to install it.`
				: `Admin ${update.availableVersion} is ready. It will install when Admin closes.`,
			installing: 'Restarting Admin to install its update…'
		}[update.phase];
	status.className = update.error ? 'error-note' : 'help-text';
	status.hidden = !status.textContent || !byId('admin-settings-message').hidden;
	status.setAttribute('role', update.error ? 'alert' : 'status');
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
	if (section === 'connections') byId('hosting-manager').scrollIntoView({ block: 'start' });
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

async function updateOperation(action) {
	if (updateAction) return;
	updateAction = true;
	updateActionError = undefined;
	settingsMessage('');
	if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
	try {
		const result = await action();
		if (result) renderAdminSettings(result);
	} catch (error) {
		updateActionError = message(error);
		settingsMessage(updateActionError, true);
	} finally {
		updateAction = false;
		if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
	}
}

export function bindAdminSettingsEvents() {
	preferencesUnavailable();
	byId('admin-settings-retry').addEventListener('click', () => void loadPreferences());
	byId('admin-desktop-retry').addEventListener('click', () => void loadDesktop());
	byId('admin-desktop-install').addEventListener('click', async () => {
		if (desktopAction) return;
		desktopAction = true;
		byId('admin-desktop-install').disabled = true;
		byId('admin-desktop-status').className = 'help-text';
		setText('admin-desktop-status', 'Installing the menu entry and application copy…');
		try {
			renderDesktop(await state.api.installDesktop());
		} catch (error) {
			byId('admin-desktop-status').className = 'error-note';
			byId('admin-desktop-status').setAttribute('role', 'alert');
			setText('admin-desktop-status', message(error));
		} finally {
			desktopAction = false;
			if (state.appSettingsSnapshot) renderAdminSettings(state.appSettingsSnapshot);
		}
	});
	for (const button of all('[data-admin-settings]'))
		button.addEventListener('click', () => void openAdminSettings());
	byId('admin-settings-back').addEventListener('click', closeAdminSettings);
	const savePreferences = () => {
		if (updateAction || !preferencesKnown) return;
		preferencesDirty = true;
		void updateOperation(async () => {
			let snapshot;
			try {
				snapshot = await state.api.saveAppSettings({
					updates: {
						channel: byId('admin-update-channel').value,
						automatic: byId('admin-update-automatic').checked
					}
				});
			} catch (error) {
				preferencesDirty = false;
				throw error;
			}
			preferencesDirty = false;
			settingsMessage('Saved.');
			return snapshot;
		});
	};
	for (const id of ['admin-update-channel', 'admin-update-automatic'])
		byId(id).addEventListener('change', savePreferences);
	byId('admin-updates-form').addEventListener('submit', (event) => {
		event.preventDefault();
		savePreferences();
	});
	byId('admin-update-check').addEventListener('click', () => {
		if (preferencesKnown) void updateOperation(() => state.api.checkAppUpdate());
	});
	byId('admin-update-download').addEventListener('click', () => {
		if (preferencesKnown) void updateOperation(() => state.api.downloadAppUpdate());
	});
	byId('admin-update-install').addEventListener('click', () => {
		if (preferencesKnown) void updateOperation(() => state.api.installAppUpdate());
	});
	byId('admin-update-notice-action').addEventListener('click', () => {
		const phase = state.appSettingsSnapshot?.update.phase;
		if (phase === 'available') void updateOperation(() => state.api.downloadAppUpdate());
		else if (phase === 'ready') void updateOperation(() => state.api.installAppUpdate());
	});
	byId('admin-update-notice-dismiss').addEventListener('click', () => {
		const { update } = state.appSettingsSnapshot;
		dismissedUpdate = `${update.availableVersion}:${update.phase}`;
		byId('admin-update-notice').hidden = true;
	});
	state.api.onAppUpdate?.(renderAdminSettings);
	void loadPreferences();
}
