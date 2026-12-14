import { describe, expect, it } from 'bun:test';
import { Message, SendMessageRequest, Task, TaskState } from '@a2a-js/sdk';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

import type { AssistantClient, AssistantMessage, AssistantSession } from './assistant-client.js';
import { createA2aAgentHandler, createA2aCard } from './a2a-agent.js';
import type { AuthenticatedCredential } from './credentials.js';
import { GatewayService } from './gateway-service.js';
import { createMcpAgentServer } from './mcp-agent.js';
import { createGuardianHandler } from './server.js';

const KEY = 'test-handle-key'.repeat(5);
const alice: AuthenticatedCredential = { id: 'owner', username: 'alice', policy: 'chat' };
const bob: AuthenticatedCredential = { id: 'discord', username: 'bob', policy: 'chat' };
const card = createA2aCard('https://agent.example/a2a');

function fixture() {
	const sessions = new Map<string, AssistantSession>();
	const messages = new Map<string, AssistantMessage[]>();
	const running = new Set<string>();
	let submissions = 0;
	let mode: 'complete' | 'running' | 'question' = 'complete';
	let selectedAgent = '';
	const complete = (id: string, text = 'The answer') => {
		const entries = messages.get(id) ?? [];
		entries.push({
			id: `answer_${entries.length}`,
			role: 'assistant',
			parentId: entries.at(-1)?.id,
			text,
			files: [],
			createdAt: Date.now(),
			completedAt: Date.now()
		});
		running.delete(id);
	};
	const unused = async (): Promise<never> => {
		throw new Error('Unexpected native operation');
	};
	const assistant: AssistantClient = {
		listSessions: async () => [...sessions.values()],
		async createSession(title, agent) {
			const value = {
				id: `ses_${sessions.size}`,
				title,
				agent,
				createdAt: Date.now(),
				updatedAt: Date.now()
			};
			sessions.set(value.id, value);
			messages.set(value.id, []);
			return value;
		},
		async getSession(id) {
			const value = sessions.get(id);
			if (!value) throw new Error('missing');
			return value;
		},
		async setSessionMetadata(id, metadata) {
			const value = { ...(await assistant.getSession(id, AbortSignal.timeout(1000))), metadata };
			sessions.set(id, value);
			return value;
		},
		deleteSession: async (id) => {
			sessions.delete(id);
		},
		forkSession: unused,
		listMessages: async (id) => messages.get(id) ?? [],
		sessionStatus: async (id) => ({ type: running.has(id) ? 'busy' : 'idle' }),
		activeSessions: async () => running,
		sessionDiff: async () => [],
		async runAsync(id, messageId, text, agent) {
			submissions += 1;
			selectedAgent = agent;
			messages
				.get(id)
				?.push({ id: messageId, role: 'user', text, files: [], createdAt: Date.now() });
			running.add(id);
			if (mode === 'complete') complete(id, `answer:${text}`);
		},
		abortSession: unused,
		pendingQuestions: async (id) =>
			mode === 'question'
				? [
						{
							id: 'question_1',
							sessionId: id,
							questions: [
								{
									header: 'Target',
									question: 'Which target?',
									options: [{ label: 'API', description: '' }]
								}
							]
						}
					]
				: [],
		pendingPermissions: async () => [],
		answerQuestion: unused,
		rejectQuestion: unused,
		answerPermission: unused,
		findText: async () => [],
		findFiles: async () => []
	};
	const services = new Map<string, GatewayService>();
	const service = (principal: AuthenticatedCredential) => {
		let value = services.get(principal.id);
		if (!value) {
			value = new GatewayService(principal.id, {
				assistant,
				handleKey: KEY,
				policy: principal.policy,
				username: principal.username,
				moderate: async () => ({
					verdict: 'allow',
					reason: 'fixture',
					source: 'heuristic',
					signals: [],
					score: 0
				})
			});
			services.set(principal.id, value);
		}
		return value;
	};
	const handle = createGuardianHandler({
		a2aCard: card,
		authenticate: (request) =>
			request.headers.get('authorization') === 'Bearer alice'
				? alice
				: request.headers.get('authorization') === 'Bearer bob'
					? bob
					: null,
		handleA2a: (request, principal) =>
			createA2aAgentHandler(principal, card, { service: service(principal), handleKey: KEY })(
				request
			),
		handleMcp: async () => Response.json({ mcp: true }),
		audit: () => {},
		allowPreAuth: () => true,
		allowPrincipal: () => true,
		allowedOrigins: new Set(),
		maxConcurrency: 8,
		oauth: null
	});
	const client = async (who = 'alice') =>
		new ClientFactory({
			transports: [
				new JsonRpcTransportFactory({
					fetchImpl: ((input, init) => {
						const request = new Request(input, init);
						request.headers.set('authorization', `Bearer ${who}`);
						return handle(request);
					}) as typeof fetch
				})
			]
		}).createFromAgentCard(card);
	return {
		handle,
		client,
		service,
		resetServices: () => services.clear(),
		complete,
		sessions,
		get submissions() {
			return submissions;
		},
		get selectedAgent() {
			return selectedAgent;
		},
		set mode(value: typeof mode) {
			mode = value;
		}
	};
}

function input(text = 'Hello', contextId?: string, taskId?: string, immediate = false) {
	return SendMessageRequest.fromJSON({
		message: {
			messageId: crypto.randomUUID(),
			role: 'ROLE_USER',
			parts: [{ text }],
			contextId,
			taskId
		},
		configuration: { returnImmediately: immediate }
	});
}

function asTask(value: Message | Task): Task {
	if (!('id' in value)) throw new Error('Expected a task');
	return value;
}

describe('experimental A2A job bridge', () => {
	it('uses the official SDK client for submission, artifacts and stable polling', async () => {
		const f = fixture();
		const client = await f.client();
		const task = asTask(await client.sendMessage(input()));
		expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
		expect(task.artifacts[0]?.parts[0]?.content).toEqual({ $case: 'text', value: 'answer:Hello' });
		const polled = await client.getTask({ id: task.id, tenant: '' });
		expect(polled.id).toBe(task.id);
		expect(polled.contextId).toBe(task.contextId);
		expect(f.selectedAgent).toBe('remote');
		expect(f.submissions).toBe(1);
	});
	it('creates a NEW task in the same context after completion, never reopens terminal tasks', async () => {
		const f = fixture();
		const client = await f.client();
		const first = asTask(await client.sendMessage(input('First')));
		await expect(
			client.sendMessage(input('Not a valid continuation', first.contextId, first.id))
		).rejects.toThrow();
		expect(f.submissions).toBe(1);
		const second = asTask(await client.sendMessage(input('Second', first.contextId)));
		expect(second.contextId).toBe(first.contextId);
		expect(second.id).not.toBe(first.id);
		expect(f.sessions.size).toBe(1);
		expect(f.submissions).toBe(2);
		expect(
			(await client.getTask({ id: first.id, tenant: '' })).artifacts[0]?.parts[0]?.content?.value
		).toBe('answer:First');
	});
	it('polls asynchronous native work without a new task ledger or resubmission', async () => {
		const f = fixture();
		f.mode = 'running';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input('Work', undefined, undefined, true)));
		expect(task.status?.state).toBe(TaskState.TASK_STATE_WORKING);
		f.complete('ses_0');
		f.resetServices();
		expect((await client.getTask({ id: task.id, tenant: '' })).status?.state).toBe(
			TaskState.TASK_STATE_COMPLETED
		);
		expect(f.submissions).toBe(1);
	});
	it('keeps A2A task/context ownership scoped to the authenticated credential', async () => {
		const f = fixture();
		const a = await f.client();
		const b = await f.client('bob');
		const task = asTask(await a.sendMessage(input()));
		await expect(b.getTask({ id: task.id, tenant: '' })).rejects.toThrow();
		await expect(b.sendMessage(input('Foreign context', task.contextId))).rejects.toThrow();
		expect(f.submissions).toBe(1);
	});
	it('shares existing MCP session ownership without granting another credential access', async () => {
		const f = fixture();
		const task = asTask(await (await f.client()).sendMessage(input()));
		for (const principal of [alice, bob]) {
			const server = createMcpAgentServer(principal, { service: f.service(principal) });
			const mcp = new Client({ name: 'a2a-test', version: '1' }, { capabilities: {} });
			const [local, remote] = InMemoryTransport.createLinkedPair();
			await server.connect(remote);
			await mcp.connect(local);
			try {
				const result = await mcp.callTool({
					name: 'fhold.session.get',
					arguments: { session: task.contextId }
				});
				expect(result.isError ?? false).toBe(principal.id !== alice.id);
			} finally {
				await mcp.close();
				await server.close();
			}
		}
	});
	it('reports input-required and explicitly rejects unfinished input/cancel/list operations', async () => {
		const f = fixture();
		f.mode = 'question';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input()));
		expect(task.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
		await expect(client.sendMessage(input('Answer', task.contextId, task.id))).rejects.toThrow();
		await expect(
			client.cancelTask({ id: task.id, tenant: '', metadata: undefined })
		).rejects.toMatchObject({ reason: 'UNSUPPORTED_OPERATION' });
		await expect(
			client.listTasks({
				tenant: '',
				contextId: '',
				status: TaskState.TASK_STATE_UNSPECIFIED,
				pageToken: '',
				statusTimestampAfter: undefined
			})
		).rejects.toThrow();
		expect(f.submissions).toBe(1);
	});
	it('rejects forged task/context combinations and noncanonical task IDs', async () => {
		const f = fixture();
		const client = await f.client();
		const first = asTask(await client.sendMessage(input('First')));
		const second = asTask(await client.sendMessage(input('Separate conversation')));
		const fields = JSON.parse(
			Buffer.from(first.id.slice('fha1.'.length), 'base64url').toString()
		) as { job: string; context: string };
		fields.context = second.contextId;
		const forged = 'fha1.' + Buffer.from(JSON.stringify(fields)).toString('base64url');
		for (const id of [forged, first.id + '='])
			await expect(client.getTask({ id, tenant: '' })).rejects.toMatchObject({
				reason: 'TASK_NOT_FOUND'
			});
		expect(f.submissions).toBe(2);
	});
	it('returns explicit protocol errors for unsupported versions and streaming', async () => {
		const f = fixture();
		const call = async (method: string, version = '1.0') => {
			const response = await f.handle(
				new Request('https://agent.example/a2a', {
					method: 'POST',
					headers: { authorization: 'Bearer alice', 'a2a-version': version },
					body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params: {} })
				})
			);
			expect(response.headers.get('a2a-version')).toBe('1.0');
			return response.json();
		};
		expect(await call('SendMessage', '0.3')).toMatchObject({ id: 7, error: { code: -32009 } });
		expect(await call('SendStreamingMessage')).toMatchObject({ id: 7, error: { code: -32004 } });
		expect(f.submissions).toBe(0);
	});
	it('retains the existing authenticated HTTP boundary and MCP route', async () => {
		const f = fixture();
		const wrongMethod = await f.handle(
			new Request('https://agent.example/a2a', { headers: { authorization: 'Bearer alice' } })
		);
		expect(wrongMethod.status).toBe(405);
		expect(wrongMethod.headers.get('allow')).toBe('POST');
		expect(
			(await f.handle(new Request('https://agent.example/a2a', { method: 'POST' }))).status
		).toBe(401);
		expect(
			(
				await f.handle(
					new Request('https://agent.example/a2a', {
						method: 'POST',
						headers: { authorization: 'Bearer alice', origin: 'https://evil.example' }
					})
				)
			).status
		).toBe(403);
		expect(
			(
				await f.handle(
					new Request('https://agent.example/a2a', {
						method: 'POST',
						headers: { authorization: 'Bearer alice' },
						body: 'x'.repeat(65_537)
					})
				)
			).status
		).toBe(413);
		expect(
			(
				await f.handle(
					new Request('https://agent.example/mcp', {
						method: 'POST',
						headers: { authorization: 'Bearer alice' }
					})
				)
			).status
		).toBe(200);
		const discovery = await f.handle(
			new Request('https://agent.example/.well-known/agent-card.json')
		);
		expect(discovery.status).toBe(200);
		expect((await discovery.json()).capabilities).toMatchObject({
			streaming: false,
			pushNotifications: false
		});
	});
	it('keeps new endpoints disabled by default and validates advertised URLs', async () => {
		const handle = createGuardianHandler({ a2aCard: null });
		for (const path of ['/a2a', '/.well-known/agent-card.json'])
			expect((await handle(new Request('https://agent.example' + path))).status).toBe(404);
		for (const url of [
			'http://agent.example/a2a',
			'https://user:password@agent.example/a2a',
			'https://agent.example/a2a?key=x',
			'https://agent.example/other'
		])
			expect(() => createA2aCard(url)).toThrow();
	});
});
