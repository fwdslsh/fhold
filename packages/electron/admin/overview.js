import { instanceCapability } from './instance-presentation.js';
import { targetKey } from './hosting.js';
import { converseStarting, friendlyServiceName, known, isRunning, isHealthy, serviceImageDetails, serviceStatus } from './model.js';
import { state } from './state.js';
import { operation } from './ui.js';

function renderPin(snapshot) {
	const button = document.getElementById('overview-pin');
	const ref = snapshot?.identity?.ref;
	button.hidden = !ref || !state.api?.setAssistantPinned;
	if (button.hidden) return;
	const target = ref.kind === 'local-docker' ? { kind: 'local', homeDir: ref.homeDir } : { kind: 'hosted', ref };
	const pinned = (state.pinnedAssistants || []).some((item) => targetKey(item) === targetKey(target));
	button.textContent = pinned ? 'Unpin assistant' : 'Pin assistant';
	button.onclick = async () => {
		const pins = await operation(
			pinned ? 'Removing pin' : 'Pinning assistant',
			() => state.api.setAssistantPinned(target, !pinned),
			'',
			{ statusTarget: button }
		);
		if (!pins) return;
		state.pinnedAssistants = pins;
		renderPin(state.currentSnapshot);
	};
}

// A summary of existing observations only: opening Overview must not probe,
// start an idle assistant, or turn saved configuration into a health claim.
export function renderOverview(snapshot = state.currentSnapshot) {
	renderPin(snapshot);
	const services = known(snapshot?.services);
	const assistant = services?.find((service) => service.name === 'assistant');
	const image = document.getElementById('overview-image');
	image.hidden = !assistant?.image;
	image.textContent = assistant?.image ? `Image ${serviceImageDetails(assistant.image).value}` : '';
	const serviceList = document.getElementById('overview-service-list');
	serviceList.replaceChildren();
	for (const service of services || []) {
		// The assistant's status is already visible in the page header.
		if (service === assistant) continue;
		const row = document.createElement('div');
		const name = document.createElement('dt');
		const status = document.createElement('dd');
		const [label, tone] = serviceStatus(service, { summary: true });
		name.textContent = friendlyServiceName(service.name);
		status.textContent = label;
		status.className = `status-badge ${tone}`;
		row.append(name, status);
		serviceList.append(row);
	}
	serviceList.hidden = !serviceList.childElementCount;
	const serviceCount = document.getElementById('overview-service-count');
	serviceCount.hidden = !serviceList.hidden;
	serviceCount.textContent = services
		? assistant ? 'No additional services reported.' : 'No services reported.'
		: snapshot?.services?.state === 'unavailable' ? 'Unavailable' : 'Not reported';
	document.getElementById('overview-logs-link').hidden = !instanceCapability('host.logs', snapshot).supported;
	const remote = snapshot?.operations?.['agent.remote']?.support === 'supported';
	const privateTasks = snapshot?.operations?.['agent.custody']?.support === 'supported';
	document.getElementById('overview-claude').hidden = !remote;
	document.getElementById('overview-codex').hidden = !remote;
	document.getElementById('overview-tasks').hidden = !privateTasks;
	document.getElementById('overview-tools').hidden = !remote && !privateTasks;

	const warming = isHealthy(assistant) && assistant.warnings?.includes(converseStarting);
	const startup = document.getElementById('overview-startup-notice');
	startup.hidden = !warming;
	startup.textContent = warming ? 'Converse is starting…' : '';
	const warnings = [
		...new Set([
			...(known(snapshot?.deployment)?.warnings || []),
			...(services || []).flatMap((service) =>
				(service.warnings || []).filter((warning) => warning !== converseStarting || !isHealthy(service)).map(
					(warning) => `${friendlyServiceName(service.name)}: ${warning}`
				)
			),
			...(services || [])
				.filter((service) =>
					isRunning(service) && !isHealthy(service) && service.health?.toLowerCase() !== 'starting'
				)
				.map((service) => `${friendlyServiceName(service.name)}: ${service.health}`),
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
