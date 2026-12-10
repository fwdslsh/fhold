import { applyAppPermissions, copyAccessKey, updateAppPermissions } from './access.js';
import { saveConfigAndOfferRestart } from './configuration.js';
import { render } from './snapshot.js';
import { csv, isHealthy, isRunning, known } from './model.js';
import { openDetail } from './navigation.js';
import { state } from './state.js';
import {
	all,
	byId,
	notice,
	operation,
	setBadge,
	setFormClean,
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
		tokenEditor.hidden = !editing;
		byId(`${portal}-saved-token`).hidden = editing;
		byId(`${portal}-configuration`).hidden = editing;
		byId(`${portal}-connection`).querySelector('[data-cancel-portal-token]').hidden = !ready;
	}
}

function portalTokensReady(snapshot, portal) {
	return (
		secretConfigured(snapshot, portal, `${portal}_bot_token`) &&
		(portal !== 'slack' || secretConfigured(snapshot, 'slack', 'slack_app_token'))
	);
}

function appEntryStatus(id, description) {
	const entry = document.querySelector(`[data-detail-target="${id}"] > span`);
	if (entry) entry.textContent = description;
}

// A stopped or unhealthy app is a problem state on every page: the warning
// tone, as on Services and Overview.
const problemTone = (status) =>
	status === 'Stopped' || status === 'Needs attention' ? 'warning' : 'neutral';

export function renderConnectionStatus(snapshot) {
	renderOverviewChatLink(snapshot);
	const services = known(snapshot.services);
	const config = snapshot.docker?.config;
	const connections = known(snapshot.apps?.connections);
	const connectionError = connections?.error || snapshot.apps?.connections?.reason;
	const assistant = services?.find((service) => service.name === 'assistant');
	const openCodeStatus = connectionError
		? 'App connections unavailable'
		: !services
			? 'Status unavailable'
			: isHealthy(assistant)
				? 'Running'
				: isRunning(assistant)
					? 'Needs attention'
					: assistant
						? 'Stopped'
						: 'Runtime not reported';
	setBadge(
		byId('opencode-connection-status'),
		openCodeStatus,
		!connectionError && isHealthy(assistant) ? 'success' : problemTone(openCodeStatus)
	);
	appEntryStatus('opencode-connection', openCodeStatus);
	const mcpStatus = config
		? config.gateway.enabled
			? 'Access enabled'
			: 'Access disabled'
		: 'Configuration unavailable';
	setBadge(byId('mcp-connection-status'), mcpStatus, 'neutral');
	appEntryStatus('mcp-connection', mcpStatus);
	for (const portal of ['discord', 'slack']) {
		const settings = config?.portals?.[portal];
		const service = services?.find((entry) => entry.name === portal);
		const healthy = isHealthy(service);
		const status = !services
			? 'Status unavailable'
			: healthy
				? 'Running'
				: isRunning(service)
					? 'Needs attention'
					: service
						? 'Stopped'
						: settings?.enabled
							? 'Enabled · runtime not reported'
							: settings
								? portalTokensReady(snapshot, portal)
									? 'Disabled'
									: 'Not configured'
								: 'Configuration unavailable';
		setBadge(
			byId(`${portal}-connection-status`),
			status,
			healthy ? 'success' : problemTone(status)
		);
		appEntryStatus(`${portal}-connection`, status);
		const users = known(snapshot.apps?.config)?.portalMappings?.[portal]?.users;
		appEntryStatus(
			`${portal}-user-access`,
			users
				? Object.keys(users).length
					? `${Object.keys(users).length} individual permission override${Object.keys(users).length === 1 ? '' : 's'}`
					: 'Everyone uses the bot’s default permissions'
				: 'Permissions not reported'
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
			: 'Desktop setup unavailable'
	);
	appEntryStatus('claude-remote-page', remoteStatus('claude'));
	appEntryStatus('codex-connection', remoteStatus('codex'));
	const credentials = known(snapshot.apps?.config)?.credentials;
	const count = credentials && Object.keys(credentials).length;
	appEntryStatus(
		'advanced-access',
		credentials
			? `${count} saved app connection${count === 1 ? '' : 's'}`
			: 'App connections not reported'
	);
}

export function updateGuardianGuide() {
	if (!state.currentSnapshot) return;
	const config = state.currentSnapshot.docker?.config;
	if (!config) {
		setText('claude-guardian-help', 'This app configuration is not managed through this host.');
		setText('mcp-guardian-help', 'This app configuration is not managed through this host.');
		byId('mcp-guardian-help').hidden = false;
		return;
	}
	const saved = config.gateway.enabled;
	const pending = known(state.currentSnapshot.pendingChanges)?.pending;
	const selected = byId('gateway').checked;
	const guide =
		selected !== saved
			? 'Unsaved change. Save MCP settings to apply.'
			: saved
				? pending
					? 'MCP access is enabled in settings. Saved changes apply at the next restart.'
					: 'MCP access is enabled in settings. Your assistant must be running to connect.'
				: 'MCP access is disabled.';
	setText('claude-guardian-help', guide);
	byId('claude-service-setup').hidden = saved && !pending;
	setText('mcp-service-guide', guide);
	byId('mcp-service-setup').hidden = saved && !pending;
	setText('mcp-guardian-help', selected !== saved ? guide : '');
	byId('mcp-guardian-help').hidden = !byId('mcp-guardian-help').textContent;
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
		const title = portal === 'discord' ? 'Discord' : 'Slack';
		setText(
			`${portal}-bot-token-label`,
			`${title} bot token${botConfigured ? ' (saved; leave blank to keep)' : ''}`
		);
		if (portal === 'slack') {
			const appConfigured = snapshot && secretConfigured(snapshot, portal, 'slack_app_token');
			setText(
				'slack-app-token-label',
				`Slack app token${appConfigured ? ' (saved; leave blank to keep)' : ''}`
			);
		}
		setText(
			`${portal}-token-help`,
			'Tokens are stored privately and never shown again. Blank fields keep saved tokens.'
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
	const directLink = byId('direct-url');
	directLink.textContent = 'Open OpenCode';
	directLink.setAttribute('href', opencode?.url || 'about:blank');
	directLink.hidden = !opencode?.url;
	setText(
		'opencode-connection-help',
		details.error ||
			opencode?.note ||
			snapshot.apps?.connections?.reason ||
			'Connect to inspect this native agent.'
	);
	setText(
		'direct-username',
		opencode?.username || known(snapshot.agent?.access)?.username || 'Not reported'
	);
	setText('claude-url', claude?.url || 'Not connected');
	setText('mcp-url', mcp?.url || 'Not connected');
	setText('claude-extension-help', claude?.note || 'Connect to inspect this client link.');
	const extensionLink = byId('claude-extension-download');
	extensionLink.setAttribute('href', claude?.extension || 'about:blank');
	extensionLink.hidden = !claude?.extension;
	for (const id of [
		'direct-url',
		'direct-username',
		'claude-url',
		'mcp-url',
		'guardian-health-url-detail'
	])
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
	const ready = (name) => {
		const operation = snapshot.operations?.[name];
		return operation?.support === 'supported' && operation.availability?.state === 'ready';
	};
	byId('direct-password').value = '';
	byId('direct-password').type = 'password';
	renderPasswordControl();
	byId('native-agent-password').value = '';
	// Only an explicitly connected native agent may be inspected. The field is
	// intentionally cleared on every render and never enters drafts or recents.
	byId('native-agent-connect').hidden =
		(snapshot.agent?.access?.state === 'known' &&
			!snapshot.operations?.['agent.connect']?.input?.requiresPassword &&
			!snapshot.operations?.['agent.connect']?.input?.acceptsPassword) ||
		!ready('agent.connect');
	setText(
		'connect-native-agent',
		snapshot.agent?.access?.state === 'known' ? 'Reconnect to agent' : 'Connect to agent'
	);
	byId('native-agent-password-field').hidden =
		snapshot.operations?.['agent.connect']?.input?.requiresPassword !== true &&
		snapshot.operations?.['agent.connect']?.input?.acceptsPassword !== true;
	for (const id of ['load-direct-password', 'copy-direct-password'])
		byId(id).disabled = state.operationInFlight || !ready('agent.assistantPassword');
	updateGuardianGuide();
}

// One button for the password field: Load it masked, then Show or Hide it.
function renderPasswordControl() {
	const field = byId('direct-password');
	const label = !field.value ? 'Load' : field.type === 'password' ? 'Show' : 'Hide';
	setText('load-direct-password', label);
	byId('load-direct-password').setAttribute('aria-label', `${label} password`);
}

// A saved URL survives stopping the runtime. Keep the Overview action tied
// to observed state, including status-only refreshes, without probing the URL.
function renderOverviewChatLink(snapshot) {
	const url =
		known(snapshot.apps?.connections)?.opencode?.url || known(snapshot.deployment)?.clientUrl || '';
	const browser = snapshot.operations?.['agent.browserLink'];
	const canOpen = browser?.support === 'supported' && browser.availability?.state === 'ready';
	const assistant = known(snapshot.services)?.find((service) => service.name === 'assistant');
	const stopped = ['exited', 'stopped'].includes(assistant?.state?.toLowerCase());
	const link = byId('overview-opencode-link');
	link.setAttribute('href', url || '#');
	link.hidden = stopped || (!url && !canOpen);
}

export function renderNetworkDetails(snapshot) {
	const links = known(snapshot.apps?.connections);
	const deployment = known(snapshot.deployment);
	const assistantUrl = links?.opencode?.url || deployment?.clientUrl || '';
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
	const detail = byId('assistant-url-detail');
	detail.textContent = assistantUrl;
	detail.setAttribute('href', assistantUrl || 'about:blank');
	detail.hidden = !assistantUrl;
	renderOverviewChatLink(snapshot);
	setText('guardian-health-url-detail', healthUrl);
	for (const button of all('[data-copy-field="guardian-health-url-detail"]'))
		button.disabled = !healthUrl || state.operationInFlight;
	setText(
		'guardian-api-status',
		links?.mcp?.url ? '' : 'Enable MCP access in Service settings to use these endpoints.'
	);
	byId('guardian-api-status').hidden = !byId('guardian-api-status').textContent;
}

async function connectNativeAgent() {
	const target = JSON.stringify(state.currentSnapshot?.identity?.ref);
	const password = byId('native-agent-password').value;
	byId('native-agent-password').value = '';
	try {
		const connected = await operation(
			'Connecting to agent',
			() => state.api.operation('agent.connect', { ...(password ? { password } : {}) }),
			'Agent connected for this Admin session.'
		);
		if (JSON.stringify(state.currentSnapshot?.identity?.ref) !== target) return undefined;
		if (connected) {
			const { resetProviderState } = await import('./providers.js');
			if (JSON.stringify(state.currentSnapshot?.identity?.ref) !== target) return undefined;
			resetProviderState();
			await import('./snapshot.js').then(({ refresh }) => refresh());
		} else if (state.currentSnapshot?.operations?.['agent.connect']?.input?.acceptsPassword) {
			showConnectionApp('opencode');
			byId('native-agent-connect').hidden = false;
			byId('native-agent-password-field').hidden = false;
			byId('native-agent-password').focus();
		}
		return JSON.stringify(state.currentSnapshot?.identity?.ref) === target ? connected : undefined;
	} finally {
		byId('native-agent-password').value = '';
	}
}

export async function loadDirectPassword(copyOnly) {
	const verb = copyOnly ? 'copy' : 'load';
	if (
		!window.confirm(
			`${verb === 'copy' ? 'Copy' : 'Load'} the trusted OpenCode password? It provides full access to this assistant.`
		)
	)
		return;
	const result = await operation(
		`${copyOnly ? 'Copying' : 'Loading'} OpenCode password`,
		async () => {
			const value = await state.api.operation('agent.assistantPassword');
			if (copyOnly) await state.api.copyText(value.password);
			return value;
		},
		copyOnly ? 'OpenCode password copied.' : 'OpenCode password loaded and kept masked.'
	);
	if (result && !copyOnly) byId('direct-password').value = result.password;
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

	byId('connect-native-agent').addEventListener('click', () => connectNativeAgent());
	byId('provider-connect-agent').addEventListener('click', () => {
		if (state.currentSnapshot?.operations?.['agent.connect']?.input?.requiresPassword) {
			showConnectionApp('opencode');
			byId('native-agent-password').focus();
		} else return connectNativeAgent();
	});
	for (const id of ['overview-opencode-link', 'direct-url', 'assistant-url-detail']) {
		byId(id).addEventListener('click', async (event) => {
			event.preventDefault();
			if (state.operationInFlight) return;
			const browser = state.currentSnapshot?.operations?.['agent.browserLink'];
			if (
				browser?.availability?.state !== 'ready' &&
				state.currentSnapshot?.operations?.['agent.connect']?.input?.requiresPassword
			) {
				showConnectionApp('opencode');
				byId('native-agent-password').focus();
				notice('Enter the OpenCode password to connect, then choose Open OpenCode.');
				return;
			}
			let opened = false;
			await operation(
				'Opening OpenCode',
				async () => {
					await state.api.openOpenCode();
					opened = true;
				},
				'OpenCode opened.'
			);
			if (!opened && state.currentSnapshot?.operations?.['agent.connect']?.input?.acceptsPassword) {
				showConnectionApp('opencode');
				byId('native-agent-connect').hidden = false;
				byId('native-agent-password-field').hidden = false;
				byId('native-agent-password').focus();
			}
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
			const app = button.dataset.enableGateway === 'mcp' ? 'MCP' : 'Claude Desktop';
			await saveConfigAndOfferRestart(
				config,
				'mcp-connections-form',
				`Enabling ${app} access`,
				`${app} access saved.`,
				byId(`${button.dataset.enableGateway === 'mcp' ? 'mcp' : 'claude'}-connection-feedback`)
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

	byId('load-direct-password').addEventListener('click', async () => {
		const field = byId('direct-password');
		if (field.value) {
			field.type = field.type === 'password' ? 'text' : 'password';
			notice('', 'success', { statusTarget: byId('load-direct-password') });
		} else await loadDirectPassword(false);
		renderPasswordControl();
	});

	byId('copy-direct-password').addEventListener('click', () => void loadDirectPassword(true));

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
