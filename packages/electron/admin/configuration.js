import { render, refresh } from './snapshot.js';
import { state } from './state.js';
import {
	byId,
	notice,
	operation,
	setFormClean,
	setOptions,
	captureDirtyForms,
	restoreDirtyForms,
	formDraft
} from './ui.js';
import { offerRestart } from './restart.js';
import { instanceCapability } from './instance-presentation.js';

export function deploymentOutcomeNotice(outcome, statusTarget) {
	if (!outcome) return;
	const detail = [
		outcome.message || outcome.step,
		outcome.reference ? `Reference: ${outcome.reference}` : ''
	]
		.filter(Boolean)
		.join(' ');
	notice(
		`${outcome.state}: ${detail}`,
		outcome.state === 'completed' ? 'success' : outcome.state === 'failed' ? 'error' : 'progress',
		{ persist: outcome.state !== 'completed', statusTarget }
	);
}

const keepaliveKeys = ['FH_KEEPALIVE_MODE', 'FH_KEEPALIVE_URL', 'FH_KEEPALIVE_AUTH'];
const deploymentKeys = [
	'FH_TIMEZONE',
	'FH_SCHEDULER_ENABLED',
	'FH_CLAUDE_REMOTE',
	'FH_CODEX_REMOTE'
];

export async function loadDeploymentSettings({ quiet = false } = {}) {
	if (!instanceCapability('host.deployment.inspect').supported) return;
	const settings = await operation(
		'Reading deployment settings',
		() => state.api.operation('host.deployment.inspect'),
		'Current deployment settings loaded.',
		{ quiet }
	);
	if (!settings) {
		if (quiet) {
			byId('keepalive-pending').textContent =
				'Saved settings could not be refreshed. Refresh saved settings before relying on the values below.';
			byId('deployment-current').textContent =
				'Saved settings could not be refreshed. Refresh saved settings before relying on the values below.';
		}
		return;
	}
	renderDeploymentSettings(settings);
	if (!quiet && settings.operation) deploymentOutcomeNotice(settings.operation);
}

function renderDeploymentSettings(settings) {
	// Capture at completion: a user may keep typing while an inspection is in flight.
	const drafts = captureDirtyForms();
	state.deploymentSettings = settings;
	const pending = settings.pending?.environment || {};
	// Native null removes a saved override; it must not look like "Keep current"
	// or fall back to the old URL and silently undo the pending removal.
	byId('deployment-keepalive-mode').value =
		pending.FH_KEEPALIVE_MODE === null ? 'off' : (pending.FH_KEEPALIVE_MODE ?? '');
	byId('deployment-keepalive-url').value = Object.hasOwn(pending, 'FH_KEEPALIVE_URL')
		? (pending.FH_KEEPALIVE_URL ?? '')
		: (settings.environment.FH_KEEPALIVE_URL ?? '');
	byId('deployment-keepalive-auth').value =
		pending.FH_KEEPALIVE_AUTH === null ? 'none' : (pending.FH_KEEPALIVE_AUTH ?? '');
	for (const key of ['MODE', 'URL', 'AUTH']) {
		const field = byId(`deployment-keepalive-${key.toLowerCase()}`);
		field.disabled = Boolean(settings.unavailable?.[`FH_KEEPALIVE_${key}`]);
	}
	byId('deployment-keepalive-current').textContent =
		settings.unavailable?.FH_KEEPALIVE_MODE ||
		(settings.environment.FH_KEEPALIVE_MODE
			? `Saved mode: ${settings.environment.FH_KEEPALIVE_MODE}.`
			: 'No mode reported. The current image defaults to Off; custom deployment overrides may apply.');
	const authNames = { opencode: 'OpenCode credentials', none: 'No built-in authentication' };
	byId('deployment-keepalive-auth-current').textContent =
		settings.unavailable?.FH_KEEPALIVE_AUTH ||
		`Saved: ${authNames[settings.environment.FH_KEEPALIVE_AUTH] || 'Not reported'}.`;
	const keepalivePending = keepaliveKeys.some((key) =>
		Object.hasOwn(settings.pending?.environment || {}, key)
	);
	byId('keepalive-pending').textContent = keepalivePending
		? 'Keep-alive changes saved, not applied. Apply changes activates all pending deployment changes.'
		: 'No pending keep-alive changes. Saved preferences are shown below.';
	byId('keepalive-pending').className = keepalivePending ? 'inline-status warning' : 'help-text';
	setOptions(
		byId('deployment-container'),
		settings.containers.map((item) => ({
			value: item.name,
			label: `${item.name} · ${item.image}`
		})),
		settings.pending?.container
	);
	byId('deployment-availability').value = settings.pending?.availability || '';
	const availabilityReason =
		settings.unavailable?.availability ||
		(!settings.availability ? 'Availability controls are not available for this instance.' : '');
	byId('deployment-availability').disabled = Boolean(availabilityReason);
	byId('deployment-availability-help').textContent = availabilityReason;
	byId('deployment-image').value = settings.pending?.image || '';
	byId('deployment-image-help').textContent =
		settings.imageHelp || 'Use a full image reference. Unrelated containers are unchanged.';
	byId('deployment-timezone').value = settings.pending?.environment?.FH_TIMEZONE || '';
	byId('deployment-timezone-remove').checked = pending.FH_TIMEZONE === null;
	byId('deployment-timezone-help').textContent = settings.unavailable?.FH_TIMEZONE || '';
	for (const [field, name] of [
		['schedule', 'FH_SCHEDULER_ENABLED'],
		['claude', 'FH_CLAUDE_REMOTE'],
		['codex', 'FH_CODEX_REMOTE']
	]) {
		byId(`deployment-${field}`).value = pending[name] === null ? 'remove' : (pending[name] ?? '');
		byId(`deployment-${field}`).disabled = Boolean(settings.unavailable?.[name]);
		byId(`deployment-${field}-current`).textContent =
			settings.unavailable?.[name] ||
			(settings.environment[name] === undefined
				? 'Current value not reported'
				: `Saved: ${settings.environment[name] === '1' ? 'enabled' : 'disabled'}`);
	}
	byId('deployment-current').textContent =
		`${settings.availability ? `Saved availability: ${settings.availability === 'always' ? 'Always running' : 'On demand'}. ` : ''}${settings.environment.FH_TIMEZONE ? `Timezone: ${settings.environment.FH_TIMEZONE}. ` : ''}Only the fields you choose below will change.`;
	byId('discard-deployment').disabled =
		!settings.pending || !instanceCapability('host.deployment.discard').supported;
	byId('deployment-edit-form').hidden = false;
	byId('keepalive-edit-form').hidden = false;
	byId('discard-keepalive').disabled =
		!keepalivePending || !instanceCapability('host.deployment.prepare').supported;
	restoreDirtyForms(drafts);
	renderDeploymentRemovals();
	renderKeepaliveHelp();
}

function renderDeploymentRemovals() {
	const settings = state.deploymentSettings;
	if (!settings) return;
	const removeTimezone = byId('deployment-timezone-remove');
	removeTimezone.disabled = Boolean(settings.unavailable?.FH_TIMEZONE);
	byId('deployment-timezone-removal').hidden =
		!removeTimezone.checked && settings.pending?.environment?.FH_TIMEZONE !== null;
	byId('deployment-timezone').disabled = removeTimezone.disabled || removeTimezone.checked;
	for (const [field, name] of [
		['schedule', 'FH_SCHEDULER_ENABLED'],
		['claude', 'FH_CLAUDE_REMOTE'],
		['codex', 'FH_CODEX_REMOTE']
	]) {
		byId(`deployment-${field}-removal`).hidden =
			byId(`deployment-${field}`).value !== 'remove' &&
			settings.pending?.environment?.[name] !== null;
	}
}

function renderKeepaliveHelp() {
	const mode =
		byId('deployment-keepalive-mode').value ||
		state.deploymentSettings?.environment.FH_KEEPALIVE_MODE ||
		'off';
	const descriptions = {
		off: 'Never sends heartbeats. This is the default. Work may stop if your host scales an instance to zero.',
		confirmed:
			'Sends only while work is confirmed. Stops if activity tracking is lost, allowing scale-to-zero even if unobserved work is running.',
		aggressive:
			'Sends while busy or when activity tracking is lost. An observation outage can keep the instance online and incurring charges.',
		always:
			'Sends continuously, even while idle. Can keep an on-demand instance online and incurring charges.'
	};
	byId('deployment-keepalive-help').textContent =
		descriptions[mode] || 'Choose a supported mode to replace this unrecognized setting.';
	byId('deployment-keepalive-url').required =
		mode !== 'off' && !byId('deployment-keepalive-url').disabled;
}

export async function saveConfigAndOfferRestart(config, formId, progress, success) {
	const submitted = JSON.stringify(formDraft(byId(formId)));
	const saved = await operation(
		progress,
		async () => {
			const saved = await state.api.saveConfig({ config, baseConfig: state.currentConfig });
			if (JSON.stringify(formDraft(byId(formId))) === submitted) setFormClean(formId);
			render(saved);
			return saved;
		},
		success,
		{ statusTarget: byId(formId) }
	);
	if (saved) await offerRestart(saved, byId(formId));
	return saved;
}

export function bindConfigurationEvents() {
	byId('assistant-edition-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (
			state.operationInFlight ||
			!state.currentConfig ||
			!instanceCapability('docker.saveConfig').supported
		)
			return;
		const config = structuredClone(state.currentConfig);
		config.assistant.edition = byId('assistant-edition').value;
		await saveConfigAndOfferRestart(
			config,
			'assistant-edition-form',
			'Saving Assistant edition',
			'Edition saved. Apply changes when ready.'
		);
	});
	byId('deployment-keepalive-mode').addEventListener('change', renderKeepaliveHelp);
	byId('deployment-timezone-remove').addEventListener('change', renderDeploymentRemovals);
	for (const id of ['deployment-settings', 'keepalive-settings'])
		byId(id).addEventListener('detail-open', () => {
			if (!state.operationInFlight) void loadDeploymentSettings();
		});
	byId('load-deployment-settings').addEventListener('click', () => void loadDeploymentSettings());
	byId('load-keepalive-settings').addEventListener('click', () => void loadDeploymentSettings());
	for (const formId of ['deployment-edit-form', 'keepalive-edit-form'])
		byId(formId).addEventListener('submit', async (event) => {
			event.preventDefault();
			if (
				state.operationInFlight ||
				!state.deploymentSettings ||
				!instanceCapability('host.deployment.prepare').supported
			)
				return;
			const submitted = JSON.stringify(formDraft(byId(formId)));
			const keepalive = formId === 'keepalive-edit-form';
			const ownedEnvironment = (keepalive ? keepaliveKeys : deploymentKeys).filter(
				(key) => !state.deploymentSettings.unavailable?.[key]
			);
			const patch = {
				reset: {
					fields: keepalive
						? []
						: ['image', ...(!byId('deployment-availability').disabled ? ['availability'] : [])],
					environment: ownedEnvironment
				}
			};
			if (
				!keepalive &&
				!byId('deployment-availability').disabled &&
				byId('deployment-availability').value
			)
				patch.availability = byId('deployment-availability').value;
			if (!keepalive && byId('deployment-image').value.trim()) {
				patch.image = byId('deployment-image').value.trim();
				patch.container = byId('deployment-container').value;
			}
			const environment = {};
			for (const key of keepalive ? ['MODE', 'AUTH'] : []) {
				const field = byId(`deployment-keepalive-${key.toLowerCase()}`);
				if (!field.disabled && field.value) {
					const name = `FH_KEEPALIVE_${key}`;
					environment[name] =
						state.deploymentSettings.pending?.environment?.[name] === null &&
						field.value === (key === 'MODE' ? 'off' : 'none')
							? null
							: field.value;
				}
			}
			const heartbeatUrl = byId('deployment-keepalive-url');
			if (
				keepalive &&
				!heartbeatUrl.disabled &&
				(heartbeatUrl.value.trim() !==
					(state.deploymentSettings.environment.FH_KEEPALIVE_URL ?? '') ||
					state.deploymentSettings.pending?.environment?.FH_KEEPALIVE_URL === null)
			)
				environment.FH_KEEPALIVE_URL =
					!heartbeatUrl.value.trim() &&
					state.deploymentSettings.pending?.environment?.FH_KEEPALIVE_URL === null
						? null
						: heartbeatUrl.value.trim();
			if (
				!keepalive &&
				!byId('deployment-timezone').disabled &&
				byId('deployment-timezone').value.trim()
			)
				environment.FH_TIMEZONE = byId('deployment-timezone').value.trim();
			if (
				!keepalive &&
				!state.deploymentSettings.unavailable?.FH_TIMEZONE &&
				byId('deployment-timezone-remove').checked
			)
				environment.FH_TIMEZONE = null;
			for (const [field, name] of keepalive
				? []
				: [
						['schedule', 'FH_SCHEDULER_ENABLED'],
						['claude', 'FH_CLAUDE_REMOTE'],
						['codex', 'FH_CODEX_REMOTE']
					]) {
				if (!byId(`deployment-${field}`).disabled && byId(`deployment-${field}`).value !== '')
					environment[name] =
						byId(`deployment-${field}`).value === 'remove'
							? null
							: byId(`deployment-${field}`).value;
			}
			if (Object.keys(environment).length) patch.environment = environment;
			const saved = await operation(
				'Saving pending deployment changes',
				() => state.api.operation('host.deployment.prepare', patch),
				'Changes saved locally for this target. The running deployment has not changed.',
				{ statusTarget: byId(formId) }
			);
			if (!saved) return;
			if (JSON.stringify(formDraft(byId(formId))) === submitted) setFormClean(formId);
			renderDeploymentSettings(saved);
			await refresh();
			await offerRestart(undefined, byId(formId));
		});
	byId('discard-keepalive').addEventListener('click', async () => {
		if (state.operationInFlight || !instanceCapability('host.deployment.prepare').supported) return;
		if (
			!window.confirm(
				'Discard pending keep-alive changes? Other pending deployment changes are kept.'
			)
		)
			return;
		const saved = await operation(
			'Discarding pending keep-alive changes',
			() =>
				state.api.operation('host.deployment.prepare', { reset: { environment: keepaliveKeys } }),
			'Pending keep-alive changes discarded.'
		);
		if (saved) {
			renderDeploymentSettings(saved);
			await refresh();
		}
	});
	byId('discard-deployment').addEventListener('click', async () => {
		if (state.operationInFlight || !instanceCapability('host.deployment.discard').supported) return;
		if (
			!window.confirm(
				'Discard this deployment draft? This does not undo changes already saved to the instance or change running resources. If an earlier apply stopped the instance, use Start to bring it back online.'
			)
		)
			return;
		const discarded = await operation(
			'Discarding pending changes',
			async () => {
				await state.api.operation('host.deployment.discard');
				await refresh();
				return true;
			},
			'Pending changes discarded. Deployment resources are unchanged.'
		);
		if (discarded) await loadDeploymentSettings({ quiet: true });
	});
	for (const app of ['opencode', 'mcp']) {
		const section = app === 'opencode' ? 'assistant' : 'gateway';
		byId(`${app}-network-form`).addEventListener('submit', async (event) => {
			event.preventDefault();
			if (state.operationInFlight || !state.currentConfig) return;
			const bindAddress = byId(`${section}-bind`).value.trim();
			const port = Number(byId(`${section}-port`).value);
			const otherPort = state.currentConfig[app === 'opencode' ? 'gateway' : 'assistant'].port;
			if (port === otherPort) {
				notice('OpenCode and MCP must use different ports.', 'error', {
					persist: true,
					statusTarget: byId(`${app}-network-form`)
				});
				byId(`${section}-port`).focus();
				return;
			}
			const loopback = bindAddress === '::1' || bindAddress.startsWith('127.');
			if (
				app === 'opencode' &&
				!loopback &&
				!window.confirm(
					'Direct OpenCode access bypasses Guardian. Continue only on a trusted network with TLS.'
				)
			)
				return;
			const config = structuredClone(state.currentConfig);
			config[section] = { ...config[section], bindAddress, port };
			const title = app === 'opencode' ? 'OpenCode' : 'MCP';
			await saveConfigAndOfferRestart(
				config,
				`${app}-network-form`,
				`Saving ${title} network settings`,
				`${title} network settings saved.`
			);
		});
	}
}
