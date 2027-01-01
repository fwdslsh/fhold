import { afterEach, describe, expect, it } from 'bun:test';
import {
	existsSync,
	mkdtempSync,
	statSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyHomeSeed } from './seed.js';
import { ensureHomeDirs } from './foundation.js';
import {
	classifyInstall,
	createFholdState,
	ensureRuntime,
	markInstalled,
	requireInstall
} from './state.js';
import { installHome } from './install.js';
import { FH_RELEASE_VERSION } from './release.js';
import { readStackConfig } from './stack-config.js';
import { nativePreferencesFile } from './provider-files.js';

const roots: string[] = [];
const originalHome = process.env.FH_HOME;
const originalRepo = process.env.FH_REPO_ROOT;
const originalProjectName = process.env.FH_PROJECT_NAME;

afterEach(() => {
	if (originalHome === undefined) delete process.env.FH_HOME;
	else process.env.FH_HOME = originalHome;
	if (originalRepo === undefined) delete process.env.FH_REPO_ROOT;
	else process.env.FH_REPO_ROOT = originalRepo;
	if (originalProjectName === undefined) delete process.env.FH_PROJECT_NAME;
	else process.env.FH_PROJECT_NAME = originalProjectName;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('fhold clean install boundary', () => {
	it('creates an independent private keyring unlock secret and preserves it on update', async () => {
		const home = mkdtempSync(join(tmpdir(), 'fhold-keyring-secret-'));
		roots.push(home);
		await installHome({ homeDir: home, automaticPorts: false });
		const file = join(home, 'state/secrets/fhold_keyring_password');
		const password = readFileSync(file, 'utf8');
		expect(password).toMatch(/^[a-f0-9]{64}$/);
		expect(password).not.toBe(readFileSync(join(home, 'state/secrets/fhold_opencode_password'), 'utf8').trim());
		if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
		ensureRuntime(createFholdState(home));
		expect(readFileSync(file, 'utf8')).toBe(password);
	});
	it('derives the native preferences mount filename with OpenCode precedence', async () => {
		const root = mkdtempSync(join(tmpdir(), 'fhold-native-preferences-'));
		roots.push(root);
		const home = join(root, 'home');
		await installHome({ homeDir: home, automaticPorts: false });
		const state = createFholdState(home);
		expect(nativePreferencesFile(home)).toBe('opencode.json');
		writeFileSync(join(home, 'config/assistant/config.json'), '{}\n');
		expect(nativePreferencesFile(home)).toBe('opencode.json');
		writeFileSync(join(home, 'config/assistant/opencode.jsonc'), '// native preferences\n{}\n');
		ensureRuntime(state);
		expect(nativePreferencesFile(home)).toBe('opencode.jsonc');
		expect(readFileSync(join(home, 'state/stack.env'), 'utf8')).toContain('FH_OPENCODE_PREFERENCES_FILE=opencode.jsonc');
		const original = readFileSync(join(home, 'config/assistant/opencode.json'), 'utf8');
		expect(original).toContain('https://opencode.ai/config.json');
	});

	it('rejects a linked native preferences file instead of granting a writable host escape', async () => {
		if (process.platform === 'win32') return;
		const root = mkdtempSync(join(tmpdir(), 'fhold-native-preferences-link-'));
		roots.push(root);
		const home = join(root, 'home');
		await installHome({ homeDir: home, automaticPorts: false });
		const outside = join(root, 'outside.json');
		writeFileSync(outside, '{}\n');
		symlinkSync(outside, join(home, 'config/assistant/opencode.jsonc'));
		expect(() => nativePreferencesFile(home)).toThrow(/unsafe component/);
		expect(readFileSync(outside, 'utf8')).toBe('{}\n');
	});
	it('refuses symlinked runtime directories instead of escaping FH_HOME', () => {
		if (process.platform === 'win32') return;
		const root = mkdtempSync(join(tmpdir(), 'fhold-symlink-'));
		roots.push(root);
		const home = join(root, 'home');
		const outside = join(root, 'outside');
		mkdirSync(home);
		mkdirSync(outside);
		symlinkSync(outside, join(home, 'state'));
		expect(() => ensureHomeDirs(home)).toThrow('Refusing non-directory or symlink in FH_HOME');
	});

	it('refuses nested seed symlinks instead of writing managed files outside FH_HOME', async () => {
		if (process.platform === 'win32') return;
		const root = mkdtempSync(join(tmpdir(), 'fhold-seed-symlink-'));
		roots.push(root);
		const home = join(root, 'home');
		const outside = join(root, 'outside');
		process.env.FH_REPO_ROOT = join(import.meta.dir, '../../../..');
		ensureHomeDirs(home);
		mkdirSync(outside);
		symlinkSync(outside, join(home, 'system', 'assistant', 'agents'));
		await expect(applyHomeSeed(home)).rejects.toThrow('unsafe component');
		expect(existsSync(join(outside, 'remote.md'))).toBe(false);
	});

	it('classifies a nonempty unmanaged home as incompatible without mutating its files', () => {
		const root = mkdtempSync(join(tmpdir(), 'fhold-migration-'));
		roots.push(root);
		const home = join(root, 'home');
		process.env.FH_HOME = home;
		process.env.FH_REPO_ROOT = join(import.meta.dir, '../../../..');
		mkdirSync(join(home, 'system', 'stack'), { recursive: true });
		mkdirSync(join(home, 'config', 'stack'), { recursive: true });
		mkdirSync(join(home, 'state'), { recursive: true });
		writeFileSync(join(home, 'system', 'stack', 'unmanaged.compose.yml'), 'unmanaged: true\n');
		writeFileSync(join(home, 'config', 'stack', 'custom.compose.yml'), 'user: sentinel\n');
		writeFileSync(
			join(home, 'state', 'stack.env'),
			'FH_UID=1000\nFH_GID=1000\nFH_SETUP_COMPLETE=true\nFH_ENABLED_ADDONS=gateway\n'
		);

		expect(classifyInstall(home)).toBe('incompatible_home');
		expect(readFileSync(join(home, 'system', 'stack', 'unmanaged.compose.yml'), 'utf8')).toBe(
			'unmanaged: true\n'
		);
		expect(readFileSync(join(home, 'config', 'stack', 'custom.compose.yml'), 'utf8')).toBe(
			'user: sentinel\n'
		);
		expect(existsSync(join(home, 'system', 'stack', 'stack.compose.yml'))).toBe(false);
		expect(readFileSync(join(home, 'state', 'stack.env'), 'utf8')).toContain('gateway');
	});

	it('says why it cannot open a home', async () => {
		const home = mkdtempSync(join(tmpdir(), 'fhold-reason-'));
		roots.push(home);
		writeFileSync(join(home, 'keep.txt'), 'operator data\n');
		expect(() => requireInstall(home)).toThrow('not an fhold install. For a new install, choose an empty folder');

		rmSync(join(home, 'keep.txt'));
		await installHome({ homeDir: home, automaticPorts: false });
		expect(() => requireInstall(home)).not.toThrow();
		const file = join(home, 'state/stack.json');
		const config = JSON.parse(readFileSync(file, 'utf8'));
		config.assistant.fromTheFuture = true;
		writeFileSync(file, JSON.stringify(config));
		const current = readStackConfig(home);
		if (current.ok) throw new Error('expected an invalid stack config');
		const reason = `Cannot open the fhold home at ${home}: ${current.error}`;
		expect(() => requireInstall(home)).toThrow(reason);

		const receipt = join(home, 'state/installation.json');
		const installation = JSON.parse(readFileSync(receipt, 'utf8'));
		const [core, channel] = FH_RELEASE_VERSION.split('-');
		const [major, minor] = core.split('.').map(Number);
		const prerelease = channel?.match(/^(alpha|beta|rc)\.(\d+)$/);
		const versions: [release: string, newer: boolean][] = [
			['0.4.101-alpha', false],
			[FH_RELEASE_VERSION, false],
			[`${major}.${minor + 1}.0`, true],
			['unknown', false]
		];
		if (prerelease) {
			versions.push([`${core}-${prerelease[1]}.${Number(prerelease[2]) + 1}`, true], [core, true]);
		}
		for (const [release, newer] of versions) {
			writeFileSync(receipt, JSON.stringify({ ...installation, release }));
			expect(() => requireInstall(home)).toThrow(newer
				? `last updated by fhold ${release}, but this tool is ${FH_RELEASE_VERSION}. Update the fhold CLI`
				: reason);
		}
		rmSync(receipt);
		expect(() => requireInstall(home)).toThrow(reason);

		writeFileSync(join(home, 'data/.instance-restore.json'), '{}');
		expect(() => requireInstall(home)).toThrow('a restore into it did not finish');
	});

	it('materializes an empty home as a fresh setup without deleting operator data', async () => {
		const root = mkdtempSync(join(tmpdir(), 'fhold-fresh-'));
		roots.push(root);
		const home = join(root, 'home');
		process.env.FH_HOME = home;
		process.env.FH_REPO_ROOT = join(import.meta.dir, '../../../..');
		mkdirSync(home);
		writeFileSync(join(home, 'keep.txt'), 'operator data\n');
		expect(classifyInstall(home)).toBe('incompatible_home');

		rmSync(join(home, 'keep.txt'));
		expect(classifyInstall(home)).toBe('not_installed');
		await applyHomeSeed(home);
		const state = createFholdState();
		ensureRuntime(state);
		expect(classifyInstall(home)).toBe('setup_incomplete');
		markInstalled(home);
		expect(classifyInstall(home)).toBe('installed');
		expect(readStackConfig(home).ok).toBe(true);
	});

	it('persists an explicit Compose project name for later multi-instance operations', async () => {
		const root = mkdtempSync(join(tmpdir(), 'fhold-project-name-'));
		roots.push(root);
		const home = join(root, 'home');
		process.env.FH_HOME = home;
		process.env.FH_PROJECT_NAME = 'fhold-second';
		process.env.FH_REPO_ROOT = join(import.meta.dir, '../../../..');

		await installHome({ homeDir: home });
		const state = createFholdState();
		ensureRuntime(state);
		expect(readFileSync(join(home, 'state', 'stack.env'), 'utf8')).toContain(
			'FH_PROJECT_NAME=fhold-second'
		);

		process.env.FH_PROJECT_NAME = 'different-project';
		ensureRuntime(state);
		expect(readFileSync(join(home, 'state', 'stack.env'), 'utf8')).toContain(
			'FH_PROJECT_NAME=fhold-second'
		);
	});

	it('rejects an invalid Compose project name before starting Docker', async () => {
		const root = mkdtempSync(join(tmpdir(), 'fhold-invalid-project-'));
		roots.push(root);
		const home = join(root, 'home');
		process.env.FH_HOME = home;
		process.env.FH_PROJECT_NAME = 'Invalid Project';
		process.env.FH_REPO_ROOT = join(import.meta.dir, '../../../..');

		await expect(installHome({ homeDir: home })).rejects.toThrow('deployment');
		expect(existsSync(home)).toBe(false);
	});
});
