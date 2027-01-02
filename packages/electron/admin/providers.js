import {
	rememberNavigation,
	renderLocation,
	navigationOrigin,
	returnToNavigation
} from './navigation.js';
import { promptVisible } from './model.js';
import { instanceCapability } from './instance-presentation.js';
import { refresh } from './snapshot.js';
import { renderPhase } from './runtime.js';
import { state } from './state.js';
import { all, byId, message, notice, setBusy, setOptions, showView, setIconButton } from './ui.js';

const text = (id, value) => {
	if (byId(id)) {
		byId(id).textContent = value;
		if (
			[
				'provider-model-help',
				'provider-use-help',
				'provider-editor-message',
				'provider-access-message',
				'provider-account-help'
			].includes(id)
		)
			byId(id).hidden = !value;
	}
};
const hide = (id, value) => {
	if (byId(id)) byId(id).hidden = value;
};
const field = (id) => byId(id)?.value || '';
// Target-bound async work must never compare a local home path: cloud instances
// have no home and two different cloud targets would otherwise both be undefined.
const home = () => JSON.stringify(state.currentSnapshot?.identity?.ref || null);
const selectedId = () => state.providerEditor?.provider || field('provider');
const endpointPresets = {
	ollama: { name: 'Ollama', placeholder: 'http://server-address:11434/v1' },
	lmstudio: { name: 'LM Studio', placeholder: 'http://server-address:1234/v1' },
	'llama.cpp': { name: 'llama.cpp', placeholder: 'http://server-address:8080/v1' }
};

export function providerById(id) {
	return state.providerSummaries.find((provider) => provider.id === id);
}

function setStatus(id, title, detail, tone = 'neutral') {
	const status = byId(id);
	if (!status) return;
	status.hidden = false;
	status.className = `inline-status ${tone}`;
	status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
	status.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
	const heading = document.createElement('strong');
	heading.textContent = title;
	const description = document.createElement('span');
	description.textContent = detail;
	status.replaceChildren(heading, ...(detail ? [description] : []));
}

function accountEvidence(provider) {
	if (provider.disabled) return 'Disabled';
	if (provider.authenticated) return 'Sign-in saved';
	if (provider.configured) return 'Configured';
	return provider.connected ? 'Available' : 'Not set up';
}

export function renderProviderAvailability() {
	const capability = instanceCapability('agent.providers');
	const accessible = capability.supported;
	const ready =
		accessible &&
		state.providersLoaded &&
		!state.providerInventoryUnavailable &&
		!state.providerLoadError;
	renderOverviewModel(ready, capability);
	hide('provider-fields', !ready);
	if (byId('provider-fields')) byId('provider-fields').disabled = !ready;
	hide('provider-agent-access', ready);
	const editing = state.providerEditor && !state.providerEditor.suspended;
	hide('provider-current-model', Boolean(editing));
	hide('provider-saved-accounts', Boolean(editing));
	hide('provider-editor', !editing);
	text(
		'add-provider-service',
		state.providerEditor?.suspended ? 'Resume provider connection setup' : 'Add provider connection'
	);
	const unavailableReason =
		!capability.reason || capability.reason === 'This operation is not available for this instance.'
			? 'This host cannot manage AI settings.'
			: capability.reason;
	hide('provider-retry-load', !accessible || Boolean(state.providerLoadPromise));
	if (byId('provider-retry-load')) byId('provider-retry-load').disabled = state.operationInFlight;
	if (ready) return;
	text(
		'provider-access-title',
		!accessible
			? 'AI settings unavailable'
			: !state.providerLoadPromise &&
					(state.providerLoadError || state.providerInventoryUnavailable)
				? 'Could not load AI settings'
				: 'Loading AI settings…'
	);
	text(
		'provider-access-message',
		!accessible
			? unavailableReason
			: state.providerLoadPromise
				? ''
				: state.providerLoadError ||
					(state.providerInventoryUnavailable
						? state.providerConfigurationIssue ||
							'OpenCode did not return its model settings. Try again.'
						: '')
	);
	const failed =
		!state.providerLoadPromise && (state.providerLoadError || state.providerInventoryUnavailable);
	byId('provider-agent-access')?.setAttribute('role', failed ? 'alert' : 'status');
	// Loading shows the shared spinner; a failed load reads as an error, not as help.
	if (byId('provider-access-title'))
		byId('provider-access-title').className = accessible && !failed ? 'loading-status' : '';
	if (byId('provider-access-message'))
		byId('provider-access-message').className = accessible && failed ? 'error-note' : 'help-text';
}

function overviewModels() {
	return state.providerSummaries
		.filter((provider) => provider.connected && !provider.disabled)
		.flatMap((provider) => (provider.models || []).map((model) => ({
			provider: provider.id,
			service: provider.name,
			id: model.id,
			name: model.name || model.id
		})));
}

function renderOverviewModel(ready, capability) {
	const current = ready ? state.providerCurrentModel : undefined;
	const provider = providerById(current?.provider);
	const hasModels = ready && state.providerSummaries.some(
		(provider) => provider.connected && !provider.disabled && provider.models?.length
	);
	const canChoose = hasModels && instanceCapability('agent.selectModel').supported;
	const picker = byId('overview-model-picker');
	if (!picker) return;
	picker.hidden = !current && !canChoose;
	picker.disabled = !canChoose || state.operationInFlight;
	if (picker.hidden || picker.disabled) byId('overview-model-options').hidePopover?.();
	text('overview-model-name', current
		? provider?.models?.find((model) => model.id === current.model)?.name || current.model
		: 'Choose a model');
	text('overview-model-provider', current ? provider?.name || current.provider : '');
	hide('overview-model-provider', !current);
	const failed = state.providerLoadError || state.providerInventoryUnavailable;
	const status = !capability.supported
		? 'Model settings unavailable.'
		: state.providerLoadPromise
			? 'Loading models…'
			: !ready
				? failed ? state.providerLoadError || state.providerConfigurationIssue || 'Could not load models.' : ''
				: state.providerWriteUnconfirmed
					? 'OpenCode has not confirmed the change.'
					: !current && !canChoose ? 'No connected models.' : '';
	text('overview-model-state', status);
	hide('overview-model-state', !status);
	const showLoad = capability.supported && !ready && !state.providerLoadPromise;
	const showSettings = ready && !current && !hasModels;
	hide('overview-model-actions', !showLoad && !showSettings);
	hide('overview-model-load', !showLoad);
	text('overview-model-load', failed ? 'Retry' : 'Load models');
	hide('overview-model-settings', !showSettings);
}

function bindOverviewModelPicker() {
	const picker = byId('overview-model-picker');
	const popup = byId('overview-model-options');
	const search = byId('overview-model-search');
	const list = byId('overview-model-list');
	let results = [];
	let active = -1;
	const activate = (index) => {
		if (active >= 0) list.children[active]?.removeAttribute('data-active');
		active = index;
		const option = list.children[active];
		if (option) {
			option.dataset.active = '';
			search.setAttribute('aria-activedescendant', option.id);
			option.scrollIntoView({ block: 'nearest' });
		} else search.removeAttribute('aria-activedescendant');
	};
	const renderMatches = () => {
		const terms = search.value.trim().toLowerCase().split(/\s+/);
		results = overviewModels().filter((model) => {
			const label = `${model.name} ${model.id} ${model.service} ${model.provider}`.toLowerCase();
			return terms.every((term) => label.includes(term));
		});
		const current = state.providerCurrentModel;
		list.replaceChildren(...results.map((model, index) => {
			const option = document.createElement('div');
			option.id = `overview-model-option-${index}`;
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', String(
				model.provider === current?.provider && model.id === current.model
			));
			const name = document.createElement('span');
			name.textContent = model.name;
			const provider = document.createElement('small');
			provider.textContent = model.service;
			option.append(name, provider);
			return option;
		}));
		activate(-1);
		list.scrollTop = 0;
		hide('overview-model-empty', results.length > 0);
	};
	const useModel = (index) => {
		const model = results[index];
		if (!model || picker.disabled || state.operationInFlight) return;
		// Recheck the last reported inventory in case it changed while the picker was open.
		const provider = providerById(model.provider);
		if (!provider?.connected || provider.disabled || !provider.models?.some(({ id }) => id === model.id)) {
			renderMatches();
			return;
		}
		popup.hidePopover();
		picker.focus();
		const current = state.providerCurrentModel;
		if (current?.provider !== model.provider || current.model !== model.id)
			void applyDefaultModel(model.provider, model.id, false).finally(() => {
				if (state.currentView === 'overview' && document.activeElement === document.body)
					picker.focus();
			});
	};
	popup.addEventListener('beforetoggle', ({ newState }) => {
		const opening = newState === 'open';
		search.setAttribute('aria-expanded', String(opening));
		search.value = '';
		if (opening) renderMatches();
		else {
			activate(-1);
			results = [];
			list.replaceChildren();
		}
	});
	search.addEventListener('input', renderMatches);
	search.addEventListener('keydown', (event) => {
		if (event.isComposing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			popup.hidePopover();
			picker.focus();
		} else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			const next = event.key === 'ArrowDown' ? Math.min(active + 1, results.length - 1) :
				active < 0 ? results.length - 1 : Math.max(active - 1, 0);
			activate(next);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			if (active >= 0) useModel(active);
		}
	});
	popup.addEventListener('focusout', (event) => {
		if (event.relatedTarget && event.relatedTarget !== picker && !popup.contains(event.relatedTarget))
			popup.hidePopover();
	});
	// Keep focus on the search input while the pointer selects an option.
	list.addEventListener('mousedown', (event) => {
		if (event.target.closest('[role="option"]')) event.preventDefault();
	});
	list.addEventListener('click', (event) => {
		const option = event.target.closest('[role="option"]');
		if (option) useModel([...list.children].indexOf(option));
	});
}

function selectedModel() {
	return byId('provider-model-manual')?.checked
		? field('provider-model-id').trim()
		: field('provider-model');
}

function testedModel(provider, model) {
	return Boolean(
		state.lastReadiness?.ok &&
			state.lastReadinessProvider === provider &&
			state.lastReadinessModel === model
	);
}

function clearTest() {
	state.lastReadiness = null;
	state.lastReadinessProvider = null;
	state.lastReadinessModel = null;
	state.providerTestTarget = null;
	hide('finish-provider-setup', true);
}

function invalidateDraft() {
	clearTest();
	if (state.providerEditor) {
		state.providerEditor.saved = false;
		state.dirtyForms.add('provider-form');
	}
	text('provider-editor-message', 'Unsaved changes.');
	renderProviderSelection();
}

export function resetOAuthAttempt() {
	state.activeOAuth = null;
	for (const control of all('[data-oauth-key]')) control.value = '';
	hide('oauth-progress', true);
	hide('oauth-code-field', true);
	if (byId('oauth-code')) byId('oauth-code').value = '';
	hide('finish-provider-oauth', true);
	hide('cancel-provider-oauth', true);
	lockOAuthControls(false);
}

function lockOAuthControls(locked) {
	hide('provider-details-actions', locked);
	hide('provider-oauth-help', locked);
	hide(
		'provider-service-back',
		locked || state.providerEditor?.stage !== 'details' || state.providerEditor?.kind === 'edit'
	);
	for (const control of all(
		'#provider-editor input, #provider-editor select, #provider-editor button, [data-provider-id], [data-provider-shortcut]'
	)) {
		if (
			[
				'oauth-code',
				'finish-provider-oauth',
				'cancel-provider-oauth',
				'cancel-provider-editor'
			].includes(control.id)
		)
			continue;
		control.disabled = locked;
	}
	if (!locked) updateModelControls();
}

export function resetProviderState() {
	state.providerEpoch += 1;
	state.providerCatalogEpoch += 1;
	state.providerHome = home();
	state.providerEditor = null;
	state.providerCurrentModel = undefined;
	state.providerConfigurationIssue = undefined;
	state.providerInventoryUnavailable = false;
	state.providerLoadError = undefined;
	state.providerWriteUnconfirmed = false;
	state.providerSummaries = [];
	state.providersLoaded = false;
	state.providerLoadPromise = undefined;
	state.dirtyForms.delete('provider-form');
	clearTest();
	resetOAuthAttempt();
	for (const id of [
		'provider-key',
		'provider-endpoint-key',
		'provider-endpoint-name',
		'provider-base-url',
		'provider-endpoint-id',
		'oauth-code',
		'provider-search',
		'provider-model-id',
		'overview-model-search'
	]) {
		if (byId(id)) byId(id).value = '';
	}
	hide('provider-editor', true);
	hide('provider-current-model', false);
	hide('provider-saved-accounts', false);
	byId('provider-saved-list')?.replaceChildren();
	text('provider-default-service', '');
	text('provider-default-model', '');
	hide('provider-default-status', true);
	renderProviderAvailability();
}

function ensureInstance() {
	if (state.providerHome !== home()) resetProviderState();
}

function captureRequest() {
	return { home: home(), epoch: state.providerEpoch, editor: state.providerEditor };
}

function currentRequest(request, editor = false) {
	return (
		request.home === home() &&
		request.epoch === state.providerEpoch &&
		(!editor || request.editor === state.providerEditor)
	);
}

// Wrap provider actions locally: generic operation() treats readiness as a
// global result, before this flow can check its instance/model ownership.
async function providerOperation(
	progress,
	action,
	success,
	editor = true,
	statusTarget = byId(editor ? 'provider-form' : 'view-provider')
) {
	if (state.operationInFlight) return { ok: false };
	const request = captureRequest();
	const controls = all(
		'#provider-editor input, #provider-editor select'
	).map((control) => ({
		control,
		disabled: control.disabled
	}));
	setBusy(true);
	for (const { control } of controls) control.disabled = true;
	notice(`${progress}…`, 'progress', { persist: true, statusTarget });
	try {
		const value = await action();
		if (!currentRequest(request, editor)) return { ok: false };
		if (success) notice(success, 'success', { statusTarget });
		else notice('', 'success', { statusTarget });
		return { ok: true, value };
	} catch (error) {
		const detail = message(error);
		if (currentRequest(request, editor)) {
			if (editor) {
				text('provider-editor-message', detail);
				notice('', 'success', { statusTarget });
			} else notice(detail, 'error', { persist: true, statusTarget });
		}
		return { ok: false, error: detail };
	} finally {
		if (currentRequest(request, editor)) {
			for (const { control, disabled } of controls) control.disabled = disabled;
			setBusy(false);
			if (state.activeOAuth) lockOAuthControls(true);
			else updateModelControls();
		}
	}
}

export function selectedProviderMethod() {
	const index = Number(field('provider-method'));
	return providerById(selectedId())?.authMethods?.find((method) => method.index === index);
}

export function updateOAuthPromptVisibility() {
	const method = selectedProviderMethod();
	if (!method?.prompts) return;
	const values = Object.fromEntries(
		all('[data-oauth-key]').map((control) => [control.dataset.oauthKey, control.value])
	);
	for (const [index, prompt] of method.prompts.entries()) {
		const wrapper = byId(`oauth-prompt-${index}`);
		const visible = promptVisible(prompt, values);
		wrapper.hidden = !visible;
		const control = wrapper.querySelector('[data-oauth-key]');
		control.disabled = !visible || Boolean(state.activeOAuth);
		control.required = visible;
	}
}

export function renderOAuthPrompts(method) {
	const container = byId('oauth-prompt-fields');
	container.replaceChildren();
	for (const [index, prompt] of (method?.prompts || []).entries()) {
		const label = document.createElement('label');
		label.className = 'field';
		label.id = `oauth-prompt-${index}`;
		const caption = document.createElement('span');
		caption.textContent = prompt.message;
		const control = document.createElement(prompt.type === 'select' ? 'select' : 'input');
		control.id = `oauth-input-${index}`;
		control.dataset.oauthKey = prompt.key;
		if (prompt.type === 'select')
			setOptions(control, [
				{ value: '', label: 'Choose one' },
				...prompt.options.map((option) => ({
					value: option.value,
					label: option.hint ? `${option.label} — ${option.hint}` : option.label
				}))
			]);
		else {
			control.type = /key|secret|token|password/i.test(`${prompt.key} ${prompt.message}`)
				? 'password'
				: 'text';
			control.autocomplete = 'off';
			control.placeholder = prompt.placeholder || '';
		}
		control.addEventListener('input', updateOAuthPromptVisibility);
		control.addEventListener('change', updateOAuthPromptVisibility);
		label.append(caption, control);
		container.append(label);
	}
	updateOAuthPromptVisibility();
}

function renderCurrentModel() {
	const current = state.providerCurrentModel;
	const provider = providerById(current?.provider);
	const name =
		provider?.models?.find((model) => model.id === current?.model)?.name || current?.model;
	text('provider-default-service', current ? provider?.name || current.provider : '');
	hide('provider-default-service', !current);
	text('provider-default-model', name || 'No model selected');
	if (byId('provider-default-model')) byId('provider-default-model').title = current?.model || '';
	text('change-provider-model', current ? 'Change model' : 'Choose model');
	const canTestCurrent = Boolean(
		current && !provider?.disabled && instanceCapability('agent.readiness').supported
	);
	hide('test-current-model', !canTestCurrent);
	hide('provider-current-test-cost', !canTestCurrent);
	if (state.providerConfigurationIssue)
		setStatus(
			'provider-default-status',
			'Setup needs attention',
			state.providerConfigurationIssue,
			'error'
		);
	else if (state.providerWriteUnconfirmed)
		setStatus(
			'provider-default-status',
			'Change saved; confirmation pending',
			'OpenCode has not confirmed the change.'
		);
	else if (provider?.disabled)
		setStatus(
			'provider-default-status',
			'Provider connection disabled',
			'Choose another model or re-enable this provider connection.',
			'error'
		);
	else if (!current) hide('provider-default-status', true);
	else if (
		state.lastReadinessProvider === current.provider &&
		state.lastReadinessModel === current.model &&
		state.lastReadiness
	)
		setStatus(
			'provider-default-status',
			state.lastReadiness.ok ? 'Responded successfully' : 'Response failed',
			state.lastReadiness.ok
				? state.lastReadiness.warning || ''
				: state.lastReadiness.error || 'Check the provider connection and try again.',
			state.lastReadiness.ok ? (state.lastReadiness.warning ? 'warning' : 'success') : 'error'
		);
	else hide('provider-default-status', true);
	if (byId('test-current-model'))
		byId('test-current-model').disabled =
			!canTestCurrent || state.operationInFlight || Boolean(state.activeOAuth);
	if (byId('change-provider-model'))
		byId('change-provider-model').disabled = state.operationInFlight || Boolean(state.activeOAuth);
	hide(
		'finish-provider-setup',
		!(state.awaitingSetupFinish && current && testedModel(current.provider, current.model))
	);
	hide('provider-badge', true);
	renderProviderAvailability();
}

export function renderProviderAccounts() {
	const list = byId('provider-saved-list');
	list.replaceChildren();
	const accounts = state.providerSummaries.filter(
		(provider) => provider.authenticated || provider.configured
	);
	for (const provider of accounts) {
		const row = document.createElement('li');
		row.className = 'collection-row';
		const button = document.createElement('div');
		button.className = 'collection-identity';
		const name = document.createElement('span');
		name.className = 'provider-account-name';
		name.textContent = provider.name;
		const evidence = document.createElement('small');
		evidence.className = 'provider-account-state';
		evidence.textContent = accountEvidence(provider);
		button.append(name, evidence);
		const actions = document.createElement('div');
		actions.className = 'button-row compact';
		for (const [kind, label] of [['edit', 'Edit']]) {
			const action = document.createElement('button');
			action.type = 'button';
			action.dataset.providerId = provider.id;
			action.dataset.providerAction = kind;
			setIconButton(action, 'edit', `${label}: ${provider.name}`);
			action.disabled = state.operationInFlight || Boolean(state.activeOAuth);
			actions.append(action);
		}
		row.append(button, actions);
		list.append(row);
	}
	hide('provider-saved-empty', accounts.length > 0);
	renderEditorActions();
}

function renderEditorActions() {
	const container = byId('provider-editor-actions');
	if (!container) return;
	container.replaceChildren();
	const provider = providerById(state.providerEditor?.provider);
	container.hidden =
		state.providerEditor?.kind !== 'edit' ||
		state.providerEditor?.stage !== 'details' ||
		!provider ||
		state.providerCurrentModel?.provider === provider.id;
	if (container.hidden) return;
	for (const [kind, label] of [
		...(provider.authenticated ? [['auth', 'Remove sign-in']] : []),
		...(provider.endpoint?.editable && !provider.disabled
			? [['endpoint', 'Disable provider connection']]
			: [])
	]) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'secondary danger';
		button.dataset.providerId = provider.id;
		button.dataset.providerAction = kind;
		button.textContent = label;
		button.disabled = state.operationInFlight || Boolean(state.activeOAuth);
		container.append(button);
	}
	container.hidden = !container.children.length;
}

function updateModelControls() {
	const editor = state.providerEditor;
	const model = selectedModel();
	const current = state.providerCurrentModel;
	const candidate = (editor?.discoveredModels || providerById(editor?.provider)?.models)?.find(
		(entry) => entry.id === model
	);
	const currentProvider = providerById(current?.provider);
	const currentName = currentProvider?.models?.find((entry) => entry.id === current?.model)?.name;
	hide(
		'provider-candidate',
		!!current && model === current.model && editor?.provider === current.provider
	);
	text(
		'provider-compare-current',
		current
			? `${currentName || current.model} · ${currentProvider?.name || current.provider}`
			: 'No model selected'
	);
	text(
		'provider-compare-selected',
		model
			? `${candidate?.name || model} · ${providerById(editor?.provider)?.name || field('provider-endpoint-name') || editor?.provider || 'Provider not selected'}`
			: 'Choose a model'
	);
	const disabled = state.operationInFlight || Boolean(state.activeOAuth);
	if (byId('test-provider'))
		byId('test-provider').disabled =
			disabled || !editor?.provider || !model || (editor.endpoint && !editor.saved);
	text('test-provider', 'Test response');
	text('provider-test-cost', 'Testing may incur usage charges.');
	hide('save-provider-endpoint', !editor?.endpoint || editor.saved);
	hide('save-provider-details', !editor?.endpoint || editor.kind !== 'edit');
	byId('save-provider-details').disabled = disabled || editor?.saved;
	text(
		'save-provider-details',
		providerById(editor?.provider)?.disabled
			? 'Save & re-enable provider connection'
			: 'Save changes'
	);
	if (byId('save-provider-endpoint')) byId('save-provider-endpoint').disabled = disabled || !model;
	text(
		'save-provider-endpoint',
		providerById(editor?.provider)?.disabled
			? 'Save & re-enable provider connection'
			: 'Save provider connection'
	);
	text(
		'cancel-provider-editor',
		editor?.committed ? (state.dirtyForms.has('provider-form') ? 'Cancel edits' : 'Done') : 'Cancel'
	);
	const saved = editor && (!editor.endpoint || editor.saved);
	if (byId('use-provider-model'))
		byId('use-provider-model').disabled = disabled || !editor?.provider || !model || !saved;
	hide('use-provider-model', !editor?.provider || !model || !saved);
	const useActions = byId('use-provider-model')?.closest('.provider-use-actions');
	if (useActions) useActions.hidden = byId('use-provider-model').hidden;
	hide('provider-use-help', byId('use-provider-model').hidden);
	hide('provider-model-id-field', !byId('provider-model-manual')?.checked);
	if (byId('provider-model'))
		byId('provider-model').disabled = disabled || Boolean(byId('provider-model-manual')?.checked);
	if (byId('load-provider-models')) byId('load-provider-models').disabled = disabled;
	renderCurrentModel();
}

export function renderProviderSelection() {
	const editor = state.providerEditor;
	if (!editor) {
		renderCurrentModel();
		return;
	}
	const model = selectedModel();
	if (
		state.lastReadiness &&
		state.lastReadinessProvider === editor.provider &&
		state.lastReadinessModel === model
	)
		renderReadiness(state.lastReadiness);
	else hide('provider-status', true);
	updateModelControls();
}

export function renderProviderMethod() {
	const editor = state.providerEditor;
	const provider = providerById(selectedId());
	const method = selectedProviderMethod();
	const endpoint = editor?.endpoint;
	hide('provider-endpoint-fields', !endpoint);
	hide('provider-method-field', endpoint || !provider || (provider.authMethods || []).length < 2);
	hide('api-key-fields', endpoint || method?.type !== 'api');
	hide('oauth-provider-note', endpoint || method?.type !== 'oauth');
	hide('provider-key-submit', endpoint || method?.type !== 'api');
	hide('start-provider-oauth', endpoint || method?.type !== 'oauth');
	text(
		'provider-account-heading',
		endpoint ? 'Server details' : `${provider?.name || 'AI service'} sign-in`
	);
	text(
		'provider-account-help',
		!endpoint &&
			!method &&
			!provider?.connected &&
			!provider?.configured &&
			!provider?.authenticated
			? 'This service has no sign-in method available in OpenCode.'
			: ''
	);
	text(
		'provider-endpoint-key-help',
		provider?.authenticated
			? 'Leave blank to keep the saved key. Existing keys are never shown.'
			: 'Stored in your assistant. Existing keys are never shown.'
	);
	text('provider-key-heading', provider?.authenticated ? 'Replace API key' : 'Add API key');
	text(
		'provider-key-submit',
		provider?.authenticated ? 'Replace key & choose model' : 'Save key & choose model'
	);
	text(
		'start-provider-oauth',
		provider?.authenticated ? 'Sign in again' : 'Sign in with your account'
	);
	text('finish-provider-oauth', 'Finish sign-in');
	// An edited endpoint keeps its footer to Cancel and Save; its model step is a row above it.
	const editingEndpoint = Boolean(endpoint) && editor.kind === 'edit';
	hide('provider-edit-model', !editingEndpoint);
	hide(
		'provider-details-next',
		editingEndpoint ||
			(!endpoint && !(provider?.authenticated || provider?.connected || provider?.configured))
	);
	text('provider-details-next', endpoint ? 'Choose model' : 'Use saved provider connection');
	byId('provider-details-next').className =
		endpoint && editor.kind !== 'edit' ? 'primary' : 'secondary';
	hide(
		'provider-details-actions',
		Boolean(state.activeOAuth) || (!endpoint && !method && byId('provider-details-next').hidden)
	);
	renderEndpointAddressHelp();
	if (method?.type === 'oauth' && !endpoint) renderOAuthPrompts(method);
}

export function renderProviderMethods() {
	resetOAuthAttempt();
	if (byId('provider-key')) byId('provider-key').value = '';
	const methods = providerById(selectedId())?.authMethods || [];
	setOptions(
		byId('provider-method'),
		methods.length
			? methods.map((method) => ({ value: String(method.index), label: method.label }))
			: [{ value: '', label: 'No sign-in method available' }]
	);
	renderProviderMethod();
}

export function renderProviderOptions() {
	const query = field('provider-search').trim().toLocaleLowerCase();
	const previous = field('provider');
	const visible = state.providerSummaries.filter((provider) =>
		`${provider.name} ${provider.id}`.toLocaleLowerCase().includes(query)
	);
	setOptions(
		byId('provider'),
		[
			{ value: '', label: visible.length ? 'Choose a service' : 'No matching services' },
			...visible.map((provider) => ({
				value: provider.id,
				label: `${provider.name}${provider.disabled ? ' (disabled)' : ''}`
			}))
		],
		visible.some((provider) => provider.id === previous) ? previous : ''
	);
	text(
		'provider-search-help',
		query
			? visible.length
				? `${visible.length} matching services.`
				: 'No services match. Try another name or clear the search.'
			: 'Search all services reported by your agent.'
	);
	if (previous && previous !== field('provider') && state.providerEditor?.other) {
		state.providerEditor.provider = '';
		clearTest();
		renderProviderMethods();
	}
}

export function renderProviders(settings) {
	ensureInstance();
	// Returned effective settings supersede any older, pre-edit catalog read.
	state.providerCatalogEpoch += 1;
	state.providerLoadPromise = undefined;
	if (settings.inventoryUnavailable) {
		state.providerInventoryUnavailable = true;
		state.providerLoadError = undefined;
		state.providerConfigurationIssue = settings.configurationIssue;
		if (settings.write)
			state.providerWriteUnconfirmed = Boolean(
				settings.write.saved && settings.write.effective === 'unconfirmed'
			);
		state.providersLoaded = true;
		renderProviderAvailability();
		return;
	}
	state.providerSummaries = (settings.providers || [])
		.slice()
		.sort((left, right) => left.name.localeCompare(right.name));
	// An inaccessible inventory is neither an empty provider list nor evidence
	// about the current model.  Keep the last selection out of the UI rather
	// than guessing from a host-owned config file.
	state.providerCurrentModel = settings.inventoryUnavailable ? undefined : settings.currentModel;
	state.providerConfigurationIssue = settings.configurationIssue;
	state.providerInventoryUnavailable = Boolean(settings.inventoryUnavailable);
	state.providerLoadError = undefined;
	state.providerWriteUnconfirmed = Boolean(
		settings.write?.saved && settings.write.effective === 'unconfirmed'
	);
	if (
		state.lastReadiness &&
		(state.providerConfigurationIssue || providerById(state.lastReadinessProvider)?.disabled)
	)
		clearTest();
	state.providersLoaded = true;
	renderProviderOptions();
	renderProviderAccounts();
	updateModelControls();
	renderProviderAvailability();
}

export async function loadProviders(withNotice = true, force = false) {
	ensureInstance();
	if (!instanceCapability('agent.providers').supported) {
		renderProviderAvailability();
		return;
	}
	if (state.providersLoaded && !withNotice && !force) return;
	if (state.activeOAuth && !force) return;
	if (state.providerLoadPromise && !force) return state.providerLoadPromise;
	if (force) clearTest();
	const request = { home: home(), epoch: ++state.providerCatalogEpoch };
	const ownsCatalog = () => request.home === home() && request.epoch === state.providerCatalogEpoch;
	const promise = state.api
		.operation('agent.providers')
		.then((settings) => {
			if (!ownsCatalog()) return;
			renderProviders(settings);
			if (withNotice) notice('Provider connections refreshed.', 'success');
			return settings;
		})
		.catch((error) => {
			if (ownsCatalog()) {
				state.providerLoadError = message(error);
				renderProviderAvailability();
			}
		})
		.finally(() => {
			if (state.providerLoadPromise === promise) {
				state.providerLoadPromise = undefined;
				renderProviderAvailability();
			}
		});
	state.providerLoadPromise = promise;
	renderProviderAvailability();
	return promise;
}

function showEditorStage(stage, focus = true) {
	if (!state.providerEditor) return;
	state.providerEditor.stage = stage;
	hide('provider-service-step', stage !== 'service');
	hide('provider-account-actions', stage !== 'details');
	hide('provider-model-step', stage !== 'model');
	hide('provider-details-footer', stage !== 'details');
	hide('provider-model-commit', stage !== 'model');
	const editor = state.providerEditor;
	const name =
		providerById(editor.provider)?.name || field('provider-endpoint-name') || editor.provider;
	text(
		'provider-editor-title',
		stage === 'service'
			? editor.kind === 'change'
				? 'Choose provider connection'
				: 'Add provider connection'
			: stage === 'model'
				? 'Choose model'
				: editor.kind === 'edit'
					? `Edit ${name}`
					: editor.endpoint
						? 'Add endpoint'
						: `Connect ${name}`
	);
	hide('provider-connection-choice', stage !== 'model' || editor.kind === 'change');
	hide('provider-model-connection-field', stage !== 'model' || editor.kind !== 'change');
	if (stage === 'model' && editor.kind === 'change') {
		setOptions(
			byId('provider-model-connection'),
			state.providerSummaries
				.filter(
					(provider) =>
						provider.id === editor.provider ||
						(!provider.disabled && (provider.authenticated || provider.configured))
				)
				.map((provider) => ({ value: provider.id, label: provider.name })),
			editor.provider
		);
	}
	hide('provider-service-back', stage !== 'details' || editor.kind === 'edit');
	text(
		'provider-connection-name',
		providerById(state.providerEditor.provider)?.name ||
			field('provider-endpoint-name') ||
			state.providerEditor.provider
	);
	hide('provider-editor-back', stage === 'service');
	byId('provider-editor-back')?.setAttribute(
		'aria-label',
		stage === 'model' && state.providerEditor.kind !== 'change'
			? 'Edit provider connection details'
			: 'Change provider connection'
	);
	text(
		'provider-editor-back',
		stage === 'model' ? (state.providerEditor.kind === 'change' ? 'Change' : 'Edit') : 'Change'
	);
	if (stage === 'details') renderProviderMethod();
	if (stage === 'model') renderModels();
	renderEditorActions();
	renderLocation();
	if (focus && !state.providerEditor.suspended) {
		rememberNavigation();
		byId('provider-editor-title')?.focus();
		byId('provider-editor')?.scrollIntoView({ block: 'start' });
	}
}

function renderEndpointAddressHelp() {
	let host = '';
	try {
		host = new URL(field('provider-base-url')).hostname.toLowerCase();
	} catch {}
	hide(
		'provider-local-url-help',
		!['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]'].includes(host)
	);
}

function renderModels() {
	const editor = state.providerEditor;
	if (!editor) return;
	const previous = selectedModel();
	text(
		'provider-model-heading',
		`Model · ${providerById(editor.provider)?.name || field('provider-endpoint-name') || editor.provider}`
	);
	const models = editor.discoveredModels || providerById(editor.provider)?.models || [];
	setOptions(
		byId('provider-model'),
		[
			{ value: '', label: 'Choose a model' },
			...models.map((model) => ({
				value: model.id,
				label:
					model.name === model.id ||
					!models.some((other) => other.id !== model.id && other.name === model.name)
						? model.name
						: `${model.name} (${model.id})`
			}))
		],
		previous
	);
	const manual = models.length === 0;
	if (manual) byId('provider-model-manual').checked = true;
	text(
		'provider-model-help',
		models.length
			? editor.discoveredModels
				? 'Choose a model that supports text and tools.'
				: ''
			: 'No models listed. Load models or enter an ID that supports text and tools.'
	);
	byId('load-provider-models')?.setAttribute(
		'aria-label',
		editor.endpoint ? 'Load models from server' : 'Refresh models'
	);
	text('provider-use-help', 'Used for new conversations.');
	renderProviderSelection();
}

export function closeProviderEditor({ focus = true, preserveTest = false } = {}) {
	const returnTarget = state.providerEditor?.returnTarget;
	const origin = state.providerEditor?.navigationOrigin;
	state.providerEpoch += 1;
	resetOAuthAttempt();
	state.providerEditor = null;
	state.dirtyForms.delete('provider-form');
	renderEditorActions();
	if (!preserveTest) clearTest();
	for (const id of [
		'provider-key',
		'provider-endpoint-key',
		'provider-endpoint-name',
		'provider-base-url',
		'provider-endpoint-id',
		'oauth-code',
		'provider-search',
		'provider-model-id'
	])
		if (byId(id)) byId(id).value = '';
	hide('provider-editor', true);
	hide('provider-current-model', false);
	hide('provider-saved-accounts', false);
	text('provider-editor-message', '');
	renderCurrentModel();
	renderLocation();
	if (focus) {
		const target = returnTarget?.provider
			? all('[data-provider-id]').find(
					(button) =>
						button.dataset.providerId === returnTarget.provider &&
						button.dataset.providerAction === 'edit'
				)
			: byId(returnTarget?.id || 'change-provider-model');
		if (!returnToNavigation(origin, target || byId('add-provider-service'))) {
			rememberNavigation();
			(target || byId('add-provider-service'))?.focus();
		}
	}
}

export function openProviderEditor(kind = 'add', id = '', options = {}) {
	if (state.operationInFlight) return;
	if (state.providerEditor?.suspended && kind === 'add' && !id) {
		state.providerEditor.navigationOrigin = options.origin || navigationOrigin();
		state.providerEditor.suspended = false;
		renderProviderAvailability();
		showEditorStage(state.providerEditor.stage);
		return;
	}
	if (state.activeOAuth) return;
	if (
		state.providerEditor &&
		state.dirtyForms.has('provider-form') &&
		!window.confirm(
			'Discard the unsaved provider connection edits and open another provider connection? Previously saved credentials and settings are kept.'
		)
	)
		return;
	ensureInstance();
	if (
		!instanceCapability('agent.providers').supported ||
		!state.providersLoaded ||
		state.providerInventoryUnavailable ||
		state.providerLoadError
	)
		return;
	const origin =
		options.origin ||
		(!state.providerEditor?.suspended && state.providerEditor?.navigationOrigin) ||
		navigationOrigin();
	const returnTarget = !state.providerEditor?.suspended && state.providerEditor?.returnTarget;
	closeProviderEditor({ focus: false });
	notice('', 'success', { statusTarget: byId('view-provider') });
	notice('', 'success', { statusTarget: byId('provider-form') });
	const provider = providerById(id);
	state.providerEditor = {
		kind,
		navigationOrigin: origin,
		returnTarget:
			options.returnTarget ||
			returnTarget ||
			(kind === 'edit'
				? { provider: id }
				: { id: kind === 'add' ? 'add-provider-service' : 'change-provider-model' }),
		provider: id,
		endpoint: Boolean(provider?.endpoint?.editable),
		saved: !provider?.disabled,
		other: false,
		stage: 'service'
	};
	renderEditorActions();
	hide('provider-editor', false);
	hide('provider-current-model', true);
	hide('provider-saved-accounts', true);
	text(
		'provider-editor-message',
		provider?.disabled
			? 'Disabled. Saving will re-enable this provider connection; its saved sign-in is kept.'
			: ''
	);
	byId('provider-model-manual').checked = false;
	setOptions(byId('provider-model'), [{ value: '', label: 'Choose a model' }]);
	if (provider?.endpoint?.editable)
		fillEndpoint(id, provider.endpoint.name, provider.endpoint.url, true);
	if (id) {
		renderProviderOptions();
		byId('provider').value = id;
		renderProviderMethods();
		if (
			kind === 'change' &&
			provider &&
			!provider.disabled &&
			(provider.authenticated || provider.configured || provider.models?.length)
		) {
			showEditorStage('model');
			if (state.providerCurrentModel?.provider === id)
				byId('provider-model').value = state.providerCurrentModel.model;
			renderProviderSelection();
		} else showEditorStage('details');
	} else showEditorStage('service');
}

function fillEndpoint(id, name, url, editing = false) {
	byId('provider-endpoint-id').value = id;
	byId('provider-endpoint-id').readOnly = editing;
	byId('provider-endpoint-name').value = name;
	byId('provider-base-url').value = url;
	byId('provider-endpoint-key').value = '';
	hide('provider-endpoint-id-field', Boolean(endpointPresets[id]));
	hide('provider-endpoint-advanced', Boolean(endpointPresets[id]));
}

function chooseShortcut(id) {
	if (state.operationInFlight || state.activeOAuth || !state.providerEditor) return;
	clearTest();
	byId('provider-key').value = '';
	byId('provider-endpoint-key').value = '';
	byId('provider-model-id').value = '';
	byId('provider-model-manual').checked = false;
	setOptions(byId('provider-model'), [{ value: '', label: 'Choose a model' }]);
	const editor = state.providerEditor;
	editor.other = id === 'other';
	editor.endpoint = Boolean(endpointPresets[id]) || id === 'custom';
	editor.provider = editor.other ? '' : id;
	editor.saved = !editor.endpoint;
	editor.discoveredModels = undefined;
	hide('provider-catalog', !editor.other);
	if (editor.other) {
		renderProviderOptions();
		byId('provider-search').focus();
		return;
	}
	if (editor.endpoint) {
		const preset = endpointPresets[id];
		const baseId = preset ? (providerById(id) ? `${id}-server` : id) : 'custom';
		let customId = baseId;
		for (let suffix = 2; providerById(customId); suffix += 1) customId = `${baseId}-${suffix}`;
		editor.provider = customId;
		fillEndpoint(editor.provider, preset?.name || '', '');
		hide('provider-endpoint-id-field', Boolean(preset));
		hide('provider-endpoint-advanced', Boolean(preset));
		byId('provider-base-url').placeholder = preset?.placeholder || 'https://server-address/v1';
	} else if (!providerById(id)) {
		text(
			'provider-editor-message',
			'This service is not reported by your agent. Choose Other to search its native service list.'
		);
		return;
	}
	renderProviderOptions();
	byId('provider').value = editor.provider;
	renderProviderMethods();
	showEditorStage('details');
}

export function renderReadiness(result) {
	const target = state.providerTestTarget;
	if (
		!target ||
		state.lastReadinessProvider !== target.provider ||
		state.lastReadinessModel !== target.model
	)
		return;
	const id = target.current ? 'provider-default-status' : 'provider-status';
	setStatus(
		id,
		result.ok ? 'Responded successfully' : 'Response failed',
		result.ok ? result.warning || '' : result.error || 'Check the saved setup and try again.',
		result.ok ? (result.warning ? 'warning' : 'success') : 'error'
	);
	if (!target.current && state.providerEditor?.provider === target.provider)
		text(
			'provider-editor-message',
			!result.ok && state.providerEditor.endpoint && state.providerEditor.saved
				? 'Endpoint saved and enabled. Default model unchanged.'
				: ''
		);
	updateModelControls();
}

export async function verifyProvider(
	progress,
	action,
	{ provider = selectedId(), model = selectedModel(), current = false } = {}
) {
	if (!provider || !model || state.operationInFlight || state.activeOAuth) return false;
	const wasSetup =
		(state.currentSnapshot?.lifecycle?.state === 'known' &&
			state.currentSnapshot.lifecycle.value === 'setup-incomplete') ||
		state.awaitingSetupFinish;
	clearTest();
	state.lastReadinessProvider = provider;
	state.lastReadinessModel = model;
	state.providerTestTarget = { provider, model, current };
	const target = state.providerTestTarget;
	setStatus(
		current ? 'provider-default-status' : 'provider-status',
		'Testing response…',
		`Asking ${model} for a short real response.`
	);
	const request = captureRequest();
	const outcome = await providerOperation(progress, action, undefined, !current);
	if (!currentRequest(request, !current) || state.providerTestTarget !== target) return false;
	state.lastReadiness = outcome.ok
		? outcome.value
		: {
				ok: false,
				error: outcome.error || 'The response test failed. Try again.'
			};
	if (
		state.lastReadiness?.ok &&
		(state.lastReadiness.provider !== provider || state.lastReadiness.model !== model)
	)
		state.lastReadiness = {
			ok: false,
			error: 'Your agent returned a different model. The selected model was not verified.'
		};
	if (state.lastReadiness?.ok) {
		state.awaitingSetupFinish = wasSetup;
		await refresh();
	}
	if (!currentRequest(request, !current) || state.providerTestTarget !== target) return false;
	renderReadiness(state.lastReadiness);
	return state.lastReadiness?.ok === true;
}

async function applyDefaultModel(provider, model, editor) {
	const request = captureRequest();
	const statusTarget = editor ? byId('provider-form') : byId('overview-model');
	const outcome = await providerOperation(
		'Changing your agent’s default model',
		() => state.api.operation('agent.selectModel', { provider, model }),
		undefined,
		editor,
		statusTarget
	);
	if (!outcome.ok) return;
	renderProviders(outcome.value);
	if (
		state.providerInventoryUnavailable ||
		state.providerWriteUnconfirmed ||
		state.providerCurrentModel?.provider !== provider ||
		state.providerCurrentModel?.model !== model ||
		state.providerConfigurationIssue ||
		providerById(provider)?.disabled
	) {
		clearTest();
		text(
			'provider-editor-message',
			'Your agent did not confirm this model as its default. Review its current settings and try again.'
		);
		notice('Your agent did not confirm the selected default model.', 'error', {
			persist: true,
			statusTarget
		});
		renderProviderSelection();
		return;
	}
	notice(
		'Default model changed for new conversations.',
		'success',
		{ statusTarget: editor ? byId(state.currentView === 'provider' ? 'view-provider' : 'model-settings') : statusTarget }
	);
	text('provider-editor-message', 'This is now your default model for new conversations.');
	await refresh();
	if (editor && currentRequest(request, true)) closeProviderEditor({ preserveTest: true });
}

async function saveKey() {
	const provider = selectedId();
	const key = field('provider-key');
	if (!provider || selectedProviderMethod()?.type !== 'api' || !key) {
		notice('Enter an API key.', 'error', { persist: true, statusTarget: byId('provider-form') });
		byId('provider-key').focus();
		return;
	}
	clearTest();
	const request = captureRequest();
	const outcome = await providerOperation(
		'Saving sign-in',
		() => state.api.operation('agent.setKey', { provider, key }),
		'Sign-in saved. Choose a model to test or use.'
	);
	if (!currentRequest(request, true)) return;
	byId('provider-key').value = '';
	if (!outcome.ok) return;
	state.providerEditor.committed = true;
	text('cancel-provider-editor', 'Done');
	const settings = await loadProviders(false, true);
	if (!settings || state.providerEditor?.provider !== provider) return;
	state.providerEditor.saved = true;
	state.dirtyForms.delete('provider-form');
	text('provider-editor-message', 'Sign-in saved. It has not been response-tested.');
	showEditorStage('model');
}

function validateEndpoint() {
	const address = byId('provider-base-url');
	let valid = false;
	try {
		valid = ['http:', 'https:'].includes(new URL(address.value.trim()).protocol);
	} catch {}
	if (!valid) {
		showEditorStage('details');
		notice('Enter a valid http:// or https:// server address.', 'error', {
			persist: true,
			statusTarget: byId('provider-form')
		});
		address.focus();
		return false;
	}
	return true;
}

async function loadModels() {
	const editor = state.providerEditor;
	if (!editor?.endpoint) {
		await loadProviders(true, true);
		renderModels();
		return;
	}
	if (!validateEndpoint()) return;
	const url = field('provider-base-url').trim();
	const key = field('provider-endpoint-key');
	if (!url) {
		notice('Enter the server address before loading its models.', 'error', { persist: true });
		return;
	}
	const outcome = await providerOperation(
		'Loading server models',
		() => state.api.operation('agent.discoverModels', { url, ...(key ? { key } : {}) }),
		undefined
	);
	if (!outcome.ok) return;
	editor.discoveredModels = outcome.value.map((id) => ({ id, name: id }));
	if (editor.discoveredModels.length) byId('provider-model-manual').checked = false;
	text(
		'provider-editor-message',
		editor.discoveredModels.length
			? 'Models loaded. Choose a model, then save the provider connection.'
			: 'Your server reported no models. You can enter an exact model ID instead.'
	);
	renderModels();
}

async function saveEndpoint({ detailsOnly = false } = {}) {
	const editor = state.providerEditor;
	if (!editor?.endpoint || editor.saved || state.operationInFlight) return;
	if (!validateEndpoint()) return;
	const provider = selectedId();
	const model = selectedModel();
	if (!model && !detailsOnly) return;
	const payload = {
		provider,
		name: field('provider-endpoint-name').trim(),
		url: field('provider-base-url').trim(),
		...(!detailsOnly ? { model } : {}),
		...(field('provider-endpoint-key') ? { key: field('provider-endpoint-key') } : {})
	};
	const request = captureRequest();
	await providerOperation(
		'Saving provider connection',
		async () => {
			const settings = await state.api.operation('agent.saveEndpoint', payload);
			if (!currentRequest(request, true))
				throw new Error(
					'Provider connection saved, but the editor changed before it could refresh.'
				);
			editor.committed = true;
			text('cancel-provider-editor', 'Done');
			byId('provider-endpoint-key').value = '';
			renderProviders(settings);
			if (
				settings.inventoryUnavailable ||
				state.providerWriteUnconfirmed ||
				state.providerConfigurationIssue ||
				!providerById(provider) ||
				providerById(provider).disabled
			)
				throw new Error(
					'Provider connection was saved, but its enabled state could not be confirmed. Refresh provider connections before continuing.'
				);
			editor.saved = true;
			state.dirtyForms.delete('provider-form');
			text(
				'provider-editor-message',
				detailsOnly
					? 'Provider connection saved. Your default model is unchanged.'
					: 'Provider connection saved. Test the model or set it as the default.'
			);
			updateModelControls();
			return settings;
		},
		undefined
	);
}

async function testSelectedModel() {
	if (!state.providerEditor || byId('test-provider').disabled) return;
	const provider = selectedId();
	const model = selectedModel();
	await verifyProvider(
		'Testing model response',
		() => state.api.operation('agent.readiness', { provider, model }),
		{ provider, model }
	);
}

async function removeProvider(id, endpoint) {
	if (state.operationInFlight || state.activeOAuth) return;
	const provider = providerById(id);
	if (!provider) return;
	const isDefault = state.providerCurrentModel?.provider === id;
	if (isDefault) {
		notice(
			endpoint
				? 'Choose another default model before disabling this endpoint.'
				: 'Choose another default model before removing this service’s saved sign-in.',
			'error',
			{ persist: true }
		);
		return;
	}
	const prompt = endpoint
		? `Disable the ${provider.name} endpoint in this assistant? Its definition and saved sign-in are kept. You can edit its setup to re-enable and test it. This does not revoke your vendor account.`
		: `Remove the saved sign-in for ${provider.name} from this assistant? This does not revoke your vendor account or remove endpoint/environment configuration.`;
	if (!window.confirm(prompt)) return;
	clearTest();
	const outcome = await providerOperation(
		endpoint ? 'Disabling endpoint' : 'Removing saved sign-in',
		() =>
			state.api.operation('agent.removeProvider', {
				provider: id,
				...(endpoint ? { endpoint: true } : {})
			}),
		endpoint
			? 'Endpoint disabled. Its definition and saved sign-in are kept.'
			: 'Saved sign-in removed. The vendor account was not revoked.',
		false
	);
	if (!outcome.ok) return;
	closeProviderEditor({ focus: false });
	renderProviders(outcome.value);
	byId('load-providers').focus();
}

export function bindProvidersEvents() {
	document.addEventListener('provider-route', (event) => {
		const route = event.detail;
		if (!route) {
			if (state.providerEditor) state.providerEditor.suspended = true;
			renderProviderAvailability();
			renderLocation();
			return;
		}
		if (
			!state.providerEditor ||
			state.providerEditor.kind !== route.kind ||
			(route.kind !== 'add' && state.providerEditor.provider !== route.provider)
		) {
			openProviderEditor(route.kind, route.provider, { origin: route.origin });
		}
		if (
			state.providerEditor?.kind === route.kind &&
			(route.kind === 'add' || state.providerEditor.provider === route.provider)
		) {
			state.providerEditor.suspended = false;
			renderProviderAvailability();
			if (['service', 'details', 'model'].includes(route.stage)) showEditorStage(route.stage);
		}
	});
	const on = (id, event, handler) => byId(id)?.addEventListener(event, handler);
	bindOverviewModelPicker();
	on('load-providers', 'click', () => void loadProviders(true, true));
	on('provider-retry-load', 'click', () => void loadProviders(true, true));
	on('overview-model-load', 'click', () => void loadProviders(false, true));
	on('model-settings', 'detail-open', (event) => {
		if (event.detail?.resetChildren !== false)
			document.dispatchEvent(new CustomEvent('provider-route', { detail: null }));
		void loadProviders(false);
	});
	on('add-provider-service', 'click', () => openProviderEditor('add'));
	on('change-provider-model', 'click', () =>
		openProviderEditor('change', state.providerCurrentModel?.provider || '')
	);
	on('provider-model-connection', 'change', () => {
		const selected = field('provider-model-connection');
		if (!state.operationInFlight && selected) openProviderEditor('change', selected);
	});
	on('cancel-provider-editor', 'click', () => {
		if (!state.operationInFlight) closeProviderEditor();
	});
	on('provider-editor-back', 'click', () => {
		if (state.operationInFlight || state.activeOAuth) return;
		clearTest();
		showEditorStage(
			state.providerEditor?.stage === 'model' && state.providerEditor.kind !== 'change'
				? 'details'
				: 'service'
		);
	});
	on('provider-service-back', 'click', () => {
		if (!state.operationInFlight && !state.activeOAuth && state.providerEditor?.kind !== 'edit') {
			clearTest();
			showEditorStage('service');
		}
	});
	for (const button of all('[data-provider-shortcut]'))
		button.addEventListener('click', () => chooseShortcut(button.dataset.providerShortcut));
	for (const id of ['provider-saved-list', 'provider-editor-actions'])
		on(id, 'click', (event) => {
			const button = event.target.closest('[data-provider-id]');
			if (!button) return;
			if (button.dataset.providerAction === 'auth' || button.dataset.providerAction === 'endpoint')
				void removeProvider(
					button.dataset.providerId,
					button.dataset.providerAction === 'endpoint'
				);
			else openProviderEditor('edit', button.dataset.providerId);
		});
	on('provider-search', 'input', () => {
		if (!state.operationInFlight && !state.activeOAuth) renderProviderOptions();
	});
	on('show-all-providers', 'click', () => {
		if (!state.operationInFlight && !state.activeOAuth) {
			byId('provider-search').value = '';
			renderProviderOptions();
		}
	});
	on('provider', 'change', () => {
		if (state.operationInFlight || state.activeOAuth || !state.providerEditor) return;
		state.providerEditor.provider = field('provider');
		state.providerEditor.endpoint = Boolean(providerById(selectedId())?.endpoint?.editable);
		state.providerEditor.saved = !providerById(selectedId())?.disabled;
		state.providerEditor.discoveredModels = undefined;
		byId('provider-model-id').value = '';
		byId('provider-model-manual').checked = false;
		setOptions(byId('provider-model'), [{ value: '', label: 'Choose a model' }]);
		const endpoint = providerById(selectedId())?.endpoint;
		if (endpoint?.editable) fillEndpoint(selectedId(), endpoint.name, endpoint.url, true);
		clearTest();
		renderProviderMethods();
		if (selectedId()) showEditorStage('details');
	});
	on('provider-method', 'change', () => {
		if (!state.operationInFlight && !state.activeOAuth) {
			resetOAuthAttempt();
			clearTest();
			renderProviderMethod();
		}
	});
	on('provider-form', 'submit', (event) => {
		event.preventDefault();
		if (state.operationInFlight || state.activeOAuth || state.providerEditor?.stage !== 'details')
			return;
		if (state.providerEditor.endpoint && state.providerEditor.kind === 'edit')
			void saveEndpoint({ detailsOnly: true });
		else if (state.providerEditor.endpoint) byId('provider-details-next').click();
		else if (selectedProviderMethod()?.type === 'oauth') byId('start-provider-oauth').click();
		else if (selectedProviderMethod()?.type === 'api') void saveKey();
	});
	const openModelStep = () => {
		if (state.operationInFlight || state.activeOAuth || !state.providerEditor) return;
		if (state.providerEditor.endpoint) {
			const provider = field('provider-endpoint-id').trim();
			if (
				!provider ||
				!field('provider-endpoint-name').trim() ||
				!field('provider-base-url').trim()
			) {
				notice('Enter a name, API address and connection ID.', 'error', {
					persist: true,
					statusTarget: byId('provider-form')
				});
				return;
			}
			if (!validateEndpoint()) return;
			state.providerEditor.provider = provider;
		}
		showEditorStage('model');
	};
	on('provider-details-next', 'click', openModelStep);
	on('provider-edit-choose-model', 'click', openModelStep);
	for (const id of [
		'provider-key',
		'provider-endpoint-id',
		'provider-endpoint-name',
		'provider-base-url',
		'provider-endpoint-key'
	])
		on(id, 'input', () => {
			if (!state.operationInFlight && !state.activeOAuth) {
				invalidateDraft();
				if (id === 'provider-base-url') renderEndpointAddressHelp();
			}
		});
	on('provider-model', 'change', () => {
		if (!state.operationInFlight && !state.activeOAuth) {
			clearTest();
			if (state.providerEditor?.endpoint) {
				state.providerEditor.saved = false;
				state.dirtyForms.add('provider-form');
			}
			renderProviderSelection();
		}
	});
	on('provider-model-manual', 'change', () => {
		if (!state.operationInFlight && !state.activeOAuth) {
			clearTest();
			if (state.providerEditor?.endpoint) {
				state.providerEditor.saved = false;
				state.dirtyForms.add('provider-form');
			}
			renderProviderSelection();
		}
	});
	on('provider-model-id', 'input', () => {
		if (!state.operationInFlight && !state.activeOAuth) invalidateDraft();
	});
	on('load-provider-models', 'click', () => {
		if (!state.operationInFlight && !state.activeOAuth) void loadModels();
	});
	on('test-provider', 'click', () => void testSelectedModel());
	on('save-provider-endpoint', 'click', () => void saveEndpoint());
	on('save-provider-details', 'click', () => void saveEndpoint({ detailsOnly: true }));
	on('test-current-model', 'click', () => {
		const current = state.providerCurrentModel;
		if (
			!current ||
			byId('test-current-model').disabled ||
			state.operationInFlight ||
			state.activeOAuth
		)
			return;
		void verifyProvider(
			'Testing current model response',
			() => state.api.operation('agent.readiness', current),
			{
				...current,
				current: true
			}
		);
	});
	on('use-provider-model', 'click', () => {
		if (byId('use-provider-model').disabled) return;
		return applyDefaultModel(selectedId(), selectedModel(), true);
	});
	on('finish-provider-setup', 'click', () => {
		const current = state.providerCurrentModel;
		if (state.operationInFlight || !current || !testedModel(current.provider, current.model))
			return;
		state.awaitingSetupFinish = false;
		hide('finish-provider-setup', true);
		renderPhase(
			state.currentSnapshot.lifecycle?.state === 'known'
				? state.currentSnapshot.lifecycle.value
				: 'ready'
		);
		showView('overview', { focus: true });
	});
	on('start-provider-oauth', 'click', async () => {
		if (state.operationInFlight || state.activeOAuth) return;
		const provider = selectedId();
		const method = selectedProviderMethod();
		if (!provider || method?.type !== 'oauth') return;
		const inputs = {};
		for (const control of all('[data-oauth-key]:not(:disabled)')) {
			if (!control.value) {
				notice('Complete the sign-in fields first.', 'error', { persist: true });
				control.focus();
				return;
			}
			inputs[control.dataset.oauthKey] = control.value;
		}
		clearTest();
		const outcome = await providerOperation('Opening provider sign-in', () =>
			state.api.operation('agent.oauthStart', { provider, method: method.index, inputs })
		);
		if (!outcome.ok) return;
		const result = outcome.value;
		state.activeOAuth = { provider, method: method.index, mode: result.method };
		lockOAuthControls(true);
		hide('cancel-provider-oauth', false);
		hide('oauth-progress', false);
		text(
			'oauth-instructions',
			result.instructions || 'Return here when your provider finishes sign-in.'
		);
		hide('oauth-code-field', result.method !== 'code');
		hide('finish-provider-oauth', false);
		if (result.method === 'code') byId('oauth-code').focus();
	});
	on('cancel-provider-oauth', 'click', () => {
		if (!state.operationInFlight) {
			resetOAuthAttempt();
			renderProviderMethod();
		}
	});
	on('finish-provider-oauth', 'click', async () => {
		if (!state.activeOAuth || state.operationInFlight) return;
		const attempt = state.activeOAuth;
		const code = field('oauth-code').trim();
		if (attempt.mode === 'code' && !code) {
			notice('Paste your provider’s authorization code first.', 'error', { persist: true });
			byId('oauth-code').focus();
			return;
		}
		const outcome = await providerOperation(
			'Saving provider sign-in',
			() =>
				state.api.operation('agent.oauthFinish', {
					provider: attempt.provider,
					method: attempt.method,
					...(code ? { code } : {})
				}),
			'Sign-in saved. Choose a model to test or use.'
		);
		if (!outcome.ok) return;
		state.providerEditor.committed = true;
		text('cancel-provider-editor', 'Done');
		resetOAuthAttempt();
		const settings = await loadProviders(false, true);
		if (!settings || state.providerEditor?.provider !== attempt.provider) return;
		state.providerEditor.saved = true;
		state.dirtyForms.delete('provider-form');
		text('provider-editor-message', 'Sign-in saved. No response test has been run.');
		showEditorStage('model');
	});
}
