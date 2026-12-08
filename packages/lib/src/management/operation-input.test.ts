import { expect, test } from 'bun:test';
import { defaultRecoverySettings } from '../control-plane/recovery-config.js';
import { parseOperationInput, parseRequestContext } from './operation-input.js';

test('operation ingress returns typed recovery documents and separates confirmation', () => {
	const input = parseOperationInput('data.recovery.save', {
		baselineDigest: 'a'.repeat(64),
		settings: defaultRecoverySettings('agent'),
		selection: { version: 1, paths: [], sqlite: [] },
		confirmed: true,
		ignored: 'not part of the DTO'
	});
	expect(input.settings.instanceId).toBe('agent');
	expect(input.selection).toMatchObject({ version: 1, paths: [], sqlite: [] });
	expect(parseRequestContext({ confirmed: true })).toEqual({ confirmed: true });
	expect('confirmed' in input).toBe(false);
	expect('ignored' in input).toBe(false);
});
test('checkpoint package ingress drops unknown fields and requires complete import intent', () => {
	expect(
		parseOperationInput('data.recovery.package', {
			operation: 'export',
			directory: '/private/package',
			ignored: 'drop'
		})
	).toEqual({ operation: 'export', directory: '/private/package' });
	expect(() =>
		parseOperationInput('data.recovery.package', {
			operation: 'import',
			directory: '/private/package'
		})
	).toThrow('empty destination');
	expect(() =>
		parseOperationInput('data.recovery.package', {
			operation: 'delete',
			directory: '/private/package'
		})
	).toThrow('export, preview or import');
});

test('native readiness input drops transport fields and rejects non-boolean confirmation', () => {
	expect(
		parseOperationInput('agent.readiness', {
			provider: 'openai',
			model: 'gpt-test',
			signal: 'not-a-signal',
			timeoutMs: 1
		})
	).toEqual({ provider: 'openai', model: 'gpt-test' });
	expect(() => parseRequestContext({ confirmed: 'yes' })).toThrow(
		'Confirmation must be true or false.'
	);
	expect(() => parseOperationInput('host.logs', { tail: false })).toThrow('Log tail');
});

test('connection detail updates can omit a model without accepting an invalid model value', () => {
	const input = { provider: 'existing', name: 'Existing endpoint', url: 'http://192.0.2.1/v1' };
	expect(parseOperationInput('agent.saveEndpoint', input)).toEqual(input);
	expect(() => parseOperationInput('agent.saveEndpoint', { ...input, model: '' })).toThrow(
		'Model is required'
	);
});

test('valid form blanks preserve saved portal tokens and native press-Enter answers', () => {
	expect(
		parseOperationInput('apps.portal.saveToken', {
			portal: 'slack',
			botToken: '',
			appToken: 'replacement-token'
		})
	).toEqual({ portal: 'slack', appToken: 'replacement-token' });
	expect(
		parseOperationInput('agent.remote', { action: 'input', tool: 'claude', input: '' })
	).toEqual({ action: 'input', tool: 'claude', input: '' });
	expect(() => parseOperationInput('agent.remote', { action: ['enable'], tool: 'claude' })).toThrow(
		'Invalid native remote request.'
	);
	expect(() =>
		parseOperationInput('agent.remote', {
			action: 'enable',
			tool: 'codex',
			sandbox: ['workspace-write']
		})
	).toThrow('Invalid Codex sandbox mode.');
});

test('hosting log input preserves the selected system or console source', () => {
	for (const type of ['system', 'console'])
		expect(
			parseOperationInput('host.logs', { type, revision: 'revision-1', container: 'assistant' })
		).toEqual({ type, revision: 'revision-1', container: 'assistant' });
	expect(() => parseOperationInput('host.logs', { type: ['console'] })).toThrow('Log type');
});

test('restart input excludes console-only selectors', () => {
	expect(
		parseOperationInput('host.restart', {
			revision: 'revision-1',
			replica: 'replica-1',
			container: 'assistant'
		})
	).toEqual({ revision: 'revision-1' });
});

test('credential and recovery inputs validate once before Admin or SSH dispatch', () => {
	expect(
		parseOperationInput('apps.credentials.updatePolicy', {
			username: 'owner',
			policy: 'read',
			previousPolicy: 'chat'
		})
	).toEqual({ username: 'owner', policy: 'read', previousPolicy: 'chat' });
	expect(() =>
		parseOperationInput('apps.credentials.updatePolicy', {
			username: 'owner',
			policy: 'typo',
			previousPolicy: 'chat'
		})
	).toThrow('Policy');
	expect(
		parseOperationInput('data.recovery.setCredential', {
			connectionString: 'UseDevelopmentStorage=true'
		})
	).toEqual({ connectionString: 'UseDevelopmentStorage=true' });
	expect(() =>
		parseOperationInput('data.recovery.save', {
			baselineDigest: 'bad',
			settings: { enabled: 'yes' },
			selection: {}
		})
	).toThrow();
});
