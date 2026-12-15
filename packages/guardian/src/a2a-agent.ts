import { createHash } from 'node:crypto';
import {
	AgentCard,
	Message,
	Part,
	Role,
	type SendMessageRequest,
	type StreamResponse,
	Task,
	TaskState
} from '@a2a-js/sdk';
import {
	ContentTypeNotSupportedError,
	A2AError,
	RequestMalformedError,
	TaskNotCancelableError,
	TaskNotFoundError,
	UnsupportedOperationError,
	toJsonRpcError
} from '@a2a-js/sdk/errors';
import {
	JsonRpcTransportHandler,
	ServerCallContext,
	validateVersion,
	type A2ARequestHandler
} from '@a2a-js/sdk/server';

import metadata from '../package.json';
import { createPushHandler, type PushOptions } from './a2a-push.js';
import { readInteractionHandle } from './conversation.js';
import { readHandleKey, type AuthenticatedCredential } from './credentials.js';
import { GatewayError, GatewayService, type A2aTask } from './gateway-service.js';
import { json } from './http-util.js';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';

const REPLY = z
	.object({
		interaction: z.string().min(1).max(4096),
		decision: z.enum(['once', 'always', 'reject']).optional(),
		answers: z
			.array(z.array(z.string().min(1).max(2000)).min(1).max(20))
			.min(1)
			.max(20)
			.optional(),
		message: z.string().max(1000).optional()
	})
	.strict();

export function createA2aCard(url: string, pushNotifications = false): AgentCard {
	const endpoint = new URL(url);
	if (
		endpoint.protocol !== 'https:' ||
		endpoint.username ||
		endpoint.password ||
		endpoint.pathname !== '/a2a' ||
		endpoint.search ||
		endpoint.hash
	)
		throw new Error(
			'FH_A2A_URL must be an HTTPS URL ending in /a2a, without credentials or query.'
		);
	return AgentCard.fromJSON({
		name: 'fhold',
		description:
			'Guarded agent tasks with streaming, polling, task listing, cancellation and explicit question/permission replies.',
		version: metadata.version,
		supportedInterfaces: [
			{ url: endpoint.href, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }
		],
		capabilities: { streaming: true, pushNotifications, extendedAgentCard: false },
		securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'bearer' } } },
		securityRequirements: [{ schemes: { bearer: [] } }],
		defaultInputModes: ['text/plain', 'application/json'],
		defaultOutputModes: ['text/plain', 'application/json'],
		skills: [
			{
				id: 'guarded-agent',
				name: 'Guarded agent',
				description:
					'Submit text to the credential-selected fhold agent and retrieve the answer. Reply to input-required tasks with structured Guardian interaction answers.',
				tags: ['agent', 'text']
			}
		]
	});
}

function unsupported(): never {
	throw new UnsupportedOperationError(
		'This operation is not implemented by the experimental fhold A2A adapter.'
	);
}

function safeError(error: unknown): unknown {
	if (error instanceof A2AError) return error;
	if (!(error instanceof GatewayError)) return new Error('Guardian agent operation failed.');
	return error.code === 'invalid_handle' || error.code === 'not_found' || error.code === 'forbidden'
		? new TaskNotFoundError('Context or task is not available to this credential.')
		: new RequestMalformedError(error.message);
}

async function guarded<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		throw safeError(error);
	}
}

function part(text: string): Part {
	return {
		content: { $case: 'text', value: text },
		filename: '',
		mediaType: 'text/plain',
		metadata: undefined
	};
}

function output(task: A2aTask): Task {
	const { result, id, context, canceled, updatedAt } = task;
	const state = task.queued
		? TaskState.TASK_STATE_SUBMITTED
		: canceled
			? TaskState.TASK_STATE_CANCELED
			: {
					completed: TaskState.TASK_STATE_COMPLETED,
					running: TaskState.TASK_STATE_WORKING,
					input_required: TaskState.TASK_STATE_INPUT_REQUIRED,
					failed: TaskState.TASK_STATE_FAILED
				}[result.status];
	const text =
		result.status === 'input_required'
			? 'The agent requires input. Reply to this task with an application/json data part containing interaction and answers or an explicit permission decision.'
			: result.error
				? canceled
					? 'Agent run canceled.'
					: 'Agent run failed.'
				: result.text;
	const message =
		text || result.interactions?.length
			? Message.fromJSON({
					messageId: createHash('sha256')
						.update(id)
						.update(text ?? '')
						// Pending handles are re-sealed on every read. Compare their public content.
						.update(
							JSON.stringify(result.interactions?.map(({ handle: _, ...item }) => item) ?? [])
						)
						.digest('hex'),
					role: 'ROLE_AGENT',
					contextId: context,
					taskId: id,
					parts: [
						...(text ? [{ text, mediaType: 'text/plain' }] : []),
						...(result.interactions?.length
							? [{ data: { interactions: result.interactions }, mediaType: 'application/json' }]
							: [])
					]
				})
			: undefined;
	return {
		id,
		contextId: context,
		status: { state, message, timestamp: new Date(updatedAt).toISOString() },
		artifacts:
			!canceled && result.status === 'completed' && result.text
				? [
						{
							artifactId: 'answer',
							name: 'Answer',
							description: '',
							parts: [part(result.text)],
							metadata: undefined,
							extensions: []
						}
					]
				: [],
		history: [],
		metadata: undefined
	};
}

function terminal(task: A2aTask) {
	return task.canceled || ['completed', 'failed'].includes(task.result.status);
}

export function createA2aAgentHandler(
	principal: AuthenticatedCredential,
	card: AgentCard,
	options: { service?: GatewayService; handleKey?: string; push?: PushOptions } = {}
): (request: Request) => Promise<Response> {
	const handleKey = options.handleKey ?? readHandleKey();
	const service =
		options.service ??
		new GatewayService(principal.id, {
			policy: principal.policy,
			username: principal.username,
			handleKey
		});

	const read = (id: string, signal: AbortSignal) => guarded(() => service.getA2aTask(id, signal));
	const push = createPushHandler(options.push, read, output);

	return async (request) => {
		if (request.method !== 'POST') {
			const reply = json(405, { error: 'method_not_allowed' });
			reply.headers.set('allow', 'POST');
			return reply;
		}
		const raw = await request.text();
		let rpcId: string | number | null = null;
		let body: unknown;
		try {
			body = JSON.parse(raw);
		} catch {
			/* The SDK returns the parse error below. */
		}
		if (body && typeof body === 'object' && !Array.isArray(body)) {
			const candidate = (body as Record<string, unknown>).id;
			if (typeof candidate === 'string' || typeof candidate === 'number') rpcId = candidate;
		}
		const disconnect = new AbortController();
		const signal = AbortSignal.any([request.signal, disconnect.signal]);
		const get = (id: string) => read(id, signal);
		const finish = async (task: A2aTask, immediately?: boolean) => {
			while (!immediately && task.result.status === 'running') {
				await pause(250, undefined, { signal });
				task = await get(task.id);
			}
			return output(task);
		};
		async function submit(params: SendMessageRequest) {
			const message = params.message;
			if (
				!message ||
				message.role !== Role.ROLE_USER ||
				!message.messageId ||
				message.messageId.length > 512
			) {
				throw new RequestMalformedError('A user message and messageId are required.');
			}
			if (params.tenant || message.referenceTaskIds.length || message.extensions.length)
				unsupported();
			if (
				params.configuration?.acceptedOutputModes.length &&
				!params.configuration.acceptedOutputModes.includes('text/plain')
			) {
				throw new ContentTypeNotSupportedError('Only text/plain output is supported.');
			}
			if (message.taskId) {
				const task = await get(message.taskId);
				if (message.contextId && message.contextId !== task.context)
					throw new RequestMalformedError('The contextId does not match this task.');
				if (terminal(task))
					throw new UnsupportedOperationError(
						'Terminal tasks cannot be continued. Start a new task with contextId only.'
					);
				if (task.result.status !== 'input_required')
					throw new RequestMalformedError(
						'This task is working; poll it or cancel it before submitting more work.'
					);
				const content = message.parts[0]?.content;
				const reply =
					message.parts.length === 1 && content?.$case === 'data'
						? REPLY.safeParse(content.value)
						: undefined;
				if (!reply?.success)
					throw new RequestMalformedError(
						'Input replies require one structured interaction data part.'
					);
				const answer = readInteractionHandle(reply.data.interaction, principal.id, handleKey);
				if (
					!answer.ok ||
					!task.result.interactions?.some((item) => {
						const pending = readInteractionHandle(item.handle, principal.id, handleKey);
						return (
							pending.ok &&
							pending.value.sessionId === answer.value.sessionId &&
							pending.value.requestId === answer.value.requestId &&
							pending.value.interaction === answer.value.interaction
						);
					})
				)
					throw new RequestMalformedError('The interaction is not pending for this task.');
				await guarded(() => service.respondInteraction(reply.data, signal));
				return get(task.id);
			}
			if (
				!message.parts.length ||
				message.parts.some(
					(item) =>
						item.content?.$case !== 'text' || (item.mediaType && item.mediaType !== 'text/plain')
				)
			) {
				throw new ContentTypeNotSupportedError('Only text/plain messages are supported.');
			}
			const text = message.parts.map((item) => item.content?.value).join('\n');
			const result = await guarded(() =>
				service.run(
					{
						message: text,
						title: `A2A ${principal.username} (${principal.policy})`,
						...(message.contextId ? { session: message.contextId } : {}),
						waitMs: 0,
						a2a: true
					},
					signal
				)
			);
			return get(result.job);
		}
		const send = (params: SendMessageRequest) =>
			push.withConfig(
				params.configuration?.taskPushNotificationConfig,
				params.message?.taskId,
				() => submit(params)
			);

		async function* stream(task: A2aTask): AsyncGenerator<StreamResponse> {
			let current = output(task);
			yield { payload: { $case: 'task', value: current } };
			while (!terminal(task)) {
				await pause(task.result.status === 'input_required' ? 1000 : 250, undefined, { signal });
				task = await get(task.id);
				const next = output(task);
				if (
					!terminal(task) &&
					next.status?.state === current.status?.state &&
					next.status?.message?.messageId === current.status?.message?.messageId &&
					next.status?.timestamp === current.status?.timestamp
				)
					continue;
				current = next;
				const ids = { taskId: current.id, contextId: current.contextId, metadata: undefined };
				for (const artifact of current.artifacts) {
					yield {
						payload: {
							$case: 'artifactUpdate',
							value: { ...ids, artifact, append: false, lastChunk: true }
						}
					};
				}
				yield { payload: { $case: 'statusUpdate', value: { ...ids, status: current.status } } };
			}
		}
		const handler: A2ARequestHandler = {
			getAgentCard: async () => card,
			getAuthenticatedExtendedAgentCard: async () => unsupported(),
			async sendMessage(params) {
				return finish(await send(params), params.configuration?.returnImmediately);
			},
			async *sendMessageStream(params) {
				yield* stream(await send(params));
			},
			async *resubscribe(params) {
				if (params.tenant) unsupported();
				const task = await get(params.id);
				if (terminal(task))
					throw new UnsupportedOperationError('Cannot subscribe to a terminal task.');
				yield* stream(task);
			},
			async getTask(params) {
				if (params.tenant) unsupported();
				return output(await get(params.id));
			},
			async cancelTask(params) {
				if (params.tenant) unsupported();
				const task = await get(params.id);
				if (terminal(task)) throw new TaskNotCancelableError();
				try {
					await service.cancelJob(params.id, signal);
				} catch (error) {
					if (error instanceof GatewayError && error.code === 'not_found')
						throw new TaskNotCancelableError();
					throw safeError(error);
				}
				const canceled = await get(params.id);
				if (!canceled.canceled)
					throw new TaskNotCancelableError(
						'Native cancellation was not confirmed. Poll for the current state.'
					);
				return output(canceled);
			},
			async listTasks(params) {
				if (params.tenant) unsupported();
				const size = params.pageSize ?? 50;
				if (!Number.isInteger(size) || size < 1 || size > 100)
					throw new RequestMalformedError('pageSize must be 1 to 100.');
				const after = params.statusTimestampAfter ? Date.parse(params.statusTimestampAfter) : 0;
				if (!Number.isFinite(after))
					throw new RequestMalformedError('Invalid statusTimestampAfter.');
				const filter = JSON.stringify([
					params.contextId,
					params.status,
					params.statusTimestampAfter
				]);
				let anchor: { time: number; id: string } | undefined;
				if (params.pageToken) {
					try {
						const [time, id, filters] = JSON.parse(
							Buffer.from(params.pageToken, 'base64url').toString()
						);
						if (!Number.isFinite(time) || typeof id !== 'string' || filters !== filter)
							throw new Error();
						await get(id);
						anchor = { time, id };
					} catch {
						throw new RequestMalformedError('Invalid pageToken or changed filters.');
					}
				}
				const tasks = (await guarded(() => service.listA2aTasks(signal)))
					.map(output)
					.filter(
						(task) =>
							(!params.contextId || task.contextId === params.contextId) &&
							(params.status === TaskState.TASK_STATE_UNSPECIFIED ||
								task.status?.state === params.status) &&
							Date.parse(task.status!.timestamp!) >= after
					)
					.sort(
						(a, b) =>
							Date.parse(b.status!.timestamp!) - Date.parse(a.status!.timestamp!) ||
							(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
					);
				const remaining = tasks.filter(
					(task) =>
						!anchor ||
						Date.parse(task.status!.timestamp!) < anchor.time ||
						(Date.parse(task.status!.timestamp!) === anchor.time && task.id > anchor.id)
				);
				const page = remaining.slice(0, size);
				const last = page.at(-1);
				return {
					tasks: page.map((task) => (params.includeArtifacts ? task : { ...task, artifacts: [] })),
					pageSize: size,
					totalSize: tasks.length,
					nextPageToken:
						remaining.length > size && last
							? Buffer.from(
									JSON.stringify([Date.parse(last.status!.timestamp!), last.id, filter])
								).toString('base64url')
							: ''
				};
			},
			...push.methods(get)
		};
		try {
			if (request.headers.get('a2a-extensions')) unsupported();
			if (body) validateVersion(request.headers.get('a2a-version') ?? '0.3', card, 'JSONRPC');
			const response = await new JsonRpcTransportHandler(handler).handle(
				raw,
				new ServerCallContext({
					requestedVersion: request.headers.get('a2a-version') ?? '0.3',
					user: { isAuthenticated: true, userName: principal.id }
				})
			);
			if (Symbol.asyncIterator in response) {
				// Validate admission before starting SSE so ordinary RPC errors stay JSON.
				const first = await response.next();
				const encode = (event: unknown) =>
					new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n');
				const events = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encode(first.value));
					},
					async pull(controller) {
						try {
							const event = await response.next();
							if (signal.aborted || event.done) controller.close();
							else controller.enqueue(encode(event.value));
						} catch (error) {
							if (!disconnect.signal.aborted) {
								controller.enqueue(
									encode({ jsonrpc: '2.0', id: rpcId, error: toJsonRpcError(safeError(error)) })
								);
								controller.close();
							}
						}
					},
					async cancel() {
						disconnect.abort();
						await response.return(undefined);
					}
				});
				return new Response(events, {
					headers: {
						'content-type': 'text/event-stream',
						'cache-control': 'no-store',
						'a2a-version': '1.0'
					}
				});
			}
			const reply = json(200, response);
			reply.headers.set('a2a-version', '1.0');
			return reply;
		} catch (error) {
			const reply = json(200, {
				jsonrpc: '2.0',
				id: rpcId,
				error: toJsonRpcError(safeError(error))
			});
			reply.headers.set('a2a-version', '1.0');
			return reply;
		}
	};
}
