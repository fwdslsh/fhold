#!/usr/bin/env bun

import { AgentCard } from '@a2a-js/sdk';

import { audit } from './audit.js';
import { createA2aAgentHandler, createA2aCard } from './a2a-agent.js';
import { pushTargets } from './a2a-push.js';
import {
	authenticateCredential,
	findCredentialByUsername,
	loadCredentialRegistry,
	type AuthenticatedCredential
} from './credentials.js';
import { json } from './http-util.js';
import { createLogger } from './logger.js';
import { createMcpAgentHandler } from './mcp-agent.js';
import { GatewayService } from './gateway-service.js';
import { createGuardianOAuth, type GuardianOAuth } from './oauth.js';
import { allow, allowPreAuth, USER_RATE_LIMIT, USER_RATE_WINDOW_MS } from './rate-limit.js';

const logger = createLogger('guardian');
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_CONCURRENCY = 32;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ALLOWED_METHODS = 'GET, POST, DELETE, OPTIONS';
const ALLOWED_HEADERS =
	'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id, x-request-id, a2a-version, a2a-extensions';
const EXPOSED_HEADERS =
	'mcp-session-id, mcp-protocol-version, x-request-id, www-authenticate, a2a-version';

export type GuardianDependencies = {
	a2aCard: AgentCard | null;
	authenticate: (
		request: Request
	) => AuthenticatedCredential | null | Promise<AuthenticatedCredential | null>;
	handleMcp: (
		request: Request,
		principal: AuthenticatedCredential,
		requestId: string
	) => Promise<Response>;
	handleA2a: (
		request: Request,
		principal: AuthenticatedCredential,
		requestId: string
	) => Promise<Response>;
	audit: (event: Record<string, unknown>) => void;
	allowPreAuth: (clientIp: string) => boolean;
	allowPrincipal: (key: string, limit: number, windowMs: number) => boolean;
	allowedOrigins: ReadonlySet<string>;
	maxConcurrency: number;
	oauth: GuardianOAuth | null;
};

function validPort(value: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(value ?? '', 10);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_535 ? parsed : fallback;
}

function exactOrigin(value: string): string | null {
	if (!value || value === '*' || value === 'null') return null;
	try {
		const url = new URL(value);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
		return url.origin;
	} catch {
		return null;
	}
}

export function parseAllowedOrigins(value: string): ReadonlySet<string> {
	const origins = new Set<string>();
	for (const raw of value.split(',')) {
		const entry = raw.trim();
		if (!entry) continue;
		const origin = exactOrigin(entry);
		if (!origin) throw new Error(`invalid GUARDIAN_ALLOWED_ORIGINS entry: ${entry}`);
		origins.add(origin);
	}
	return origins;
}

function defaultDependencies(): GuardianDependencies {
	const oauth = createGuardianOAuth();
	let a2aCard: AgentCard | null = null;
	let callbacks = new Map<string, string>();
	if (Bun.env.FH_A2A_URL) {
		try {
			callbacks = pushTargets(Bun.env.FH_A2A_PUSH_URLS ?? '{}');
		} catch {
			logger.warn('a2a_push_disabled', { reason: 'invalid FH_A2A_PUSH_URLS' });
		}
		try {
			a2aCard = createA2aCard(Bun.env.FH_A2A_URL, callbacks.size > 0);
		} catch {
			logger.warn('a2a_disabled', {
				reason: 'invalid FH_A2A_URL; expected an HTTPS /a2a endpoint'
			});
		}
	}
	const handlers = new Map<
		string,
		{
			mcp: ReturnType<typeof createMcpAgentHandler>;
			a2a: ReturnType<typeof createA2aAgentHandler> | null;
		}
	>();
	const handlerFor = (principal: AuthenticatedCredential) => {
		const key = `${principal.id}:${principal.policy}`;
		const existing = handlers.get(key);
		if (existing) return existing;
		const service = new GatewayService(principal.id, {
			policy: principal.policy,
			username: principal.username
		});
		const url = callbacks.get(principal.username);
		const push = url
			? {
					url,
					active: () => {
						const current = findCredentialByUsername(principal.username);
						return current?.id === principal.id && current.policy === principal.policy;
					}
				}
			: undefined;
		const created = {
			mcp: createMcpAgentHandler(principal, { service }),
			a2a: a2aCard ? createA2aAgentHandler(principal, a2aCard, { service, push }) : null
		};
		handlers.set(key, created);
		return created;
	};
	return {
		a2aCard,
		authenticate: async (request) =>
			authenticateCredential(request) ?? (await oauth?.authenticate(request)) ?? null,
		handleMcp: (request, principal) => handlerFor(principal).mcp.fetch(request),
		handleA2a: (request, principal) => {
			const handler = handlerFor(principal).a2a;
			return handler ? handler(request) : Promise.resolve(json(404, { error: 'not_found' }));
		},
		audit,
		allowPreAuth,
		allowPrincipal: allow,
		allowedOrigins: parseAllowedOrigins(Bun.env.GUARDIAN_ALLOWED_ORIGINS ?? ''),
		maxConcurrency: MAX_CONCURRENCY,
		oauth
	};
}

function requestId(request: Request): string {
	const supplied = request.headers.get('x-request-id') ?? '';
	return REQUEST_ID_RE.test(supplied) ? supplied : crypto.randomUUID();
}

function withResponseHeaders(response: Response, id: string, origin?: string): Response {
	const headers = new Headers(response.headers);
	headers.set('cache-control', 'no-store');
	headers.set('x-content-type-options', 'nosniff');
	headers.set('referrer-policy', 'no-referrer');
	headers.set('x-request-id', id);
	if (origin) {
		headers.set('access-control-allow-origin', origin);
		headers.set('access-control-expose-headers', EXPOSED_HEADERS);
		headers.append('vary', 'Origin');
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

function errorResponse(
	status: number,
	error: string,
	id: string,
	origin?: string,
	extraHeaders?: HeadersInit
): Response {
	const response = json(status, { error, requestId: id });
	if (extraHeaders) {
		for (const [key, value] of new Headers(extraHeaders)) response.headers.set(key, value);
	}
	return withResponseHeaders(response, id, origin);
}

function allowedRequestOrigin(
	request: Request,
	allowed: ReadonlySet<string>
): string | null | false {
	const header = request.headers.get('origin');
	if (header === null) return null;
	const origin = exactOrigin(header);
	return origin && allowed.has(origin) ? origin : false;
}

function preflightResponse(id: string, origin: string): Response {
	return withResponseHeaders(
		new Response(null, {
			status: 204,
			headers: {
				'access-control-allow-headers': ALLOWED_HEADERS,
				'access-control-allow-methods': ALLOWED_METHODS,
				'access-control-max-age': '600'
			}
		}),
		id,
		origin
	);
}

async function boundedRequestBody(request: Request): Promise<Request | null> {
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_REQUEST_BYTES) {
			await reader.cancel('request_too_large');
			return null;
		}
		chunks.push(value);
	}
	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body,
		signal: request.signal
	});
}

function onBodyEnd(body: ReadableStream<Uint8Array>, done: () => void): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const chunk = await reader.read();
				if (chunk.done) {
					done();
					controller.close();
				} else {
					controller.enqueue(chunk.value);
				}
			} catch (error) {
				done();
				controller.error(error);
			}
		},
		async cancel(reason) {
			done();
			await reader.cancel(reason);
		}
	});
}

export function createGuardianHandler(
	overrides: Partial<GuardianDependencies> = {}
): (request: Request, clientIp?: string, acceptAgentRequest?: () => void) => Promise<Response> {
	const dependencies = { ...defaultDependencies(), ...overrides };
	let activeRequests = 0;

	return async (request, clientIp = '', acceptAgentRequest) => {
		const id = requestId(request);
		const url = new URL(request.url);

		if (request.method === 'GET' && url.pathname === '/health') {
			return withResponseHeaders(json(200, { ok: true }), id);
		}
		if (request.method === 'GET' && dependencies.oauth?.metadataPaths.has(url.pathname)) {
			const response = json(200, dependencies.oauth.metadata);
			response.headers.set('access-control-allow-origin', '*');
			return withResponseHeaders(response, id);
		}
		if (
			request.method === 'GET' &&
			url.pathname === '/.well-known/agent-card.json' &&
			dependencies.a2aCard
		) {
			return withResponseHeaders(json(200, AgentCard.toJSON(dependencies.a2aCard)), id);
		}
		const a2a = url.pathname === '/a2a' && dependencies.a2aCard !== null;
		if (url.pathname !== '/mcp' && !a2a) return errorResponse(404, 'not_found', id);

		if (!dependencies.allowPreAuth(clientIp)) {
			dependencies.audit({ event: 'rate_limited', stage: 'preauth', requestId: id, clientIp });
			return errorResponse(429, 'rate_limited', id);
		}

		const origin = allowedRequestOrigin(request, dependencies.allowedOrigins);
		if (origin === false) {
			dependencies.audit({ event: 'origin_denied', requestId: id, clientIp });
			return errorResponse(403, 'origin_denied', id);
		}
		if (request.method === 'OPTIONS') return preflightResponse(id, origin ?? '');

		const length = Number.parseInt(request.headers.get('content-length') ?? '0', 10);
		if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
			return errorResponse(413, 'request_too_large', id, origin ?? undefined);
		}
		const boundedRequest = await boundedRequestBody(request);
		if (!boundedRequest) {
			dependencies.audit({ event: 'request_too_large', requestId: id, clientIp });
			return errorResponse(413, 'request_too_large', id, origin ?? undefined);
		}

		const principal = await dependencies.authenticate(boundedRequest);
		if (!principal) {
			dependencies.audit({ event: 'authentication_failed', requestId: id, clientIp });
			return errorResponse(
				401,
				'unauthorized',
				id,
				origin ?? undefined,
				dependencies.oauth ? { 'www-authenticate': dependencies.oauth.challenge } : undefined
			);
		}

		const rateKey = `user:${principal.id}`;
		if (!dependencies.allowPrincipal(rateKey, USER_RATE_LIMIT, USER_RATE_WINDOW_MS)) {
			dependencies.audit({
				event: 'rate_limited',
				stage: 'principal',
				principal: principal.username,
				principalId: principal.id,
				requestId: id,
				clientIp
			});
			return errorResponse(429, 'rate_limited', id, origin ?? undefined);
		}
		if (activeRequests >= dependencies.maxConcurrency) {
			dependencies.audit({
				event: 'concurrency_limited',
				principal: principal.username,
				principalId: principal.id,
				requestId: id,
				clientIp
			});
			return errorResponse(503, 'busy', id, origin ?? undefined);
		}

		const startedAt = performance.now();
		// Agent requests can be quiet during a tool run. Disable Bun's socket
		// idle timeout only after authentication/admission; operation bounds remain.
		acceptAgentRequest?.();
		activeRequests += 1;
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			activeRequests -= 1;
		};
		try {
			const response = await (a2a ? dependencies.handleA2a : dependencies.handleMcp)(
				boundedRequest,
				principal,
				id
			);
			// A streamed (SSE) response keeps its slot until the body ends, so the
			// cap and the audit cover the whole run, not just the upgrade.
			const complete = () => {
				if (released) return;
				release();
				dependencies.audit({
					event: a2a ? 'a2a_request' : 'mcp_request',
					requestId: id,
					principal: principal.username,
					principalId: principal.id,
					clientIp,
					method: request.method,
					status: response.status,
					durationMs: Math.round(performance.now() - startedAt)
				});
			};
			if (!response.body) {
				complete();
				return withResponseHeaders(response, id, origin ?? undefined);
			}
			return withResponseHeaders(
				new Response(onBodyEnd(response.body, complete), response),
				id,
				origin ?? undefined
			);
		} catch (error) {
			release();
			logger.error('request_failed', {
				requestId: id,
				principal: principal.username,
				principalId: principal.id,
				error: error instanceof Error ? error.message : String(error)
			});
			dependencies.audit({
				event: a2a ? 'a2a_request_failed' : 'mcp_request_failed',
				requestId: id,
				principal: principal.username,
				principalId: principal.id,
				clientIp
			});
			return errorResponse(500, 'internal_error', id, origin ?? undefined);
		}
	};
}

export function startGuardian(
	options: {
		port?: number;
		hostname?: string;
		idleTimeout?: number;
		dependencies?: Partial<GuardianDependencies>;
	} = {}
): ReturnType<typeof Bun.serve> {
	const port = options.port ?? validPort(Bun.env.PORT, 8080);
	const hostname = options.hostname ?? '0.0.0.0';
	const credentialCount = options.dependencies ? undefined : loadCredentialRegistry().length;
	const handle = createGuardianHandler(options.dependencies);
	const server = Bun.serve({
		port,
		hostname,
		maxRequestBodySize: MAX_REQUEST_BYTES,
		...(options.idleTimeout === undefined ? {} : { idleTimeout: options.idleTimeout }),
		fetch(request, bunServer) {
			return handle(request, bunServer.requestIP(request)?.address ?? '', () =>
				bunServer.timeout(request, 0)
			);
		}
	});
	logger.info('started', {
		hostname,
		port,
		...(credentialCount === undefined ? {} : { credentialCount }),
		routes: ['/health', '/mcp', '/.well-known/oauth-protected-resource']
	});
	return server;
}

if (import.meta.main) startGuardian();
