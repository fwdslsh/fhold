import { instanceCapability } from './instance-presentation.js';
import { navigationOrigin, openDetail, renderLocation, returnToNavigation } from './navigation.js';
import { state } from './state.js';
import { byId, formDraft, message, notice, operation, setFormClean } from './ui.js';

let review;
let returnControl;
let savedCredential;
let revisionFrom;
let taskOrigin;
function clearTask() {
	for (const suffix of ['name', 'credential', 'script']) byId(`custody-task-${suffix}`).value = '';
	setFormClean('custody-task-form');
}
function renderPage(page, { focus = true } = {}) {
	byId('custody-risk').hidden = page !== 'list';
	for (const status of byId('custody-panel').querySelectorAll('[data-action-status]'))
		status.remove();
	byId('custody-task-revision').hidden = !revisionFrom;
	byId('custody-task-revision').textContent = revisionFrom
		? `Revising ${revisionFrom}. Choose a new task name and its credential. The original task and approval stay unchanged.`
		: '';
	byId('custody-task-heading').textContent = revisionFrom
		? `New revision of ${revisionFrom}`
		: 'New task draft';
	byId('custody-task-form').dataset.title = byId('custody-task-heading').textContent;
	if (page !== 'secret') byId('custody-secret-value').value = '';
	for (const node of byId('custody-forms').querySelectorAll('[data-custody-page]'))
		node.hidden = node.dataset.custodyPage !== page;
	byId('custody-review-heading').textContent = review?.name
		? `Review ${review.name}`
		: 'Review task access';
	// The breadcrumb names the page by its title; keep it equal to the heading.
	byId('custody-review-panel').dataset.title = byId('custody-review-heading').textContent;
	byId('custody-load-actions').hidden = page !== 'list';
	byId('custody-status').hidden = page !== 'list';
	if (page !== 'list') byId('custody-retry-row').hidden = true;
	if (focus) {
		const target =
			page === 'list' && returnControl?.isConnected
				? returnControl
				: byId(page === 'list' ? 'custody-heading' : `custody-${page}-heading`);
		target.focus();
	}
	renderLocation();
}
function showPage(page) {
	if (page === 'task' && byId('custody-task-form').hidden) taskOrigin = navigationOrigin();
	openDetail(
		page === 'list'
			? 'custody-panel'
			: page === 'review'
				? 'custody-review-panel'
				: `custody-${page}-form`
	);
}
export function resetCustody() {
	taskOrigin = undefined;
	review = undefined;
	delete byId('custody-review-panel').dataset.reviewTask;
	savedCredential = undefined;
	revisionFrom = undefined;
	byId('custody-use-credential').hidden = true;
	setFormClean('custody-task-form');
	for (const status of byId('custody-panel').querySelectorAll('[data-action-status]'))
		status.remove();
	for (const id of [
		'custody-secret-name',
		'custody-secret-value',
		'custody-task-name',
		'custody-task-credential',
		'custody-task-script'
	])
		byId(id).value = '';
	byId('custody-task-list').replaceChildren();
	byId('custody-review').textContent = '';
	for (const field of ['command', 'definition']) byId(`custody-review-${field}`).textContent = '';
	byId('custody-reviewed').checked = false;
	byId('custody-approve').disabled = true;
	setStatus('Load private task access to inspect this assistant.');
	byId('custody-forms').hidden = true;
	byId('custody-review-panel').hidden = true;
	returnControl = undefined;
	renderPage('list', { focus: false });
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
function renderApproval() {
	byId('custody-approve').disabled = !byId('custody-reviewed').checked;
	byId('custody-approve-help').hidden =
		byId('custody-approve').hidden || !byId('custody-approve').disabled;
}
function renderReview(value) {
	review = value;
	if (value?.name) byId('custody-review-panel').dataset.reviewTask = value.name;
	else delete byId('custody-review-panel').dataset.reviewTask;
	byId('custody-reviewed').checked = false;
	byId('custody-approve').disabled = true;
	byId('custody-review-panel').hidden = !value;
	if (!value) {
		showPage('list');
		return;
	}
	byId('custody-review-command').textContent = value.command;
	byId('custody-review').textContent = value.script;
	byId('custody-review-definition').textContent = value.task;
	byId('custody-grant-status').textContent = value.approved
		? 'Approved for repeated use.'
		: 'Not approved.';
	byId('custody-revoke').hidden = !value.approved;
	byId('custody-approve').hidden = value.approved;
	renderApproval();
	byId('custody-revision-note').hidden = !revisionFrom;
	byId('custody-revision-note').textContent = revisionFrom
		? `This is a separate task. After verifying it, return to ${revisionFrom} and revoke its approval if it is no longer needed.`
		: '';
	showPage('review');
}
async function invoke(input, confirmed = false, options = {}) {
	const progress = ['inspect', 'review'].includes(input.action)
		? 'Reading private task access'
		: 'Updating private task access';
	const success = {
		inspect: 'Private task access loaded.',
		review: 'Task ready for review.',
		'save-task': 'Draft saved. Review it before approving.',
		'set-secret': 'Credential saved.',
		approve: 'Task approved.',
		revoke: 'Approval revoked.'
	};
	const result = await operation(
		progress,
		() => state.api.operation('agent.custody', input, { confirmed }),
		success[input.action],
		options
	);
	if (result?.review) renderReview(result.review);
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
		'Private task access loaded.',
		{ quiet, statusTarget }
	);
	if (!result) {
		// One error with its retry, in place of the list.
		notice('', 'success', { statusTarget });
		unavailable(`Private tasks could not be loaded. ${failure}`.trim(), 'error-note');
		return;
	}
	if (document.activeElement === byId('custody-retry')) byId('custody-heading').focus();
	setStatus(
		result.reason || (result.enabled ? '' : 'Private tasks are not enabled on this assistant.')
	);
	byId('custody-forms').hidden = !result.enabled;
	if (!result.enabled) renderReview(undefined);
	byId('custody-task-list').replaceChildren();
	for (const name of result.tasks || []) {
		const row = document.createElement('div');
		row.className = 'collection-row';
		const identity = document.createElement('div');
		identity.className = 'collection-identity';
		const title = document.createElement('strong');
		title.textContent = name;
		const status = document.createElement('small');
		status.textContent = result.grants?.includes(name) ? 'Approved' : 'Needs approval';
		identity.append(title, status);
		row.append(identity);
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'secondary';
		button.textContent = 'Review';
		button.setAttribute('aria-label', `Review ${name}`);
		button.addEventListener('click', () => {
			returnControl = button;
			return invoke({ action: 'review', name });
		});
		const actions = document.createElement('div');
		actions.className = 'button-row';
		actions.append(button);
		row.append(actions);
		if (result.grants?.includes(name)) {
			const revoke = document.createElement('button');
			revoke.type = 'button';
			revoke.className = 'secondary danger';
			revoke.textContent = 'Revoke';
			revoke.setAttribute('aria-label', `Revoke ${name}`);
			revoke.addEventListener('click', async () => {
				if (
					state.operationInFlight ||
					!window.confirm(
						`Revoke future invocations of ${name}? Already-running tasks are not stopped.`
					)
				)
					return;
				if (await invoke({ action: 'revoke', name }, true, { statusTarget: revoke })) {
					renderReview(undefined);
					await load({ quiet: true });
				}
			});
			actions.append(revoke);
		}
		byId('custody-task-list').append(row);
	}
	if (!result.tasks?.length) {
		const empty = document.createElement('p');
		empty.textContent = 'No tasks created in Admin yet.';
		byId('custody-task-list').append(empty);
	}
}
export function bindCustodyEvents() {
	byId('custody-forms').addEventListener('detail-change', (event) => {
		const selected = event.detail?.id;
		const page = selected ? byId(selected).dataset.custodyPage : 'list';
		renderPage(page, { focus: false });
	});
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
		if (!returnToNavigation(taskOrigin, returnControl)) showPage('list');
	});
	byId('custody-task-form').querySelector('.form-actions').prepend(discard);
	byId('custody-use-credential').addEventListener('click', () => {
		if (!savedCredential || state.operationInFlight) return;
		if (
			state.dirtyForms.has('custody-task-form') &&
			!window.confirm('Discard the unsaved task draft and start a task using this credential?')
		)
			return;
		clearTask();
		revisionFrom = undefined;
		byId('custody-task-credential').value = savedCredential;
		showPage('task');
		byId('custody-task-name').focus();
	});
	byId('custody-revise').addEventListener('click', () => {
		if (!review || state.operationInFlight) return;
		if (
			state.dirtyForms.has('custody-task-form') &&
			!window.confirm('Discard the unsaved draft and create a revision of this task?')
		)
			return;
		clearTask();
		revisionFrom = review.name;
		byId('custody-task-script').value = review.script;
		// The native review exposes the exact task text, not a parsed credential API.
		// Ask for the public credential name rather than interpreting its YAML here.
		showPage('task');
		byId('custody-task-name').focus();
	});
	byId('custody-panel').addEventListener('detail-open', (event) => {
		if (event.detail?.resetChildren === false) return;
		if (!state.operationInFlight) void load({ quiet: true });
	});
	for (const [id, page] of [
		['custody-add-task', 'task'],
		['custody-add-credential', 'secret']
	])
		byId(id).addEventListener('click', (event) => {
			returnControl = event.currentTarget;
			if (page === 'task' && !state.dirtyForms.has('custody-task-form')) {
				clearTask();
				revisionFrom = undefined;
			}
			if (page === 'secret') {
				byId('custody-use-credential').hidden = true;
				savedCredential = undefined;
			}
			showPage(page);
		});
	byId('custody-approve').disabled = true;
	byId('custody-reviewed').addEventListener('change', renderApproval);
	byId('custody-load').addEventListener('click', load);
	byId('custody-retry').addEventListener('click', load);
	byId('custody-secret-cancel').addEventListener('click', () => {
		if (state.operationInFlight) return;
		byId('custody-secret-name').value = '';
		showPage('list');
		if (returnControl?.isConnected) returnControl.focus();
	});
	byId('custody-secret-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight) return;
		const input = {
			action: 'set-secret',
			name: byId('custody-secret-name').value,
			value: byId('custody-secret-value').value
		};
		byId('custody-secret-value').value = '';
		try {
			if (await invoke(input, true, { statusTarget: event.currentTarget })) {
				savedCredential = input.name;
				byId('custody-use-credential').hidden = false;
			}
		} finally {
			input.value = '';
		}
	});
	byId('custody-task-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight) return;
		const form = byId('custody-task-form');
		const submitted = JSON.stringify(formDraft(form));
		const name = byId('custody-task-name').value;
		const result = await invoke(
			{
				action: 'save-task',
				name,
				credential: byId('custody-task-credential').value,
				script: byId('custody-task-script').value
			},
			true,
			{ statusTarget: form }
		);
		if (result) {
			const unchanged = JSON.stringify(formDraft(form)) === submitted;
			if (unchanged) setFormClean('custody-task-form');
			await load({ quiet: true });
			if (unchanged && JSON.stringify(formDraft(form)) === submitted)
				await invoke({ action: 'review', name }, false, { statusTarget: form });
		}
	});
	byId('custody-approve').addEventListener('click', async (event) => {
		if (!review || !byId('custody-reviewed').checked || state.operationInFlight) return;
		if (
			!window.confirm(
				`Allow repeated execution of ${review.name} using its private credential? Only approve code and destinations you trust.`
			)
		)
			return;
		if (
			await invoke({ action: 'approve', name: review.name, digest: review.digest }, true, {
				statusTarget: event.currentTarget
			})
		)
			await load({ quiet: true });
	});
	byId('custody-revoke').addEventListener('click', async (event) => {
		if (
			!review ||
			state.operationInFlight ||
			!window.confirm('Revoke future invocations? Already-running tasks are not stopped.')
		)
			return;
		const name = review.name;
		if (await invoke({ action: 'revoke', name }, true, { statusTarget: event.currentTarget })) {
			renderReview(undefined);
			await load({ quiet: true });
		}
	});
	window.addEventListener('pagehide', resetCustody);
}
