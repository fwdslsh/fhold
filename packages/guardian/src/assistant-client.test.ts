import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantClient } from './assistant-client.js';

const temporary: string[] = [];
afterEach(async () => {
	for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true });
});

describe('OpenCode Assistant adapter', () => {
	it('keeps restricted folders denied after the example-file exception on read turns', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-read-policy-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		const requests: Request[] = [];
		const client = createAssistantClient({
			passwordFile,
			fetch: (async (input, init) => {
				const request = new Request(input, init);
				requests.push(request);
				return request.url.endsWith('/prompt') ? Response.json({ data: {} }) : new Response(null, { status: 204 });
			}) as typeof fetch
		});
		await client.runAsync('ses_1', 'msg_request', 'inspect', 'remote-read', AbortSignal.timeout(1000));
		const { permissions } = await requests[0]!.json();
		const reads = permissions.filter((rule: { action: string }) => rule.action === 'read');
		expect(reads).toEqual([
			{ action: 'read', resource: '*', effect: 'allow' },
			{ action: 'read', resource: '*.env', effect: 'deny' },
			{ action: 'read', resource: '*.env.*', effect: 'deny' },
			{ action: 'read', resource: '*.env.example', effect: 'allow' },
			...['env/*', '*/env/*', 'secrets/*', '*/secrets/*'].map((resource) => ({
				action: 'read', resource, effect: 'deny'
			}))
		]);
	});

	it('preserves native task annotations and outcomes, detects incomplete raw message pages', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-native-task-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		const metadata = { fholdGuardianA2a: { job: 'synthetic-job', context: 'synthetic-context' } };
		let queued: unknown;
		let paged = false;
		const client = createAssistantClient({
			passwordFile,
			fetch: (async (input, init) => {
				const request = new Request(input, init);
				const url = new URL(request.url);
				if (url.pathname.endsWith('/prompt')) {
					queued = await request.json();
					return Response.json({ data: {} });
				}
				if (url.pathname.endsWith('/inbox')) return Response.json({ data: [] });
				if (request.method !== 'GET') return new Response(null, { status: 204 });
				return Response.json({
					data: [
						{ type: 'user', id: 'msg_task', text: 'work', metadata, time: { created: 10 } },
						{ type: 'idle', id: 'idle_1', outcome: 'interrupted', time: { created: 12 } }
					],
					cursor: paged ? { next: 'older' } : {}
				});
			}) as typeof fetch
		});
		await client.runAsync(
			'ses_1',
			'msg_task',
			'work',
			'remote',
			AbortSignal.timeout(1000),
			metadata
		);
		expect(queued).toMatchObject({ id: 'msg_task', metadata, delivery: 'queue' });
		expect(await client.listMessages('ses_1', 200, AbortSignal.timeout(1000), true)).toMatchObject([
			{ id: 'msg_task', metadata, outcome: 'interrupted', turnCompletedAt: 12 }
		]);
		paged = true;
		await expect(
			client.listMessages('ses_1', 2, AbortSignal.timeout(1000), true)
		).rejects.toBeInstanceOf(RangeError);
	});
	it('uses native pending metadata before delivery and preserves the native interrupt boolean', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-native-log-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		let interrupted = true;
		const client = createAssistantClient({
			passwordFile,
			fetch: (async (input, init) => {
				const request = new Request(input, init);
				const url = new URL(request.url);
				if (url.pathname.endsWith('/interrupt')) return Response.json({ interrupted });
				if (url.pathname.endsWith('/job')) return Response.json({ data: [] });
				if (url.pathname.endsWith('/active')) return Response.json({ data: {} });
				if (url.pathname.endsWith('/message')) return Response.json({ data: [], cursor: {} });
				expect(url.pathname).toBe('/api/session/ses_1/inbox');
				return Response.json({
					data: [
						{
							id: 'msg_pending',
							type: 'user',
							time: { created: 10 },
							payload: { text: 'queued', metadata: { fholdGuardianA2a: { job: 'synthetic' } } }
						}
					]
				});
			}) as typeof fetch
		});
		const signal = AbortSignal.timeout(1000);
		expect(await client.listMessages('ses_1', 200, signal, true)).toMatchObject([
			{ id: 'msg_pending', pending: true, metadata: { fholdGuardianA2a: { job: 'synthetic' } } }
		]);
		expect(await client.abortSession('ses_1', signal)).toBe(true);
		interrupted = false;
		expect(await client.abortSession('ses_1', signal)).toBe(false);
	});
	it('counts a session as active until its subagents report, but not for work lost in a restart', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-native-subagents-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		const job = (id: string, sessionID: string, childSessionID: string) => ({
			id,
			kind: 'subagent',
			sessionID,
			childSessionID,
			status: 'running',
			agent: 'general',
			description: 'work',
			time: { started: 1 }
		});
		let jobs = [job('nested', 'ses_child', 'ses_grandchild'), job('top', 'ses_1', 'ses_child')];
		let active: string[][] = [];
		const interrupts: string[] = [];
		const client = createAssistantClient({
			passwordFile,
			fetch: (async (input, init) => {
				const url = new URL(new Request(input, init).url);
				if (url.pathname === '/api/experimental/job') return Response.json({ data: jobs });
				if (url.pathname.endsWith('/interrupt')) {
					interrupts.push(url.pathname.split('/')[3]!);
					return Response.json({ interrupted: true });
				}
				const now = active.length > 1 ? active.shift()! : active[0]!;
				return Response.json({
					data: Object.fromEntries(now.map((id) => [id, { type: 'running' }]))
				});
			}) as typeof fetch
		});
		const signal = AbortSignal.timeout(5000);
		active = [['ses_grandchild']];
		expect(await client.sessionStatus('ses_1', signal)).toEqual({ type: 'busy' });
		expect(await client.subagentSessions('ses_1', signal)).toEqual(['ses_grandchild', 'ses_child']);
		// The child has finished and its report is about to wake the parent.
		jobs = [job('top', 'ses_1', 'ses_child')];
		active = [[], ['ses_1']];
		expect(await client.sessionStatus('ses_1', signal)).toEqual({ type: 'busy' });
		// A restart leaves the native job row behind with nothing running it.
		active = [[]];
		expect(await client.sessionStatus('ses_1', signal)).toEqual({ type: 'idle' });
		// Stopping the child wakes the parent, which must be stopped again.
		active = [['ses_1'], []];
		expect(await client.abortSession('ses_1', signal)).toBe(true);
		expect(interrupts).toEqual(['ses_1', 'ses_child', 'ses_1', 'ses_child']);
	});
	it('paginates the native 200-session limit instead of truncating the Guardian ownership scan', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-assistant-pagination-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		let calls = 0;
		const client = createAssistantClient({
			passwordFile,
			fetch: (async (input, init) => {
				const url = new URL(new Request(input, init).url);
				const offset = calls++ * 200;
				expect(url.searchParams.get('limit')).toBe(offset === 400 ? '100' : '200');
				expect(url.searchParams.get('cursor')).toBe(offset ? `page-${offset}` : null);
				return Response.json({
					data: Array.from({ length: Math.min(200, 405 - offset) }, (_, index) => ({
						id: `ses_${offset + index}`,
						time: { created: 1, updated: 2 }
					})),
					cursor: { next: offset < 400 ? `page-${offset + 200}` : null }
				});
			}) as typeof fetch
		});
		expect(await client.listSessions(500, AbortSignal.timeout(1000))).toHaveLength(405);
		expect(calls).toBe(3);
	});
	it('applies policy before queuing the exact message ID, rotates native auth, and only exposes public activity', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-assistant-client-'));
		temporary.push(root);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'first-password');
		const requests: Request[] = [];
		const fakeFetch = (async (input, init) => {
			const request = new Request(input, init);
			requests.push(request.clone());
			const url = new URL(request.url);
			if (url.pathname.endsWith('/prompt')) return Response.json({ data: {} });
			if (request.method !== 'GET') return new Response(null, { status: 204 });
			if (url.pathname === '/api/session/ses_1/message')
				return Response.json({
					data: [
						{ type: 'user', id: 'msg_request', text: 'do the work', time: { created: 10 } },
						{
							type: 'assistant',
							id: 'msg_answer',
							agent: 'remote-full',
							finish: 'tool-calls',
							time: { created: 20, completed: 30 },
							cost: 0.01,
							snapshot: { files: ['src/index.ts'] },
							content: [
								{ type: 'reasoning', text: 'private reasoning' },
								{
									type: 'tool',
									name: 'shell',
									id: 'private-id',
									state: {
										status: 'completed',
										input: { command: 'private command' },
										content: [{ type: 'text', text: 'private output' }]
									}
								},
								{ type: 'tool', name: 'invalid/name', state: { status: 'running' } },
								{ type: 'text', text: 'done' }
							]
						}
					],
					cursor: {}
				});
			return Response.json({ error: 'unexpected request' }, { status: 500 });
		}) as typeof fetch;
		const client = createAssistantClient({
			baseUrl: 'http://assistant:4096',
			directory: '/work',
			passwordFile,
			fetch: fakeFetch
		});
		await client.runAsync(
			'ses_1',
			'msg_request',
			'do the work',
			'remote-full',
			AbortSignal.timeout(1_000)
		);
		expect(requests.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
			['PATCH', '/api/session/ses_1'],
			['POST', '/api/session/ses_1/agent'],
			['POST', '/api/session/ses_1/prompt']
		]);
		expect(await requests[0]!.json()).toEqual({ permissions: [] });
		expect(await requests[1]!.json()).toEqual({ agent: 'remote-full' });
		expect(await requests[2]!.json()).toEqual({
			id: 'msg_request',
			text: 'do the work',
			delivery: 'queue'
		});
		expect(
			requests.every(
				(request) =>
					request.headers.get('authorization') ===
					`Basic ${Buffer.from('opencode:first-password').toString('base64')}`
			)
		).toBe(true);
		await writeFile(passwordFile, 'rotated-password');
		const messages = await client.listMessages('ses_1', 20, AbortSignal.timeout(1_000));
		expect(messages).toEqual([
			expect.objectContaining({ id: 'msg_request', role: 'user' }),
			expect.objectContaining({
				id: 'msg_answer',
				parentId: 'msg_request',
				role: 'assistant',
				finish: 'tool-calls',
				tools: [{ name: 'shell', status: 'completed' }],
				text: 'done',
				files: ['src/index.ts']
			})
		]);
		expect(JSON.stringify(messages)).not.toContain('private');
		expect(requests[3]!.headers.get('authorization')).toBe(
			`Basic ${Buffer.from('opencode:rotated-password').toString('base64')}`
		);
	});

	it('keeps rg matches when some files are unreadable and stops at the scan limit', async () => {
		const root = await mkdtemp(join(tmpdir(), 'fhold-assistant-rg-'));
		temporary.push(root);
		// A stand-in for rg that prints its real --json shape: absolute paths,
		// newline-terminated lines, begin/end records, then exit 2 as rg does
		// when one file could not be read.
		const match = (path: string, line: number) =>
			JSON.stringify({
				type: 'match',
				data: {
					path: { text: path },
					lines: { text: `value ${line}\n` },
					line_number: line,
					absolute_offset: 0,
					submatches: []
				}
			});
		const lines = [
			JSON.stringify({ type: 'begin', data: { path: { text: `${root}/a.ts` } } }),
			...Array.from({ length: 5 }, (_, index) => match(`${root}/a.ts`, index + 1)),
			JSON.stringify({ type: 'end', data: { path: { text: `${root}/a.ts` } } })
		];
		await writeFile(join(root, 'output.jsonl'), `${lines.join('\n')}\n`);
		await writeFile(
			join(root, 'rg'),
			`#!/bin/sh\ncat '${root}/output.jsonl'\necho 'rg: ${root}/secret: Permission denied (os error 13)' >&2\nexit 2\n`
		);
		await chmod(join(root, 'rg'), 0o755);
		const passwordFile = join(root, 'password');
		await writeFile(passwordFile, 'synthetic');
		const path = process.env.PATH;
		process.env.PATH = `${root}:${path}`;
		try {
			const client = createAssistantClient({ passwordFile, directory: root });
			const all = await client.findText('value', 100, AbortSignal.timeout(5_000));
			expect(all).toHaveLength(5);
			expect(all[0]).toEqual({ path: `${root}/a.ts`, line: 1, text: 'value 1\n' });
			expect(await client.findText('value', 3, AbortSignal.timeout(5_000))).toHaveLength(3);
			await writeFile(join(root, 'output.jsonl'), '');
			await expect(client.findText('value', 100, AbortSignal.timeout(5_000))).rejects.toThrow(
				'exit code 2'
			);
		} finally {
			process.env.PATH = path;
		}
	});
});
