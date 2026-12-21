import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runDocker } from './docker.js';
import type { FholdState } from './foundation.js';
import { chooseFhonePort } from './install-ports.js';
import { readStackConfig, type StackConfig } from './stack-config.js';

/** Check the selected writer and its actual binding before using the private helper. */
export async function inspectFhoneAssistant(
	stackDir: string,
	config: StackConfig,
	id: string,
	run = runDocker
) {
	if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('Select a running Assistant.');
	const format = '[{{json .State.Running}},{{json .Config.Labels}},{{json (index .NetworkSettings.Ports "4174/tcp")}},{{json .Id}}]';
	const result = await run(['inspect', '--type', 'container', '--format', format, id], { timeoutMs: 5_000 });
	if (!result.ok) throw new Error('The selected Assistant is unavailable. Refresh its status.');
	const [running, labels, ports, container] = JSON.parse(result.stdout) as [
		boolean, Record<string, string> | null, { HostIp: string; HostPort: string }[] | null, string
	];
	if (!running || !/^[a-f0-9]{64}$/.test(container) || !container.startsWith(id) ||
		labels?.['com.docker.compose.service'] !== 'assistant' ||
		labels['com.docker.compose.project.working_dir'] !== stackDir ||
		labels['com.docker.compose.project'] !== config.deployment.projectName ||
		labels['org.opencontainers.image.source'] !== 'https://github.com/fwdslsh/fhold')
		throw new Error('The running container does not belong to the selected fhold instance.');
	const published = ports?.length === 1 && ports[0].HostIp === '127.0.0.1' &&
		ports[0].HostPort === String(config.assistant.fhonePort);
	if (!published) {
		const supported = await run(['exec', container, 'test', '-x', '/usr/local/bin/fhold-fhone-pair'], { timeoutMs: 5_000 });
		if (!supported.ok) throw new Error('Update the Assistant image to one that includes fhone before enabling it.');
	}
	return { container, published };
}

function configuration(state: FholdState) {
	if (!existsSync(join(state.stackDir, 'fhone.compose.yml')))
		throw new Error('Update this fhold installation to a release that includes the fhone gateway.');
	const parsed = readStackConfig(state.homeDir);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.config;
}

export async function availableFhonePort(state: FholdState, id?: string, preferred?: number) {
	const config = configuration(state);
	if (id) await inspectFhoneAssistant(state.stackDir, config, id);
	return chooseFhonePort(config, preferred);
}

export async function pairFhone(state: FholdState, id?: string, run = runDocker) {
	const config = configuration(state);
	const port = config.assistant.fhonePort;
	if (!port) throw new Error('Enable fhone before pairing.');
	if (!id) throw new Error('Start the Assistant before pairing.');
	const { container, published } = await inspectFhoneAssistant(state.stackDir, config, id, run);
	if (!published) throw new Error('Restart the Assistant to publish the saved fhone port on loopback.');
	const result = await run(['exec', container, '/usr/local/bin/fhold-fhone-pair'], {
		timeoutMs: 15_000, maxOutputBytes: 4096
	});
	// Never forward helper output, parse errors, or credential-bearing URLs.
	if (result.ok) {
		try {
			const { url, code, expires } = JSON.parse(result.stdout);
			if (url === new URL(`http://127.0.0.1:${port}/`).href &&
				typeof code === 'string' && /^[A-F0-9]{10}$/.test(code) &&
				Number.isSafeInteger(expires) && expires > Date.now())
				return { port, code, expires: expires as number };
		} catch { /* Use the same safe diagnostic for malformed responses. */ }
	}
	throw new Error('Could not issue a pairing code. Check that the fhone gateway is running.');
}
