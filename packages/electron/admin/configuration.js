import { instanceCapability } from './instance-presentation.js';
import { isRunning, known } from './model.js';
import { offerRestart } from './restart.js';
import { refresh, render } from './snapshot.js';
import { state } from './state.js';
import {
	byId,
	captureDirtyForms,
	formDraft,
	inlineValidation,
	notice,
	operation,
	restoreDirtyForms,
	setFormClean,
	setFormDirty,
	setOptions
} from './ui.js';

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
const editorKeys = {
	'keepalive-edit-form': keepaliveKeys,
	'deployment-edit-form': [],
	'scheduling-edit-form': ['FH_TIMEZONE', 'FH_SCHEDULER_ENABLED'],
	'workers-edit-form': ['FH_CLAUDE_REMOTE', 'FH_CODEX_REMOTE']
};

// Show native values without interpreting an unreported/custom value as a default.
function selectSetting(id, value) {
	const field = byId(id);
	if (field.options)
		field.replaceChildren(...[...field.options].filter((option) => !option.dataset.custom));
	if (value && field.options && ![...field.options].some((option) => option.value === value)) {
		const option = document.createElement('option');
		option.value = value;
		option.textContent = `${value} (custom)`;
		option.dataset.custom = 'true';
		field.append(option);
	}
	field.value = value ?? '';
}

// The index row and the page carry one title, known before the settings load.
export function renderImageSettingsTitle(hasAvailability) {
	const imageTitle = hasAvailability ? 'Images and availability' : 'Container images';
	byId('deployment-image-settings').dataset.title = imageTitle;
	byId('deployment-image-settings').querySelector('h2').textContent = imageTitle;
	const imageCard = document.querySelector('[data-detail-target="deployment-image-settings"]');
	if (imageCard) imageCard.querySelector('strong').textContent = imageTitle;
}

let timezoneNames;
// Accept only names the runtime's IANA data knows, in their exact spelling.
function validateTimezone() {
	const field = byId('deployment-timezone');
	const zone = field.value.trim();
	let valid = !zone || zone === state.deploymentSettings?.environment.FH_TIMEZONE;
	if (!valid && timezoneNames?.has(zone.toLowerCase()))
		valid = timezoneNames.get(zone.toLowerCase()) === zone;
	else if (!valid && /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
		try {
			new Intl.DateTimeFormat('en', { timeZone: zone });
			valid = true;
		} catch {
			valid = false;
		}
	}
	field.setCustomValidity(
		valid ? '' : 'Choose a timezone from the list, for example America/Chicago.'
	);
}

export async function loadDeploymentSettings({ quiet = false, statusTarget } = {}) {
	if (!instanceCapability('host.deployment.inspect').supported) return;
	const settings = await operation(
		'Reading deployment settings',
		() => state.api.operation('host.deployment.inspect'),
		'',
		{ quiet, statusTarget }
	);
	if (!settings) {
		// Nothing to show on these pages yet: offer the read again beside its error.
		if (!quiet && !state.deploymentSettings)
			for (const id of ['scheduling', 'workers']) byId(`${id}-retry-row`).hidden = false;
		if (quiet) {
			byId('keepalive-pending').hidden = false;
			byId('deployment-current').hidden = false;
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
	selectSetting(
		'deployment-keepalive-mode',
		pending.FH_KEEPALIVE_MODE === null
			? 'off'
			: (pending.FH_KEEPALIVE_MODE ?? settings.environment.FH_KEEPALIVE_MODE)
	);
	byId('deployment-keepalive-url').value = Object.hasOwn(pending, 'FH_KEEPALIVE_URL')
		? (pending.FH_KEEPALIVE_URL ?? '')
		: (settings.environment.FH_KEEPALIVE_URL ?? '');
	selectSetting(
		'deployment-keepalive-auth',
		pending.FH_KEEPALIVE_AUTH === null
			? 'none'
			: (pending.FH_KEEPALIVE_AUTH ?? settings.environment.FH_KEEPALIVE_AUTH)
	);
	for (const key of ['MODE', 'URL', 'AUTH']) {
		const field = byId(`deployment-keepalive-${key.toLowerCase()}`);
		field.disabled = Boolean(settings.unavailable?.[`FH_KEEPALIVE_${key}`]);
	}
	byId('deployment-keepalive-current').textContent =
		settings.unavailable?.FH_KEEPALIVE_MODE ||
		(settings.environment.FH_KEEPALIVE_MODE
			? `Deployment mode: ${settings.environment.FH_KEEPALIVE_MODE}.`
			: 'No mode reported. The current image defaults to Off; custom deployment overrides may apply.');
	byId('deployment-keepalive-current').hidden = false;
	const authNames = { opencode: 'OpenCode credentials', none: 'No built-in authentication' };
	byId('deployment-keepalive-auth-current').textContent =
		settings.unavailable?.FH_KEEPALIVE_AUTH ||
		`Saved: ${authNames[settings.environment.FH_KEEPALIVE_AUTH] || 'Not reported'}.`;
	byId('deployment-keepalive-auth-current').hidden = !settings.unavailable?.FH_KEEPALIVE_AUTH;
	const keepalivePending = keepaliveKeys.some((key) =>
		Object.hasOwn(settings.pending?.environment || {}, key)
	);
	byId('keepalive-pending').textContent = keepalivePending
		? 'Saved, not active. Starting or restarting from System → Services applies all saved settings.'
		: '';
	byId('keepalive-pending').hidden = !keepalivePending;
	byId('keepalive-pending').className = keepalivePending ? 'inline-status warning' : 'help-text';
	setOptions(
		byId('deployment-container'),
		settings.containers.map((item) => ({
			value: item.name,
			label: item.name
		})),
		settings.pending?.container
	);
	selectSetting('deployment-availability', settings.pending?.availability ?? settings.availability);
	const availabilityReason =
		settings.unavailable?.availability ||
		(!settings.availability ? 'Availability controls are not available for this assistant.' : '');
	byId('deployment-availability').disabled = Boolean(availabilityReason);
	byId('deployment-availability-field').hidden = Boolean(availabilityReason);
	renderImageSettingsTitle(!availabilityReason);
	const imageCard = document.querySelector('[data-detail-target="deployment-image-settings"]');
	if (imageCard) {
		imageCard.querySelector('span').textContent = availabilityReason
			? 'Choose the image used by each container.'
			: 'Choose container images and when this assistant runs.';
	}
	byId('deployment-availability-help').textContent = availabilityReason;
	byId('deployment-image').value =
		settings.pending?.image ||
		settings.containers.find((item) => item.name === byId('deployment-container').value)?.image ||
		'';
	byId('deployment-image-help').textContent =
		settings.imageHelp || 'Use a full image reference. Unrelated containers are unchanged.';
	byId('deployment-timezone').value = Object.hasOwn(pending, 'FH_TIMEZONE')
		? (pending.FH_TIMEZONE ?? '')
		: (settings.environment.FH_TIMEZONE ?? '');
	byId('deployment-timezone-remove').checked = pending.FH_TIMEZONE === null;
	byId('deployment-timezone-help').textContent = settings.unavailable?.FH_TIMEZONE || '';
	byId('deployment-timezone-help').hidden = !settings.unavailable?.FH_TIMEZONE;
	for (const [field, name] of [
		['schedule', 'FH_SCHEDULER_ENABLED'],
		['claude', 'FH_CLAUDE_REMOTE'],
		['codex', 'FH_CODEX_REMOTE']
	]) {
		selectSetting(
			`deployment-${field}`,
			pending[name] === null ? 'remove' : (pending[name] ?? settings.environment[name])
		);
		byId(`deployment-${field}`).disabled = Boolean(settings.unavailable?.[name]);
		byId(`deployment-${field}-current`).textContent =
			settings.unavailable?.[name] ||
			(settings.environment[name] === undefined
				? 'Current value not reported'
				: `Saved: ${settings.environment[name] === '1' ? 'enabled' : 'disabled'}`);
		byId(`deployment-${field}-current`).hidden = !settings.unavailable?.[name];
	}
	byId('deployment-current').textContent = settings.pending
		? 'Saved changes are not active yet.'
		: '';
	renderFhone();
	byId('deployment-current').hidden = !settings.pending;
	byId('discard-deployment').disabled =
		!settings.pending || !instanceCapability('host.deployment.discard').supported;
	byId('discard-deployment').hidden = byId('discard-deployment').disabled;
	for (const id of Object.keys(editorKeys)) byId(id).hidden = false;
	for (const id of ['scheduling', 'workers']) {
		if (document.activeElement === byId(`${id}-retry`))
			byId(`deployment-${id}`).querySelector('h2').focus();
		byId(`${id}-retry-row`).hidden = true;
	}
	byId('discard-keepalive').disabled =
		!keepalivePending || !instanceCapability('host.deployment.prepare').supported;
	byId('discard-keepalive').hidden = byId('discard-keepalive').disabled;
	restoreDirtyForms(drafts);
	for (const [formId, keys] of Object.entries(editorKeys)) {
		const form = byId(formId);
		let status = form.querySelector('[data-editor-pending]');
		if (!status) {
			status = document.createElement('p');
			status.dataset.editorPending = '';
			status.className = 'help-text';
			status.setAttribute('role', 'status');
			form.prepend(status);
		}
		const hasPending =
			keys.some((key) => Object.hasOwn(settings.pending?.environment || {}, key)) ||
			(formId === 'deployment-edit-form' &&
				(settings.pending?.image || settings.pending?.availability));
		status.hidden = !hasPending || formId === 'keepalive-edit-form';
		status.textContent = hasPending
			? 'Saved for this task; not applied to the running deployment.'
			: '';
	}
	renderDeploymentRemovals();
	renderKeepaliveHelp();
	validateTimezone();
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
		state.deploymentSettings?.environment.FH_KEEPALIVE_MODE;
	const descriptions = {
		off: 'Never sends heartbeats. This is the default. Work may stop if your host scales the assistant to zero.',
		confirmed:
			'Sends only while work is confirmed. Stops if activity tracking is lost, allowing scale-to-zero even if unobserved work is running.',
		aggressive:
			'Sends while busy or when activity tracking is lost. An observation outage can keep the assistant online and incurring charges.',
		always:
			'Sends continuously, even while idle. Can keep an on-demand assistant online and incurring charges.'
	};
	byId('deployment-keepalive-current').hidden =
		!state.deploymentSettings?.unavailable?.FH_KEEPALIVE_MODE &&
		mode === state.deploymentSettings?.environment.FH_KEEPALIVE_MODE &&
		!Object.hasOwn(state.deploymentSettings?.pending?.environment || {}, 'FH_KEEPALIVE_MODE');
	byId('deployment-keepalive-help').textContent =
		descriptions[mode] || 'Choose a supported mode to replace this unrecognized setting.';
	byId('keepalive-connection-fields').hidden = !mode || mode === 'off';
	byId('deployment-keepalive-url').required =
		Boolean(mode) && mode !== 'off' && !byId('deployment-keepalive-url').disabled;
}

export async function saveConfigAndOfferRestart(
	config,
	formId,
	progress,
	success,
	statusTarget = byId(formId)
) {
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
		{ statusTarget }
	);
	if (saved) await offerRestart(saved, statusTarget);
	return saved;
}

export function renderFhone() {
	const settings = state.deploymentSettings;
	const toggle = byId('fhone-enabled');
	const port = settings?.environment.FH_FHONE_PORT;
	const pending = settings?.pending?.environment?.FH_FHONE_PORT;
	const enabled = Number(pending ?? port) > 0;
	const running = known(state.currentSnapshot?.services)?.some(
		(service) => service.name === 'assistant' && isRunning(service)
	);
	toggle.checked = enabled;
	toggle.setAttribute('aria-checked', String(enabled));
	toggle.disabled = !port || !instanceCapability('host.deployment.prepare').supported ||
		!instanceCapability('apps.fhone.choosePort').supported;
	const pair = byId('fhone-pair');
	const apply = byId('fhone-apply');
	pair.hidden = !enabled || !!pending || !running || !instanceCapability('apps.fhone.pair').supported;
	apply.hidden = !pending || !instanceCapability('host.deployment.apply').supported;
	byId('fhone-actions').hidden = pair.hidden && apply.hidden;
	const status = byId('fhone-status');
	status.textContent = pending ? 'Saved for the next start or restart.'
		: enabled && !running ? 'Start the Assistant to pair a device.'
		: enabled ? `Local port ${port}` : '';
	status.hidden = !status.textContent;
	const dialog = byId('fhone-pairing');
	if (dialog.open && pair.hidden) dialog.close();
}

function bindFhone() {
	const page = byId('fhone-connection');
	const apply = () => offerRestart(undefined, page, { inlineApply: true });
	const toggle = byId('fhone-enabled');
	toggle.addEventListener('change', async () => {
		if (state.operationInFlight || toggle.disabled) return renderFhone();
		const enable = toggle.checked;
		const active = Number(state.deploymentSettings.environment.FH_FHONE_PORT) > 0;
		toggle.disabled = true;
		const saved = await operation('Saving voice gateway settings', async () => {
			const patch = { reset: { environment: ['FH_FHONE_PORT'] } };
			// Reverting a draft keeps the original port and all unrelated settings.
			if (enable !== active) {
				const port = enable ? await state.api.operation('apps.fhone.choosePort') : 'off';
				patch.environment = { FH_FHONE_PORT: String(port) };
			}
			return state.api.operation('host.deployment.prepare', patch);
		}, '', { statusTarget: page });
		if (!saved) return renderFhone();
		renderDeploymentSettings(saved);
		await refresh();
		if (saved.pending?.environment?.FH_FHONE_PORT) await apply();
	});
	byId('fhone-apply').addEventListener('click', apply);
	const dialog = byId('fhone-pairing');
	let expiry;
	dialog.addEventListener('close', () => {
		clearTimeout(expiry);
		byId('fhone-code').textContent = '';
		byId('fhone-url').textContent = '';
		byId('fhone-open').removeAttribute('href');
	});
	byId('fhone-pair').addEventListener('click', async () => {
		const result = await operation('Creating pairing code', () => state.api.operation('apps.fhone.pair'),
			'', { statusTarget: page });
		if (!result || !page.getClientRects().length || byId('fhone-pair').hidden) return;
		const { port, code, expires } = result;
		const url = `http://127.0.0.1:${port}/`;
		byId('fhone-url').textContent = url;
		byId('fhone-code').textContent = code;
		byId('fhone-open').href = `${url}#pair=${encodeURIComponent(code)}`;
		byId('fhone-expiry').textContent = `Expires at ${new Date(expires).toLocaleTimeString()}. Keep this code private.`;
		dialog.showModal();
		expiry = setTimeout(() => dialog.close(), expires - Date.now());
	});
}

export function bindConfigurationEvents() {
	bindFhone();
	for (const formId of [...Object.keys(editorKeys), 'assistant-edition-form']) {
		const form = byId(formId);
		const cancel = document.createElement('button');
		cancel.type = 'button';
		cancel.className = 'secondary';
		cancel.textContent = 'Cancel';
		form.querySelector('[type="submit"]').dataset.draftAction = '';
		cancel.addEventListener('click', () => {
			if (state.operationInFlight || !state.dirtyForms.has(formId)) return;
			setFormClean(formId);
			if (formId === 'assistant-edition-form') render(state.currentSnapshot);
			else if (state.deploymentSettings) renderDeploymentSettings(state.deploymentSettings);
			notice('Unsaved edits discarded. Saved settings are unchanged.', 'success', {
				statusTarget: form
			});
		});
		form.querySelector('.form-actions, .button-row').prepend(cancel);
		setFormDirty(formId, state.dirtyForms.has(formId));
	}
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
			'Edition saved. Running services have not changed.'
		);
	});
	byId('deployment-keepalive-mode').addEventListener('change', renderKeepaliveHelp);
	byId('deployment-timezone-remove').addEventListener('change', renderDeploymentRemovals);
	const zones = Intl.supportedValuesOf?.('timeZone') || [];
	timezoneNames = new Map(zones.map((zone) => [zone.toLowerCase(), zone]));
	byId('deployment-timezone-options').replaceChildren(
		...zones.map((zone) => {
			const option = document.createElement('option');
			option.value = zone;
			return option;
		})
	);
	byId('deployment-timezone').addEventListener('input', validateTimezone);
	inlineValidation(byId('scheduling-edit-form'));
	for (const id of ['scheduling', 'workers'])
		byId(`${id}-retry`).addEventListener(
			'click',
			() => void loadDeploymentSettings({ statusTarget: byId(`deployment-${id}`) })
		);
	byId('deployment-container').addEventListener('change', () => {
		const settings = state.deploymentSettings;
		if (!settings) return;
		byId('deployment-image').value =
			settings.pending?.image && settings.pending?.container === byId('deployment-container').value
				? settings.pending.image
				: settings.containers.find((item) => item.name === byId('deployment-container').value)
						?.image || '';
	});
	for (const id of [
		'deployment-image-settings',
		'deployment-scheduling',
		'deployment-workers',
		'fhone-connection',
		'keepalive-settings'
	])
		byId(id).addEventListener('detail-open', () => {
			if (!state.operationInFlight)
				void loadDeploymentSettings(
					['deployment-scheduling', 'deployment-workers', 'fhone-connection'].includes(id)
						? { statusTarget: byId(id) }
						: undefined
				);
		});
	byId('load-deployment-settings').addEventListener('click', () => void loadDeploymentSettings());
	byId('load-keepalive-settings').addEventListener('click', () => void loadDeploymentSettings());
	for (const formId of Object.keys(editorKeys))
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
			const deployment = formId === 'deployment-edit-form';
			const scheduling = formId === 'scheduling-edit-form';
			const ownedEnvironment = editorKeys[formId].filter(
				(key) => !state.deploymentSettings.unavailable?.[key]
			);
			const patch = {
				reset: {
					fields: deployment
						? ['image', ...(!byId('deployment-availability').disabled ? ['availability'] : [])]
						: [],
					environment: ownedEnvironment
				}
			};
			if (
				deployment &&
				!byId('deployment-availability').disabled &&
				byId('deployment-availability').value &&
				byId('deployment-availability').value !== state.deploymentSettings.availability
			)
				patch.availability = byId('deployment-availability').value;
			if (
				deployment &&
				byId('deployment-image').value.trim() &&
				byId('deployment-image').value.trim() !==
					state.deploymentSettings.containers.find(
						(item) => item.name === byId('deployment-container').value
					)?.image
			) {
				patch.image = byId('deployment-image').value.trim();
				patch.container = byId('deployment-container').value;
			}
			const environment = {};
			for (const key of keepalive ? ['MODE', 'AUTH'] : []) {
				const field = byId(`deployment-keepalive-${key.toLowerCase()}`);
				if (!field.disabled && field.value) {
					const name = `FH_KEEPALIVE_${key}`;
					if (
						state.deploymentSettings.pending?.environment?.[name] === null &&
						field.value === (key === 'MODE' ? 'off' : 'none')
					)
						environment[name] = null;
					else if (field.value !== state.deploymentSettings.environment[name])
						environment[name] = field.value;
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
				scheduling &&
				!byId('deployment-timezone').disabled &&
				byId('deployment-timezone').value.trim() &&
				byId('deployment-timezone').value.trim() !==
					state.deploymentSettings.environment.FH_TIMEZONE
			)
				environment.FH_TIMEZONE = byId('deployment-timezone').value.trim();
			if (
				scheduling &&
				!state.deploymentSettings.unavailable?.FH_TIMEZONE &&
				byId('deployment-timezone-remove').checked
			)
				environment.FH_TIMEZONE = null;
			for (const [field, name] of [
				['schedule', 'FH_SCHEDULER_ENABLED'],
				['claude', 'FH_CLAUDE_REMOTE'],
				['codex', 'FH_CODEX_REMOTE']
			]) {
				if (
					ownedEnvironment.includes(name) &&
					!byId(`deployment-${field}`).disabled &&
					byId(`deployment-${field}`).value !== '' &&
					byId(`deployment-${field}`).value !== state.deploymentSettings.environment[name]
				)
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
				'Discard saved keep-alive changes and unsaved edits in this editor? Other pending deployment changes are kept.'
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
			setFormClean('keepalive-edit-form');
			renderDeploymentSettings(saved);
			await refresh();
		}
	});
	byId('discard-deployment').addEventListener('click', async () => {
		if (state.operationInFlight || !instanceCapability('host.deployment.discard').supported) return;
		if (
			!window.confirm(
				'Discard the saved deployment draft and unsaved keep-alive, image, scheduling and worker edits? Assistant configuration and running resources are unchanged. If an earlier apply stopped the assistant, use Start to bring it back online.'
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
		if (discarded) {
			for (const formId of Object.keys(editorKeys)) setFormClean(formId);
			await loadDeploymentSettings({ quiet: true });
		}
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
