/** Conservative input classification shared by PR CI and tooling publication. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { componentVersions, imageComponents, inferReleaseScope, releaseImages, imageVariants } from './release-scope.mjs';

const TOOLING_WORKSPACES = new Set(['packages/lib', 'packages/cli', 'packages/electron']);
const NATIVE_CI_INPUTS = new Set([
	'.github/workflows/ci.yml',
	'docker-bake.json',
	'packages/skeleton/assistant-editions.json',
	'.github/workflows/gates.yml',
	'.github/workflows/release.yml',
	'scripts/ci-scope.mjs',
	'scripts/release-qualification.mjs',
	'scripts/release-candidate.mjs',
	'scripts/release-candidate.test.ts',
	'scripts/release-scope.mjs',
	'.github/trivy-ignore.yaml',
	'scripts/smoke-assistant-ci.mjs',
	'scripts/smoke-assistant-ci.test.ts',
	'scripts/ci-scope.test.ts',
	'scripts/smoke-image.sh'
]);
const ALL_IMAGES = ['assistant', 'guardian', 'portal'];
// The credential-custody image smoke executes this guide's shell blocks with this overlay.
const ASSISTANT_DOCS = ['docs/credential-custody.md', 'docs/examples/credential-custody.compose.yml'];
const documentation = (path) =>
	(/^(?:docs\/|website\/)/.test(path) && !ASSISTANT_DOCS.includes(path)) ||
	/^containers\/(?:assistant|guardian|portal)\/README\.md$/.test(path) ||
	[
		'README.md',
		'CHANGELOG.md',
		'AGENTS.md',
		'LICENSE',
		'.github/workflows/deploy-docs.yml'
	].includes(path);

// Compare what non-tooling consumers actually resolve, not Bun's hoisting paths.
// An Admin-only addition may rehoist YAML without changing any runtime dependency.
// Bun's v1 text lock uses package-name paths (scoped names count as one segment).
// Unknown formats still select full qualification; no package-specific exceptions.
function toolingLockChange(beforeText, afterText, consumers) {
	const before = Bun.JSONC.parse(beforeText);
	const after = Bun.JSONC.parse(afterText);
	const metadata = (lock) => {
		if (lock.lockfileVersion !== 1 || lock.configVersion !== 1 || !lock.packages)
			throw new Error('Unsupported lockfile');
		const copy = structuredClone(lock);
		delete copy.packages;
		for (const [path, workspace] of Object.entries(copy.workspaces ?? {})) {
			if (consumers) delete workspace.version;
			if (consumers ? !consumers.includes(path) : TOOLING_WORKSPACES.has(path))
				for (const key of ['version', 'dependencies', 'devDependencies', 'optionalDependencies']) delete workspace[key];
		}
		return JSON.stringify(copy);
	};
	if (metadata(before) !== metadata(after)) return false;
	const names = (value) =>
		[
			...new Set([
				...Object.keys(value.dependencies ?? {}),
				...Object.keys(value.devDependencies ?? {}),
				...Object.keys(value.optionalDependencies ?? {}),
				...Object.keys(value.peerDependencies ?? {})
			])
		].sort();
	const resolution = (lock, parent, name) => {
		const parts = parent.match(/(?:@[^/]+\/)?[^/]+/g) ?? [];
		if (parts.join('/') !== parent) throw new Error('Unsupported package path');
		for (let count = parts.length; count >= 0; count--) {
			const path = [...parts.slice(0, count), name].join('/');
			if (Object.hasOwn(lock.packages, path)) return path;
		}
		return undefined; // Optional/platform/peer dependencies may be absent.
	};
	const node = (lock, path) => {
		const record = lock.packages[path];
		if (!Array.isArray(record) || typeof record[0] !== 'string')
			throw new Error('Unsupported package record');
		const workspace = record[0].split('@workspace:')[1];
		const value = workspace ? structuredClone(lock.workspaces[workspace]) : (record[2] ?? {});
		if (!value || value.bundled) throw new Error('Unsupported package metadata');
		if (workspace && (consumers || TOOLING_WORKSPACES.has(workspace))) delete value.version;
		return { record: JSON.stringify(workspace ? [record, value] : record), value };
	};
	const compared = new Set();
	const same = (left, right) => {
		if (left === undefined || right === undefined) return left === right;
		const pair = JSON.stringify([left, right]);
		if (compared.has(pair)) return true;
		compared.add(pair);
		const a = node(before, left);
		const b = node(after, right);
		return (
			a.record === b.record &&
			names(a.value).every((name) =>
				same(resolution(before, left, name), resolution(after, right, name))
			)
		);
	};
	for (const [path, workspace] of Object.entries(before.workspaces)) {
		if (consumers ? !consumers.includes(path) : TOOLING_WORKSPACES.has(path)) continue;
		for (const name of names(workspace))
			if (!same(resolution(before, workspace.name, name), resolution(after, workspace.name, name)))
				return false;
	}
	// Every changed lock record must be owned by a workspace. Do not silently
	// discard unexplained/orphan entries from a malformed or future lock format.
	for (const lock of [before, after]) {
		const reached = new Set();
		const visit = (path) => {
			if (path === undefined || reached.has(path)) return;
			reached.add(path);
			for (const name of names(node(lock, path).value)) visit(resolution(lock, path, name));
		};
		for (const workspace of Object.values(lock.workspaces)) {
			visit(resolution(lock, '', workspace.name));
			for (const name of names(workspace)) visit(resolution(lock, workspace.name, name));
		}
		for (const path of Object.keys(lock.packages))
			if (
				!reached.has(path) &&
				JSON.stringify(before.packages[path]) !== JSON.stringify(after.packages[path])
			)
				return false;
	}
	return true;
}

export function changeScope(files, readBefore, readAfter) {
	for (const path of files) {
		if (path === 'bun.lock') {
			try {
				if (toolingLockChange(readBefore(path), readAfter(path))) continue;
			} catch {
				/* Changed package resolutions or unreadable lock need runtime qualification. */
			}
			return 'full';
		}
		if (path === 'package.json') {
			const settings = (text) => {
				const json = JSON.parse(text);
				return JSON.stringify([
					json.dependencies,
					json.devDependencies,
					json.overrides,
					json.trustedDependencies,
					json.workspaces,
					json.packageManager,
					...['preinstall', 'install', 'postinstall', 'prepare'].map((name) => json.scripts?.[name])
				]);
			};
			try {
				if (settings(readBefore(path)) === settings(readAfter(path))) continue;
			} catch {}
			return 'full';
		}
		if (path === 'packages/lib/src/control-plane/seed-manifest.ts' || ASSISTANT_DOCS.includes(path)) return 'full';
		// Qualification code changes require exercising CI, but do not change
		// published runtime bytes. validationPlan owns that separate decision.
		if (NATIVE_CI_INPUTS.has(path)) continue;
		if (/^(?:packages\/(?:lib|cli|electron)\/|docs\/|website\/)/.test(path)) continue;
		if (/^(?:README|CHANGELOG|AGENTS|LICENSE)(?:\.md)?$/.test(path)) continue;
		if (
			[
				'.github/workflows/ci.yml',
				'.github/workflows/pr-admin.yml',
				'.github/workflows/admin-desktop-native.yml',
				'.github/workflows/gates.yml',
				'.github/workflows/release.yml',
				'.github/release-manifest.json',
				'scripts/ci-scope.mjs',
				'scripts/tooling-release.test.ts',
				'scripts/management-architecture.test.ts',
				'scripts/bump-release.mjs',
				'scripts/bump-release.test.ts',
				'scripts/validate-release-assets.mjs',
				'scripts/release-aggregates-hygiene.test.ts',
				'scripts/smoke-admin-artifact.mjs',
				'scripts/validate-admin-update-feeds.mjs',
				'scripts/admin-update-feeds.test.ts',
				'scripts/README.md',
				'.github/workflows/deploy-docs.yml'
			].includes(path)
		)
			continue;
		return 'full';
	}
	return 'tools';
}

/** Select verification, independently of which component versions to publish. */
export function validationPlan(files, readBefore, readAfter) {
	// Explicit repository policy: docs/site/lock-only changes use docs checks.
	// A runtime release still compares all inputs to its published runtime tag.
	if (files.length && files.every((path) => documentation(path) || path === 'bun.lock'))
		return { scope: 'none', images: [], admin: false };
	const nativeCiChanged = files.some((path) => NATIVE_CI_INPUTS.has(path));
	const scope =
		!files.length || nativeCiChanged || files.includes('package.json')
			? 'full'
			: changeScope(files, readBefore, readAfter);
	const admin =
		!files.length ||
		files.some((path) => {
			if (documentation(path)) return false;
			try {
				if (path.endsWith('package.json') && withoutVersion(readBefore(path)) === withoutVersion(readAfter(path))) return false;
				if (path === 'bun.lock' && toolingLockChange(readBefore(path), readAfter(path), [...TOOLING_WORKSPACES])) return false;
			} catch { /* Unknown declarations/resolutions retain desktop checks. */ }
			if (/^packages\/(?:electron|cli|lib|skeleton)\//.test(path)) return true;
			if (
				[
					'package.json',
					'bun.lock',
					'.github/release-manifest.json',
					'.github/workflows/pr-admin.yml',
					'.github/workflows/admin-desktop-native.yml',
					'scripts/smoke-admin-artifact.mjs',
					'scripts/ci-scope.mjs'
				].includes(path)
			)
				return true;
			if (/^(?:containers\/|plugins\/|packages\/(?:guardian|portal|claude-desktop)\/)/.test(path) || ASSISTANT_DOCS.includes(path))
				return false;
			// Unknown build/configuration inputs must not silently lose desktop checks.
			return true;
		});
	// Portal source and Dockerfile belong only to Portal. No other image imports them.
	// Manifests, lock changes, shared inputs and unknown files retain all images.
	const images = !files.length || nativeCiChanged ? ALL_IMAGES : runtimeImpact(files, readBefore, readAfter).filter((name) => imageComponents.includes(name));
	return { scope, images: scope === 'tools' ? [] : imageVariants(images), admin };
}

export function gitInputs(base, head, mergeBase = false) {
	const git = (args) =>
		execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	// Resolve before interpolating revision:path and refuse missing/ambiguous refs.
	base = git(['rev-parse', '--verify', `${base}^{commit}`]).trim();
	head = git(['rev-parse', '--verify', `${head}^{commit}`]).trim();
	if (mergeBase) base = git(['merge-base', base, head]).trim();
	const files = git(['diff', '--name-only', '-z', '--no-renames', base, head, '--'])
		.split('\0')
		.filter(Boolean);
	return [
		files,
		(path) => git(['show', `${base}:${path}`]),
		(path) => git(['show', `${head}:${path}`])
	];
}

const consumers = {
	assistant: ['containers/assistant/tools', 'containers/assistant/claude-tools', 'containers/assistant/codex-tools', 'plugins/fhold'],
	guardian: ['packages/guardian'],
	portal: ['packages/portal'],
	bridge: ['packages/claude-desktop']
};
const withoutVersion = (text) => {
	const value = JSON.parse(text);
	if (typeof value?.version !== 'string') throw new Error('Missing manifest version');
	delete value.version;
	return JSON.stringify(value);
};

/** Conservative proof for retaining published components. Unknown inputs affect all. */
export function runtimeImpact(files, readBefore, readAfter) {
	const affected = new Set();
	const all = Object.keys(consumers);
	const add = (names) => { for (const name of names) affected.add(name); };
	for (const path of files) {
		if (documentation(path)) continue;
		if (path === 'bun.lock') {
			for (const [name, roots] of Object.entries(consumers)) {
				try { if (toolingLockChange(readBefore(path), readAfter(path), roots)) continue; } catch {}
				affected.add(name);
			}
			continue;
		}
		if (path === 'package.json') {
			// The root audit command is a qualification gate, not an install or
			// artifact-build input. Changing it still runs CI, but does not change
			// retained runtime bytes. All other root metadata remains conservative.
			try {
				const normalize = (text) => {
					const value = JSON.parse(withoutVersion(text));
					if (value.scripts) delete value.scripts.audit;
					return value;
				};
				if (isDeepStrictEqual(normalize(readBefore(path)), normalize(readAfter(path)))) continue;
			} catch { /* Unknown manifests affect all components. */ }
		}
		if (path.endsWith('/package.json') || path === 'package.json' || path.endsWith('/plugin.json') || path === 'packages/claude-desktop/manifest.json') {
			try { if (withoutVersion(readBefore(path)) === withoutVersion(readAfter(path))) continue; } catch {}
		}
		if (path === 'packages/skeleton/system/stack/stack.compose.yml') {
			const normalized = (text) => text.replace(/\$\{(FH_(?:ASSISTANT|GUARDIAN|PORTAL)_VERSION):-[^}]*\}/g, '${$1:-VERSION}');
			try {
				const before = Bun.YAML.parse(normalized(readBefore(path)));
				const after = Bun.YAML.parse(normalized(readAfter(path)));
				const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
				if (!object(before) || !object(after) || !object(before.services) || !object(after.services)) throw new Error('Unsupported Compose document');
				const { services: left, ...leftShared } = before;
				const { services: right, ...rightShared } = after;
				if (![...Object.values(left), ...Object.values(right)].every(object)) throw new Error('Unsupported Compose service');
				if (!isDeepStrictEqual(leftShared, rightShared)) { add(all); continue; }
				// Native YAML resolves shared anchors. A change to one service
				// does not change unrelated images or the desktop extension.
				const owners = { assistant: 'assistant', guardian: 'guardian', discord: 'portal', slack: 'portal' };
				for (const service of new Set([...Object.keys(left), ...Object.keys(right)]))
					if (!isDeepStrictEqual(left[service], right[service]))
						add(Object.hasOwn(owners, service) ? [owners[service]] : all);
				continue;
			} catch { /* Unknown Compose inputs retain every component. */ }
			add(all); continue;
		}
		if (/^(?:containers\/assistant\/|plugins\/|packages\/skeleton\/)/.test(path) ||
			['scripts/bake-assistant-assets.mjs', 'packages/lib/src/control-plane/seed-manifest.ts', ...ASSISTANT_DOCS].includes(path)) { affected.add('assistant'); continue; }
		if (/^(?:containers\/guardian\/|packages\/guardian\/)/.test(path)) { affected.add('guardian'); continue; }
		if (/^(?:containers\/portal\/|packages\/portal\/)/.test(path)) { affected.add('portal'); continue; }
		if (path.startsWith('packages/claude-desktop/')) { affected.add('bridge'); continue; }
		if (/^packages\/(?:lib|cli|electron)\//.test(path) || path.startsWith('scripts/') || path.startsWith('.github/')) continue;
		add(all);
	}
	return all.filter((name) => affected.has(name));
}

export function assertRetainedComponents(scope, version, head = 'HEAD') {
	const retained = Object.keys(consumers).filter((name) => !releaseImages(scope).includes(name) && !(scope === 'full' && name === 'bridge'));
	const versions = componentVersions();
	for (const component of retained) {
		if (versions[component] === version) throw new Error(`Unselected ${component} is stamped with the new version`);
		// Resolving the public release tag also refuses an unpublished retained pin.
		if (runtimeImpact(...gitInputs(versions[component], head)).includes(component))
			throw new Error(`${component} inputs changed since ${versions[component]}; include it in the release`);
	}
}

export function gitScope(base, head = 'HEAD') {
	return changeScope(...gitInputs(base, head));
}

export function gitValidationPlan(base, head = 'HEAD', mergeBase = false) {
	try {
		if (!base || /^0+$/.test(base)) throw new Error('Missing diff base');
		return validationPlan(...gitInputs(base, head, mergeBase));
	} catch (error) {
		console.error(`Cannot prove a reduced CI scope: ${error.message}; running all checks`);
		return { scope: 'full', images: imageVariants(ALL_IMAGES), admin: true };
	}
}

export function releaseValidationPlan(scope, files) {
	// A release stamp selects publication scope, but cannot waive validation
	// of changes to the shared image pipeline itself.
	return files.some((path) => NATIVE_CI_INPUTS.has(path))
		? { scope: 'full', images: imageVariants(ALL_IMAGES), admin: true }
		: { scope, images: imageVariants(releaseImages(scope)), admin: true };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	let plan = gitValidationPlan(
		process.env.BASE_SHA,
		process.env.HEAD_SHA || 'HEAD',
		process.env.GITHUB_EVENT_NAME === 'pull_request'
	);
	if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF?.startsWith('refs/heads/release/')) {
		const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
		const scope = inferReleaseScope(version);
		assertRetainedComponents(scope, version);
		let files;
		try { [files] = gitInputs('origin/main', process.env.HEAD_SHA || 'HEAD'); }
		catch { files = [...NATIVE_CI_INPUTS]; } // No trustworthy base: qualify every image.
		plan = releaseValidationPlan(scope, files);
	}
	console.log(JSON.stringify(plan));
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`scope=${plan.scope}\nimages=${JSON.stringify(plan.images)}\nadmin=${plan.admin}\n`
		);
}
