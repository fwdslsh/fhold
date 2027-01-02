// Placement is the only provider-specific part of the common installation wizard.
import { state } from './state.js';
import { byId, all, inlineValidation, message, notice, operation, setOptions, setText } from './ui.js';
import { refresh } from './snapshot.js';
import { targetKey } from './hosting.js';
import { openPortableRestore } from './backup.js';
import { commitSetupTask } from './instances.js';

function installStage(stage) {
	byId('install-form').dataset.stage = stage;
	byId('install-configure').hidden = stage !== 'configure';
	byId('install-review').hidden = stage !== 'review';
	byId('install-continuation').hidden = stage !== 'outcome';
	byId('install-actions').hidden = stage === 'outcome';
	byId('install-edit').hidden = stage !== 'review';
	setText('install-cancel', stage === 'outcome' ? 'Close setup' : 'Cancel');
	setText(
		'install',
		stage === 'review'
			? 'Install assistant'
			: state.installOptions?.kind === 'azure-container-apps'
				? 'Review installation'
				: 'Install assistant'
	);
}

function installationHost() {
	const connection = state.installConnection;
	return connection
		? `${connection.label}${connection.resourceGroup ? ` · ${connection.resourceGroup}` : connection.host ? ` · ${connection.host}` : ''}`
		: 'This computer';
}

function canRetryFailedStep(result) {
	return (
		result?.state === 'failed' &&
		['infrastructure', 'initialization', 'application'].includes(result.step) &&
		!!result.reference
	);
}

function selectedContinuation() {
	return state.installOptions?.continuations?.find(
		(item) => item.reference === byId('install-resume-reference').value
	);
}

function renderSavedRetry() {
	byId('install-retry-saved-step').hidden = !canRetryFailedStep(selectedContinuation());
}

function suggestCloudPlacement() {
	if (state.installOptions?.kind !== 'azure-container-apps') return;
	const name = byId('install-instance-name').value.trim() || 'personal-agent';
	const environment = byId('install-environment-name');
	const storage = byId('install-storage-name');
	const environmentName = `${name.slice(0, 55)}-env`;
	if (!environment.value || environment.value === environment.dataset.suggestedName)
		environment.value = environmentName;
	environment.dataset.suggestedName = environmentName;
	storage.dataset.suffix ||= crypto.randomUUID().replaceAll('-', '').slice(0, 8);
	const storageName = `fh${name.replace(/[^a-z0-9]/g, '').slice(0, 14)}${storage.dataset.suffix}`;
	if (!storage.value || storage.value === storage.dataset.suggestedName)
		storage.value = storageName;
	storage.dataset.suggestedName = storageName;
	renderInstallOptionSummaries();
}

export function renderInstallPlacement() {
	const options = state.installOptions;
	const cloud = options?.kind === 'azure-container-apps';
	for (const id of ['install-cloud-placement', 'install-cloud-advanced']) {
		byId(id).hidden = !cloud;
		for (const input of byId(id).querySelectorAll('input,select,textarea')) input.disabled = !cloud;
	}
	byId('install-advanced').hidden = cloud;
	showInstallOption();
	installStage('configure');
	byId('install-directory-placement').hidden = cloud;
	for (const input of byId('install-directory-placement').querySelectorAll('input,button'))
		input.disabled = cloud;
	byId('install-edition').disabled = cloud;
	byId('install-edition-field').hidden = cloud;
	byId('install-assistant-port').disabled = cloud || byId('install-automatic-ports').checked;
	byId('install-gateway-port').disabled = cloud || byId('install-automatic-ports').checked;
	byId('install-review').hidden = true;
	byId('install-continuation').hidden = true;
	byId('install-saved-continuations').hidden = true;
	byId('install-cloud-retry').hidden = !cloud;
	setText('install', cloud ? 'Review installation' : 'Install assistant');
	if (!cloud) return;
	setOptions(
		byId('install-environment'),
		[{ value: '', label: 'Create an environment' }, ...options.environments],
		''
	);
	setOptions(
		byId('install-storage'),
		[{ value: '', label: 'Create a storage account' }, ...options.storageAccounts],
		''
	);
	byId('install-region').value = options.location;
	byId('install-timezone').value = options.timezone;
	byId('install-image').value = options.image;
	byId('install-availability').value = 'always';
	byId('install-recovery').value = 'directory';
	byId('install-environment-name').value = '';
	byId('install-environment-name').required = true;
	byId('install-environment-name').closest('label')?.removeAttribute('hidden');
	byId('install-storage-name').value = '';
	byId('install-storage-name').required = true;
	byId('install-storage-name').closest('label')?.removeAttribute('hidden');
	byId('install-mounts').replaceChildren();
	byId('install-cloud-confirm').checked = false;
	suggestCloudPlacement();
	const continuations = options.continuations || [];
	byId('install-saved-continuations').hidden = !continuations.length;
	setOptions(
		byId('install-resume-reference'),
		continuations.map((item) => ({
			value: item.reference,
			label: `${item.ref.resourceId?.split('/').at(-1) || item.step} · ${item.state} · ${item.step}`
		}))
	);
	renderSavedRetry();
}

export function cloudInstallRequest() {
	const environment = byId('install-environment').value;
	const storage = byId('install-storage').value;
	const mounts = [...byId('install-mounts').querySelectorAll('[data-install-mount]')].map((row) => {
		const storageName = row.querySelector('[data-mount-storage]').value.trim();
		const mountPath = row.querySelector('[data-mount-path]').value.trim();
		if (!storageName || /\s/.test(storageName) || !mountPath.startsWith('/'))
			throw new Error('Each shared folder needs a storage name and an absolute mount path.');
		return { storageName, mountPath };
	});
	return {
		kind: 'azure-container-apps',
		name: byId('install-instance-name').value.trim(),
		location: byId('install-region').value.trim(),
		environment: {
			name: environment || byId('install-environment-name').value.trim(),
			create: !environment
		},
		storage: { name: storage || byId('install-storage-name').value.trim(), create: !storage },
		recovery: byId('install-recovery').value || 'directory',
		availability: byId('install-availability').value,
		timezone: byId('install-timezone').value.trim(),
		image: byId('install-image').value.trim(),
		...(byId('install-cpu').value ? { cpu: Number(byId('install-cpu').value) } : {}),
		...(byId('install-memory').value.trim() ? { memory: byId('install-memory').value.trim() } : {}),
		...(mounts.length ? { mounts } : {})
	};
}

function renderPreview(preview) {
	setText('install-review-host', installationHost());
	setText('install-review-name', byId('install-instance-name').value.trim());
	setText('install-review-summary', preview.summary);
	setText('install-review-image', preview.image);
	const list = byId('install-review-resources');
	list.replaceChildren();
	for (const resource of preview.resources) {
		const row = document.createElement('li');
		row.textContent = `${resource.action === 'create' ? 'Create' : 'Reuse'} ${resource.type}: ${resource.name}`;
		list.append(row);
	}
	setText('install-review-warnings', preview.warnings.join('\n'));
	byId('install-review-warnings').hidden = preview.warnings.length === 0;
	installStage('review');
	byId('install-review-title').focus();
}

async function openCompletedInstallation() {
	const result = state.installContinuation;
	if (result?.state !== 'completed' || state.operationInFlight) return;
	setText('install-continuation-detail', 'Opening the installed assistant…');
	const opened = await operation(
		'Opening assistant',
		async () => {
			try {
				await state.api.openInstance({ kind: 'hosted', ref: result.ref });
				return true;
			} catch (error) {
				setText('install-continuation-detail', `Could not open the assistant: ${message(error)}`);
				return false;
			}
		},
		'',
		{ quiet: true }
	);
	if (!opened) {
		byId('install-open-completed').focus();
		return;
	}
	state.installContinuation = null;
	state.awaitingSetupFinish = true;
	await refresh();
	if (!state.currentSnapshot) return;
	if (state.importContentAfterInstall) {
		state.importContentAfterInstall = false;
		await openPortableRestore();
		return;
	}
	notice('Connect your native agent and verify its AI service next.', 'success', { persist: true });
}

async function installationResult(result) {
	state.installContinuation = result;
	installStage('outcome');
	const completed = result.state === 'completed';
	const titles = {
		completed: 'Assistant installed',
		failed: 'Installation needs attention',
		unknown: 'Installation status unknown'
	};
	setText('install-continuation-title', titles[result.state] || 'Installation in progress');
	setText(
		'install-continuation-target',
		`${installationHost()} · ${result.ref?.resourceId?.split('/').at(-1) || byId('install-instance-name').value.trim()}`
	);
	byId('install-continuation-target').title = result.ref?.resourceId || '';
	const detail = completed ? '' : result.message || 'Azure is processing this installation.';
	setText(
		'install-continuation-detail',
		completed || result.reference
			? detail
			: `${detail} Check the selected host before submitting another installation.`
	);
	setText('install-continuation-reference', result.reference || '');
	byId('install-continuation-details').hidden = completed || !result.reference;
	byId('install-continue').hidden = completed || !result.reference;
	byId('install-open-completed').hidden = !completed;
	byId('install-retry-step').hidden = !canRetryFailedStep(result);
	notice('', 'success', { statusTarget: byId('install') });
	byId('install-continuation-title').focus();
	if (completed) await openCompletedInstallation();
}

export async function submitCloudInstall() {
	if (state.operationInFlight || state.installContinuation) return;
	let request;
	try {
		request = cloudInstallRequest();
	} catch (error) {
		notice(error.message, 'error', { persist: true });
		return;
	}
	const connectionId = state.installConnection.id;
	const optionsAtStart = state.installOptions;
	const stillSelected = () =>
		state.installConnection?.id === connectionId && state.installOptions === optionsAtStart;
	const signature = JSON.stringify({ connectionId, request });
	if (state.installPreview?.signature !== signature) {
		const preview = await operation(
			'Reviewing installation',
			() => state.api.provisioningPreview({ connectionId, request }),
			''
		);
		if (preview && stillSelected()) {
			state.installPreview = { signature, preview };
			renderPreview(preview);
		}
		return;
	}
	if (!byId('install-cloud-confirm').checked) {
		notice(
			'Confirm the reviewed resources and potential Azure charges before installing.',
			'error',
			{ persist: true }
		);
		byId('install-cloud-confirm').focus();
		return;
	}
	if (!commitSetupTask()) return;
	state.installContinuation = { state: 'unknown', step: 'submission' };
	const ref = state.installPreview.preview.ref;
	state.installPreview = null;
	const result = await operation(
		'Installing assistant. Closing Admin stops observation, not accepted Azure work',
		() => state.api.provisioningInstall({ connectionId, request, confirmed: true }),
		'Installation result received.'
	);
	if (!stillSelected()) return;
	if (result) await installationResult(result);
	else {
		// A rejected/disconnected IPC call cannot prove that submission never happened.
		const options = await state.api.provisioningOptions(connectionId).catch(() => undefined);
		if (!stillSelected()) return;
		const continuation =
			ref &&
			options?.continuations?.find(
				(item) =>
					targetKey({ kind: 'hosted', ref: item.ref }) === targetKey({ kind: 'hosted', ref })
			);
		await installationResult(
			continuation || {
				state: 'unknown',
				step: 'submission',
				message:
					'The installation response was lost. Reopen this host to inspect saved progress before another attempt.'
			}
		);
	}
}

// Each option row repeats the values its panel holds, so leaving a panel shows
// they were kept.
function renderInstallOptionSummaries() {
	const chosen = (id) =>
		[...byId(id).options].find((option) => option.value === byId(id).value)?.textContent || '';
	const value = (id) => byId(id).value.trim();
	const mounts = byId('install-mounts').children.length;
	const summaries = {
		backups: [
			byId('install-storage').value
				? chosen('install-storage')
				: value('install-storage-name') && `New storage account ${value('install-storage-name')}`,
			chosen('install-recovery')
		],
		mounts: [mounts ? `${mounts} shared ${mounts === 1 ? 'folder' : 'folders'}` : 'None'],
		runtime: [
			value('install-timezone'),
			value('install-cpu') && `${value('install-cpu')} CPU`,
			value('install-memory')
		]
	};
	for (const [name, parts] of Object.entries(summaries)) {
		const text = parts.filter(Boolean).join(' · ');
		if (text) setText(`install-option-summary-${name}`, text);
	}
}

function showInstallOption(name, focus = false) {
	for (const panel of all('[data-install-panel]'))
		panel.hidden = panel.dataset.installPanel !== name;
	byId('install-cloud-options').hidden = !!name;
	byId('install-options-back').hidden = !name;
	byId('install-resource-fields').hidden = !!name;
	if (!name && state.installOptions?.kind === 'azure-container-apps') renderInstallOptionSummaries();
	for (const id of [
		'install-host-field',
		'install-add-host',
		'install-name-field',
		'install-instance-name-help',
		'install-cloud-placement',
		'install-actions'
	]) {
		const element = byId(id);
		element.hidden =
			!!name ||
			(id === 'install-cloud-placement' && state.installOptions?.kind !== 'azure-container-apps');
	}
	if (focus && name) document.querySelector(`[data-install-panel="${name}"] h2`).focus();
}
function invalidatePreview() {
	if (state.installOptions?.kind !== 'azure-container-apps') return;
	state.installPreview = null;
	byId('install-cloud-confirm').checked = false;
	if (byId('install-form').dataset.stage !== 'configure') installStage('configure');
}
function addMount() {
	const row = document.createElement('div');
	row.className = 'install-mount-row form-stack';
	row.dataset.installMount = crypto.randomUUID();
	for (const [key, text, placeholder] of [
		['mountStorage', 'Environment storage name', 'project-files'],
		['mountPath', 'Mount path', '/work/project']
	]) {
		const label = document.createElement('label');
		label.className = 'field';
		const span = document.createElement('span');
		span.textContent = text;
		const input = document.createElement('input');
		input.id = `install-${row.dataset.installMount}-${key}`;
		input.dataset[key] = '';
		input.required = true;
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.placeholder = placeholder;
		input.pattern = key === 'mountPath' ? '/.*' : '\\S+';
		label.append(span, input);
		row.append(label);
	}
	const remove = document.createElement('button');
	remove.type = 'button';
	remove.className = 'secondary';
	remove.textContent = 'Remove folder';
	remove.addEventListener('click', () => {
		row.remove();
		invalidatePreview();
		byId('install-add-mount').focus();
	});
	row.append(remove);
	byId('install-mounts').append(row);
	invalidatePreview();
	row.querySelector('input').focus();
}

export function bindProvisioningEvents() {
	byId('install-edit').addEventListener('click', () => {
		invalidatePreview();
		byId('install-instance-name').focus();
	});
	byId('install-resume-reference').addEventListener('change', renderSavedRetry);
	byId('install-instance-name').addEventListener('input', suggestCloudPlacement);
	for (const [select, field] of [
		['install-environment', 'install-environment-name'],
		['install-storage', 'install-storage-name']
	]) {
		byId(select).addEventListener('change', () => {
			byId(field).disabled = !!byId(select).value;
			byId(field).required = !byId(select).value;
			byId(field).closest('label').hidden = !!byId(select).value;
		});
	}
	for (const button of all('[data-install-option]'))
		button.addEventListener('click', () => {
			invalidatePreview();
			notice('', 'success', { statusTarget: byId('install') });
			showInstallOption(button.dataset.installOption, true);
		});
	byId('install-options-back').addEventListener('click', () => {
		const name = all('[data-install-panel]').find((panel) => !panel.hidden)?.dataset.installPanel;
		showInstallOption();
		document.querySelector(`[data-install-option="${name}"]`)?.focus();
	});
	inlineValidation(byId('install-cloud-advanced'), byId('install-form'));
	byId('install-add-mount').addEventListener('click', addMount);
	byId('install-form').addEventListener('input', (event) => {
		if (event.target.id !== 'install-cloud-confirm') invalidatePreview();
	});
	byId('install-form').addEventListener(
		'invalid',
		(event) => {
			const firstInvalid = byId('install-form').querySelector(
				'input:invalid, select:invalid, textarea:invalid'
			);
			if (event.target !== firstInvalid) return;
			const panel = event.target.closest('[data-install-panel]');
			if (panel) showInstallOption(panel.dataset.installPanel);
		},
		true
	);
	byId('install-open-completed').addEventListener('click', () => void openCompletedInstallation());
	for (const [id, saved, retry] of [
		['install-continue', false, false],
		['install-resume-saved', true, false],
		['install-retry-step', false, true],
		['install-retry-saved-step', true, true]
	]) {
		byId(id).addEventListener('click', async () => {
			if (state.operationInFlight) return;
			const reference = saved
				? byId('install-resume-reference').value
				: state.installContinuation?.reference;
			const connectionId = state.installConnection?.id;
			const optionsAtStart = state.installOptions;
			if (retry && !canRetryFailedStep(saved ? selectedContinuation() : state.installContinuation))
				return;
			if (
				!reference ||
				!window.confirm(
					retry
						? 'Retry this failed installation step? This reapplies the original deployment or restarts its initialization job and may incur Azure charges. Inspect and correct the failure before retrying.'
						: 'Inspect and continue this installation? Azure may create the remaining reviewed resources. Failed steps will not be submitted again.'
				)
			)
				return;
			if (!commitSetupTask()) return;
			const result = await operation(
				retry ? 'Retrying the failed installation step' : 'Checking installation',
				() =>
					state.api.provisioningResume({
						connectionId,
						reference,
						confirmed: true,
						...(retry ? { retryFailedStep: true } : {})
					}),
				'Installation progress received.'
			);
			if (
				result &&
				state.installConnection?.id === connectionId &&
				state.installOptions === optionsAtStart
			)
				await installationResult(result);
		});
	}
}
