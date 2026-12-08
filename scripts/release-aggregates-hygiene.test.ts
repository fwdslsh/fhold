import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	CLI_BINARIES,
	checksumFor,
	expectedAdminAssets,
	expectedClaudeExtensionAsset,
	readElectronProductName,
	requiredReleaseAssets,
	validateReleaseAssets,
	writeReleaseAssetManifest
} from './validate-release-assets.mjs';

const ROOT = join(import.meta.dir, '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');

type Manifest = {
	private?: boolean;
	license?: string;
	workspaces?: string[];
	scripts?: Record<string, string>;
};

function readJson(relPath: string): Manifest {
	return JSON.parse(readFileSync(join(ROOT, relPath), 'utf8')) as Manifest;
}

describe('product package boundary', () => {
	test('owned source, extension and image metadata use MIT consistently', () => {
		const root = readJson('package.json');
		const manifests = [
			'package.json',
			...(root.workspaces ?? []).map((workspace) => `${workspace}/package.json`),
			'packages/claude-desktop/manifest.json'
		];
		for (const manifest of manifests) expect(readJson(manifest).license, manifest).toBe('MIT');
		expect(readFileSync(join(ROOT, 'LICENSE'), 'utf8')).toStartWith('MIT License\n');
		for (const image of ['assistant', 'guardian', 'portal']) {
			expect(readFileSync(join(ROOT, 'containers', image, 'Dockerfile'), 'utf8')).toContain(
				'org.opencontainers.image.licenses="MIT"'
			);
		}
	});

	test('direct developer activation never pulls local-only images and preserves source builds', () => {
		const scripts = readJson('package.json').scripts ?? {};
		expect(scripts['dev:build']).toContain('up --pull never --build');
		expect(readFileSync(join(ROOT, 'compose.dev.yml'), 'utf8')).toContain(
			'up --pull never --build -d'
		);
	});

	test('the root check covers every active package', () => {
		const check = readJson('package.json').scripts?.check ?? '';
		for (const packageName of ['lib', 'guardian', 'portal', 'cli', 'electron', 'claude-desktop']) {
			expect(check).toContain(`packages/${packageName}`);
		}
	});

	for (const packagePath of [
		'packages/lib/package.json',
		'packages/cli/package.json',
		'packages/skeleton/package.json',
		'packages/guardian/package.json',
		'packages/portal/package.json',
		'packages/electron/package.json',
		'packages/claude-desktop/package.json'
	]) {
		test(`${packagePath} is source-only`, () => {
			expect(readJson(packagePath).private).toBe(true);
		});
	}
});

describe('release manifest', () => {
	const release = JSON.parse(readFileSync(join(ROOT, '.github/release-manifest.json'), 'utf8')) as {
		manifests: string[];
		compose: string[];
	};

	test('lists every versioned manifest once', () => {
		expect(new Set(release.manifests).size).toBe(release.manifests.length);
		expect(release.manifests).toContain('packages/electron/package.json');
		expect(release.manifests).toContain('packages/claude-desktop/manifest.json');
		expect(release.manifests).toContain('plugins/fhold/.claude-plugin/plugin.json');
		expect(release.manifests).toContain('plugins/fhold/.codex-plugin/plugin.json');
		expect(release.compose).toEqual(['packages/skeleton/system/stack/stack.compose.yml']);
	});

	test('every listed manifest exists on disk', () => {
		for (const manifest of release.manifests) {
			expect(existsSync(join(ROOT, manifest))).toBe(true);
		}
	});

	test('native fhold plugin caches track the product release', () => {
		const version = JSON.parse(
			readFileSync(join(ROOT, 'packages/skeleton/package.json'), 'utf8')
		).version;
		for (const harness of ['claude', 'codex']) {
			const plugin = JSON.parse(
				readFileSync(join(ROOT, `plugins/fhold/.${harness}-plugin/plugin.json`), 'utf8')
			);
			expect(plugin.version).toBe(version);
		}
	});
});

describe('release workflows', () => {
	test('runtime image scans retain raw findings and only approved, scoped expiring exceptions', () => {
		const exceptions = Bun.YAML.parse(
			readFileSync(join(ROOT, '.github/trivy-ignore.yaml'), 'utf8')
		) as { vulnerabilities: Array<Record<string, unknown>> };
		expect(Object.keys(exceptions)).toEqual(['vulnerabilities']);
		expect(exceptions.vulnerabilities.map((entry) => entry.id)).toEqual([
			'CVE-2026-137197',
			'CVE-2026-140118',
			'CVE-2026-140119',
			'CVE-2026-140229',
			'CVE-2026-137198',
			'CVE-2026-137199',
			'CVE-2026-140230',
			'CVE-2026-140231',
			'CVE-2026-140234',
			'CVE-2026-140235',
			'CVE-2026-140236',
			'CVE-2026-140238',
			'CVE-2026-140239',
			'CVE-2026-140240',
			'CVE-2026-140241',
			'CVE-2026-140242',
			'CVE-2026-140244',
			'CVE-2026-140245',
			'CVE-2026-140246',
			'CVE-2026-140247',
			'CVE-2026-140248',
			'CVE-2026-140249',
			'CVE-2026-140250',
			'CVE-2026-140251',
			'CVE-2026-140252'
		]);
		const audit = readJson('package.json').scripts?.audit || '';
		for (const entry of exceptions.vulnerabilities) {
			expect(entry.expired_at).toBe(
				['CVE-2026-137197', 'CVE-2026-140118', 'CVE-2026-140119', 'CVE-2026-140229'].includes(String(entry.id))
					? '2027-01-07' : '2027-01-03'
			);
			const advisory = String(entry.statement).match(/GHSA-[a-z0-9-]+/)?.[0];
			expect(advisory).toBeDefined();
			if (entry.id === 'CVE-2026-140242') {
				expect(advisory).toBe('GHSA-ph3c-p786-j4rp');
				expect(audit).not.toContain(`--ignore ${advisory}`);
				expect(entry.paths).toEqual([
					'usr/local/lib/node_modules/npm/node_modules/tar/package.json'
				]);
				expect(entry.purls).toEqual(['pkg:npm/tar@7.5.22']);
				continue;
			}
			expect(audit).toContain(`--ignore ${advisory}`);
			if (entry.id === 'CVE-2026-137197') {
				expect(entry.purls).toEqual(['pkg:npm/cross-spawn@7.0.6', 'pkg:npm/cross-spawn@7.1.0']);
				continue;
			}
			expect(entry.purls).toEqual(
				['CVE-2026-137198', 'CVE-2026-137199'].includes(String(entry.id))
					? ['pkg:npm/cross-spawn@7.0.6']
					: ['pkg:npm/tar@7.5.22', 'pkg:npm/tar@7.5.24']
			);
		}
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8')) as {
			jobs: {
				images: {
					steps: Array<{
						uses?: string;
						env?: Record<string, string>;
						with?: Record<string, unknown>;
					}>;
				};
			};
		};
		const scans = workflow.jobs.images.steps.filter((step) =>
			step.uses?.startsWith('aquasecurity/trivy-action@')
		);
		expect(scans).toHaveLength(3);
		for (const step of scans) {
			expect(step.env?.TRIVY_IGNOREFILE).toBe(
				step.with?.['exit-code'] === '0' ? undefined : '.github/trivy-ignore.yaml'
			);
		}
		expect(scans[1]?.with).toMatchObject({
			severity: 'CRITICAL',
			'ignore-unfixed': false,
			'exit-code': '1'
		});
		expect(scans[2]?.with).toMatchObject({
			severity: 'HIGH',
			'ignore-unfixed': true,
			'exit-code': '1'
		});
	});

	test('unprivileged CI also runs for contributors in forks', () => {
		const ci = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8')) as {
			permissions: Record<string, string>;
			jobs: { gates: { if?: string; uses: string; secrets?: unknown } };
		};
		expect(ci.permissions).toEqual({ contents: 'read', actions: 'read' });
		expect(ci.jobs.gates.if).toBe(
			"needs.scope.outputs.scope != 'none' && needs.scope.outputs.reused != 'true'"
		);
		const secrets = ci.jobs.gates.secrets as Record<string, string>;
		expect(Object.keys(secrets).sort()).toEqual(['DOCKERHUB_TOKEN', 'DOCKERHUB_USERNAME']);
		for (const expression of Object.values(secrets)) {
			expect(expression).toContain("github.repository == 'fwdslsh/fhold'");
			expect(expression).toContain("github.event_name == 'push'");
			expect(expression).toContain("startsWith(github.ref, 'refs/heads/release/')");
		}
		expect(ci.jobs.gates.uses).toBe('./.github/workflows/gates.yml');
	});

	test('all workflows parse as YAML', () => {
		for (const file of readdirSync(WORKFLOWS).filter((name) => name.endsWith('.yml'))) {
			expect(() => Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), 'utf8'))).not.toThrow();
		}
	});

	test('affected main-target PRs get an independent, unprivileged, smoke-tested Admin download', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'pr-admin.yml'), 'utf8')) as {
			on: Record<
				string,
				{ branches: string[]; types: string[]; paths?: string[]; 'paths-ignore'?: string[] }
			>;
			permissions: Record<string, string>;
			concurrency: { group: string; 'cancel-in-progress': boolean };
			jobs: Record<
				string,
				{
					needs?: unknown;
					steps: Array<{
						id?: string;
						uses?: string;
						run?: string;
						with?: Record<string, unknown>;
					}>;
				}
			>;
		};
		expect(Object.keys(workflow.on)).toEqual(['pull_request']);
		expect(workflow.on.pull_request.branches).toEqual(['main']);
		for (const event of ['opened', 'synchronize', 'reopened', 'edited'])
			expect(workflow.on.pull_request.types).toContain(event);
		expect(workflow.on.pull_request.paths).toBeUndefined();
		expect(workflow.on.pull_request['paths-ignore']).toBeUndefined();
		expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
		expect(workflow.concurrency.group).toContain('github.event.number');
		expect(workflow.concurrency['cancel-in-progress']).toBe(true);
		expect(Object.keys(workflow.jobs)).toEqual(['scope', 'appimage']);
		const job = workflow.jobs.appimage;
		expect(job.needs).toBe('scope');
		const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
		expect(checkout?.with?.ref).toBe('${{ github.event.pull_request.head.sha }}');
		expect(checkout?.with?.['persist-credentials']).toBe(false);
		expect(job.steps.some((step) => step.run === 'bun install --frozen-lockfile')).toBe(true);
		const build = job.steps.findIndex((step) => step.run?.includes('build:linux-x64'));
		const smoke = job.steps.findIndex((step) =>
			step.run?.includes('node scripts/smoke-admin-artifact.mjs')
		);
		const upload = job.steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'));
		expect(build).toBeGreaterThan(-1);
		expect(smoke).toBeGreaterThan(build);
		expect(upload).toBeGreaterThan(smoke);
		expect(job.steps[upload].with).toEqual({
			path: '${{ steps.preview.outputs.path }}',
			archive: false,
			'if-no-files-found': 'error',
			'retention-days': 14
		});
		const preview = job.steps.find((step) => step.id === 'preview');
		expect(preview?.run).toContain(
			'fhold-admin-pr-${PR_NUMBER}-${PR_HEAD_SHA:0:12}-x86_64-linux.AppImage'
		);
		const source = readFileSync(join(WORKFLOWS, 'pr-admin.yml'), 'utf8');
		expect(source).toContain('steps.upload.outputs.artifact-url');
		expect(source).toContain('GITHUB_STEP_SUMMARY');
		expect(source).not.toContain('secrets.');
	});

	test('workflows use the reviewed stable Node 24 and composite action releases', () => {
		const actions = new Set<string>();
		for (const file of readdirSync(WORKFLOWS).filter((name) => name.endsWith('.yml'))) {
			const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), 'utf8')) as {
				jobs: Record<string, { uses?: string; steps?: Array<{ uses?: string }> }>;
			};
			for (const job of Object.values(workflow.jobs)) {
				for (const action of [job.uses, ...(job.steps ?? []).map((step) => step.uses)]) {
					if (action && !action.startsWith('./')) actions.add(action);
				}
			}
		}
		expect([...actions].sort()).toEqual([
			'actions/checkout@v7.0.1',
			'actions/configure-pages@v6.0.0',
			'actions/deploy-pages@v5.0.1',
			'actions/download-artifact@v8.0.2',
			'actions/setup-node@v7.1.0',
			'actions/upload-artifact@v7.0.2',
			'actions/upload-pages-artifact@v5.0.0',
			'aquasecurity/trivy-action@v0.36.0',
			'docker/bake-action@v7.5.0',
			'docker/build-push-action@v7.4.0',
			'docker/login-action@v4.7.0',
			'docker/setup-buildx-action@v4.4.1',
			'docker/setup-docker-action@v5.6.0',
			'oven-sh/setup-bun@v2.2.0',
			'sigstore/cosign-installer@v4.1.2'
		]);
	});

	test('every runtime image is built, scanned, and smoked on both supported architectures', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8')) as {
			on: { workflow_call: { inputs: { images: { default: string } } } };
			jobs: {
				images: {
					'runs-on': string;
					strategy: {
						matrix: {
							platform: string[];
							image: string;
							include: Array<{ image?: string; file?: string; platform?: string; runner?: string }>;
						};
					};
					steps: Array<{
						name?: string;
						uses?: string;
						with?: Record<string, unknown>;
						run?: string;
					}>;
				};
			};
		};
		const images = workflow.jobs.images;
		expect(images.strategy.matrix.platform).toEqual(['linux/amd64', 'linux/arm64']);
		expect(images.strategy.matrix.image).toBe('${{ fromJSON(inputs.images) }}');
		expect(JSON.parse(workflow.on.workflow_call.inputs.images.default)).toEqual([
			'assistant',
			'assistant-slim',
			'guardian',
			'portal'
		]);
		expect(
			images.strategy.matrix.include
				.map((entry) => entry.image)
				.filter(Boolean)
				.sort()
		).toEqual([]);
		expect(images['runs-on']).toBe('${{ matrix.runner }}');
		expect(images.strategy.matrix.include).toContainEqual({
			platform: 'linux/arm64',
			runner: 'ubuntu-24.04-arm'
		});
		expect(images.strategy.matrix.include).toContainEqual({
			platform: 'linux/amd64',
			runner: 'ubuntu-latest'
		});
		expect(images.steps.some((step) => step.uses?.startsWith('docker/setup-qemu-action@'))).toBe(
			false
		);
		expect(
			images.steps.some((step) => step.name === 'Assert native architecture for runtime tests')
		).toBe(true);
		const build = images.steps.find((step) => step.uses?.startsWith('docker/build-push-action@'));
		expect(build?.with?.platforms).toBe('${{ matrix.platform }}');
		expect(
			images.steps.filter((step) => step.uses?.startsWith('aquasecurity/trivy-action@')).length
		).toBe(3);
		const scans = images.steps.filter((step) =>
			step.uses?.startsWith('aquasecurity/trivy-action@')
		);
		expect(scans.every((step) => step.with?.version === 'v0.76.2')).toBe(true);
		expect(
			scans.some(
				(step) =>
					step.with?.severity === 'CRITICAL' &&
					step.with?.['exit-code'] === '1' &&
					step.with?.['ignore-unfixed'] !== true
			)
		).toBe(true);
		expect(
			scans.some(
				(step) =>
					step.with?.severity === 'HIGH' &&
					step.with?.['exit-code'] === '1' &&
					step.with?.['ignore-unfixed'] === true
			)
		).toBe(true);
		expect(images.steps.some((step) => step.run?.includes('scripts/smoke-image.sh'))).toBe(true);
	});
});

describe('image tool pins', () => {
	test('Assistant upgrades pinned upstream npm at build time and smokes both launchers', () => {
		const dockerfile = readFileSync(join(ROOT, 'containers/assistant/Dockerfile'), 'utf8');
		const smoke = readFileSync(join(ROOT, 'scripts/smoke-image.sh'), 'utf8');
		expect(dockerfile).toMatch(/^ARG NPM_VERSION=\d+\.\d+\.\d+$/m);
		expect(dockerfile).toContain('npm install --global "npm@${NPM_VERSION}"');
		expect(dockerfile).toContain('test "$(npm --version)" = "${NPM_VERSION}"');
		expect(dockerfile).toContain(
			'COPY --from=node-runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm'
		);
		expect(smoke).toContain('test "$(docker exec "$container" npm --version)" = "$expected_npm"');
		expect(smoke).toContain('test "$(docker exec "$container" npx --version)" = "$expected_npm"');
	});

	test('the Assistant CLI, Guardian client and native plugin share one v2 release', () => {
		const pin = (p: string, name: string) =>
			(readJson(p) as { dependencies?: Record<string, string> }).dependencies?.[name];
		const assistant = pin('containers/assistant/tools/package.json', '@opencode/cli');
		expect(assistant).toBeTruthy();
		expect(pin('packages/guardian/package.json', '@opencode/client')).toBe(assistant);
		expect(pin('plugins/fhold/package.json', '@opencode/plugin')).toBe(assistant);
	});

	test('every active image installs from the audited root lock', () => {
		const root = readJson('package.json') as Manifest & { workspaces?: string[] };
		expect(root.workspaces).toContain('containers/assistant/tools');
		expect(root.workspaces).toContain('packages/guardian');
		for (const dockerfile of [
			'containers/assistant/Dockerfile',
			'containers/guardian/Dockerfile',
			'containers/portal/Dockerfile'
		]) {
			const source = readFileSync(join(ROOT, dockerfile), 'utf8');
			expect(source).toContain('COPY package.json bun.lock ./');
			expect(source).toContain('--frozen-lockfile');
		}
	});
});

describe('portal image source boundary', () => {
	test('copies only the unified private portal package', () => {
		const dockerfile = readFileSync(join(ROOT, 'containers/portal/Dockerfile'), 'utf8');
		expect(dockerfile).toContain('COPY packages/portal/package.json');
		expect(dockerfile).toContain('COPY packages/portal/src');
		expect(dockerfile).not.toContain('containers/portal/tools/package.json');
	});
});

describe('release completeness gate', () => {
	const productName = readElectronProductName();

	test('the mandatory audit runs after source tests and remains an independent release gate', () => {
		const audit = readJson('package.json').scripts?.audit;
		expect(audit).toBe(
			'bun audit --ignore GHSA-mrhx-c7xc-m3w5 --ignore GHSA-3g3m-2fjr-6pw4 --ignore GHSA-g3hv-75wg-m249 --ignore GHSA-ghv9-86vm-4v8m --ignore GHSA-m6qr-m48x-3xhh --ignore GHSA-qxr8-q827-836c --ignore GHSA-c859-jr93-m5j4 --ignore GHSA-25mm-r35j-6hgm --ignore GHSA-wpwg-r92p-fjjh --ignore GHSA-rgjp-p5j7-w36x --ignore GHSA-qv2w-fc3h-pm27 --ignore GHSA-p96f-8xj2-g85p --ignore GHSA-mpg7-vg3p-wc3m --ignore GHSA-mhqm-9wj8-w7r4 --ignore GHSA-jmj2-9c5q-vw73 --ignore GHSA-hqgx-p3r3-2cfg --ignore GHSA-gvrf-jx37-rjv5 --ignore GHSA-6wwr-g865-f46r --ignore GHSA-4pf9-5fpx-xmr6 --ignore GHSA-3wwj-8j6r-q339 --ignore GHSA-98v3-7xjr-fg83 --ignore GHSA-ffhw-4r4q-5cwv --ignore GHSA-7c32-79xj-j3jp --ignore GHSA-72fp-85cc-g945 --ignore GHSA-xm6h-2993-3ch9 --ignore GHSA-9hmx-4f52-v64x --ignore GHSA-w3gc-668g-rf8f --ignore GHSA-c6wh-w8c3-cv3g --ignore GHSA-9239-v992-p74f --ignore GHSA-5qxq-cgm8-6j7r --ignore GHSA-343g-5v7x-x325'
		);
		const gates = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8'));
		const steps = gates.jobs.quality.steps;
		const auditIndex = steps.findIndex((step: { run?: string }) => step.run === 'bun run audit');
		expect(auditIndex).toBeGreaterThan(
			steps.findIndex((step: { run?: string }) => step.run === 'bun run lint')
		);
		expect(auditIndex).toBeLessThan(
			steps.findIndex(
				(step: { name?: string }) => step.name === 'Retain the qualified extension candidate'
			)
		);
		expect(steps[auditIndex]['continue-on-error']).not.toBe(true);
		expect(steps[auditIndex].if).toBeUndefined();
		expect(gates.jobs.images.needs).toBeUndefined();
	});

	test('the builder declares the optional Admin product', () => {
		expect(productName).toBe('fhold Admin');
	});

	test('Admin artifacts have standard GitHub update metadata and dash-safe names', () => {
		const builder = readFileSync(join(ROOT, 'packages/electron/electron-builder.yml'), 'utf8');
		expect(Bun.YAML.parse(builder).publish).toEqual({
			provider: 'github',
			owner: 'fwdslsh',
			repo: 'fhold'
		});
		expect(builder).toContain('artifactName: fhold-admin-${version}-${arch}-${os}.${ext}');
		// Native preview packaging is allowed; public distribution remains Linux-only.
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8'));
		expect(workflow.jobs.admin['runs-on']).toBe('ubuntu-latest');
		expect(workflow.jobs.admin.strategy).toBeUndefined();
		expect(
			workflow.jobs.admin.steps.some(
				(step: { run?: string }) => step.run === 'bun run --cwd packages/electron build:linux'
			)
		).toBe(true);
		expect(readJson('packages/electron/package.json').scripts?.['build:linux']).toContain(
			'--linux'
		);
		for (const scope of ['full', 'tools']) {
			const assets = requiredReleaseAssets('0.4.1006-beta', scope);
			expect(assets.filter((asset: string) => asset.endsWith('.AppImage'))).toHaveLength(2);
			expect(assets.some((asset: string) => /\.(exe|dmg|zip)$/.test(asset))).toBe(false);
			expect(assets).not.toContain('latest.yml');
			expect(assets).not.toContain('latest-mac.yml');
		}
	});

	test('the cli job matrix and CLI_BINARIES stay in lockstep', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8')) as {
			jobs: { cli: { strategy: { matrix: { include: Array<{ asset: string }> } } } };
		};
		const matrixAssets = workflow.jobs.cli.strategy.matrix.include.map((entry) => entry.asset);
		// The Actions matrix must stay static YAML, so this is the one
		// hand-maintained copy of the CLI asset list; every other consumer in
		// this repo's release tooling derives from CLI_BINARIES instead of
		// repeating it, and this test is what keeps the two matched.
		expect(matrixAssets.sort()).toEqual([...CLI_BINARIES].sort());
	});

	test('both CLI release artifacts are smoked on their native Linux runners', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8')) as {
			jobs: {
				cli: {
					strategy: { matrix: { include: Array<{ os: string; asset: string }> } };
					steps: Array<{ name?: string; run?: string }>;
				};
			};
		};
		const cli = workflow.jobs.cli;
		expect(cli.strategy.matrix.include).toContainEqual({
			os: 'ubuntu-latest',
			script: 'build:linux-x64',
			asset: 'fhold-cli-linux-x64'
		});
		expect(cli.strategy.matrix.include).toContainEqual({
			os: 'ubuntu-24.04-arm',
			script: 'build:linux-arm64',
			asset: 'fhold-cli-linux-arm64'
		});
		const smoke = cli.steps.find((step) => step.name === 'Smoke the fresh native CLI artifact');
		expect(smoke?.run).toContain('CLI artifact does not match its native runner');
		expect(smoke?.run).toContain('exit 1');
		expect(smoke?.run).toContain('"./packages/cli/dist/${ASSET}" --version');
		expect(smoke?.run).toContain('"./packages/cli/dist/${ASSET}" --help');
	});

	test('release assembly downloads immutable candidate IDs and creates checksums', () => {
		const release = readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8');
		expect(release).toContain('artifact-ids: ${{ needs.candidates.outputs.assets_ids }}');
		expect(release).toContain('digest-mismatch: error');
		expect(release).not.toContain('pattern: fhold-*');
		expect(release).toContain('sha256sum -- * > checksums-sha256.txt');
		expect(release).toContain('node scripts/validate-release-assets.mjs --write-manifest');
	});

	test('the MCPB candidate is retained only after successful source qualification', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8')) as {
			jobs: {
				release: { needs: string[] };
			};
		};
		expect(workflow.jobs.release.needs).toContain('candidates');
		const gates = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8'));
		expect(
			gates.jobs.quality.steps.some(
				(step: { run?: string }) => step.run === 'bun run --cwd packages/claude-desktop pack'
			)
		).toBe(true);
		expect(
			gates.jobs.quality.steps.find(
				(step: { name?: string }) => step.name === 'Retain the qualified extension candidate'
			).if
		).toBe("inputs.candidate && inputs.scope == 'full'");
	});

	test('release calls the shared gates workflow', () => {
		const release = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8')) as {
			jobs: { gates: { uses?: string } };
		};
		expect(release.jobs.gates.uses).toBe('./.github/workflows/gates.yml');
	});

	test('publishes only on GitHub with its built-in token and verifies uploads', () => {
		const source = readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8');
		const workflow = Bun.YAML.parse(source) as {
			jobs: { release: { steps: Array<{ run?: string; env?: Record<string, string> }> } };
		};
		const publish = workflow.jobs.release.steps.find((step) =>
			step.run?.includes('gh release download')
		);
		expect(publish?.env?.GH_TOKEN).toBe('${{ github.token }}');
		expect(publish?.run).toContain('--target "${RELEASE_SHA}"');
		expect(publish?.run).toContain('--prerelease --latest=false');
		expect(publish?.run).toContain('sha256sum --check --strict checksums-sha256.txt');
		expect(publish?.run).toContain('--draft=false');
		expect(publish?.env).toEqual({
			SCOPE: '${{ needs.validate.outputs.scope }}',
			GH_TOKEN: '${{ github.token }}',
			RELEASE_SHA: '${{ needs.validate.outputs.source_sha }}',
			VERSION: '${{ needs.validate.outputs.version }}',
			PRERELEASE: '${{ needs.validate.outputs.prerelease }}'
		});
	});

	test('publication remains canonical-only and separately configured', () => {
		const workflow = Bun.YAML.parse(readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8')) as {
			jobs: {
				validate: { steps: Array<{ name?: string; run?: string; env?: Record<string, string> }> };
				images: { steps: Array<{ uses?: string; if?: string; with?: Record<string, unknown> }> };
				release: { steps: Array<{ name?: string; if?: string }> };
			};
		};
		const validate = workflow.jobs.validate.steps.find(
			(step) => step.name === 'Validate the stamped release'
		);
		expect(validate?.env?.ACTIONS_ORIGIN).toBe('${{ github.server_url }}');
		expect(validate?.env?.ACTIONS_REPOSITORY).toBe('${{ github.repository }}');
		expect(validate?.env?.FH_PUBLICATION_CONFIGURED).toBe('${{ vars.FH_PUBLICATION_CONFIGURED }}');
		expect(validate?.run).toContain("process.env.ACTIONS_ORIGIN !== 'https://github.com'");
		expect(validate?.run).toContain("process.env.ACTIONS_REPOSITORY !== 'fwdslsh/fhold'");
		expect(validate?.run).toContain(
			"process.env.DRY_RUN !== 'true' && process.env.FH_PUBLICATION_CONFIGURED !== 'true'"
		);
		const login = workflow.jobs.images.steps.find((step) =>
			step.uses?.startsWith('docker/login-action@')
		);
		expect(login?.if).toBe('inputs.dry_run != true');
		expect(login?.with).toEqual({
			username: '${{ secrets.DOCKERHUB_USERNAME }}',
			password: '${{ secrets.DOCKERHUB_TOKEN }}'
		});
		const cosign = workflow.jobs.images.steps.find((step) =>
			step.uses?.startsWith('sigstore/cosign-installer@')
		);
		expect(cosign?.if).toBe('inputs.dry_run != true');
		expect(cosign?.with?.['cosign-release']).toBe('v3.1.4');
		expect(
			workflow.jobs.release.steps.find(
				(step) => step.name === 'Publish the verified GitHub release'
			)?.if
		).toBe('inputs.dry_run != true');
	});

	test('the shared gate validates all active packages and optional artifacts', () => {
		const gates = readFileSync(join(WORKFLOWS, 'gates.yml'), 'utf8');
		expect(gates).toContain('run: bun run check');
		expect(gates).toContain('run: bun run test');
		expect(gates).toContain('run: bun run lint');
		expect(gates).toContain('bun run --cwd packages/electron bundle');
		expect(gates).toContain('bun run --cwd packages/claude-desktop pack');
	});

	test('only Linux Admin targets are required with unambiguous architecture', () => {
		expect(expectedAdminAssets('0.4.1001-alpha')).toEqual([
			'fhold-admin-0.4.1001-alpha-x86_64-linux.AppImage',
			'fhold-admin-0.4.1001-alpha-arm64-linux.AppImage'
		]);
	});

	test('required assets cover CLI, Admin, MCPB, checksums and both native update feeds', () => {
		const required = requiredReleaseAssets('0.4.1001-beta');
		for (const binary of CLI_BINARIES) expect(required).toContain(binary);
		for (const asset of expectedAdminAssets('0.4.1001-beta')) expect(required).toContain(asset);
		expect(required).toContain(expectedClaudeExtensionAsset('0.4.1001-beta'));
		expect(required.some((name) => /mac\.zip|\.exe$/.test(name))).toBe(false);
		expect(required).toContain('checksums-sha256.txt');
		expect(required.filter((name) => name.endsWith('.yml'))).toEqual([
			'latest-linux.yml',
			'latest-linux-arm64.yml'
		]);
	});

	test('checksumFor treats the release filename as opaque, including spaces', () => {
		const hash = 'f'.repeat(64);
		const checksums = `${hash}  fhold Setup 0.4.1001-alpha.exe\n`;
		expect(checksumFor(checksums, 'fhold Setup 0.4.1001-alpha.exe')).toBe(hash);
	});

	function withDir(run: (dir: string) => void): void {
		const dir = mkdtempSync(join(tmpdir(), 'release-assets-'));
		try {
			run(dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	function writeChecksums(dir: string, required: string[]): void {
		const withoutChecksums = required.filter((name) => name !== 'checksums-sha256.txt');
		const lines = withoutChecksums.map((name) => {
			const hash = createHash('sha256')
				.update(readFileSync(join(dir, name)))
				.digest('hex');
			return `${hash}  ${name}`;
		});
		writeFileSync(join(dir, 'checksums-sha256.txt'), `${lines.join('\n')}\n`);
	}

	function writeCompleteDist(dir: string, version: string): string[] {
		const required = requiredReleaseAssets(version);
		for (const name of required.filter((name) => name !== 'checksums-sha256.txt'))
			writeFileSync(join(dir, name), `content-of-${name}`);
		writeChecksums(dir, required);
		writeReleaseAssetManifest(dir, version, productName);
		return required;
	}

	test('validateReleaseAssets passes a complete, checksummed asset set', () => {
		withDir((dir) => {
			writeCompleteDist(dir, '0.4.1001-alpha');
			expect(validateReleaseAssets(dir, '0.4.1001-alpha', productName)).toEqual([]);
		});
	});

	test('local candidate evidence can be regenerated but stale checksums remain invalid', () => {
		withDir((dir) => {
			const version = '0.4.1001-alpha';
			const required = writeCompleteDist(dir, version);
			expect(() => writeReleaseAssetManifest(dir, version, productName)).not.toThrow();
			writeFileSync(join(dir, CLI_BINARIES[0]), 'different retry bytes');
			expect(validateReleaseAssets(dir, version, productName)).toContain(
				`Manifest checksum mismatch for ${CLI_BINARIES[0]}`
			);
			expect(() => writeReleaseAssetManifest(dir, version, productName)).not.toThrow();
			expect(validateReleaseAssets(dir, version, productName)).toContain(
				`Checksum mismatch for ${CLI_BINARIES[0]}`
			);
			writeChecksums(dir, required);
			writeReleaseAssetManifest(dir, version, productName);
			expect(validateReleaseAssets(dir, version, productName)).toEqual([]);
		});
	});

	test('unpublished rebuilds retain the provisional version and require fresh evidence', () => {
		withDir((dir) => {
			const version = '0.4.1001-beta';
			const required = writeCompleteDist(dir, version);
			expect(required).toContain(`fhold-admin-${version}-x86_64-linux.AppImage`);
			expect(required).toContain(`fhold-claude-desktop-${version}.mcpb`);
			expect(validateReleaseAssets(dir, version, productName)).toEqual([]);
			expect(() => writeReleaseAssetManifest(dir, version, productName)).not.toThrow();
			writeFileSync(join(dir, CLI_BINARIES[0]), 'changed unpublished candidate');
			expect(validateReleaseAssets(dir, version, productName).length).toBeGreaterThan(0);
			writeChecksums(dir, required);
			writeReleaseAssetManifest(dir, version, productName);
			expect(validateReleaseAssets(dir, version, productName)).toEqual([]);
		});
	});

	test('0.4 MMNN artifacts and manifests use the exact version and reject malformed patches', () => {
		for (const version of ['0.4.1001-beta', '0.4.1002', '0.4.1101-rc', '0.5.101']) {
			withDir((dir) => {
				writeCompleteDist(dir, version);
				expect(requiredReleaseAssets(version)).toContain(
					`fhold-admin-${version}-x86_64-linux.AppImage`
				);
				expect(requiredReleaseAssets(version)).toContain(`fhold-claude-desktop-${version}.mcpb`);
				expect(validateReleaseAssets(dir, version, productName)).toEqual([]);
				expect(() => writeReleaseAssetManifest(dir, version, productName)).not.toThrow();
			});
		}
		for (const version of [
			'0.4.0101',
			'0.4.1000',
			'0.4.1301',
			'0.4.261001',
			'0.4.1001-beta.1',
			'0.3.261000-beta'
		])
			expect(() => requiredReleaseAssets(version)).toThrow('Invalid');
	});

	test('validateReleaseAssets fails closed when every Admin artifact is missing', () => {
		withDir((dir) => {
			writeCompleteDist(dir, '0.4.1001-alpha');
			const admin = expectedAdminAssets('0.4.1001-alpha');
			for (const asset of admin) rmSync(join(dir, asset));
			const problems = validateReleaseAssets(dir, '0.4.1001-alpha', productName);
			for (const asset of admin) expect(problems).toContain(`Missing release asset: ${asset}`);
			expect(problems.length).toBeGreaterThanOrEqual(admin.length);
		});
	});

	test('validateReleaseAssets catches an Admin artifact corrupted in transit', () => {
		withDir((dir) => {
			writeCompleteDist(dir, '0.4.1001-alpha');
			writeFileSync(
				join(dir, 'fhold-admin-0.4.1001-alpha-arm64-linux.AppImage'),
				'corrupted-in-transit'
			);
			const problems = validateReleaseAssets(dir, '0.4.1001-alpha', productName);
			expect(problems).toContain(
				'Checksum mismatch for fhold-admin-0.4.1001-alpha-arm64-linux.AppImage'
			);
		});
	});

	test('validateReleaseAssets rejects undeclared release files in the manifest', () => {
		withDir((dir) => {
			writeCompleteDist(dir, '0.4.1001-alpha');
			const manifestPath = join(dir, 'release-assets-manifest.json');
			const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { assets: string[] };
			manifest.assets.push('undeclared-updater.yml');
			writeFileSync(manifestPath, JSON.stringify(manifest));
			const problems = validateReleaseAssets(dir, '0.4.1001-alpha', productName);
			expect(problems).toContain('Unexpected release asset in manifest: undeclared-updater.yml');
		});
	});
});
