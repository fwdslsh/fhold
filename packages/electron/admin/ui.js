import { isRunning, known, readinessResult } from './model.js';
import { loadProviders, renderReadiness } from './providers.js';
import { renderRuntimeControls } from './runtime.js';
import { refresh, render } from './snapshot.js';
import { managedFormIds, state, viewMeta } from './state.js';
import { renderInstallationReadiness } from './instances.js';
import {
	instanceCapability,
	instancePresentation,
	selectedLogOptions
} from './instance-presentation.js';
import {
	bindDetailNavigation,
	openDetail,
	resetDetails,
	renderLocation,
	rememberNavigation
} from './navigation.js';

export const byId = (id) => document.getElementById(id);

export const all = (selector) => [...document.querySelectorAll(selector)];

// The same sprite, hit area and accessible name for generated row actions.
export function setIconButton(button, icon, label) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('class', 'icon');
	svg.setAttribute('aria-hidden', 'true');
	const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
	use.setAttribute('href', `#icon-${icon}`);
	svg.append(use);
	button.className = 'icon-button';
	button.setAttribute('aria-label', label);
	button.title = label;
	button.replaceChildren(svg);
}

export function message(error) {
	return (error instanceof Error ? error.message : String(error)).replace(
		/^Error invoking remote method (?:'admin:[\w-]+'|admin:[\w-]+): (?:Error: )?/,
		''
	);
}

export function setText(id, value) {
	byId(id).textContent = value;
}

export function setTechnicalOutput(id, value = '') {
	const output = byId(id);
	output.value = value;
	const disclosure = output.closest?.('details.technical-disclosure');
	if (!disclosure) return;
	disclosure.hidden = !value;
	if (!value) disclosure.open = false;
}

export function setBadge(element, text, tone = 'neutral') {
	element.textContent = text;
	element.className = `status-badge ${tone}`;
}

const statusTimers = new WeakMap();
// Finished success notices and the control that caused each one.
const transientStatuses = new Map();
/** Successful notices hide after this many milliseconds unless persistent. */
export const NOTICE_DURATION = 3500;

function actionStatus(source, value, tone) {
	const owner =
		source?.tagName === 'FORM'
			? source
			: source?.form ||
				source?.closest?.('form') ||
				source?.closest?.(
					'[data-action-feedback], dialog, [data-detail-page], [data-view-panel]'
				) ||
				byId(`view-${state.currentView}`);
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
		// A dialog keeps its result beside the fixed footer, never below it.
		const footer =
			owner && [...owner.children].find((item) => item.classList?.contains('dialog-footer'));
		if (footer) footer.before(status);
		else if (owner) owner.append(status);
		else button.insertAdjacentElement('afterend', status);
	}
	status.className = `action-status ${tone}`;
	delete status.dataset.pendingServiceAction;
	clearTimeout(statusTimers.get(status));
	status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
	status.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
	status.hidden = !value;
	status.textContent = value;
	// Keep the outcome beside the action that produced it.
	// Do not move keyboard focus or scroll for background/progress messages.
	if (value && tone === 'error' && status.getClientRects().length)
		status.scrollIntoView({ block: 'nearest' });
	return status;
}

/** A finished notice stays with its trigger; navigation never carries it to another page. */
export function clearTransientNotices() {
	for (const [status, trigger] of transientStatuses) {
		if (trigger?.checkVisibility?.()) continue;
		clearTimeout(statusTimers.get(status));
		status.hidden = true;
		transientStatuses.delete(status);
	}
}

export function notice(value, tone = 'success', options = {}) {
	const localStatus =
		value || options.statusTarget ? actionStatus(options.statusTarget, value, tone) : undefined;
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
		wizardStatus.className = tone === 'error' ? 'error-note' : 'help-text';
		wizardStatus.setAttribute('role', tone === 'error' ? 'alert' : 'status');
	}
	element.className = `notice ${tone}`;
	// An operation still belongs to its original task after navigation. Never
	// promote its result into an unrelated page's global alert.
	element.hidden = !!wizardStatus || !!localStatus;
	if (tone === 'error') {
		element.setAttribute('role', 'alert');
		element.setAttribute('aria-live', 'assertive');
		setText('notice-icon', '!');
	} else {
		element.setAttribute('role', 'status');
		element.setAttribute('aria-live', 'polite');
		setText('notice-icon', tone === 'success' ? '✓' : '●');
	}
	if (localStatus) transientStatuses.delete(localStatus);
	if (tone === 'success' && options.persist !== true) {
		if (localStatus) {
			transientStatuses.set(localStatus, options.statusTarget);
			statusTimers.set(
				localStatus,
				setTimeout(() => {
					localStatus.hidden = true;
					transientStatuses.delete(localStatus);
				}, NOTICE_DURATION)
			);
		}
		state.noticeTimer = setTimeout(() => {
			element.hidden = true;
		}, NOTICE_DURATION);
	}
	return localStatus;
}

let activeBusyRegion;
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
	if (value) activeBusyRegion = busyRegion;
	activeBusyRegion?.setAttribute('aria-busy', String(value));
	if (!value) activeBusyRegion = undefined;
	if (value) {
		state.disabledButtons = all('button').map((button) => ({ button, disabled: button.disabled }));
		for (const { button } of state.disabledButtons) {
			if (
				!button.matches?.(
					'[data-view], [data-view-target], [data-detail-target], .detail-back, #page-location button, [data-admin-settings]'
				)
			)
				button.disabled = true;
		}
	} else {
		for (const { button, disabled } of state.disabledButtons) button.disabled = disabled;
		state.disabledButtons = [];
		for (const formId of managedFormIds) setFormDirty(formId, state.dirtyForms.has(formId));
		if (!byId('install-section').hidden || !byId('instance-import-section').hidden)
			renderInstallationReadiness(state.installationReadiness);
		if (state.currentSnapshot) renderRuntimeControls(state.currentSnapshot);
	}
	byId('instance-picker').disabled = value || !!state.knowledgeOpening;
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

/**
 * Keeps each validation message under its field as an `error-note`. The native
 * bubble covers the help text and disappears.
 */
export function inlineValidation(fields, form = fields) {
	fields.addEventListener(
		'invalid',
		(event) => {
			const input = event.target;
			if (!input.id) return;
			event.preventDefault();
			let note = byId(`${input.id}-error`);
			if (!note) {
				note = document.createElement('p');
				note.id = `${input.id}-error`;
				note.className = 'error-note';
				note.setAttribute('role', 'alert');
				note.dataset.inlineValidation = '';
				(input.closest('.field') || input).after(note);
				input.setAttribute(
					'aria-describedby',
					[note.id, input.getAttribute('aria-describedby')].filter(Boolean).join(' ')
				);
			}
			note.textContent =
				input.validity.patternMismatch && input.title ? input.title : input.validationMessage;
			note.hidden = false;
			if (form.querySelector('input:invalid, select:invalid, textarea:invalid') !== input) return;
			for (const panel of all('details:not([open])')) if (panel.contains(input)) panel.open = true;
			input.focus();
		},
		true
	);
	for (const eventName of ['input', 'change'])
		fields.addEventListener(eventName, () => {
			// One edit can correct another field, such as a name derived from a label.
			for (const note of fields.querySelectorAll('[data-inline-validation]'))
				if (byId(note.id.slice(0, -'-error'.length))?.validity.valid) note.hidden = true;
		});
	form.addEventListener('reset', () => {
		for (const note of fields.querySelectorAll('[data-inline-validation]')) note.hidden = true;
	});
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
		if (
			!control.id ||
			control.hasAttribute('data-transient') ||
			!['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName)
		) continue;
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

// The one editor footer: Cancel and "Save changes" stay visible; a commit button
// marked `data-draft-action` is available only while its form has unsaved edits.
export function setFormDirty(id, dirty) {
	if (dirty) state.dirtyForms.add(id);
	else state.dirtyForms.delete(id);
	const form = byId(id);
	form.dataset.dirty = String(dirty);
	for (const button of form.querySelectorAll('[data-draft-action]')) button.disabled = !dirty;
}

export function setFormClean(id) {
	setFormDirty(id, false);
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
	if (ready && name === 'provider' && !state.awaitingSetupFinish) return;
	const enteringKnowledge = name === 'knowledge' && state.currentView !== name;
	if (options.reset === true) resetDetails(byId(`view-${name}`));
	if (state.currentView !== name) {
		byId('overview-model-options')?.hidePopover?.();
		byId('notice').hidden = true;
		for (const input of all(`#view-${state.currentView} input[data-transient]`))
			input.value = '';
	}
	state.currentView = name;
	document.body.dataset.activeView = name;
	byId('knowledge-fields').hidden = name !== 'knowledge';
	for (const panel of all('[data-view-panel]')) panel.hidden = panel.dataset.viewPanel !== name;
	clearTransientNotices();
	for (const button of all('[data-view]')) {
		const active = button.dataset.view === name;
		button.setAttribute('aria-current', active ? 'page' : 'false');
	}
	const meta = viewMeta[name];
	const overview = name === 'overview' && ready;
	byId('instance-page-header').hidden = overview || name === 'knowledge';
	if (overview) {
		setText('overview-name', 'Overview');
	}
	setText('view-title', lifecycle === 'setup-incomplete' ? 'Connect your AI' : meta.title);
	renderLocation();
	if (options.history !== false) rememberNavigation();
	if (options.focus === true) {
		const view = byId(`view-${name}`);
		const heading = [...view.querySelectorAll('h2[tabindex="-1"]')].find((node) =>
			node.checkVisibility?.()
		);
		const focusTarget = heading || byId(name === 'knowledge' ? 'main-content' : overview ? 'overview-name' : 'view-title');
		focusTarget.focus();
		byId('workspace').scrollTo({ top: 0, left: 0 });
		byId('app-shell').scrollIntoView({ block: 'start' });
	}
	// Navigation opens native access once. Snapshot renders must not reload the
	// browser or repeatedly retry a failed launch.
	if (enteringKnowledge && instanceCapability('data.knowledgeUi').supported)
		void openKnowledgeTask();
	if (name === 'provider' && lifecycle !== 'not-installed') void loadProviders(false);
	if (
		overview &&
		state.api?.operation &&
		!state.providerLoadError &&
		known(state.currentSnapshot?.services)?.some(
			(service) => service.name === 'assistant' && isRunning(service)
		)
	) void loadProviders(false);
}

async function openKnowledgeTask() {
	if (state.knowledgeOpening || !instanceCapability('data.knowledgeUi').supported) return;
	state.knowledgeOpening = true;
	byId('instance-picker').disabled = true;
	const status = byId('knowledge-status');
	const retry = byId('knowledge-retry');
	const retryFocused = document.activeElement === retry;
	status.hidden = false;
	status.setAttribute('role', 'status');
	setText('knowledge-message', 'Opening knowledge…');
	byId('knowledge-message').className = 'loading-status';
	if (retryFocused) {
		status.tabIndex = -1;
		status.focus({ preventScroll: true });
	}
	retry.hidden = true;
	byId('knowledge-viewport').hidden = true;
	try {
		await state.api.openKnowledge();
		if (!instanceCapability('data.knowledgeUi').supported) return;
		if (document.activeElement === status)
			document.querySelector('[data-view="knowledge"]').focus({ preventScroll: true });
		status.hidden = true;
		byId('knowledge-viewport').hidden = false;
	} catch (error) {
		if (!instanceCapability('data.knowledgeUi').supported) return;
		status.setAttribute('role', 'alert');
		setText('knowledge-message', message(error));
		byId('knowledge-message').className = 'error-note';
		retry.hidden = false;
		if (document.activeElement === status) retry.focus({ preventScroll: true });
	} finally {
		state.knowledgeOpening = false;
		byId('instance-picker').disabled = state.operationInFlight;
	}
}

export function renderKnowledgeAvailability(snapshot) {
	const capability = instanceCapability('data.knowledgeUi', snapshot);
	const note = byId('knowledge-fields-unavailable');
	const wasUnavailable = !note.hidden;
	note.hidden = capability.supported;
	note.textContent = capability.supported
		? ''
		: capability.reason || 'Knowledge is unavailable on this host.';
	if (!capability.supported) {
		// The native view measures this slot. Hide it before showing the unavailable state.
		byId('knowledge-viewport').hidden = true;
		byId('knowledge-status').hidden = true;
	} else if (
		wasUnavailable &&
		state.currentView === 'knowledge' &&
		!byId('app-shell').hidden
	) {
		void openKnowledgeTask();
	}
}

export function showConnectionApp(name) {
	if (!['opencode', 'codex', 'discord', 'slack', 'mcp'].includes(name)) return;
	showView('connections');
	openDetail(`${name}-connection`);
}

let logRead = 0;
let loadedLogScope = '';
let loadedLogTarget;
async function loadRecentLogs() {
	if (!instanceCapability('host.logs').supported) return;
	const request = ++logRead;
	const target = JSON.stringify(state.currentSnapshot?.identity.ref);
	if (loadedLogTarget !== target) {
		loadedLogScope = '';
		byId('logs').value = '';
		byId('logs').hidden = false;
		byId('logs-error').hidden = true;
		loadedLogTarget = target;
	}
	const options = selectedLogOptions() || {};
	const scope = [options.type || 'Services', options.revision, options.container]
		.filter(Boolean)
		.join(' · ');
	const button = byId('load-logs');
	button.disabled = true;
	byId('retry-logs').disabled = true;
	const label = byId('logs-scope');
	label.textContent = loadedLogScope
		? `Refreshing… Previous output: ${loadedLogScope}`
		: 'Loading logs…';
	label.className = 'loading-status';
	try {
		const logs = await state.api.operation('host.logs', { tail: 250, ...options });
		if (request !== logRead || target !== JSON.stringify(state.currentSnapshot?.identity.ref))
			return;
		byId('logs').value = logs || 'No recent log entries.';
		loadedLogScope = `${scope} · ${new Date().toLocaleTimeString()}`;
		label.textContent = loadedLogScope;
		byId('logs').hidden = false;
		if (document.activeElement === byId('retry-logs')) button.focus();
		byId('logs-error').hidden = true;
	} catch (error) {
		if (request !== logRead || target !== JSON.stringify(state.currentSnapshot?.identity.ref))
			return;
		// One error with its retry. Earlier output stays; an empty box does not.
		label.textContent = loadedLogScope ? `Previous output: ${loadedLogScope}` : '';
		byId('logs').hidden = !loadedLogScope;
		byId('logs-error-message').textContent = `Logs could not be loaded. ${message(error)}`;
		byId('logs-error').hidden = false;
	} finally {
		if (request === logRead) {
			button.disabled = false;
			byId('retry-logs').disabled = false;
			label.className = 'help-text';
		}
	}
}

export function bindUiEvents() {
	bindDetailNavigation((name, options = {}) =>
		showView(name, { focus: true, history: false, reset: true, ...options })
	);
	for (const scope of all('[data-navigation]'))
		scope.addEventListener('detail-change', clearTransientNotices);
	byId('knowledge-retry').addEventListener('click', () => void openKnowledgeTask());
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
		setFormDirty(formId, state.dirtyForms.has(formId));
		for (const eventName of ['input', 'change']) {
			byId(formId).addEventListener(eventName, () => {
				if (!state.renderingSnapshot) setFormDirty(formId, true);
			});
		}
	}

	for (const button of all('[data-view]')) {
		button.addEventListener('click', () => {
			if (button.dataset.view === 'provider')
				document.dispatchEvent(new CustomEvent('provider-route', { detail: null }));
			showView(button.dataset.view, {
				focus: true,
				reset: true
			});
		});
	}

	for (const button of all('[data-view-target]')) {
		button.addEventListener('click', () => {
			if (button.dataset.viewTarget === 'provider')
				document.dispatchEvent(new CustomEvent('provider-route', { detail: null }));
			showView(button.dataset.viewTarget, {
				focus: true,
				reset: true,
				history: !button.dataset.sectionTarget
			});
			const section = button.dataset.sectionTarget ? byId(button.dataset.sectionTarget) : null;
			if (
				section &&
				section.closest('[data-view-panel]')?.dataset.viewPanel === state.currentView
			) {
				openDetail(section.id);
			}
		});
	}

	byId('load-logs').addEventListener('click', () => void loadRecentLogs());
	byId('retry-logs').addEventListener('click', () => void loadRecentLogs());
	byId('recent-logs').addEventListener('detail-open', () => void loadRecentLogs());
	for (const id of ['log-source', 'log-revision', 'log-container'])
		byId(id).addEventListener('change', () => void loadRecentLogs());
}
