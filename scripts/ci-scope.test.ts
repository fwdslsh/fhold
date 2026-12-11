import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeScope, validationPlan, releaseValidationPlan, runtimeImpact } from './ci-scope.mjs';

test('root audit policy changes retain runtime bytes without waiving qualification', () => {
	const before = { version: '0.4.1201-beta', scripts: { audit: 'bun audit' }, packageManager: 'bun@1.4.5' };
	const after = { ...before, version: '0.4.1202-beta', scripts: { audit: 'bun audit --ignore GHSA-fixture' } };
	const impact = (value: unknown) => runtimeImpact(['package.json'], () => JSON.stringify(before), () => JSON.stringify(value));
	expect(impact(after)).toEqual([]);
	expect(changeScope(['package.json'], () => JSON.stringify(before), () => JSON.stringify(after))).toBe('tools');
	expect(releaseValidationPlan('assistant', ['.github/trivy-ignore.yaml']).scope).toBe('full');
	for (const value of [
		{ ...after, packageManager: 'bun@2.0.0' },
		{ ...after, scripts: { ...after.scripts, postinstall: 'node new-installer.js' } },
		{ ...after, scripts: { ...after.scripts, build: 'node new-build.js' } },
		{ ...after, overrides: { 'cross-spawn': '7.1.0' } }
	]) expect(impact(value)).toEqual(['assistant', 'guardian', 'portal', 'bridge']);
});

const all = ['assistant', 'assistant-slim', 'guardian', 'portal'];
const logical = ['assistant', 'guardian', 'portal'];
test('Compose service changes retain unrelated published components', () => {
	const file = 'packages/skeleton/system/stack/stack.compose.yml';
	const source = readFileSync(file, 'utf8');
	const before = Bun.YAML.parse(source) as { services: Record<string, { environment: Record<string, string> }>; networks: Record<string, unknown> };
	for (const [service, component] of [['assistant', 'assistant'], ['guardian', 'guardian'], ['discord', 'portal'], ['slack', 'portal']]) {
		const after = structuredClone(before);
		const changed = after.services[service];
		if (!changed) throw new Error('Missing fixture service');
		changed.environment.SCOPE_FIXTURE = 'changed';
		expect(runtimeImpact([file], () => source, () => JSON.stringify(after))).toEqual([component]);
	}
	const removed = structuredClone(before);
	delete removed.services.guardian;
	expect(runtimeImpact([file], () => source, () => JSON.stringify(removed))).toEqual(['guardian']);
	const shared = structuredClone(before);
	shared.networks.fixture = {};
	expect(runtimeImpact([file], () => source, () => JSON.stringify(shared))).toEqual([...logical, 'bridge']);
	const unknown = structuredClone(before);
	unknown.services.fixture = { environment: {} };
	expect(runtimeImpact([file], () => source, () => JSON.stringify(unknown))).toEqual([...logical, 'bridge']);
	for (const invalid of ['', 'null', '[]', 'services: broken', 'services: [broken', '{}'])
		expect(runtimeImpact([file], () => source, () => invalid)).toEqual([...logical, 'bridge']);
	const invalidService = structuredClone(before);
	(invalidService.services as Record<string, unknown>).assistant = 'broken';
	expect(runtimeImpact([file], () => source, () => JSON.stringify(invalidService))).toEqual([...logical, 'bridge']);
	expect(runtimeImpact([file], () => source, () => source.replaceAll('0.4.1109-beta', '0.4.1110-beta'))).toEqual([]);
});
test('container README changes do not change shipped runtime inputs', () => {
	expect(validationPlan(['containers/guardian/README.md'], () => '', () => '')).toEqual({ scope: 'none', images: [], admin: false });
});
test('release stamps never reduce validation of changes to shared native gates', () => {
	for (const scope of ['assistant', 'tools', 'full'])
		expect(releaseValidationPlan(scope, ['.github/workflows/gates.yml'])).toEqual({
			scope: 'full',
			images: all,
			admin: true
		});
	expect(releaseValidationPlan('assistant', ['containers/assistant/tools/package.json'])).toEqual({
		scope: 'assistant',
		images: ['assistant', 'assistant-slim'],
		admin: true
	});
	expect(releaseValidationPlan('tools', ['packages/cli/src/main.ts'])).toEqual({
		scope: 'tools',
		images: [],
		admin: true
	});
});
const plan = (files: string[]) =>
	validationPlan(
		files,
		() => '{}',
		() => '{}'
	);
test('CI validation and published runtime scope are independent', () => {
	for (const file of [
		'.github/workflows/ci.yml',
		'.github/workflows/gates.yml',
		'.github/workflows/release.yml',
		'scripts/ci-scope.mjs',
		'scripts/smoke-assistant-ci.mjs',
		'scripts/smoke-image.sh'
	]) {
		expect(
			changeScope(
				[file],
				() => '',
				() => ''
			)
		).toBe('tools');
		expect(plan([file]).images).toEqual(all);
	}
	expect(plan(['package.json']).images).toEqual(all);
	expect(plan(['packages/electron/admin/app.js'])).toEqual({
		scope: 'tools',
		images: [],
		admin: true
	});
});
test('docs and lock-only policy cannot suppress runtime Markdown or unknown input checks', () => {
	for (const files of [['docs/guide.md'], ['bun.lock'], ['bun.lock', 'website/index.html']])
		expect(plan(files)).toEqual({ scope: 'none', images: [], admin: false });
	for (const files of [[], ['new-build-input'], ['bun.lock', 'containers/assistant/Dockerfile']])
		expect(plan(files).images).toEqual(all);
	for (const file of [
		'packages/skeleton/system/assistant/skills/example.md',
		'plugins/fhold/prompts/example.md'
	])
		expect(plan([file]).images).toEqual(['assistant', 'assistant-slim']);
	// The credential-custody image smoke executes this guide and its overlay.
	for (const file of ['docs/credential-custody.md', 'docs/examples/credential-custody.compose.yml']) {
		expect(plan([file])).toEqual({ scope: 'full', images: ['assistant', 'assistant-slim'], admin: false });
		// GitHub applies path filters in order: a later positive pattern re-includes.
		for (const event of ['pull_request', 'push']) {
			const paths = workflow('ci').on[event]?.paths ?? [];
			expect(paths.indexOf(file)).toBeGreaterThan(paths.indexOf('!docs/**'));
			expect(paths.indexOf('!docs/**')).toBeGreaterThan(0);
		}
	}
});
test('Admin qualification includes shared code, embedded Skeleton, helpers and install inputs', () => {
	for (const file of [
		'packages/lib/src/hosting/ssh.ts',
		'packages/cli/src/main.ts',
		'packages/skeleton/system/stack/stack.compose.yml',
		'package.json',
		'.github/workflows/admin-desktop-native.yml',
		'scripts/smoke-admin-artifact.mjs'
	])
		expect(plan([file]).admin).toBe(true);
	expect(plan(['bun.lock', 'packages/electron/package.json']).admin).toBe(true);
	expect(plan(['packages/portal/src/adapter.ts']).admin).toBe(false);
});
test('component-owned sources select their images and unknown inputs retain all', () => {
	expect(plan(['packages/portal/src/slack.ts', 'docs/portals/slack.md'])).toEqual({
		scope: 'full',
		images: ['portal'],
		admin: false
	});
	expect(plan(['containers/portal/Dockerfile']).images).toEqual(['portal']);
	for (const file of ['bun.lock', '.github/trivy-ignore.yaml', 'scripts/smoke-image.sh', 'unknown'])
		expect(plan(['packages/portal/src/slack.ts', file]).images).toEqual(all);
	expect(plan(['packages/portal/src/slack.ts', 'packages/guardian/src/server.ts']).images).toEqual([
		'guardian',
		'portal'
	]);
	expect(plan(['packages/portal/package.json']).images).toEqual(['portal']);
	// The runtime ownership proof must be reconsidered if a shipped consumer
	// imports Portal. Integration tests deliberately exercise both sides and
	// are not bundled into the consuming application.
	for (const packageName of ['lib', 'cli', 'electron', 'guardian', 'claude-desktop']) {
		for (const file of new Bun.Glob('**/*.{ts,js,mjs,json}').scanSync({
			cwd: `packages/${packageName}`,
			onlyFiles: true
		})) {
			if (file.includes('node_modules/') || file.includes('dist/')) continue;
			if (/\.test\.(?:ts|js|mjs)$/.test(file)) continue;
			expect(readFileSync(`packages/${packageName}/${file}`, 'utf8')).not.toMatch(
				/(?:from\s*|import\s*\(|require\s*\()\s*['"][^'"]*(?:@fhold\/portal|\/portal\/src)/
			);
		}
	}
	for (const image of ['assistant', 'guardian'])
		expect(readFileSync(`containers/${image}/Dockerfile`, 'utf8')).not.toMatch(
			/COPY[^\n]*(?:packages\/portal\/(?:src|\s|$)|containers\/portal)/
		);
});
test('invalid and shared reachable lock changes fail closed, including declaration-only changes', () => {
	const before = {
		lockfileVersion: 1,
		configVersion: 1,
		workspaces: {
			'packages/lib': { name: '@fhold/lib', dependencies: { first: '1' } },
			'packages/guardian': {
				name: '@fhold/guardian',
				dependencies: { '@fhold/lib': 'workspace:*' }
			}
		},
		packages: {
			'@fhold/lib': ['@fhold/lib@workspace:packages/lib'],
			first: ['first@1', '', {}, 'hash'],
			second: ['second@1', '', {}, 'hash']
		}
	};
	const after = structuredClone(before);
	after.workspaces['packages/lib'].dependencies = { second: '1' } as { first: string };
	expect(
		changeScope(
			['bun.lock'],
			() => JSON.stringify(before),
			() => JSON.stringify(after)
		)
	).toBe('full');
	for (const invalid of ['', '{}', JSON.stringify({ ...before, lockfileVersion: 99 })])
		expect(
			validationPlan(
				['bun.lock', 'packages/electron/package.json'],
				() => JSON.stringify(before),
				() => invalid
			).images
		).toEqual(all);
	expect(
		validationPlan(
			['bun.lock', 'packages/electron/package.json'],
			() => {
				throw Error('missing');
			},
			() => '{}'
		).images
	).toEqual(all);
});
test('PR merge-base, deletions, renames and missing bases select conservative real Git diffs', () => {
	const directory = mkdtempSync(join(tmpdir(), 'fhold-ci-scope-'));
	const script = new URL('./ci-scope.mjs', import.meta.url).pathname;
	const git = (...args: string[]) =>
		execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
	const commit = () => {
		git('add', '.');
		git(
			'-c',
			'user.name=fixture',
			'-c',
			'user.email=fixture@example.invalid',
			'commit',
			'-qm',
			'fixture'
		);
		return git('rev-parse', 'HEAD');
	};
	const inspect = (base: string, head: string, pr = false) =>
		JSON.parse(
			execFileSync(process.execPath, [script], {
				cwd: directory,
				encoding: 'utf8',
				env: {
					...process.env,
					BASE_SHA: base,
					HEAD_SHA: head,
					GITHUB_EVENT_NAME: pr ? 'pull_request' : 'push',
					GITHUB_REF: pr ? 'refs/pull/1/merge' : 'refs/heads/feature',
					GITHUB_OUTPUT: ''
				},
				stdio: ['ignore', 'pipe', 'pipe']
			})
		);
	try {
		git('init', '-q');
		mkdirSync(join(directory, 'packages/electron'), { recursive: true });
		writeFileSync(join(directory, 'packages/electron/app.js'), 'original');
		writeFileSync(join(directory, 'runtime-input'), 'runtime');
		const base = commit();
		git('checkout', '-qb', 'feature');
		writeFileSync(join(directory, 'packages/electron/app.js'), 'changed');
		const head = commit();
		git('checkout', '-qb', 'advanced-base', base);
		writeFileSync(join(directory, 'runtime-input'), 'new base runtime');
		const advanced = commit();
		expect(inspect(advanced, head, true).scope).toBe('tools');
		expect(inspect(advanced, head).images).toEqual(all);
		git('rm', 'runtime-input');
		const deleted = commit();
		expect(inspect(advanced, deleted).images).toEqual(all);
		git('mv', 'packages/electron/app.js', 'unknown-runtime');
		const renamed = commit();
		expect(inspect(deleted, renamed).images).toEqual(all);
		for (const missing of ['', '0'.repeat(40), 'missing-ref'])
			expect(inspect(missing, head)).toEqual({ scope: 'full', images: all, admin: true });
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

type Workflow = {
	on: Record<string, { types?: string[]; branches?: string[]; paths?: string[] }>;
	concurrency: { group: string };
	jobs: Record<
		string,
		{
			name?: string;
			if?: string;
			needs?: string;
			with?: Record<string, string>;
			strategy?: { matrix: { image: string; platform: string; include?: Array<Record<string, string>> } };
			steps?: Array<{
				name?: string;
				run?: string;
				if?: string;
				uses?: string;
				with?: Record<string, string>;
			}>;
		}
	>;
};
const workflow = (name: string) =>
	Bun.YAML.parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as Workflow;
test('native desktop waits for ready PRs and remains manually dispatchable', () => {
	const yaml = workflow('admin-desktop-native');
	expect(yaml.on.pull_request.types).toEqual([
		'opened',
		'synchronize',
		'reopened',
		'ready_for_review',
		'edited'
	]);
	expect(Object.hasOwn(yaml.on, 'workflow_dispatch')).toBe(true);
	expect(yaml.jobs.desktop.if).toContain('!github.event.pull_request.draft');
});
test('product CI runs before merge and for release candidates, never on a main push', () => {
	const yaml = workflow('ci');
	expect(yaml.on.pull_request.types).toEqual([
		'opened',
		'synchronize',
		'reopened',
		'ready_for_review',
		'edited'
	]);
	expect(yaml.on.push.branches).toEqual(['release/**']);
	// Publication without reusable evidence still runs the shared full gate.
	expect(workflow('release').jobs.gates.with?.candidate).toBe(true);
});
test('base retarget runs scope checks; title/body edits neither build nor cancel real checks', () => {
	for (const name of ['ci', 'pr-admin', 'admin-desktop-native']) {
		const yaml = workflow(name);
		expect(yaml.on.pull_request.types).toContain('edited');
		expect(yaml.jobs.scope.if).toBe(
			"github.event.action != 'edited' || github.event.changes.base != null"
		);
		expect(yaml.jobs.scope.name).toBe(
			"${{ github.event.action == 'edited' && !github.event.changes.base && 'Ignored text edit' || 'scope' }}"
		);
		expect(yaml.concurrency.group).toContain(
			"github.event.action == 'edited' && !github.event.changes.base && github.run_id"
		);
		expect(yaml.jobs.scope.steps?.some((step) => step.run === 'bun scripts/ci-scope.mjs')).toBe(
			true
		);
		expect(yaml.jobs.scope.steps?.some((step) => step.with?.['fetch-depth'] === 0)).toBe(true);
	}
	for (const [name, job] of [
		['pr-admin', 'appimage'],
		['admin-desktop-native', 'desktop']
	]) {
		expect(workflow(name).jobs[job].needs).toBe('scope');
		expect(workflow(name).jobs[job].if).toContain("needs.scope.outputs.admin == 'true'");
		expect(workflow(name).jobs[job].if).toContain('!github.event.pull_request.draft');
		expect(workflow(name).jobs[job].name).toContain(
			"github.event.action == 'edited' && !github.event.changes.base && 'Ignored text edit"
		);
	}
	expect(workflow('pr-admin').jobs.appimage.name).toBe(
		"${{ github.event.action == 'edited' && !github.event.changes.base && 'Ignored text edit (AppImage)' || (needs.scope.outputs.reused == 'true' && 'Qualified candidate Admin reused' || 'Download Linux AppImage (x86_64)') }}"
	);
	expect(workflow('admin-desktop-native').jobs.desktop.name).toBe(
		"${{ github.event.action == 'edited' && !github.event.changes.base && 'Ignored text edit (desktop)' || format('{0} installer and desktop integration', matrix.platform) }}"
	);
});
test('changed Admin inputs run the Admin Chromium renderer suite in every scope', () => {
	const step = workflow('gates').jobs.quality.steps?.find((item) => item.name === 'Qualify the Admin renderer in Chromium');
	expect(step?.if).toBe("inputs.candidate || inputs.scope == 'tools' || inputs.admin");
	expect(workflow('ci').jobs.gates.with?.admin).toBe("${{ needs.scope.outputs.admin == 'true' }}");
});
test('pull requests build AIO on amd64; release candidates build every image on both architectures', () => {
	const yaml = workflow('gates');
	expect(yaml.jobs.images.strategy?.matrix.platform).toBe(
		`\${{ fromJSON(inputs.candidate && '["linux/amd64","linux/arm64"]' || '["linux/amd64"]') }}`
	);
	const select = workflow('ci').jobs.scope.steps?.find((step) => step.name === 'Select the pull request image matrix');
	const pick = (images: string[]) =>
		JSON.parse(
			Bun.spawnSync(['bash', '-c', select?.run?.replace('>> "$GITHUB_OUTPUT"', '') ?? 'false'], {
				env: { ...process.env, IMAGES: JSON.stringify(images) }
			})
				.stdout.toString()
				.trim()
				.replace(/^images=/, '')
		);
	expect(pick(['assistant', 'assistant-slim', 'guardian'])).toEqual(['assistant', 'guardian']);
	expect(pick(['assistant-slim'])).toEqual(['assistant-slim']);
	expect(pick([])).toEqual([]);
});
test('filtered image matrix does not reintroduce omitted images through include entries', () => {
	const yaml = workflow('gates');
	expect(yaml.jobs.images.strategy?.matrix.image).toBe('${{ fromJSON(needs.quality.outputs.images) }}');
	expect(yaml.jobs.images.strategy?.matrix.include).toBeUndefined();
	// AIO runs in its own job after Slim, with the same steps, only when selected.
	const aio = yaml.jobs.assistant;
	expect(aio.strategy?.matrix.image as unknown).toEqual(['assistant']);
	expect(aio.strategy?.matrix.include).toBeUndefined();
	expect(aio.strategy?.matrix.platform).toBe(yaml.jobs.images.strategy?.matrix.platform);
	expect(aio.needs as unknown).toEqual(['quality', 'images']);
	expect(aio.if).toContain("needs.quality.outputs.aio == 'true'");
	expect(aio.name).toBe(yaml.jobs.images.name);
	expect(aio.steps).toEqual(yaml.jobs.images.steps);
	const order = yaml.jobs.quality.steps?.find((step) => step.name?.startsWith('Build AIO after Slim'));
	const split = (images: string[]) =>
		Object.fromEntries(
			Bun.spawnSync(['bash', '-c', (order?.run ?? 'false').replaceAll('>> "$GITHUB_OUTPUT"', '')], {
				env: { ...process.env, IMAGES: JSON.stringify(images) }
			})
				.stdout.toString()
				.trim()
				.split('\n')
				.map((line) => [line.split('=')[0], JSON.parse(line.slice(line.indexOf('=') + 1))])
		);
	expect(split(['assistant', 'assistant-slim', 'guardian', 'portal'])).toEqual({
		images: ['assistant-slim', 'guardian', 'portal'],
		aio: true
	});
	expect(split(['assistant'])).toEqual({ images: [], aio: true });
	expect(split(['portal'])).toEqual({ images: ['portal'], aio: false });
	expect(split([])).toEqual({ images: [], aio: false });
	expect(workflow('ci').jobs.gates.with?.images).toBe(
		"${{ github.event_name == 'pull_request' && needs.scope.outputs.pr_images || needs.scope.outputs.images }}"
	);
	// Publication uses validated stamped scope, not an unchecked PR path filter.
	expect(workflow('release').jobs.gates.with?.images).toBe('${{ needs.validate.outputs.images }}');
	const steps = yaml.jobs.images.steps ?? [];
	expect(steps.find((step) => step.run?.includes('smoke-assistant-ci.mjs'))?.if).toBe(
		"matrix.image == 'assistant' || matrix.image == 'assistant-slim'"
	);
	expect(steps.find((step) => step.name === 'Run image startup and security smoke')?.if).toBe(
		"matrix.image != 'assistant' && matrix.image != 'assistant-slim'"
	);
	expect(steps.find((step) => step.name === 'Retain Assistant suite logs and timings')?.if).toBe(
		"always() && (matrix.image == 'assistant' || matrix.image == 'assistant-slim')"
	);
});
