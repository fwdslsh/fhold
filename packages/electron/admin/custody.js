import { instanceCapability, openCodeChat } from './instance-presentation.js';
import { navigationOrigin, openDetail, renderLocation, returnToNavigation } from './navigation.js';
import { state } from './state.js';
import { byId, inlineValidation, message, notice, operation, setFormClean, setOptions } from './ui.js';

let review;
let credentialEntry;
let credentialToReplace;
let revisionFrom;
let taskEntry;
let credentials = [];
const addCredentialOption = '@new';

function updateCredentialFields() {
	const adding = byId('custody-task-credential').value === addCredentialOption;
	byId('custody-new-credential').hidden = !adding;
	byId('custody-task-credential-name').disabled = !adding;
	const value = byId('custody-task-credential-value');
	value.disabled = !adding;
	if (!adding) value.value = '';
}

function renderCredentialPicker(preferred = byId('custody-task-credential').value) {
	const select = byId('custody-task-credential');
	byId('custody-credential-picker').hidden = !credentials.length;
	setOptions(
		select,
		[
			{ value: '', label: 'Choose a saved credential' },
			...credentials,
			{ value: addCredentialOption, label: 'Add a credential' }
		],
		credentials.length ? preferred : addCredentialOption
	);
	updateCredentialFields();
}

function rememberCredential(name, selected) {
	credentials = [...new Set([...credentials, name])].sort();
	renderCredentialPicker(selected);
	renderCredentialList(credentials);
}

function renderCredentialList(names) {
	const list = byId('custody-credential-list');
	list.replaceChildren();
	list.hidden = !names?.length;
	const status = byId('custody-credential-status');
	status.textContent = names === undefined
		? 'Saved credentials could not be listed.'
		: names.length ? '' : 'No saved credentials';
	status.hidden = !status.textContent;
	for (const name of names || []) {
		const row = document.createElement('li');
		row.className = 'collection-row';
		const label = document.createElement('strong');
		label.className = 'collection-identity';
		label.textContent = name;
		const replace = document.createElement('button');
		replace.type = 'button';
		replace.textContent = 'Replace';
		replace.className = 'secondary';
		replace.setAttribute('aria-label', `Replace credential ${name}`);
		replace.addEventListener('click', () => openCredential(replace, name));
		const use = document.createElement('button');
		use.type = 'button';
		use.textContent = 'Use in task';
		use.className = 'secondary';
		use.setAttribute('aria-label', `Use credential ${name} in a task`);
		use.addEventListener('click', () => {
			if (state.operationInFlight) return;
			if (state.dirtyForms.has('custody-task-form') &&
				!window.confirm('Discard the unsaved task draft and start with this credential?')) return;
			clearTask();
			revisionFrom = undefined;
			renderCredentialPicker(name);
			openTask(use);
		});
		const actions = document.createElement('div');
		actions.className = 'button-row';
		actions.append(use, replace);
		row.append(label, actions);
		list.append(row);
	}
}

function clearTask() {
	for (const suffix of ['name', 'credential-name', 'credential-value', 'script'])
		byId(`custody-task-${suffix}`).value = '';
	byId('custody-task-allow').checked = false;
	byId('custody-task-script').setCustomValidity('');
	renderCredentialPicker('');
	setFormClean('custody-task-form');
}
function renderPage(page) {
	for (const status of byId('custody-panel').querySelectorAll('[data-action-status]'))
		if (!status.closest(`[data-custody-page="${page}"]`)) status.remove();
	byId('custody-task-revision').hidden = !revisionFrom;
	byId('custody-task-revision').textContent = revisionFrom
		? `Use a new name for this revision. Revoke access to ${revisionFrom} when you’re done with it.`
		: '';
	byId('custody-task-heading').textContent = revisionFrom
		? `New revision of ${revisionFrom}`
		: 'New assistant task';
	byId('custody-task-form').dataset.title = byId('custody-task-heading').textContent;
	if (page !== 'secret') byId('custody-secret-value').value = '';
	if (page !== 'task') byId('custody-task-credential-value').value = '';
	for (const node of byId('custody-forms').querySelectorAll('[data-custody-page]'))
		node.hidden = node.dataset.custodyPage !== page;
	byId('custody-review-heading').textContent = review?.name || 'Task access';
	// The breadcrumb names the page by its title; keep it equal to the heading.
	byId('custody-review-panel').dataset.title = byId('custody-review-heading').textContent;
	byId('custody-load-actions').hidden = page !== 'list';
	byId('custody-status').hidden = page !== 'list' || !byId('custody-status').textContent;
	if (page !== 'list') byId('custody-retry-row').hidden = true;
	renderLocation();
}
const taskPages = {
	list: 'custody-panel',
	credentials: 'custody-credentials-panel',
	secret: 'custody-secret-form',
	task: 'custody-task-form',
	review: 'custody-review-panel'
};

function showPage(page, options) {
	openDetail(taskPages[page], options);
}
function openTask(control, origin = navigationOrigin()) {
	taskEntry = { origin, control };
	showPage('task');
}
function credentialForm(name) {
	credentialToReplace = name;
	const form = byId('custody-secret-form');
	form.reset();
	const title = name ? `Replace ${name}` : 'Add credential';
	form.dataset.title = title;
	byId('custody-secret-heading').textContent = title;
	byId('custody-secret-name').disabled = Boolean(name);
	byId('custody-secret-name-field').hidden = Boolean(name);
	byId('custody-secret-replace-help').hidden = !name;
	byId('custody-secret-fields').hidden = false;
	byId('custody-secret-submit').hidden = false;
	byId('custody-secret-submit').textContent = name ? 'Replace credential' : 'Save credential';
	byId('custody-secret-saved').hidden = true;
	byId('custody-secret-saved').textContent = '';
}
function openCredential(control, name) {
	credentialEntry = { origin: navigationOrigin(), control };
	credentialForm(name);
	showPage('secret');
}
function returnFromCredential() {
	const entry = credentialEntry;
	byId('custody-secret-value').value = '';
	if (!returnToNavigation(entry?.origin, entry?.control)) showPage('credentials');
}
function taskCredential(value) {
	try {
		const ref = JSON.parse(value.task)?.steps?.[0]?.secret?.[0];
		return /^secrets\/([a-z][a-z0-9-]{0,47}):CREDENTIAL$/.exec(ref)?.[1] ?? '';
	} catch {
		return '';
	}
}
export function resetCustody() {
	taskEntry = undefined;
	review = undefined;
	delete byId('custody-review-panel').dataset.reviewTask;
	credentialEntry = undefined;
	credentials = [];
	renderCredentialList([]);
	credentialForm();
	revisionFrom = undefined;
	clearTask();
	for (const status of byId('custody-panel').querySelectorAll('[data-action-status]'))
		status.remove();
	byId('custody-task-list').replaceChildren();
	byId('custody-review').textContent = '';
	byId('custody-use-task').hidden = true;
	byId('custody-copy-command').hidden = true;
	byId('custody-review-credential').textContent = '';
	byId('custody-setup-guide').hidden = true;
	byId('custody-approve').disabled = true;
	setStatus('Loading private tasks…', 'loading-status');
	byId('custody-forms').hidden = true;
	byId('custody-review-panel').hidden = true;
	renderPage('list');
}
// One status line: the shared loading mark, the shared error note with a retry,
// or plain supporting text.
function setStatus(text, tone = 'help-text') {
	const status = byId('custody-status');
	status.textContent = text;
	status.className = tone;
	status.setAttribute('role', tone === 'error-note' ? 'alert' : 'status');
	status.hidden = !text;
	// The retry control stays in place, disabled, while its own read runs.
	if (tone !== 'loading-status') byId('custody-retry-row').hidden = tone !== 'error-note';
}
export function renderCustodyChatAction(snapshot) {
	byId('custody-use-task').textContent = openCodeChat(snapshot).available
		? 'Copy request & open chat'
		: 'Copy chat request';
}
function renderReview(value, options) {
	review = value;
	if (value?.name) byId('custody-review-panel').dataset.reviewTask = value.name;
	else delete byId('custody-review-panel').dataset.reviewTask;
	byId('custody-approve').disabled = true;
	byId('custody-review-panel').hidden = !value;
	if (!value) {
		showPage('list');
		return;
	}
	byId('custody-review').textContent = value.script;
	const credential = taskCredential(value);
	byId('custody-review-credential').textContent = credential ? `Uses credential ${credential}` : '';
	byId('custody-review-credential').hidden = !credential;
	const status = byId('custody-grant-status');
	status.textContent = value.approved ? 'Assistant can run' : 'Assistant access off';
	status.className = `status-badge ${value.approved ? 'success' : 'neutral'}`;
	byId('custody-use-task').hidden = !value.approved;
	byId('custody-copy-command').hidden = !value.approved;
	renderCustodyChatAction(state.currentSnapshot);
	byId('custody-access-decision').hidden = value.approved;
	byId('custody-revoke').hidden = !value.approved;
	byId('custody-approve').hidden = value.approved;
	byId('custody-approve').disabled = value.approved;
	byId('custody-revision-note').hidden = !revisionFrom;
	byId('custody-revision-note').textContent = revisionFrom
		? `After checking this revision, revoke access to ${revisionFrom} when you’re done with it.`
		: '';
	showPage('review', options);
}
async function invoke(input, confirmed = false, options = {}) {
	const origin = navigationOrigin();
	const progress = ['inspect', 'review'].includes(input.action)
		? 'Loading task'
		: 'Saving changes';
	const success = {
		review: '',
		'set-secret': 'Credential saved.',
		approve: 'Assistant access enabled.',
		revoke: 'Assistant access revoked.'
	};
	const result = await operation(
		progress,
		() => state.api.operation('agent.custody', input, { confirmed }),
		success[input.action],
		options
	);
	if (result?.review && JSON.stringify(origin) === JSON.stringify(navigationOrigin()))
		renderReview(result.review);
	return result;
}
// History stores only the public task name. Reopen through the native review boundary;
// never let the last displayed task become the approval target of another entry.
export async function restoreCustodyReview(name) {
	if (!name || typeof name !== 'string') {
		renderReview(undefined);
		return;
	}
	if (review?.name === name) {
		renderReview(review);
		return;
	}
	const target = state.currentSnapshot;
	const route = JSON.stringify(globalThis.history?.state);
	const result = await operation(
		'Reading private task access',
		async () => {
			renderReview(undefined);
			return state.api.operation('agent.custody', { action: 'review', name }, { confirmed: false });
		},
		'Task ready for review.',
		{ statusTarget: byId('custody-task-inventory') }
	);
	if (
		target !== state.currentSnapshot ||
		state.currentView !== 'system' ||
		byId('custody-panel').hidden ||
		route !== JSON.stringify(globalThis.history?.state)
	)
		return false;
	if (result?.review?.name === name) renderReview(result.review);
}

function unavailable(message, tone) {
	byId('custody-forms').hidden = true;
	byId('custody-setup-guide').hidden = true;
	byId('custody-task-list').replaceChildren();
	review = undefined;
	delete byId('custody-review-panel').dataset.reviewTask;
	byId('custody-review-panel').hidden = true;
	setStatus(message, tone);
}
async function load({ quiet = false } = {}) {
	const capability = instanceCapability('agent.custody');
	if (!capability.supported) {
		unavailable(
			capability.reason || 'Private tasks are unavailable for this assistant.',
			'capability-note'
		);
		return;
	}
	if (byId('custody-forms').hidden) setStatus('Loading private tasks…', 'loading-status');
	byId('custody-setup-guide').hidden = true;
	let failure = '';
	const statusTarget = byId('custody-panel');
	const result = await operation(
		'Reading private task access',
		async () => {
			try {
				return await state.api.operation(
					'agent.custody',
					{ action: 'inspect' },
					{ confirmed: false }
				);
			} catch (error) {
				failure = message(error);
				throw error;
			}
		},
		'',
		{ quiet, statusTarget }
	);
	if (!result) {
		// One error with its retry, in place of the list.
		notice('', 'success', { statusTarget });
		unavailable(`Private tasks could not be loaded. ${failure}`.trim(), 'error-note');
		return;
	}
	if (document.activeElement === byId('custody-retry')) byId('custody-heading').focus();
	setStatus(result.enabled ? result.reason || '' : 'Private task access needs setup on this host.');
	byId('custody-forms').hidden = !result.enabled;
	byId('custody-setup-guide').hidden = result.enabled;
	credentials = result.credentials || [];
	renderCredentialPicker();
	renderCredentialList(result.credentials);
	if (!result.enabled) {
		review = undefined;
		byId('custody-review-panel').hidden = true;
		delete byId('custody-review-panel').dataset.reviewTask;
	}
	const taskList = byId('custody-task-list');
	taskList.replaceChildren();
	taskList.hidden = !result.tasks?.length;
	byId('custody-empty').hidden = !result.enabled || !taskList.hidden;
	for (const name of result.tasks || []) {
		const accessGranted = result.grants?.includes(name);
		const row = document.createElement('li');
		row.className = 'collection-row custody-task-row';
		const identity = document.createElement('span');
		identity.className = 'collection-identity';
		const title = document.createElement('strong');
		title.textContent = name;
		const status = document.createElement('small');
		status.textContent = accessGranted ? 'Assistant can run' : 'Assistant access off';
		identity.append(title, status);
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'custody-task-link';
		button.append(identity);
		button.setAttribute('aria-label', `Open ${name}`);
		row.append(button);
		if (accessGranted) {
			const use = document.createElement('button');
			use.type = 'button';
			use.className = 'secondary';
			use.textContent = 'Copy run request';
			use.setAttribute('aria-label', `Copy run request for ${name}`);
			use.addEventListener('click', () => useTask(name, use));
			const revoke = document.createElement('button');
			revoke.type = 'button';
			revoke.className = 'secondary danger';
			revoke.textContent = 'Revoke access';
			revoke.setAttribute('aria-label', `Revoke ${name}`);
			revoke.hidden = true;
			revoke.addEventListener('click', () => revokeTask(name, revoke));
			button.addEventListener('click', async () => {
				const result = await invoke({ action: 'review', name }, false, { statusTarget: button });
				if (result?.review) return;
				// A missing or damaged task still has a revocable native grant.
				use.hidden = true;
				revoke.hidden = false;
			});
			row.append(use, revoke);
		} else {
			button.addEventListener('click', () => invoke({ action: 'review', name }, false, { statusTarget: button }));
		}
		taskList.append(row);
	}
}

function useTask(name, statusTarget) {
	const { available } = openCodeChat(state.currentSnapshot);
	return operation(
		'Preparing chat request',
		async () => {
			const { review: current } = await state.api.operation(
				'agent.custody', { action: 'review', name }, { confirmed: false }
			);
			if (!current?.approved || current.name !== name)
				throw new Error('This task needs approval. Open the task to review it.');
			await state.api.copyText(`Run my private task "${name}" using this command:\n\n${current.command}`);
			if (!available) return;
			try {
				await state.api.openOpenCode();
			} catch (error) {
				throw Error(`Request copied. Could not open chat. ${message(error)}`);
			}
		},
		available ? 'Request copied. Paste it in OpenCode to run the task.' : 'Request copied.',
		{ statusTarget }
	);
}

async function grantTask(value) {
	const matchesGrant = (candidate) =>
		candidate?.approved && candidate.name === value.name && candidate.digest === value.digest;
	try {
		const { review: current } = await state.api.operation(
			'agent.custody',
			{ action: 'approve', name: value.name, digest: value.digest },
			{ confirmed: true }
		);
		if (matchesGrant(current)) return current;
		throw Error('Could not confirm access.');
	} catch (error) {
		// A lost response can follow a successful write. Read back without repeating it.
		let current;
		try {
			({ review: current } = await state.api.operation(
				'agent.custody', { action: 'review', name: value.name }, { confirmed: false }
			));
		} catch {
			throw Error('Access could not be verified. Reopen the task before trying again.');
		}
		if (matchesGrant(current)) return current;
		throw error;
	}
}

async function approveTask(value, statusTarget) {
	const origin = navigationOrigin();
	const granted = await operation(
		'Allowing assistant access',
		() => grantTask(value),
		'',
		{ statusTarget }
	);
	if (granted && JSON.stringify(origin) === JSON.stringify(navigationOrigin())) {
		renderReview(granted);
		notice('Assistant access enabled.', 'success', { statusTarget });
	}
	return granted;
}

async function revokeTask(name, statusTarget) {
	if (state.operationInFlight || !window.confirm('Revoke future invocations? Already-running tasks are not stopped.'))
		return;
	if (await invoke({ action: 'revoke', name }, true, { statusTarget })) {
		renderReview(undefined);
		await load({ quiet: true });
	}
}

export function bindCustodyEvents() {
	byId('custody-forms').addEventListener('detail-change', (event) => {
		const selected = event.detail?.id;
		const page = selected ? byId(selected).dataset.custodyPage : 'list';
		renderPage(page);
	});
	inlineValidation(byId('custody-secret-form'));
	inlineValidation(byId('custody-task-form'));
	const discard = document.createElement('button');
	discard.type = 'button';
	discard.id = 'custody-task-discard';
	discard.className = 'secondary';
	discard.textContent = 'Cancel';
	discard.addEventListener('click', () => {
		if (state.operationInFlight) return;
		clearTask();
		revisionFrom = undefined;
		// Finish at the entry route rather than pushing the inventory after the draft.
		if (!returnToNavigation(taskEntry?.origin, taskEntry?.control)) showPage('list');
	});
	byId('custody-task-form').querySelector('.form-actions').prepend(discard);
	byId('custody-revise').addEventListener('click', (event) => {
		if (!review || state.operationInFlight) return;
		if (
			state.dirtyForms.has('custody-task-form') &&
			!window.confirm('Discard the unsaved draft and create a revision of this task?')
		)
			return;
		clearTask();
		revisionFrom = review.name;
		byId('custody-task-script').value = review.script;
		renderCredentialPicker(taskCredential(review));
		openTask(event.currentTarget);
		byId('custody-task-name').focus();
	});
	byId('custody-panel').addEventListener('detail-open', (event) => {
		if (event.detail?.resetChildren === false) return;
		if (!state.operationInFlight) void load({ quiet: true });
	});
	byId('custody-add-task').addEventListener('click', (event) => {
		if (!state.dirtyForms.has('custody-task-form')) {
			clearTask();
			revisionFrom = undefined;
		}
		openTask(event.currentTarget);
	});
	byId('custody-manage-credentials').addEventListener('click', () => showPage('credentials'));
	byId('custody-add-credential').addEventListener('click', (event) => openCredential(event.currentTarget));
	byId('custody-task-credential').addEventListener('change', () => {
		updateCredentialFields();
		if (byId('custody-task-credential').value === addCredentialOption)
			byId('custody-task-credential-name').focus();
	});
	byId('custody-task-script').addEventListener('input', (event) =>
		event.currentTarget.setCustomValidity('')
	);
	byId('custody-approve').disabled = true;
	byId('custody-load').addEventListener('click', load);
	byId('custody-retry').addEventListener('click', load);
	byId('custody-secret-cancel').addEventListener('click', () => {
		if (state.operationInFlight) return;
		returnFromCredential();
	});
	byId('custody-secret-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight) return;
		const replacing = credentialToReplace;
		const input = {
			action: 'set-secret',
			name: replacing || byId('custody-secret-name').value,
			value: byId('custody-secret-value').value,
			...(replacing ? {} : { createOnly: true })
		};
		byId('custody-secret-value').value = '';
		try {
			const form = event.currentTarget;
			const origin = navigationOrigin();
			const result = await invoke(input, true, { statusTarget: form });
			if (!result) return;
			if (!replacing) rememberCredential(input.name);
			if (JSON.stringify(origin) !== JSON.stringify(navigationOrigin())) return;
			notice('', 'success', { statusTarget: form });
			const confirmation = byId('custody-secret-saved');
			confirmation.textContent = replacing ? `Replaced ${input.name}.` : `Saved ${input.name}.`;
			confirmation.hidden = false;
			returnFromCredential();
		} finally {
			input.value = '';
		}
	});
	byId('custody-task-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight) return;
		const form = event.currentTarget;
		const origin = navigationOrigin();
		const access = byId('custody-task-allow');
		const allow = access.checked;
		const fields = form.querySelectorAll('input, textarea');
		const select = byId('custody-task-credential');
		const adding = select.value === addCredentialOption;
		const value = byId('custody-task-credential-value');
		const credential = adding ? byId('custody-task-credential-name').value : select.value;
		const editor = byId('custody-task-script');
		const script = editor.value.startsWith('#!') ? editor.value : '#!/bin/sh\n' + editor.value;
		if (!script.startsWith('#!/bin/sh\n') || script.length > 32_768 || !editor.value.trim()) {
			editor.setCustomValidity('Enter a POSIX shell script of up to 32,768 characters, including its shell header.');
			editor.reportValidity();
			return;
		}
		const task = {
			action: 'save-task',
			name: byId('custody-task-name').value,
			credential,
			script
		};
		let secret = adding ? value.value : '';
		value.value = '';
		for (const field of fields) field.readOnly = true;
		select.disabled = true;
		access.disabled = true;
		try {
			const result = await operation(
				'Saving task',
				async () => {
					if (adding) {
						await state.api.operation(
							'agent.custody',
							{ action: 'set-secret', name: credential, value: secret, createOnly: true },
							{ confirmed: true }
						);
						secret = '';
						rememberCredential(credential, credential);
					}
					let stored;
					try {
						const saved = await state.api.operation('agent.custody', task, { confirmed: true });
						if (!saved?.review) throw Error('Could not confirm that the task was saved.');
						stored = saved.review;
					} catch (error) {
						if (!adding) throw error;
						throw Error('Credential saved. ' + message(error));
					}
					if (!allow) return { review: stored };
					if (stored.name !== task.name || stored.script !== task.script || taskCredential(stored) !== task.credential)
						return {
							review: stored,
							grantError: 'Task saved. The stored script or credential differs from this form. Review it before allowing access.'
						};
					// Keep the exact task and the explicit access decision in the same
					// tracked operation, even if the operator opens a different tab.
					try {
						return { review: await grantTask(stored) };
					} catch (error) {
						return { review: stored, grantError: 'Task saved. ' + message(error) };
					}
				},
				'',
				{ statusTarget: form }
			);
			if (!result) return;
			clearTask();
			if (form.checkVisibility() && JSON.stringify(origin) === JSON.stringify(navigationOrigin())) {
				renderReview(result.review, { replaceHistory: true });
				const statusTarget = byId('custody-invocation');
				if (result.grantError) notice(result.grantError, 'error', { statusTarget });
				else if (allow) notice('Assistant access enabled.', 'success', { statusTarget });
			}
		} finally {
			secret = '';
			for (const field of fields) field.readOnly = false;
			select.disabled = false;
			access.disabled = false;
		}
	});
	byId('custody-approve').addEventListener('click', async () => {
		if (!review || review.approved || state.operationInFlight ||
			!byId('custody-review-panel').checkVisibility()) return;
		if (await approveTask(review, byId('custody-invocation')))
			await load({ quiet: true });
	});
	byId('custody-revoke').addEventListener('click', async (event) => {
		if (review) await revokeTask(review.name, event.currentTarget);
	});
	byId('custody-copy-command').addEventListener('click', () => {
		if (!review?.approved) return;
		return operation(
			'Copying task command',
			() => state.api.copyText(review.command),
			'Task command copied.',
			{ statusTarget: byId('custody-definition') }
		);
	});
	byId('custody-use-task').addEventListener('click', () => {
		if (!review?.approved) return;
		return useTask(review.name, byId('custody-invocation'));
	});
	byId('custody-copy-definition').addEventListener('click', () => {
		if (!review?.task) return;
		return operation('Copying AKM definition', () => state.api.copyText(review.task),
			'AKM definition copied.', { statusTarget: byId('custody-definition') });
	});
	window.addEventListener('pagehide', resetCustody);
}
