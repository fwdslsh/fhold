import { Task, type TaskPushNotificationConfig } from '@a2a-js/sdk';
import {
	PushNotificationNotSupportedError,
	RequestMalformedError,
	TaskNotFoundError,
	UnsupportedOperationError
} from '@a2a-js/sdk/errors';
import type { A2ARequestHandler } from '@a2a-js/sdk/server';
import { setTimeout as pause } from 'node:timers/promises';
import type { A2aTask } from './gateway-service.js';
import { createLogger } from './logger.js';

const logger = createLogger('guardian');

export type PushOptions = {
	url: string;
	active: () => boolean;
	post?: typeof fetch;
};

export function pushTargets(raw: string): Map<string, string> {
	const targets = new Map<string, string>();
	const parsed = JSON.parse(raw);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
	for (const [name, url] of Object.entries(parsed)) {
		if (!name || typeof url !== 'string') throw new Error();
		const target = new URL(url);
		if (
			target.protocol !== 'https:' ||
			target.username ||
			target.password ||
			target.search ||
			target.hash ||
			/[?#\s]/.test(url)
		)
			throw new Error();
		targets.set(name, target.href);
	}
	return targets;
}

type PushMethods = Pick<
	A2ARequestHandler,
	| 'createTaskPushNotificationConfig'
	| 'listTaskPushNotificationConfigs'
	| 'getTaskPushNotificationConfig'
	| 'deleteTaskPushNotificationConfig'
>;

// One transient listener per task, scoped to the authenticated handler. No
// new task store: the native task and policy remain authoritative on every read.
export function createPushHandler(
	options: PushOptions | undefined,
	read: (id: string, signal: AbortSignal) => Promise<A2aTask>,
	output: (task: A2aTask) => Task
) {
	const listeners = new Map<
		string,
		{ config: TaskPushNotificationConfig; stop: AbortController }
	>();
	const pending = new Set<string>();

	function check(tenant: string) {
		if (!options?.active()) throw new PushNotificationNotSupportedError();
		if (tenant) throw new UnsupportedOperationError();
	}

	async function watch(task: A2aTask, config: TaskPushNotificationConfig, stop: AbortController) {
		const { signal } = stop;
		let last = '';
		try {
			while (!signal.aborted && options?.active()) {
				const state = task.queued ? 'queued' : task.result.status;
				const snapshot = output(task);
				const change =
					state === 'input_required' ? (snapshot.status?.message?.messageId ?? state) : state;
				if (change !== last) {
					const headers = new Headers({ 'content-type': 'application/json', 'a2a-version': '1.0' });
					if (config.token) headers.set('X-A2A-Notification-Token', config.token);
					if (config.authentication)
						headers.set('authorization', 'Bearer ' + config.authentication.credentials);
					try {
						const response = await (options.post ?? fetch)(options.url, {
							method: 'POST',
							headers,
							redirect: 'error',
							signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
							body: JSON.stringify({ task: Task.toJSON(snapshot) })
						});
						await response.body?.cancel();
						if (!response.ok) throw new Error();
					} catch {
						if (!signal.aborted) logger.warn('a2a_push_delivery_failed');
					}
					last = change;
				}
				if (task.canceled || state === 'completed' || state === 'failed') break;
				await pause(state === 'input_required' ? 3000 : 1000, undefined, { signal });
				task = await read(task.id, signal);
			}
		} catch {
			if (!signal.aborted) logger.warn('a2a_push_observation_stopped');
		} finally {
			if (listeners.get(task.id)?.stop === stop) listeners.delete(task.id);
		}
	}

	async function withConfig(
		config: TaskPushNotificationConfig | undefined,
		id: string | undefined,
		submit: () => Promise<A2aTask>
	) {
		if (!config) return submit();
		check(config.tenant);
		if (
			config.url !== options?.url ||
			(config.taskId && config.taskId !== id) ||
			config.token.length > 512 ||
			/[^!-~]/.test(config.token) ||
			(config.authentication &&
				(config.authentication.scheme.toLowerCase() !== 'bearer' ||
					!/^[-a-zA-Z0-9._~+/=]{1,4096}$/.test(config.authentication.credentials)))
		) {
			throw new RequestMalformedError(
				'Expected the registered HTTPS callback, matching task and optional token or Bearer authentication.'
			);
		}
		if (listeners.size + pending.size >= 16)
			throw new UnsupportedOperationError('Too many active callbacks.');
		const reservation = id || crypto.randomUUID();
		if (listeners.has(reservation) || pending.has(reservation))
			throw new UnsupportedOperationError('Delete the current callback before replacing it.');
		pending.add(reservation);
		try {
			const task = await submit();
			if (listeners.has(task.id))
				throw new UnsupportedOperationError('Task already has a callback.');
			const stop = new AbortController();
			const saved = { ...config, taskId: task.id, id: crypto.randomUUID() };
			listeners.set(task.id, { config: { ...saved, token: '', authentication: undefined }, stop });
			void watch(task, saved, stop);
			return task;
		} finally {
			pending.delete(reservation);
		}
	}

	function methods(get: (id: string) => Promise<A2aTask>): PushMethods {
		async function lookup(params: { tenant: string; taskId: string; id: string }) {
			check(params.tenant);
			await get(params.taskId);
			const listener = listeners.get(params.taskId);
			if (!listener || listener.config.id !== params.id)
				throw new TaskNotFoundError('Callback not found.');
			return listener;
		}
		return {
			async createTaskPushNotificationConfig(config) {
				await withConfig(config, config.taskId, async () => {
					const task = await get(config.taskId);
					if (task.canceled || ['completed', 'failed'].includes(task.result.status))
						throw new UnsupportedOperationError('Task already finished.');
					return task;
				});
				const listener = listeners.get(config.taskId);
				if (!listener) throw new TaskNotFoundError('Callback no longer active.');
				return listener.config;
			},
			async getTaskPushNotificationConfig(params) {
				return (await lookup(params)).config;
			},
			async listTaskPushNotificationConfigs(params) {
				check(params.tenant);
				if (params.pageToken || params.pageSize < 0)
					throw new RequestMalformedError('Invalid page.');
				await get(params.taskId);
				const listener = listeners.get(params.taskId);
				return { configs: listener ? [listener.config] : [], nextPageToken: '' };
			},
			async deleteTaskPushNotificationConfig(params) {
				const listener = await lookup(params);
				listeners.delete(params.taskId);
				listener.stop.abort();
			}
		};
	}

	return { withConfig, methods };
}
