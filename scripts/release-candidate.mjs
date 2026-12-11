import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	createReadStream,
	readFileSync,
	readdirSync,
	lstatSync,
	writeFileSync,
	mkdirSync,
	copyFileSync,
	appendFileSync,
	existsSync
} from 'node:fs';
import { join } from 'node:path';
import { releaseImages, imageVariants } from './release-scope.mjs';

export const components = imageVariants(['assistant', 'guardian', 'portal']);
export const architectures = ['amd64', 'arm64'];
const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const run = (command, args) =>
	execFileSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

export function candidateKinds(scope) {
	const images = imageVariants(releaseImages(scope));
	return [
		'cli-x64',
		'cli-arm64',
		'admin',
		...(scope === 'full' ? ['mcpb'] : []),
		...images.flatMap((image) => architectures.map((arch) => `image-${image}-${arch}`))
	];
}

const candidateName = /^candidate-([1-9][0-9]*)-(.+)$/;
const candidateJob = (kind) => {
	const image = /^image-(.+)-(amd64|arm64)$/.exec(kind);
	if (image) return `gates / Build ${image[1]} (linux/${image[2]})`;
	if (kind === 'mcpb') return 'gates / stack quality';
	if (kind === 'admin') return 'gates / Build optional admin for linux';
	return `gates / Build CLI fhold-cli-linux-${kind.slice(4)}`;
};

// Each gate job names its artifact after the run attempt that built it, and
// "Re-run failed jobs" keeps the artifacts of jobs that had already succeeded.
// A successful run can therefore hold candidates from several attempts. Select
// the newest build of each kind, and only when the job listed as successful in
// the run's final attempt is the one that built it. Nothing is renamed: each
// receipt is later verified against the attempt that sealed it.
export function selectArtifacts(artifacts, scope, attempt, jobs) {
	assert(Number.isSafeInteger(attempt) && attempt > 0, 'Invalid run attempt');
	return candidateKinds(scope).map((kind) => {
		const builds = artifacts.flatMap((artifact) => {
			const match = candidateName.exec(artifact.name);
			return match?.[2] === kind && Number(match[1]) <= attempt
				? [{ artifact, attempt: Number(match[1]) }]
				: [];
		});
		const newest = Math.max(...builds.map((build) => build.attempt));
		const matches = builds.filter((build) => build.attempt === newest);
		assert.equal(matches.length, 1, `Missing or duplicate candidate: ${kind}`);
		const artifact = matches[0].artifact;
		assert(
			!artifact.expired &&
				Number.isSafeInteger(artifact.id) &&
				artifact.id > 0 &&
				/^sha256:[a-f0-9]{64}$/.test(artifact.digest),
			`Invalid artifact: ${kind}`
		);
		const built = jobs.filter((job) => job.name === candidateJob(kind));
		const created = Date.parse(artifact.created_at);
		assert(
			built.length === 1 &&
				built[0].conclusion === 'success' &&
				created >= Date.parse(built[0].started_at) &&
				created <= Date.parse(built[0].completed_at),
			`Candidate was not built by its successful job: ${kind}`
		);
		return { kind, id: artifact.id, digest: artifact.digest, attempt: newest };
	});
}

// Publication downloads only the selected artifacts, each into a directory
// named after the attempt that built it. That attempt can be older than the
// run's final attempt, never newer, and its own receipt must name it.
function candidate(directory, kind, expected) {
	const attempts = readdirSync(directory).flatMap((name) => {
		const match = candidateName.exec(name);
		return match?.[2] === kind ? [Number(match[1])] : [];
	});
	assert(
		attempts.length === 1 && attempts[0] <= expected.attempt,
		`Missing or duplicate candidate: ${kind}`
	);
	return {
		path: join(directory, `candidate-${attempts[0]}-${kind}`),
		sealed: { ...expected, attempt: attempts[0] }
	};
}

async function fileDigest(path) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return `sha256:${hash.digest('hex')}`;
}

function identity() {
	const value = {
		sha: process.env.GITHUB_SHA,
		version: process.env.VERSION,
		run: Number(process.env.CANDIDATE_RUN_ID || process.env.GITHUB_RUN_ID),
		attempt: Number(process.env.CANDIDATE_ATTEMPT || process.env.GITHUB_RUN_ATTEMPT)
	};
	assert(
		/^[a-f0-9]{40}$/.test(value.sha) &&
			typeof value.version === 'string' &&
			/^[0-9A-Za-z.+-]+$/.test(value.version),
		'Invalid candidate identity'
	);
	assert(
		Number.isSafeInteger(value.run) &&
			value.run > 0 &&
			Number.isSafeInteger(value.attempt) &&
			value.attempt > 0,
		'Invalid candidate run'
	);
	return value;
}

export async function seal(directory, kind, expected = identity()) {
	const files = {};
	for (const name of readdirSync(directory).sort()) {
		assert(
			/^[0-9A-Za-z._-]+$/.test(name) && name !== 'receipt.json',
			'Unexpected candidate filename'
		);
		assert(lstatSync(join(directory, name)).isFile(), 'Candidate must contain regular files');
		files[name] = await fileDigest(join(directory, name));
	}
	assert(Object.keys(files).length > 0, 'Empty candidate');
	const receipt = { schema: 1, ...expected, kind, files };
	writeFileSync(join(directory, 'receipt.json'), `${JSON.stringify(receipt)}\n`);
	return receipt;
}

export async function verify(directory, kind, expected = identity()) {
	assert(lstatSync(join(directory, 'receipt.json')).isFile(), 'Receipt must be a regular file');
	const receipt = json(join(directory, 'receipt.json'));
	assert.equal(receipt.schema, 1);
	for (const [key, value] of Object.entries({ ...expected, kind }))
		assert.equal(receipt[key], value, `Candidate ${key} mismatch`);
	const names = readdirSync(directory)
		.filter((name) => name !== 'receipt.json')
		.sort();
	assert(names.length > 0, 'Empty candidate');
	assert.deepEqual(names, Object.keys(receipt.files).sort(), 'Candidate file set changed');
	for (const name of names) {
		assert(
			/^[0-9A-Za-z._-]+$/.test(name) && lstatSync(join(directory, name)).isFile(),
			'Unsafe candidate file'
		);
		assert.equal(
			await fileDigest(join(directory, name)),
			receipt.files[name],
			`Candidate digest mismatch: ${name}`
		);
	}
	return receipt;
}

// Inspect one pushed image index: read(descriptor) returns its raw bytes, and
// every byte is checked against the digest and size that reference it.
export async function inspectImage(read, root, platform, expected = identity()) {
	const blob = async (descriptor) => {
		assert(/^sha256:[a-f0-9]{64}$/.test(descriptor.digest), 'Invalid OCI digest');
		const bytes = await read(descriptor);
		assert.equal(Buffer.byteLength(bytes), descriptor.size);
		assert.equal(digest(bytes), descriptor.digest, 'OCI descriptor digest mismatch');
		return JSON.parse(bytes);
	};
	const index = await blob(root);
	const [os, architecture] = platform.split('/');
	const executable = index.manifests.filter(
		(entry) => entry.platform?.os === os && entry.platform?.architecture === architecture
	);
	assert.equal(executable.length, 1, 'Expected one native platform image');
	const manifest = await blob(executable[0]);
	const config = await blob(manifest.config);
	assert.equal(config.os, os);
	assert.equal(config.architecture, architecture);
	assert.equal(config.config.Labels['org.opencontainers.image.revision'], expected.sha);
	assert.equal(config.config.Labels['org.opencontainers.image.version'], expected.version);
	const attestations = index.manifests.filter(
		(entry) =>
			entry.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest' &&
			entry.annotations?.['vnd.docker.reference.digest'] === executable[0].digest
	);
	assert.equal(
		index.manifests.length,
		executable.length + attestations.length,
		'Unexpected platform or attestation'
	);
	const predicates = new Set();
	for (const entry of attestations) {
		for (const layer of (await blob(entry)).layers) {
			const statement = await blob(layer);
			assert(
				statement.subject?.some(
					(subject) => subject.digest?.sha256 === executable[0].digest.slice(7)
				),
				'Wrong attestation subject'
			);
			predicates.add(statement.predicateType);
		}
	}
	assert(
		predicates.has('https://spdx.dev/Document') &&
			[...predicates].some((type) => type.startsWith('https://slsa.dev/provenance/')),
		'Missing SBOM or provenance'
	);
	return {
		platform,
		index: root.digest,
		manifest: executable[0].digest,
		descriptors: index.manifests,
		config: manifest.config.digest,
		diffIDs: config.rootfs.diff_ids
	};
}

export function assertLoadedImage(info, loaded) {
	// Docker's classic store identifies a config; its containerd store identifies
	// the imported index (or platform manifest with --platform). All three hashes
	// are verified members of this one OCI graph, including its config descriptor.
	assert(
		[info.config, info.manifest, info.index].includes(loaded.Id),
		'Tested image differs from candidate OCI graph'
	);
	assert.equal(
		`${loaded.Os}/${loaded.Architecture}`,
		info.platform,
		'Tested platform differs from candidate'
	);
	assert.deepEqual(loaded.RootFS.Layers, info.diffIDs, 'Tested rootfs differs from candidate');
}

const manifestTypes = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.oci.image.manifest.v1+json'
];

// Read a candidate from Docker Hub's registry API, using the runner's login
// when present so reads do not count against anonymous pull limits.
async function registryReader(repository) {
	const config = join(process.env.DOCKER_CONFIG || join(process.env.HOME, '.docker'), 'config.json');
	const login = existsSync(config) ? json(config).auths?.['https://index.docker.io/v1/']?.auth : undefined;
	const auth = await fetch(
		`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repository}:pull`,
		login ? { headers: { authorization: `Basic ${login}` } } : {}
	);
	assert(auth.ok, `Registry login failed: ${auth.status}`);
	const { token } = await auth.json();
	const get = async (path, accept) => {
		const response = await fetch(`https://registry-1.docker.io/v2/${repository}/${path}`, {
			headers: { authorization: `Bearer ${token}`, accept: accept.join(', ') }
		});
		assert(response.ok, `Registry read failed: ${path}: ${response.status}`);
		return Buffer.from(await response.arrayBuffer()).toString('utf8');
	};
	return {
		root: async (tag) => {
			const bytes = await get(`manifests/${tag}`, manifestTypes.slice(0, 1));
			return { digest: digest(bytes), size: Buffer.byteLength(bytes) };
		},
		read: (descriptor) =>
			manifestTypes.includes(descriptor.mediaType)
				? get(`manifests/${descriptor.digest}`, [descriptor.mediaType])
				: get(`blobs/${descriptor.digest}`, ['*/*'])
	};
}

export function combinedIndex(images) {
	assert.deepEqual(
		images.map((image) => image.platform).sort(),
		['linux/amd64', 'linux/arm64'],
		'Both native platforms are required'
	);
	return {
		schemaVersion: 2,
		mediaType: 'application/vnd.oci.image.index.v1+json',
		manifests: images.flatMap((image) => image.descriptors)
	};
}

export function publicationAction(existing, expectedDigest) {
	assert(/^sha256:[a-f0-9]{64}$/.test(expectedDigest), 'Invalid candidate index digest');
	if (existing === null) return 'copy';
	assert(
		/^sha256:[a-f0-9]{64}$/.test(existing?.digest),
		'Registry did not return an immutable digest'
	);
	assert.equal(
		existing.digest,
		expectedDigest,
		'Published version has different bytes; use a new version'
	);
	return 'reuse';
}

export function candidateTag(component, arch, expected = identity()) {
	assert(components.includes(component) && architectures.includes(arch), 'Unknown image target');
	assert(/^[a-f0-9]{40}$/.test(expected.sha), 'Invalid candidate SHA');
	assert(
		Number.isSafeInteger(expected.run) &&
			expected.run > 0 &&
			Number.isSafeInteger(expected.attempt) &&
			expected.attempt > 0,
		'Invalid candidate run'
	);
	return `fwdslsh/fhold-${component}:candidate-${expected.sha}-${expected.run}-${expected.attempt}-${arch}`;
}

const registryManifest = (reference) =>
	JSON.parse(
		run('docker', ['buildx', 'imagetools', 'inspect', reference, '--format', '{{json .Manifest}}'])
	);

export function assertRegistryImage(info, component, arch, manifest) {
	assert(components.includes(component) && architectures.includes(arch), 'Unknown image target');
	assert.equal(info.platform, `linux/${arch}`);
	assert(/^sha256:[a-f0-9]{64}$/.test(info.index), 'Invalid image index');
	assert.equal(
		info.reference,
		`fwdslsh/fhold-${component}@${info.index}`,
		'Unexpected candidate registry'
	);
	assert.equal(manifest.digest, info.index, 'Staged index changed');
	assert.deepEqual(manifest.manifests, info.descriptors, 'Staged descriptors changed');
}

// Bind the candidate buildx pushed to its tag to the image the suites test.
async function image(directory, component, platform) {
	const arch = platform.replace(/^linux\//, '');
	const [repository, tag] = candidateTag(component, arch).split(':');
	const registry = await registryReader(repository);
	const info = await inspectImage(registry.read, await registry.root(tag), platform);
	assertLoadedImage(info, JSON.parse(run('docker', ['image', 'inspect', `fhold/${component}:ci`]))[0]);
	info.reference = `${repository}@${info.index}`;
	assertRegistryImage(info, component, arch, registryManifest(info.reference));
	writeFileSync(join(directory, 'image.json'), `${JSON.stringify(info)}\n`);
}

export function promotionBytes(output, images) {
	// Buildx prints the exact bytes it would push followed by one newline.
	assert(output.endsWith('\n'), 'Expected buildx manifest output');
	const bytes = output.slice(0, -1);
	const manifest = JSON.parse(bytes);
	const expected = combinedIndex(images);
	// Buildx places attestations after executable manifests. Descriptor order
	// may change; the complete descriptor objects and multiplicity must not.
	const ordered = (entries) => [...entries].sort((a, b) => a.digest.localeCompare(b.digest));
	assert.deepEqual(
		{ ...manifest, manifests: ordered(manifest.manifests) },
		{ ...expected, manifests: ordered(expected.manifests) },
		'Promotion changed the qualified OCI graph'
	);
	return bytes;
}

async function promote(directory, component, dryRun) {
	assert(components.includes(component), 'Unknown component');
	const expected = identity();
	const images = [];
	for (const arch of architectures) {
		const kind = `image-${component}-${arch}`;
		const { path, sealed } = candidate(directory, kind, expected);
		const receipt = await verify(path, kind, sealed);
		assert.deepEqual(
			Object.keys(receipt.files),
			['image.json'],
			'Expected a registry candidate receipt'
		);
		const info = json(join(path, 'image.json'));
		// Refuse mutable tags, other registries, or a graph different from the
		// sealed, native-tested candidate. Buildx fetches manifests, not rootfs tarballs.
		assert.equal(info.reference, `fwdslsh/fhold-${component}@${info.index}`);
		assert(/^sha256:[a-f0-9]{64}$/.test(info.index), 'Invalid candidate index');
		assertRegistryImage(info, component, arch, registryManifest(info.reference));
		images.push(info);
	}
	const sources = images.map((image) => image.reference);
	const bytes = promotionBytes(
		run('docker', ['buildx', 'imagetools', 'create', '--dry-run', ...sources]),
		images
	);
	const expectedDigest = digest(bytes);
	const target = `fwdslsh/fhold-${component}:${expected.version}`;
	if (!dryRun) {
		let existing = null;
		try {
			existing = JSON.parse(
				run('docker', ['buildx', 'imagetools', 'inspect', target, '--format', '{{json .Manifest}}'])
			);
		} catch (error) {
			if (!/manifest unknown|not found/i.test(String(error.stderr))) throw error;
		}
		if (publicationAction(existing, expectedDigest) === 'copy')
			console.log(run('docker', ['buildx', 'imagetools', 'create', '--tag', target, ...sources]));
		assert.equal(
			JSON.parse(
				run('docker', ['buildx', 'imagetools', 'inspect', target, '--format', '{{json .Manifest}}'])
			).digest,
			expectedDigest,
			'Published digest changed'
		);
	}
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, `digest=${expectedDigest}\n`);
	console.log(
		`${component}: ${expectedDigest}${dryRun ? ' (verified registry candidate; no release tag published)' : ''}`
	);
}

export async function assemble(directory, destination, scope, expected = identity()) {
	mkdirSync(destination, { recursive: true });
	for (const kind of candidateKinds(scope).filter((kind) => !kind.startsWith('image-'))) {
		const { path, sealed } = candidate(directory, kind, expected);
		const receipt = await verify(path, kind, sealed);
		for (const name of Object.keys(receipt.files)) {
			assert(!existsSync(join(destination, name)), 'Duplicate release asset');
			copyFileSync(join(path, name), join(destination, name));
		}
	}
}

if (import.meta.main) {
	const [command, directory, kind, platform] = process.argv.slice(2);
	if (command === 'seal') await seal(directory, kind);
	else if (command === 'verify') await verify(directory, kind);
	else if (command === 'image') await image(directory, kind, platform);
	else if (command === 'tag') console.log(candidateTag(directory, kind));
	else if (command === 'promote') await promote(directory, kind, process.env.DRY_RUN !== 'false');
	else if (command === 'assemble') await assemble(directory, kind, process.env.SCOPE);
	else throw new Error('Expected seal, verify, tag, image, promote or assemble');
}
