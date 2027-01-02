export const csv = (value) =>
	value
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);

// Observations deliberately distinguish an absent/unavailable inspection from
// a known empty value. Renderers only unwrap confirmed observations.
export const known = (observation) =>
	observation?.state === 'known' ? observation.value : undefined;

export function readinessResult(value) {
	return value && typeof value === 'object' && typeof value.ok === 'boolean';
}

export function isRunning(service) {
	return service?.state.toLowerCase().includes('running');
}

export function isHealthy(service) {
	return isRunning(service) && (!service.health || service.health.toLowerCase() === 'healthy');
}

export const converseStarting = 'Converse plugin is warming up; the next health check will retry.';

export function serviceStatus(service, { summary = false } = {}) {
	if (isHealthy(service))
		return service.warnings?.some((warning) => warning !== converseStarting)
			? ['Running · needs attention', 'warning']
			: [summary ? 'Running' : 'Healthy', 'success'];
	const serviceState = service.state?.toLowerCase() || '';
	if (isRunning(service))
		return service.health?.toLowerCase() === 'starting'
			? ['Starting', 'neutral']
			: [summary ? 'Needs attention' : 'Unhealthy', 'warning'];
	if (['exited', 'stopped', 'dead', 'created'].includes(serviceState)) return ['Stopped', 'warning'];
	if (serviceState === 'restarting') return ['Restarting', 'warning'];
	if (serviceState === 'paused') return ['Paused', 'warning'];
	return [[service.state, service.health].filter(Boolean).join(' · ') || 'Not reported', 'neutral'];
}

export function friendlyServiceName(name) {
	if (name === 'assistant') return 'Personal Assistant';
	if (name === 'guardian') return 'Protected access';
	if (name === 'discord') return 'Discord';
	if (name === 'slack') return 'Slack';
	return name;
}

export function serviceImageDetails(image) {
	if (typeof image !== 'string' || !image.trim())
		return { label: 'Image tag', value: 'Not reported' };
	const [reference, digest] = image.trim().split('@');
	if (/^sha256:[a-f0-9]+$/i.test(reference)) return { label: 'Image digest', value: reference };
	const name = reference.slice(reference.lastIndexOf('/') + 1);
	const separator = name.lastIndexOf(':');
	if (separator !== -1) return { label: 'Image tag', value: name.slice(separator + 1) };
	if (digest) return { label: 'Image digest', value: digest };
	return { label: 'Image', value: reference };
}

export function promptVisible(prompt, values) {
	if (!prompt.when) return true;
	const matches = values[prompt.when.key] === prompt.when.value;
	return prompt.when.op === 'eq' ? matches : !matches;
}
