import { renderOverview } from './overview.js';
import { friendlyServiceName, isHealthy, isRunning, serviceImageDetails, serviceStatus } from './model.js';
import { refresh, render } from './snapshot.js';
import { state } from './state.js';
import { renderRestartStatus, requestStackAction } from './restart.js';
import { updateRecoveryFields } from './recovery.js';
import { renderConnectionStatus, updateGuardianGuide } from './connections.js';
import { checkInstallationReadiness, prepareInstallTarget, commitSetupTask } from './instances.js';
import {
	all,
	byId,
	notice,
	operation,
	setBadge,
	setBusy,
	message,
	setSkipTarget,
	setText,
	showView
} from './ui.js';
import { instanceCapability, instancePresentation } from './instance-presentation.js';
import { bindProvisioningEvents, submitCloudInstall } from './provisioning.js';
import { deploymentOutcomeNotice, renderImageSettingsTitle } from './configuration.js';
import { openPortableRestore, syncPortableRestore, updateBackupScope } from './backup.js';

export function renderPhase(lifecycle) {
	const setup = lifecycle === 'setup-incomplete' || state.awaitingSetupFinish;
	const ready = lifecycle === 'ready' || lifecycle === 'deployed';
	syncPortableRestore(state.currentSnapshot);
	byId('instance-welcome').hidden = true;
	byId('loading-state').hidden = true;
	byId('error-state').hidden = true;
	byId('install-section').hidden = lifecycle !== 'not-installed';
	byId('instance-import-section').hidden = true;
	byId('app-shell').hidden = lifecycle === 'not-installed';
	for (const element of all('.setup-only')) element.hidden = !setup;
	for (const element of all('.ready-only')) element.hidden = !ready || setup;
	const providerPanel = byId('provider-connection');
	const providerMount = byId(setup ? 'setup-provider-slot' : 'model-settings');
	if (providerPanel.parentElement !== providerMount) providerMount.append(providerPanel);
	document.body.dataset.phase = setup ? 'setup_incomplete' : ready ? 'ready' : lifecycle;
	const notifications = byId('notification-area');
	const alertLocation = byId(ready && !setup ? 'sidebar-alerts' : 'setup-alerts');
	if (notifications.parentElement !== alertLocation) alertLocation.append(notifications);
	setSkipTarget(lifecycle === 'not-installed' ? 'install-section' : 'main-content');
	if (setup) {
		showView('provider');
	} else if (ready) {
		showView(state.currentView === 'provider' ? 'overview' : state.currentView);
	}
}

// Only native update targets are actionable. Equal immutable versions need no
// update; mutable tags and missing observations cannot establish equality.
function runtimeUpdateTarget(snapshot) {
	if (!snapshot) return '';
	const view = instancePresentation(snapshot);
	const versioned = (reference) =>
		/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(reference);
	const services = view.services.filter(
		(service) => service.imageProvenance?.updateCandidate?.reference
	);
	const pending = services.filter((service) => {
		const target = service.imageProvenance.updateCandidate.reference;
		const observed = service.image
			? [service.image]
			: service.imageProvenance.observedReferences || [];
		return !(
			versioned(serviceImageDetails(target).value) &&
			observed.length > 0 &&
			observed.every((reference) => reference === target)
		);
	});
	return [
		...new Set(pending.map((service) => service.imageProvenance.updateCandidate.reference))
	].join(', ');
}

export function renderRuntimeControls(snapshot) {
	updateBackupScope(snapshot);
	const view = instancePresentation(snapshot);
	const assistant = view.services.find((service) => service.name === 'assistant');
	const running = Boolean(isRunning(assistant));
	const observed = snapshot.services?.state === 'known';
	const partiallyRunning = observed && !running && view.services.some(isRunning);
	setText('start-stack', partiallyRunning ? 'Start stopped services' : 'Start');
	setText('stop-stack', partiallyRunning ? 'Stop all' : 'Stop');
	setText(
		'system-services-summary',
		(snapshot.pendingChanges?.state === 'known' && snapshot.pendingChanges.value.pending
			? 'Saved changes to apply. '
			: '') +
			(observed
				? view.services.length
					? `${view.services.filter(isRunning).length} of ${view.services.length} services running.`
					: 'No services reported.'
				: view.serviceReason)
	);
	const stopped =
		observed &&
		view.services.every((service) => ['exited', 'stopped'].includes(service.state?.toLowerCase()));
	const reasons = [];
	for (const [action, operationKey] of [
		['start', 'host.start'],
		['restart', 'host.restart'],
		['stop', 'host.stop'],
		['update', 'host.deployment.update']
	]) {
		const capability = instanceCapability(operationKey, snapshot);
		const buttons = new Set([
			byId(`${action}-stack`),
			...all(action === 'update' ? '[data-update-instance]' : `[data-action="${operationKey}"]`)
		]);
		for (const button of buttons) {
			button.hidden =
				snapshot.operations?.[operationKey]?.support !== 'supported' ||
				(observed &&
					(action === 'start'
						? running
						: action === 'restart'
							? !running
							: action === 'stop'
								? stopped
								: false));
			button.disabled =
				state.operationInFlight ||
				!capability.supported ||
				(observed &&
					(action === 'start'
						? running
						: action === 'restart'
							? !running
							: action === 'stop'
								? view.services.length === 0
								: false));
			button.title = capability.supported
				? button.getAttribute('aria-label') || ''
				: capability.reason;
			if (!button.hidden && !capability.supported && action !== 'update' && capability.reason)
				reasons.push(capability.reason);
		}
	}
	byId('overview-start').hidden ||= !['exited', 'stopped'].includes(assistant?.state?.toLowerCase());
	setText('runtime-action-help', [...new Set(reasons)].join(' '));
	byId('runtime-action-help').hidden = reasons.length === 0;
	const update = instanceCapability('host.deployment.update', snapshot);
	const reference = runtimeUpdateTarget(snapshot);
	setText(
		'update-image-tag',
		[
			...new Set(
				reference
					.split(', ')
					.filter(Boolean)
					.map((image) => serviceImageDetails(image).value)
			)
		].join(', ')
	);
	byId('update-image-tag').title = reference;
	setText('overview-update-target', reference ? `Update to ${byId('update-image-tag').textContent}` : '');
	byId('overview-update-target').hidden = !reference;
	const showUpdate = !byId('update-stack').hidden && !!reference;
	const showRefresh = !byId('update-stack').hidden && !!view.docker && !reference;
	byId('update-image-tag').hidden = !reference;
	for (const button of all('[data-update-instance]')) {
		const visible = button.id === 'refresh-installation' ? showRefresh : showUpdate;
		button.hidden = !visible;
		button.disabled ||= !visible;
	}
	byId('update-stack').hidden = !showUpdate;
	byId('update-stack').disabled ||= !showUpdate;
	const updateReason = !update.supported && showUpdate ? update.reason || '' : '';
	setText('installation-refresh-help', !update.supported && showRefresh ? update.reason || '' : '');
	byId('installation-refresh-help').hidden = update.supported || !showRefresh || !update.reason;
	setText('runtime-version-help', reasons.includes(updateReason) ? '' : updateReason);
	byId('runtime-version-help').hidden = !updateReason || reasons.includes(updateReason);
	setText('overview-update-help', showUpdate ? updateReason : '');
	byId('overview-update-help').hidden = !showUpdate || !updateReason;
	renderRestartStatus(snapshot);
	if (snapshot.data?.recovery?.state === 'known') updateRecoveryFields();
}

export function renderServices(snapshot) {
	renderOverview(snapshot);
	const view = instancePresentation(snapshot);
	byId('services-view-logs').hidden = !instanceCapability('host.logs', snapshot).supported;
	// Docker hosts have no availability setting; saved settings refine this once read.
	if (!state.deploymentSettings) renderImageSettingsTitle(!view.docker);
	const reportedServices = view.services;
	renderConnectionStatus(snapshot);
	updateGuardianGuide();
	setText('instance-client-guidance', view.deployment.guidance?.client || '');
	byId('instance-client-guidance').hidden = !view.deployment.guidance?.client;
	const unavailable = snapshot.services?.state === 'unavailable';
	const warnings = [
		...(view.deployment.warnings || []),
		...view.services.flatMap((service) => service.warnings ?? [])
	];
	setText(
		'runtime-status-detail',
		unavailable
			? 'Container status is unavailable. fhold will retry automatically.'
			: warnings.join(' ')
	);
	byId('runtime-status-detail').hidden = !unavailable && warnings.length === 0;
	const services = byId('services');
	services.replaceChildren();
	if (reportedServices.length === 0) {
		const empty = document.createElement('div');
		empty.className = 'empty-state';
		empty.textContent =
			view.serviceReason || view.deployment.state || 'No service status reported.';
		services.append(empty);
	} else {
		const order = { assistant: 0, guardian: 1, discord: 2, slack: 3 };
		const orderedServices = [...reportedServices].sort(
			(a, b) => (order[a.name] ?? 4) - (order[b.name] ?? 4) || a.name.localeCompare(b.name)
		);
		for (const service of orderedServices) {
			const row = document.createElement('div');
			row.className = 'service';
			const identity = document.createElement('div');
			identity.className = 'service-name';
			const name = document.createElement('strong');
			name.textContent = friendlyServiceName(service.name);
			const image = document.createElement('small');
			image.className = 'service-image';
			const provenance = service.imageProvenance;
			const configured = !service.image && !provenance?.observedReferences?.length;
			const references = service.image
				? [service.image]
				: provenance?.observedReferences?.length
					? provenance.observedReferences
					: provenance?.configuredReferences ||
						(provenance?.configuredReference ? [provenance.configuredReference] : []);
			image.title =
				(references.length
					? `${configured ? 'Configured deployment image, not a running-replica observation: ' : ''}${references.join(', ')}`
					: '') || 'This host did not report an image reference.';
			const details = serviceImageDetails(references[0]);
			const label = document.createElement('span');
			label.className = configured && references.length ? 'image-origin' : 'visually-hidden';
			label.textContent = configured && references.length ? 'Configured · ' : `${details.label} `;
			const tag = document.createElement('code');
			tag.textContent =
				references.length > 1
					? references.map((reference) => serviceImageDetails(reference).value).join(', ')
					: details.value;
			image.append(label, tag);
			identity.append(name);
			const status = document.createElement('span');
			setBadge(status, ...serviceStatus(service));
			row.append(identity, image, status);
			services.append(row);
		}
	}
	const assistant = view.services.find((service) => service.name === 'assistant');
	const [overviewLabel, observedTone] = assistant
		? serviceStatus(assistant, { summary: true })
		: ['Status not reported', 'neutral'];
	const platformLabel = unavailable ? 'Status unavailable' : view.deployment.state;
	setBadge(
		byId('assistant-summary'),
		platformLabel || overviewLabel,
		platformLabel ? 'neutral' : observedTone
	);
	renderRuntimeControls(snapshot);
	const needsRecovery =
		snapshot.lifecycle?.state === 'known' &&
		snapshot.lifecycle.value === 'setup-incomplete' &&
		!isHealthy(assistant);
	byId('setup-recovery').hidden = !needsRecovery;
	byId('provider-connection').hidden = needsRecovery;
	setText(
		'setup-runtime',
		isHealthy(assistant)
			? 'Your agent is running.'
			: needsRecovery
				? 'Agent startup needs attention.'
				: `${view.deployment.state ? `Platform status: ${view.deployment.state}. ` : ''}Native agent readiness is checked separately.`
	);
	setText(
		'setup-step',
		needsRecovery ? 'Step 1 of 3 · Start your agent' : 'Step 2 of 3 · Connect your AI'
	);
	const startStep = byId('setup-start-step');
	const connectStep = byId('setup-connect-step');
	startStep.classList.toggle('complete', !needsRecovery);
	startStep.querySelector('span').textContent = needsRecovery ? '1' : '✓';
	startStep.setAttribute('aria-current', needsRecovery ? 'step' : 'false');
	connectStep.setAttribute('aria-current', needsRecovery ? 'false' : 'step');
	if (needsRecovery) {
		setText('view-title', 'Start your assistant');
		setText(
			'recovery-message',
			view.serviceReason || 'Setup is saved. Retry startup to connect an AI account.'
		);
	}
}

export function bindRuntimeEvents() {
	bindProvisioningEvents();
	for (const button of all('[data-update-instance]'))
		button.addEventListener('click', async () => {
			const reference = runtimeUpdateTarget(state.currentSnapshot);
			const maintenance = button.id === 'refresh-installation';
			if (
				state.operationInFlight ||
				!instanceCapability('host.deployment.update').supported ||
				(maintenance ? reference || !state.currentSnapshot?.docker : !reference)
			)
				return;
			const statusTarget = button.closest('[data-action-feedback]') || button;
			let confirmed = false;
			setBusy(true);
			try {
				confirmed = await state.api.confirmRestart(maintenance ? 'refresh-installation' : 'update');
			} catch (error) {
				notice(message(error), 'error', { persist: true, statusTarget });
			} finally {
				setBusy(false);
			}
			if (!confirmed) return;
			const result = await operation(
				maintenance ? 'Refreshing installation' : 'Updating assistant',
				() => state.api.update({ confirmed: true }),
				'Update result received.',
				{ statusTarget }
			);
			if (result) {
				render(result.snapshot);
				if (result.outcome?.state === 'completed' && result.snapshot.docker) {
					const services = instancePresentation(result.snapshot).services;
					const image = services.find((service) => service.name === 'assistant')?.image;
					notice(
						maintenance
							? 'Installation refreshed.'
							: image ? `Update complete. Assistant image ${serviceImageDetails(image).value}.` : 'Update complete.',
						'success',
						{ persist: true, statusTarget }
					);
				} else deploymentOutcomeNotice(result.outcome, statusTarget);
			}
		});
	for (const button of all('[data-check-prerequisites]'))
		button.addEventListener('click', () => void checkInstallationReadiness());
	byId('install-automatic-ports').addEventListener('change', () => {
		const automatic = byId('install-automatic-ports').checked;
		byId('install-assistant-port').disabled = automatic;
		byId('install-gateway-port').disabled = automatic;
	});
	byId('install-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight || byId('install-section').hidden) return;
		if (state.installOptions?.kind === 'azure-container-apps') return submitCloudInstall();
		const automaticPorts = byId('install-automatic-ports').checked;
		const assistantPort = Number(byId('install-assistant-port').value);
		const gatewayPort = Number(byId('install-gateway-port').value);
		if (!automaticPorts && assistantPort === gatewayPort) {
			notice('The Assistant and protected-access ports must be different.', 'error', {
				persist: true
			});
			byId('install-gateway-port').focus();
			return;
		}
		if (!commitSetupTask()) return;
		const result = await operation(
			'Setting up fhold',
			async () => {
				if (
					state.importContentAfterInstall &&
					!(await state.api.hostingFeatures(state.installConnection?.id || 'local')).directory
				)
					throw Error(
						'This host does not support portable-content import. Choose a host that stores the assistant in a folder.'
					);
				await prepareInstallTarget();
				const snapshot = await state.api.snapshot();
				const config = snapshot.docker?.config;
				if (!config)
					throw new Error('The selected assistant does not expose local installation settings.');
				const edition = byId('install-edition').value;
				if (edition !== (config.assistant.edition ?? 'aio')) config.assistant.edition = edition;
				if (!automaticPorts) {
					config.assistant.port = assistantPort;
					config.gateway.port = gatewayPort;
				}
				const ref = snapshot.identity.ref;
				if (ref.kind === 'azure-container-apps')
					throw new Error('Choose cloud placement before installation.');
				try {
					const result = await state.api.provisioningInstall({
						connectionId: ref.connectionId,
						request: {
							kind: 'directory',
							name: config.deployment.projectName,
							directory: ref.kind === 'local-docker' ? ref.homeDir : ref.remoteHome,
							config,
							automaticPorts
						},
						confirmed: true
					});
					if (result.state !== 'completed')
						throw new Error(result.message || `Installation ${result.state}: ${result.step}`);
					return await state.api.snapshot();
				} catch (error) {
					// Preparing selected the target. Finish its failure-recovery read
					// before operation() re-enables Install or permits another target.
					await refresh();
					throw error;
				}
			},
			'fhold is installed. Next, connect your AI provider.'
		);
		if (result) {
			if (state.importContentAfterInstall) {
				state.importContentAfterInstall = false;
				await openPortableRestore();
			} else byId('view-title').focus();
		}
	});

	byId('recovery-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (!state.currentConfig) return;
		const assistantPort = Number(byId('recovery-assistant-port').value);
		const gatewayPort = Number(byId('recovery-gateway-port').value);
		if (assistantPort === gatewayPort) {
			notice('The Assistant and protected-access ports must be different.', 'error', {
				persist: true
			});
			byId('recovery-gateway-port').focus();
			return;
		}
		const config = structuredClone(state.currentConfig);
		config.assistant.port = assistantPort;
		config.gateway.port = gatewayPort;
		const saved = await operation(
			'Saving startup settings',
			async () => {
				const saved = await state.api.saveConfig({ config, baseConfig: state.currentConfig });
				render(saved);
				return saved;
			},
			'Startup settings saved.'
		);
		if (saved) await requestStackAction('host.start');
	});

	all('[data-action]').forEach((button) => {
		button.addEventListener('click', () => {
			void requestStackAction(button.dataset.action, button);
		});
	});
}
