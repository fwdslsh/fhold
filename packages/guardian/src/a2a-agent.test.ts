import { describe, expect, it } from 'bun:test';
import {
	Message,
	SendMessageRequest,
	Task,
	TaskState,
	TaskPushNotificationConfig
} from '@a2a-js/sdk';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

import type { AssistantClient, AssistantMessage, AssistantSession } from './assistant-client.js';
import { createA2aAgentHandler, createA2aCard } from './a2a-agent.js';
import { createPeer } from '../../../containers/assistant/tools/a2a-peer.js';
import { pushTargets, type PushOptions } from './a2a-push.js';
import type { AuthenticatedCredential } from './credentials.js';
import { GatewayService } from './gateway-service.js';
import { createMcpAgentServer } from './mcp-agent.js';
import { createJobHandle } from './conversation.js';
import { createGuardianHandler } from './server.js';

const KEY = 'test-handle-key'.repeat(5);
const alice: AuthenticatedCredential = { id: 'owner', username: 'alice', policy: 'chat' };
const bob: AuthenticatedCredential = { id: 'discord', username: 'bob', policy: 'chat' };

function fixture(push?: PushOptions) {
	const card = createA2aCard('https://agent.example/a2a', !!push);
	const handlers = new Map<GatewayService, ReturnType<typeof createA2aAgentHandler>>();
	const sessions = new Map<string, AssistantSession>();
	const messages = new Map<string, AssistantMessage[]>();
	const running = new Set<string>();
	let submissions = 0;
	let mode: 'complete' | 'running' | 'question' | 'permission' = 'complete';
	let interruptResult: 'success' | 'noop' | 'throw' = 'success';
	let nativeError = '';
	let permissionReply: string | undefined;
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
		const user = entries.findLast((entry) => entry.role === 'user');
		if (user) {
			user.outcome = 'succeeded';
			user.turnCompletedAt = Date.now();
		}
		running.delete(id);
	};
	const unused = async (): Promise<never> => {
		throw new Error('Unexpected native operation');
	};
	const assistant: AssistantClient = {
		listSessions: async () => {
			if (nativeError) throw new Error(nativeError);
			return [...sessions.values()];
		},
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
		subagentSessions: async () => [],
		sessionDiff: async () => [],
		async runAsync(id, messageId, text, agent, _signal, metadata) {
			submissions += 1;
			selectedAgent = agent;
			messages
				.get(id)
				?.push({ id: messageId, role: 'user', text, files: [], metadata, createdAt: Date.now() });
			running.add(id);
			if (mode === 'complete') complete(id, `answer:${text}`);
		},
		async abortSession(id) {
			if (interruptResult === 'throw') throw new Error('private-interrupt-details');
			if (interruptResult === 'noop') return false;
			running.delete(id);
			const user = messages.get(id)?.findLast((entry) => entry.role === 'user');
			if (user) {
				user.outcome = 'interrupted';
				user.turnCompletedAt = Date.now();
			}
			return true;
		},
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
		pendingPermissions: async (id) =>
			mode === 'permission'
				? [
						{
							id: 'permission_1',
							sessionId: id,
							permission: 'shell',
							patterns: ['echo test'],
							always: []
						}
					]
				: [],
		answerQuestion: async (id) => {
			mode = 'complete';
			complete(id, 'answered question');
		},
		rejectQuestion: unused,
		answerPermission: async (id, _request, decision) => {
			permissionReply = decision;
			mode = 'complete';
			complete(id, 'permission answered');
		},
		findText: async () => [],
		findFiles: async () => []
	};
	const services = new Map<string, GatewayService>();
	const service = (principal: AuthenticatedCredential) => {
		const identity = `${principal.id}:${principal.policy}`;
		let value = services.get(identity);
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
			services.set(identity, value);
		}
		return value;
	};
	const handle = createGuardianHandler({
		a2aCard: card,
		authenticate: (request) =>
			request.headers.get('authorization') === 'Bearer alice'
				? alice
				: request.headers.get('authorization') === 'Bearer full'
					? { ...alice, policy: 'full' }
					: request.headers.get('authorization') === 'Bearer bob'
						? bob
						: null,
		handleA2a: (request, principal) => {
			const gateway = service(principal);
			let handler = handlers.get(gateway);
			if (!handler) {
				handler = createA2aAgentHandler(principal, card, {
					service: gateway,
					handleKey: KEY,
					push: principal.id === alice.id ? push : undefined
				});
				handlers.set(gateway, handler);
			}
			return handler(request);
		},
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
		messages,
		assistant,
		get permissionReply() {
			return permissionReply;
		},
		set interruptResult(value: 'success' | 'noop' | 'throw') {
			interruptResult = value;
		},
		set nativeError(value: string) {
			nativeError = value;
		},
		interrupt(id: string, _reason: string) {
			running.delete(id);
			const user = messages.get(id)?.findLast((entry) => entry.role === 'user');
			if (user) {
				user.outcome = 'interrupted';
				user.turnCompletedAt = Date.now();
			}
		},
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

function listInput(extra: Record<string, unknown> = {}) {
	return {
		tenant: '',
		contextId: '',
		status: TaskState.TASK_STATE_UNSPECIFIED,
		pageToken: '',
		statusTimestampAfter: undefined,
		...extra
	};
}

function reply(task: Task, data: unknown) {
	return SendMessageRequest.fromJSON({
		message: {
			messageId: crypto.randomUUID(),
			role: 'ROLE_USER',
			taskId: task.id,
			parts: [{ data, mediaType: 'application/json' }]
		}
	});
}

function interaction(task: Task) {
	const data = task.status?.message?.parts.find((part) => part.content?.$case === 'data')?.content
		?.value as { interactions: Array<{ handle: string }> };
	return data.interactions[0]!.handle;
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
	it('allows an explicit full-policy native permission decision without changing identity', async () => {
		const f = fixture();
		f.mode = 'permission';
		const client = await f.client('full');
		const task = asTask(await client.sendMessage(input()));
		const result = asTask(
			await client.sendMessage(reply(task, { interaction: interaction(task), decision: 'once' }))
		);
		expect(result.id).toBe(task.id);
		expect(result.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
		expect(f.permissionReply).toBe('once');
		expect(f.selectedAgent).toBe('remote-full');
		expect(f.sessions.get('ses_0')?.metadata?.fholdGuardianKnowledge).toBe(true);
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
	it('continues native questions on the SAME task without resubmitting the prompt', async () => {
		const f = fixture();
		f.mode = 'question';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input()));
		expect(task.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
		await expect(client.sendMessage(input('Answer', task.contextId, task.id))).rejects.toThrow();
		f.resetServices();
		const result = asTask(
			await client.sendMessage(reply(task, { interaction: interaction(task), answers: [['API']] }))
		);
		expect(result.id).toBe(task.id);
		expect(result.contextId).toBe(task.contextId);
		expect(result.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
		await expect(
			client.sendMessage(reply(task, { interaction: interaction(task), answers: [['API']] }))
		).rejects.toThrow();
		expect(f.submissions).toBe(1);
	});
	it('rejects mismatching contexts and noncanonical/copied task IDs', async () => {
		const f = fixture();
		const client = await f.client();
		const first = asTask(await client.sendMessage(input('First')));
		const second = asTask(await client.sendMessage(input('Separate conversation')));
		await expect(
			client.sendMessage(input('Mismatch', second.contextId, first.id))
		).rejects.toThrow();
		const source = f.messages.get('ses_0')![0]!;
		f.messages.get('ses_1')!.push({ ...source, id: 'copied-message' });
		for (const id of [first.id.replace(/.$/, '_'), first.id + '='])
			await expect(client.getTask({ id, tenant: '' })).rejects.toMatchObject({
				reason: 'TASK_NOT_FOUND'
			});
		expect(f.submissions).toBe(2);
		expect((await client.listTasks(listInput())).tasks).toHaveLength(2);
	});
	it('keeps native permission replies explicit and preserves credential policy', async () => {
		const f = fixture();
		f.mode = 'permission';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input()));
		await expect(client.sendMessage(input('yes', task.contextId, task.id))).rejects.toThrow();
		await expect(
			client.sendMessage(reply(task, { interaction: interaction(task), decision: 'once' }))
		).rejects.toThrow();
		expect(f.permissionReply).toBeUndefined();
		const result = asTask(
			await client.sendMessage(reply(task, { interaction: interaction(task), decision: 'reject' }))
		);
		expect(result.id).toBe(task.id);
		expect(f.permissionReply).toBe('reject');
		expect(f.submissions).toBe(1);
	});
	it('lists stable native task IDs with cursor paging, filters and optional artifacts', async () => {
		const f = fixture();
		const client = await f.client();
		const tasks: Task[] = [];
		for (let i = 0; i < 4; i++)
			tasks.push(asTask(await client.sendMessage(input(`Task ${i}`, tasks[0]?.contextId))));
		f.resetServices();
		const first = await client.listTasks(listInput({ pageSize: 2 }));
		expect(first.pageSize).toBe(2);
		expect(first.totalSize).toBe(4);
		expect(first.nextPageToken).not.toBe('');
		expect(first.tasks.every((task) => !task.artifacts.length)).toBe(true);
		const second = await client.listTasks(
			listInput({ pageSize: 2, pageToken: first.nextPageToken, includeArtifacts: true })
		);
		expect(second.nextPageToken).toBe('');
		expect(new Set([...first.tasks, ...second.tasks].map((task) => task.id)).size).toBe(4);
		expect(second.tasks.every((task) => task.artifacts.length === 1)).toBe(true);
		expect((await client.listTasks(listInput({ contextId: tasks[0]!.contextId }))).totalSize).toBe(
			4
		);
		expect(
			(await client.listTasks(listInput({ status: TaskState.TASK_STATE_WORKING }))).totalSize
		).toBe(0);
		expect(
			(await client.listTasks(listInput({ statusTimestampAfter: '2999-01-01T00:00:00Z' })))
				.totalSize
		).toBe(0);
		await expect(client.listTasks(listInput({ pageSize: 101 }))).rejects.toThrow();
		await expect(
			client.listTasks(listInput({ pageToken: first.nextPageToken, contextId: 'changed' }))
		).rejects.toThrow();
		expect((await (await f.client('bob')).listTasks(listInput())).tasks).toEqual([]);
	});
	it('confirms user cancellation from native state, including after recreation', async () => {
		const f = fixture();
		f.mode = 'running';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input('Work', undefined, undefined, true)));
		await expect(
			(await f.client('bob')).cancelTask({ id: task.id, tenant: '', metadata: undefined })
		).rejects.toMatchObject({ reason: 'TASK_NOT_FOUND' });
		const canceled = await client.cancelTask({ id: task.id, tenant: '', metadata: undefined });
		expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
		f.resetServices();
		expect((await client.getTask({ id: task.id, tenant: '' })).status?.state).toBe(
			TaskState.TASK_STATE_CANCELED
		);
		await expect(
			client.cancelTask({ id: task.id, tenant: '', metadata: undefined })
		).rejects.toMatchObject({ reason: 'TASK_NOT_CANCELABLE' });
		const native = f.sessions.get('ses_0')!;
		const expired = createJobHandle(
			{ sessionId: native.id, messageId: 'old', startedAt: Date.now() - 2 * 86400000 },
			alice.id,
			KEY,
			Date.now() - 2 * 86400000
		);
		native.metadata = {
			...native.metadata,
			unrelated: 'preserve',
			fholdGuardianA2aCanceled: [expired, task.id]
		};
		const second = asTask(
			await client.sendMessage(input('Second', task.contextId, undefined, true))
		);
		expect((await client.getTask({ id: task.id, tenant: '' })).status?.state).toBe(
			TaskState.TASK_STATE_CANCELED
		);
		await client.cancelTask({ id: second.id, tenant: '', metadata: undefined });
		expect(f.sessions.get(native.id)?.metadata).toMatchObject({
			unrelated: 'preserve',
			fholdGuardianA2aCanceled: [task.id, second.id]
		});
	});
	it('does not call a no-op/failed interrupt or generic interruption canceled', async () => {
		for (const outcome of ['noop', 'throw', 'shutdown', 'superseded', 'inactivity'] as const) {
			const f = fixture();
			f.mode = 'running';
			const client = await f.client();
			const task = asTask(await client.sendMessage(input('Work', undefined, undefined, true)));
			if (outcome === 'noop' || outcome === 'throw') {
				f.interruptResult = outcome;
				await expect(
					client.cancelTask({ id: task.id, tenant: '', metadata: undefined })
				).rejects.toThrow();
			} else f.interrupt('ses_0', outcome);
			const result = await client.getTask({ id: task.id, tenant: '' });
			expect(result.status?.state).not.toBe(TaskState.TASK_STATE_CANCELED);
		}
	});
	it('reports a canceled task when its woken parent finished instead of being interrupted', async () => {
		const f = fixture();
		f.mode = 'running';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input('Work', undefined, undefined, true)));
		f.assistant.abortSession = async (id) => {
			f.complete(id, 'Subagent cancelled');
			f.messages.get(id)!.find((entry) => entry.role === 'user')!.outcome = 'succeeded';
			return true;
		};
		const canceled = await client.cancelTask({ id: task.id, tenant: '', metadata: undefined });
		expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
	});
	it('does not publish FAILED between native interruption and the durable cancellation receipt', async () => {
		const f = fixture();
		f.mode = 'running';
		const client = await f.client();
		const task = asTask(await client.sendMessage(input('Work', undefined, undefined, true)));
		const writing = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const interrupt = f.assistant.abortSession.bind(f.assistant);
		f.assistant.abortSession = async (id, signal) => {
			const result = await interrupt(id, signal);
			const messages = f.messages.get(id)!;
			messages.push({
				id: 'partial-answer',
				parentId: messages.at(-1)!.id,
				role: 'assistant',
				text: 'Partial answer before interruption',
				files: [],
				createdAt: Date.now(),
				completedAt: Date.now()
			});
			return result;
		};
		const write = f.assistant.setSessionMetadata.bind(f.assistant);
		f.assistant.setSessionMetadata = async (id, metadata, signal) => {
			if (metadata.fholdGuardianA2aCanceled) {
				writing.resolve();
				await release.promise;
			}
			return write(id, metadata, signal);
		};
		const cancel = client.cancelTask({ id: task.id, tenant: '', metadata: undefined });
		await writing.promise;
		try {
			expect((await client.getTask({ id: task.id, tenant: '' })).status?.state).toBe(
				TaskState.TASK_STATE_WORKING
			);
		} finally {
			release.resolve();
		}
		expect((await cancel).status?.state).toBe(TaskState.TASK_STATE_CANCELED);
		expect((await client.getTask({ id: task.id, tenant: '' })).status?.state).toBe(
			TaskState.TASK_STATE_CANCELED
		);
	});
	it('sanitizes private native exceptions and explicitly reports inspection limits', async () => {
		const f = fixture();
		const client = await f.client();
		const task = asTask(await client.sendMessage(input()));
		f.nativeError = 'sentinel-private-upstream-error ses_secret token_private';
		await expect(client.listTasks(listInput())).rejects.toThrow('Guardian agent operation failed.');
		f.nativeError = '';
		for (let i = 0; i < 201; i++)
			f.messages
				.get('ses_0')!
				.push({ id: `filler${i}`, role: 'user', createdAt: i, text: '', files: [] });
		await expect(client.getTask({ id: task.id, tenant: '' })).rejects.toThrow('200-message');
		await expect(client.listTasks(listInput())).rejects.toThrow('200-message');
	});
	it('streams progress and the final artifact to the original caller and subscribers without replay', async () => {
		const f = fixture();
		f.mode = 'running';
		const client = await f.client();
		const stream = client.sendMessageStream(input());
		const first = (await stream.next()).value?.payload;
		if (first?.$case !== 'task') throw new Error('Expected a task snapshot');
		const params = { tenant: '', id: first.value.id };
		expect(first.value.status?.state).toBe(TaskState.TASK_STATE_WORKING);
		await expect((await f.client('bob')).resubscribeTask(params).next()).rejects.toThrow();
		const resumed = client.resubscribeTask(params);
		expect((await resumed.next()).value?.payload).toMatchObject({
			$case: 'task',
			value: { id: params.id }
		});
		const messages = f.messages.get('ses_0')!;
		messages.push({
			id: 'partial',
			role: 'assistant',
			parentId: messages[0].id,
			text: 'Writing',
			files: [],
			createdAt: Date.now()
		});
		for (const reader of [stream, resumed]) {
			const event = (await reader.next()).value?.payload;
			expect(event?.$case).toBe('statusUpdate');
			expect(JSON.stringify(event)).toContain('Writing');
		}
		messages.pop();
		f.complete('ses_0');
		for (const reader of [stream, resumed]) {
			expect((await reader.next()).value?.payload).toMatchObject({
				$case: 'artifactUpdate',
				value: { taskId: params.id, lastChunk: true }
			});
			expect((await reader.next()).value?.payload).toMatchObject({
				$case: 'statusUpdate',
				value: { status: { state: TaskState.TASK_STATE_COMPLETED } }
			});
			expect((await reader.next()).done).toBe(true);
		}
		await expect(client.resubscribeTask(params).next()).rejects.toThrow();
		expect(f.submissions).toBe(1);
	});
	it('disconnects an SSE observer without interrupting its task', async () => {
		const f = fixture();
		f.mode = 'running';
		const response = await f.handle(
			new Request('https://agent.example/a2a', {
				method: 'POST',
				headers: { authorization: 'Bearer alice', 'a2a-version': '1.0' },
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'SendStreamingMessage',
					params: SendMessageRequest.toJSON(input())
				})
			})
		);
		expect(response.headers.get('content-type')).toBe('text/event-stream');
		const reader = response.body!.getReader();
		const event = JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
		await reader.cancel();
		const task = await (await f.client()).getTask({ tenant: '', id: event.result.task.id });
		expect(task.status?.state).toBe(TaskState.TASK_STATE_WORKING);
		f.complete('ses_0');
	});
	it('restricts callbacks before submission and supports owned create, list, get and delete', async () => {
		const url = 'https://notify.example/updates';
		const targets = pushTargets(JSON.stringify({ alice: url }));
		expect(targets.get('alice')).toBe(url);
		for (const invalid of [
			'http://notify.example',
			'https://user:pass@example.com',
			url + '?token=x',
			url + '#private'
		]) {
			expect(() => pushTargets(JSON.stringify({ alice: invalid }))).toThrow();
		}
		const f = fixture({
			url,
			active: () => true,
			post: (async (_input, _init) => new Response()) as typeof fetch
		});
		f.mode = 'running';
		const client = await f.client();
		const submit = input('Private', undefined, undefined, true);
		const config = TaskPushNotificationConfig.fromJSON({ url: url + '/other', token: 'private' });
		submit.configuration!.taskPushNotificationConfig = config;
		await expect(client.sendMessage(submit)).rejects.toThrow();
		config.url = url;
		await expect((await f.client('bob')).sendMessage(submit)).rejects.toThrow();
		await expect((await fixture().client()).sendMessage(submit)).rejects.toThrow();
		expect(f.submissions).toBe(0);
		const task = asTask(await client.sendMessage(input('Start', undefined, undefined, true)));
		const saved = await client.createTaskPushNotificationConfig({ ...config, taskId: task.id });
		expect(saved.id).toBeTruthy();
		expect(saved.token).toBe('');
		const ref = { taskId: task.id, id: saved.id, tenant: '' };
		expect(await client.getTaskPushNotificationConfig(ref)).toEqual(saved);
		const list = () =>
			client.listTaskPushNotificationConfig({
				tenant: '',
				taskId: task.id,
				pageSize: 10,
				pageToken: ''
			});
		expect((await list()).configs).toEqual([saved]);
		await expect((await f.client('bob')).deleteTaskPushNotificationConfig(ref)).rejects.toThrow();
		await client.deleteTaskPushNotificationConfig(ref);
		expect((await list()).configs).toEqual([]);
		f.complete('ses_0');
	});
	it('delivers state snapshots independently of the original request without forwarding login headers', async () => {
		const url = 'https://notify.example/updates';
		const sent: Request[] = [];
		const f = fixture({
			url,
			active: () => true,
			post: (async (input, init) => {
				sent.push(new Request(input, init));
				return new Response(null, { status: 204 });
			}) as typeof fetch
		});
		f.mode = 'running';
		const client = await f.client();
		const request = input('Start', undefined, undefined, true);
		request.configuration!.taskPushNotificationConfig = TaskPushNotificationConfig.fromJSON({
			url,
			token: 'callback-only',
			authentication: { scheme: 'Bearer', credentials: 'callback-key' }
		});
		const task = asTask(await client.sendMessage(request));
		f.complete('ses_0');
		for (let i = 0; sent.length < 2 && i < 60; i++) await Bun.sleep(50);
		expect(sent).toHaveLength(2);
		for (const event of sent) {
			expect(event.url).toBe(url);
			expect(event.redirect).toBe('error');
			expect(event.headers.get('authorization')).toBe('Bearer callback-key');
			expect(event.headers.get('x-a2a-notification-token')).toBe('callback-only');
		}
		expect((await sent[0].json()).task.status.state).toBe('TASK_STATE_WORKING');
		expect((await sent[1].json()).task).toMatchObject({
			id: task.id,
			status: { state: 'TASK_STATE_COMPLETED' },
			artifacts: [{ artifactId: 'answer' }]
		});
		expect(f.submissions).toBe(1);
	});
	it('calls a pinned outbound A2A peer from native MCP tools with a per-call key, not a caller-selected URL', async () => {
		const f = fixture();
		f.mode = 'running';
		const endpoint = 'https://agent.example/a2a';
		await expect(createPeer('http://agent.example/a2a', async () => 'alice')).rejects.toThrow();
		let token = 'alice';
		const requests: Request[] = [];
		const peer = await createPeer(endpoint, async () => token, (async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return f.handle(request);
		}) as typeof fetch);
		const client = new Client({ name: 'outbound', version: '1' }, { capabilities: {} });
		const [local, remote] = InMemoryTransport.createLinkedPair();
		await peer.connect(remote);
		await client.connect(local);
		try {
			const run = async (name: string, args: Record<string, unknown>) => {
				const result = await client.callTool({ name, arguments: args });
				if (result.isError) throw new Error('peer tool failed');
				return JSON.parse((result.content as Array<{ text: string }>)[0].text);
			};
			const task = await run('send', { text: 'Start' });
			expect(task.status.state).toBe('TASK_STATE_WORKING');
			expect((await run('get', { taskId: task.id })).id).toBe(task.id);
			token = 'bob';
			await expect(run('get', { taskId: task.id })).rejects.toThrow();
			token = 'alice';
			expect((await run('cancel', { taskId: task.id })).status.state).toBe('TASK_STATE_CANCELED');
			f.mode = 'question';
			const question = await run('send', { text: 'Clarify' });
			const answered = await run('reply', {
				taskId: question.id,
				response: { interaction: interaction(Task.fromJSON(question)), answers: [['API']] }
			});
			expect(answered.id).toBe(question.id);
			expect(answered.status.state).toBe('TASK_STATE_COMPLETED');
			expect(requests).toHaveLength(6);
			expect(
				requests.every((request) => request.redirect === 'error' && request.url === endpoint)
			).toBe(true);
			expect(f.submissions).toBe(2);
		} finally {
			await client.close();
			await peer.close();
		}
	});
	it('returns JSON protocol errors before opening invalid streams', async () => {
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
		expect(await call('SendStreamingMessage')).toMatchObject({ id: 7, error: { code: -32602 } });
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
			streaming: true,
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
