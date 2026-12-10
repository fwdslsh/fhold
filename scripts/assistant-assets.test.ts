import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANAGED_FILES, SEEDED_FILES } from '../packages/lib/src/control-plane/seed-manifest.js';
import { assistantAssets, bakeAssistantAssets } from './bake-assistant-assets.mjs';

const outputs: string[] = [];
afterEach(() => { for (const path of outputs.splice(0)) rmSync(path, { recursive: true, force: true }); });
test('standalone Assistant uses the same allowlisted bytes without host or ingress assets', () => {
	const skeleton = join(import.meta.dir, '../packages/skeleton');
	const output = mkdtempSync(join(tmpdir(), 'fhold-assistant-assets-'));
	outputs.push(output);
	const assets = bakeAssistantAssets(skeleton, output);
	const prefixes = [
		'system/assistant/',
		'config/assistant/',
		'config/akm/',
		'system/codex/',
		'system/claude/',
		'knowledge/'
	];
	const source = [...MANAGED_FILES, ...SEEDED_FILES].filter((name) =>
		prefixes.some((prefix) => name.startsWith(prefix))
	);
	expect(assets.map((asset: { source: string }) => asset.source)).toEqual(source);
	expect(assistantAssets()).toEqual(assets);
	expect(new Set(assets.map((asset: { target: string }) => asset.target)).size).toBe(assets.length);
	for (const asset of assets) {
		expect(readFileSync(join(output, asset.source))).toEqual(
			readFileSync(join(skeleton, asset.source))
		);
		expect(asset.target).toMatch(
			/^\/(etc\/(opencode|akm|codex|claude-code)|home\/fhold\/\.config\/opencode|stash)\//
		);
	}
	// Boot seeding must never write release-owned system/ targets: they are
	// image-baked or read-only mounts, and a failed copy would abort startup.
	const seeded = assets.filter((asset: { source: string }) => /^(config|knowledge)\//.test(asset.source));
	expect(seeded.length).toBeGreaterThan(0);
	expect(readFileSync(join(output, 'manifest.tsv'), 'utf8')).toBe(
		seeded
			.map((asset: { source: string; target: string }) => `${asset.source}\t${asset.target}\n`)
			.join('')
	);
	expect(readFileSync(join(output, 'manifest.tsv'), 'utf8')).not.toMatch(/\t\/etc\/(opencode|codex|claude-code)\//);
});
