import { afterEach, expect, test } from 'bun:test';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installHome } from './install.js';
import { observeManagedImageUpdates, updateHome } from './update.js';
import { createFholdState } from './foundation.js';
import { writeInstallation } from './instance-backup.js';
import { MANAGED_FILES, SEEDED_FILES, skeletonRoot } from './seed.js';
import { readStackConfig, writeStackConfig } from './stack-config.js';
import { FH_IMAGE_VERSIONS } from './release.js';

const roots: string[] = [];
const originalSkeleton = process.env.FH_SKELETON_DIR;
afterEach(() => {
	if (originalSkeleton === undefined) delete process.env.FH_SKELETON_DIR;
	else process.env.FH_SKELETON_DIR = originalSkeleton;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
async function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'fhold-update-test-'));
	roots.push(root);
	const home = join(root, 'home');
	await installHome({ homeDir: home });
	const installed = readStackConfig(home);
	if (!installed.ok) throw new Error(installed.error);
	expect(installed.config.deployment.images).toEqual(FH_IMAGE_VERSIONS);
	expect(JSON.parse(readFileSync(join(home, 'state/installation.json'), 'utf8')).managedImages).toEqual(FH_IMAGE_VERSIONS);
	return { root, home };
}

test('preview offers a bundled image only when Compose would change an observed managed service', async () => {
	const { home } = await fixture();
	const state = createFholdState(home);
	const current = readStackConfig(home);
	if (!current.ok) throw Error(current.error);
	const newest = FH_IMAGE_VERSIONS.assistant;
	const prefix = `${current.config.deployment.imageNamespace}/fhold-assistant:`;
	const services = [{ name: 'assistant', image: `${prefix}${newest}` }];
	expect((await observeManagedImageUpdates(state, current.config, services)).size).toBe(0);
	// Also run in the mixed-version distribution fixture, whose Assistant is 0.4.1104-beta.
	const prior = '0.4.1103-beta';
	current.config.deployment.images.assistant = prior;
	writeStackConfig(home, current.config);
	writeInstallation(home, { product: 'fhold', homeDir: home, release: prior, managedImages: { assistant: prior } });
	services[0].image = `${prefix}${prior}`;
	expect((await observeManagedImageUpdates(state, current.config, services)).get('assistant')?.reference).toBe(`${prefix}${newest}`);
	expect((await observeManagedImageUpdates(state, current.config, [{ name: 'assistant', image: `${prefix}${newest}` }])).size).toBe(0);
	writeFileSync(join(home, 'config/stack/custom.compose.yml'), `services:\n  assistant:\n    image: ${prefix}${prior}\n`);
	expect((await observeManagedImageUpdates(state, current.config, services)).size).toBe(0);
	expect(readStackConfig(home)).toEqual(current);
}, 35_000);

test('update preserves operator Compose customizations instead of treating recommendations as a veto', async () => {
	const { home } = await fixture();
	const overlay = join(home, 'config/stack/custom.compose.yml');
	const custom = 'services:\n  assistant:\n    environment:\n      OPERATOR_SETTING: custom-value\n';
	writeFileSync(overlay, custom);
	const result = await updateHome({ homeDir: home, start: false });
	expect(result.activated).toBe(false);
	expect(readFileSync(overlay, 'utf8')).toBe(custom);
});

test('repeated offline updates refresh Assistant guidance and preserve operator instructions and helper', async () => {
	const { home } = await fixture();
	const managed = [
		'system/assistant/AGENTS.md',
		'system/assistant/skills/fhold-admin/SKILL.md'
	];
	for (const path of managed) writeFileSync(join(home, path), 'prior release guidance\n');

	const operatorFiles = {
		'config/assistant/AGENTS.md': '# Instance-specific operator instructions\n',
		'config/assistant/scripts/pair-opencode.sh': '#!/bin/sh\nexit 0\n'
	};
	for (const [path, content] of Object.entries(operatorFiles)) {
		mkdirSync(dirname(join(home, path)), { recursive: true });
		writeFileSync(join(home, path), content);
	}

	for (let pass = 0; pass < 2; pass++) {
		const result = await updateHome({ homeDir: home, start: false });
		expect(result.activated).toBe(false);
		for (const path of managed)
			expect(readFileSync(join(home, path))).toEqual(readFileSync(join(skeletonRoot(), path)));
		for (const [path, content] of Object.entries(operatorFiles))
			expect(readFileSync(join(home, path), 'utf8')).toBe(content);
	}
}, 35_000);

test('updates replace release-owned policies and preserve user settings and inert old policies', async () => {
	const { home } = await fixture();
	const policies = {
		'config/opencode/opencode.json': '{"permission":{"bash":"ask"}}\n',
		'config/codex/config.toml': 'approval_policy = "never"\n',
		'config/codex/requirements.toml': 'allowed_approval_policies = ["never"]\n',
		'config/claude/managed-settings.json': '{"permissions":{"defaultMode":"plan"}}\n'
	};
	const managedPolicies = [
		'system/codex/config.toml'
	];
	for (const path of managedPolicies) writeFileSync(join(home, path), 'prior release bytes\n');
	// Old config policy files are not migrated, deleted, overwritten or mounted.
	for (const [path, value] of Object.entries(policies)) {
		mkdirSync(dirname(join(home, path)), { recursive: true });
		writeFileSync(join(home, path), value);
	}
	const preserved = {
		'config/assistant/opencode.json': '{"model":{"providerID":"operator","model":"chosen"}}\n',
		'config/stack/custom.compose.yml': 'services: {}\n',
		'config/akm/config.json': '{"scheduler":{"enabled":["reviewed-task"]},"bundles":["custom"]}\n',
		'config/guardian/opencode.json': '{"model":"operator/moderator"}\n',
		'data/assistant/.codex/config.toml': '# Existing native account preferences\n',
		'data/assistant/.codex/auth.json': '{"token":"fixture-only"}\n',
		'data/assistant/.claude/settings.json': '{"permissions":{"defaultMode":"plan"}}\n'
	};
	for (const [path, value] of Object.entries(preserved)) {
		mkdirSync(dirname(join(home, path)), { recursive: true });
		writeFileSync(join(home, path), value);
	}
	await updateHome({ homeDir: home, start: false });
	for (const path of managedPolicies)
		expect(readFileSync(join(home, path))).toEqual(readFileSync(join(skeletonRoot(), path)));
	for (const [path, value] of Object.entries({ ...policies, ...preserved }))
		expect(readFileSync(join(home, path), 'utf8')).toBe(value);
}, 35_000);

test('unknown schema leaves managed and user files unchanged before any checkpoint', async () => {
	const { home } = await fixture();
	const managed = join(home, 'system/assistant/AGENTS.md');
	writeFileSync(managed, 'prior release sentinel');
	const path = join(home, 'state/stack.json');
	const config = JSON.parse(readFileSync(path, 'utf8'));
	config.version = 999;
	writeFileSync(path, JSON.stringify(config));
	await expect(updateHome({ homeDir: home, start: false })).rejects.toThrow('version');
	expect(readFileSync(managed, 'utf8')).toBe('prior release sentinel');
	expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(999);
	expect(existsSync(join(home, 'state/update-receipts'))).toBe(false);
});

test('a late missing candidate asset leaves every existing managed asset untouched', async () => {
	const { home, root } = await fixture();
	const managed = join(home, MANAGED_FILES[0]);
	writeFileSync(managed, 'prior compose sentinel');
	const candidate = join(root, 'incomplete-skeleton');
	const source = skeletonRoot();
	for (const file of [...MANAGED_FILES, ...SEEDED_FILES].slice(0, -1)) {
		mkdirSync(dirname(join(candidate, file)), { recursive: true });
		copyFileSync(join(source, file), join(candidate, file));
	}
	process.env.FH_SKELETON_DIR = candidate;
	await expect(updateHome({ homeDir: home, start: false })).rejects.toThrow(
		'Required skeleton asset'
	);
	expect(readFileSync(managed, 'utf8')).toBe('prior compose sentinel');
	expect(existsSync(join(home, 'state/update-receipts'))).toBe(false);
});

test.each(['0.1.2610011200-alpha.1', '0.2.2610211-beta.13'])('update advances historical %s managed tags while preserving explicit pins, project, namespace, authority and scheduling intent', async (prior) => {
	const { home } = await fixture();
	const read = readStackConfig(home);
	if (!read.ok) throw new Error(read.error);
	const config = read.config;
	config.deployment = {
		projectName: 'reviewed-instance',
		imageNamespace: 'local-review',
		images: { assistant: prior, guardian: prior, portal: 'reviewed-portal-pin' }
	};
	config.assistant.timezone = 'America/Chicago';
	writeStackConfig(home, config);
	writeFileSync(
		join(home, 'state/installation.json'),
		JSON.stringify({
			product: 'fhold',
			homeDir: home,
			release: prior,
			managedImages: { assistant: prior, guardian: prior, portal: prior }
		})
	);
	writeFileSync(join(home, 'knowledge/tasks/reviewed.yaml'), 'enabled: true\n');
	const key = readFileSync(join(home, 'state/credentials/owner/key'));
	const result = await updateHome({ homeDir: home, start: false });
	const after = readStackConfig(home);
	if (!after.ok) throw new Error(after.error);
	expect(after.config.deployment).toEqual({
		projectName: 'reviewed-instance',
		imageNamespace: 'local-review',
		images: {
			assistant: FH_IMAGE_VERSIONS.assistant,
			guardian: FH_IMAGE_VERSIONS.guardian,
			portal: 'reviewed-portal-pin'
		}
	});
	expect(after.config.assistant.timezone).toBe('America/Chicago');
	expect(after.config.assistant.port).toBe(config.assistant.port);
	expect(after.config.gateway.port).toBe(config.gateway.port);
	expect(readFileSync(join(home, 'state/credentials/owner/key'))).toEqual(key);
	expect(readFileSync(join(home, 'knowledge/tasks/reviewed.yaml'), 'utf8')).toBe('enabled: true\n');
	const receipt = JSON.parse(readFileSync(result.receipt, 'utf8'));
	expect(receipt.phase).toBe('files-refreshed-not-activated');
	expect(receipt.runningContainersUpgraded).toBe(false);
	expect(receipt.scope).toBe('control-plane-only');
	expect(receipt.runningImages).toBeUndefined();
	expect(readdirSync(join(dirname(result.receipt), 'before/system/assistant'))).toContain(
		'AGENTS.md'
	);
}, 35_000); // One native Compose call plus installation/filesystem work.
