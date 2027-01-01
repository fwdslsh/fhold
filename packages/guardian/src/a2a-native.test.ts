import { expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { TaskState, SendMessageRequest } from '@a2a-js/sdk';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { createA2aAgentHandler, createA2aCard } from './a2a-agent.js';
import { createAssistantClient, createNativeClient } from './assistant-client.js';
import { GatewayService } from './gateway-service.js';

// Optional real pinned-native contract check; no installed account or live model.
const nativeIt = Bun.env.FH_A2A_NATIVE_BIN ? it : it.skip;
nativeIt(
	'native OpenCode loads the outbound peer; inbound admission, subscription and cancellation survive service recreation',
	async () => {
		const root = mkdtempSync('/tmp/fhold-a2a-native-');
		const work = join(root, 'work');
		const config = join(root, 'config/opencode/opencode.json');
		for (const path of [work, join(root, 'config/opencode'), join(root, 'system/agents')])
			mkdirSync(path, { recursive: true });
		for (const file of ['remote.md', 'remote-read.md', 'remote-full.md'])
			copyFileSync(
				join(import.meta.dir, '../../skeleton/system/assistant/agents', file),
				join(root, 'system/agents', file)
			);
		let modelRequests = 0;
		let childRequests = 0;
		let childGate = Promise.withResolvers<void>();
		const reply = (delta: Record<string, unknown>, finish = 'stop') => {
			const chunk = (choice: Record<string, unknown>) =>
				`data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: 'model', choices: [{ index: 0, finish_reason: null, delta: {}, ...choice }] })}\n\n`;
			return new Response(
				`${chunk({ delta: { role: 'assistant', ...delta } })}${chunk({ finish_reason: finish })}data: [DONE]\n\n`,
				{ headers: { 'content-type': 'text/event-stream' } }
			);
		};
		const model = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			async fetch(request) {
				if (!new URL(request.url).pathname.endsWith('/chat/completions'))
					return Response.json({ data: [{ id: 'model' }] });
				const { messages, tools } = (await request.json()) as {
					messages: Array<{ role: string; content?: unknown }>;
					tools?: Array<{
						function: { name: string; parameters: { properties: Record<string, unknown> } };
					}>;
				};
				modelRequests += 1;
				const said = JSON.stringify(messages.filter((entry) => entry.role !== 'system'));
				if (said.includes('Delegate this synthetic request') && tools?.length) {
					if (said.includes('CHILD-RESULT')) return reply({ content: 'FINAL' });
					if (messages.at(-1)?.role === 'tool' || said.includes('ancelled'))
						return reply({ content: 'INTERIM' });
					// OpenCode before 2.3 delegates in the background only when asked to.
					const { properties } = tools.find((tool) => tool.function.name === 'subagent')!.function
						.parameters;
					return reply(
						{
							tool_calls: [
								{
									index: 0,
									id: `call_${modelRequests}`,
									type: 'function',
									function: {
										name: 'subagent',
										arguments: JSON.stringify({
											agent: 'general',
											description: 'synthetic child',
											prompt: 'CHILD-TASK',
											...(properties.background ? { background: true } : {})
										})
									}
								}
							]
						},
						'tool_calls'
					);
				}
				if (said.includes('CHILD-TASK')) {
					childRequests += 1;
					await childGate.promise;
					return reply({ content: 'CHILD-RESULT' });
				}
				return new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(
								new TextEncoder().encode(
									`data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: 'model', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })}\n\n`
								)
							);
						}
					}),
					{ headers: { 'content-type': 'text/event-stream' } }
				);
			}
		});
		writeFileSync(
			config,
			JSON.stringify({
				model: 'fixture/model',
				mcp: {
					servers: {
						peer: {
							type: 'local',
							command: [
								process.execPath,
								join(import.meta.dir, '../../../containers/assistant/tools/a2a-peer.ts'),
								'https://agent.invalid/a2a',
								join(root, 'unused-peer-key')
							]
						}
					}
				},
				providers: {
					fixture: {
						package: '@opencode/ai/providers/openai-compatible',
						settings: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: 'synthetic' },
						models: { model: { capabilities: { tools: true, input: ['text'], output: ['text'] } } }
					}
				}
			})
		);
		const passwordFile = join(root, 'password');
		writeFileSync(passwordFile, 'isolated-synthetic-password', { mode: 0o600 });
		const reservation = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch: () => new Response('')
		});
		const port = reservation.port!;
		reservation.stop(true);
		const server = Bun.spawn(
			[Bun.env.FH_A2A_NATIVE_BIN!, 'serve', '--hostname', '127.0.0.1', '--port', String(port)],
			{
				cwd: work,
				env: {
					PATH: process.env.PATH,
					HOME: join(root, 'home'),
					XDG_CONFIG_HOME: join(root, 'config'),
					XDG_DATA_HOME: join(root, 'data'),
					XDG_STATE_HOME: join(root, 'state'),
					XDG_CACHE_HOME: join(root, 'cache'),
					OPENCODE_CONFIG: config,
					OPENCODE_CONFIG_DIR: join(root, 'system'),
					OPENCODE_SERVER_PASSWORD: 'isolated-synthetic-password'
				},
				stdout: Bun.file(join(root, 'server.log')),
				stderr: Bun.file(join(root, 'server.log'))
			}
		);
		const options = { baseUrl: `http://127.0.0.1:${port}`, passwordFile, directory: work };
		const native = createNativeClient(options);
		const until = async (probe: () => Promise<boolean>) => {
			for (let i = 0; i < 100; i++) {
				try {
					if (await probe()) return;
				} catch {}
				await Bun.sleep(100);
			}
			throw new Error(`Isolated native check timed out; diagnostic log: ${root}/server.log`);
		};
		try {
			await until(async () => {
				await native.session.list({ directory: work, limit: 1 });
				return true;
			});
			const principal = { id: 'owner', username: 'native-test', policy: 'full' as const };
			await until(async () =>
				(await native.mcp.list({ location: { directory: work } })).data.some(
					(peer) => peer.name === 'peer' && peer.status.status === 'connected'
				)
			);
			const key = 'isolated-native-handle-key'.repeat(3);
			const card = createA2aCard('https://native.example/a2a');
			const service = () =>
				new GatewayService(principal.id, {
					policy: principal.policy,
					assistant: createAssistantClient(options),
					handleKey: key,
					moderate: async () => ({
						verdict: 'allow',
						reason: 'synthetic',
						source: 'heuristic',
						signals: [],
						score: 0
					})
				});
			let handler = createA2aAgentHandler(principal, card, { service: service(), handleKey: key });
			const client = await new ClientFactory({
				transports: [
					new JsonRpcTransportFactory({
						fetchImpl: ((input, init) => handler(new Request(input, init))) as typeof fetch
					})
				]
			}).createFromAgentCard(card);
			const accepted = await client.sendMessage(
				SendMessageRequest.fromJSON({
					message: {
						messageId: 'synthetic-1',
						role: 'ROLE_USER',
						parts: [{ text: 'Hold this synthetic test request.' }]
					},
					configuration: { returnImmediately: true }
				})
			);
			if (!('id' in accepted)) throw new Error('Expected a native task');
			expect([TaskState.TASK_STATE_SUBMITTED, TaskState.TASK_STATE_WORKING]).toContain(
				accepted.status!.state
			);
			await until(async () => modelRequests === 1);
			expect((await client.getTask({ id: accepted.id, tenant: '' })).id).toBe(accepted.id);
			const stream = client.resubscribeTask({ id: accepted.id, tenant: '' });
			expect((await stream.next()).value?.payload?.$case).toBe('task');
			const session = (await native.session.list({ directory: work, limit: 1 })).data[0]!;
			await native.session.update({
				sessionID: session.id,
				metadata: { ...session.metadata, unrelated: 'preserve' }
			});
			const canceled = await client.cancelTask({
				id: accepted.id,
				tenant: '',
				metadata: undefined
			});
			expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
			let last;
			for await (const event of stream) last = event.payload;
			expect(last).toMatchObject({
				$case: 'statusUpdate',
				value: { status: { state: TaskState.TASK_STATE_CANCELED } }
			});
			handler = createA2aAgentHandler(principal, card, { service: service(), handleKey: key });
			expect((await client.getTask({ id: accepted.id, tenant: '' })).status?.state).toBe(
				TaskState.TASK_STATE_CANCELED
			);
			expect((await native.session.get({ sessionID: session.id })).metadata).toMatchObject({
				unrelated: 'preserve',
				fholdGuardianA2aCanceled: [accepted.id]
			});
			expect((await native.session.interrupt({ sessionID: session.id })).interrupted).toBe(false);
			expect(modelRequests).toBe(1);

			// A delegating run stays open until its subagent has reported back.
			const guardian = service();
			const signal = AbortSignal.timeout(20_000);
			const delegate = async () => {
				const before = childRequests;
				const run = await guardian.run(
					{ message: 'Delegate this synthetic request.', waitMs: 1 },
					signal
				);
				await until(async () => childRequests > before);
				await until(async () => (await guardian.getJob(run.job, 0, signal)).text === 'INTERIM');
				return run;
			};
			const finished = await delegate();
			expect((await guardian.getJob(finished.job, 1_500, signal)).status).toBe('running');
			childGate.resolve();
			const seen: string[] = [];
			await until(async () => {
				const result = await guardian.getJob(finished.job, 0, signal);
				if (result.status === 'completed') seen.push(result.text ?? '');
				return result.status === 'completed';
			});
			expect(seen).toEqual(['INTERIM\n\nFINAL']);

			// Cancelling it stops the subagent and leaves nothing to wake the parent.
			childGate = Promise.withResolvers<void>();
			const stopped = await delegate();
			expect((await guardian.cancelJob(stopped.job, signal)).status).toBe('cancelled');
			const quiet = modelRequests;
			await Bun.sleep(1_000);
			expect(Object.keys(await native.session.active())).toEqual([]);
			expect(modelRequests).toBe(quiet);
		} finally {
			childGate.resolve();
			server.kill('SIGTERM');
			await server.exited;
			model.stop(true);
			rmSync(root, { recursive: true });
		}
	},
	60_000
);
