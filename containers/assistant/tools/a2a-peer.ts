import { AgentCard, Message, SendMessageRequest, Task } from '@a2a-js/sdk';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

// One operator-selected peer per native MCP entry. Tool arguments never select
// a URL, credential or authentication header.
export async function createPeer(endpoint: string, key: () => Promise<string>, post = fetch) {
	const url = new URL(endpoint);
	if (url.protocol !== 'https:' || url.username || url.password || /[?#\s]/.test(endpoint))
		throw new Error('Expected an HTTPS A2A endpoint without credentials, query or fragment.');
	const client = await new ClientFactory({
		transports: [
			new JsonRpcTransportFactory({
				fetchImpl: (async (input, init) => {
					const request = new Request(input, init);
					if (request.url !== url.href || request.method !== 'POST') throw new Error();
					const token = (await key()).trim();
					if (!token || /\s/.test(token)) throw new Error();
					request.headers.set('authorization', 'Bearer ' + token);
					const response = await post(request, {
						redirect: 'error',
						signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)])
					});
					if (!response.ok) {
						await response.body?.cancel();
						throw new Error();
					}
					let size = 0;
					const bounded = response.body?.pipeThrough(
						new TransformStream<Uint8Array, Uint8Array>({
							transform(chunk, controller) {
								size += chunk.byteLength;
								if (size > 1024 * 1024) throw new Error('Oversized peer response.');
								controller.enqueue(chunk);
							}
						})
					);
					return new Response(bounded, { headers: { 'content-type': 'application/json' } });
				}) as typeof fetch
			})
		]
	}).createFromAgentCard(
		AgentCard.fromJSON({
			supportedInterfaces: [{ url: url.href, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }]
		})
	);

	const server = new McpServer({ name: 'fhold-a2a-peer', version: '1' });
	async function call(operation: () => Promise<Task | Message>) {
		try {
			const value = await operation();
			const result = 'messageId' in value ? Message.toJSON(value) : Task.toJSON(value);
			return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
		} catch {
			return {
				isError: true,
				content: [
					{
						type: 'text' as const,
						text: 'A2A peer request failed. Check task status before resending.'
					}
				]
			};
		}
	}
	const taskId = z.string().min(1).max(4096);
	const send = (part: object, ids: { taskId?: string; contextId?: string }) =>
		call(() =>
			client.sendMessage(
				SendMessageRequest.fromJSON({
					message: { role: 'ROLE_USER', messageId: crypto.randomUUID(), ...ids, parts: [part] },
					configuration: { returnImmediately: true }
				})
			)
		);
	server.registerTool(
		'send',
		{
			description:
				'Send text to this agent. Poll the returned task id with get. Reuse contextId for a follow-up.',
			inputSchema: { text: z.string().min(1).max(32000), contextId: taskId.optional() }
		},
		({ text, contextId }) => send({ text }, { contextId })
	);
	server.registerTool(
		'reply',
		{
			description:
				'Answer an input-required fhold task using its interaction handle. Never infer a permission grant from chat.',
			inputSchema: {
				taskId,
				response: z.union([
					z.strictObject({
						interaction: taskId,
						answers: z.array(z.array(z.string().min(1)).min(1)).min(1)
					}),
					z.strictObject({ interaction: taskId, decision: z.enum(['once', 'always', 'reject']) })
				])
			}
		},
		({ taskId, response }) => send({ data: response, mediaType: 'application/json' }, { taskId })
	);
	server.registerTool(
		'get',
		{
			description:
				'Read task status, pending input or the completed answer without rerunning the agent.',
			inputSchema: { taskId }
		},
		({ taskId }) => call(() => client.getTask({ tenant: '', id: taskId }))
	);
	server.registerTool(
		'cancel',
		{
			description: 'Cancel a running peer task.',
			inputSchema: { taskId }
		},
		({ taskId }) => call(() => client.cancelTask({ tenant: '', id: taskId, metadata: undefined }))
	);
	return server;
}

if (import.meta.main) {
	const [, , endpoint, file] = Bun.argv;
	if (!file?.startsWith('/')) throw new Error('Expected endpoint and absolute peer key path.');
	const server = await createPeer(endpoint, () => Bun.file(file).text());
	await server.connect(new StdioServerTransport());
}
