import { applyAppPermissions, copyAccessKey, updateAppPermissions } from './access.js';
import { saveConfigAndOfferRestart } from './configuration.js';
import { openCodeChat } from './instance-presentation.js';
import { render } from './snapshot.js';
import { csv, known, serviceStatus } from './model.js';
import { openDetail } from './navigation.js';
import { openRemoteShortcut } from './remote.js';
import { state } from './state.js';
import {
	all,
	byId,
	notice,
	operation,
	setBadge,
	setFormClean,
	setIconButton,
	setText,
	showConnectionApp
} from './ui.js';

export function secretConfigured(snapshot, portal, name) {
	const config = known(snapshot.apps?.config);
	return config?.portalSecrets?.[portal]?.[name] === true;
}

export function renderPortalSecrets(snapshot) {
	for (const portal of ['discord', 'slack']) {
		const ready = portalTokensReady(snapshot, portal);
		const tokenEditor = byId(`${portal}-token-editor`);
		const target = JSON.stringify(snapshot.identity?.ref);
		if (tokenEditor.dataset.target !== target) {
			delete tokenEditor.dataset.editing;
			tokenEditor.dataset.target = target;
		}
		const editing = !ready || tokenEditor.dataset.editing === 'true';
		tokenEditor.dataset.replacing = String(ready);
		setText(`${portal}-setup-title`, ready ? 'Replace saved credentials' : 'Connect the bot');
		tokenEditor.hidden = !editing;
		byId(`${portal}-saved-token`).hidden = editing;
		byId(`${portal}-configuration`).hidden = editing;
		byId(`${portal}-user-access`).hidden =
			editing || snapshot.operations?.['apps.portal.mapUser']?.support !== 'supported';
		byId(`${portal}-connection`).querySelector('[data-cancel-portal-token]').hidden = !ready;
	}
}

function portalTokensReady(snapshot, portal) {
	return (
		secretConfigured(snapshot, portal, `${portal}_bot_token`) &&
		(portal !== 'slack' || secretConfigured(snapshot, 'slack', 'slack_app_token'))
	);
}

function appEntryStatus(id, description, action = '', setup = false) {
	const entry = document.querySelector(`[data-detail-target="${id}"] > span`);
	if (!entry) return;
	entry.textContent = description;
	if (!action) return;
	const button = entry.parentElement;
	let cue = button.querySelector('.app-entry-action');
	if (!cue) {
		cue = document.createElement('span');
		cue.className = 'app-entry-action';
		button.append(cue);
	}
	cue.textContent = action;
	button.dataset.appEntry = setup ? 'setup' : 'manage';
}

function setEntryLaunch(id, label, available, launch) {
	const entry = document.querySelector(`[data-detail-target="${id}"]`);
	if (!entry) return;
	let settings = entry.parentElement.querySelector(`[data-app-settings="${id}"]`);
	if (!settings && !available) return;
	if (!settings) {
		const row = document.createElement('div');
		row.className = 'app-launch-entry';
		entry.before(row);
		settings = document.createElement('button');
		settings.type = 'button';
		settings.dataset.appSettings = id;
		setIconButton(settings, 'settings', `${label} settings`);
		settings.addEventListener('click', () => openDetail(id));
		entry.addEventListener(
			'click',
			(event) => {
				if (settings.hidden) return;
				event.stopImmediatePropagation();
				launch();
			},
			{ capture: true }
		);
		row.append(entry, settings);
	}
	settings.hidden = !available;
}

function launchOpenCode() {
	if (state.operationInFlight || !openCodeChat(state.currentSnapshot).available) return;
	return operation('Opening OpenCode', () => state.api.openOpenCode(), 'OpenCode opened.');
}

export function renderConnectionStatus(snapshot) {
	renderOpenCodeActions(snapshot);
	const services = known(snapshot.services);
	const config = snapshot.docker?.config;
	byId('mcp-availability-page').hidden = snapshot.operations?.['docker.saveConfig']?.support !== 'supported';
	const connections = known(snapshot.apps?.connections);
	const connectionError = connections?.error || snapshot.apps?.connections?.reason;
	const assistant = services?.find((service) => service.name === 'assistant');
	const [openCodeStatus, openCodeTone] = connectionError
		? ['App connections unavailable', 'neutral']
		: assistant
			? serviceStatus(assistant, { summary: true })
			: [services ? 'Runtime not reported' : 'Status unavailable', 'neutral'];
	setBadge(byId('opencode-connection-status'), openCodeStatus, openCodeTone);
	const openCodeAvailable = openCodeChat(snapshot).available;
	appEntryStatus(
		'opencode-connection',
		openCodeStatus,
		openCodeAvailable ? 'Open browser' : 'View connection'
	);
	setEntryLaunch('opencode-connection', 'OpenCode', openCodeAvailable, launchOpenCode);
	const mcpStatus = config
		? config.gateway.enabled
			? 'Access enabled'
			: 'Access disabled'
		: 'Configuration unavailable';
	setBadge(byId('mcp-connection-status'), mcpStatus, 'neutral');
	appEntryStatus('mcp-connection', mcpStatus, 'Connect an app', true);
	for (const portal of ['discord', 'slack']) {
		const settings = config?.portals?.[portal];
		const service = services?.find((entry) => entry.name === portal);
		const unobserved = !services
			? 'Status unavailable'
			: settings?.enabled
				? 'Enabled · runtime not reported'
				: settings
					? portalTokensReady(snapshot, portal)
						? 'Disabled'
						: 'Not configured'
					: 'Configuration unavailable';
		const [status, tone] = service
			? serviceStatus(service, { summary: true })
			: [unobserved, 'neutral'];
		setBadge(byId(`${portal}-connection-status`), status, tone);
		const tokenOperation = snapshot.operations?.['apps.portal.saveToken'];
		const canSetUp =
			tokenOperation?.support === 'supported' && tokenOperation.availability?.state === 'ready';
		const ready = portalTokensReady(snapshot, portal);
		appEntryStatus(
			`${portal}-connection`,
			status,
			ready ? 'Manage bot' : canSetUp ? 'Set up bot' : 'View status',
			!ready && canSetUp
		);

	}
	const remote = snapshot.operations?.['agent.remote'];
	const remoteAvailable = remote?.support === 'supported' && remote.availability?.state === 'ready';
	const remoteStatus = (tool) =>
		!remoteAvailable
			? remote?.reason || remote?.availability?.reason || 'Remote setup unavailable'
			: config?.assistant?.[`${tool}Remote`] === true
				? 'Remote startup enabled'
				: config?.assistant?.[`${tool}Remote`] === false
					? 'Remote startup disabled'
					: 'Remote startup not reported';
	const desktop = ['apps.credentials.create', 'apps.credentials.revealKey'].some(
		(key) =>
			snapshot.operations?.[key]?.support === 'supported' &&
			snapshot.operations[key].availability?.state === 'ready'
	);
	appEntryStatus(
		'claude-desktop-page',
		desktop
			? config
				? config.gateway.enabled
					? 'MCP access enabled'
					: 'MCP access disabled'
				: 'MCP status unavailable'
			: 'Desktop setup unavailable',
		desktop ? 'Connect desktop app' : 'View status',
		desktop
	);
	for (const [id, tool] of [
		['claude-remote-page', 'claude'],
		['codex-connection', 'codex']
	]) {
		const configured = config?.assistant?.[`${tool}Remote`] === true;
		appEntryStatus(
			id,
			remoteStatus(tool),
			remoteAvailable
				? configured
					? tool === 'claude'
						? 'Connect'
						: 'Pair device'
					: 'Set up'
				: 'View status',
			remoteAvailable && !configured
		);
		setEntryLaunch(id, tool === 'claude' ? 'Claude Code' : 'Codex', remoteAvailable, () =>
			openRemoteShortcut(tool)
		);
	}
	if (config?.assistant && snapshot.operations?.['apps.fhone.choosePort']?.support === 'supported')
		appEntryStatus(
			'fhone-connection',
			config.assistant.fhonePort ? 'Voice gateway enabled' : 'Voice gateway off',
			config.assistant.fhonePort ? 'Manage pairing' : 'Set up voice calls',
			!config.assistant.fhonePort
		);
	const credentials = known(snapshot.apps?.config)?.credentials;
	const count = credentials && Object.keys(credentials).length;
	appEntryStatus(
		'advanced-access',
		credentials ? `${count} connection${count === 1 ? '' : 's'}` : 'App connections not reported',
		'Manage'
	);
}

export function updateGuardianGuide() {
	if (!state.currentSnapshot) return;
	const config = state.currentSnapshot.docker?.config;
	if (!config) {
		setText('claude-guardian-help', 'This app configuration is not managed through this host.');

		return;
	}
	const saved = config.gateway.enabled;
	const pending = known(state.currentSnapshot.pendingChanges)?.pending;
	const guide = saved
		? pending ? 'Saved changes apply at the next restart.' : ''
		: 'Enable MCP access to connect Claude Desktop.';
	setText('claude-guardian-help', guide);
	byId('claude-service-setup').hidden = saved && !pending;
	for (const button of all('[data-enable-gateway]')) button.hidden = saved;
}

export function updateConditionalConnections() {
	updateGuardianGuide();
	for (const app of ['claude', 'mcp', 'discord', 'slack']) updateAppPermissions(app);
}

export function updatePortalTokenFields() {
	const snapshot = state.currentSnapshot;
	for (const portal of ['discord', 'slack']) {
		const botConfigured = snapshot && secretConfigured(snapshot, portal, `${portal}_bot_token`);
		const appConfigured =
			portal === 'slack' && snapshot && secretConfigured(snapshot, portal, 'slack_app_token');
		const title = portal === 'discord' ? 'Discord' : 'Slack';
		setText(`${portal}-bot-token-label`, `${title} bot token${botConfigured ? ' (saved)' : ''}`);
		if (portal === 'slack') {
			setText('slack-app-token-label', `Slack app token${appConfigured ? ' (saved)' : ''}`);
		}
		setText(
			`${portal}-token-help`,
			botConfigured || appConfigured
				? 'Leave a saved token blank to keep it.'
				: 'Admin stores the token privately and never displays it again.'
		);
	}
}

export function showPortalTokenForm(portal, field = `${portal}-bot-token`) {
	showConnectionApp(portal);
	byId(`${portal}-token-editor`).dataset.editing = 'true';
	renderPortalSecrets(state.currentSnapshot);
	updatePortalTokenFields();
	byId(`${portal}-token-form`).scrollIntoView({ block: 'nearest' });
	queueMicrotask(() => byId(field).focus());
}

export function renderConnectionLinks(snapshot) {
	const details = known(snapshot.apps?.connections) || {};
	const opencode = details.opencode;
	const mcp = details.mcp;
	const claude = details.claude;
	renderOpenCodeActions(snapshot);
	const openCodeHelp = byId('opencode-connection-help');
	openCodeHelp.textContent =
		details.error ||
		snapshot.apps?.connections?.reason ||
		(!opencode?.url ? known(snapshot.deployment)?.guidance?.client || opencode?.note : '') ||
		'';
	openCodeHelp.hidden = !openCodeHelp.textContent;
	setText('claude-url', claude?.url || 'Not connected');
	setText('mcp-url', mcp?.url || 'Not connected');
	setText('claude-extension-help', claude?.note || '');
	const extensionLink = byId('claude-extension-download');
	extensionLink.setAttribute('href', claude?.extension || 'about:blank');
	extensionLink.hidden = !claude?.extension;
	for (const id of ['claude-url', 'mcp-url', 'guardian-health-url-detail'])
		for (const button of all(`[data-copy-field="${id}"]`))
			button.disabled =
				byId(id).hidden ||
				!byId(id).textContent ||
				byId(id).textContent === 'Not connected' ||
				byId(id).textContent === 'Not reported' ||
				state.operationInFlight;
	updateGuardianGuide();
}

export function renderConnectionDetails(snapshot) {
	renderConnectionLinks(snapshot);
	updateGuardianGuide();
}

// A saved URL survives stopping the runtime. Keep the Overview action tied
// to observed state, including status-only refreshes, without probing the URL.
function renderOpenCodeActions(snapshot) {
	const { url, available } = openCodeChat(snapshot);
	for (const id of ['overview-opencode-link', 'direct-url']) {
		const link = byId(id);
		link.setAttribute('href', url || '#');
		link.hidden = !available;
	}
	byId('opencode-endpoint').hidden = !url;
	setText('opencode-server-address', url || '');
	for (const button of all('[data-copy-field="direct-url"]'))
		button.disabled = !url || state.operationInFlight;
}

export function renderNetworkDetails(snapshot) {
	const links = known(snapshot.apps?.connections);
	let healthUrl = '';
	if (links?.mcp?.url) {
		try {
			const url = new URL(links.mcp.url);
			url.pathname = url.pathname.endsWith('/mcp')
				? `${url.pathname.slice(0, -4)}/health`
				: url.pathname;
			healthUrl = url.toString();
		} catch {}
	}
	renderOpenCodeActions(snapshot);
	setText('guardian-health-url-detail', healthUrl);
	byId('mcp-health-endpoint').hidden = !healthUrl;
	for (const button of all('[data-copy-field="guardian-health-url-detail"]'))
		button.disabled = !healthUrl || state.operationInFlight;
}

export function bindConnectionsEvents() {
	for (const portal of ['discord', 'slack'])
		byId(`${portal}-connections-form`).addEventListener('input', updateConditionalConnections);
	for (const button of all('[data-edit-portal-token]'))
		button.addEventListener('click', () => showPortalTokenForm(button.dataset.editPortalToken));
	for (const button of all('[data-cancel-portal-token]'))
		button.addEventListener('click', () => {
			const portal = button.dataset.cancelPortalToken;
			byId(`${portal}-token-form`).reset();
			notice('', 'success', { statusTarget: byId(`${portal}-token-form`) });
			setFormClean(`${portal}-token-form`);
			delete byId(`${portal}-token-editor`).dataset.editing;
			renderPortalSecrets(state.currentSnapshot);
			byId(`${portal}-saved-token`).querySelector('button').focus();
		});
	for (const id of ['gateway', 'discord', 'slack'])
		byId(id).addEventListener('change', updateConditionalConnections);
	// The shared editor footer: Cancel restores the saved settings of its form.
	for (const button of all('[data-cancel-config]'))
		button.addEventListener('click', () => {
			const formId = button.dataset.cancelConfig;
			if (state.operationInFlight || !state.dirtyForms.has(formId)) return;
			setFormClean(formId);
			render(state.currentSnapshot);
			notice('Unsaved edits discarded. Saved settings are unchanged.', 'success', {
				statusTarget: byId(formId)
			});
		});

	for (const id of ['overview-opencode-link', 'direct-url']) {
		byId(id).addEventListener('click', async (event) => {
			event.preventDefault();
			if (state.operationInFlight) return;
			await operation('Opening OpenCode', () => state.api.openOpenCode(), 'OpenCode opened.');
		});
	}

	for (const button of all('[data-enable-gateway]')) {
		button.addEventListener('click', async () => {
			if (state.operationInFlight || !state.currentConfig) return;
			const config = structuredClone(state.currentConfig);
			config.gateway.enabled = true;
			byId('gateway').checked = true;
			state.dirtyForms.add('mcp-connections-form');
			updateConditionalConnections();
			await saveConfigAndOfferRestart(
				config,
				'mcp-connections-form',
				'Enabling MCP for Claude Desktop',
				'MCP access saved.',
				byId('claude-connection-feedback')
			);
		});
	}

	byId('mcp-connections-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight || !state.currentConfig) return;
		const enabled = byId('gateway').checked;
		if (
			!enabled &&
			['discord', 'slack'].some((portal) => state.currentConfig.portals[portal].enabled)
		) {
			notice(
				'Disable Discord and Slack before turning off MCP access; their bots need this service.',
				'error',
				{ persist: true, statusTarget: byId('mcp-connections-form') }
			);
			return;
		}
		const config = structuredClone(state.currentConfig);
		config.gateway.enabled = enabled;
		await saveConfigAndOfferRestart(
			config,
			'mcp-connections-form',
			'Saving MCP access',
			'MCP settings saved.'
		);
	});

	for (const portal of ['discord', 'slack']) {
		byId(`${portal}-connections-form`).addEventListener('submit', async (event) => {
			event.preventDefault();
			if (state.operationInFlight || !state.currentConfig || !state.currentSnapshot) return;
			const enabled = byId(portal).checked;
			const access =
				portal === 'discord'
					? {
							guilds: csv(byId('discord-guilds').value),
							roles: csv(byId('discord-roles').value),
							users: csv(byId('discord-users').value),
							blockedUsers: csv(byId('discord-blocked-users').value)
						}
					: {
							channels: csv(byId('slack-channels').value),
							users: csv(byId('slack-users').value),
							blockedUsers: csv(byId('slack-blocked-users').value)
						};
			const allowed =
				portal === 'discord'
					? [...access.guilds, ...access.roles, ...access.users]
					: [...access.channels, ...access.users];
			const title = portal === 'discord' ? 'Discord' : 'Slack';
			if (enabled && allowed.length === 0) {
				showConnectionApp(portal);
				notice(
					`Add at least one allowed ${portal === 'discord' ? 'server, role or user' : 'channel or user'} before enabling ${title}.`,
					'error',
					{ persist: true, statusTarget: byId(`${portal}-connections-form`) }
				);
				byId(`${portal}-users`).focus();
				return;
			}
			if (enabled && !portalTokensReady(state.currentSnapshot, portal)) {
				showPortalTokenForm(
					portal,
					portal === 'slack' && secretConfigured(state.currentSnapshot, portal, 'slack_bot_token')
						? 'slack-app-token'
						: `${portal}-bot-token`
				);
				notice(
					`Save ${title === 'Slack' ? 'both Slack tokens' : 'a Discord bot token'} before enabling ${title}.`,
					'error',
					{ persist: true, statusTarget: byId(`${portal}-token-form`) }
				);
				return;
			}
			const config = structuredClone(state.currentConfig);
			if (!applyAppPermissions(config, portal)) return;
			config.portals[portal] = {
				...config.portals[portal],
				enabled,
				access
			};
			if (enabled) config.gateway.enabled = true;
			await saveConfigAndOfferRestart(
				config,
				`${portal}-connections-form`,
				`Saving ${title} configuration`,
				`${title} configuration saved.`
			);
		});
	}

	for (const button of all('[data-copy-field]')) {
		button.addEventListener('click', async () => {
			const field = byId(button.dataset.copyField);
			const value = field.tagName === 'A' ? field.getAttribute('href') : field.textContent;
			await operation('Copying value', () => state.api.copyText(value), 'Copied.');
		});
	}

	for (const button of all('[data-copy-client-key]')) {
		button.addEventListener('click', () => {
			const client = button.dataset.copyClientKey;
			const username = byId(`${client}-credential`).value;
			const policy = byId(`${client}-permissions`).querySelector('input:checked')?.value;
			const configuration = state.currentSnapshot?.apps?.config;
			if (
				!username ||
				configuration?.state !== 'known' ||
				configuration.value.credentials[username]?.policy !== policy
			) {
				if (client === 'mcp') openDetail('mcp-connection');
				notice('Save permissions before connecting this app.', 'error', {
					statusTarget: byId(`${client}-permissions-form`)
				});
				byId(`save-${client}-permissions`).focus();
				return;
			}
			if (username) void copyAccessKey(username);
		});
	}

	for (const button of all('[data-external-url]')) {
		button.addEventListener(
			'click',
			() =>
				void operation(
					'Opening setup page',
					() => state.api.openExternal(button.dataset.externalUrl),
					'Setup page opened.'
				)
		);
	}

	for (const portal of ['discord', 'slack']) {
		byId(`${portal}-token-form`).addEventListener('submit', async (event) => {
			event.preventDefault();
			if (state.operationInFlight || !state.currentSnapshot) return;
			const botToken = byId(`${portal}-bot-token`).value;
			const appToken = portal === 'slack' ? byId('slack-app-token').value : undefined;
			const botConfigured = secretConfigured(state.currentSnapshot, portal, `${portal}_bot_token`);
			const appConfigured =
				portal === 'slack' && secretConfigured(state.currentSnapshot, portal, 'slack_app_token');
			const title = portal === 'discord' ? 'Discord' : 'Slack';
			if ((!botConfigured && !botToken) || (portal === 'slack' && !appConfigured && !appToken)) {
				notice(
					`Enter ${portal === 'slack' ? 'both Slack tokens' : 'the Discord bot token'} the first time.`,
					'error',
					{ persist: true, statusTarget: byId(`${portal}-token-form`) }
				);
				return;
			}
			if (!botToken && !appToken) {
				notice(`Enter a ${title} token to replace, or leave the saved tokens unchanged.`, 'error', {
					persist: true,
					statusTarget: byId(`${portal}-token-form`)
				});
				return;
			}
			const result = await operation(
				`Saving ${title} tokens`,
				async () => {
					await state.api.operation('apps.portal.saveToken', { portal, botToken, appToken });
					// An accepted private write must not retain its plaintext while a
					// subsequent status read runs, or erase edits made during the write.
					const botUnchanged = byId(`${portal}-bot-token`).value === botToken;
					const appUnchanged = portal !== 'slack' || byId('slack-app-token').value === appToken;
					if (botUnchanged) byId(`${portal}-bot-token`).value = '';
					if (portal === 'slack' && appUnchanged) byId('slack-app-token').value = '';
					if (botUnchanged && appUnchanged) {
						setFormClean(`${portal}-token-form`);
						delete byId(`${portal}-token-editor`).dataset.editing;
					}
					try {
						return await state.api.snapshot();
					} catch {
						throw new Error(
							`${title} tokens were saved privately, but their status could not be refreshed. Reopen the assistant to refresh its status.`
						);
					}
				},
				`${title} tokens saved privately.`,
				{ statusTarget: byId(`${portal}-token-form`) }
			);
			if (result) {
				render(result);
				if (!byId(`${portal}-token-editor`).dataset.editing) openDetail(`${portal}-connection`);
				notice(
					`${title} credentials saved. Choose who can use the bot, then save its configuration.`,
					'success',
					{ statusTarget: byId(`${portal}-configuration`) }
				);
				byId(portal).focus();
			}
		});
	}
}
