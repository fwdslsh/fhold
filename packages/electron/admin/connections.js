import { applyAppPermissions, copyAccessKey, updateAppPermissions } from './access.js';
import { saveConfigAndOfferRestart } from './configuration.js';
import { render } from './snapshot.js';
import { csv, isHealthy, isRunning, known } from './model.js';
import { openDetail } from './navigation.js';
import { policyLabels, state } from './state.js';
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
		byId(`${portal}-tokens`).querySelector('[data-cancel-portal-token]').hidden = !ready;
		const entry = document.querySelector(`[data-detail-target="${portal}-tokens"]`);
		if (
			entry &&
			known(snapshot.apps?.config) &&
			snapshot.operations?.['docker.saveConfig']?.availability?.state === 'ready'
		) {
			entry.querySelector('strong').textContent = ready ? 'Edit bot settings' : 'Set up bot';
			entry.querySelector('span').textContent = ready
				? 'Choose who can chat and what the bot can do.'
				: 'Add credentials, then choose who can use the bot.';
		}
		setBadge(
			byId(`${portal}-token-status`),
			ready ? 'Saved' : known(snapshot.apps?.config) ? 'Not configured' : 'Not reported',
			ready ? 'success' : 'neutral'
		);
	}
}

function portalTokensReady(snapshot, portal) {
	return (
		secretConfigured(snapshot, portal, `${portal}_bot_token`) &&
		(portal !== 'slack' || secretConfigured(snapshot, 'slack', 'slack_app_token'))
	);
}

export function renderConnectionStatus(snapshot) {
	const unavailable = snapshot.services?.state === 'unavailable';
	const services = known(snapshot.services) || [];
	const config = snapshot.docker?.config;
	const connections = known(snapshot.apps?.connections);
	const connectionError =
		connections?.error ||
		(snapshot.apps?.connections?.state === 'unavailable'
			? snapshot.apps.connections.reason
			: undefined);
	const assistant = services.find((service) => service.name === 'assistant');
	setBadge(
		byId('opencode-connection-status'),
		unavailable
			? 'Status unavailable'
			: connectionError
				? 'Connection unavailable'
				: isHealthy(assistant)
					? 'Available'
					: isRunning(assistant)
						? 'Needs attention'
						: 'Stopped',
		!unavailable && !connectionError && isHealthy(assistant) ? 'success' : 'neutral'
	);
	setBadge(
		byId('mcp-connection-status'),
		config ? (config.gateway.enabled ? 'Enabled' : 'Disabled') : 'Not reported',
		'neutral'
	);
	for (const portal of ['discord', 'slack']) {
		const settings = config?.portals?.[portal];
		const appConfig = known(snapshot.apps?.config);
		const credential = appConfig?.portalMappings?.[portal]?.default;
		const policy = appConfig?.credentials?.[credential]?.policy;
		setText(
			`${portal}-enabled-summary`,
			settings ? (settings.enabled ? 'Enabled' : 'Disabled') : 'Not reported'
		);
		const access = settings?.access;
		const allowed =
			access && ['guilds', 'roles', 'channels', 'users'].some((key) => access[key]?.length);
		const counts =
			access &&
			Object.entries({
				guilds: 'servers',
				roles: 'roles',
				channels: 'channels',
				users: 'users',
				blockedUsers: 'blocked users'
			})
				.filter(([key]) => access[key]?.length)
				.map(
					([key, label]) =>
						`${access[key].length} ${access[key].length === 1 ? label.slice(0, -1) : label}`
				);
		setText(
			`${portal}-access-summary`,
			!access ? 'Not reported' : !allowed ? 'Nobody allowed' : counts.join(' · ')
		);
		setText(
			`${portal}-permissions-summary`,
			policyLabels[policy] || (appConfig ? 'Not configured' : 'Not reported')
		);
		const enabled = config?.portals?.[portal]?.enabled === true;
		const appStatus = known(snapshot.apps?.status)?.[portal];
		const service = services.find((entry) => entry.name === portal);
		const healthy = enabled && !unavailable && isHealthy(service);
		setBadge(
			byId(`${portal}-connection-status`),
			enabled || appStatus?.configured
				? unavailable
					? 'Status unavailable'
					: healthy
						? 'Running'
						: isRunning(service)
							? 'Needs attention'
							: 'Not running'
				: portalTokensReady(snapshot, portal)
					? 'Configured'
					: 'Not configured',
			healthy ? 'success' : 'neutral'
		);
	}
}

export function updateGuardianGuide() {
	if (!state.currentSnapshot) return;
	const config = state.currentSnapshot.docker?.config;
	if (!config) {
		setText(
			'claude-guardian-help',
			'This app configuration is not managed through the selected connection.'
		);
		setText(
			'mcp-guardian-help',
			'This app configuration is not managed through the selected connection.'
		);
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
					: 'MCP access is enabled in settings. Your instance must be running to connect.'
				: 'MCP access is disabled.';
	setText('claude-guardian-help', guide);
	byId('claude-service-setup').hidden = saved && !pending;
	setText('mcp-service-guide', guide);
	byId('mcp-service-setup').hidden = saved && !pending;
	setText('mcp-guardian-help', selected !== saved || pending ? guide : '');
	byId('mcp-guardian-help').hidden = !byId('mcp-guardian-help').textContent;
	for (const button of all('[data-enable-gateway]')) button.hidden = saved;
}

export function updateConditionalConnections() {
	updateGuardianGuide();
	for (const app of ['claude', 'mcp', 'discord', 'slack']) updateAppPermissions(app);
	for (const portal of ['discord', 'slack']) {
		const kinds = portal === 'discord'
			? [['guilds', 'server'], ['roles', 'role'], ['users', 'user']]
			: [['channels', 'channel'], ['users', 'user']];
		const selected = kinds.map(([key, label]) => [csv(byId(`${portal}-${key}`).value).length, label]);
		const blocked = csv(byId(`${portal}-blocked-users`).value).length;
		const summary = selected.filter(([count]) => count).map(([count, label]) =>
			`${count} allowed ${label}${count === 1 ? '' : 's'}`
		);
		if (blocked) summary.push(`${blocked} blocked user${blocked === 1 ? '' : 's'}`);
		setText(`${portal}-restrictions-summary`, selected.some(([count]) => count)
			? summary.join(' · ')
			: `Nobody allowed. Add a ${portal === 'discord' ? 'server' : 'channel'} or choose specific people in Access restrictions.`);
	}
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
	openDetail(`${portal}-tokens`);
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
	directLink.textContent = opencode?.url || 'Not connected';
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
	byId('show-direct-password').checked = false;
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
	for (const id of ['load-direct-password', 'copy-direct-password', 'show-direct-password'])
		byId(id).disabled = state.operationInFlight || !ready('agent.assistantPassword');
	for (const control of byId('opencode-network-form').querySelectorAll('input, select, button'))
		control.disabled = state.operationInFlight || !ready('docker.saveConfig');
	updateGuardianGuide();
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
	for (const id of ['assistant-url-detail', 'overview-opencode-link']) {
		const link = byId(id);
		if (id === 'assistant-url-detail') link.textContent = assistantUrl;
		link.setAttribute('href', assistantUrl || 'about:blank');
		link.hidden = !assistantUrl;
	}
	const browser = snapshot.operations?.['agent.browserLink'];
	const canOpen = browser?.support === 'supported' && browser.availability?.state === 'ready';
	const open = byId('overview-opencode-link');
	if (!assistantUrl && canOpen) {
		open.hidden = false;
		open.setAttribute('href', '#');
	}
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
	const setup = state.awaitingSetupFinish;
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
			state.awaitingSetupFinish = setup;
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
			`${verb === 'copy' ? 'Copy' : 'Load'} the trusted OpenCode password? It provides full access to this instance.`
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
	for (const button of all('[data-portal-restrictions]'))
		button.addEventListener('click', () => openDetail(`${button.dataset.portalRestrictions}-access-disclosure`));
	for (const button of all('[data-portal-restrictions-done]'))
		button.addEventListener('click', () => {
			const portal = button.dataset.portalRestrictionsDone;
			byId(`${portal}-access-disclosure`).querySelector('.detail-back').click();
			updateConditionalConnections();
			byId(`${portal}-connections-form`).querySelector('[data-portal-restrictions]').focus();
		});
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
				notice('Connect this agent once below, then Open OpenCode will sign your browser in.');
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
		byId(`${portal}-permissions-form`).addEventListener('submit', async (event) => {
			event.preventDefault();
			byId(`${portal}-connections-form`).requestSubmit();
		});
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
				openDetail(`${portal}-access-disclosure`);
				byId(`${portal}-access-disclosure`).scrollIntoView({ block: 'nearest' });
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
			const submittedPolicy = config.credentials[config.portals[portal].credential].policy;
			const saved = await saveConfigAndOfferRestart(
				config,
				`${portal}-connections-form`,
				`Saving ${title} configuration`,
				`${title} configuration saved.`
			);
			if (saved && byId(`${portal}-permissions`).querySelector('input:checked')?.value === submittedPolicy)
				setFormClean(`${portal}-permissions-form`);
		});
	}

	for (const button of all('[data-copy-field]')) {
		button.addEventListener('click', async () => {
			const value = byId(button.dataset.copyField).textContent;
			await operation('Copying connection value', () => state.api.copyText(value), 'Copied.');
		});
	}

	byId('load-direct-password').addEventListener('click', () => void loadDirectPassword(false));

	byId('copy-direct-password').addEventListener('click', () => void loadDirectPassword(true));

	byId('show-direct-password').addEventListener('change', () => {
		byId('direct-password').type = byId('show-direct-password').checked ? 'text' : 'password';
	});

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
				if (!byId(`${portal}-token-editor`).dataset.editing) openDetail(`${portal}-tokens`);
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
