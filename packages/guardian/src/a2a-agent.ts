import { createHash } from 'node:crypto';
import { AgentCard, Message, Part, Role, Task, TaskState } from '@a2a-js/sdk';
import {
	ContentTypeNotSupportedError,
	RequestMalformedError,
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
import { readJobHandle, readSessionHandle } from './conversation.js';
import { readHandleKey, type AuthenticatedCredential } from './credentials.js';
import { GatewayError, GatewayService, type AgentRunResult } from './gateway-service.js';
import { json } from './http-util.js';

const TASK_PREFIX = 'fha1.';
const MAX_ID_LENGTH = 4_096;

export function createA2aCard(url: string): AgentCard {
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
			'Experimental guarded text jobs. Task listing, cancellation, input replies, streaming and push notifications are not implemented.',
		version: metadata.version,
		supportedInterfaces: [
			{ url: endpoint.href, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }
		],
		capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
		securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'bearer' } } },
		securityRequirements: [{ schemes: { bearer: [] } }],
		defaultInputModes: ['text/plain'],
		defaultOutputModes: ['text/plain'],
		skills: [
			{
				id: 'guarded-agent',
				name: 'Guarded agent',
				description: 'Submit text to the credential-selected fhold agent and retrieve the answer.',
				tags: ['agent', 'text']
			}
		]
	});
}

function taskId(job: string, context: string): string {
	// Carry the original authenticated handles so polling preserves context and
	// survives handler recreation without a second task registry.
	return TASK_PREFIX + Buffer.from(JSON.stringify({ job, context })).toString('base64url');
}

function unsupported(): never {
	throw new UnsupportedOperationError(
		'This operation is not implemented by the experimental fhold A2A adapter.'
	);
}

function safeError(error: unknown): unknown {
	if (!(error instanceof GatewayError)) return error;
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

async function* unsupportedStream(): AsyncGenerator<never> {
	yield unsupported();
}

function part(text: string): Part {
	return {
		content: { $case: 'text', value: text },
		filename: '',
		mediaType: 'text/plain',
		metadata: undefined
	};
}

function output(result: AgentRunResult, id: string, context: string): Task {
	const state = {
		completed: TaskState.TASK_STATE_COMPLETED,
		running: TaskState.TASK_STATE_WORKING,
		input_required: TaskState.TASK_STATE_INPUT_REQUIRED,
		failed: TaskState.TASK_STATE_FAILED
	}[result.status];
	const text =
		result.status === 'input_required'
			? 'The agent requires input. A2A interaction replies are not implemented; use the native OpenCode UI or Guardian MCP.'
			: (result.error ?? result.text);
	const message = text
		? Message.fromJSON({
				messageId: createHash('sha256').update(id).update(text).digest('hex'),
				role: 'ROLE_AGENT',
				contextId: context,
				taskId: id,
				parts: [{ text, mediaType: 'text/plain' }]
			})
		: undefined;
	return {
		id,
		contextId: context,
		status: { state, message, timestamp: undefined },
		artifacts:
			result.status === 'completed' && result.text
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

export function createA2aAgentHandler(
	principal: AuthenticatedCredential,
	card: AgentCard,
	options: { service?: GatewayService; handleKey?: string } = {}
): (request: Request) => Promise<Response> {
	const handleKey = options.handleKey ?? readHandleKey();
	const service =
		options.service ??
		new GatewayService(principal.id, {
			policy: principal.policy,
			username: principal.username,
			handleKey
		});

	const decodeTask = (id: string): { job: string; context: string } => {
		try {
			if (!id.startsWith(TASK_PREFIX) || id.length > MAX_ID_LENGTH) throw new Error();
			const value: unknown = JSON.parse(
				Buffer.from(id.slice(TASK_PREFIX.length), 'base64url').toString('utf8')
			);
			if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
			const fields = value as Record<string, unknown>;
			if (
				Object.keys(fields).length !== 2 ||
				typeof fields.job !== 'string' ||
				typeof fields.context !== 'string'
			)
				throw new Error();
			const job = readJobHandle(fields.job, principal.id, handleKey);
			const context = readSessionHandle(fields.context, principal.id, handleKey);
			if (!job.ok || !context.ok || job.value.sessionId !== context.value.sessionId)
				throw new Error();
			if (taskId(fields.job, fields.context) !== id) throw new Error();
			return { job: fields.job, context: fields.context };
		} catch {
			throw new TaskNotFoundError('Task is not available to this credential.');
		}
	};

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
		const signal = request.signal;
		const handler: A2ARequestHandler = {
			getAgentCard: async () => card,
			getAuthenticatedExtendedAgentCard: async () => unsupported(),
			async sendMessage(params) {
				const message = params.message;
				if (
					!message ||
					message.role !== Role.ROLE_USER ||
					!message.messageId ||
					message.messageId.length > 512
				) {
					throw new RequestMalformedError('A user message and messageId are required.');
				}
				if (
					params.tenant ||
					message.taskId ||
					message.referenceTaskIds.length ||
					message.extensions.length
				)
					unsupported();
				if (params.configuration?.taskPushNotificationConfig) unsupported();
				if (
					params.configuration?.acceptedOutputModes.length &&
					!params.configuration.acceptedOutputModes.includes('text/plain')
				) {
					throw new ContentTypeNotSupportedError('Only text/plain output is supported.');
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
				let result = await guarded(() =>
					service.run(
						{
							message: text,
							title: `A2A ${principal.username} (${principal.policy})`,
							...(message.contextId ? { session: message.contextId } : {}),
							waitMs: 0
						},
						signal
					)
				);
				const context = message.contextId || result.session;
				const id = taskId(result.job, context);
				if (!params.configuration?.returnImmediately) {
					while (result.status === 'running')
						result = await guarded(() => service.getJob(result.job, 30_000, signal));
				}
				return output(result, id, context);
			},
			async getTask(params) {
				if (params.tenant) unsupported();
				const task = decodeTask(params.id);
				return output(
					await guarded(() => service.getJob(task.job, 0, signal)),
					params.id,
					task.context
				);
			},
			cancelTask: async () => unsupported(),
			listTasks: async () => unsupported(),
			sendMessageStream: unsupportedStream,
			resubscribe: unsupportedStream,
			createTaskPushNotificationConfig: async () => unsupported(),
			getTaskPushNotificationConfig: async () => unsupported(),
			listTaskPushNotificationConfigs: async () => unsupported(),
			deleteTaskPushNotificationConfig: async () => unsupported()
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
				await response.next();
				unsupported();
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
