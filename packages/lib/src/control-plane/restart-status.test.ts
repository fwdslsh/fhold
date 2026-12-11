import { afterEach, expect, test } from 'bun:test';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installHome } from './install.js';
import { createFholdState, markInstalled } from './state.js';
import { readStackConfig } from './stack-config.js';
import {
	createCredential,
	rotateCredential,
	savePortalTokens,
	saveStackIntent
} from './operations.js';
import { clearRestartRequired, restartStatus } from './restart-status.js';
import { activateComposeCommand, deactivateComposeCommand } from './activation.js';
import { buildComposeOptions } from './compose.js';
import { composeConfigJson } from './docker.js';
import { writeFileAtomic } from './foundation.js';
import { auditCompose } from './secret-audit.js';

const roots: string[] = [];
const originalDocker = process.env.FH_DOCKER_BIN;
afterEach(() => {
	if (originalDocker === undefined) delete process.env.FH_DOCKER_BIN;
	else process.env.FH_DOCKER_BIN = originalDocker;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
async function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'fhold-restart-status-'));
	roots.push(root);
	const home = join(root, 'home');
	await installHome({ homeDir: home, automaticPorts: false });
	return { root, home };
}
function config(home: string) {
	const result = readStackConfig(home);
	if (!result.ok) throw new Error(result.error);
	return result.config;
}

test('a saved setting stays pending in its own home until it is applied', async () => {
	const { home } = await fixture();
	const other = await fixture();
	expect(restartStatus(home)).toEqual({ required: false });
	const baseline = config(home);
	saveStackIntent(home, structuredClone(baseline), baseline);
	expect(restartStatus(home)).toEqual({ required: false });
	const changed = structuredClone(baseline);
	changed.assistant.timezone = 'Europe/London';
	saveStackIntent(home, changed, baseline);
	expect(restartStatus(home)).toEqual({ required: true });
	expect(restartStatus(other.home)).toEqual({ required: false });
	clearRestartRequired(home);
	expect(restartStatus(home)).toEqual({ required: false });
});

test('a different fhold version and edited files never report pending settings', async () => {
	const { home } = await fixture();
	// Versions before this flag left a digest here that other versions could not match.
	writeFileSync(
		join(home, 'state/applied-runtime.json'),
		JSON.stringify({ version: 1, revision: '0'.repeat(64) })
	);
	rmSync(join(home, 'system/codex/config.toml'));
	writeFileSync(join(home, 'config/akm/config.json'), '{}');
	expect(restartStatus(home)).toEqual({ required: false });
});

test('only portal tokens in use need a restart; access changes do not', async () => {
	const { home } = await fixture();
	markInstalled(home);
	createCredential(home, { username: 'reader', policy: 'read' });
	rotateCredential(home, 'reader');
	savePortalTokens(home, { portal: 'discord', botToken: 'disabled-test-token' });
	expect(restartStatus(home)).toEqual({ required: false });
	const baseline = config(home);
	const enabled = structuredClone(baseline);
	enabled.gateway.enabled = true;
	enabled.portals.discord.enabled = true;
	enabled.portals.discord.access.users = ['123456789012345678'];
	saveStackIntent(home, enabled, baseline);
	clearRestartRequired(home);
	savePortalTokens(home, { portal: 'discord', botToken: 'replacement-test-token' });
	expect(restartStatus(home)).toEqual({ required: true });
});

test('a failed apply or stop does not clear pending settings; successful recreation does', async () => {
	const { root, home } = await fixture();
	const state = createFholdState(home);
	const baseline = config(home);
	const changed = structuredClone(baseline);
	changed.assistant.timezone = baseline.assistant.timezone === 'UTC' ? 'America/Chicago' : 'UTC';
	saveStackIntent(home, changed, baseline);
	const resolved = await composeConfigJson(buildComposeOptions(state));
	if (!resolved.ok) throw new Error(resolved.stderr);
	const binary = join(root, 'docker');
	const mode = join(root, 'mode');
	const calls = join(root, 'up-args');
	writeFileSync(mode, 'fail');
	writeFileSync(
		binary,
		`#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'image') console.log('1');
else if (args[0] === 'compose' && args.includes('config')) console.log(${JSON.stringify(JSON.stringify(resolved.config))});
else if (args[0] === 'compose' && args.includes('up')) {
 writeFileSync(${JSON.stringify(calls)}, JSON.stringify(args));
 const mode = readFileSync(${JSON.stringify(mode)}, 'utf8');
 if (mode === 'fail') process.exit(1);
}
`,
		{ mode: 0o700 }
	);
	process.env.FH_DOCKER_BIN = binary;
	await expect(activateComposeCommand(state, ['up', '-d', '--wait'])).rejects.toThrow();
	expect(restartStatus(home).required).toBe(true);
	await deactivateComposeCommand(state);
	expect(restartStatus(home).required).toBe(true);
	writeFileSync(mode, 'pass');
	const akmPath = join(home, 'config/akm/config.json');
	const oldAkm = JSON.parse(readFileSync(akmPath, 'utf8'));
	oldAkm.scheduler.enabled = ['operator-task'];
	writeFileSync(akmPath, JSON.stringify(oldAkm));
	// Lifecycle activation never rewrites operator-owned AKM configuration.
	writeFileSync(mode, 'old');
	await activateComposeCommand(state, ['up', '-d', '--wait']);
	expect(JSON.parse(readFileSync(calls, 'utf8'))).toContain('--force-recreate');
	expect(JSON.parse(readFileSync(akmPath, 'utf8'))).toEqual(oldAkm);
	expect(restartStatus(home)).toEqual({ required: false });
	writeFileSync(mode, 'pass');
	await activateComposeCommand(state, ['up', '-d', '--wait']);
	expect(JSON.parse(readFileSync(akmPath, 'utf8'))).toEqual(oldAkm);
	expect(JSON.parse(readFileSync(calls, 'utf8'))).toContain('--wait');
	expect(restartStatus(home)).toEqual({ required: false });
	// An unsuccessful restart of unchanged settings still needs a successful retry.
	writeFileSync(mode, 'fail');
	await expect(
		activateComposeCommand(state, ['up', '-d', '--force-recreate', '--wait'])
	).rejects.toThrow();
	expect(restartStatus(home).required).toBe(true);
	writeFileSync(mode, 'pass');
	writeFileSync(akmPath, JSON.stringify(oldAkm));
	await activateComposeCommand(state, ['up', '-d', '--force-recreate', '--wait'], {
		keepRestartRequired: true
	});
	expect(restartStatus(home).required).toBe(true);
	clearRestartRequired(home);
	expect(restartStatus(home)).toEqual({ required: false });
});

test('restart accepts older Compose and operator customizations without a policy veto or managed-file upgrade', async () => {
	const { root, home } = await fixture();
	const state = createFholdState(home);
	const compose = join(home, 'system/stack/stack.compose.yml');
	const installed = readFileSync(compose, 'utf8').replace(
		/^.*FH_RECOVERY_AKM_INDEX_(?:CAPTURE|RESTORE):.*\n/gm,
		''
	);
	writeFileSync(compose, installed);
	// Exercise the normal merged Compose path, with no real container launched.
	const overlay = join(home, 'config/stack/custom.compose.yml');
	const custom =
		'services:\n  assistant:\n    environment:\n      OPERATOR_SETTING: custom-value\n';
	writeFileSync(overlay, custom);
	const before = readFileSync(join(home, 'state/stack.json'));
	writeFileSync(join(home, 'workspace/note.txt'), 'preserve user work');
	const resolved = await composeConfigJson(buildComposeOptions(state));
	if (!resolved.ok) throw new Error(resolved.stderr);
	expect(auditCompose(resolved.config, home)).toEqual([]);
	const binary = join(root, 'docker');
	const calls = join(root, 'activation-args');
	writeFileAtomic(
		binary,
		`#!${process.execPath}
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'image') console.log('1');
else if (args[0] === 'compose' && args.includes('config')) console.log(${JSON.stringify(JSON.stringify(resolved.config))});
else if (args[0] === 'compose' && args.includes('up')) writeFileSync(${JSON.stringify(calls)}, JSON.stringify(args));
else if (args[0] === 'ps') process.exit(0);
else process.exit(1);
`,
		0o700
	);
	process.env.FH_DOCKER_BIN = binary;
	await activateComposeCommand(state, ['up', '-d', '--force-recreate', '--wait']);
	expect(JSON.parse(readFileSync(calls, 'utf8'))).toContain('--force-recreate');
	expect(restartStatus(home).required).toBe(false);
	expect(readFileSync(compose, 'utf8')).toBe(installed);
	expect(readFileSync(overlay, 'utf8')).toBe(custom);
	expect(readFileSync(join(home, 'state/stack.json'))).toEqual(before);
	expect(readFileSync(join(home, 'workspace/note.txt'), 'utf8')).toBe('preserve user work');
});
