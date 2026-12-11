import { expect, test } from 'bun:test';
import {
	capabilities,
	composeInstanceSession,
	supportedOperation,
	unsupportedOperation,
	type HostingSnapshot
} from '@fhold/lib';
import { runSessionConnectCommand } from './session-connect-command.js';
import { runSessionDataCommand } from './session-data-command.js';

function fixture() {
	const observed: HostingSnapshot = {
		ref: { kind: 'azure-container-apps', connectionId: 'cloud', resourceId: '/resource' },
		name: 'agent',
		location: '/resource',
		services: [],
		warnings: [],
		capabilities: capabilities([]),
		clientUrl: 'https://agent.example.test'
	};
	let inspections = 0;
	const inspect = async () => {
		inspections++;
		return observed;
	};
	const session = composeInstanceSession({
		ref: observed.ref,
		host: {
			inspect: supportedOperation(inspect),
			start: unsupportedOperation('no lifecycle'),
			stop: unsupportedOperation('no lifecycle'),
			restart: unsupportedOperation('no lifecycle'),
			logs: unsupportedOperation('no logs'),
			console: unsupportedOperation('no console')
		},
		inspectHost: inspect
	});
	return { session, observed, inspections: () => inspections };
}

test('a public link prints without a session lifetime', async () => {
	const f = fixture();
	const output: string[] = [];
	await runSessionConnectCommand(
		f.session,
		['opencode', '--json'],
		(text) => output.push(text),
		async () => {
			throw Error('must not wait');
		}
	);
	expect(JSON.parse(output[0]!)).toMatchObject({ url: 'https://agent.example.test' });
	expect(f.inspections()).toBe(1);
});

test('an address that lives only as long as the session stays open', async () => {
	const f = fixture();
	let waited = false;
	const inspect = f.session.inspect.bind(f.session);
	f.session.inspect = async () => ({
		...(await inspect()),
		apps: {
			config: { state: 'not-inspected', reason: 'not used' },
			status: { state: 'not-inspected', reason: 'not used' },
			connections: {
				state: 'known',
				observedAt: '2026-10-22T00:00:00Z',
				value: {
					mcp: { url: 'http://127.0.0.1:40003/mcp', sessionBound: true, note: 'native route' }
				}
			}
		}
	});
	const output: string[] = [];
	await runSessionConnectCommand(
		f.session,
		['--json'],
		(text) => output.push(text),
		async () => {
			waited = true;
		}
	);
	expect(waited).toBe(true);
	const printed = JSON.parse(output[0]!);
	expect(printed.url).toBe('http://127.0.0.1:40003/mcp');
	expect(printed.note).toContain('Keep this command running');
	expect(printed).not.toHaveProperty('sessionBound');
});

test('a missing MCP connection points to the one that exists', async () => {
	const f = fixture();
	await expect(runSessionConnectCommand(f.session, ['mcp'], () => {})).rejects.toThrow(
		'run connect opencode'
	);
});

test('shared archive operations receive caller paths and confirmation only in context', async () => {
	const f = fixture();
	const calls: unknown[] = [];
	f.session.data.backup = supportedOperation(async (input, context) => {
		calls.push([input, context]);
		return {
			product: 'fhold',
			version: 1,
			scope: 'instance',
			createdAt: '2026-10-22',
			sourceHome: '/remote/agent',
			projectName: 'agent',
			destination: input.destination,
			manifestPath: `${input.destination}/fhold-backup.json`,
			entryCount: 0,
			totalBytes: 0,
			omittedPaths: [],
			warnings: []
		};
	});
	await runSessionDataCommand(
		f.session,
		['backup', '--to=/local/export', '--full', '--confirm-stopped'],
		() => {}
	);
	expect(calls).toEqual([
		[
			{
				destination: '/local/export',
				full: true,
				includeProviderAuth: false,
				includeUserEnv: false,
				includePortalMaps: false,
				includeOAuth: false
			},
			{ confirmed: true }
		]
	]);
	expect(f.inspections()).toBe(0);
});

test('backup requires an explicit export scope before running the data adapter', async () => {
	const f = fixture();
	let called = false;
	f.session.data.backup = supportedOperation(async () => {
		called = true;
		throw new Error('must not run');
	});
	for (const [args, message] of [
		[['backup', '--to', '/local/export'], 'Choose --portable'],
		[['backup', '--to', '/local/export', '--portable', '--confirm-stopped'], 'only to --full']
	] as const)
		await expect(runSessionDataCommand(f.session, [...args], () => {})).rejects.toThrow(message);
	expect(called).toBe(false);
});

test('shared full restore applies exactly its preview digest through the same operation', async () => {
	const f = fixture();
	const calls: unknown[] = [];
	f.session.data.restoreInstance = supportedOperation(async (input, context) => {
		calls.push([input, context]);
		return {
			scope: 'instance',
			sourceHome: input.sourceHome,
			destinationHome: '/remote/agent',
			projectName: 'agent',
			copyCount: 0,
			totalBytes: 0,
			warnings: [],
			omittedPaths: [],
			digest: 'verified-preview'
		};
	});
	await runSessionDataCommand(
		f.session,
		['restore', '--from', '/local/export', '--full', '--apply', '--confirm-stopped'],
		() => {}
	);
	expect(calls).toHaveLength(2);
	expect(calls[1]).toEqual([
		{
			sourceHome: '/local/export',
			includeProviderAuth: false,
			includeUserEnv: false,
			includePortalMaps: false,
			includeOAuth: false,
			acknowledgeUnrestored: false,
			apply: true,
			previewDigest: 'verified-preview'
		},
		{ confirmed: true }
	]);
});

test('unsupported operations and malformed archive arguments never run a data adapter', async () => {
	const f = fixture();
	await expect(
		runSessionDataCommand(f.session, ['backup', '--to', '/unused', '--portable'], () => {})
	).rejects.toThrow('not configured');
	for (const args of [
		['backup', '--to', '/unused', '--typo'],
		['restore', '--from', '/unused', 'extra'],
		['backup']
	])
		await expect(runSessionDataCommand(f.session, args, () => {})).rejects.toThrow();
});
