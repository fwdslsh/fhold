import { friendlyServiceName, known, isRunning, isHealthy } from './model.js';
import { state } from './state.js';

// A summary of existing observations only: opening Overview must not probe,
// start an idle assistant, or turn saved configuration into a health claim.
export function renderOverview(snapshot = state.currentSnapshot) {
	const services = known(snapshot?.services);

	const warnings = [
		...new Set([
			...(known(snapshot?.deployment)?.warnings || []),
			...(services || []).flatMap((service) =>
				(service.warnings || []).map(
					(warning) => `${friendlyServiceName(service.name)}: ${warning}`
				)
			),
			...(services || [])
				.filter((service) => isRunning(service) && !isHealthy(service))
				.map((service) => `${friendlyServiceName(service.name)}: ${service.health}`),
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
