import { known, isRunning, isHealthy } from './model.js';
import { state } from './state.js';

// A summary of existing observations only: opening Overview must not probe,
// start an idle assistant, or turn saved configuration into a health claim.
export function renderOverview(snapshot = state.currentSnapshot) {
	const root = document.getElementById('overview-model-name');
	if (!root) return;
	const modelAvailable =
		snapshot?.agent?.access?.state === 'known' &&
		state.providersLoaded &&
		!state.providerLoadError &&
		!state.providerInventoryUnavailable;
	const observedModel = known(snapshot?.agent?.models);
	const current = modelAvailable
		? state.providerCurrentModel
		: observedModel?.model
			? observedModel
			: null;
	const provider = state.providerSummaries.find((item) => item.id === current?.provider);
	const modelKnown = modelAvailable || Boolean(observedModel?.model);
	root.textContent = modelKnown
		? provider?.models?.find((item) => item.id === current?.model)?.name ||
			current?.model ||
			'No model selected'
		: state.providerLoadPromise
			? 'Loading…'
			: 'Not inspected';
	document.getElementById('overview-model-provider').textContent =
		modelKnown && current ? provider?.name || current.provider : '';
	const modelAction = document.getElementById('overview-model-action');
	const modelActionLabel = modelAvailable
		? current
			? 'Change model'
			: 'Choose model'
		: 'View model settings';
	modelAction.setAttribute('aria-label', modelActionLabel);
	modelAction.title = modelActionLabel;
	document.getElementById('overview-model-action-label').textContent = modelAvailable
		? current
			? 'Change'
			: 'Choose'
		: 'Details';

	const issue = document.getElementById('overview-model-issue');
	issue.textContent =
		state.providerLoadError ||
		state.providerConfigurationIssue ||
		(provider?.disabled ? 'This connection is disabled.' : '') ||
		(state.providerWriteUnconfirmed ? 'Saved model change is not yet confirmed.' : '');
	issue.hidden = !issue.textContent;

	const services = known(snapshot?.services);

	const warnings = [
		...new Set([
			...(known(snapshot?.deployment)?.warnings || []),
			...(services || []).flatMap((service) =>
				(service.warnings || []).map((warning) => `${service.name}: ${warning}`)
			),
			...(services || [])
				.filter((service) => isRunning(service) && !isHealthy(service))
				.map((service) => `${service.name}: ${service.health}`),
			...(snapshot?.services?.state === 'unavailable' ? ['Service status is unavailable.'] : []),
			...(services?.some(
				(service) =>
					service.name === 'assistant' &&
					['exited', 'stopped'].includes(service.state?.toLowerCase())
			)
				? ['The assistant is stopped.']
				: []),
			...(known(snapshot?.pendingChanges)?.pending
				? ['Saved service settings are waiting to be applied.']
				: [])
		])
	];
	const list = document.getElementById('overview-attention-items');
	list.replaceChildren();
	for (const warning of warnings) {
		const item = document.createElement('li');
		item.textContent = warning;
		list.append(item);
	}
	document.getElementById('overview-attention').hidden = warnings.length === 0;
}
