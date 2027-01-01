import { Plugin } from '@opencode/plugin';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { activity, report } from './scripts/activity.mjs';

// One native method per published operation. No URL, module or workspace
// selector comes from the caller. AKM owns parameter and result semantics.
const method = {
	input: {
		type: 'object',
		properties: {
			credential: { type: 'string', minLength: 32, maxLength: 4096 },
			params: { type: 'object', additionalProperties: true }
		},
		required: ['credential', 'params'],
		additionalProperties: false
	},
	output: {
		type: 'object',
		properties: { ok: { type: 'boolean' } },
		required: ['ok'],
		additionalProperties: true
	},
	errors: { denied: { type: 'null' }, unavailable: { type: 'null' } }
};

async function credential(file) {
	// The image entrypoint exports the resolved password for either password source.
	const password = process.env.OPENCODE_SERVER_PASSWORD;
	const secret = (await readFile(file, 'utf8')).trim();
	if (!/^[\x21-\x7e]{32,4096}$/.test(secret) || !password || secret === password)
		throw Error('Invalid AKM Web credential');
	return Buffer.from(secret);
}

function checkedOperations({ apiVersion, operations }) {
	if (apiVersion !== 1 || !operations || !Object.keys(operations).length)
		throw Error('Expected AKM Web operations v1');
	const entries = Object.entries(operations);
	for (const [name, operation] of entries) {
		if (
			!/^[a-z][a-zA-Z0-9]*$/.test(name) ||
			name in Object.prototype ||
			name === 'events' ||
			name === 'then' ||
			!['read', 'write'].includes(operation?.kind) ||
			typeof operation.run !== 'function'
		)
			throw Error('Invalid AKM Web operation');
	}
	return entries;
}

// Every write owns a marker. A second write can finish first, and cancelling
// the client request doesn't mean AKM has finished the underlying operation.
async function trackedWrite(operation, params, signal) {
	const token = randomUUID();
	const mark = (active) => report(() => activity('opencode', 'akm-web', token, active));
	mark(true);
	try {
		return await operation.run(params, { signal });
	} finally {
		mark(false);
	}
}

export async function registerWebOperations(rpc, catalog, file) {
	const entries = checkedOperations(catalog);
	await credential(file);
	const methods = {};
	const handlers = {};
	const writes = new Set();
	let closing = false;
	for (const [name, operation] of entries) {
		methods[name] = method;
		handlers[name] = async ({ credential: supplied, params }, call) => {
			try {
				// Check the mounted credential on each call, including after rotation.
				const expected = await credential(file);
				const received = Buffer.from(supplied);
				if (received.length !== expected.length || !timingSafeEqual(received, expected))
					return call.error('denied', 'AKM Web access denied', null);
				if (closing || call.signal.aborted) throw Error('Closed');
				if (operation.kind === 'read') return await operation.run(params, { signal: call.signal });
				const write = trackedWrite(operation, params, call.signal);
				writes.add(write);
				return await write.finally(() => writes.delete(write));
			} catch {
				// AKM returns expected errors as safe results. Never leak exceptions,
				// credentials or filesystem paths through the native RPC error channel.
				return call.error('unavailable', 'AKM Web operation unavailable', null);
			}
		};
	}
	const registration = await rpc.register(
		{ id: 'fhold.akm.web.v1', methods, events: {} },
		handlers
	);
	return async () => {
		closing = true;
		try {
			await registration.dispose();
		} finally {
			await Promise.allSettled(writes);
		}
	};
}

export default Plugin.define({
	id: 'fhold.akm.web',
	async setup(context) {
		// OpenCode loads plugins per location, including in its CLI subprocesses.
		// The entrypoint's managed server alone owns this RPC and its health.
		const enabled = process.env.FH_AKM_WEB_RPC_ENABLED ?? '0';
		if (
			enabled === '0' ||
			context.location.directory !== process.cwd() ||
			context.location.workspaceID
		)
			return;
		const runtime = process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime';
		const owner = await readFile(join(runtime, 'assistant.pid'), 'utf8').catch(() => '');
		if (owner.trim() !== String(process.pid)) return;
		const warning = join(runtime, 'degraded-akm-web-rpc');
		try {
			if (enabled !== '1') throw Error('Invalid configuration');
			const cleanup = await registerWebOperations(
				context.rpc,
				await import('akm-web/operations'),
				process.env.FH_AKM_WEB_SECRET_FILE || '/run/secrets/akm_web_secret'
			);
			await rm(warning, { force: true }).catch(() => {});
			return cleanup;
		} catch {
			const message =
				'AKM Web RPC unavailable. Check FH_AKM_WEB_RPC_ENABLED, the secret file and akm-web/operations v1.';
			console.error(`fhold: ${message}`);
			await writeFile(warning, message, { mode: 0o600 }).catch(() => {});
		}
	}
});
