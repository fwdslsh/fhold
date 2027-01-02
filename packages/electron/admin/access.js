import { offerRestart } from './restart.js';
import { render } from './snapshot.js';
import { policyLabels, state } from './state.js';
import { all, byId, notice, operation, setFormClean, setOptions, setText } from './ui.js';
import { instanceCapability } from './instance-presentation.js';

const portals = ['discord', 'slack'];
const clients = ['claude', 'mcp'];
const pendingClientWrites = new WeakMap();
const appLabels = {
	discord: 'Discord',
	slack: 'Slack',
	claude: 'Claude Desktop',
	mcp: 'this MCP app'
};
let editor;
const appConfig = (snapshot) =>
	snapshot.apps?.config?.state === 'known'
		? snapshot.apps.config.value
		: { credentials: {}, portalMappings: {}, portalSecrets: {} };

function clientWrite(field, snapshot) {
	const write = pendingClientWrites.get(field);
	return write?.target === JSON.stringify(snapshot.identity?.ref) ? write : undefined;
}

async function readSavedConnection({ username, policy, target, portal, userId }) {
	const saved = await state.api.snapshot().catch(() => undefined);
	if (saved && JSON.stringify(saved.identity?.ref) !== target)
		throw new Error('The selected assistant changed before the app connection could be checked.');
	const config = saved && appConfig(saved);
	if (userId && config?.portalMappings?.[portal]?.users[userId] !== username)
		throw new Error(
			'The permissions were assigned. Their current assignment could not be confirmed.'
		);
	if (config?.credentials[username]?.policy !== policy)
		throw new Error(
			`App connection “${username}” was saved. Its current permissions could not be confirmed.`
		);
	return saved;
}

export function credentialOptions(snapshot) {
	return Object.entries(appConfig(snapshot).credentials)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([value, config]) => ({ value, label: `${value} — ${policyLabels[config.policy]}` }));
}

function selectedPolicy(app) {
	return document.querySelector(`input[name="${app}-policy"]:checked`)?.value;
}

function choosePolicy(app, policy) {
	for (const choice of all(`input[name="${app}-policy"]`)) choice.checked = false;
	const input = byId(`${app}-policy-${policy}`);
	if (input) input.checked = true;
}

export function usages(username) {
	const snapshot = state.currentSnapshot;
	const config = appConfig(snapshot);
	const uses = [];
	for (const portal of portals) {
		if (config.portalMappings?.[portal]?.default === username)
			uses.push(`${appLabels[portal]} bot`);
		for (const [userId, credential] of Object.entries(config.portalMappings?.[portal]?.users || {}))
			if (credential === username) uses.push(`${appLabels[portal]} user ${userId}`);
	}
	return uses;
}

function summarizeUses(uses) {
	return uses.slice(0, 3).join(', ') + (uses.length > 3 ? ` and ${uses.length - 3} more` : '');
}

function confirmPolicy(username, previous, policy, subject = `app connection “${username}”`) {
	if (previous === policy) return true;
	const full =
		policy === 'full'
			? ' Full access allows tools, file changes and tasks within your agent’s existing permissions. Continue only for apps and people you trust.'
			: '';
	if (!previous)
		return policy !== 'full' || window.confirm(`Allow Full access for ${subject}?${full}`);
	const known = usages(username);
	return window.confirm(
		`Change ${subject} to ${policyLabels[policy]}? This also changes everyone using the same app connection.${known.length ? ` Known uses: ${summarizeUses(known)}.` : ''} Other apps may also use it; fhold cannot detect them. Existing conversations are preserved.${full}`
	);
}

function uniqueName(base) {
	let name = base;
	for (let suffix = 2; Object.hasOwn(appConfig(state.currentSnapshot).credentials, name); suffix++)
		name = `${base}-${suffix}`;
	return name;
}

export function updateAppPermissions(app) {
	const field = byId(`${app}-credential`);
	const username = field.value;
	const configuration = appConfig(state.currentSnapshot);
	const saved = configuration.credentials?.[username]?.policy;
	const fields = clients.includes(app)
		? byId(app === 'mcp' ? 'mcp-fields' : 'claude-desktop-fields')
		: undefined;
	const pending = fields && clientWrite(field, state.currentSnapshot);
	if (fields) {
		fields.dataset.instanceFeature = saved
			? 'apps.credentials.updatePolicy'
			: 'apps.credentials.create';
		const capability = instanceCapability(fields.dataset.instanceFeature);
		const unavailable = !capability.supported && !pending;
		fields.disabled = unavailable;
		fields.hidden = unavailable;
		fields.setAttribute('aria-disabled', String(unavailable));
		const note = byId(`${fields.id}-unavailable`);
		note.hidden = !unavailable;
		note.textContent = unavailable ? capability.reason : '';
	}
	const policy = selectedPolicy(app) || saved || 'read';
	const changed =
		saved &&
		(saved !== policy ||
			(portals.includes(app) && configuration.portalMappings?.[app]?.default !== username));
	const otherUses = portals.includes(app)
		? usages(username).filter((use) => use !== `${appLabels[app]} bot`)
		: [];
	setText(
		`${app}-policy-help`,
		portals.includes(app)
			? `Shared app connection: ${username || 'unavailable'}.${otherUses.length ? ` Also used by ${summarizeUses(otherUses)}.` : ''} Permission changes affect every use.`
			: saved
				? `${changed ? 'Save permissions before connecting' : `Saved: ${policyLabels[saved]}`}.`
				: ''
	);
	byId(`${app}-policy-help`).hidden = !byId(`${app}-policy-help`).textContent;
	const details = clients.includes(app) ? byId(`${app}-connect-details`) : undefined;
	if (details) details.hidden = !!pending || !saved || saved !== policy;
	if (app === 'mcp') {
		const summary = byId('mcp-access-summary');
		summary.hidden = !!pending || (!!saved && saved === policy) || fields.hidden;
		summary.textContent = saved
			? 'Save the changed permissions before copying access.'
			: 'Create an app connection below, then copy its address and key into your app.';
	}
	if (clients.includes(app)) {
		for (const button of all(`[data-copy-client-key="${app}"]`))
			button.hidden = !instanceCapability('apps.credentials.revealKey').supported;
		setText(
			`save-${app}-permissions`,
			pending ? 'Check saved connection' : saved ? 'Save permissions' : 'Create app connection'
		);
		const form = byId(`${app}-permissions-form`);
		field.disabled = !!pending;
		byId(`${app}-permissions`).disabled = !!pending;
		const editing = !!pending || !saved || changed || form.dataset.editing === 'true';
		form.hidden = !editing;
		byId(`${app}-saved-permissions`).hidden = editing;
		const edit = byId(`${app}-saved-permissions`).querySelector('button');
		edit.hidden = !instanceCapability('apps.credentials.updatePolicy').supported;
		form.querySelector('[data-cancel-client-permissions]').hidden = !!pending || !saved;
	}
}

export function applyAppPermissions(config, app) {
	const username = byId(`${app}-credential`).value;
	const policy = selectedPolicy(app);
	if (!config.credentials[username] || !['chat', 'read', 'full'].includes(policy)) {
		notice(
			'The configured app connection is unavailable. Reopen this assistant before saving.',
			'error'
		);
		return false;
	}
	if (config.portals[app].credential !== username) {
		notice('The bot’s app connection changed. Reopen this assistant before saving.', 'error');
		return false;
	}
	if (
		!confirmPolicy(
			username,
			config.credentials[username].policy,
			policy,
			`app connection “${username}” used by ${appLabels[app]}`
		)
	)
		return false;
	config.portals[app].credential = username;
	config.credentials[username].policy = policy;
	return true;
}

export async function copyAccessKey(username) {
	if (!username || state.operationInFlight) return;
	return operation(
		'Copying app connection key',
		async () => {
			const value = await state.api.operation('apps.credentials.revealKey', { username });
			await state.api.copyText(value.key);
			return true;
		},
		'App connection key copied. Paste it into the app’s settings.'
	);
}

export function renderCredentials(snapshot) {
	const config = appConfig(snapshot);
	const choices = credentialOptions(snapshot);
	const canCreate = instanceCapability('apps.credentials.create', snapshot).supported;
	const canEdit = instanceCapability('apps.credentials.updatePolicy', snapshot).supported;
	const canCopy = instanceCapability('apps.credentials.revealKey', snapshot).supported;
	const canRotate = instanceCapability('apps.credentials.rotate', snapshot).supported;
	for (const button of all('[data-new-saved-access]')) button.hidden = !canCreate;
	const unavailable = snapshot.apps?.config?.state !== 'known';
	byId('access-fields-unavailable').hidden = !unavailable;
	setText(
		'access-fields-unavailable',
		unavailable ? snapshot.apps?.config?.reason || 'Saved app connections could not be loaded.' : ''
	);
	const list = byId('saved-access');
	list.replaceChildren();
	for (const choice of choices) {
		const row = document.createElement('div');
		row.className = 'collection-row';
		row.dataset.actionFeedback = '';
		const label = document.createElement('span');
		label.className = 'collection-identity';
		label.textContent = choice.label;
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'secondary';
		button.textContent = 'Permissions';
		button.dataset.manageSavedAccess = choice.value;
		button.setAttribute('aria-label', `Manage app connection ${choice.value}`);
		button.hidden = !canEdit;
		const copy = document.createElement('button');
		copy.type = 'button';
		copy.className = 'secondary';
		copy.textContent = 'Copy key';
		copy.dataset.copySavedAccess = choice.value;
		copy.setAttribute('aria-label', `Copy key for ${choice.value}`);
		copy.hidden = !canCopy;
		const actions = document.createElement('div');
		actions.className = 'button-row';
		actions.append(button, copy);
		if (canRotate) {
			const rotate = document.createElement('button');
			rotate.type = 'button';
			rotate.className = 'secondary danger';
			rotate.textContent = 'Replace key';
			rotate.dataset.rotateSavedAccess = choice.value;
			rotate.setAttribute('aria-label', `Replace key for ${choice.value}`);
			actions.append(rotate);
		}
		row.append(label, actions);
		list.append(row);
	}
	if (!choices.length && !unavailable) {
		const empty = document.createElement('p');
		empty.textContent = 'No saved app connections.';
		list.append(empty);
	}
	for (const app of [...portals, ...clients]) {
		const field = byId(`${app}-credential`);
		const write = clients.includes(app) && clientWrite(field, snapshot);
		const confirmed = write && config.credentials[write.username]?.policy === write.policy;
		if (confirmed) {
			pendingClientWrites.delete(field);
			setFormClean(`${app}-permissions-form`);
			delete byId(`${app}-permissions-form`).dataset.editing;
		}
		const dirty = state.dirtyForms.has(
			`${app}-${portals.includes(app) ? 'connections' : 'permissions'}-form`
		);
		const selected = confirmed
			? write.username
			: portals.includes(app) && !dirty
				? config.portalMappings?.[app]?.default
				: field.value;
		if (clients.includes(app)) {
			setOptions(
				field,
				canCreate ? [{ value: '', label: 'Create an app connection' }, ...choices] : choices
			);
			const label = field.closest('.field');
			if (label) label.hidden = !choices.length || !(canCreate || canEdit || canCopy);
		}
		field.value =
			selected && Object.hasOwn(config.credentials, selected)
				? selected
				: clients.includes(app) && !canCreate
					? choices[0]?.value || ''
					: '';
		if (portals.includes(app) && !dirty) choosePolicy(app, config.credentials[selected]?.policy);
		if (clients.includes(app) && !dirty)
			choosePolicy(app, config.credentials[field.value]?.policy || 'read');
		updateAppPermissions(app);
	}
}

export function renderMappings(snapshot) {
	const config = appConfig(snapshot);
	for (const portal of portals) {
		const list = byId(`${portal}-mappings`);
		list.replaceChildren();
		for (const [userId, username] of Object.entries(config.portalMappings?.[portal]?.users || {})) {
			// The same row as a saved app connection: who it is, then what they may do.
			const row = document.createElement('div');
			row.className = 'collection-row';
			const label = document.createElement('span');
			label.className = 'collection-identity';
			const person = document.createElement('strong');
			person.textContent = `${appLabels[portal]} user ${userId}`;
			const access = document.createElement('small');
			access.textContent = `${policyLabels[config.credentials[username]?.policy] || 'Permissions unavailable'} · app connection “${username}”`;
			label.append(person, access);
			row.append(label);
			const actions = document.createElement('div');
			actions.className = 'button-row';
			for (const [text, action] of [
				['Change permissions', 'changePersonPermissions'],
				['Use bot permissions', 'useBotPermissions']
			]) {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'secondary';
				button.textContent = text;
				button.dataset[action] = portal;
				button.dataset.userId = userId;
				button.setAttribute('aria-label', `${text} for ${portal} user ${userId}`);
				actions.append(button);
			}
			row.append(actions);
			list.append(row);
		}
		if (!list.children.length) {
			const empty = document.createElement('p');
			empty.className = 'help-text';
			empty.textContent = 'All allowed people use the bot’s permissions.';
			list.append(empty);
		}
	}
}

function openEditor({ username, portal, userId } = {}) {
	if (state.operationInFlight || state.currentSnapshot?.apps?.config?.state !== 'known') return;
	editor = {
		username,
		portal,
		userId,
		target: JSON.stringify(state.currentSnapshot.identity?.ref),
		baseline: structuredClone(appConfig(state.currentSnapshot)),
		focus: document.activeElement
	};
	byId('permissions-form').reset();
	for (const input of all('input[name="dialog-policy"]')) input.disabled = false;
	notice('', 'success', { statusTarget: byId('permissions-form') });
	setText('cancel-permissions', 'Cancel');
	byId('person-id-field').hidden = !portal;
	byId('person-id').required = Boolean(portal);
	byId('person-id').pattern = portal === 'discord' ? '[0-9]{5,32}' : '[UW][A-Z0-9]{2,31}';
	byId('person-id').title =
		portal === 'discord'
			? 'Enter the numeric Discord user ID.'
			: 'Enter the Slack member ID, starting with U or W.';
	setText('person-id-label', portal ? `${appLabels[portal]} user ID` : 'Person ID');
	byId('person-id').value = userId || '';
	byId('person-id').readOnly = Boolean(userId);
	byId('saved-access-name-field').hidden = Boolean(username) || Boolean(portal);
	byId('saved-access-name').required = !username && !portal;
	byId('saved-access-name').value = '';
	byId('saved-access-name').readOnly = false;
	setText(
		'permissions-heading',
		portal
			? `${appLabels[portal]} permissions`
			: username
				? `Permissions for ${username}`
				: 'New app connection'
	);
	setText(
		'permissions-guidance',
		portal
			? `They must also be allowed to use the ${appLabels[portal]} bot. This changes permissions, not the allowed people.`
			: 'Apps sharing this app connection share its permissions.'
	);
	setText(
		'permissions-impact',
		username
			? `These permissions apply to everyone using the same app connection.${usages(username).length ? ` Known uses: ${summarizeUses(usages(username))}.` : ''} External apps may not be listed. Existing conversations are preserved.`
			: portal
				? 'This person will have separate conversations from the bot’s shared app connection.'
				: 'A separate app connection is created only when you save.'
	);
	byId('permissions-impact').hidden = !username && !portal;
	setText(
		'save-permissions',
		portal ? 'Save person permissions' : username ? 'Save permissions' : 'Create app connection'
	);
	byId(
		`dialog-policy-${username ? appConfig(state.currentSnapshot).credentials[username].policy : portal ? 'chat' : 'read'}`
	).checked = true;
	byId('permissions-error').hidden = true;
	byId('permissions-dialog').showModal();
	(portal && !userId
		? byId('person-id')
		: !portal && !username
			? byId('saved-access-name')
			: document.querySelector('input[name="dialog-policy"]:checked')
	).focus();
}

async function saveEditor() {
	if (!editor || state.operationInFlight || !byId('permissions-form').reportValidity()) return;
	const draft = editor;
	byId('permissions-error').hidden = true;
	const policy =
		draft.write?.policy || document.querySelector('input[name="dialog-policy"]:checked').value;
	const userId = draft.portal ? draft.pendingUserId || byId('person-id').value.trim() : undefined;
	if (
		draft.portal &&
		!draft.userId &&
		!draft.pendingUserId &&
		Object.hasOwn(
			appConfig(state.currentSnapshot).portalMappings?.[draft.portal]?.users || {},
			userId
		)
	) {
		const username = appConfig(state.currentSnapshot).portalMappings[draft.portal].users[userId];
		draft.username = username;
		draft.userId = userId;
		draft.baseline = structuredClone(appConfig(state.currentSnapshot));
		byId('person-id').readOnly = true;
		byId(`dialog-policy-${appConfig(state.currentSnapshot).credentials[username].policy}`).checked =
			true;
		setText('permissions-heading', `${appLabels[draft.portal]} permissions`);
		setText(
			'permissions-impact',
			'Changing these permissions affects every app or person using this app connection. Existing conversations are preserved.'
		);
		setText(
			'permissions-error',
			'This person already has permissions. Their existing app connection is selected; review the permissions and save again.'
		);
		byId('permissions-error').hidden = false;
		return;
	}
	const username =
		draft.username ||
		(draft.portal
			? uniqueName(`${draft.portal}-user-${userId.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()}`)
			: byId('saved-access-name').value.trim());
	if (
		!draft.write &&
		!confirmPolicy(
			username,
			draft.baseline.credentials[username]?.policy,
			policy,
			draft.portal
				? `${appLabels[draft.portal]} user ${userId} permissions`
				: draft.username
					? `app connection “${username}”`
					: 'the new app connection'
		)
	)
		return;
	const controls = [...byId('permissions-form').querySelectorAll('input, select')].map((input) => ({
		input,
		disabled: input.disabled
	}));
	for (const { input } of controls) input.disabled = true;
	byId('permissions-dialog').setAttribute('aria-busy', 'true');
	let result;
	try {
		result = await operation(
			draft.write ? 'Checking saved permissions' : 'Saving permissions',
			async () => {
				if (!draft.write && draft.username) {
					await state.api.operation('apps.credentials.updatePolicy', {
						username,
						policy,
						previousPolicy: draft.baseline.credentials[username].policy
					});
				} else if (!draft.write) {
					await state.api.operation('apps.credentials.create', { username, policy });
					draft.username = username;
					if (!draft.portal) {
						byId('saved-access-name').readOnly = true;
						setText('permissions-heading', `Permissions for ${username}`);
					}
					if (draft.portal) {
						draft.pendingUserId = userId;
						byId('person-id').readOnly = true;
					}
				}
				draft.write ||= { username, policy, target: draft.target };
				setText('cancel-permissions', 'Done');
				setText('save-permissions', 'Check saved permissions');
				let saved = await readSavedConnection(draft.write);
				if (draft.portal && !draft.userId) {
					const mapped = appConfig(saved).portalMappings?.[draft.portal]?.users[userId];
					if (mapped && mapped !== username)
						throw new Error(
							`This person already uses “${mapped}”. The new connection was saved separately.`
						);
					setText('save-permissions', 'Assign permissions');
					try {
						if (!mapped)
							await state.api.operation('apps.portal.mapUser', {
								portal: draft.portal,
								userId,
								username
							});
					} catch (error) {
						throw new Error(
							`Could not assign the saved permissions. ${error instanceof Error ? error.message : String(error)}`
						);
					}
					draft.userId = userId;
					Object.assign(draft.write, { portal: draft.portal, userId });
					setText('save-permissions', 'Check saved permissions');
					if (!mapped) saved = await readSavedConnection(draft.write);
				}
				return saved;
			},
			'Permissions saved.',
			{ statusTarget: byId('permissions-form') }
		);
	} finally {
		for (const { input, disabled } of controls)
			input.disabled = disabled || Boolean(draft.write && input.name === 'dialog-policy');
		byId('permissions-dialog').setAttribute('aria-busy', 'false');
	}
	if (!result) return;
	byId('permissions-dialog').close();
	await offerRestart(result);
}

async function saveClient(app) {
	if (state.operationInFlight || !state.currentSnapshot) return;
	const field = byId(`${app}-credential`);
	const snapshot = state.currentSnapshot;
	const pending = clientWrite(field, snapshot);
	if (!pending && snapshot.apps?.config?.state !== 'known') return;
	const baseline = appConfig(snapshot);
	const previous = field.value;
	const username =
		pending?.username || previous || uniqueName(app === 'claude' ? 'claude-desktop' : 'mcp-app');
	const policy = pending?.policy || selectedPolicy(app);
	if (!pending && previous && !Object.hasOwn(baseline.credentials, previous)) {
		notice(
			'This saved app connection is no longer available. Reopen the assistant before saving permissions.',
			'error',
			{ statusTarget: byId(`${app}-permissions-form`) }
		);
		return;
	}
	if (!pending) {
		const capability = instanceCapability(
			previous ? 'apps.credentials.updatePolicy' : 'apps.credentials.create'
		);
		if (!capability.supported) {
			notice(capability.reason, 'error', { statusTarget: byId(`${app}-permissions-form`) });
			return;
		}
		if (
			!['chat', 'read', 'full'].includes(policy) ||
			!confirmPolicy(username, baseline.credentials[previous]?.policy, policy, appLabels[app])
		)
			return;
	}
	const controls = [
		field,
		...byId(`${app}-permissions-form`).querySelectorAll('input, select')
	].map((input) => ({ input, disabled: input.disabled }));
	for (const { input } of controls) input.disabled = true;
	let result;
	try {
		result = await operation(
			pending ? 'Checking saved app connection' : 'Saving app permissions',
			async () => {
				if (!pending && previous) {
					await state.api.operation('apps.credentials.updatePolicy', {
						username,
						policy,
						previousPolicy: baseline.credentials[previous].policy
					});
				} else if (!pending) {
					await state.api.operation('apps.credentials.create', { username, policy });
				}
				const write = { username, policy, target: JSON.stringify(snapshot.identity?.ref) };
				pendingClientWrites.set(field, write);
				return readSavedConnection(write);
			},
			'Permissions saved. Complete setup in your app.',
			{ statusTarget: byId(`${app}-connection-feedback`) }
		);
	} finally {
		for (const { input, disabled } of controls) input.disabled = disabled;
		updateAppPermissions(app);
	}
	if (result) await offerRestart(result, byId(`${app}-connection-feedback`));
}

export function bindAccessEvents() {
	for (const button of all('[data-edit-client-permissions]'))
		button.addEventListener('click', () => {
			const app = button.dataset.editClientPermissions;
			byId(`${app}-permissions-form`).dataset.editing = 'true';
			updateAppPermissions(app);
			byId(`${app}-permissions`).querySelector('input:checked')?.focus();
		});
	for (const button of all('[data-cancel-client-permissions]'))
		button.addEventListener('click', () => {
			const app = button.dataset.cancelClientPermissions;
			choosePolicy(
				app,
				appConfig(state.currentSnapshot).credentials[byId(`${app}-credential`).value]?.policy
			);
			delete byId(`${app}-permissions-form`).dataset.editing;
			setFormClean(`${app}-permissions-form`);
			updateAppPermissions(app);
			byId(`${app}-saved-permissions`).querySelector('button').focus();
		});
	for (const app of [...portals, ...clients]) {
		byId(`${app}-permissions`).addEventListener('change', () => updateAppPermissions(app));
	}
	for (const app of clients) {
		byId(`${app}-credential`).addEventListener('change', () => {
			delete byId(`${app}-permissions-form`).dataset.editing;
			notice('', 'success', { statusTarget: byId(`${app}-connection-feedback`) });
			choosePolicy(
				app,
				appConfig(state.currentSnapshot).credentials[byId(`${app}-credential`).value]?.policy ||
					'read'
			);
			setFormClean(`${app}-permissions-form`);
			updateAppPermissions(app);
		});
		byId(`${app}-permissions-form`).addEventListener('submit', (event) => {
			event.preventDefault();
			void saveClient(app);
		});
	}
	byId('saved-access').addEventListener('click', (event) => {
		const copy = event.target.closest('[data-copy-saved-access]');
		if (copy) return void copyAccessKey(copy.dataset.copySavedAccess);
		const button = event.target.closest('[data-manage-saved-access]');
		if (button) openEditor({ username: button.dataset.manageSavedAccess });
	});
	for (const button of all('[data-new-saved-access]'))
		button.addEventListener('click', () => openEditor());
	for (const button of all('[data-add-person-permissions]'))
		button.addEventListener('click', () =>
			openEditor({ portal: button.dataset.addPersonPermissions })
		);
	for (const portal of portals)
		byId(`${portal}-mappings`).addEventListener('click', async (event) => {
			const button = event.target.closest(
				'[data-change-person-permissions], [data-use-bot-permissions]'
			);
			if (!button || state.operationInFlight) return;
			const userId = button.dataset.userId;
			const username = appConfig(state.currentSnapshot).portalMappings[portal].users[userId];
			if (button.hasAttribute('data-change-person-permissions'))
				return openEditor({ username, portal, userId });
			const defaultId = appConfig(state.currentSnapshot).portalMappings[portal].default;
			if (
				!window.confirm(
					`Use the bot’s ${policyLabels[appConfig(state.currentSnapshot).credentials[defaultId].policy]} permissions for user ${userId}? This may grant more access. Conversations remain tied to their previous access identity when it changes.`
				)
			)
				return;
			const saved = await operation(
				'Saving bot default for person',
				() =>
					state.api
						.operation('apps.portal.mapUser', { portal, userId })
						.then(() => state.api.snapshot()),
				'Person now uses the bot’s permissions.'
			);
			if (saved) await offerRestart(saved);
		});
	byId('permissions-form').addEventListener('submit', (event) => {
		event.preventDefault();
		void saveEditor();
	});
	byId('cancel-permissions').addEventListener('click', () => {
		if (!state.operationInFlight) byId('permissions-dialog').close();
	});
	byId('permissions-dialog').addEventListener('cancel', (event) => {
		if (state.operationInFlight) event.preventDefault();
	});
	byId('permissions-dialog').addEventListener('close', () => {
		const closed = editor;
		editor = undefined;
		byId('permissions-form').reset();
		setFormClean('permissions-form');
		if (closed?.focus?.isConnected) closed.focus.focus();
		else if (closed?.portal)
			all('[data-add-person-permissions]')
				.find((button) => button.dataset.addPersonPermissions === closed.portal)
				?.focus();
		else
			all('[data-manage-saved-access]')
				.find((button) => button.dataset.manageSavedAccess === closed?.username)
				?.focus();
	});
}
