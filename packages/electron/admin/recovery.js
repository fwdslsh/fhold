import { chooseDirectory, renderCheckpointSummary } from './backup.js';
import { instanceCapability } from './instance-presentation.js';
import { openInstance } from './instances.js';
import { known } from './model.js';
import { openDetail } from './navigation.js';
import { offerRestart, requestStackAction } from './restart.js';
import { render } from './snapshot.js';
import { state } from './state.js';
import {
	all,
	byId,
	formDraft,
	message,
	notice,
	operation,
	setBusy,
	setFormClean,
	setTechnicalOutput
} from './ui.js';

const lists = {
	paths: 'paths',
	sqlite: 'sqlite',
	excludePaths: 'exclusions',
	externalMounts: 'external',
	recoverMounts: 'recover-mounts'
};
const id = (suffix) => `runtime-recovery-${suffix}`;
let observedStatus;
let restoredTarget;
let initializationPending;
let offlineRestore;
let initializedDestination;
const recoveryIdentity = (snapshot = state.currentSnapshot) =>
	JSON.stringify([
		snapshot?.identity?.ref,
		known(snapshot?.data?.recovery)?.settings || snapshot?.docker?.config?.recovery,
		known(snapshot?.data?.recovery)?.digest
	]);

async function inspectProtection(statusTarget = byId('backup-recovery')) {
	if (state.operationInFlight) return;
	const before = state.currentSnapshot;
	const recovery = known(before?.data?.recovery);
	const saved = recovery?.settings || before?.docker?.config?.recovery;
	if (saved?.enabled === false) return;
	const target = JSON.stringify(state.currentSnapshot?.identity?.ref);
	const result = await operation(
		'Checking backup protection',
		async () => {
			// Some hosted providers hydrate settings via an explicit inspection.
			// Known settings and running status do not need an operator container.
			if (!saved && instanceCapability('data.recovery.inspect').supported) {
				await state.api.operation('data.recovery.inspect');
				const snapshot = await state.api.snapshot();
				if (JSON.stringify(snapshot.identity.ref) !== target) return;
				render(snapshot);
			}
			if (
				instanceCapability('data.recovery.status').supported &&
				(
					known(state.currentSnapshot?.data?.recovery)?.settings ||
					state.currentSnapshot?.docker?.config?.recovery
				)?.enabled
			)
				return state.api.operation('data.recovery.status');
		},
		'',
		{ statusTarget }
	);
	if (result && target === JSON.stringify(state.currentSnapshot?.identity?.ref)) {
		observedStatus = {
			key: recoveryIdentity(),
			value: result,
			checked: new Date().toLocaleTimeString()
		};
		renderRecoveryStatus(result);
		updateRecoveryFields();
	}
}
const durations = {
	interval: { minimum: 1, maximum: 86400, label: 'Backup interval' },
	'max-unsaved': { minimum: 5, maximum: 604800, label: 'Backup warning threshold' },
	timeout: { minimum: 1, maximum: 3600, label: 'Operation timeout' }
};
function renderDuration(suffix, seconds) {
	// Never round an existing configuration to a convenient schedule.
	const unit = [86400, 3600, 60, 1].find((candidate) => seconds % candidate === 0) || 1;
	byId(id(`${suffix}-unit`)).value = String(unit);
	byId(id(suffix)).value = String(seconds / unit);
}
function durationInput(suffix) {
	const seconds = Number(byId(id(suffix)).value) * Number(byId(id(`${suffix}-unit`)).value);
	const { minimum, maximum, label } = durations[suffix];
	if (!Number.isSafeInteger(seconds) || seconds < minimum || seconds > maximum)
		throw new Error(
			`${label} must be a whole number of seconds between ${minimum} and ${maximum}.`
		);
	return seconds;
}
const lines = (suffix) =>
	byId(id(suffix))
		.value.split(/\r?\n/)
		.map((value) => value.trim())
		.filter(Boolean);

export function updateRecoveryFields() {
	for (const [suffix, { minimum, maximum }] of Object.entries(durations)) {
		const unit = Number(byId(id(`${suffix}-unit`)).value) || 1;
		byId(id(suffix)).min = String(minimum / unit);
		byId(id(suffix)).max = String(maximum / unit);
	}
	const recoveryOperation = (name) =>
		instanceCapability(`data.recovery.${name}`, state.currentSnapshot).supported;
	const enabled = byId(id('enabled')).checked;
	const blob = byId(id('storage')).value === 'blob';
	const identity = byId(id('auth')).value === 'managed-identity';
	byId(id('settings')).hidden = !enabled;
	byId(id('directory-field')).hidden = blob;
	byId(id('directory-help')).hidden = blob;
	byId(id('blob-field')).hidden = !blob;
	byId(id('blob-auth')).hidden = !blob;
	byId(id('client-id-field')).hidden = !identity;
	byId(id('credential-form')).hidden = !enabled || !blob || identity;
	const snapshot = state.currentSnapshot;
	const recovery = known(snapshot?.data?.recovery);
	const saved = (recovery?.settings || snapshot?.docker?.config?.recovery)?.enabled;
	byId('refresh-backup-health').hidden = saved === false ||
		(!recoveryOperation('status') && !recoveryOperation('inspect'));
	byId('backup-saved-summary').hidden = saved !== true;
	byId('backup-restore-current').hidden = saved === false;
	// Compose stop removes the project containers. An empty cloud inventory
	// does not establish that writers have stopped.
	const services = known(snapshot?.services);
	const stopped = Boolean(services && (services.length
		? services.every((service) => ['exited', 'dead', 'stopped'].includes(service.state?.toLowerCase()))
		: snapshot?.docker));

	const identityKey = recoveryIdentity(snapshot);
	if (!stopped || offlineRestore !== identityKey) offlineRestore = undefined;
	if (!stopped || initializedDestination !== identityKey) initializedDestination = undefined;
	for (const prefix of ['recovery', 'initialize']) {
		const supported = recoveryOperation(prefix === 'recovery' ? 'restore' : 'initialize');
		byId(`${prefix}-stop`).hidden =
			!saved || !supported || stopped || !instanceCapability('host.stop', snapshot).supported;
		byId(`${prefix}-start`).hidden =
			!saved || !supported || !stopped ||
			!instanceCapability('host.start', snapshot).supported;
		byId(`${prefix}-stop`).disabled = state.operationInFlight;
		byId(`${prefix}-start`).disabled = state.operationInFlight;
	}
	const publication =
		observedStatus?.key === recoveryIdentity(snapshot) && observedStatus.value.state === 'ready'
			? observedStatus.value.lastPublishedAt
			: null;
	const verifiedDestination = Boolean(
		publication && Number.isFinite(new Date(publication).getTime())
	);
	byId('prepare-backup-destination').hidden =
		!saved || !recoveryOperation('initialize') || verifiedDestination;
	byId('prepare-backup-help').hidden = byId('prepare-backup-destination').hidden;
	byId('prepare-backup-destination').disabled = state.operationInFlight;
	const editable = Boolean(known(state.currentSnapshot?.data?.recovery)?.digest);
	const canSave = recoveryOperation('save');
	byId('recovery-fields').hidden =
		!canSave && !recoveryOperation('inspect') && !recoveryOperation('status');
	byId(id('options')).disabled = !editable || !canSave;
	byId(id('form')).hidden =
		!canSave || (!recovery?.settings && !snapshot?.docker?.config?.recovery);
	const unavailable = byId('recovery-fields-unavailable');
	unavailable.hidden = editable && canSave;
	unavailable.textContent = !canSave
		? instanceCapability('data.recovery.save', snapshot).reason
		: recovery?.settings
			? 'Backup settings cannot be edited until current coverage is inspected.'
			: snapshot?.data?.recovery?.reason || 'Inspect saved coverage to load backup settings.';
	const directoryPicker = instanceCapability('docker.directory', snapshot).supported;
	byId('choose-recovery-directory').hidden = !directoryPicker;
	byId(id('directory')).placeholder = directoryPicker
		? '/path/on/assistant-host/private-backups'
		: '/recovery/instance-name';
	byId(id('directory-help')).textContent = directoryPicker
		? 'Private host directory outside this assistant’s home. Backups include credentials and conversations.'
		: 'Use an existing persistent mount inside the container. Includes credentials; this does not create or mount storage.';
	byId(id('credential-status')).textContent = !blob
		? 'Directory access uses the existing host or volume mount; no Blob credential is required.'
		: identity
			? 'Uses the deployment’s managed identity. No connection string is required; storage access is verified by the recovery worker.'
			: recovery?.credentialConfigured && recovery.settings.authentication === 'connection-string'
				? 'A private connection string is configured. Its value is not shown.'
				: 'No connection string configured. Add one below, or select a deployment identity.';
	byId('save-recovery-settings').disabled =
		!editable || state.operationInFlight || !canSave || !state.dirtyForms.has(id('form'));
	byId('save-recovery-credential').disabled =
		state.operationInFlight || !recoveryOperation('setCredential');
	byId('initialize-recovery').disabled =
		!saved || !stopped || state.operationInFlight || !recoveryOperation('initialize');
	byId('restore-runtime-recovery').disabled =
		!saved || !stopped || state.operationInFlight || !recoveryOperation('restore');
	byId('initialize-recovery').hidden = !saved || !stopped || Boolean(initializedDestination);
	byId('restore-runtime-recovery').hidden = !saved || !stopped || Boolean(offlineRestore);
	byId('recovery-start').textContent = offlineRestore ? 'Start this assistant' : 'Start normally';
	byId('initialize-start').textContent = initializedDestination
		? 'Start this assistant'
		: 'Resume existing backups';
	byId(id('offline-help')).hidden = !recoveryOperation('restore');
	byId('inspect-recovery').disabled = state.operationInFlight || !recoveryOperation('inspect');
	for (const [action, fields, availability] of [
		['restore', 'recovery-maintenance-fields', id('offline-availability')],
		['initialize', 'recovery-initialize-fields', 'initialize-availability']
	]) {
		const capability = instanceCapability(`data.recovery.${action}`, snapshot);
		byId(fields).hidden = !capability.supported;
		byId(availability).textContent = !capability.supported
			? capability.reason
			: !saved
				? 'Save and enable backup settings first.'
				: !stopped
					? 'Stop this assistant before continuing.'
					: action === 'restore' && offlineRestore
						? 'Restore complete. The assistant is still stopped.'
						: action === 'initialize' && initializedDestination
							? 'Destination ready. Start the assistant to create its first backup.'
							: '';
		byId(availability).hidden = !byId(availability).textContent;
	}
	updateCheckpointPackageActions();
}

export function renderRecovery(snapshot) {
	if (observedStatus?.key !== recoveryIdentity(snapshot)) observedStatus = undefined;
	if (initializationPending?.target !== JSON.stringify(snapshot.identity.ref))
		initializationPending = undefined;
	const recovery = known(snapshot.data?.recovery);
	byId(id('baseline')).value = recovery?.digest || '';
	const settings = recovery?.settings || snapshot.docker?.config?.recovery;
	if (!settings) {
		byId(id('enabled')).checked = false;
		byId(id('storage')).value = 'directory';
		byId(id('auth')).value = 'connection-string';
		for (const suffix of ['directory', 'blob', 'client-id', 'connection-string'])
			byId(id(suffix)).value = '';
		renderRecoveryStatus({
			state: 'not-ready',
			detail: snapshot.data?.recovery?.reason || 'Inspect saved coverage to load backup settings.'
		});
		updateRecoveryFields();
		return;
	}
	const editable = Boolean(recovery?.digest);
	byId(id('enabled')).checked = settings.enabled;
	byId(id('akm-capture')).checked = settings.akmIndexCapture === true;
	byId(id('akm-restore')).checked = settings.akmIndexRestore === true;
	byId(id('storage')).value = settings.destination.startsWith('azblob:') ? 'blob' : 'directory';
	byId(id('directory')).value = settings.destination.startsWith('file:')
		? decodeURIComponent(new URL(settings.destination).pathname)
		: '';
	byId(id('blob')).value = settings.destination.startsWith('azblob:') ? settings.destination : '';
	byId(id('auth')).value = settings.authentication;
	byId(id('client-id')).value = settings.clientId;
	byId(id('instance-id')).value = settings.instanceId;
	for (const [suffix, value] of [
		['interval', settings.intervalSeconds],
		['max-unsaved', settings.maxUnsavedSeconds],
		['timeout', settings.operationTimeoutSeconds]
	])
		renderDuration(suffix, value);
	for (const [key, suffix] of Object.entries(lists))
		byId(id(suffix)).value = (recovery?.selection[key] || []).join('\n');
	byId(id('auto-network')).checked = recovery?.selection.autoExcludeNetworkMounts === true;
	byId(id('policy-path')).textContent = recovery?.policyPath || 'config/recovery/include.json';
	renderRecoveryStatus(
		observedStatus?.value || {
			state: !settings.enabled ? 'disabled' : editable ? 'configured' : 'not-ready',
			failure: !settings.enabled ? undefined : editable
				? snapshot.data?.recovery?.state === 'unavailable'
					? snapshot.data.recovery.reason
					: undefined
				: snapshot.data?.recovery?.reason ||
					'Checkpoint settings are not available on this host.'
		}
	);
	updateRecoveryFields();
}

export function recoveryInput() {
	const previous = known(state.currentSnapshot.data?.recovery);
	const baselineDigest = byId(id('baseline')).value;
	if (!previous?.digest || !previous?.settings || !baselineDigest)
		throw new Error('Checkpoint settings are not available on this host.');
	const settings = { ...previous.settings, enabled: byId(id('enabled')).checked };
	const directory = byId(id('directory')).value.trim();
	settings.destination =
		byId(id('storage')).value === 'blob'
			? byId(id('blob')).value.trim()
			: directory
				? `file://${directory.split('/').map(encodeURIComponent).join('/')}`
				: '';
	settings.instanceId = byId(id('instance-id')).value.trim();
	settings.intervalSeconds = durationInput('interval');
	settings.maxUnsavedSeconds = durationInput('max-unsaved');
	settings.operationTimeoutSeconds = durationInput('timeout');
	settings.akmIndexCapture = byId(id('akm-capture')).checked;
	settings.akmIndexRestore = byId(id('akm-restore')).checked;
	settings.authentication = byId(id('auth')).value;
	settings.clientId = byId(id('client-id')).value.trim();
	const selection = Object.fromEntries(
		Object.entries(lists).map(([key, suffix]) => [key, lines(suffix)])
	);
	selection.autoExcludeNetworkMounts = byId(id('auto-network')).checked;
	const versioned =
		previous.selection.version === 1 ||
		selection.autoExcludeNetworkMounts ||
		['excludePaths', 'externalMounts', 'recoverMounts'].some((key) => selection[key].length);
	if (versioned) selection.version = 1;
	else
		for (const key of [
			'excludePaths',
			'externalMounts',
			'recoverMounts',
			'autoExcludeNetworkMounts'
		])
			delete selection[key];
	return { settings, selection, baselineDigest };
}

export function renderRecoveryStatus(status) {
	const panel = byId(id('status'));
	panel.replaceChildren();
	const title = document.createElement('strong');
	const detail = document.createElement('span');
	if (status.state === 'disabled') {
		title.textContent = 'Automatic backups are off.';
	} else if (status.state === 'ready' && (status.durable === false || status.lastAttemptFailed)) {
		title.textContent = 'Backups need attention.';
		detail.textContent =
			status.failure ||
			'The latest backup is overdue. Check the destination and Recent logs.';
	} else if (status.state === 'ready') {
		const published = status.lastPublishedAt ? new Date(status.lastPublishedAt) : null;
		title.textContent =
			published && Number.isFinite(published.getTime())
				? `Last successful backup: ${published.toLocaleString()}.`
				: 'Backup available; saved time not reported.';
	} else {
		title.textContent =
			status.state === 'stopped'
				? 'Assistant is stopped.'
				: status.state === 'not-ready'
					? 'Recovery needs attention.'
					: 'Backup status not checked.';
		detail.textContent =
			status.failure ||
			status.detail ||
			(status.state === 'stopped'
				? 'Start to resume existing backups. For a new destination, prepare it in Backup settings.'
				: status.state === 'not-ready'
					? 'Check the destination in Automatic backups and inspect Recent logs before retrying.'
					: 'Refresh to check for a completed backup.');
	}
	panel.append(title);
	if (detail.textContent) panel.append(detail);
	if (observedStatus?.value === status) {
		const checked = document.createElement('small');
		checked.textContent = `Checked at ${observedStatus.checked}.`;
		panel.append(checked);
	}
	panel.className = `inline-status ${status.state === 'ready' && status.durable !== false && !status.lastAttemptFailed ? 'success' : status.failure ? 'error' : 'neutral'}`;
	const summary = byId('backup-health');
	if (status.state === 'disabled') summary.textContent = 'Off';
	else summary.replaceChildren(...[...panel.childNodes].map((node) => node.cloneNode(true)));
	summary.className = panel.className;
	byId('system-backup-summary').textContent = title.textContent;
	const saved =
		known(state.currentSnapshot?.data?.recovery)?.settings ||
		state.currentSnapshot?.docker?.config?.recovery;
	const duration = (seconds) => {
		for (const [divisor, unit] of [
			[86400, 'day'],
			[3600, 'hour'],
			[60, 'minute'],
			[1, 'second']
		]) {
			if (Number.isSafeInteger(seconds) && seconds > 0 && seconds % divisor === 0) {
				const count = seconds / divisor;
				return `${count} ${unit}${count === 1 ? '' : 's'}`;
			}
		}
		return 'an unreported interval';
	};
	byId('backup-schedule-summary').textContent = saved?.enabled
		? `Every ${duration(saved.intervalSeconds)} while the assistant runs`
		: saved
			? 'Automatic backups off'
			: 'Not reported';
	let destination = saved?.destination || 'Not reported';
	if (destination.startsWith('file:')) {
		try {
			destination = decodeURIComponent(new URL(destination).pathname);
		} catch {
			/* Retain native value. */
		}
	}
	byId('backup-destination-summary').textContent = destination;
	byId('backup-primary-action').textContent = saved?.enabled
		? 'Backup settings'
		: 'Set up automatic backups';
}

export function bindRecoveryEvents() {
	bindCheckpointPackageEvents();
	for (const id of ['backup-primary-action', 'backup-secondary-action'])
		byId(id).addEventListener('click', (event) =>
			openDetail(event.currentTarget.dataset.backupTarget)
		);
	byId('backup-recovery').addEventListener('detail-open', (event) => {
		if (event.detail?.resetChildren !== false) void inspectProtection();
	});
	byId('runtime-recovery').addEventListener('detail-open', () =>
		void inspectProtection(byId('runtime-recovery'))
	);
	byId('refresh-backup-health').addEventListener('click', () => void inspectProtection());
	byId('prepare-backup-destination').addEventListener('click', () =>
		openDetail('recovery-initialize')
	);
	byId('cancel-recovery-edits').addEventListener('click', () => {
		if (state.operationInFlight || !state.dirtyForms.has(id('form'))) return;
		setFormClean(id('form'));
		render(state.currentSnapshot);
		notice('Backup edits discarded.', 'success', { statusTarget: byId(id('form')) });
	});
	for (const prefix of ['recovery', 'initialize'])
		for (const action of ['stop', 'start'])
			byId(`${prefix}-${action}`).addEventListener('click', async () => {
				if (
					await requestStackAction(
						`host.${action}`,
						byId(`${prefix}-${action === 'stop' ? 'lifecycle' : 'finish'}`)
					)
				)
					await inspectProtection();
			});
	for (const suffix of Object.keys(durations))
		byId(id(`${suffix}-unit`)).addEventListener('change', updateRecoveryFields);
	for (const suffix of ['enabled', 'storage', 'auth'])
		byId(id(suffix)).addEventListener('change', updateRecoveryFields);
	byId('choose-recovery-directory').addEventListener('click', () => {
		if (instanceCapability('docker.directory').supported)
			void chooseDirectory('recovery', id('directory'));
	});
	byId(id('form')).addEventListener('submit', async (event) => {
		event.preventDefault();
		if (!instanceCapability('data.recovery.save').supported) return;
		const previous =
			known(state.currentSnapshot.data?.recovery)?.settings ||
			state.currentSnapshot.docker?.config?.recovery;
		if (!previous) throw new Error('Recovery settings are not available for this assistant.');
		const submitted = JSON.stringify(formDraft(byId(id('form'))));
		const saved = await operation(
			'Saving backup settings',
			async () => {
				await state.api.operation('data.recovery.save', recoveryInput());
				let result;
				try {
					result = await state.api.snapshot();
				} catch (error) {
					throw new Error(
						`Backup settings were saved, but current settings could not be refreshed: ${message(error)}`
					);
				}
				if (JSON.stringify(formDraft(byId(id('form')))) === submitted) setFormClean(id('form'));
				render(result);
				return result;
			},
			'Backup settings saved. Existing backups and containers were not changed.'
		);
		if (saved) {
			const next = known(saved.data?.recovery)?.settings || saved.docker?.config?.recovery;
			if (!next) {
				updateRecoveryFields();
				return;
			}
			const newNamespace =
				next.enabled &&
				(!previous.enabled ||
					previous.destination !== next.destination ||
					previous.instanceId !== next.instanceId);
			if (newNamespace) {
				initializationPending = { target: JSON.stringify(saved.identity.ref) };
				renderRecoveryStatus({
					state: 'configured',
					detail:
						'Backup destination selected. If it is new and unused, choose Prepare backup destination. If it already holds this assistant’s backups, start the assistant to resume them; do not initialize it again.'
				});
				if (
					next.destination.startsWith('azblob:') &&
					next.authentication === 'connection-string' &&
					!known(saved.data?.recovery)?.credentialConfigured
				) {
					notice(
						'Backup destination saved. Add its storage credential below before initializing or starting.',
						'success',
						{ statusTarget: byId(id('credential-form')) }
					);
					byId(id('connection-string')).focus();
				} else if (!state.dirtyForms.has(id('form'))) openDetail('recovery-initialize');
			} else await offerRestart(saved);
		}
		updateRecoveryFields();
	});
	byId(id('credential-form')).addEventListener('submit', async (event) => {
		event.preventDefault();
		if (!instanceCapability('data.recovery.setCredential').supported) return;
		const secret = byId(id('connection-string'));
		const connectionString = secret.value;
		secret.value = '';
		const saved = await operation(
			'Saving private storage credential',
			async () => {
				await state.api.operation('data.recovery.setCredential', { connectionString });
				try {
					return await state.api.snapshot();
				} catch (error) {
					throw new Error(
						`Storage credential was saved, but current settings could not be refreshed: ${message(error)}`
					);
				}
			},
			'Private storage credential saved.'
		);
		if (saved) {
			render(saved);
			if (initializationPending) openDetail('recovery-initialize');
			else await offerRestart(saved);
		}
		updateRecoveryFields();
	});
	for (const [control, operationKey, action] of [
		['inspect-recovery', 'data.recovery.inspect', 'inspect'],
		['initialize-recovery', 'data.recovery.initialize', 'init'],
		['restore-runtime-recovery', 'data.recovery.restore', 'restore']
	]) {
		byId(control).addEventListener('click', async () => {
			if (state.operationInFlight || !instanceCapability(operationKey).supported) return;
			const discardDraft = action === 'inspect' && state.dirtyForms.has(id('form'));
			const beforeInspect =
				action === 'inspect' ? JSON.stringify(formDraft(byId(id('form')))) : null;
			if (
				discardDraft &&
				!window.confirm('Discard unsaved backup settings and reload saved coverage?')
			)
				return;
			let inspectedSnapshot;
			let inspectedStatus;
			let confirmed = false;
			if (action === 'init' || action === 'restore') {
				setBusy(true);
				try {
					confirmed = await state.api.confirmRestart(`recovery-${action}`);
				} catch (error) {
					notice(message(error), 'error', { persist: true });
				} finally {
					setBusy(false);
					updateRecoveryFields();
				}
				if (!confirmed) return;
			}
			const result = await operation(
				action === 'inspect'
					? 'Refreshing backup status'
					: action === 'init'
						? 'Initializing new recovery destination'
						: 'Restoring missing data',
				async () => {
					const value = await state.api.operation(operationKey, undefined, { confirmed });
					if (action === 'inspect') {
						inspectedSnapshot = await state.api.snapshot();
						if (
							instanceCapability('data.recovery.status', inspectedSnapshot).supported &&
							(
								known(inspectedSnapshot.data?.recovery)?.settings ||
								inspectedSnapshot.docker?.config?.recovery
							)?.enabled
						)
							inspectedStatus = await state.api.operation('data.recovery.status');
					}
					return value;
				},
				action === 'init'
					? 'New destination initialized. Start the assistant to create its first backup.'
					: action === 'restore'
						? 'Restore complete. The assistant is still stopped.'
						: 'Recovery check complete.',
				{ statusTarget: byId(control) }
			);
			if (result === undefined) return;
			if (action === 'init') initializedDestination = recoveryIdentity();
			if (action === 'restore') offlineRestore = recoveryIdentity();
			if (action === 'inspect') {
				if (discardDraft && JSON.stringify(formDraft(byId(id('form')))) === beforeInspect)
					setFormClean(id('form'));
				render(inspectedSnapshot);
			}
			setTechnicalOutput(
				action === 'init'
					? 'recovery-initialize-details'
					: action === 'restore'
						? 'recovery-maintenance-details'
						: id('details'),
				typeof result === 'string' ? result : JSON.stringify(result, null, 2)
			);
			if (inspectedStatus) {
				observedStatus = {
					key: recoveryIdentity(),
					value: inspectedStatus,
					checked: new Date().toLocaleTimeString()
				};
				renderRecoveryStatus(inspectedStatus);
			}
			updateRecoveryFields();
			if (action === 'restore' && byId('recovery-start').checkVisibility?.())
				byId('recovery-start').focus();
			if (action === 'init' && byId('initialize-start').checkVisibility?.())
				byId('initialize-start').focus();
		});
	}
}

function checkpointRequest() {
	return {
		directory: byId('checkpoint-source').value.trim(),
		destinationHome: byId('checkpoint-home').value.trim(),
		backupDirectory: byId('checkpoint-backups').value.trim()
	};
}
function updateCheckpointPackageActions() {
	const target = JSON.stringify(state.currentSnapshot?.identity?.ref);
	if (state.checkpointPackageTarget !== target) {
		restoredTarget = undefined;
		state.checkpointPackageTarget = target;
		state.checkpointPackagePreview = null;
		for (const name of ['export-directory', 'source', 'home', 'backups'])
			byId(`checkpoint-${name}`).value = '';
		setTechnicalOutput('checkpoint-package-result');
		setTechnicalOutput('checkpoint-export-result');
		renderCheckpointSummary('checkpoint-package-summary', null);
		renderCheckpointSummary('checkpoint-export-summary', null);
	}
	const supported = instanceCapability('data.recovery.package').supported;
	byId('checkpoint-destinations').hidden = !state.checkpointPackagePreview;
	for (const field of ['home', 'backups'])
		byId(`checkpoint-${field}`).disabled = !state.checkpointPackagePreview;
	byId('open-restored-checkpoint').hidden = !restoredTarget;
	byId('export-checkpoint').disabled = !supported || state.operationInFlight;
	byId('preview-checkpoint').disabled = !supported || state.operationInFlight;
	byId('import-checkpoint').disabled =
		!supported ||
		state.operationInFlight ||
		!state.checkpointPackagePreview ||
		state.checkpointPackagePreview.source !== checkpointRequest().directory;
}
function bindCheckpointPackageEvents() {
	byId('open-restored-checkpoint').addEventListener('click', () => {
		if (restoredTarget) void openInstance(restoredTarget);
	});
	for (const [button, purpose, input] of [
		['choose-checkpoint-export', 'recovery', 'checkpoint-export-directory'],
		['choose-checkpoint-source', 'recovery', 'checkpoint-source'],
		['choose-checkpoint-home', 'new-instance', 'checkpoint-home'],
		['choose-checkpoint-backups', 'recovery', 'checkpoint-backups']
	])
		byId(button).addEventListener('click', () => void chooseDirectory(purpose, input));
	for (const name of ['source'])
		byId(`checkpoint-${name}`).addEventListener('input', () => {
			restoredTarget = undefined;
			state.checkpointPackagePreview = null;
			setTechnicalOutput('checkpoint-package-result');
			renderCheckpointSummary('checkpoint-package-summary', null);
			updateCheckpointPackageActions();
		});
	byId('checkpoint-export-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (!instanceCapability('data.recovery.package').supported) return;
		const result = await operation(
			'Exporting Assistant backup package',
			() =>
				state.api.operation('data.recovery.package', {
					operation: 'export',
					directory: byId('checkpoint-export-directory').value.trim()
				}),
			'Assistant backup package exported. Keep it private.'
		);
		if (result) {
			setTechnicalOutput('checkpoint-export-result', JSON.stringify(result, null, 2));
			state.checkpointPackagePreview = null;
			setTechnicalOutput('checkpoint-package-result');
			renderCheckpointSummary('checkpoint-package-summary', null);
			renderCheckpointSummary('checkpoint-export-summary', result, {
				directory: byId('checkpoint-export-directory').value.trim(),
				phase: 'exported'
			});
		}
		updateCheckpointPackageActions();
	});
	byId('preview-checkpoint').addEventListener('click', async () => {
		if (!instanceCapability('data.recovery.package').supported) return;
		if (!byId('checkpoint-source').reportValidity()) return;
		const input = checkpointRequest();
		restoredTarget = undefined;
		state.checkpointPackagePreview = null;
		setTechnicalOutput('checkpoint-package-result');
		renderCheckpointSummary('checkpoint-package-summary', null);
		const result = await operation(
			'Validating Assistant backup package',
			() =>
				state.api.operation('data.recovery.package', {
					operation: 'preview',
					directory: input.directory
				}),
			'Assistant backup package validated. Review its identity, private state and coverage before importing.'
		);
		if (result && input.directory === checkpointRequest().directory) {
			setTechnicalOutput('checkpoint-package-result', JSON.stringify(result, null, 2));
			state.checkpointPackagePreview = { digest: result.previewDigest, source: input.directory };
			renderCheckpointSummary('checkpoint-package-summary', result, input);
		} else if (result) {
			notice(
				'The destination choices changed. Review the backup again before importing.',
				'error',
				{ persist: true, statusTarget: byId('checkpoint-import-form') }
			);
		}
		updateCheckpointPackageActions();
	});
	byId('checkpoint-import-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		const preview = state.checkpointPackagePreview;
		if (
			!instanceCapability('data.recovery.package').supported ||
			!preview ||
			preview.source !== checkpointRequest().directory ||
			!byId('checkpoint-import-form').reportValidity()
		)
			return;
		const input = checkpointRequest();
		const signature = JSON.stringify(input);
		setBusy(true);
		let confirmed;
		try {
			confirmed = await state.api.confirmRestart('checkpoint-import');
		} catch (error) {
			notice(message(error), 'error', {
				persist: true,
				statusTarget: byId('checkpoint-import-form')
			});
		} finally {
			setBusy(false);
		}
		if (!confirmed) return;
		if (
			state.checkpointPackagePreview !== preview ||
			signature !== JSON.stringify(checkpointRequest())
		) {
			state.checkpointPackagePreview = null;
			renderCheckpointSummary('checkpoint-package-summary', null);
			updateCheckpointPackageActions();
			notice(
				'The destination choices changed. Review the backup again before importing.',
				'error',
				{ persist: true, statusTarget: byId('checkpoint-import-form') }
			);
			return;
		}
		const result = await operation(
			'Importing Assistant backup package',
			() =>
				state.api.operation(
					'data.recovery.package',
					{ operation: 'import', ...input, previewDigest: preview.digest },
					{ confirmed: true }
				),
			'Assistant restored into the new home. Open that folder to review settings and start it; original writers must remain stopped.',
			{ statusTarget: byId('checkpoint-import-form') }
		);
		if (result) {
			const ref = state.currentSnapshot.identity.ref;
			restoredTarget =
				ref.kind === 'local-docker'
					? { kind: 'local', homeDir: input.destinationHome }
					: ref.kind === 'ssh-docker'
						? { kind: 'hosted', ref: { ...ref, remoteHome: input.destinationHome } }
						: undefined;
			setTechnicalOutput('checkpoint-package-result', JSON.stringify(result, null, 2));
			state.checkpointPackagePreview = null;
			renderCheckpointSummary('checkpoint-package-summary', result, input);
		}
		updateCheckpointPackageActions();
	});
}
