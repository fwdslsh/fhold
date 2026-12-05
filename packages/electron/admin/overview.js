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

	const issue = document.getElementById('overview-model-issue');
	issue.textContent =
		state.providerLoadError ||
		state.providerConfigurationIssue ||
		(provider?.disabled ? 'This connection is disabled.' : '') ||
		(state.providerWriteUnconfirmed ? 'Saved model change is not yet confirmed.' : '');
	issue.hidden = !issue.textContent;

	const config = snapshot?.docker?.config;
	const services = known(snapshot?.services);
	const appStatus = known(snapshot?.apps?.status);
	let count = 0;
	for (const [app, serviceName, enabled] of [
		['discord', 'discord', config?.portals?.discord?.enabled],
		['slack', 'slack', config?.portals?.slack?.enabled],
		['mcp', 'guardian', config?.gateway?.enabled]
	]) {
		const row = document.getElementById(`overview-app-${app}`);
		const service = services?.find((item) => item.name === serviceName);
		const observed = appStatus?.[app];
		// A native service observation can establish an app's presence even when
		// this host does not expose Compose settings. Missing data is not Disabled.
		row.hidden = !(
			enabled === true ||
			service ||
			observed?.running === true ||
			(enabled === undefined && observed?.configured === true)
		);
		if (row.hidden) continue;
		count++;
		row.querySelector('span').textContent = !service
			? observed?.running === true
				? 'Running'
				: observed?.running === false
					? 'Stopped'
					: 'Status not reported'
			: isRunning(service)
				? service.warnings?.length || !isHealthy(service)
					? 'Needs attention'
					: 'Running'
				: ['exited', 'stopped'].includes(service.state?.toLowerCase())
					? 'Stopped'
					: service.state || 'Status not reported';
	}
	const empty = document.getElementById('overview-apps-empty');
	empty.hidden = count > 0;
	empty.textContent = config || appStatus ? 'No apps enabled.' : 'App configuration not reported.';

	const recovery = known(snapshot?.data?.recovery)?.settings || config?.recovery;
	document.getElementById('overview-backup-state').textContent = recovery
		? recovery.enabled
			? recovery.intervalSeconds
				? `Every ${recovery.intervalSeconds % 60 === 0 ? recovery.intervalSeconds / 60 : recovery.intervalSeconds} ${recovery.intervalSeconds % 60 === 0 ? 'min' : 'sec'}`
				: 'Enabled'
			: 'Off'
		: 'Not reported';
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
	document.getElementById('overview-services-link').hidden = warnings.length > 0;
}
