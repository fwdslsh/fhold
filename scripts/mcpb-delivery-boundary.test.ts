import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');

test('MCPB signing tooling stays outside the delivered unsigned bridge', () => {
	const manifest = JSON.parse(
		readFileSync(join(root, 'packages/claude-desktop/package.json'), 'utf8')
	) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
	expect(manifest.devDependencies['@anthropic-ai/mcpb']).toBeDefined();
	expect(manifest.dependencies['@anthropic-ai/mcpb']).toBeUndefined();
	expect(manifest.dependencies['node-forge']).toBeUndefined();
	const packed = spawnSync('bun', ['run', '--cwd', join(root, 'packages/claude-desktop'), 'pack'], {
		encoding: 'utf8'
	});
	expect(packed.status, packed.stderr).toBe(0);
	const bundle = readFileSync(packed.stdout.trim().split('\n').at(-1) ?? '');
	expect(bundle.subarray(0, 2).toString()).toBe('PK');
	// The mcpb signer appends this header; the delivered bundle stays unsigned.
	expect(bundle.includes('MCPB_SIG_V1')).toBe(false);
	const bridge = readFileSync(join(root, 'packages/claude-desktop/dist/server/index.js'), 'utf8');
	expect(bridge).not.toContain('node-forge');
	expect(bridge).not.toContain('@anthropic-ai/mcpb');
});
