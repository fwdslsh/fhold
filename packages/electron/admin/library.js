import { state } from './state.js';
import { byId, message, notice, operation } from './ui.js';
import { targetKey, targetLocation } from './hosting.js';
import { openInstance } from './instances.js';
import { friendlyServiceName, serviceImageDetails } from './model.js';

let epoch = 0;
let entries = new Map();
let connections = [];
let pending = new Set();
let errors = new Map();
let lastWelcome;
const inventoryLabels = {
	running: 'Running',
	deployed: 'Deployed',
	stopped: 'Stopped',
	starting: 'Starting',
	attention: 'Needs attention'
};

function hostLabel(connection) {
	if (!connection) return 'Saved host';
	if (connection.kind === 'local-docker') return connection.label || 'This computer';
	return `${connection.label} · ${connection.host || connection.resourceGroup}`;
}

function renderInventoryStatus(status, label) {
	const stateLabel = document.createElement('span');
	stateLabel.className = 'instance-runtime-state';
	stateLabel.dataset.state = status?.state || '';
	stateLabel.textContent = label;
	return stateLabel;
}

function inventoryIssue(issue) {
	switch (issue?.kind) {
		case 'unhealthy':
			return `${new Intl.ListFormat(undefined, { style: 'short' }).format(issue.services.map(friendlyServiceName))} unhealthy`;
		case 'paused':
			return 'Assistant container paused';
		case 'deployment-failed':
			return 'Azure deployment failed';
		case 'deployment-canceled':
			return 'Azure deployment canceled';
		default:
			return '';
	}
}

function imageVersion(reference) {
	if (!reference) return '';
	const image = serviceImageDetails(reference);
	return image.label === 'Image tag' ? image.value : '';
}

function icon(name) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('class', 'icon');
	svg.setAttribute('aria-hidden', 'true');
	const use = document.createElementNS(svg.namespaceURI, 'use');
	use.setAttribute('href', `#icon-${name}`);
	svg.append(use);
	return svg;
}

function pinButton(target, key, pinned) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'icon-button instance-pin';
	button.dataset.instanceKey = key;
	button.dataset.rowAction = 'pin';
	button.setAttribute('aria-pressed', String(pinned));
	button.setAttribute('aria-label', `Pin ${target.name}`);
	button.title = pinned ? 'Unpin assistant' : 'Keep at the top';
	button.append(icon('pin'));
	button.addEventListener('click', async () => {
		if (state.operationInFlight) return;
		const pins = await operation(
			pinned ? 'Removing pin' : 'Pinning assistant',
			() => state.api.setAssistantPinned(target, !pinned),
			'',
			{ statusTarget: byId('instance-action-feedback') }
		);
		if (!pins) return;
		state.pinnedAssistants = pins;
		lastWelcome = { ...lastWelcome, pinnedInstances: pins };
		renderInstanceLibrary();
		if (document.activeElement === document.body) {
			[...byId('recent-instances').querySelectorAll('.instance-pin')]
				.find((item) => item.dataset.instanceKey === key)?.focus({ preventScroll: true });
		}
	});
	return button;
}

function renderLastChecked(status) {
	if (!status) return undefined;
	const observed = new Date(status.observedAt);
	if (!Number.isFinite(observed.getTime())) return undefined;
	const checked = document.createElement('time');
	checked.className = 'instance-last-checked';
	checked.dateTime = observed.toISOString();
	checked.title = observed.toLocaleString();
	const prefix = document.createElement('span');
	prefix.className = 'instance-checked-label';
	prefix.textContent = 'Checked ';
	const value = document.createElement('span');
	value.textContent = observed.toDateString() === new Date().toDateString()
		? observed.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
		: observed.toLocaleDateString();
	checked.append(prefix, value);
	return checked;
}

async function openChatFromLibrary(target, connectionId) {
	const statusTarget = byId('instance-action-feedback');
	const opened = await operation(
		`Opening OpenCode for ${target.name}`,
		() => state.api.openAssistantChat(target),
		`Opened OpenCode for ${target.name}.`,
		{ statusTarget }
	);
	if (!opened) {
		const connection = connections.find((item) => item.id === connectionId);
		if (connection) await discoverConnection(connection, epoch);
	}
}

function rowActions(target, status, connectionId) {
	if (!target.available || !status) return [];
	const actions = [];
	const docker = target.kind === 'local' || target.ref.kind === 'ssh-docker';
	if (docker && status.state === 'running' && state.api?.openAssistantChat)
		actions.push({ key: 'chat', label: 'OpenCode', run: () => openChatFromLibrary(target, connectionId) });
	if (status.state === 'attention')
		actions.push({ key: 'logs', label: 'View logs', run: () => openInstance(target, 'logs') });
	if (status.state === 'stopped')
		actions.push({ key: 'start', label: 'Start', run: () => openInstance(target, 'start') });
	if (status.updateReference && state.api?.updateAssistant)
		actions.push({
			key: 'update',
			label: status.state === 'stopped' ? 'Update and start' : 'Update',
			version: imageVersion(status.updateReference),
			title: status.updateReference,
			run: () => updateFromLibrary(target, status.updateReference, connectionId)
		});
	return actions;
}

async function updateFromLibrary(target, reference, connectionId) {
	const statusTarget = byId('instance-action-feedback');
	const outcome = await operation(
		`Update for ${target.name}`,
		() => state.api.updateAssistant(target, reference),
		'',
		{ statusTarget }
	);
	if (!outcome) return;
	notice(
		outcome.state === 'completed' ? `Updated ${target.name}.` : outcome.message || 'Check Services for the update result.',
		outcome.state === 'completed' ? 'success' : 'error',
		{ persist: true, statusTarget }
	);
	const connection = connections.find((item) => item.id === connectionId);
	if (connection) await discoverConnection(connection, epoch);
}

export function renderInstanceLibrary() {
	const search = byId('instance-search');
	const words = search.value
		.trim()
		.toLocaleLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	const list = byId('recent-instances');
	const checkingStatus = byId('instance-checking');
	const failures = byId('instance-discovery-errors');
	const focused = document.activeElement;
	const focusedKey = list.contains(focused) ? focused.dataset.instanceKey : undefined;
	const focusedAction = focusedKey && focused.dataset.rowAction;
	const focusedHost =
		failures.contains(focused) || focused === checkingStatus
			? focused.dataset.discoveryHost
			: undefined;
	list.replaceChildren();
	let matches = 0;
	const pinnedKeys = new Map((lastWelcome?.pinnedInstances ?? []).map((item, index) => [targetKey(item), index]));
	const recentKeys = new Map((lastWelcome?.recentInstances ?? []).map((item, index) => [targetKey(item), index]));
	const rank = (ranks, key) => ranks.get(key) ?? Number.MAX_SAFE_INTEGER;
	const sorted = [...entries].sort(([aKey, a], [bKey, b]) =>
		rank(pinnedKeys, aKey) - rank(pinnedKeys, bKey) ||
		rank(recentKeys, aKey) - rank(recentKeys, bKey) ||
		a.name.localeCompare(b.name) || aKey.localeCompare(bKey)
	);
	for (const [key, target] of sorted) {
		const id = target.kind === 'local' ? 'local' : target.ref.connectionId;
		const connection = connections.find((item) => item.id === id);
		const host = id === 'local' ? 'This computer' : hostLabel(connection);
		const hostFailed = errors.has(id) || errors.has('connections');
		const status = hostFailed ? undefined : target.inventoryStatus;
		const label = !target.available ? 'Unavailable' : hostFailed ? 'Host unavailable'
			: inventoryLabels[status?.state] || (pending.has(id) ? 'Checking…' : 'Status unavailable');
		const update = status?.updateReference ? 'Update available' : '';
		const issue = inventoryIssue(status?.issue);
		const version = imageVersion(status?.image);
		if (
			!words.every((word) =>
				`${target.name} ${host} ${targetLocation(target)} ${label} ${issue} ${version} ${update}`.toLocaleLowerCase().includes(word)
			)
		)
			continue;
		matches++;
		const row = document.createElement('li');
		row.className = 'instance-row';
		const card = document.createElement('button');
		card.type = 'button';
		card.className = 'instance-choice';
		card.dataset.homeDir = targetLocation(target);
		card.dataset.instanceKey = key;
		card.title = targetLocation(target);
		card.disabled = !target.available;
		const duplicateName = [...entries.values()].some(
			(other) =>
				other !== target &&
				other.name === target.name &&
				(other.kind === 'local' ? 'local' : other.ref.connectionId) === id
		);
		for (const [className, text] of [
			['instance-name', target.name],
			['instance-host', connection?.label || host],
			['instance-path', duplicateName ? targetLocation(target) : '']
		]) {
			if (!text) continue;
			const span = document.createElement('span');
			span.className = className;
			span.textContent = text;
			card.append(span);
		}
		const details = document.createElement('div');
		details.className = 'instance-details';
		details.append(card);
		const observation = document.createElement('div');
		observation.className = 'instance-observation';
		observation.id = `instance-status-${matches}`;
		observation.append(renderInventoryStatus(status, label));
		if (version) {
			const image = document.createElement('span');
			image.className = 'instance-version';
			image.textContent = version;
			image.title = status.image;
			observation.append(image);
		}
		const checked = renderLastChecked(status);
		if (checked) observation.append(checked);
		details.append(observation);
		if (issue) {
			const detail = document.createElement('p');
			detail.id = `instance-issue-${matches}`;
			detail.className = 'instance-issue';
			detail.textContent = issue;
			details.append(detail);
			card.setAttribute('aria-describedby', `${observation.id} ${detail.id}`);
		} else card.setAttribute('aria-describedby', observation.id);
		card.setAttribute(
			'aria-label',
			`${target.available ? 'Open' : 'Unavailable:'} ${target.name} on ${host}, ${targetLocation(target)}`
		);
		card.addEventListener('click', () => {
			if (target.available) void openInstance(target);
		});
		row.append(details);
		const actions = document.createElement('div');
		actions.className = 'instance-row-actions';
		let actionToFocus;
		if (state.api?.setAssistantPinned && (target.available || pinnedKeys.has(key))) {
			const pin = pinButton(target, key, pinnedKeys.has(key));
			row.append(pin);
			if (focusedAction === 'pin') actionToFocus = pin;
		}
		for (const action of rowActions(target, status, id)) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = `secondary instance-row-${action.key}`;
			button.dataset.instanceKey = key;
			button.dataset.rowAction = action.key;
			button.textContent = action.label;
			if (action.version) {
				const version = document.createElement('span');
				version.className = 'instance-update-version';
				version.textContent = action.version;
				button.append(version);
			}
			if (action.title) button.title = action.title;
			const verb = action.key === 'chat' ? 'Open OpenCode for' : action.key === 'logs' ? 'View logs for' : action.label;
			const destination = action.version ? ` to ${action.version}` : '';
			button.setAttribute('aria-label', `${verb} ${target.name} on ${host}${destination}`);
			button.addEventListener('click', () => {
				if (!state.operationInFlight) void action.run();
			});
			actions.append(button);
			if (action.key === focusedAction) actionToFocus = button;
		}
		if (actions.childElementCount) row.append(actions);
		list.append(row);
		if (focusedKey === key) (actionToFocus || card).focus({ preventScroll: true });
	}
	if (focusedKey && !list.contains(document.activeElement)) search.focus({ preventScroll: true });
	byId('instance-empty').hidden = matches > 0 || pending.size > 0;
	const searching = words.length > 0;
	byId('instance-empty-title').textContent = searching
		? 'No matching assistants'
		: errors.size ? 'Some hosts could not be checked' : 'No assistants found';
	byId('instance-empty-help').textContent = searching
		? errors.size
			? 'No matches in the hosts checked so far.'
			: 'Search by assistant name, host or folder.'
		: errors.size ? 'Retry the hosts listed above.' : 'Create an assistant here or connect to one on another host.';
	byId('instance-empty-add-host').hidden = searching || errors.size > 0;
	byId('instance-clear-search').hidden = !searching;
	byId('instance-count').textContent = `${matches} ${matches === 1 ? 'assistant' : 'assistants'}`;
	// The list is incomplete while hosts are still being read; say so on screen.
	const checking = [...pending].filter((id) => id !== 'connections').length;
	checkingStatus.hidden = !pending.size;
	checkingStatus.textContent = checking
		? `Checking ${checking} ${checking === 1 ? 'host' : 'hosts'}…`
		: 'Checking hosts…';
	failures.replaceChildren();
	for (const [id, error] of errors) {
		const line = document.createElement('p');
		line.className = 'error-note';
		line.textContent =
			id === 'connections'
				? error
				: `${hostLabel(connections.find((connection) => connection.id === id))}: ${error}`;
		failures.append(line);
		const retry = document.createElement('button');
		retry.type = 'button';
		retry.className = 'secondary';
		retry.dataset.discoveryHost = id;
		retry.textContent =
			id === 'connections'
				? 'Retry reading hosts'
				: `Retry ${hostLabel(connections.find((connection) => connection.id === id))}`;
		retry.addEventListener('click', () => {
			if (id === 'connections') void loadInstanceLibrary(lastWelcome);
			else {
				const connection = connections.find((item) => item.id === id);
				if (connection && !pending.has(id)) void discoverConnection(connection, epoch);
			}
		});
		failures.append(retry);
		if (focusedHost === id) retry.focus({ preventScroll: true });
	}
	if (focusedHost && !failures.contains(document.activeElement)) {
		if (pending.has(focusedHost)) {
			checkingStatus.dataset.discoveryHost = focusedHost;
			checkingStatus.focus({ preventScroll: true });
		} else search.focus({ preventScroll: true });
	}
}

/** Discovery is read-only and independent of the selected instance session. */
export async function loadInstanceLibrary(welcome) {
	lastWelcome = welcome;
	const current = ++epoch;
	const pinned = new Set((welcome.pinnedInstances ?? []).map(targetKey));
	entries = new Map();
	connections = [];
	errors = new Map();
	pending = new Set(['connections']);
	for (const target of [
		...(welcome.defaultInstance.available ? [welcome.defaultInstance] : []),
		...(welcome.pinnedInstances || []),
		...welcome.recentInstances
	]) {
		// A removed local folder is no longer an assistant. Keep explicit pins and
		// remote recents, whose absence may just mean their host is offline.
		if (target.kind === 'local' && !target.available && !pinned.has(targetKey(target))) continue;
		const parts = targetLocation(target).split(/[\\/]/).filter(Boolean);
		const name =
			target.name || (parts.at(-1) === 'home' ? parts.at(-2) : parts.at(-1)) || 'Saved assistant';
		entries.set(targetKey(target), { ...target, name });
	}
	renderInstanceLibrary();
	try {
		const saved = await state.api.hostingConnections();
		if (current !== epoch) return;
		connections = saved;
		pending = new Set(saved.map((connection) => connection.id));
		// Ignore recents belonging to a removed connection, without deleting user data.
		for (const [key, target] of entries) {
			if (target.kind === 'hosted' && !pending.has(target.ref.connectionId)) entries.delete(key);
		}
		renderInstanceLibrary();
		await Promise.allSettled(saved.map((connection) => discoverConnection(connection, current)));
	} catch (error) {
		if (current !== epoch) return;
		pending.clear();
		errors.set('connections', message(error));
		renderInstanceLibrary();
	}
}

async function discoverConnection(connection, current) {
	pending.add(connection.id);
	errors.delete(connection.id);
	renderInstanceLibrary();
	try {
		const found = await state.api.hostingInstances(connection.id);
		if (current !== epoch) return;
		// An instance absent from a successful check no longer has verified actions.
		for (const target of entries.values()) {
			if ((target.kind === 'local' ? 'local' : target.ref.connectionId) === connection.id)
				delete target.inventoryStatus;
		}
		for (const instance of found) {
			const target =
				instance.ref.kind === 'local-docker'
					? { kind: 'local', homeDir: instance.ref.homeDir }
					: { kind: 'hosted', ref: instance.ref };
			entries.set(targetKey(target), {
				...target, name: instance.name, available: true, inventoryStatus: instance.inventoryStatus
			});
		}
	} catch (error) {
		if (current === epoch) errors.set(connection.id, message(error));
	} finally {
		if (current === epoch) {
			pending.delete(connection.id);
			renderInstanceLibrary();
		}
	}
}
