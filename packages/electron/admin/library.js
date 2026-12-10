import { state } from './state.js';
import { byId, message } from './ui.js';
import { targetKey, targetLocation } from './hosting.js';
import { openInstance } from './instances.js';

let epoch = 0;
let entries = new Map();
let connections = [];
let pending = new Set();
let errors = new Map();
let lastWelcome;

function hostLabel(connection) {
	if (!connection) return 'Saved host';
	if (connection.kind === 'local-docker') return connection.label || 'This computer';
	return `${connection.label} · ${connection.host || connection.resourceGroup}`;
}

export function renderInstanceLibrary() {
	const words = byId('instance-search')
		.value.trim()
		.toLocaleLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	const list = byId('recent-instances');
	const focusedKey = list.contains(document.activeElement)
		? document.activeElement?.dataset.instanceKey
		: undefined;
	list.replaceChildren();
	let matches = 0;
	for (const target of [...entries.values()].sort(
		(a, b) => a.name.localeCompare(b.name) || targetKey(a).localeCompare(targetKey(b))
	)) {
		const id = target.kind === 'local' ? 'local' : target.ref.connectionId;
		const host =
			id === 'local'
				? 'This computer'
				: hostLabel(connections.find((connection) => connection.id === id));
		if (
			!words.every((word) =>
				`${target.name} ${host} ${targetLocation(target)}`.toLocaleLowerCase().includes(word)
			)
		)
			continue;
		matches++;
		const card = document.createElement('button');
		card.type = 'button';
		card.className = 'instance-choice';
		card.dataset.homeDir = targetLocation(target);
		card.dataset.instanceKey = targetKey(target);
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
			['instance-host', host],
			['instance-path', duplicateName ? targetLocation(target) : ''],
			[
				'instance-meta',
				!target.available
					? 'Unavailable'
					: errors.has(id)
						? 'Saved assistant · host unavailable'
						: ''
			]
		]) {
			if (!text) continue;
			const span = document.createElement('span');
			span.className = className;
			span.textContent = text;
			card.append(span);
		}
		card.setAttribute(
			'aria-label',
			`${target.available ? 'Open' : 'Unavailable:'} ${target.name} on ${host}, ${targetLocation(target)}`
		);
		card.addEventListener('click', () => {
			if (target.available) void openInstance(target);
		});
		list.append(card);
		if (focusedKey === card.dataset.instanceKey) card.focus({ preventScroll: true });
	}
	byId('instance-empty').hidden = matches > 0 || pending.size > 0;
	byId('instance-empty-title').textContent = errors.size
		? 'Some hosts could not be checked'
		: words.length
			? 'No matching assistants'
			: 'No assistants found';
	byId('instance-empty-help').textContent = errors.size
		? 'The list may be incomplete. Retry the affected host; other hosts remain available.'
		: words.length
			? 'Try another name, host or location.'
			: 'Add a host, open an existing folder, or set up a new assistant.';
	// A search with no result is cleared, not answered with another host.
	const noMatch = !errors.size && words.length > 0;
	byId('instance-empty-add-host').hidden = noMatch;
	byId('instance-clear-search').hidden = !noMatch;
	byId('instance-count').textContent = `${matches} ${matches === 1 ? 'assistant' : 'assistants'}`;
	// The list is incomplete while hosts are still being read; say so on screen.
	const checking = [...pending].filter((id) => id !== 'connections').length;
	byId('instance-checking').hidden = !pending.size;
	byId('instance-checking').textContent = checking
		? `Checking ${checking} ${checking === 1 ? 'host' : 'hosts'}…`
		: 'Checking hosts…';
	const failures = byId('instance-discovery-errors');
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
	}
}

/** Discovery is read-only and independent of the selected instance session. */
export async function loadInstanceLibrary(welcome) {
	lastWelcome = welcome;
	const current = ++epoch;
	entries = new Map();
	connections = [];
	errors = new Map();
	pending = new Set(['connections']);
	for (const target of [
		...welcome.recentInstances,
		...(welcome.defaultInstance.available ? [welcome.defaultInstance] : [])
	]) {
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
		for (const instance of found) {
			const target =
				instance.ref.kind === 'local-docker'
					? { kind: 'local', homeDir: instance.ref.homeDir }
					: { kind: 'hosted', ref: instance.ref };
			entries.set(targetKey(target), { ...target, name: instance.name, available: true });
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
