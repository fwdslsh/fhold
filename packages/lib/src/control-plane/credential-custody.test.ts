import { expect, it } from 'bun:test';
import { manageCustody, parseCustodyRequest } from './credential-custody.js';
import { parseOperationInput } from '../management/operation-input.js';
import { parseManagementInput } from '../management/wire-input.js';
import { createFholdState } from './foundation.js';

it('validates custody ingress without reflecting private input and strips unknown fields', () => {
	const canary = 'private-input-canary';
	for (const request of [
		{ action: 'set-secret', name: '../../escape', value: canary },
		{ action: 'approve', name: 'probe', digest: canary },
		{ action: 'save-task', name: 'probe', credential: 'x\nALL', script: canary },
		{ action: 'set-secret', name: 'probe', value: canary + '\0' }
	]) {
		try {
			parseCustodyRequest(request);
			throw Error('unexpected success');
		} catch (error) {
			expect(String(error)).not.toContain(canary);
			expect(String(error)).not.toContain('unexpected success');
		}
	}
	expect(parseCustodyRequest({ action: 'inspect', value: canary })).toEqual({ action: 'inspect' });
	const input = { action: 'set-secret', name: 'service', value: canary };
	expect(parseOperationInput('agent.custody', input)).toEqual(input);
	expect(parseManagementInput('agent.custody', input)).toEqual(input);
});

it('requires explicit confirmation before any credential mutation or Docker invocation', async () => {
	await expect(
		manageCustody(createFholdState('/nonexistent/custody-test'), {
			action: 'set-secret',
			name: 'probe',
			value: 'canary'
		})
	).rejects.toThrow('Confirm');
});
