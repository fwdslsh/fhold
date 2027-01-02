import { expect, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { custodyFiles, manageCustody, parseCustodyRequest } from './credential-custody.js';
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
	const newCredential = { ...input, createOnly: true };
	expect(parseOperationInput('agent.custody', newCredential)).toEqual(newCredential);
	expect(parseManagementInput('agent.custody', newCredential)).toEqual(newCredential);
});

it('lists credential names without opening any private files', () => {
	const directories = new Map([
		['/var/lib/fhold-credentials', []],
		['/var/lib/fhold-credentials/akm', []],
		['/var/lib/fhold-credentials/akm/tasks', ['admin-check.yml', 'host-task.yml']],
		['/var/lib/fhold-credentials/akm/secrets', ['service-token', 'bad.txt']]
	]);
	let metadata: unknown;
	const fs = {
		lstatSync(path: string) {
			return directories.has(path) ? { isDirectory: () => true, uid: 1101, mode: 0o700 } : undefined;
		},
		readdirSync(path: string) {
			return directories.get(path)?.map((name) => ({ name, isFile: () => true }));
		},
		readFileSync(fd: number) {
			expect(fd).toBe(0);
			return '{"action":"inspect"}';
		}
	};
	const exit = new Error('completed');
	expect(() =>
		runInNewContext(custodyFiles, {
			require: (id: string) => id === 'node:fs' ? fs : {},
			console: { log: (value: string) => { metadata = JSON.parse(value); } },
			process: { exit: () => { throw exit; } }
		})
	).toThrow(exit);
	expect(metadata).toEqual({ tasks: ['check'], credentials: ['service-token'] });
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
