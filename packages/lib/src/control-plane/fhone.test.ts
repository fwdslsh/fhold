import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFholdState } from './foundation.js';
import { defaultStackConfig, writeStackConfig } from './stack-config.js';
import { pairFhone } from './fhone.js';

const homes: string[] = [];
afterEach(() => {
	for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
	const home = mkdtempSync(join(tmpdir(), 'fhold-fhone-'));
	homes.push(home);
	const state = createFholdState(home);
	mkdirSync(state.stackDir, { recursive: true });
	writeFileSync(join(state.stackDir, 'fhone.compose.yml'), '');
	const config = defaultStackConfig(home);
	config.assistant.fhonePort = 49174;
	writeStackConfig(home, config);
	const labels = {
		'com.docker.compose.project': config.deployment.projectName,
		'com.docker.compose.project.working_dir': state.stackDir,
		'com.docker.compose.service': 'assistant',
		'org.opencontainers.image.source': 'https://github.com/fwdslsh/fhold'
	};
	const binding = { HostIp: '127.0.0.1', HostPort: '49174' };
	const id = 'a'.repeat(64);
	const calls: string[][] = [];
	const code = '123456ABCD';
	const expires = Date.now() + 300_000;
	const response = { url: 'http://127.0.0.1:49174/', code, expires, pairUrl: 'private' };
	const run = async (args: string[]) => {
		calls.push(args);
		const stdout = JSON.stringify(args[0] === 'inspect' ? [true, labels, [binding], id] : response);
		return { ok: true, code: 0, stdout, stderr: '' };
	};
	return { state, config, labels, binding, id, calls, response, run };
}

test('pairing resolves the selected Compose ID and returns only the private pairing fields', async () => {
	const { state, id, run, calls, response } = fixture();
	expect(await pairFhone(state, id.slice(0, 12), run)).toEqual({
		port: 49174, code: response.code, expires: response.expires
	});
	expect(calls).toHaveLength(2);
	expect(calls[1]).toEqual(['exec', id, '/usr/local/bin/fhold-fhone-pair']);
});

test('pairing never invokes the helper for a stopped, disabled, mismatched or exposed Assistant', async () => {
	const { state, id, config, run, calls, labels, binding } = fixture();
	await expect(pairFhone(state, undefined, run)).rejects.toThrow('Start');
	binding.HostIp = '0.0.0.0';
	await expect(pairFhone(state, id, run)).rejects.toThrow('loopback');
	binding.HostIp = '127.0.0.1';
	binding.HostPort = '49173';
	await expect(pairFhone(state, id, run)).rejects.toThrow('loopback');
	labels['com.docker.compose.project'] = 'another-instance';
	await expect(pairFhone(state, id, run)).rejects.toThrow('does not belong');
	delete config.assistant.fhonePort;
	writeStackConfig(state.homeDir, config);
	await expect(pairFhone(state, id, run)).rejects.toThrow('Enable');
	expect(calls.some((args) => args[2] === '/usr/local/bin/fhold-fhone-pair')).toBe(false);
});

test('expired or unexpected gateway responses cannot return secrets or external links', async () => {
	const { state, id, run, response } = fixture();
	const safe = /^Could not issue a pairing code\. Check that the fhone gateway is running\.$/;
	response.url = 'https://example.org/';
	await expect(pairFhone(state, id, run)).rejects.toThrow(safe);
	response.url = 'http://127.0.0.1:49174/';
	response.expires = Date.now() - 1;
	await expect(pairFhone(state, id, run)).rejects.toThrow(safe);
});
