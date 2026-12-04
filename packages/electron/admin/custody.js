import { state } from './state.js';
import { byId, operation, formDraft, setFormClean } from './ui.js';
import { instanceCapability } from './instance-presentation.js';

let review;
let returnControl;
function showPage(page, { focus = true } = {}) {
	if (page !== 'secret') byId('custody-secret-value').value = '';
	for (const node of byId('custody-forms').querySelectorAll('[data-custody-page]'))
		node.hidden = node.dataset.custodyPage !== page;
	byId('custody-heading').textContent = {
		list: 'Private task access · Experimental',
		secret: 'Add or replace a credential',
		task: 'New task draft',
		review: review?.name ? `Review ${review.name}` : 'Review task access'
	}[page];
	byId('custody-back').hidden = page === 'list';
	const parentBack = byId('custody-panel').querySelector(':scope > .detail-back');
	if (parentBack) parentBack.hidden = page !== 'list';
	byId('custody-load-actions').hidden = page !== 'list';
	byId('custody-status').hidden = page !== 'list';
	if (focus) {
		const target =
			page === 'list' && returnControl?.isConnected ? returnControl : byId('custody-heading');
		target.focus();
	}
}
export function resetCustody() {
	review = undefined;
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
	byId('custody-reviewed').checked = false;
	byId('custody-approve').disabled = true;
	byId('custody-status').textContent = 'Load private task access to inspect this instance.';
	byId('custody-forms').hidden = true;
	byId('custody-review-panel').hidden = true;
	returnControl = undefined;
	showPage('list', { focus: false });
}
function renderReview(value) {
	review = value;
	byId('custody-reviewed').checked = false;
	byId('custody-approve').disabled = true;
	byId('custody-review-panel').hidden = !value;
	if (!value) {
		showPage('list');
		return;
	}
	byId('custody-review').textContent =
		`Task definition\n${value.task}\nScript\n${value.script}\nCommand\n${value.command}`;
	byId('custody-grant-status').textContent = value.approved
		? 'Approved for repeated use.'
		: 'Not approved.';
	byId('custody-revoke').hidden = !value.approved;
	byId('custody-approve').hidden = value.approved;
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
async function load({ quiet = false } = {}) {
	const capability = instanceCapability('agent.custody');
	if (!capability.supported) {
		byId('custody-status').textContent = capability.reason;
		return;
	}
	const result = await invoke({ action: 'inspect' }, false, { quiet });
	if (!result) return;
	byId('custody-status').textContent =
		result.reason ||
		'Private task access is enabled. Credential values are never returned to Admin.';
	byId('custody-forms').hidden = !result.enabled;
	if (!result.enabled) renderReview(undefined);
	byId('custody-task-list').replaceChildren();
	for (const name of result.tasks || []) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'secondary';
		button.textContent = `Review ${name}`;
		button.addEventListener('click', () => {
			returnControl = button;
			return invoke({ action: 'review', name });
		});
		byId('custody-task-list').append(button);
		if (result.grants?.includes(name)) {
			const revoke = document.createElement('button');
			revoke.type = 'button';
			revoke.className = 'secondary';
			revoke.textContent = `Revoke ${name}`;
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
			byId('custody-task-list').append(revoke);
		}
	}
	if (!result.tasks?.length) {
		const empty = document.createElement('p');
		empty.textContent = 'No Admin-created tasks yet.';
		byId('custody-task-list').append(empty);
	}
}
export function bindCustodyEvents() {
	byId('custody-panel').addEventListener('detail-open', () => {
		if (!state.operationInFlight) void load({ quiet: true });
	});
	byId('custody-back').addEventListener('click', () => showPage('list'));
	for (const [id, page] of [
		['custody-add-task', 'task'],
		['custody-add-credential', 'secret']
	])
		byId(id).addEventListener('click', (event) => {
			returnControl = event.currentTarget;
			showPage(page);
		});
	byId('custody-approve').disabled = true;
	byId('custody-reviewed').addEventListener('change', () => {
		byId('custody-approve').disabled = !byId('custody-reviewed').checked;
	});
	byId('custody-load').addEventListener('click', load);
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
			await invoke(input, true, { statusTarget: event.currentTarget });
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
