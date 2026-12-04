import { expect, test } from 'bun:test';
import { mergeDeploymentDraft, parseDeploymentPatch } from './provisioning-input.js';

test('returning to saved values removes only the selected pending fields, without mutating the previous draft', () => {
	const previous = {
		image: 'example/image:next',
		environment: {
			FH_KEEPALIVE_MODE: 'always',
			FH_KEEPALIVE_URL: 'https://pending.example',
			FH_TIMEZONE: 'UTC',
			FH_CODEX_SANDBOX: null
		}
	};
	const before = structuredClone(previous);
	expect(
		mergeDeploymentDraft(previous, {
			reset: { environment: ['FH_KEEPALIVE_MODE', 'FH_KEEPALIVE_URL'] }
		})
	).toEqual({
		image: 'example/image:next',
		environment: { FH_TIMEZONE: 'UTC', FH_CODEX_SANDBOX: null }
	});
	expect(previous).toEqual(before);
});

test('reset is distinct from deleting a saved environment value and is never persisted as draft state', () => {
	expect(
		mergeDeploymentDraft(
			{ environment: { FH_TIMEZONE: 'UTC' } },
			{ environment: { FH_TIMEZONE: null } }
		)
	).toEqual({ environment: { FH_TIMEZONE: null } });
	expect(
		mergeDeploymentDraft(
			{ environment: { FH_TIMEZONE: null } },
			{ reset: { environment: ['FH_TIMEZONE'] } }
		)
	).toBeUndefined();
	expect(
		mergeDeploymentDraft(undefined, { reset: { environment: ['FH_KEEPALIVE_MODE'] } })
	).toBeUndefined();
	expect(
		mergeDeploymentDraft(
			{ environment: { FH_KEEPALIVE_MODE: 'always' } },
			{
				reset: { environment: ['FH_KEEPALIVE_MODE'] },
				environment: { FH_KEEPALIVE_MODE: 'confirmed' }
			}
		)
	).toEqual({ environment: { FH_KEEPALIVE_MODE: 'confirmed' } });
});

test('reset accepts only explicit supported pending fields, never wildcards, secrets or whole environment deletion', () => {
	for (const reset of [
		{ fields: ['environment'] },
		{ fields: ['*'] },
		{ fields: ['__proto__'] },
		{ environment: ['PASSWORD'] },
		{ environment: ['*'] },
		{ environment: 'FH_KEEPALIVE_MODE' },
		{ all: true },
		[]
	]) {
		expect(() => parseDeploymentPatch({ reset })).toThrow();
	}
});
