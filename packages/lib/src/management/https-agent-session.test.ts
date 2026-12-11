import { describe, expect, it } from 'bun:test';
import { httpsAgentBindings } from './https-agent-session.js';
import type { Operation } from './contracts.js';

function invoke<I, O>(operation: Operation<I, O> | undefined, input: I): Promise<O> {
	if (!operation || operation.support !== 'supported')
		throw new Error('Unsupported fixture operation');
	return operation.invoke(input, {});
}

function fixture(overrides: Partial<Parameters<typeof httpsAgentBindings>[0]> = {}) {
	const requests: Array<{ url: string; signal: AbortSignal }> = [];
	const bindings = httpsAgentBindings({
		async resolveAccess() {
			return {
				endpoint: 'https://agent.example.test',
				password: 'synthetic-private-password'
			};
		},
		fetch: (async (input, init) => {
			const request = new Request(input, init);
			requests.push({ url: request.url, signal: request.signal });
			const path = new URL(request.url).pathname;
			const data = (value: unknown) => Response.json({ data: value });
			if (path === '/api/info') return Response.json({ version: '2.0.32' });
			if (path === '/api/pair') return Response.json({ code: 'one-use-code', expires_in: 300 });
			if (path === '/api/config')
				return Response.json([{ type: 'document', info: { model: 'example/tool-model' } }]);
			if (path === '/api/provider') return data([{ id: 'example', name: 'Example' }]);
			if (path === '/api/model/default') return data({ providerID: 'example', id: 'tool-model' });
			if (path === '/api/model')
				return data([
					{
						id: 'tool-model',
						providerID: 'example',
						capabilities: { tools: true, input: ['text'], output: ['text'] }
					}
				]);
			const integration = {
				id: 'example',
				methods: [{ id: 'browser', type: 'oauth', label: 'Sign in' }],
				connections: [{ type: 'credential', id: 'credential-one' }]
			};
			if (path === '/api/integration') return data([integration]);
			if (path === '/api/integration/example') return data(integration);
			if (path === '/api/integration/example/connect/oauth')
				return data({
					attemptID: 'attempt_one',
					url: 'https://provider.example.test/signin',
					mode: 'code',
					instructions: 'Complete native sign-in'
				});
			if (path.endsWith('/complete')) {
				return new Response(null, { status: 204 });
			}
			throw new Error(`Unexpected synthetic native route ${path}`);
		}) as typeof fetch,
		...overrides
	});
	return {
		bindings,
		requests
	};
}

describe('HTTPS agent session', () => {
	it('passes an empty native Enter response through the private setup PTY without replay', async () => {
		const sockets: Array<
			EventTarget & { sent: string[]; readyState: number; send(value: string): void; close(): void }
		> = [];
		let sequence = 0;
		const f = fixture({
			fetch: (async (url, init) => {
				const request = new Request(url, init),
					path = new URL(request.url).pathname;
				if (path === '/api/info') return Response.json({ version: '2.2.2' });
				if (path === '/api/pty') return Response.json({ data: { id: `pty_${++sequence}` } });
				if (path.endsWith('/connect-token'))
					return Response.json({ data: { ticket: 'one-use-ticket' } });
				if (request.method === 'DELETE') return new Response(null, { status: 204 });
				return Response.json({ data: { status: 'exited', exitCode: 0 } });
			}) as typeof fetch,
			webSocket() {
				const isSettings = sequence === 1;
				const socket = Object.assign(new EventTarget(), {
					sent: [] as string[],
					readyState: 1,
					send(value: string) {
						this.sent.push(value);
						if (isSettings)
							setTimeout(() => {
								this.dispatchEvent(
									new MessageEvent('message', {
										data: '{"claude":false,"codex":true,"sandbox":"workspace-write"}\n'
									})
								);
								this.readyState = 3;
								this.dispatchEvent(new Event('close'));
							}, 0);
					},
					close() {
						this.readyState = 3;
					}
				});
				sockets.push(socket);
				setTimeout(
					() =>
						socket.dispatchEvent(new MessageEvent('message', { data: 'FH_PRIVATE_INPUT_READY\n' })),
					0
				);
				return socket as unknown as WebSocket;
			}
		});
		await invoke(f.bindings.agent.remote, { tool: 'codex', action: 'enable', trusted: true });
		await invoke(f.bindings.agent.remote, { tool: 'codex', action: 'input', input: '' });
		expect(sockets[1]?.sent).toEqual(['{"input":""}\n']);
		sockets[1]?.dispatchEvent(new Event('close'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await f.bindings.close?.();
	});
	it('cancels setup while its private PTY handshake is still pending', async () => {
		let sequence = 0;
		const sockets: Array<
			EventTarget & { sent: string[]; readyState: number; send(value: string): void; close(): void }
		> = [];
		const f = fixture({
			fetch: (async (url, init) => {
				const request = new Request(url, init),
					path = new URL(request.url).pathname;
				if (path === '/api/info') return Response.json({ version: '2.2.2' });
				if (path === '/api/pty') return Response.json({ data: { id: `pty_${++sequence}` } });
				if (path.endsWith('/connect-token'))
					return Response.json({ data: { ticket: 'one-use-ticket' } });
				if (request.method === 'DELETE') return new Response(null, { status: 204 });
				return Response.json({ data: { status: 'exited', exitCode: 0 } });
			}) as typeof fetch,
			webSocket() {
				const isSettings = sequence === 1;
				const socket = Object.assign(new EventTarget(), {
					sent: [] as string[],
					readyState: 1,
					send(value: string) {
						this.sent.push(value);
						if (isSettings)
							setTimeout(() => {
								this.dispatchEvent(
									new MessageEvent('message', {
										data: '{"claude":false,"codex":true,"sandbox":"workspace-write"}\n'
									})
								);
								this.readyState = 3;
								this.dispatchEvent(new Event('close'));
							}, 0);
					},
					close() {
						this.readyState = 3;
					}
				});
				sockets.push(socket);
				if (isSettings)
					setTimeout(
						() =>
							socket.dispatchEvent(
								new MessageEvent('message', { data: 'FH_PRIVATE_INPUT_READY\n' })
							),
						0
					);
				return socket as unknown as WebSocket;
			}
		});
		const starting = invoke(f.bindings.agent.remote, {
			tool: 'codex',
			action: 'enable',
			trusted: true
		});
		while (sockets.length < 2) await Bun.sleep(0);
		await invoke(f.bindings.agent.remote, { tool: 'codex', action: 'cancel' });
		await expect(starting).rejects.toThrow('interrupted');
		expect(sockets[1]?.sent).toEqual([]);
		await f.bindings.close?.();
	});
	it('reads the password on first use and reuses it', async () => {
		let resolutions = 0;
		const current = fixture({
			resolveAccess: async () => {
				resolutions++;
				return { endpoint: 'https://agent.example.test', password: 'synthetic-private-password' };
			}
		});
		expect(resolutions).toBe(0);
		await invoke(current.bindings.agent!.providers, undefined);
		await invoke(current.bindings.agent!.providers, undefined);
		expect(resolutions).toBe(1);
		await current.bindings.close!();
	});
	it('tries again after the password could not be read', async () => {
		let attempts = 0;
		const current = fixture({
			resolveAccess: async () => {
				if (++attempts === 1) throw new Error('Azure refused.');
				return { endpoint: 'https://agent.example.test', password: 'synthetic-private-password' };
			}
		});
		await expect(invoke(current.bindings.agent!.providers, undefined)).rejects.toThrow('Azure');
		await invoke(current.bindings.agent!.providers, undefined);
		await current.bindings.close!();
	});
	it('does not contact the agent after closing while the password is being read', async () => {
		let resolve!: (value: { endpoint: string; password: string }) => void;
		const current = fixture({
			resolveAccess: () =>
				new Promise((done) => {
					resolve = done;
				})
		});
		const pending = invoke(current.bindings.agent!.providers, undefined);
		await Bun.sleep(0);
		await current.bindings.close!();
		resolve({ endpoint: 'https://agent.example.test', password: 'private' });
		await expect(pending).rejects.toThrow('closed');
		expect(current.requests).toHaveLength(0);
	});
	it('opens the agent in the browser', async () => {
		const current = fixture();
		expect(await invoke(current.bindings.agent!.browserLink, undefined)).toEqual({
			url: 'https://agent.example.test/auth/connect/one-use-code'
		});
		await current.bindings.close!();
	});
	it('reads the current model and stops its requests on close', async () => {
		const current = fixture();
		const result = await invoke(current.bindings.agent!.providers, undefined);
		expect(result.currentModel).toEqual({ provider: 'example', model: 'tool-model' });
		await current.bindings.close!();
		expect(current.requests.every((request) => request.signal.aborted)).toBe(true);
		await expect(invoke(current.bindings.agent!.providers, undefined)).rejects.toThrow('closed');
	});
	it('completes a browser sign-in', async () => {
		const current = fixture();
		await invoke(current.bindings.agent!.oauthStart, { provider: 'example', method: 0 });
		await invoke(current.bindings.agent!.oauthFinish, {
			provider: 'example',
			method: 0,
			code: 'one-use-code'
		});
		expect(current.requests.some((request) => new URL(request.url).pathname.endsWith('/complete'))).toBe(true);
		await current.bindings.close!();
	});
});
