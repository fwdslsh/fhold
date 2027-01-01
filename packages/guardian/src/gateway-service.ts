import type {
	AssistantClient,
	AssistantMessage,
	AssistantPermission,
	AssistantQuestion,
	AssistantSession,
	SessionStatus
} from './assistant-client.js';
import { randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { createAssistantClient } from './assistant-client.js';
import {
	createGuardianOwnership,
	createInteractionHandle,
	createJobHandle,
	createMessageHandle,
	createSessionHandle,
	hasGuardianOwnership,
	readInteractionHandle,
	readJobHandle,
	readMessageHandle,
	readSessionHandle
} from './conversation.js';
import {
	guardianPolicyAgent,
	readHandleKey,
	type CredentialClass,
	type GuardianPolicy
} from './credentials.js';
import { moderateMessage, type ModerationResult } from './moderation.js';
import {
	createWorkspaceAccess,
	type WorkspaceAccess,
	WorkspaceAccessError
} from './workspace-access.js';
import { filterWorkspacePaths, workspacePath, workspaceQuery } from './workspace-policy.js';

const MAX_MESSAGE_LENGTH = 32_000;
const MAX_TITLE_LENGTH = 160;
const MAX_HANDLE_LENGTH = 4_096;
const MAX_SESSIONS = 100;
const MAX_SESSION_SCAN = 500;
const MAX_MESSAGES = 200;
const MAX_SEARCH_RESULTS = 100;
const MAX_SEARCH_SCAN = 500;
const MAX_SEARCH_FILES = 100;
const MAX_READ_BYTES = 256 * 1_024;
const DEFAULT_WAIT_MS = 15_000;
const MAX_WAIT_MS = 30_000;
const POLL_INTERVAL_MS = 250;
const JOB_START_GRACE_MS = 2_000;
const MESSAGE_RANDOM_LENGTH = 14;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

let lastMessageTimestamp = 0;
let messageCounter = 0;

export type AgentRunStatus = 'completed' | 'running' | 'input_required' | 'failed';

export type PublicInteraction =
	| {
			kind: 'question';
			handle: string;
			questions: AssistantQuestion['questions'];
	  }
	| {
			kind: 'permission';
			handle: string;
			permission: string;
			patterns: string[];
			allowedDecisions: Array<'once' | 'always' | 'reject'>;
	  };

export type AgentRunResult = {
	status: AgentRunStatus;
	session: string;
	job: string;
	text?: string;
	tools?: NonNullable<AssistantMessage['tools']>;
	error?: string;
	interactions?: PublicInteraction[];
	changedFiles?: string[];
	usage?: {
		cost?: number;
		inputTokens: number;
		outputTokens: number;
		reasoningTokens: number;
		cacheReadTokens: number;
		cacheWriteTokens: number;
	};
};

export type A2aTask = {
	id: string;
	context: string;
	result: AgentRunResult;
	canceled: boolean;
	updatedAt: number;
	queued?: boolean;
};

export type AgentProgress = (
	progress: number,
	message: string,
	output?: AgentRunResult
) => Promise<void>;

export type PublicSession = {
	handle: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	status: 'idle' | 'busy' | 'retry';
	parent?: string;
	summary?: { additions: number; deletions: number; files: number };
};

export type PublicMessage = {
	handle: string;
	role: 'user' | 'assistant';
	createdAt: number;
	completedAt?: number;
	text: string;
	files: string[];
	error?: string;
	cost?: number;
	tokens?: AssistantMessage['tokens'];
};

export type SessionInclude = 'messages' | 'diff';

export type PublicDiff = {
	file: string;
	additions: number;
	deletions: number;
	status?: 'added' | 'deleted' | 'modified';
};

export type PublicSessionDetail = PublicSession & {
	messages?: PublicMessage[];
	diff?: PublicDiff[];
};

export type WorkspaceSearchResult =
	| { mode: 'files'; files: string[] }
	| { mode: 'text'; matches: Array<{ path: string; line: number; text: string }> };

export type GatewayServiceOptions = {
	assistant?: AssistantClient;
	handleKey?: string;
	moderate?: (message: string) => Promise<ModerationResult>;
	policy?: GuardianPolicy;
	username?: string;
	now?: () => number;
	workspace?: WorkspaceAccess;
	workspaceRoot?: string;
};

export class GatewayError extends Error {
	constructor(
		message: string,
		readonly code:
			| 'invalid_input'
			| 'invalid_handle'
			| 'forbidden'
			| 'blocked'
			| 'busy'
			| 'not_found'
			| 'assistant_unavailable'
	) {
		super(message);
		this.name = 'GatewayError';
	}
}

function bounded(value: number | undefined, fallback: number, maximum: number): number {
	return Number.isInteger(value) && (value ?? 0) >= 0
		? Math.min(value ?? fallback, maximum)
		: fallback;
}

function publicError(error: unknown): GatewayError {
	if (error instanceof GatewayError) return error;
	return new GatewayError('Assistant is unavailable.', 'assistant_unavailable');
}

function workspaceRelative(path: string, root: string): string {
	const prefix = `${root.replace(/\/+$/, '')}/`;
	return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function createMessageId(now: number): string {
	if (now !== lastMessageTimestamp) {
		lastMessageTimestamp = now;
		messageCounter = 0;
	}
	messageCounter += 1;
	const encoded = BigInt(now) * 0x1000n + BigInt(messageCounter);
	const time = Buffer.alloc(6);
	for (let index = 0; index < time.length; index += 1) {
		time[index] = Number((encoded >> BigInt(40 - 8 * index)) & 0xffn);
	}
	const random = [...randomBytes(MESSAGE_RANDOM_LENGTH)]
		.map((value) => BASE62[value % BASE62.length])
		.join('');
	return `msg_${time.toString('hex')}${random}`;
}

function resultMessage(
	messages: AssistantMessage[],
	job: { messageId: string }
): AssistantMessage | undefined {
	const ordered = [...messages].sort((a, b) => a.createdAt - b.createdAt);
	return ordered
		.filter((message) => message.role === 'assistant' && message.parentId === job.messageId)
		.at(-1);
}

function latestUserMessage(messages: AssistantMessage[]): AssistantMessage | undefined {
	return [...messages]
		.sort((a, b) => a.createdAt - b.createdAt)
		.filter((message) => message.role === 'user')
		.at(-1);
}

function interactionBelongsToJob(
	interaction: AssistantQuestion | AssistantPermission,
	job: { messageId: string },
	messages: AssistantMessage[]
): boolean {
	if (!interaction.messageId) return latestUserMessage(messages)?.id === job.messageId;
	return messages.some(
		(message) =>
			message.id === interaction.messageId &&
			message.role === 'assistant' &&
			message.parentId === job.messageId
	);
}

export class GatewayService {
	readonly policy: GuardianPolicy;
	readonly principal: CredentialClass;
	readonly username: string;
	private readonly assistant: AssistantClient;
	private readonly handleKey: string;
	private readonly moderate: (message: string) => Promise<ModerationResult>;
	private readonly now: () => number;
	private readonly workspace: WorkspaceAccess;
	private readonly workspaceRoot: string;
	private readonly startingSessions = new Map<
		string,
		{ kind: 'run' | 'cancel'; messageId: string }
	>();

	constructor(principal: CredentialClass, options: GatewayServiceOptions = {}) {
		this.principal = principal;
		this.username = options.username ?? principal;
		this.policy = options.policy ?? 'chat';
		this.assistant = options.assistant ?? createAssistantClient();
		this.handleKey = options.handleKey ?? readHandleKey();
		this.moderate = options.moderate ?? ((message) => moderateMessage(message));
		this.now = options.now ?? Date.now;
		this.workspaceRoot = options.workspaceRoot ?? Bun.env.FH_ASSISTANT_DIRECTORY ?? '/work';
		this.workspace = options.workspace ?? createWorkspaceAccess(this.workspaceRoot);
	}

	private requireReady(): void {
		if (!this.handleKey)
			throw new GatewayError('Guardian is unavailable.', 'assistant_unavailable');
	}

	private requirePolicy(...allowed: GuardianPolicy[]): void {
		if (!allowed.includes(this.policy)) {
			throw new GatewayError('This credential policy does not allow that operation.', 'forbidden');
		}
	}

	private async screen(message: string): Promise<void> {
		const result = await this.moderate(message);
		if (result.verdict !== 'allow') {
			throw new GatewayError('Request blocked by Guardian policy.', 'blocked');
		}
	}

	private async createOwnedSession(title: string, signal: AbortSignal): Promise<AssistantSession> {
		let created: AssistantSession | undefined;
		try {
			created = await this.assistant.createSession(title, guardianPolicyAgent(this.policy), signal);
			return await this.assistant.setSessionMetadata(
				created.id,
				{
					...(created.metadata ?? {}),
					fholdGuardian: createGuardianOwnership(created.id, this.principal, this.handleKey),
					fholdGuardianKnowledge: this.policy === 'full'
				},
				signal
			);
		} catch (error) {
			if (created) {
				const cleanup = AbortSignal.timeout(3_000);
				await this.assistant.deleteSession(created.id, cleanup).catch(() => {});
			}
			throw publicError(error);
		}
	}

	private async ownedSession(handle: string, signal: AbortSignal): Promise<AssistantSession> {
		this.requireReady();
		if (!handle || handle.length > MAX_HANDLE_LENGTH) {
			throw new GatewayError('Invalid or expired session handle.', 'invalid_handle');
		}
		const decoded = readSessionHandle(handle, this.principal, this.handleKey, this.now());
		if (!decoded.ok) throw new GatewayError('Invalid or expired session handle.', 'invalid_handle');
		let session: AssistantSession;
		try {
			session = await this.assistant.getSession(decoded.value.sessionId, signal);
		} catch {
			throw new GatewayError('Session was not found.', 'not_found');
		}
		if (hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey)) {
			return session;
		}
		throw new GatewayError('Invalid or expired session handle.', 'invalid_handle');
	}

	private sessionHandle(sessionId: string): string {
		return createSessionHandle(sessionId, this.principal, this.handleKey, this.now());
	}

	private publicMessages(sessionId: string, messages: AssistantMessage[]): PublicMessage[] {
		const now = this.now();
		return messages.map((message) => ({
			handle: createMessageHandle(
				{ sessionId, messageId: message.id },
				this.principal,
				this.handleKey,
				now
			),
			role: message.role,
			createdAt: message.createdAt,
			...(message.completedAt === undefined ? {} : { completedAt: message.completedAt }),
			text: message.text.slice(0, 256 * 1_024),
			files: filterWorkspacePaths(message.files, MAX_SEARCH_RESULTS),
			...(message.error ? { error: message.error } : {}),
			...(message.cost === undefined ? {} : { cost: message.cost }),
			...(message.tokens ? { tokens: message.tokens } : {})
		}));
	}

	private publicDiff(diff: Awaited<ReturnType<AssistantClient['sessionDiff']>>): PublicDiff[] {
		return diff.slice(0, MAX_SEARCH_RESULTS).flatMap((entry) => {
			if (!entry.file) return [];
			const checked = workspacePath(entry.file);
			if (!checked.ok) return [];
			return [
				{
					file: checked.path,
					additions: entry.additions,
					deletions: entry.deletions,
					...(entry.status ? { status: entry.status } : {})
				}
			];
		});
	}

	private async statusFor(session: AssistantSession, signal: AbortSignal): Promise<PublicSession> {
		const status = await this.assistant.sessionStatus(session.id, signal);
		return this.publicSession(session, status.type);
	}

	private publicSession(session: AssistantSession, status: PublicSession['status']): PublicSession {
		return {
			handle: this.sessionHandle(session.id),
			title: session.title,
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
			status,
			...(session.parentId ? { parent: this.sessionHandle(session.parentId) } : {})
		};
	}

	private publicInteractions(
		sessionId: string,
		questions: AssistantQuestion[],
		permissions: AssistantPermission[]
	): PublicInteraction[] {
		return [
			...questions.map(
				(question): PublicInteraction => ({
					kind: 'question',
					handle: createInteractionHandle(
						{ sessionId, requestId: question.id, interaction: 'question' },
						this.principal,
						this.handleKey,
						this.now()
					),
					questions: question.questions.slice(0, 20).map((item) => ({
						header: item.header.slice(0, 100),
						question: item.question.slice(0, 2_000),
						options: item.options.slice(0, 20).map((option) => ({
							label: option.label.slice(0, 100),
							description: option.description.slice(0, 500)
						})),
						...(item.multiple === undefined ? {} : { multiple: item.multiple }),
						...(item.custom === undefined ? {} : { custom: item.custom })
					}))
				})
			),
			...permissions.map(
				(permission): PublicInteraction => ({
					kind: 'permission',
					handle: createInteractionHandle(
						{ sessionId, requestId: permission.id, interaction: 'permission' },
						this.principal,
						this.handleKey,
						this.now()
					),
					permission: permission.permission.slice(0, 200),
					patterns: permission.patterns.slice(0, 50).map((pattern) => pattern.slice(0, 1_000)),
					allowedDecisions: this.policy === 'full' ? ['once', 'always', 'reject'] : ['reject']
				})
			)
		];
	}

	private async inspectJob(
		job: {
			sessionId: string;
			startedAt: number;
			messageId: string;
		},
		jobHandle: string,
		signal: AbortSignal,
		native?: { status: SessionStatus; messages: AssistantMessage[] }
	): Promise<AgentRunResult> {
		const session = await this.assistant.getSession(job.sessionId, signal);
		if (!hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey)) {
			throw new GatewayError('Invalid or expired job handle.', 'invalid_handle');
		}
		// Status first: a session seen idle has already stored its final messages.
		const status = native?.status ?? (await this.assistant.sessionStatus(session.id, signal));
		const [questions, permissions, messages] = await Promise.all([
			this.assistant.pendingQuestions(session.id, signal),
			this.assistant.pendingPermissions(session.id, signal),
			native?.messages ?? this.assistant.listMessages(session.id, MAX_MESSAGES, signal)
		]);
		const superseded = latestUserMessage(messages)?.id !== job.messageId;
		const sessionHandle = this.sessionHandle(session.id);
		// Only this turn's public text and tool names/statuses cross MCP. Never
		// expose reasoning, tool inputs/outputs or unrelated session history.
		const turn = messages
			.filter((message) => message.role === 'assistant' && message.parentId === job.messageId)
			.sort((a, b) => a.createdAt - b.createdAt);
		const tools = new Map<string, NonNullable<AssistantMessage['tools']>[number]>();
		for (const message of turn) {
			for (const tool of message.tools ?? []) tools.set(tool.name, tool);
		}
		const text = turn
			.map((message) => message.text)
			.filter(Boolean)
			.join('\n\n')
			.slice(0, 100_000);
		const live = {
			...(text ? { text } : {}),
			...(tools.size ? { tools: [...tools.values()].slice(0, 128) } : {})
		};
		const interactions = this.publicInteractions(
			session.id,
			questions.filter((question) => interactionBelongsToJob(question, job, messages)),
			permissions.filter((permission) => interactionBelongsToJob(permission, job, messages))
		);
		// A waiting subagent holds this run open, so its prompts belong to it too.
		if (!superseded && status.type !== 'idle') {
			for (const child of await this.assistant.subagentSessions(session.id, signal))
				interactions.push(
					...this.publicInteractions(
						child,
						await this.assistant.pendingQuestions(child, signal),
						await this.assistant.pendingPermissions(child, signal)
					)
				);
		}
		if (interactions.length > 0) {
			return {
				status: 'input_required',
				session: sessionHandle,
				job: jobHandle,
				...live,
				interactions
			};
		}

		const result = resultMessage(messages, job);
		const resultIsComplete =
			result && (result.error !== undefined || status.type === 'idle' || superseded);
		if (!resultIsComplete) {
			const startExpired = this.now() - job.startedAt >= JOB_START_GRACE_MS;
			if ((superseded || status.type === 'idle') && startExpired) {
				return {
					status: 'failed',
					session: sessionHandle,
					job: jobHandle,
					error: 'Agent job is no longer active.'
				};
			}
			return { status: 'running', session: sessionHandle, job: jobHandle, ...live };
		}
		const operation = this.startingSessions.get(session.id);
		if (operation?.kind === 'run' && operation.messageId === job.messageId)
			this.startingSessions.delete(session.id);
		if (result.error) {
			return {
				status: 'failed',
				session: sessionHandle,
				job: jobHandle,
				...live,
				error: result.error
			};
		}

		const diff = await this.assistant.sessionDiff(session.id, signal).catch(() => []);
		const changedFiles = filterWorkspacePaths(
			[...new Set([...result.files, ...diff.flatMap((entry) => (entry.file ? [entry.file] : []))])],
			MAX_SEARCH_RESULTS
		);
		return {
			status: 'completed',
			session: sessionHandle,
			job: jobHandle,
			...live,
			text: text || '(agent completed without a text response)',
			...(changedFiles.length ? { changedFiles } : {}),
			...(result.tokens
				? {
						usage: {
							...(result.cost === undefined ? {} : { cost: result.cost }),
							inputTokens: result.tokens.input,
							outputTokens: result.tokens.output,
							reasoningTokens: result.tokens.reasoning,
							cacheReadTokens: result.tokens.cache.read,
							cacheWriteTokens: result.tokens.cache.write
						}
					}
				: {})
		};
	}

	private async waitForJob(
		job: {
			sessionId: string;
			startedAt: number;
			messageId: string;
		},
		jobHandle: string,
		waitMs: number,
		signal: AbortSignal,
		progress?: AgentProgress
	): Promise<AgentRunResult> {
		const stopAt = this.now() + bounded(waitMs, DEFAULT_WAIT_MS, MAX_WAIT_MS);
		// The job is already accepted. An Assistant inspection failure does not
		// mean the job failed, so report it as running and let the caller poll.
		const inspect = () =>
			this.inspectJob(job, jobHandle, signal).catch((error): AgentRunResult => {
				if (error instanceof GatewayError || signal.aborted) throw error;
				return { status: 'running', session: this.sessionHandle(job.sessionId), job: jobHandle };
			});
		let result = await inspect();
		let previous = '';
		const report = async () => {
			// Refreshed opaque handles differ even when the work has not changed.
			const snapshot = JSON.stringify({
				status: result.status,
				text: result.text,
				tools: result.tools,
				interactions: result.interactions?.map(({ handle: _handle, ...interaction }) => interaction)
			});
			if (snapshot === previous) return;
			previous = snapshot;
			await progress?.(0.5, `Agent status: ${result.status}`, result);
		};
		await report();
		while (result.status === 'running' && this.now() < stopAt) {
			// Surface the caller's own abort reason, as other waits here do.
			await pause(Math.min(POLL_INTERVAL_MS, Math.max(1, stopAt - this.now())), undefined, {
				signal
			}).catch((error) => {
				throw signal.aborted ? signal.reason : error;
			});
			result = await inspect();
			await report();
		}
		return result;
	}

	async run(
		input: { message: string; session?: string; title?: string; waitMs?: number; a2a?: boolean },
		signal: AbortSignal,
		progress?: AgentProgress
	): Promise<AgentRunResult> {
		this.requireReady();
		const message = input.message.trim();
		if (!message || message.length > MAX_MESSAGE_LENGTH) {
			throw new GatewayError('message must contain 1 to 32000 characters.', 'invalid_input');
		}
		if (
			input.title !== undefined &&
			(!input.title.trim() || input.title.length > MAX_TITLE_LENGTH)
		) {
			throw new GatewayError('title must contain 1 to 160 characters.', 'invalid_input');
		}
		await progress?.(0.05, 'Guardian is screening the request');
		await this.screen(message);
		const session = input.session
			? await this.ownedSession(input.session, signal)
			: await this.createOwnedSession(
					input.title?.trim() || `MCP ${this.username} (${this.policy})`,
					signal
				);
		if (this.startingSessions.has(session.id)) {
			throw new GatewayError('This session already has an active agent run.', 'busy');
		}
		const startedAt = this.now();
		const messageId = createMessageId(startedAt);
		const job = {
			sessionId: session.id,
			startedAt,
			messageId
		};
		const jobHandle = createJobHandle(job, this.principal, this.handleKey, this.now());
		const context = input.session ?? this.sessionHandle(session.id);
		// Claim the session before the first await, so a concurrent run on the
		// same session sees it as busy.
		this.startingSessions.set(session.id, { kind: 'run', messageId });
		try {
			const currentStatus = await this.assistant.sessionStatus(session.id, signal);
			if (currentStatus.type !== 'idle') {
				throw new GatewayError('This session already has an active agent run.', 'busy');
			}
			await progress?.(0.2, 'Submitting work to the agent');
			// A credential can change policy while retaining the same principal and
			// session handle. Refresh context authority before every native turn.
			await this.assistant.setSessionMetadata(
				session.id,
				{
					...((await this.assistant.getSession(session.id, signal)).metadata ?? {}),
					fholdGuardianKnowledge: this.policy === 'full',
					...(input.a2a ? { fholdGuardianA2a: true } : {})
				},
				signal
			);
			await this.assistant.runAsync(
				session.id,
				messageId,
				message,
				guardianPolicyAgent(this.policy),
				signal,
				input.a2a ? { fholdGuardianA2a: { job: jobHandle, context } } : undefined
			);
			this.startingSessions.delete(session.id);
		} catch (error) {
			this.startingSessions.delete(session.id);
			throw publicError(error);
		}
		// Publish the existing job before any potentially slow native inspection.
		// A portal can reconnect/poll it without resubmitting side-effecting work.
		await progress?.(0.25, 'Agent run accepted', {
			status: 'running',
			session: createSessionHandle(session.id, this.principal, this.handleKey, this.now()),
			job: jobHandle
		});
		const result = await this.waitForJob(
			job,
			jobHandle,
			bounded(input.waitMs, DEFAULT_WAIT_MS, MAX_WAIT_MS),
			signal,
			progress
		);
		await progress?.(1, result.status === 'completed' ? 'Complete' : 'Agent run accepted');
		return input.a2a ? { ...result, session: context } : result;
	}

	async getJob(
		jobHandle: string,
		waitMs: number | undefined,
		signal: AbortSignal,
		progress?: AgentProgress
	): Promise<AgentRunResult> {
		this.requireReady();
		const decoded = readJobHandle(jobHandle, this.principal, this.handleKey, this.now());
		if (!decoded.ok) throw new GatewayError('Invalid or expired job handle.', 'invalid_handle');
		return this.waitForJob(
			decoded.value,
			jobHandle,
			bounded(waitMs, 0, MAX_WAIT_MS),
			signal,
			progress
		);
	}

	async cancelJob(
		jobHandle: string,
		signal: AbortSignal
	): Promise<{ status: 'cancelled'; session: string; job: string }> {
		this.requireReady();
		const decoded = readJobHandle(jobHandle, this.principal, this.handleKey, this.now());
		if (!decoded.ok) throw new GatewayError('Invalid or expired job handle.', 'invalid_handle');
		const session = await this.assistant.getSession(decoded.value.sessionId, signal);
		if (!hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey)) {
			throw new GatewayError('Invalid or expired job handle.', 'invalid_handle');
		}
		const [messages, status] = await Promise.all([
			this.assistant.listMessages(session.id, MAX_MESSAGES, signal),
			this.assistant.sessionStatus(session.id, signal)
		]);
		const current = latestUserMessage(messages)?.id === decoded.value.messageId;
		if (!current || status.type === 'idle') {
			throw new GatewayError('Agent job is no longer active.', 'not_found');
		}
		if (this.startingSessions.has(session.id))
			throw new GatewayError('This session already has an active operation.', 'busy');
		this.startingSessions.set(session.id, { kind: 'cancel', messageId: decoded.value.messageId });
		try {
			const user = latestUserMessage(messages);
			const annotation = user?.metadata?.fholdGuardianA2a as { job?: unknown } | undefined;
			if (
				annotation?.job === jobHandle &&
				this.cancellationReceipts(session).length >= MAX_SESSIONS
			)
				throw new GatewayError(
					'Task cancellation receipts exceed the 100-task limit; wait for older tasks to expire.',
					'invalid_input'
				);
			if (!(await this.assistant.abortSession(session.id, signal)))
				throw new GatewayError('Agent job is no longer active.', 'not_found');
			if (annotation?.job === jobHandle) {
				const after = await this.assistant.listMessages(session.id, MAX_MESSAGES, signal);
				if (latestUserMessage(after)?.id !== decoded.value.messageId)
					throw new GatewayError('Agent job is no longer active.', 'not_found');
				const latest = await this.assistant.getSession(session.id, signal);
				const receipts = this.cancellationReceipts(latest);
				await this.assistant.setSessionMetadata(
					session.id,
					{ ...latest.metadata, fholdGuardianA2aCanceled: [...receipts, jobHandle] },
					signal
				);
			}
			return { status: 'cancelled', session: this.sessionHandle(session.id), job: jobHandle };
		} finally {
			this.startingSessions.delete(session.id);
		}
	}

	private cancellationReceipts(session: AssistantSession): string[] {
		const stored = session.metadata?.fholdGuardianA2aCanceled ?? [];
		if (!Array.isArray(stored) || stored.length > MAX_SESSIONS)
			throw new GatewayError('Native cancellation receipts are invalid.', 'assistant_unavailable');
		return stored.filter((handle) => {
			if (typeof handle !== 'string')
				throw new GatewayError(
					'Native cancellation receipts are invalid.',
					'assistant_unavailable'
				);
			const proof = readJobHandle(handle, this.principal, this.handleKey, this.now());
			if (!proof.ok && proof.error === 'expired_handle') return false;
			if (!proof.ok || proof.value.sessionId !== session.id)
				throw new GatewayError(
					'Native cancellation receipts are invalid.',
					'assistant_unavailable'
				);
			return true;
		});
	}

	private async a2aTask(
		session: AssistantSession,
		native: { status: SessionStatus; messages: AssistantMessage[] },
		message: AssistantMessage,
		signal: AbortSignal
	): Promise<A2aTask | undefined> {
		const metadata = message.metadata?.fholdGuardianA2a;
		if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
		const { job, context } = metadata as Record<string, unknown>;
		if (typeof job !== 'string' || typeof context !== 'string') return;
		const decoded = readJobHandle(job, this.principal, this.handleKey, this.now());
		const conversation = readSessionHandle(context, this.principal, this.handleKey, this.now());
		if (
			!decoded.ok ||
			!conversation.ok ||
			decoded.value.sessionId !== session.id ||
			conversation.value.sessionId !== session.id ||
			decoded.value.messageId !== message.id
		)
			return;
		let result: AgentRunResult = message.pending
			? { status: 'running', session: context, job }
			: await this.inspectJob(decoded.value, job, signal, native);
		let canceled = false;
		const operation = this.startingSessions.get(session.id);
		const canceling = operation?.kind === 'cancel' && operation.messageId === message.id;
		if (canceling) {
			// Interruption and its native receipt are two writes. Do not publish a
			// false terminal state while the confirmed cancellation is settling.
			result = { status: 'running', session: context, job };
		} else if (message.outcome) {
			// A stopped subagent can wake its parent for one last turn, so a
			// canceled task does not always end with an interrupted outcome.
			canceled = this.cancellationReceipts(
				await this.assistant.getSession(session.id, signal)
			).includes(job);
		}
		if (canceled || (message.outcome === 'interrupted' && !canceling)) {
			result = {
				...result,
				status: 'failed',
				error: canceled ? 'Agent run canceled by user.' : 'Agent run interrupted.'
			};
		} else if (message.outcome === 'failed') {
			result = { ...result, status: 'failed', error: result.error ?? 'Agent run failed.' };
		}
		const turn = native.messages.filter((entry) => entry.parentId === message.id);
		return {
			id: job,
			context,
			result,
			canceled,
			queued: message.pending,
			updatedAt: Math.max(
				message.createdAt,
				message.turnCompletedAt ?? 0,
				...turn.map((entry) => entry.completedAt ?? entry.createdAt)
			)
		};
	}

	async getA2aTask(id: string, signal: AbortSignal): Promise<A2aTask> {
		this.requireReady();
		const decoded = readJobHandle(id, this.principal, this.handleKey, this.now());
		if (!decoded.ok) throw new GatewayError('Task was not found.', 'not_found');
		const session = await this.assistant.getSession(decoded.value.sessionId, signal);
		if (!hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey))
			throw new GatewayError('Task was not found.', 'not_found');
		const status = await this.assistant.sessionStatus(session.id, signal);
		const messages = await this.a2aMessages(session.id, signal);
		const message = messages.find(
			(entry) => entry.role === 'user' && entry.id === decoded.value.messageId
		);
		const task = message && (await this.a2aTask(session, { status, messages }, message, signal));
		if (!task || task.id !== id) throw new GatewayError('Task was not found.', 'not_found');
		return task;
	}

	private async a2aMessages(sessionId: string, signal: AbortSignal): Promise<AssistantMessage[]> {
		try {
			const messages = await this.assistant.listMessages(sessionId, MAX_MESSAGES, signal, true);
			if (messages.length > MAX_MESSAGES) throw new RangeError();
			return messages;
		} catch (error) {
			if (error instanceof RangeError)
				throw new GatewayError(
					'Task history exceeds the 200-message inspection limit; use the native OpenCode client and start a new context.',
					'invalid_input'
				);
			throw error;
		}
	}

	async listA2aTasks(signal: AbortSignal): Promise<A2aTask[]> {
		this.requireReady();
		const tasks: A2aTask[] = [];
		const sessions = await this.assistant.listSessions(MAX_SESSION_SCAN + 1, signal);
		if (sessions.length > MAX_SESSION_SCAN)
			throw new GatewayError(
				'Task inventory exceeds the 500-session inspection limit; use the native OpenCode client.',
				'invalid_input'
			);
		const active = await this.assistant.activeSessions(signal);
		for (const session of sessions) {
			if (!hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey))
				continue;
			if (session.metadata?.fholdGuardianA2a !== true) continue;
			const messages = await this.a2aMessages(session.id, signal);
			const status: SessionStatus = { type: active.has(session.id) ? 'busy' : 'idle' };
			for (const message of messages) {
				if (message.role !== 'user') continue;
				const task = await this.a2aTask(session, { status, messages }, message, signal);
				if (task) tasks.push(task);
				if (tasks.length > MAX_SESSIONS)
					throw new GatewayError(
						'Task inventory exceeds the 100-task inspection limit; use the native OpenCode client.',
						'invalid_input'
					);
			}
		}
		return tasks;
	}

	async listSessions(limit: number | undefined, signal: AbortSignal): Promise<PublicSession[]> {
		this.requireReady();
		const requested = bounded(limit, 25, MAX_SESSIONS);
		const sessions = await this.assistant.listSessions(MAX_SESSION_SCAN, signal);
		const owned = sessions
			.filter((session) =>
				hasGuardianOwnership(session.metadata, session.id, this.principal, this.handleKey)
			)
			.slice(0, requested);
		// One native activity read covers every listed session.
		const active = await this.assistant.activeSessions(signal);
		return owned.map((session) =>
			this.publicSession(session, active.has(session.id) ? 'busy' : 'idle')
		);
	}

	async getSession(
		handle: string,
		include: SessionInclude[],
		signal: AbortSignal
	): Promise<PublicSessionDetail> {
		const session = await this.ownedSession(handle, signal);
		const requested = new Set(include);
		const [detail, messages, diff] = await Promise.all([
			this.statusFor(session, signal),
			requested.has('messages')
				? this.assistant.listMessages(session.id, MAX_MESSAGES, signal)
				: undefined,
			requested.has('diff') ? this.assistant.sessionDiff(session.id, signal) : undefined
		]);
		return {
			...detail,
			...(messages ? { messages: this.publicMessages(session.id, messages) } : {}),
			...(diff ? { diff: this.publicDiff(diff) } : {})
		};
	}

	async forkSession(
		handle: string,
		messageHandle: string | undefined,
		signal: AbortSignal
	): Promise<PublicSession> {
		this.requirePolicy('full');
		const source = await this.ownedSession(handle, signal);
		let messageId: string | undefined;
		if (messageHandle) {
			const decoded = readMessageHandle(messageHandle, this.principal, this.handleKey, this.now());
			if (!decoded.ok || decoded.value.sessionId !== source.id) {
				throw new GatewayError('Invalid or expired message handle.', 'invalid_handle');
			}
			messageId = decoded.value.messageId;
		}
		let fork: AssistantSession | undefined;
		try {
			fork = await this.assistant.forkSession(source.id, messageId, signal);
			fork = await this.assistant.setSessionMetadata(
				fork.id,
				{
					...(fork.metadata ?? {}),
					fholdGuardian: createGuardianOwnership(fork.id, this.principal, this.handleKey),
					fholdGuardianKnowledge: true
				},
				signal
			);
			return this.statusFor(fork, signal);
		} catch (error) {
			if (fork) {
				await this.assistant.deleteSession(fork.id, AbortSignal.timeout(3_000)).catch(() => {});
			}
			throw publicError(error);
		}
	}

	async deleteSession(handle: string, signal: AbortSignal): Promise<{ deleted: true }> {
		this.requirePolicy('full');
		const session = await this.ownedSession(handle, signal);
		await this.assistant.deleteSession(session.id, signal);
		this.startingSessions.delete(session.id);
		return { deleted: true };
	}

	async workspaceSearch(
		mode: 'text' | 'files',
		query: string,
		limit: number | undefined,
		signal: AbortSignal
	): Promise<WorkspaceSearchResult> {
		this.requirePolicy('read', 'full');
		const safeQuery = workspaceQuery(query);
		if (!safeQuery)
			throw new GatewayError('query must contain 1 to 500 characters.', 'invalid_input');
		const maximum = bounded(limit, 50, MAX_SEARCH_RESULTS);
		if (mode === 'files') {
			const candidates = await this.assistant.findFiles(safeQuery, maximum * 4, signal);
			return {
				mode,
				files: await this.allowedWorkspacePaths(candidates, maximum, signal)
			};
		}
		if (mode === 'text') {
			const matches = await this.assistant.findText(safeQuery, MAX_SEARCH_SCAN, signal);
			const safeMatches: Array<{ path: string; line: number; text: string }> = [];
			const files = new Map<string, string | null>();
			for (const match of matches.slice(0, MAX_SEARCH_SCAN)) {
				const path = workspaceRelative(match.path, this.workspaceRoot);
				const checked = workspacePath(path);
				// rg reports the matched line with its line terminator.
				const text = match.text.replace(/\r?\n$/, '');
				if (!checked.ok || !text) continue;
				if (!files.has(checked.path)) {
					if (files.size >= MAX_SEARCH_FILES) continue;
					try {
						const file = await this.workspace.readText(checked.path, MAX_READ_BYTES, signal);
						files.set(checked.path, file.text);
					} catch (error) {
						if (signal.aborted) throw signal.reason ?? error;
						files.set(checked.path, null);
					}
				}
				const content = files.get(checked.path);
				if (content?.includes(text)) {
					safeMatches.push({
						path: checked.path,
						line: match.line,
						text: text.slice(0, 2_000)
					});
				}
				if (safeMatches.length >= maximum) break;
			}
			return {
				mode,
				matches: safeMatches
			};
		}
		throw new GatewayError('Choose files or text search.', 'invalid_input');
	}

	async workspaceRead(
		path: string,
		signal: AbortSignal
	): Promise<{ path: string; text: string; mimeType: string; truncated: boolean }> {
		this.requirePolicy('read', 'full');
		const checked = workspacePath(path);
		if (!checked.ok) {
			throw new GatewayError(
				checked.error === 'restricted_path'
					? 'That workspace path is restricted.'
					: 'Invalid workspace path.',
				checked.error === 'restricted_path' ? 'forbidden' : 'invalid_input'
			);
		}
		try {
			return {
				path: checked.path,
				...(await this.workspace.readText(checked.path, MAX_READ_BYTES, signal))
			};
		} catch (error) {
			if (error instanceof WorkspaceAccessError) {
				if (error.code === 'not_found') {
					throw new GatewayError('Workspace file was not found.', 'not_found');
				}
				if (error.code === 'restricted' || error.code === 'not_text') {
					throw new GatewayError('That workspace file cannot be exposed.', 'forbidden');
				}
			}
			throw new GatewayError('Workspace is unavailable.', 'assistant_unavailable');
		}
	}

	private async allowedWorkspacePaths(
		paths: readonly string[],
		limit: number,
		signal: AbortSignal
	): Promise<string[]> {
		const accepted: string[] = [];
		const seen = new Set<string>();
		for (const path of paths.slice(0, MAX_SEARCH_SCAN)) {
			const checked = workspacePath(path);
			if (!checked.ok || seen.has(checked.path)) continue;
			seen.add(checked.path);
			if (await this.workspace.allows(checked.path, signal)) accepted.push(checked.path);
			if (accepted.length >= limit) break;
		}
		return accepted;
	}

	async respondInteraction(
		input: {
			interaction: string;
			decision?: 'once' | 'always' | 'reject';
			answers?: string[][];
			message?: string;
		},
		signal: AbortSignal
	): Promise<{ accepted: true; kind: 'question' | 'permission' }> {
		this.requireReady();
		const decoded = readInteractionHandle(
			input.interaction,
			this.principal,
			this.handleKey,
			this.now()
		);
		if (!decoded.ok)
			throw new GatewayError('Invalid or expired interaction handle.', 'invalid_handle');
		const session = await this.assistant.getSession(decoded.value.sessionId, signal);
		// Subagents carry no ownership of their own; it stays with the session
		// that started them.
		let owner = session;
		while (!hasGuardianOwnership(owner.metadata, owner.id, this.principal, this.handleKey)) {
			if (!owner.parentId)
				throw new GatewayError('Invalid or expired interaction handle.', 'invalid_handle');
			owner = await this.assistant.getSession(owner.parentId, signal);
		}
		await this.assistant.setSessionMetadata(
			owner.id,
			{
				...(owner.metadata ?? {}),
				fholdGuardianKnowledge: this.policy === 'full'
			},
			signal
		);
		if (decoded.value.interaction === 'question') {
			const pending = await this.assistant.pendingQuestions(session.id, signal);
			const question = pending.find((item) => item.id === decoded.value.requestId);
			if (!question) {
				throw new GatewayError('Interaction is no longer pending.', 'not_found');
			}
			if (input.decision === 'reject') {
				await this.assistant.rejectQuestion(session.id, decoded.value.requestId, signal);
				return { accepted: true, kind: 'question' };
			}
			if (!input.answers?.length || input.answers.some((answer) => !answer.length)) {
				throw new GatewayError('answers are required for a question interaction.', 'invalid_input');
			}
			if (input.answers.length !== question.questions.length) {
				throw new GatewayError(
					'provide one answer array for each pending question.',
					'invalid_input'
				);
			}
			const answerText = input.answers.flat().join('\n');
			if (answerText.length > MAX_MESSAGE_LENGTH) {
				throw new GatewayError('answers are too long.', 'invalid_input');
			}
			await this.screen(answerText);
			await this.assistant.answerQuestion(
				session.id,
				decoded.value.requestId,
				input.answers,
				signal
			);
			return { accepted: true, kind: 'question' };
		}

		const decision = input.decision;
		if (!decision)
			throw new GatewayError('decision is required for a permission interaction.', 'invalid_input');
		if (decision !== 'reject') this.requirePolicy('full');
		if (input.message) await this.screen(input.message.slice(0, MAX_MESSAGE_LENGTH));
		const pending = await this.assistant.pendingPermissions(session.id, signal);
		if (!pending.some((item) => item.id === decoded.value.requestId)) {
			throw new GatewayError('Interaction is no longer pending.', 'not_found');
		}
		await this.assistant.answerPermission(
			session.id,
			decoded.value.requestId,
			decision,
			input.message?.slice(0, 1_000),
			signal
		);
		return { accepted: true, kind: 'permission' };
	}
}
