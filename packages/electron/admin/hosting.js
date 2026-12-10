import { state } from './state.js';
import {
	byId,
	formDraft,
	message,
	notice,
	setBusy,
	setOptions,
	setText
} from './ui.js';
import { renderInstancePicker } from './instances.js';

export function targetKey(target) {
	return target.kind === 'hosted'
		? JSON.stringify([
				target.ref.kind,
				target.ref.connectionId,
				target.ref.kind === 'azure-container-apps'
					? targetLocation(target).toLowerCase()
					: targetLocation(target)
			])
		: target.homeDir;
}
export function targetLocation(target) {
	return target.kind === 'hosted' ? target.ref.remoteHome || target.ref.resourceId : target.homeDir;
}

let savedConnections = [];
let editingId;
let editorReturnFocus;
function selectedConnectionId() {
	return state.currentSnapshot?.identity?.ref?.connectionId;
}
export async function loadHostingConnections() {
	savedConnections = await state.api.hostingConnections();
	byId('hosting-retry-list').hidden = true;
	renderConnectionList();
}
export function showHostingLoadError(error) {
	hostingStatus(`Hosts could not be refreshed. ${message(error)}`, true);
	byId('hosting-retry-list').hidden = false;
}
export function beginHostConnection() {
	if (!byId('hosting-add-form').hidden) byId('hosting-label').focus();
	else editConnection();
}
function hostingStatus(value, error = false) {
	const status = byId('hosting-manager-status');
	status.textContent = value;
	status.hidden = !value;
	status.className = error ? 'error-note' : 'help-text';
	status.setAttribute('role', error ? 'alert' : 'status');
}
async function connectionOperation(progress, action) {
	if (state.operationInFlight) return undefined;
	setBusy(true);
	const choices = [...byId('hosting-add-form').querySelectorAll('input,select,textarea')].map(
		(element) => ({ element, disabled: element.disabled })
	);
	for (const { element } of choices) element.disabled = true;
	hostingStatus(`${progress}…`);
	try {
		return await action();
	} catch (error) {
		hostingStatus(message(error), true);
		return undefined;
	} finally {
		for (const { element, disabled } of choices) element.disabled = disabled;
		setBusy(false);
	}
}

/** Host choice belongs to a creation/import form, never another instance browser. */
export async function loadSetupHosts(selectId) {
	const select = byId(selectId);
	select.disabled = true;
	try {
		const connections = await state.api.hostingConnections();
		setOptions(
			select,
			connections.map((item) => ({ value: item.id, label: item.label })),
			state.installConnection?.id || 'local'
		);
	} catch (error) {
		notice(message(error), 'error', { persist: true, statusTarget: select });
	} finally {
		select.disabled = false;
	}
}

export async function changeSetupHost(selectId, importing, hasDraft) {
	const select = byId(selectId);
	const previous = state.installConnection?.id || 'local';
	const selected = select.value;
	if (state.operationInFlight || selected === previous) {
		select.value = previous;
		return false;
	}
	if (
		hasDraft &&
		!window.confirm(
			'Change host? Host-specific folders and the current review will be cleared. Nothing will be installed or imported.'
		)
	) {
		select.value = previous;
		return false;
	}
	setBusy(true);
	select.disabled = true;
	const form = byId(importing ? 'instance-restore-form' : 'install-form');
	const submitted = JSON.stringify(formDraft(form));
	try {
		// Finish the previous host's readiness read before replacing its context.
		await state.setupCheckPromise;
		const connections = await state.api.hostingConnections();
		const connection = connections.find((item) => item.id === selected);
		if (!connection)
			throw Error('This host is no longer saved. Manage hosts in Admin settings.');
		const features = await state.api.hostingFeatures(selected);
		if (!importing && state.importContentAfterInstall && !features.directory)
			throw Error(
				'Selected content needs a host that keeps assistants in folders. Choose this computer or an SSH host.'
			);
		if (!(importing ? features.directory : features.installation))
			throw Error(
				importing
					? 'Import is not supported on this host.'
					: 'New assistant setup is not supported on this host.'
			);
		const info = await (importing
			? state.api.hostingInfo(selected)
			: state.api.provisioningOptions(selected));
		if (!info) throw Error('The selected host did not return setup information. Try again.');
		if (JSON.stringify(formDraft(form)) !== submitted)
			throw Error(
				'Setup choices changed while checking the host. Your changes are kept; select the host again.'
			);
		state.installConnection = connection;
		state.installOptions = importing ? null : info;
		state.installPreview = null;
		state.installContinuation = null;
		state.instancesDirectory = info.instancesDirectory || '';
		state.installationReadiness = undefined;
		notice('', 'success', { statusTarget: select });
		return true;
	} catch (error) {
		select.value = previous;
		notice(message(error), 'error', { persist: true, statusTarget: select });
		return false;
	} finally {
		select.disabled = false;
		setBusy(false);
	}
}

function providerFields() {
	const kind = byId('hosting-provider').value;
	const ssh = kind === 'ssh-docker';
	const azure = kind === 'azure-container-apps';
	byId('hosting-ssh-fields').hidden = !ssh;
	byId('hosting-ssh-advanced').hidden = !ssh;
	byId('hosting-azure-fields').hidden = !azure;
	byId('hosting-host').required = ssh;
	byId('hosting-subscription').required = azure;
	byId('hosting-group').required = azure;
	byId('hosting-port').disabled = !ssh;
}
function savedChoice(id, value, placeholder) {
	setOptions(
		byId(id),
		[{ value: '', label: placeholder }, ...(value ? [{ value, label: value }] : [])],
		value || ''
	);
}
async function loadAzureChoices(field) {
	const id = field === 'subscriptionId' ? 'hosting-subscription' : 'hosting-group';
	const select = byId(id);
	const saved = select.value;
	const choices = await state.api.hostingSetup({
		provider: 'azure-container-apps',
		action: 'choices',
		field,
		values: { subscriptionId: byId('hosting-subscription').value }
	});
	if (!choices) throw new Error('Azure did not return subscriptions or resource groups. Refresh to try again.');
	const preserved =
		saved && !choices.some((item) => item.value === saved)
			? [{ value: saved, label: `${saved} · saved` }]
			: [];
	setOptions(
		select,
		[
			{
				value: '',
				label: choices.length
					? field === 'subscriptionId'
						? 'Choose a subscription'
						: 'Choose a resource group'
					: field === 'subscriptionId'
						? 'No subscriptions found — sign in or refresh'
						: 'No resource groups found'
			},
			...choices,
			...preserved
		],
		saved
	);
}
async function discoverAzure() {
	await connectionOperation('Loading Azure subscriptions', async () => {
		try {
			await loadAzureChoices('subscriptionId');
			if (byId('hosting-subscription').value) await loadAzureChoices('resourceGroup');
			hostingStatus('');
		} finally {
			byId('hosting-load-scopes').hidden = false;
		}
	});
}
function editConnection(connection) {
	if (state.operationInFlight) return;
	editorReturnFocus = document.activeElement;
	hostingStatus('');
	byId('hosting-check-details').replaceChildren();
	editingId = connection?.id;
	byId('hosting-add-form').reset();
	savedChoice('hosting-subscription', connection?.subscriptionId, 'Choose a subscription');
	savedChoice('hosting-group', connection?.resourceGroup, 'Choose a resource group');
	delete byId('hosting-id').dataset.manual;
	byId('hosting-add-form').hidden = false;
	byId('hosting-new').hidden = true;
	byId('hosting-remove').hidden = !connection;
	byId('hosting-save').disabled = true;
	setText('hosting-editor-title', connection ? 'Edit host' : 'Add host');
	for (const [field, value] of Object.entries({
		id: connection?.id,
		label: connection?.label,
		provider: connection?.kind || 'ssh-docker',
		host: connection?.host,
		port: connection?.port,
		roots: connection?.roots?.join('\n'),
		subscription: connection?.subscriptionId,
		group: connection?.resourceGroup
	}))
		byId(`hosting-${field}`).value = value ?? '';
	byId('hosting-id').readOnly = !!connection;
	byId('hosting-provider').disabled = !!connection;
	byId('hosting-advanced').open = false;
	providerFields();
	byId('hosting-load-scopes').hidden = true;
	if (connection?.kind === 'azure-container-apps') void discoverAzure();
	byId('hosting-label').focus();
}
function closeEditor() {
	const previousId = editingId;
	editingId = undefined;
	byId('hosting-add-form').hidden = true;
	byId('hosting-new').hidden = false;
	const returnButton = editorReturnFocus?.isConnected
		? editorReturnFocus
		: [...byId('hosting-manager-list').querySelectorAll('[data-edit-connection]')].find(
				(button) => button.dataset.editConnection === previousId
			);
	(returnButton || byId('hosting-new')).focus();
}
function renderConnectionList() {
	const list = byId('hosting-manager-list');
	list.replaceChildren();
	for (const connection of savedConnections.filter((item) => item.id !== 'local')) {
		const row = document.createElement('section');
		row.className = 'collection-row';
		const description = document.createElement('div');
		description.className = 'collection-identity';
		const title = document.createElement('strong');
		title.textContent = connection.label;
		const location = document.createElement('p');
		location.className = 'help-text';
		location.textContent =
			connection.kind === 'ssh-docker'
				? `${connection.host}${connection.port ? `:${connection.port}` : ''} · SSH`
				: `${connection.resourceGroup} · Azure`;
		description.append(title, location);
		const buttons = document.createElement('div');
		buttons.className = 'button-row compact';
		for (const [label, action] of [
			['Edit', () => editConnection(connection)],
			['Check', () => checkConnection(connection)]
		]) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'secondary';
			button.textContent = label;
			button.setAttribute('aria-label', `${label} ${connection.label}`);
			if (label === 'Edit') button.dataset.editConnection = connection.id;
			button.addEventListener('click', () => void action());
			buttons.append(button);
		}
		row.append(description, buttons);
		list.append(row);
	}
	if (!list.children.length) {
		const hint = document.createElement('p');
		hint.className = 'help-text';
		hint.textContent = 'No remote hosts yet. This computer is always available.';
		list.append(hint);
	}
}
async function checkConnection(connection, { saved = false } = {}) {
	byId('hosting-check-details').replaceChildren();
	await connectionOperation(`Checking ${connection.label}`, async () => {
		let result;
		try {
			result = await state.api.hostingCheckConnection(connection.id);
		} catch (error) {
			hostingStatus(
				`${saved ? 'Host saved. ' : ''}Could not check ${connection.label}. ${message(error)}`,
				true
			);
			return;
		}
		hostingStatus(
			`${saved ? 'Host saved. ' : ''}${result.ok ? `${connection.label} is ready.` : `${connection.label} needs attention.`}`,
			!result.ok
		);
		const details = byId('hosting-check-details');
		const checks = document.createElement('details');
		checks.className = 'connection-diagnostics';
		checks.open = !result.ok;
		const summary = document.createElement('summary');
		summary.textContent = 'Check details';
		checks.append(summary);
		for (const check of result.checks) {
			const line = document.createElement('p');
			line.className = check.ok ? 'help-text' : 'error-note';
			line.textContent = `${check.name}: ${check.detail}`;
			checks.append(line);
		}
		details.append(checks);
	});
}
async function removeConnection(connection) {
	const removed = await connectionOperation('Removing saved host', () =>
		state.api.hostingRemoveConnection(connection.id)
	);
	if (!removed) {
		if (removed === false) hostingStatus('Removal cancelled.');
		return;
	}
	const selected = selectedConnectionId() === connection.id;
	if (selected) {
		window.location.reload();
		return;
	}
	closeEditor();
	byId('hosting-check-details').replaceChildren();
	savedConnections = savedConnections.filter((item) => item.id !== connection.id);
	renderConnectionList();
	state.recentInstances = state.recentInstances.filter(
		(item) => item.kind !== 'hosted' || item.ref.connectionId !== connection.id
	);
	if (state.currentSnapshot) renderInstancePicker(state.currentSnapshot);
	try {
		await loadHostingConnections();
		hostingStatus('Host removed. Its assistants keep running.');
	} catch (error) {
		hostingStatus(
			`Host removed. Its assistants keep running. The list could not be refreshed. ${message(error)}`,
			true
		);
		byId('hosting-retry-list').hidden = false;
	}
}
export function bindHostingEvents() {
	byId('hosting-retry-list').addEventListener(
		'click',
		() =>
			void connectionOperation('Refreshing hosts', async () => {
				try {
					await loadHostingConnections();
					hostingStatus('Hosts refreshed.');
				} catch (error) {
					showHostingLoadError(error);
				}
			})
	);
	byId('hosting-sign-in').addEventListener(
		'click',
		() =>
			void connectionOperation('Waiting for Azure sign-in in your browser', async () => {
				await state.api.hostingSetup({ provider: 'azure-container-apps', action: 'sign-in' });
				await loadAzureChoices('subscriptionId');
				if (byId('hosting-subscription').value) await loadAzureChoices('resourceGroup');
				byId('hosting-load-scopes').hidden = false;
				hostingStatus('');
			})
	);
	byId('hosting-load-scopes').addEventListener('click', () => void discoverAzure());
	byId('hosting-subscription').addEventListener('change', () => {
		savedChoice('hosting-group', '', 'Choose a resource group');
		if (byId('hosting-subscription').value)
			void connectionOperation('Loading resource groups', async () => {
				await loadAzureChoices('resourceGroup');
				hostingStatus('Choose a resource group.');
			});
	});
	byId('hosting-new').addEventListener('click', () => editConnection());
	byId('hosting-edit-cancel').addEventListener('click', closeEditor);
	byId('hosting-remove').addEventListener('click', () => {
		const connection = savedConnections.find((item) => item.id === editingId);
		if (connection) void removeConnection(connection);
	});
	byId('hosting-label').addEventListener('input', () => {
		if (!editingId && !byId('hosting-id').dataset.manual)
			byId('hosting-id').value = byId('hosting-label')
				.value.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '')
				.slice(0, 63);
	});
	byId('hosting-id').addEventListener('input', () => {
		byId('hosting-id').dataset.manual = 'true';
	});
	for (const id of ['hosting-id', 'hosting-port'])
		byId(id).addEventListener('invalid', () => {
			byId('hosting-advanced').open = true;
		});
	byId('hosting-provider').addEventListener('change', () => {
		providerFields();
		if (byId('hosting-provider').value === 'azure-container-apps') void discoverAzure();
	});
	// Shared editor footer: Save changes is available once the form has an edit.
	// Capture, so a field's own handler starts its operation from the enabled state.
	for (const eventName of ['input', 'change'])
		byId('hosting-add-form').addEventListener(
			eventName,
			() => {
				byId('hosting-save').disabled = false;
			},
			true
		);
	byId('hosting-add-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		const previous = savedConnections.find((item) => item.id === editingId);
		const saved = await connectionOperation('Saving host', async () => {
			const value = {
				id: byId('hosting-id').value.trim(),
				label: byId('hosting-label').value.trim(),
				kind: byId('hosting-provider').value,
				host: byId('hosting-host').value.trim(),
				port: byId('hosting-port').value ? Number(byId('hosting-port').value) : undefined,
				roots: byId('hosting-roots')
					.value.split('\n')
					.map((value) => value.trim())
					.filter(Boolean),
				subscriptionId: byId('hosting-subscription').value.trim(),
				resourceGroup: byId('hosting-group').value.trim()
			};
			const saved = editingId
				? await state.api.hostingUpdateConnection(editingId, value)
				: await state.api.hostingSaveConnection(value);
			if (!saved) {
				hostingStatus('Change cancelled.');
				return;
			}
			const endpoint = (item) =>
				JSON.stringify([item.kind, item.host, item.port, item.subscriptionId, item.resourceGroup]);
			if (
				previous &&
				endpoint(previous) !== endpoint(saved) &&
				selectedConnectionId() === saved.id
			) {
				window.location.reload();
				return;
			}
			// Native save has succeeded. Do not report a later read failure as a
			// failed write or leave a new connection in a duplicate-create editor.
			savedConnections = [...savedConnections.filter((item) => item.id !== saved.id), saved];
			renderConnectionList();
			closeEditor();
			const previousFocus = document.activeElement;
			try {
				await loadHostingConnections();
				if (
					state.adminSettingsOpen &&
					(document.activeElement === previousFocus ||
						(document.activeElement === document.body && !previousFocus?.isConnected))
				) {
					[...byId('hosting-manager-list').querySelectorAll('[data-edit-connection]')]
						.find((button) => button.dataset.editConnection === saved.id)
						?.focus();
				}
			} catch (error) {
				hostingStatus(
					`Host saved. The host list could not be refreshed. ${message(error)}`,
					true
				);
				byId('hosting-retry-list').hidden = false;
				return;
			}
			hostingStatus('Host saved.');
			return saved;
		});
		if (saved) await checkConnection(saved, { saved: true });
	});
}
