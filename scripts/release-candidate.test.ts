import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	assemble,
	assertLoadedImage,
	assertRegistryImage,
	candidateTag,
	candidateKinds,
	combinedIndex,
	inspectImage,
	publicationAction,
	promotionBytes,
	seal,
	selectArtifacts,
	verify
} from './release-candidate.mjs';
import { qualifiedCandidate } from './release-qualification.mjs';

const roots: string[] = [];
const temporary = () => {
	const root = mkdtempSync(join(tmpdir(), 'fhold-candidate-'));
	roots.push(root);
	return root;
};
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const identity = { sha: 'a'.repeat(40), version: '0.4.1010-beta', run: 123, attempt: 2 };
const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

function artifacts(scope = 'full', attempt = 2) {
	return candidateKinds(scope).map((kind: string, index: number) => ({
		id: attempt * 100 + index,
		name: `candidate-${attempt}-${kind}`,
		digest: hash(kind),
		expired: false,
		created_at: `2026-01-0${attempt}T00:10:00Z`
	}));
}
// Every gate job as the run's final attempt lists it. A job that was not re-run
// keeps the execution times of the attempt that ran it.
function gateJobs(attempt = 2) {
	return [
		'stack quality',
		'Build CLI fhold-cli-linux-x64',
		'Build CLI fhold-cli-linux-arm64',
		'Build optional admin for linux',
		...['assistant', 'assistant-slim', 'guardian', 'portal'].flatMap((image) =>
			['amd64', 'arm64'].map((arch) => `Build ${image} (linux/${arch})`)
		)
	].map((name) => ({
		name: `gates / ${name}`,
		conclusion: 'success',
		started_at: `2026-01-0${attempt}T00:00:00Z`,
		completed_at: `2026-01-0${attempt}T00:20:00Z`
	}));
}

test('immutable image retry reuses identical bytes and rejects changed or unknown registry digests', () => {
	const digest = hash('verified index');
	expect(publicationAction(null, digest)).toBe('copy');
	expect(publicationAction({ digest }, digest)).toBe('reuse');
	for (const observed of [
		{ digest: hash('other index') },
		{},
		undefined,
		{ digest: '' },
		{ digest: 'SHA256:invalid' }
	])
		expect(() => publicationAction(observed, digest)).toThrow();
});

test('candidate selection is exact, complete, immutable and attempt-specific', () => {
	const jobs = gateJobs();
	expect(selectArtifacts(artifacts(), 'full', 2, jobs)).toHaveLength(12);
	expect(selectArtifacts(artifacts(), 'tools', 2, jobs)).toHaveLength(3);
	expect(selectArtifacts(artifacts('assistant'), 'assistant', 2, jobs)).toHaveLength(7);
	expect(() => selectArtifacts(artifacts('assistant'), 'full', 2, jobs)).toThrow();
	expect(() =>
		selectArtifacts(
			artifacts('assistant').filter((item) => !item.name.endsWith('arm64')),
			'assistant',
			2,
			jobs
		)
	).toThrow();
	for (const values of [
		artifacts().slice(1),
		[...artifacts(), artifacts()[0]],
		artifacts().map((item, index) => (index ? item : { ...item, expired: true })),
		artifacts().map((item, index) => (index ? item : { ...item, digest: '' }))
	])
		expect(() => selectArtifacts(values, 'full', 2, jobs)).toThrow();
	expect(() => selectArtifacts(artifacts(), 'full', 1, jobs)).toThrow();
	expect(() => selectArtifacts(artifacts('tools'), 'full', 2, jobs)).toThrow();
	expect(() => selectArtifacts(artifacts(), 'unknown', 2, jobs)).toThrow();
});

// "Re-run failed jobs" re-runs only the failed jobs. Each job names its artifact
// after the attempt that built it, so the run's final attempt lists artifacts
// from several attempts; requiring every artifact from the final attempt made
// such a run impossible to qualify.
test('a partially re-run run selects each kind from the attempt whose successful job built it', () => {
	const rerun = 'image-assistant-amd64';
	const rebuilt = artifacts('full', 2).filter((item) => item.name.endsWith(rerun));
	const retained = artifacts('full', 1);
	// Attempt 1 built everything except the failed job's artifact.
	const mixed = [...retained.filter((item) => !item.name.endsWith(rerun)), ...rebuilt];
	// Only the failed job ran again; the others keep their first execution.
	const secondAttempt = { started_at: '2026-01-02T00:00:00Z', completed_at: '2026-01-02T00:20:00Z' };
	const jobs = gateJobs(1).map((job) =>
		job.name === 'gates / Build assistant (linux/amd64)' ? { ...job, ...secondAttempt } : job
	);
	const selected = selectArtifacts(mixed, 'full', 2, jobs);
	expect(selected).toHaveLength(12);
	for (const item of selected) {
		expect(item.attempt).toBe(item.kind === rerun ? 2 : 1);
		expect(item.id).toBe(
			mixed.find((artifact) => artifact.name === `candidate-${item.attempt}-${item.kind}`)!.id
		);
	}
	// A failed execution that had already uploaded is superseded by its re-run.
	expect(
		selectArtifacts([...retained, ...rebuilt], 'full', 2, jobs).find((item) => item.kind === rerun)
	).toMatchObject({ attempt: 2, id: rebuilt[0].id });
	// Never an artifact newer than the selected attempt of the run.
	expect(() => selectArtifacts(mixed, 'full', 1, jobs)).toThrow('Missing or duplicate candidate');
	// Not waived: the job that built the artifact must be the successful one.
	const unbound = 'not built by its successful job';
	const change = (name: string, changed: object) =>
		jobs.map((job) => (job.name === `gates / ${name}` ? { ...job, ...changed } : job));
	for (const changed of [
		// A retained artifact that the listed execution of its job did not build.
		change('Build CLI fhold-cli-linux-x64', secondAttempt),
		change('Build assistant (linux/amd64)', { conclusion: 'cancelled' }),
		change('stack quality', { completed_at: null }),
		jobs.filter((job) => job.name !== 'gates / Build optional admin for linux'),
		[...jobs, jobs[0]]
	])
		expect(() => selectArtifacts(mixed, 'full', 2, changed)).toThrow(unbound);
	expect(() =>
		selectArtifacts(
			mixed.map((item, index) => (index ? item : { ...item, created_at: undefined })),
			'full',
			2,
			jobs
		)
	).toThrow(unbound);
});

test('publication verifies each retained receipt against the attempt that sealed it', async () => {
	const stage = async (root: string, kind: string, attempt: number, named = attempt) => {
		const path = join(root, `candidate-${named}-${kind}`);
		mkdirSync(path, { recursive: true });
		writeFileSync(join(path, `${kind}.bin`), `verified ${kind}`);
		await seal(path, kind, { ...identity, attempt });
	};
	const mixed = temporary();
	await stage(mixed, 'cli-x64', 1);
	await stage(mixed, 'cli-arm64', 2);
	await stage(mixed, 'admin', 1);
	const destination = join(temporary(), 'dist');
	await assemble(mixed, destination, 'tools', identity);
	expect(readFileSync(join(destination, 'cli-x64.bin'), 'utf8')).toBe('verified cli-x64');
	// A receipt sealed in another attempt than its artifact names is refused.
	const relabelled = temporary();
	await stage(relabelled, 'cli-x64', 1, 2);
	await stage(relabelled, 'cli-arm64', 2);
	await stage(relabelled, 'admin', 2);
	await expect(
		assemble(relabelled, join(temporary(), 'dist'), 'tools', identity)
	).rejects.toThrow('Candidate attempt mismatch');
	// So is an artifact newer than the selected run attempt, or an ambiguous one.
	const newer = temporary();
	await stage(newer, 'cli-x64', 3);
	await stage(newer, 'cli-arm64', 2);
	await stage(newer, 'admin', 2);
	await expect(assemble(newer, join(temporary(), 'dist'), 'tools', identity)).rejects.toThrow(
		'Missing or duplicate candidate'
	);
	await stage(mixed, 'admin', 2);
	await expect(assemble(mixed, join(temporary(), 'dist'), 'tools', identity)).rejects.toThrow(
		'Missing or duplicate candidate'
	);
});

test('receipt rejects changed bytes, extra files, identity drift and symlinks', async () => {
	const directory = temporary();
	writeFileSync(join(directory, 'cli'), 'verified binary');
	await seal(directory, 'cli-x64', identity);
	await expect(verify(directory, 'cli-x64', identity)).resolves.toBeDefined();
	for (const changed of [
		{ sha: 'b'.repeat(40) },
		{ version: '0.4.1011-beta' },
		{ run: 124 },
		{ attempt: 3 }
	])
		await expect(verify(directory, 'cli-x64', { ...identity, ...changed })).rejects.toThrow();
	await expect(verify(directory, 'cli-arm64', identity)).rejects.toThrow();
	writeFileSync(join(directory, 'cli'), 'different binary');
	await expect(verify(directory, 'cli-x64', identity)).rejects.toThrow('digest mismatch');
	writeFileSync(join(directory, 'extra'), 'extra');
	await expect(verify(directory, 'cli-x64', identity)).rejects.toThrow('file set');
	const unsafe = temporary();
	symlinkSync(join(directory, 'cli'), join(unsafe, 'cli'));
	await expect(seal(unsafe, 'cli-x64', identity)).rejects.toThrow('regular files');
});

function ociFixture(
	options: { wrongSubject?: boolean; omitSbom?: boolean; corrupt?: boolean } = {}
) {
	// An in-memory registry: read(descriptor) serves the bytes stored under its digest.
	const blobs = new Map<string, string>();
	const blob = (object: unknown) => {
		const bytes = JSON.stringify(object),
			digest = hash(bytes);
		blobs.set(digest, bytes);
		return {
			mediaType: 'application/vnd.oci.image.manifest.v1+json',
			digest,
			size: Buffer.byteLength(bytes)
		};
	};
	const config = blob({
		architecture: 'amd64',
		os: 'linux',
		config: {
			Labels: {
				'org.opencontainers.image.revision': identity.sha,
				'org.opencontainers.image.version': identity.version
			}
		},
		rootfs: { diff_ids: [hash('rootfs')] }
	});
	const image = {
		...blob({ config, layers: [] }),
		platform: { os: 'linux', architecture: 'amd64' }
	};
	const predicates = [
		'https://slsa.dev/provenance/v1',
		...(options.omitSbom ? [] : ['https://spdx.dev/Document'])
	];
	const attestation = {
		...blob({
			layers: predicates.map((predicateType) =>
				blob({
					predicateType,
					subject: [
						{ digest: { sha256: options.wrongSubject ? 'b'.repeat(64) : image.digest.slice(7) } }
					]
				})
			)
		}),
		annotations: {
			'vnd.docker.reference.type': 'attestation-manifest',
			'vnd.docker.reference.digest': image.digest
		},
		platform: { os: 'unknown', architecture: 'unknown' }
	};
	const root = blob({ manifests: [image, attestation] });
	if (options.corrupt) blobs.set(config.digest, '{}');
	return {
		root,
		read: async (descriptor: { digest: string }) => {
			const bytes = blobs.get(descriptor.digest);
			if (bytes === undefined) throw new Error('blob unknown');
			return bytes;
		}
	};
}

test('OCI verification binds platform, config, rootfs, labels and both attestation subjects', async () => {
	const registry = ociFixture();
	const info = await inspectImage(registry.read, registry.root, 'linux/amd64', identity);
	for (const Id of [info.index, info.manifest, info.config])
		expect(() =>
			assertLoadedImage(info, {
				Id,
				Os: 'linux',
				Architecture: 'amd64',
				RootFS: { Layers: info.diffIDs }
			})
		).not.toThrow();
	for (const changed of [
		{ Id: hash('other') },
		{ Architecture: 'arm64' },
		{ RootFS: { Layers: [hash('changed')] } }
	])
		expect(() =>
			assertLoadedImage(info, {
				Id: info.config,
				Os: 'linux',
				Architecture: 'amd64',
				RootFS: { Layers: info.diffIDs },
				...changed
			})
		).toThrow();
	await expect(inspectImage(registry.read, registry.root, 'linux/arm64', identity)).rejects.toThrow();
	await expect(
		inspectImage(registry.read, registry.root, 'linux/amd64', { ...identity, sha: 'b'.repeat(40) })
	).rejects.toThrow();
	for (const options of [{ wrongSubject: true }, { omitSbom: true }, { corrupt: true }]) {
		const changed = ociFixture(options);
		await expect(inspectImage(changed.read, changed.root, 'linux/amd64', identity)).rejects.toThrow();
	}
	expect(() => combinedIndex([info])).toThrow('Both native platforms');
	expect(combinedIndex([info, { ...info, platform: 'linux/arm64' }]).manifests).toHaveLength(4);
});

test('registry candidates reject mutable refs, wrong repositories and changed descriptor graphs', async () => {
	const registry = ociFixture();
	const info = await inspectImage(registry.read, registry.root, 'linux/amd64', identity);
	const staged = { ...info, reference: `fwdslsh/fhold-assistant@${info.index}` };
	const remote = { digest: info.index, manifests: info.descriptors };
	expect(() => assertRegistryImage(staged, 'assistant', 'amd64', remote)).not.toThrow();
	for (const reference of [
		'fwdslsh/fhold-assistant:beta',
		`other/assistant@${info.index}`,
		`fwdslsh/fhold-portal@${info.index}`
	])
		expect(() =>
			assertRegistryImage({ ...staged, reference }, 'assistant', 'amd64', remote)
		).toThrow();
	expect(() => assertRegistryImage(staged, 'assistant', 'arm64', remote)).toThrow();
	expect(() =>
		assertRegistryImage(staged, 'assistant', 'amd64', { ...remote, digest: hash('other') })
	).toThrow();
	expect(() =>
		assertRegistryImage(staged, 'assistant', 'amd64', {
			...remote,
			manifests: info.descriptors.slice(0, 1)
		})
	).toThrow();
	expect(candidateTag('assistant', 'amd64', identity)).toBe(
		`fwdslsh/fhold-assistant:candidate-${identity.sha}-123-2-amd64`
	);
	expect(candidateTag('assistant', 'amd64', { ...identity, attempt: 3 })).not.toBe(
		candidateTag('assistant', 'amd64', identity)
	);
	for (const changed of [{ sha: 'main' }, { run: 0 }, { attempt: -1 }])
		expect(() => candidateTag('assistant', 'amd64', { ...identity, ...changed })).toThrow();
	const images = [info, { ...info, platform: 'linux/arm64' }];
	const bytes = JSON.stringify(combinedIndex(images), null, 2);
	expect(promotionBytes(`${bytes}\n`, images)).toBe(bytes);
	const reordered = JSON.stringify({
		...combinedIndex(images),
		manifests: [...combinedIndex(images).manifests].reverse()
	});
	expect(promotionBytes(`${reordered}\n`, images)).toBe(reordered);
	expect(() => promotionBytes(bytes, images)).toThrow();
	expect(() =>
		promotionBytes(`${JSON.stringify({ ...combinedIndex(images), manifests: [] })}\n`, images)
	).toThrow();
});

test('full native success alone cannot qualify missing, failed or preview final artifacts', () => {
	const now = Date.now();
	const run = {
		id: 123,
		run_attempt: 2,
		repository: { full_name: 'fwdslsh/fhold' },
		head_repository: { full_name: 'fwdslsh/fhold' },
		path: '.github/workflows/ci.yml',
		event: 'push',
		head_sha: identity.sha,
		status: 'completed',
		conclusion: 'success',
		head_branch: 'release/beta',
		updated_at: new Date(now).toISOString()
	};
	const jobs = gateJobs();
	expect(qualifiedCandidate(run, jobs, artifacts(), identity.sha, 'full', now)).toBe(true);
	// A run completed by "Re-run failed jobs" retains its first attempt's artifacts.
	expect(
		qualifiedCandidate(run, gateJobs(1), artifacts('full', 1), identity.sha, 'full', now)
	).toBe(true);
	expect(qualifiedCandidate(run, jobs, artifacts('full', 1), identity.sha, 'full', now)).toBe(
		false
	);
	expect(qualifiedCandidate(run, jobs, artifacts(), identity.sha, 'tools', now)).toBe(false);
	const fullWithRenderer = jobs.map((job) =>
		job.name === 'gates / stack quality'
			? {
					...job,
					steps: [
						{ name: 'Test active packages', conclusion: 'success' },
						{ name: 'Qualify the Admin renderer in Chromium', conclusion: 'success' }
					]
				}
			: job
	);
	expect(qualifiedCandidate(run, fullWithRenderer, artifacts(), identity.sha, 'tools', now)).toBe(
		true
	);
	expect(
		qualifiedCandidate(run, fullWithRenderer, artifacts('tools'), identity.sha, 'tools', now)
	).toBe(false);
	expect(
		qualifiedCandidate(run, fullWithRenderer.slice(0, -1), artifacts(), identity.sha, 'tools', now)
	).toBe(false);
	for (let index = 0; index < jobs.length; index++)
		expect(
			qualifiedCandidate(
				run,
				jobs.map((job, i) => (i === index ? { ...job, conclusion: 'skipped' } : job)),
				artifacts(),
				identity.sha,
				'full',
				now
			)
		).toBe(false);
	for (const changed of [
		{ head_branch: 'main' },
		{ event: 'pull_request' },
		{ head_sha: 'b'.repeat(40) },
		{ head_repository: { full_name: 'fork/fhold' } },
		{ updated_at: new Date(now - 86400001).toISOString() }
	])
		expect(
			qualifiedCandidate({ ...run, ...changed }, jobs, artifacts(), identity.sha, 'full', now)
		).toBe(false);
	expect(qualifiedCandidate(run, jobs, artifacts().slice(1), identity.sha, 'full', now)).toBe(
		false
	);
	expect(
		qualifiedCandidate(
			run,
			jobs,
			[{ id: 1, name: 'fhold-admin-preview', digest: hash('preview'), expired: false }],
			identity.sha,
			'full',
			now
		)
	).toBe(false);
});

test('publication only promotes exact candidate IDs; ordinary PR gates do not export OCI or build final packages', () => {
	const read = (name: string) =>
		Bun.YAML.parse(
			readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
		);
	const ci = read('ci'),
		gates = read('gates'),
		release = read('release');
	expect(ci.jobs.gates.with.candidate).toContain("github.event_name == 'push'");
	expect(ci.jobs.gates.with.candidate).toContain("github.repository == 'fwdslsh/fhold'");
	expect(ci.jobs.gates.with.candidate).toContain("startsWith(github.ref, 'refs/heads/release/')");
	expect(ci.jobs.gates.if).toBe(
		"needs.scope.outputs.scope != 'none' && needs.scope.outputs.reused != 'true'"
	);
	for (const workflow of [ci, read('pr-admin')]) {
		expect(workflow.permissions.actions).toBe('read');
		expect(workflow.jobs.scope.outputs.reused).toBe('${{ steps.candidate.outputs.reused }}');
		const reuse = workflow.jobs.scope.steps.find(
			(step: { id?: string }) => step.id === 'candidate'
		);
		expect(reuse.run).toBe('bun scripts/release-qualification.mjs --pull-request');
		expect(reuse.env.SCOPE).toBe('${{ steps.scope.outputs.scope }}');
	}
	const versionStep = gates.jobs.quality.steps.find(
		(step: { id?: string }) => step.id === 'version'
	);
	const output = join(temporary(), 'github-output');
	execFileSync('bash', ['-eo', 'pipefail', '-c', versionStep.run], {
		cwd: new URL('..', import.meta.url),
		env: { ...process.env, GITHUB_OUTPUT: output }
	});
	expect(readFileSync(output, 'utf8')).toBe(
		`version=${JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version}\n`
	);
	expect(gates.on.workflow_call.inputs.candidate.default).toBe(false);
	expect(gates.jobs.cli.if).toBe('inputs.candidate');
	expect(gates.jobs.admin.if).toBe('inputs.candidate');
	expect(gates.permissions).toEqual({ contents: 'read' });
	expect(gates.jobs.images.needs).toBe('quality');
	for (const job of ['cli', 'admin']) expect(gates.jobs[job].needs).toBeUndefined();
	const registry = gates.jobs.images.steps.find((step: any) => step.id === 'registry');
	const expression = registry.env.TRUSTED.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
	const trusted = (candidate: boolean, event: string, ref: string, repository = 'fwdslsh/fhold') =>
		Function(
			'inputs',
			'github',
			'startsWith',
			`return (${expression})`
		)({ candidate }, { repository, event_name: event, ref }, (s: string, prefix: string) =>
			s.startsWith(prefix)
		);
	expect(trusted(true, 'push', 'refs/heads/release/test')).toBe(true);
	expect(trusted(true, 'workflow_dispatch', 'refs/heads/main')).toBe(true);
	for (const [event, ref, repository] of [
		['pull_request', 'refs/pull/1/merge', 'fwdslsh/fhold'],
		['push', 'refs/heads/main', 'fwdslsh/fhold'],
		['push', 'refs/heads/release/test', 'fork/fhold'],
		['workflow_dispatch', 'refs/heads/feature', 'fwdslsh/fhold']
	])
		expect(trusted(true, event, ref, repository)).toBe(false);
	expect(trusted(false, 'push', 'refs/heads/release/test')).toBe(false);
	const login = gates.jobs.images.steps.find((step: any) =>
		step.uses?.startsWith('docker/login-action@')
	);
	expect(login.if).toBe("steps.registry.outputs.trusted == 'true'");
	expect(
		gates.jobs.quality.steps.find(
			(step: { name?: string }) => step.name === 'Qualify the Admin renderer in Chromium'
		).if
	).toBe("inputs.candidate || inputs.scope == 'tools' || inputs.admin");
	const store = gates.jobs.images.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith('docker/setup-docker-action@')
	);
	expect(store.if).toBe('inputs.candidate');
	expect(JSON.parse(store.with['daemon-config']).features['containerd-snapshotter']).toBe(true);
	expect(gates.jobs.images.steps.indexOf(store)).toBeLessThan(
		gates.jobs.images.steps.findIndex((step: { uses?: string }) =>
			step.uses?.startsWith('docker/setup-buildx-action@')
		)
	);
	const build = gates.jobs.images.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith('docker/build-push-action@')
	);
	expect(build.with.load).toBe(true);
	expect(build.with.push).toBe(false);
	// The build only loads the image; nothing reaches the registry before the suites pass.
	expect(build.with.outputs).toBeUndefined();
	expect(build.with.provenance).toContain("inputs.candidate && 'mode=max'");
	expect(build.with['cache-from']).toContain('type=registry,ref=fwdslsh/fhold-');
	expect(build.with['cache-to']).toContain("steps.registry.outputs.trusted == 'true'");
	const staging = gates.jobs.images.steps.find((step: any) =>
		step.run?.includes('docker push')
	);
	expect(staging.run).toContain('release-candidate.mjs image');
	expect(staging.if).toBe('inputs.candidate');
	expect(gates.jobs.images.steps.indexOf(staging)).toBeGreaterThan(
		gates.jobs.images.steps.findIndex((step: any) => step.run?.includes('smoke-assistant-ci.mjs'))
	);
	for (const job of Object.values(release.jobs) as Array<{
		steps?: Array<{ uses?: string; run?: string }>;
	}>)
		for (const step of job.steps ?? []) {
			expect(step.uses ?? '').not.toContain('build-push-action');
			expect(step.uses ?? '').not.toContain('setup-qemu-action');
			expect(step.run ?? '').not.toMatch(/bun install|bun run --cwd.*(?:build|pack|bundle)/);
		}
	expect(release.jobs.candidates.needs).toEqual(['validate', 'gates']);
	expect(release.jobs.images.needs).toEqual(['validate', 'candidates']);
	expect(release.jobs.gates.with.candidate).toBe(true);
	for (const name of ['images', 'release']) {
		const download = release.jobs[name].steps.find((step: { uses?: string }) =>
			step.uses?.startsWith('actions/download-artifact@')
		);
		expect(download.with['artifact-ids']).toContain('needs.candidates.outputs');
		expect(download.with['run-id']).toBe('${{ needs.candidates.outputs.run_id }}');
		expect(download.with['digest-mismatch']).toBe('error');
	}
});

test('publication continues after reused gates are skipped but refuses failed prerequisites', () => {
	const release = Bun.YAML.parse(
		readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
	) as any;
	const expression = release.jobs.images.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
	// GitHub implicitly adds success() unless an explicit status function exists.
	const canPublish = (validate: string, candidates: string, scope: string, cancelled = false) => {
		if (!/\b(?:always|cancelled|success|failure)\(/.test(expression)) return false; // skipped ancestor
		return Function(
			'needs',
			'cancelled',
			`return (${expression})`
		)(
			{
				validate: {
					result: validate,
					outputs: { scope, images: scope === 'tools' ? '[]' : '["assistant"]' }
				},
				candidates: { result: candidates }
			},
			() => cancelled
		);
	};
	expect(canPublish('success', 'success', 'full')).toBe(true);
	for (const result of ['failure', 'cancelled', 'skipped']) {
		expect(canPublish(result, 'success', 'full')).toBe(false);
		expect(canPublish('success', result, 'full')).toBe(false);
	}
	expect(canPublish('success', 'success', 'tools')).toBe(false);
	expect(canPublish('success', 'success', 'full', true)).toBe(false);
	const steps = release.jobs.validate.steps;
	const source = steps.find((step: any) => step.id === 'source');
	for (const selected of ['', 'b'.repeat(40)]) {
		const output = join(temporary(), 'source-output');
		execFileSync('bash', ['-e', '-c', source.run], {
			env: {
				...process.env,
				CANDIDATE_SHA: selected,
				GITHUB_SHA: 'a'.repeat(40),
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: join(temporary(), 'summary')
			}
		});
		expect(readFileSync(output, 'utf8')).toBe(`sha=${selected || 'a'.repeat(40)}\n`);
	}
	for (const invalid of ['main', 'abc', 'a'.repeat(41), 'A'.repeat(40)])
		expect(() =>
			execFileSync('bash', ['-e', '-c', source.run], {
				env: { ...process.env, CANDIDATE_SHA: invalid },
				stdio: 'pipe'
			})
		).toThrow();
	const guard = steps.find(
		(step: any) => step.name === 'Require retained qualification for an explicitly selected source'
	);
	expect(guard.if).toBe(
		"inputs.candidate_sha != '' && steps.qualification.outputs.reused != 'true'"
	);
	expect(guard.run).toContain('exit 1');
	expect(release.jobs.validate.outputs.source_sha).toBe('${{ steps.source.outputs.sha }}');
	for (const name of ['candidates', 'release'])
		expect(release.jobs[name].steps[0].with.ref).toBe('${{ needs.validate.outputs.source_sha }}');
	// A publisher dependency can be repaired without rebuilding qualified bytes.
	// Only the publisher code follows the trusted workflow revision.
	expect(release.jobs.images.steps[0].with.ref).toBe('${{ github.sha }}');
	for (const name of ['images', 'release']) {
		const command = release.jobs[name].steps.find((step: any) =>
			step.run?.includes('scripts/release-candidate.mjs')
		);
		expect(command.run).toStartWith('GITHUB_SHA="$RELEASE_SOURCE_SHA" ');
		expect(command.env.RELEASE_SOURCE_SHA).toBe('${{ needs.validate.outputs.source_sha }}');
	}
	expect(
		release.jobs.release.steps.find(
			(step: any) => step.name === 'Publish the verified GitHub release'
		).env.RELEASE_SHA
	).toBe('${{ needs.validate.outputs.source_sha }}');
});
