import { afterEach, describe, expect, it } from 'bun:test';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createFholdState, defaultFholdHome, defaultStackConfig, markInstalled, resolveFholdHome, writeStackConfig } from '@fhold/lib';
import { AdminInstances as Instances, validateInstance } from './admin-instances.js';
import type { AdminTarget } from './admin-types.js';
import { HostingPreferencesStore } from '@fhold/lib';

const homeDir = (target: AdminTarget) => {
	if (target.kind !== 'local') throw new Error('Expected a local instance.');
	return target.homeDir;
};

class AdminInstances extends Instances {
	constructor(profile: string, home: string) { super(home, new HostingPreferencesStore(join(profile, 'hosting.json'))); }
}

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'fhold-instance-test-'));
	roots.push(root);
	return { root, home: join(root, 'default'), profile: join(root, 'profile') };
}

function recentPreferences(...homeDirs: string[]): string {
	return JSON.stringify({
		version: 1,
		connections: [],
		recent: homeDirs.map((homeDir) => ({ kind: 'local-docker', connectionId: 'local', homeDir }))
	});
}

function installed(home: string) {
	mkdirSync(join(home, 'system', 'stack'), { recursive: true });
	writeFileSync(join(home, 'system', 'stack', 'stack.compose.yml'), 'services: {}\n');
	writeStackConfig(home, defaultStackConfig());
}

describe('Admin instance selection', () => {
	it('keeps pins in the native profile without switching assistants', () => {
		const { profile, home } = fixture();
		const instances = new AdminInstances(profile, home);
		const local = { kind: 'local', homeDir: home } as const;
		const remote = {
			kind: 'hosted',
			ref: { kind: 'ssh-docker', connectionId: 'lab', remoteHome: '/opt/stacks/research' }
		} as const;
		installed(home);
		instances.hosting.saveConnection({ kind: 'ssh-docker', id: 'lab', host: 'lab', roots: ['/opt/stacks'] });
		instances.open(local);
		instances.setPinned(local, true);
		instances.setPinned(remote, true);
		instances.setPinned(remote, true);
		expect(instances.current()).toEqual(local);
		expect(instances.welcome().recentInstances.map((item) => item.kind)).toEqual(['local']);
		expect(new AdminInstances(profile, home).welcome().pinnedInstances?.map((item) => item.kind))
			.toEqual(['hosted', 'local']);
		instances.hosting.updateConnection('lab', { kind: 'ssh-docker', id: 'lab', host: 'new-lab', roots: ['/opt/stacks'] });
		expect(new AdminInstances(profile, home).welcome().pinnedInstances?.map((item) => item.kind))
			.toEqual(['local']);
		instances.setPinned(local, false);
		expect(new AdminInstances(profile, home).welcome().pinnedInstances).toBeUndefined();
	});

	it('forgetting a removed/retargeted host closes its view and drops only its recents', () => {
		const {profile,home} = fixture(); const instances = new AdminInstances(profile,home);
		instances.hosting.saveConnection({kind:'ssh-docker',id:'lab',host:'lab',roots:[]});
		instances.open({kind:'hosted',ref:{kind:'ssh-docker',connectionId:'lab',remoteHome:'/remote/agent'}});
		instances.hosting.removeConnection('lab'); instances.forgetConnectionTargets('lab');
		expect(instances.welcome().selectedInstance).toBeUndefined(); expect(instances.welcome().recentInstances).toEqual([]);
		expect(new AdminInstances(profile,home).welcome().selectedInstance).toBeUndefined();
		expect(existsSync(home)).toBe(false);
	});
	it('shares remote targets with the CLI without interpreting remote homes as local paths', () => {
		const { root, profile, home } = fixture();
		const instances = new AdminInstances(profile, home);
		instances.hosting.saveConnection({ kind: 'ssh-docker', id: 'lab', host: 'lab', roots: ['/opt/stacks'] });
		const target = { kind: 'hosted', ref: { kind: 'ssh-docker', connectionId: 'lab', remoteHome: join(root, 'must-not-create') } } as const;
		instances.open(target);
		expect(instances.current()).toEqual(target);
		expect(existsSync(target.ref.remoteHome)).toBe(false);
		expect(instances.hosting.read().recent).toEqual([target.ref]);
		expect(new AdminInstances(profile, home).welcome().selectedInstance).toBeUndefined();
	});
	it('blocks switching during connection discovery even before an instance is selected', async () => {
		const { profile, home } = fixture();
		const instances = new AdminInstances(profile, home);
		let finish!: () => void;
		const discovering = instances.runConnection(() => new Promise<void>(resolve => { finish = resolve; }));
		expect(() => instances.prepareNew({ kind: 'local', homeDir: home })).toThrow('current operation');
		finish(); await discovering;
		instances.prepareNew({ kind: 'local', homeDir: home });
	});
	it('opens on welcome without seeding the default home or writing a profile', () => {
		const { home, profile } = fixture();
		const instances = new AdminInstances(profile, home);
		expect(instances.welcome()).toEqual({
			defaultInstance: { kind: 'local', homeDir: home, available: false },
			instancesDirectory: dirname(resolveFholdHome(defaultFholdHome())),
			recentInstances: []
		});
		expect(() => instances.current()).toThrow('welcome screen');
		expect(existsSync(home)).toBe(false);
		expect(existsSync(profile)).toBe(false);
	});

	it('offers a compatible default by its saved name without opening it or storing another registry', () => {
		const { home, profile } = fixture();
		installed(home);
		const config = defaultStackConfig(home);
		config.deployment.projectName = 'april';
		writeStackConfig(home, config);
		const before = readFileSync(join(home, 'state', 'stack.json'), 'utf8');
		const instances = new AdminInstances(profile, home);
		expect(instances.welcome().defaultInstance).toEqual({ kind: 'local', homeDir: home, name: 'april', available: true });
		expect(instances.welcome().recentInstances).toEqual([]);
		expect(instances.welcome().selectedInstance).toBeUndefined();
		expect(readFileSync(join(home, 'state', 'stack.json'), 'utf8')).toBe(before);
		expect(existsSync(profile)).toBe(false);
	});

	it('retains deduplicated recents across launches without selecting an instance', () => {
		const { root, home, profile } = fixture();
		const other = join(root, 'other');
		installed(home);
		installed(other);
		const alias = process.platform === 'win32' ? join(home, '..', 'default') : join(root, 'alias');
		if (process.platform !== 'win32') symlinkSync(home, alias, 'dir');
		const instances = new AdminInstances(profile, home);
		instances.open({ kind: 'local', homeDir: home });
		instances.open({ kind: 'local', homeDir: other });
		instances.open({ kind: 'local', homeDir: alias });
		expect(instances.welcome().recentInstances.map(homeDir)).toEqual([home, other]);
		const preferences = readFileSync(join(profile, 'hosting.json'), 'utf8');
		const stack = readFileSync(join(home, 'state', 'stack.json'), 'utf8');
		const restarted = new AdminInstances(profile, other);
		expect(() => restarted.current()).toThrow('welcome screen');
		expect(restarted.welcome().selectedInstance).toBeUndefined();
		expect(restarted.welcome().defaultInstance.homeDir).toBe(other);
		expect(restarted.welcome().recentInstances.map(homeDir)).toEqual([home, other]);
		expect(readFileSync(join(profile, 'hosting.json'), 'utf8')).toBe(preferences);
		expect(readFileSync(join(home, 'state', 'stack.json'), 'utf8')).toBe(stack);
	});

	it('starts at the library and preserves an explicit selection across renderer reloads only', () => {
		const { home, profile } = fixture();
		installed(home);
		markInstalled(home);
		const instances = new AdminInstances(profile, home);
		instances.open({ kind: 'local', homeDir: home });
		const restarted = new AdminInstances(profile, home);
		expect(restarted.welcome().selectedInstance).toBeUndefined();
		restarted.open({ kind: 'local', homeDir: home });
		expect(homeDir(restarted.current())).toBe(home);
		restarted.close();
		for (let reload = 0; reload < 3; reload++) {
			expect(restarted.welcome().selectedInstance).toBeUndefined();
			expect(() => restarted.current()).toThrow('welcome screen');
		}
		expect(new AdminInstances(profile, home).welcome().selectedInstance).toBeUndefined();
	});

	it('returns to Welcome for unavailable or incompatible previous homes without opening an older instance or writing data', () => {
		const { root, home } = fixture();
		installed(home);
		const empty = join(root, 'empty');
		const foreign = join(root, 'foreign');
		const broken = join(root, 'broken');
		const file = join(root, 'file');
		mkdirSync(empty);
		mkdirSync(foreign);
		writeFileSync(join(foreign, 'keep.txt'), 'user data');
		installed(broken);
		writeFileSync(join(broken, 'state', 'stack.json'), '{');
		writeFileSync(file, 'not a directory');
		const missing = join(root, 'missing');
		for (const [index, folder] of [missing, empty, foreign, broken, file].entries()) {
			const profile = join(root, `profile-${index}`);
			mkdirSync(profile);
			const preferences = recentPreferences(folder, home);
			writeFileSync(join(profile, 'hosting.json'), preferences);
			// Even a missing default must not silently open fresh setup on launch.
			const instances = new AdminInstances(profile, folder);
			expect(instances.welcome().selectedInstance).toBeUndefined();
			expect(instances.welcome().preferenceError).toBeUndefined();
			expect(instances.welcome().recentInstances.map(homeDir)).toEqual([folder, home]);
			expect(instances.welcome().recentInstances.map((item) => item.available)).toEqual([false, true]);
			expect(instances.welcome().defaultInstance.available).toBe(false);
			expect(readFileSync(join(profile, 'hosting.json'), 'utf8')).toBe(preferences);
		}
		expect(existsSync(missing)).toBe(false);
		expect(existsSync(join(empty, 'state'))).toBe(false);
		expect(existsSync(join(foreign, 'state'))).toBe(false);
		expect(readFileSync(join(foreign, 'keep.txt'), 'utf8')).toBe('user data');
		expect(readFileSync(join(broken, 'state', 'stack.json'), 'utf8')).toBe('{');
		expect(readFileSync(file, 'utf8')).toBe('not a directory');
	});

	it('derives recent labels from current saved names without a second name registry or home writes', () => {
		const { root, home, profile } = fixture();
		installed(home);
		const config = defaultStackConfig(home);
		config.deployment.projectName = 'april';
		writeStackConfig(home, config);
		const instances = new AdminInstances(profile, home);
		instances.open({ kind: 'local', homeDir: home });
		const preferences = readFileSync(join(profile, 'hosting.json'), 'utf8');
		const stack = readFileSync(join(home, 'state', 'stack.json'), 'utf8');
		expect(instances.welcome().recentInstances[0].name).toBe('april');
		expect(instances.welcome().recentInstances[0].available).toBe(true);
		expect(readFileSync(join(home, 'state', 'stack.json'), 'utf8')).toBe(stack);
		expect(readFileSync(join(profile, 'hosting.json'), 'utf8')).toBe(preferences);
		expect(preferences).not.toContain('april');
		expect(preferences).not.toContain('available');
		const missing = join(root, 'missing');
		instances.prepareNew({ kind: 'local', homeDir: missing });
		expect(instances.welcome().recentInstances[0].name).toBeUndefined();
		expect(instances.welcome().recentInstances[0].available).toBe(false);
		expect(existsSync(missing)).toBe(false);
	});

	it('rejects legacy, unrelated, file, relative and unsupported targets without writing to them', () => {
		const { root, home, profile } = fixture();
		mkdirSync(home);
		const sentinel = join(home, 'old-user-data');
		writeFileSync(sentinel, 'keep');
		const instances = new AdminInstances(profile, join(root, 'default'));
		for (const target of [
			null,
			{ kind: 'ssh', homeDir: home },
			{ kind: 'local', homeDir: 'relative' },
			{ kind: 'local', homeDir: home },
			{ kind: 'local', homeDir: sentinel }
		]) {
			expect(() => instances.open(target)).toThrow();
		}
		expect(readFileSync(sentinel, 'utf8')).toBe('keep');
		expect(existsSync(join(home, 'state'))).toBe(false);
		expect(existsSync(profile)).toBe(false);
	});

	it('accepts empty homes but refuses broken configuration and unavailable recent directories', () => {
		const { root, home, profile } = fixture();
		mkdirSync(home);
		expect(validateInstance({ kind: 'local', homeDir: home }).homeDir).toBe(home);
		const broken = join(root, 'broken');
		installed(broken);
		writeFileSync(join(broken, 'state', 'stack.json'), '{');
		expect(() => validateInstance({ kind: 'local', homeDir: broken })).toThrow(
			'not a compatible fhold instance'
		);
		mkdirSync(profile);
		const missing = { kind: 'local', homeDir: join(root, 'missing') };
		writeFileSync(join(profile, 'hosting.json'), recentPreferences(missing.homeDir));
		const instances = new AdminInstances(profile, home);
		expect(() => instances.open(missing)).toThrow('no longer available');
		expect(existsSync(missing.homeDir)).toBe(false);
	});

	it('recovers from corrupt preferences without overwriting them', () => {
		const { home, profile } = fixture();
		installed(home);
		mkdirSync(profile);
		const preferences = join(profile, 'hosting.json');
		writeFileSync(preferences, '{');
		const instances = new AdminInstances(profile, home);
		expect(instances.welcome().preferenceError).toContain('could not be loaded');
		expect(readFileSync(preferences, 'utf8')).toBe('{');
		instances.open({ kind: 'local', homeDir: home });
		expect(instances.current()).toEqual({ kind: 'local', homeDir: home });
		expect(instances.welcome().preferenceError).toContain('not overwritten');
		expect(readFileSync(preferences, 'utf8')).toBe('{');
	});

	it('blocks switching during in-flight work, releases on error and never changes global FH_HOME', async () => {
		const { root, home, profile } = fixture();
		const before = process.env.FH_HOME;
		const instances = new AdminInstances(profile, home);
		instances.prepareNew({ kind: 'local', homeDir: home });
		let finish!: () => void;
		const running = instances.run(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				})
		);
		expect(() => instances.open({ kind: 'local', homeDir: join(root, 'other') })).toThrow(
			'current operation'
		);
		expect(() => instances.close()).toThrow('current operation');
		expect(() => instances.prepareNew({ kind: 'local', homeDir: join(root, 'new') })).toThrow(
			'current operation'
		);
		finish();
		await running;
		await expect(
			instances.run(() => {
				throw new Error('failed');
			})
		).rejects.toThrow('failed');
		installed(join(root, 'other'));
		instances.open({ kind: 'local', homeDir: join(root, 'other') });
		expect(createFholdState(homeDir(instances.current())).homeDir).toBe(join(root, 'other'));
		expect(process.env.FH_HOME).toBe(before);
		instances.close();
		expect(instances.welcome().selectedInstance).toBeUndefined();
	});

	it('keeps opening an existing instance separate from preparing a new folder', () => {
		const { root, home, profile } = fixture();
		mkdirSync(home);
		const instances = new AdminInstances(profile, home);
		for (const homeDir of [home, join(root, 'missing')]) {
			expect(() => instances.open({ kind: 'local', homeDir })).toThrow('Use Set up a new agent');
			expect(instances.welcome().selectedInstance).toBeUndefined();
			expect(existsSync(profile)).toBe(false);
		}
		instances.prepareNew({ kind: 'local', homeDir: home, name: 'april' });
		expect(homeDir(instances.current())).toBe(home);
		expect(instances.setupName).toBe('april');
		expect(existsSync(join(home, 'state'))).toBe(false);
	});

	it('prepares an empty or nonexistent new folder without installing or creating it', () => {
		const { root, home, profile } = fixture();
		const instances = new AdminInstances(profile, home);
		const empty = join(root, 'empty');
		mkdirSync(empty);
		for (const folder of [empty, join(root, 'new-parent', 'new-instance')]) {
			instances.prepareNew({ kind: 'local', homeDir: folder });
			expect(homeDir(instances.current())).toBe(folder);
			expect(existsSync(join(folder, 'state'))).toBe(false);
		}
		expect(existsSync(join(root, 'new-parent'))).toBe(false);
	});

	it('keeps a new setup name separate from saved instance identity and honors a custom folder', () => {
		const { root, home, profile } = fixture();
		const folder = join(root, 'custom-folder');
		const instances = new AdminInstances(profile, home);
		instances.prepareNew({ kind: 'local', homeDir: folder, name: 'april' });
		expect(homeDir(instances.current())).toBe(folder);
		expect(instances.setupName).toBe('april');
		expect(existsSync(folder)).toBe(false);
		for (const name of ['', '../april', 'April'])
			expect(() => instances.prepareNew({ kind: 'local', homeDir: join(root, 'other'), name })).toThrow('instance name');
		expect(instances.setupName).toBe('april');
		instances.close();
		expect(instances.setupName).toBeUndefined();
	});

	it('refuses new setup on installed, populated or file targets without changing selection or preferences', () => {
		const { root, home, profile } = fixture();
		installed(home);
		const populated = join(root, 'populated');
		mkdirSync(populated);
		const sentinel = join(populated, 'authored.txt');
		writeFileSync(sentinel, 'keep');
		const instances = new AdminInstances(profile, home);
		instances.open({ kind: 'local', homeDir: home });
		const preferences = readFileSync(join(profile, 'hosting.json'), 'utf8');
		const targets = [home, populated, sentinel, 'relative'];
		if (process.platform !== 'win32') {
			const alias = join(root, 'alias');
			symlinkSync(home, alias, 'dir');
			targets.push(alias);
		}
		for (const folder of targets) {
			expect(() => instances.prepareNew({ kind: 'local', homeDir: folder })).toThrow();
			expect(homeDir(instances.current())).toBe(home);
			expect(readFileSync(join(profile, 'hosting.json'), 'utf8')).toBe(preferences);
		}
		expect(readFileSync(sentinel, 'utf8')).toBe('keep');
		expect(existsSync(join(populated, 'state'))).toBe(false);
	});

	it('requires an explicit fresh-setup action to reuse a missing recent folder', () => {
		const { root, home, profile } = fixture();
		mkdirSync(profile);
		const missing = { kind: 'local' as const, homeDir: join(root, 'missing') };
		writeFileSync(join(profile, 'hosting.json'), recentPreferences(missing.homeDir));
		const instances = new AdminInstances(profile, home);
		expect(() => instances.open(missing)).toThrow('no longer available');
		instances.prepareNew(missing);
		expect(instances.current()).toEqual(missing);
		expect(existsSync(missing.homeDir)).toBe(false);
	});
});
