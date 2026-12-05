import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultStackConfig, parseStackConfig, readStackConfig, writeStackConfig } from './stack-config.js';
import { stackEnvFile } from './foundation.js';
import { parseDeploymentPatch } from './provisioning-input.js';
import { keepaliveConfig } from '../../../../plugins/fhold/scripts/activity.mjs';

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

test('saving unrelated intent preserves existing environment preferences; explicit keep-alive settings reach the native image contract', () => {
	const home = mkdtempSync(join(tmpdir(), 'fhold-keepalive-config-')); homes.push(home);
	const config = defaultStackConfig(home);
	writeStackConfig(home, config);
	writeFileSync(stackEnvFile(home), readFileSync(stackEnvFile(home), 'utf8') + '\nFH_KEEPALIVE_URL=https://assistant.example/api/info\nFH_KEEPALIVE_AUTH=opencode\nFH_KEEPALIVE_AUTHORIZATION_FILE=/private/token\n');
	writeStackConfig(home, config);
	expect(readFileSync(stackEnvFile(home), 'utf8')).toContain('FH_KEEPALIVE_AUTHORIZATION_FILE=/private/token');
	for (const mode of ['off', 'confirmed', 'aggressive', 'always'] as const) {
		config.assistant.keepalive = { mode };
		writeStackConfig(home, config);
		const env = readFileSync(stackEnvFile(home), 'utf8');
		expect(env).toContain(`FH_KEEPALIVE_MODE=${mode}`);
		expect(env).toContain('FH_KEEPALIVE_URL=https://assistant.example/api/info');
		expect(env).toContain('FH_KEEPALIVE_AUTH=opencode');
		expect(readStackConfig(home)).toMatchObject({ ok: true, config: { assistant: { keepalive: { mode } } } });
		expect(keepaliveConfig({ FH_KEEPALIVE_MODE: mode, FH_KEEPALIVE_URL: 'https://assistant.example/api/info' }, []).enabled).toBe(mode !== 'off');
	}
});

test('stack and deployment boundaries reject invalid modes and unsafe URL shapes', () => {
	for (const [field, value] of [['mode', 'passive'], ['mode', 'activity'], ['mode', true], ['url', 'file:///tmp/target'], ['url', 'https://user:pass@example.com'], ['url', 'https://example.com/#secret'], ['auth', 'token']] as const) {
		const config = defaultStackConfig();
		(config.assistant as Record<string, unknown>).keepalive = { [field]: value };
		expect(parseStackConfig(config).ok).toBe(false);
		expect(() => parseDeploymentPatch({ environment: { [`FH_KEEPALIVE_${field.toUpperCase()}`]: value } })).toThrow();
	}
});
