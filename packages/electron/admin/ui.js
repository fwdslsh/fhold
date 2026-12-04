import { readinessResult } from './model.js';
import { renderReadiness } from './providers.js';
import { renderRuntimeControls } from './runtime.js';
import { refresh, render } from './snapshot.js';
import { managedFormIds, state, viewMeta } from './state.js';
import { renderInstallationReadiness } from './instances.js';
import {
	instanceCapability,
	instancePresentation,
	selectedLogOptions
} from './instance-presentation.js';
import { bindDetailNavigation, openDetail, resetDetails } from './navigation.js';

export const byId = (id) => document.getElementById(id);

export const all = (selector) => [...document.querySelectorAll(selector)];

export function message(error) {
	return error instanceof Error ? error.message : String(error);
}

export function setText(id, value) {
	byId(id).textContent = value;
}

export function setBadge(element, text, tone = 'neutral') {
	element.textContent = text;
	element.className = `status-badge ${tone}`;
}

function actionStatus(source, value, tone) {
	const owner =
		source?.tagName === 'FORM'
			? source
			: source?.form || source?.closest?.('form') || source?.closest?.('[data-action-feedback]');
	const button = source?.tagName === 'BUTTON' ? source : undefined;
	if (!owner && !button) return;
	let status = owner
		? [...owner.children].find((element) => element.hasAttribute('data-action-status'))
		: button.nextElementSibling?.hasAttribute('data-action-status')
			? button.nextElementSibling
			: undefined;
	if (!status && !value) return;
	if (!status) {
		status = document.createElement('p');
		status.setAttribute('data-action-status', '');
		if (owner) owner.append(status);
		else button.insertAdjacentElement('afterend', status);
	}
	status.className = `action-status ${tone}`;
	status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
	status.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
	status.hidden = !value;
	status.textContent = value;
	// Keep the outcome at its action, not in the unrelated mobile sidebar.
	// Do not move keyboard focus or scroll for background/progress messages.
	if (value && tone !== 'progress' && status.getClientRects().length)
		status.scrollIntoView({ block: 'nearest' });
	return status;
}

export function notice(value, tone = 'success', options = {}) {
	const localStatus =
		value || options.statusTarget ? actionStatus(options.statusTarget, value, tone) : undefined;
	if (!value && !options.statusTarget)
		for (const status of all('[data-action-status]')) {
			status.hidden = true;
			status.textContent = '';
		}
	const element = byId('notice');
	const wizardStatus = !byId('install-section').hidden
		? byId('install-status')
		: !byId('instance-import-section').hidden
			? byId('instance-import-status')
			: undefined;
	clearTimeout(state.noticeTimer);
	byId('install-status').hidden = true;
	byId('instance-import-status').hidden = true;
	if (!value) {
		element.hidden = true;
		return;
	}
	setText('notice-message', value);
	const localVisible = Boolean(
		localStatus && !localStatus.hidden && localStatus.getClientRects().length
	);
	if (wizardStatus && !localVisible) {
		wizardStatus.textContent = value;
		wizardStatus.hidden = false;
		wizardStatus.className = `help-text${tone === 'error' ? ' danger-text' : ''}`;
		wizardStatus.setAttribute('role', tone === 'error' ? 'alert' : 'status');
	}
	element.className = `notice ${tone}`;
	element.hidden = !!wizardStatus || localVisible;
	if (tone === 'error') {
		element.setAttribute('role', 'alert');
		element.setAttribute('aria-live', 'assertive');
		setText('notice-icon', '!');
	} else {
		element.setAttribute('role', 'status');
		element.setAttribute('aria-live', 'polite');
		setText('notice-icon', tone === 'success' ? '✓' : '●');
	}
	if (tone === 'success' && options.persist !== true) {
		state.noticeTimer = setTimeout(() => {
			element.hidden = true;
		}, 3500);
	}
}

export function setBusy(value) {
	state.operationInFlight = value;
	document.body.dataset.busy = String(value);
	const busyRegion = state.adminSettingsOpen
		? byId('admin-settings')
		: !byId('install-section').hidden
			? byId('install-section')
			: !byId('instance-import-section').hidden
				? byId('instance-import-section')
				: !byId('instance-welcome').hidden
					? byId('instance-welcome')
					: byId('main-content');
	busyRegion?.setAttribute('aria-busy', String(value));
	if (value) {
		state.disabledButtons = all('button').map((button) => ({ button, disabled: button.disabled }));
		for (const { button } of state.disabledButtons) button.disabled = true;
	} else {
		for (const { button, disabled } of state.disabledButtons) button.disabled = disabled;
		state.disabledButtons = [];
		if (!byId('install-section').hidden || !byId('instance-import-section').hidden)
			renderInstallationReadiness(state.installationReadiness);
		if (state.currentSnapshot) renderRuntimeControls(state.currentSnapshot);
	}
	byId('instance-picker').disabled = value;
}

export async function operation(
	progress,
	action,
	success = `${progress} complete.`,
	{ quiet = false, statusTarget = document.activeElement } = {}
) {
	if (state.operationInFlight) return undefined;
	setBusy(true);
	if (!quiet) notice(`${progress}…`, 'progress', { persist: true, statusTarget });
	try {
		const result = await action();
		if (readinessResult(result)) {
			state.lastReadiness = result;
			renderReadiness(result);
			if (!result.ok) {
				if (!quiet) notice('', 'success', { statusTarget });
				return undefined;
			}
		}
		if (result?.identity && result?.operations) render(result);
		if (!quiet) notice(success, 'success', { statusTarget });
		return result;
	} catch (error) {
		if (!quiet) notice(message(error), 'error', { persist: true, statusTarget });
		return undefined;
	} finally {
		setBusy(false);
	}
}

export function setOptions(select, values, selected) {
	select.replaceChildren();
	for (const entry of values) {
		const option = document.createElement('option');
		option.value = typeof entry === 'string' ? entry : entry.value;
		option.textContent = typeof entry === 'string' ? entry : entry.label;
		select.append(option);
	}
	if (selected !== undefined && [...select.options].some((option) => option.value === selected)) {
		select.value = selected;
	}
}

export function formDraft(form) {
	const values = {};
	for (const control of form.elements ||
		form.querySelectorAll('input[id], select[id], textarea[id]')) {
		if (!control.id || !['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName)) continue;
		values[control.id] =
			control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)
				? { checked: control.checked }
				: { value: control.value };
	}
	return values;
}

export function captureDirtyForms() {
	return Object.fromEntries(
		managedFormIds.filter((id) => state.dirtyForms.has(id)).map((id) => [id, formDraft(byId(id))])
	);
}

export function restoreDirtyForms(drafts) {
	for (const [formId, values] of Object.entries(drafts)) {
		for (const [id, state] of Object.entries(values)) {
			const control = byId(id);
			if (!control || (!byId(formId).contains(control) && control.form !== byId(formId))) continue;
			if ('checked' in state && control instanceof HTMLInputElement)
				control.checked = state.checked;
			else if ('value' in state) control.value = state.value;
		}
	}
}

export function setFormClean(id) {
	state.dirtyForms.delete(id);
}

export function setSkipTarget(id) {
	byId('skip-link').setAttribute('href', `#${id}`);
}

export function showView(name, options = {}) {
	if (!viewMeta[name]) return;
	const lifecycle =
		state.currentSnapshot?.lifecycle?.state === 'known'
			? state.currentSnapshot.lifecycle.value
			: undefined;
	const ready = lifecycle === 'ready' || lifecycle === 'deployed';
	if (!ready && name !== 'provider') return;
	const enteringKnowledge = name === 'knowledge' && state.currentView !== name;
	if (state.currentView !== name || options.focus === true) resetDetails(byId(`view-${name}`));
	if (state.currentView !== name && !byId('notice').className.includes('error')) notice('');
	state.currentView = name;
	document.body.dataset.activeView = name;
	byId('knowledge-fields').hidden = name !== 'knowledge';
	for (const panel of all('[data-view-panel]')) panel.hidden = panel.dataset.viewPanel !== name;
	for (const button of all('[data-view]')) {
		const active = button.dataset.view === name;
		button.setAttribute('aria-current', active ? 'page' : 'false');
	}
	const meta = viewMeta[name];
	const overview = name === 'overview' && ready;
	byId('instance-page-header').hidden = overview;
	if (overview) {
		const instance = instancePresentation(state.currentSnapshot);
		setText('overview-name', instance.name);
		setText('overview-location', instance.location);
	}
	setText('mobile-navigation-label', `Navigation · ${meta.title}`);
	if (window.matchMedia?.('(max-width: 700px)').matches) byId('mobile-navigation').open = false;
	setText('view-kicker', lifecycle === 'setup-incomplete' ? 'SETUP IN PROGRESS' : meta.kicker);
	setText('view-title', lifecycle === 'setup-incomplete' ? 'Connect your AI' : meta.title);
	setText(
		'view-description',
		lifecycle === 'setup-incomplete'
			? 'Choose a provider and verify that your agent can respond.'
			: meta.description
	);
	byId('view-description').hidden = !byId('view-description').textContent;
	if (options.focus === true) byId(overview ? 'overview-name' : 'view-title').focus();
	// Navigation opens native access once. Snapshot renders must not reload the
	// browser or repeatedly retry a failed launch.
	if (enteringKnowledge && instanceCapability('data.knowledgeUi').supported)
		void operation('Opening AKM UI', () => state.api.openKnowledge(), '');
}

export function showConnectionApp(name) {
	if (!['opencode', 'claude', 'codex', 'discord', 'slack', 'mcp'].includes(name)) return;
	showView('connections');
	openDetail(`${name}-connection`);
}

export function bindUiEvents() {
	bindDetailNavigation();
	const narrow = window.matchMedia?.('(max-width: 700px)');
	if (narrow) {
		const update = () => {
			byId('mobile-navigation').open = !narrow.matches;
		};
		update();
		narrow.addEventListener('change', update);
	}
	byId('dismiss-notice').addEventListener('click', () => notice(''));

	byId('retry-snapshot').addEventListener('click', () => {
		byId('error-state').hidden = true;
		byId('loading-state').hidden = false;
		void refresh();
	});

	byId('skip-link').addEventListener('click', () => {
		const id = byId('skip-link').getAttribute('href')?.slice(1);
		queueMicrotask(() => byId(id)?.focus());
	});

	for (const formId of managedFormIds) {
		for (const eventName of ['input', 'change']) {
			byId(formId).addEventListener(eventName, () => {
				if (!state.renderingSnapshot) state.dirtyForms.add(formId);
			});
		}
	}

	for (const button of all('[data-view]')) {
		button.addEventListener('click', () => showView(button.dataset.view, { focus: true }));
	}

	for (const button of all('[data-view-target]')) {
		button.addEventListener('click', () => {
			showView(button.dataset.viewTarget, { focus: true });
			const section = button.dataset.sectionTarget ? byId(button.dataset.sectionTarget) : null;
			if (
				section &&
				section.closest('[data-view-panel]')?.dataset.viewPanel === state.currentView
			) {
				openDetail(section.id);
			}
		});
	}

	byId('load-logs').addEventListener('click', async () => {
		const logs = await operation(
			'Loading recent logs',
			() => state.api.operation('host.logs', { tail: 250, ...selectedLogOptions() }),
			'Recent logs loaded.'
		);
		if (typeof logs === 'string') byId('logs').value = logs || 'No recent log entries.';
	});
}
