import type { DeploymentPatch } from '@fhold/lib';

/** Describe scope, never print arbitrary environment values or credentials. */
export function pendingChangeSummary(patch?: DeploymentPatch): string {
	const changes: string[] = [];
	if (patch?.image) changes.push(`Container image (${patch.container || 'assistant'})`);
	if (patch?.availability) changes.push('Hosting availability');
	if (patch?.cpu !== undefined || patch?.memory !== undefined)
		changes.push(`Container resources (${patch.container || 'assistant'})`);
	if (patch?.recovery) changes.push('Automatic backup settings');
	const labels: Record<string, string> = {
		FH_KEEPALIVE_MODE: 'Keep-alive mode',
		FH_KEEPALIVE_URL: 'Heartbeat address',
		FH_KEEPALIVE_AUTH: 'Heartbeat authentication',
		FH_TIMEZONE: 'Timezone',
		FH_SCHEDULER_ENABLED: 'Scheduled tasks',
		FH_CLAUDE_REMOTE: 'Claude startup',
		FH_CODEX_REMOTE: 'Codex startup'
	};
	const environment = Object.keys(patch?.environment || {});
	for (const key of environment) if (labels[key]) changes.push(labels[key]);
	if (environment.some((key) => !labels[key])) changes.push('Other startup preferences');
	return [
		changes.length ? `Pending changes:\n${changes.map((label) => `• ${label}`).join('\n')}` : '',
		'All saved startup settings for this assistant will be applied, including changes saved outside this screen. Mounted configuration changes are not individually tracked.'
	]
		.filter(Boolean)
		.join('\n\n');
}
