import { chooseManagedDirectory } from './directories.js';
import { changeSetupHost, loadSetupHosts } from './hosting.js';
import { instanceCapability } from './instance-presentation.js';
import {
	beginSetupTask,
	checkInstallationReadiness,
	commitSetupTask,
	prepareSetupTarget,
	renderInstallationReadiness
} from './instances.js';
import { isRunning, known } from './model.js';
import { requestStackAction } from './restart.js';
import { loadProviders } from './providers.js';
import { refresh, render } from './snapshot.js';
import { state } from './state.js';
import { rememberNavigation } from './navigation.js';
import {
	all,
	byId,
	message,
	notice,
	operation,
	setBadge,
	setBusy,
	setSkipTarget,
	setTechnicalOutput,
	setText,
	showView
} from './ui.js';

let portableTarget;
const selectedTarget = (snapshot = state.currentSnapshot) =>
	JSON.stringify(snapshot?.identity?.ref);
const freshSetup = (snapshot) =>
	snapshot?.lifecycle?.state === 'known' && snapshot.lifecycle.value === 'setup-incomplete';

export function syncPortableRestore(snapshot = state.currentSnapshot) {
	const target = selectedTarget(snapshot);
	if (portableTarget !== target || !freshSetup(snapshot)) {
		portableTarget = target;
		byId('portable-restore-page').hidden = true;
		invalidateRestorePreview();
		for (const name of ['auth', 'env', 'maps']) byId(`restore-${name}`).checked = false;
		byId('restore-source').value = '';
		byId('restore-preservation').replaceChildren();
		byId('restore-summary').hidden = true;
		byId('restore-warnings').hidden = true;
		byId('data-result').value = '';
	}
	byId('begin-portable-restore').disabled =
		!freshSetup(snapshot) || !instanceCapability('data.restoreData', snapshot).supported;
}

export async function openPortableRestore({ snapshot } = {}) {
	if (state.operationInFlight) return false;
	try {
		if (!snapshot) {
			const current = state.currentSnapshot;
			const target = selectedTarget();
			const view = state.currentView;
			const welcomeHidden = byId('instance-welcome').hidden;
			const settingsHidden = byId('admin-settings').hidden;
			snapshot = await state.api.snapshot();
			if (
				state.operationInFlight ||
				current !== state.currentSnapshot ||
				view !== state.currentView ||
				welcomeHidden !== byId('instance-welcome').hidden ||
				settingsHidden !== byId('admin-settings').hidden ||
				target !== selectedTarget() ||
				target !== selectedTarget(snapshot)
			)
				return false;
			render(snapshot);
		}
		if (snapshot !== state.currentSnapshot || !freshSetup(snapshot))
			throw new Error(
				'Create or select a fresh assistant before finishing setup to import selected content.'
			);
		const capability = instanceCapability('data.restoreData', snapshot);
		if (!capability.supported) throw new Error(capability.reason);
		syncPortableRestore(snapshot);
		byId('instance-welcome').hidden = true;
		byId('instance-import-section').hidden = true;
		byId('app-shell').hidden = false;
		showView('provider');
		byId('portable-restore-page').hidden = false;
		setSkipTarget('portable-restore-page');
		byId('portable-restore-title').focus();
		return true;
	} catch (error) {
		notice(message(error), 'error', {
			persist: true,
			statusTarget: byId('begin-portable-restore')
		});
		return false;
	}
}

export function restoreInput(apply) {
	return {
		sourceHome: byId('restore-source').value.trim(),
		apply,
		...(apply ? { acknowledgeUnrestored: byId('restore-acknowledge').checked } : {}),
		...(apply && state.restorePreviewDigest ? { previewDigest: state.restorePreviewDigest } : {}),
		includeProviderAuth: byId('restore-auth').checked,
		includeUserEnv: byId('restore-env').checked,
		includePortalMaps: byId('restore-maps').checked,
		includeOAuth: byId('restore-maps').checked
	};
}

export function restoreSignature() {
	return JSON.stringify({ target: selectedTarget(), ...restoreInput(false) });
}

export function invalidateRestorePreview({ keepReview = false } = {}) {
	state.restorePreviewSignature = null;
	state.restorePreviewDigest = null;
	byId('apply-restore').disabled = true;
	byId('restore-acknowledge').checked = false;
	if (!keepReview) {
		byId('restore-choices').hidden = false;
		byId('restore-review').hidden = true;
	}
}

export function renderRestorePlan(result, applied) {
	byId('data-result').value = JSON.stringify(result, null, 2);
	const summary = byId('restore-summary');
	summary.hidden = false;
	byId('restore-choices').hidden = true;
	byId('restore-review').hidden = false;
	summary.replaceChildren();
	const title = document.createElement('strong');
	const detail = document.createElement('span');
	if (applied) {
		title.textContent = 'Imported portable files verified.';
		detail.textContent = `${result.copyCount} items copied. This does not restore native conversations, remote sign-ins or other unselected state. Tasks remain inactive.`;
		summary.className = 'inline-status success';
	} else if (result.conflicts > 0) {
		title.textContent = `Import preview found ${result.conflicts} conflict${result.conflicts === 1 ? '' : 's'}.`;
		detail.textContent = 'Choose a fresh destination or resolve the conflicts before applying.';
		summary.className = 'inline-status error';
	} else {
		title.textContent = `${result.copyCount} item${result.copyCount === 1 ? '' : 's'} ready to import.`;
		detail.textContent = result.warnings.length
			? `${result.warnings.length} warning${result.warnings.length === 1 ? ' needs' : 's need'} review.`
			: 'No conflicts or warnings were found.';
		summary.className = 'inline-status success';
	}
	summary.append(title, detail);
	// The warnings counted above are listed here, not only in the technical details.
	const warnings = byId('restore-warnings');
	warnings.replaceChildren();
	warnings.hidden = applied || !result.warnings?.length;
	if (!warnings.hidden) {
		const heading = document.createElement('h3');
		heading.textContent = 'Warnings to review';
		const list = document.createElement('ul');
		for (const warning of result.warnings) {
			const item = document.createElement('li');
			item.textContent = warning;
			list.append(item);
		}
		warnings.append(heading, list);
	}
	const inventory = byId('restore-preservation');
	inventory.replaceChildren();
	for (const item of result.preservation) {
		const row = document.createElement('details');
		row.className = 'disclosure preservation-row';
		const heading = document.createElement('summary');
		const name = document.createElement('span');
		name.textContent = item.category;
		const badge = document.createElement('span');
		setBadge(
			badge,
			item.disposition === 'selected'
				? 'Selected'
				: item.disposition === 'review-required'
					? 'Separate recovery'
					: 'Not included',
			item.disposition === 'selected' ? 'success' : 'neutral'
		);
		heading.append(name, badge);
		const note = document.createElement('p');
		note.className = 'help-text';
		note.textContent = item.note;
		row.append(heading, note);
		inventory.append(row);
	}
	byId('restore-acknowledge-row').hidden = !result.reviewRequired || applied;
}

export async function chooseDirectory(purpose, inputId) {
	if (state.operationInFlight) return;
	setBusy(true);
	try {
		const selected = await chooseManagedDirectory(purpose);
		if (!selected) return;
		byId(inputId).value = selected;
		byId(inputId).dispatchEvent(new Event('input', { bubbles: true }));
		byId(inputId).focus();
	} catch (error) {
		notice(message(error), 'error', { persist: true });
	} finally {
		setBusy(false);
	}
}

function fullExportBlocked(snapshot = state.currentSnapshot) {
	return known(snapshot?.services)?.some((service) =>
		typeof service.state === 'string' && (isRunning(service) ||
			['paused', 'restarting', 'created', 'removing'].includes(service.state.toLowerCase()))
	) ?? false;
}

export function updateBackupScope(snapshot = state.currentSnapshot) {
	const full = byId('backup-scope').value === 'instance';
	const blocked = full && fullExportBlocked(snapshot);
	const canStop = instanceCapability('host.stop', snapshot).supported;
	byId('backup-scope-help').textContent = full
		? 'Conversations, credentials, permissions, plugins and active task settings. All writers must remain stopped.'
		: 'Knowledge, workspace, selected settings and inactive task definitions. Conversations and remote sign-ins are not included.';
	byId('backup-sensitive-options').hidden = full;
	byId('backup-full-help').hidden = !full;
	byId('backup-stop-row').hidden = !blocked;
	byId('backup-stop-note').textContent = canStop
		? 'Stop this assistant before exporting.'
		: 'Stop this assistant on its host before exporting.';
	byId('backup-stop-assistant').hidden = !canStop;
	byId('export-backup').disabled = blocked || state.operationInFlight;
	byId('export-backup').textContent = full ? 'Export entire assistant' : 'Export selected content';
}

export function invalidateInstanceRestorePreview() {
	state.instanceRestorePreview = null;
	byId('apply-instance-restore').disabled = true;
	showInstanceImportStep(false);
}

function instanceRestoreChoices() {
	return {
		format: byId('instance-restore-format').value === 'checkpoint' ? 'checkpoint' : 'instance',
		sourceHome: byId('instance-restore-source').value.trim(),
		targetHome: byId('instance-restore-home').value.trim(),
		backupDirectory: byId('instance-restore-backups').value.trim()
	};
}

function updateInstanceRestoreFormat() {
	const checkpoint = instanceRestoreChoices().format === 'checkpoint';
	byId('instance-restore-backups-field').hidden = !checkpoint;
	byId('instance-restore-backups').required = checkpoint;
	byId('instance-restore-backups').disabled = !checkpoint;
	setText(
		'instance-restore-source-label',
		checkpoint
			? 'Source folder on the selected host'
			: 'Source folder on this computer'
	);
	setText(
		'instance-restore-source-help',
		checkpoint
			? 'Keep the original assistant and its writers stopped.'
			: 'Keep the original assistant stopped.'
	);
	setText(
		'instance-import-format-help',
		checkpoint
			? 'Includes the Assistant’s conversations, sign-ins and tasks. Host settings and other services are separate.'
			: 'Includes conversations, sign-ins, settings and active schedules.'
	);
	setText(
		'instance-restore-safety',
		checkpoint
			? 'The Assistant keeps its identity and private state. Host settings, Guardian/Portal state and external drives are not restored. The assistant stays stopped; review settings before starting. Keep the original writers stopped.'
			: 'The saved name, ports, sign-ins and active schedules are retained. The assistant stays stopped. Never run the original and restored copies together. External drives and backup storage need separate protection.'
	);
	invalidateInstanceRestorePreview();
}

/** Human review of the native package plan; technical output remains available separately. */
export function renderCheckpointSummary(id, result, destinations = {}) {
	const summary = byId(id);
	summary.replaceChildren();
	summary.hidden = !result;
	if (!result) return;
	const heading = document.createElement('h3');
	heading.textContent =
		destinations.phase === 'exported'
			? 'Assistant backup package exported'
			: result.restored
				? 'Assistant backup package imported'
				: 'Review Assistant backup package';
	const details = document.createElement('dl');
	details.className = 'detail-list compact';
	const date = new Date(result.createdAt);
	for (const [label, value] of [
		['Assistant', destinations.hideIdentity ? undefined : result.instanceId],
		[
			'Backup created',
			Number.isFinite(result.createdAt) && result.createdAt > 0 && Number.isFinite(date.getTime())
				? date.toLocaleString()
				: 'Not reported'
		],
		[
			'Package size',
			Number.isFinite(result.totalBytes)
				? `${(result.totalBytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB · ${result.files?.toLocaleString() ?? 'Unknown'} files`
				: 'Not reported'
		],
		['Package folder', destinations.directory],
		['Restore to', destinations.destinationHome || result.homeDir],
		['New backup directory', destinations.backupDirectory]
	]) {
		if (!value) continue;
		const row = document.createElement('div'),
			term = document.createElement('dt'),
			description = document.createElement('dd');
		term.textContent = label;
		description.textContent = value;
		row.append(term, description);
		details.append(row);
	}
	if (!destinations.hideIdentity) summary.append(heading);
	summary.append(details);
	for (const [label, values] of [
		['Warnings to review', result.warnings],
		['Included files and folders', result.selection?.paths],
		['Included databases', result.selection?.sqlite],
		['Excluded paths', result.selection?.excludePaths],
		['External mounts requiring separate protection', result.selection?.externalMounts],
		['Additional restored mounts', result.selection?.recoverMounts]
	]) {
		if (!values?.length) continue;
		const title = document.createElement('h4'),
			list = document.createElement('ul');
		title.textContent = label;
		for (const value of values) {
			const item = document.createElement('li');
			item.textContent = value;
			list.append(item);
		}
		summary.append(title, list);
	}
}

function showInstanceImportStep(reviewing) {
	byId('instance-import-progress').hidden = false;
	byId('instance-restore-form').hidden = reviewing;
	byId('import-choice-back').hidden = reviewing;
	byId('instance-import-choices').hidden = reviewing;
	byId('instance-import-review').hidden = !reviewing;
	byId('instance-restore-back').hidden = !reviewing;
	for (const [index, step] of all('#instance-import-progress li').entries()) {
		const complete = reviewing && index === 0;
		step.classList.toggle('complete', complete);
		step.setAttribute('aria-current', index === (reviewing ? 1 : 0) ? 'step' : 'false');
		step.querySelector('span').textContent = complete ? '✓' : String(index + 1);
	}
	renderInstallationReadiness(state.installationReadiness);
}

function showImportTaskChoice() {
	byId('import-task-choice').hidden = false;
	byId('instance-import-choices').hidden = true;
	byId('instance-import-review').hidden = true;
	byId('instance-import-progress').hidden = true;
	byId('instance-restore-back').hidden = true;
	byId('import-choice-back').hidden = true;
	for (const note of all('#instance-import-section [data-install-requirements]'))
		note.hidden = true;
	byId('import-recover-choice').focus();
}

export function renderInstanceRestorePlan(result) {
	byId('instance-restore-result').value = JSON.stringify(result, null, 2);
	setText('instance-restore-name', result.projectName);
	setText('instance-restore-review-source', result.sourceHome);
	setText('instance-restore-review-home', result.destinationHome);
	setText(
		'instance-restore-summary',
		`${result.copyCount.toLocaleString()} files, folders and links, including conversations, files, permissions and plugins.`
	);
	const warnings = byId('instance-restore-warnings');
	warnings.replaceChildren();
	for (const warning of result.warnings) {
		const item = document.createElement('li');
		item.textContent = warning;
		warnings.append(item);
	}
	warnings.hidden = result.warnings.length === 0;
}

export async function openInstanceImportTask() {
	if (!(await beginSetupTask())) return false;
	state.installConnection = undefined;
	state.installOptions = null;
	state.installationReadiness = undefined;
	updateInstanceRestoreFormat();
	byId('instance-welcome').hidden = true;
	byId('install-section').hidden = true;
	byId('app-shell').hidden = true;
	byId('instance-import-section').hidden = false;
	byId('instance-restore-home').placeholder = `${state.instancesDirectory}/restored-agent`;
	document.body.dataset.phase = 'instance_import';
	setSkipTarget('instance-import-section');
	notice('');
	showRestoreForm();
	rememberNavigation();
	return true;
}

function showRestoreForm() {
	byId('import-task-choice').hidden = true;
	showInstanceImportStep(false);
	byId('instance-restore-source').focus();
	void loadSetupHosts('instance-import-host');
	void checkInstallationReadiness();
}

export function bindInstanceRestoreEvents() {
	byId('begin-instance-import').addEventListener('click', () => openInstanceImportTask());
	byId('import-choice-back').addEventListener('click', showImportTaskChoice);
	byId('import-recover-choice').addEventListener('click', showRestoreForm);
	byId('instance-import-host').addEventListener('change', async () => {
		const fields = ['instance-restore-source', 'instance-restore-home', 'instance-restore-backups'];
		if (
			!(await changeSetupHost(
				'instance-import-host',
				true,
				fields.some((id) => !!byId(id).value)
			))
		)
			return;
		for (const id of fields) byId(id).value = '';
		invalidateInstanceRestorePreview();
		byId('instance-restore-home').placeholder = `${state.instancesDirectory}/restored-agent`;
		void checkInstallationReadiness();
	});
	byId('instance-restore-back').addEventListener('click', () => {
		if (state.operationInFlight) return;
		invalidateInstanceRestorePreview();
		notice('');
		byId('instance-restore-source').focus();
	});
	byId('choose-instance-restore-source').addEventListener(
		'click',
		() =>
			void chooseDirectory(
				instanceRestoreChoices().format === 'checkpoint' ? 'recovery' : 'restore',
				'instance-restore-source'
			)
	);
	byId('choose-instance-restore-home').addEventListener(
		'click',
		() => void chooseDirectory('new-instance', 'instance-restore-home')
	);
	byId('choose-instance-restore-backups').addEventListener(
		'click',
		() => void chooseDirectory('recovery', 'instance-restore-backups')
	);
	byId('instance-restore-format').addEventListener('change', updateInstanceRestoreFormat);
	for (const id of ['instance-restore-source', 'instance-restore-home', 'instance-restore-backups'])
		for (const event of ['input', 'change'])
			byId(id).addEventListener(event, invalidateInstanceRestorePreview);
	byId('instance-restore-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight || byId('instance-import-section').hidden) return;
		invalidateInstanceRestorePreview();
		if (!byId('instance-restore-form').reportValidity()) return;
		const choices = instanceRestoreChoices();
		const { sourceHome, targetHome } = choices;
		const checkpoint = choices.format === 'checkpoint';
		const result = await operation(
			checkpoint ? 'Previewing Assistant backup package' : 'Previewing entire-assistant export',
			async () => {
				await prepareSetupTarget(
					state.installConnection?.kind === 'ssh-docker'
						? {
								kind: 'hosted',
								ref: {
									kind: 'ssh-docker',
									connectionId: state.installConnection.id,
									remoteHome: targetHome
								}
							}
						: { kind: 'local', homeDir: targetHome }
				);
				return checkpoint
					? state.api.operation('data.recovery.package', {
							operation: 'preview',
							directory: sourceHome
						})
					: state.api.operation('data.restoreInstance', { sourceHome });
			},
			'Backup preview is ready. Review before importing.'
		);
		if (!result) return;
		if (JSON.stringify(choices) !== JSON.stringify(instanceRestoreChoices())) {
			notice('The folder choices changed. Review them again before importing.', 'error', {
				persist: true
			});
			return;
		}
		if (checkpoint) {
			byId('instance-restore-result').value = JSON.stringify(result, null, 2);
			setText('instance-restore-name', result.instanceId);
			setText('instance-restore-review-source', sourceHome);
			setText('instance-restore-review-home', targetHome);
			setText(
				'instance-restore-summary',
				'Review this Assistant backup package and its destination before importing.'
			);
			byId('instance-restore-warnings').hidden = true;
			renderCheckpointSummary('instance-checkpoint-summary', result, {
				hideIdentity: true,
				backupDirectory: choices.backupDirectory
			});
		} else {
			byId('instance-checkpoint-summary').hidden = true;
			renderInstanceRestorePlan(result);
		}
		state.instanceRestorePreview = {
			...choices,
			digest: checkpoint ? result.previewDigest : result.digest
		};
		setText('instance-restore-review-host', state.installConnection?.label || 'This computer');
		showInstanceImportStep(true);
		notice('');
		byId('instance-restore-review-title').focus();
	});
	byId('apply-instance-restore').addEventListener('click', async () => {
		if (
			state.operationInFlight ||
			byId('instance-import-review').hidden ||
			byId('instance-import-section').hidden
		)
			return;
		const preview = state.instanceRestorePreview;
		const choices = instanceRestoreChoices();
		const { sourceHome } = choices;
		if (
			!preview?.digest ||
			Object.entries(choices).some(([key, value]) => preview[key] !== value)
		) {
			invalidateInstanceRestorePreview();
			notice('Preview these backup and destination choices again before importing.', 'error', {
				persist: true
			});
			return;
		}
		let confirmed = false;
		setBusy(true);
		try {
			confirmed = await state.api.confirmRestart(
				choices.format === 'checkpoint' ? 'checkpoint-import' : 'instance-import'
			);
		} catch (error) {
			notice(message(error), 'error', { persist: true });
		} finally {
			setBusy(false);
		}
		if (!confirmed) return;
		// Recheck after the asynchronous native confirmation; edited choices need a fresh preview.
		if (
			state.instanceRestorePreview !== preview ||
			Object.entries(instanceRestoreChoices()).some(([key, value]) => preview[key] !== value)
		) {
			invalidateInstanceRestorePreview();
			notice('Import choices changed. Review them again before importing.', 'error', {
				persist: true
			});
			return;
		}
		if (!commitSetupTask()) return;
		const checkpoint = choices.format === 'checkpoint';
		const result = await operation(
			checkpoint ? 'Importing Assistant backup package' : 'Importing entire-assistant export',
			() =>
				checkpoint
					? state.api.operation(
							'data.recovery.package',
							{
								operation: 'import',
								directory: sourceHome,
								destinationHome: choices.targetHome,
								backupDirectory: choices.backupDirectory,
								previewDigest: preview.digest
							},
							{ confirmed: true }
						)
					: state.api.operation(
							'data.restoreInstance',
							{ sourceHome, apply: true, previewDigest: preview.digest },
							{ confirmed: true }
						),
			'Assistant imported. It stays stopped; review settings before starting.',
			{ statusTarget: byId('apply-instance-restore') }
		);
		if (!result) return;
		invalidateInstanceRestorePreview();
		await refresh();
		notice('Assistant imported. It stays stopped; review settings before starting.');
		byId('view-title').focus();
	});
}

export function bindBackupEvents() {
	updateBackupScope();
	bindInstanceRestoreEvents();
	byId('begin-portable-restore').addEventListener('click', () => void openPortableRestore());
	byId('portable-restore-back').addEventListener('click', () => {
		byId('portable-restore-page').hidden = true;
		setSkipTarget('main-content');
		byId('begin-portable-restore').focus();
	});
	byId('portable-restore-review-back').addEventListener('click', () => {
		invalidateRestorePreview();
		byId('restore-source').focus();
	});
	byId('backup-scope').addEventListener('change', () => updateBackupScope());
	byId('backup-stop-assistant').addEventListener('click', async () => {
		if (byId('backup-scope').value !== 'instance' || !fullExportBlocked()) return;
		const result = await requestStackAction('host.stop', byId('backup-stop-row'));
		updateBackupScope();
		if (result && !fullExportBlocked() && byId('backup-destination').checkVisibility?.())
			byId('backup-destination').focus();
	});
	byId('choose-backup-destination').addEventListener(
		'click',
		() => void chooseDirectory('backup', 'backup-destination')
	);

	byId('choose-restore-source').addEventListener(
		'click',
		() => void chooseDirectory('restore', 'restore-source')
	);

	byId('backup-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight || !instanceCapability('data.backup').supported) return;
		const destination = byId('backup-destination').value.trim();
		const full = byId('backup-scope').value === 'instance';
		if (full) {
			if (fullExportBlocked()) return;
			const target = selectedTarget();
			let confirmed;
			setBusy(true);
			try {
				confirmed = await state.api.confirmRestart('instance-export');
			} catch (error) {
				notice(message(error), 'error', { persist: true, statusTarget: byId('backup-form') });
			} finally {
				setBusy(false);
			}
			if (!confirmed) return;
			if (
				target !== selectedTarget() ||
				fullExportBlocked() ||
				byId('backup-scope').value !== 'instance' ||
				byId('backup-destination').value.trim() !== destination
			) {
				notice('Export choices changed. Review them and confirm again.', 'error', {
					persist: true,
					statusTarget: byId('backup-form')
				});
				return;
			}
		}
		const result = await operation(
			full ? 'Exporting entire assistant' : 'Exporting selected content',
			() =>
				state.api.operation(
					'data.backup',
					{
						destination,
						...(full
							? { full: true }
							: {
									includeProviderAuth: byId('backup-auth').checked,
									includeUserEnv: byId('backup-env').checked,
									includePortalMaps: byId('backup-maps').checked,
									includeOAuth: byId('backup-maps').checked
								})
					},
					{ confirmed: full }
				),
			full
				? 'Entire assistant exported, including conversations. Containers remain stopped.'
				: 'Export created. Native conversation history is not included.',
			{ statusTarget: byId('backup-form') }
		);
		if (!result) return;
		setTechnicalOutput('backup-result', JSON.stringify(result, null, 2));
		byId('backup-summary').className = 'inline-status success';
		byId('backup-summary').hidden = false;
		byId('backup-summary').replaceChildren();
		const title = document.createElement('strong');
		title.textContent = full
			? `${result.entryCount} entire-assistant items exported.`
			: `${result.files.length} portable file${result.files.length === 1 ? '' : 's'} exported.`;
		const detail = document.createElement('span');
		detail.textContent = full
			? `Saved privately to ${destination}. Conversations, sign-ins, keys and active task settings included. External drives and images need separate protection. Containers remain stopped.${result.warnings.length ? ` ${result.warnings.length} warnings need review.` : ''}`
			: `Saved to ${destination}. Native history, runtime artifacts and external sources are not included.${result.warnings.length ? ` ${result.warnings.length} warnings need review.` : ''}`;
		byId('backup-summary').append(title, detail);
		if (result.warnings.length) {
			const warnings = document.createElement('ul');
			for (const warning of result.warnings) {
				const item = document.createElement('li');
				item.textContent = warning;
				warnings.append(item);
			}
			byId('backup-summary').append(warnings);
			byId('backup-summary').className = 'inline-status warning';
		}
	});

	for (const eventName of ['input', 'change']) {
		byId('restore-form').addEventListener(eventName, (event) => {
			if (event.target.id === 'restore-acknowledge') {
				byId('apply-restore').disabled =
					!state.restorePreviewDigest || !byId('restore-acknowledge').checked;
				return;
			}
			invalidateRestorePreview();
		});
	}

	byId('preview-restore').addEventListener('click', async () => {
		const signature = restoreSignature();
		const result = await operation(
			'Previewing import',
			() => state.api.operation('data.restoreData', restoreInput(false)),
			// The review that replaces the form is the result; no second notice under it.
			''
		);
		if (!result) return;
		if (signature !== restoreSignature()) {
			invalidateRestorePreview();
			notice('Import choices changed. Review them again.', 'error', {
				persist: true,
				statusTarget: byId('restore-form')
			});
			return;
		}
		renderRestorePlan(result, false);
		state.restorePreviewSignature = signature;
		state.restorePreviewDigest = result.conflicts > 0 ? null : result.digest;
		byId('restore-acknowledge').checked = false;
		byId('apply-restore').disabled = result.conflicts > 0 || result.reviewRequired;
	});

	byId('apply-restore').addEventListener('click', async () => {
		const signature = restoreSignature();
		const input = restoreInput(true);
		if (state.restorePreviewSignature !== restoreSignature() || !state.restorePreviewDigest) {
			notice('Preview these restore choices again before applying them.', 'error', {
				persist: true
			});
			invalidateRestorePreview();
			return;
		}
		if (
			!window.confirm(
				'Copy the reviewed portable files? Native history and other unrestored data will not be copied.'
			)
		)
			return;
		if (state.restorePreviewSignature !== signature || signature !== restoreSignature()) {
			invalidateRestorePreview();
			notice('Import choices changed. Review them again.', 'error', {
				persist: true,
				statusTarget: byId('restore-form')
			});
			return;
		}
		const result = await operation(
			'Applying import',
			() => state.api.operation('data.restoreData', input),
			'Import applied. Your imported data is ready for review.'
		);
		if (result && signature === restoreSignature()) {
			renderRestorePlan(result, true);
			state.providersLoaded = false;
			await loadProviders(false);
			invalidateRestorePreview({ keepReview: true });
		}
	});
}
