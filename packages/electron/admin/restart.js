import { isRunning, known } from './model.js';
import { refresh, render } from './snapshot.js';
import { state } from './state.js';
import { byId, message, notice, operation, setBusy, setText, showView } from './ui.js';
import { openDetail } from './navigation.js';
import { instanceCapability } from './instance-presentation.js';
import { deploymentOutcomeNotice, loadDeploymentSettings } from './configuration.js';

export function renderRestartStatus(snapshot) {
	const pending = known(snapshot.pendingChanges);
	if (!pending?.pending)
		for (const status of document.querySelectorAll('[data-pending-service-action]'))
			status.hidden = true;
	// This is service state, not a second Save button on every unrelated task.
	byId('runtime-pending-note').hidden = !pending?.pending;
	setText(
		'runtime-pending-note',
		pending?.detail || 'Saved settings are not active yet. Starting or restarting applies them.'
	);
}

/** Native dialog: postponing is the default and Escape never applies changes. */
const lifecycleActions = {
	'host.start': {
		action: 'start',
		labels: ['Starting fhold', 'fhold started. Saved settings applied.']
	},
	'host.restart': {
		action: 'restart',
		labels: ['Restarting fhold', 'fhold restarted. Saved settings applied.']
	},
	'host.stop': {
		action: 'stop',
		labels: ['Stopping fhold', 'fhold stopped. Your data is unchanged.']
	}
};

export async function requestStackAction(operationKey, statusTarget = document.activeElement) {
	const lifecycle = lifecycleActions[operationKey];
	if (!lifecycle || state.operationInFlight || !instanceCapability(operationKey).supported) return;
	if (
		operationKey !== 'host.stop' &&
		known(state.currentSnapshot?.pendingChanges)?.pending &&
		instanceCapability('host.deployment.apply').supported
	)
		return offerRestart(state.currentSnapshot, statusTarget);
	setBusy(true);
	let confirmed = false;
	try {
		confirmed = await state.api.confirmRestart(lifecycle.action);
	} catch (error) {
		notice(message(error), 'error', { persist: true, statusTarget });
	} finally {
		setBusy(false);
	}
	if (!confirmed) return;
	const result = await operation(
		lifecycle.labels[0],
		() => state.api.action(lifecycle.action, true),
		'Lifecycle result received.',
		{ statusTarget }
	);
	if (result?.snapshot) {
		render(result.snapshot);
		deploymentOutcomeNotice(result.outcome, statusTarget);
	}
	if (!result) await refresh();
	if (state.deploymentSettings) await loadDeploymentSettings({ quiet: true });
	return result;
}

export async function offerRestart(
	snapshot = state.currentSnapshot,
	statusTarget = document.activeElement,
	{ inlineApply = false } = {}
) {
	const pending = known(snapshot?.pendingChanges);
	if (!pending?.pending || state.operationInFlight) return;
	const deploymentApply = instanceCapability('host.deployment.apply', snapshot).supported;
	const services = known(snapshot?.services) || [];
	const action = services.some(isRunning) ? 'restart' : 'start';
	if (!deploymentApply && !instanceCapability(`host.${action}`, snapshot).supported) return;
	let confirmed = false;
	setBusy(true);
	try {
		confirmed = await state.api.confirmRestart('apply');
	} catch (error) {
		notice(message(error), 'error', { persist: true, statusTarget });
		return;
	} finally {
		setBusy(false);
	}
	if (!confirmed) {
		if (inlineApply) return;
		const status = notice('Saved for the next start or restart.', 'warning', {
			persist: true,
			statusTarget
		});
		if (status) {
			status.dataset.pendingServiceAction = '';
			const review = document.createElement('button');
			review.type = 'button';
			review.className = 'secondary inline-action';
			review.textContent = 'Review and apply';
			review.addEventListener('click', () => {
				showView('system', { reset: true, history: false });
				openDetail('runtime-services');
			});
			status.append(review);
		}
		return;
	}
	const result = await operation(
		'Applying saved deployment changes',
		() =>
			deploymentApply
				? state.api.applyDeployment({ confirmed: true })
				: state.api.action(action, true),
		'Deployment result received.',
		{ statusTarget }
	);
	if (result?.snapshot) {
		render(result.snapshot);
		deploymentOutcomeNotice(result.outcome, statusTarget);
	}
	if (!result) await refresh();
	if (state.deploymentSettings) await loadDeploymentSettings({ quiet: true });
	return result;
}
