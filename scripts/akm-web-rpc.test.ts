import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin, { registerWebOperations } from '../plugins/fhold/akm-web.js';
import { activityObservation, coverage } from '../plugins/fhold/scripts/activity.mjs';

const credential = 'synthetic-akm-web-test-credential-01';
const keys = [
	'FH_RUNTIME_DIR',
	'FH_AKM_WEB_RPC_ENABLED',
	'FH_AKM_WEB_SECRET_FILE',
	'OPENCODE_SERVER_PASSWORD'
];
const original = new Map(keys.map((key) => [key, process.env[key]]));
let root: string;
let file: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'fhold-rpc-'));
	file = join(root, 'secret');
	process.env.FH_RUNTIME_DIR = root;
	process.env.FH_AKM_WEB_SECRET_FILE = file;
	process.env.OPENCODE_SERVER_PASSWORD = 'synthetic-opencode-test-password-01';
	delete process.env.FH_AKM_WEB_RPC_ENABLED;
	writeFileSync(file, credential, { mode: 0o600 });
	writeFileSync(join(root, 'assistant.pid'), `${process.pid}\n`);
	coverage('opencode', true, root);
});
afterEach(() => {
	for (const [key, value] of original) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

const idle = () => activityObservation(root, []).activity;
const payload = { credential, params: { ref: 'knowledge/example' } };
const call = {
	signal: new AbortController().signal,
	error: (type: string, message: string) => ({ type, message })
};
const read = { kind: 'read', run: async () => ({ ok: true, data: 'ready' }) };
async function register(operations: object) {
	const dispose = mock(async () => {});
	const rpc = { register: mock(async (_definition, _handlers) => ({ dispose })) };
	const close = await registerWebOperations(rpc, { apiVersion: 1, operations }, file);
	const [[definition, handlers]] = rpc.register.mock.calls;
	return { definition, handlers, dispose, close };
}

test('off by default, never registers on another location and isolates optional failures', async () => {
	const rpc = { register: mock(() => {}) };
	const setup = (directory: string) => plugin.setup({ rpc, location: { directory } });
	await setup(process.cwd());
	process.env.FH_AKM_WEB_RPC_ENABLED = '1';
	await setup(join(root, 'other'));
	await plugin.setup({ rpc, location: { directory: process.cwd(), workspaceID: 'another' } });
	expect(() => readFileSync(join(root, 'degraded-akm-web-rpc'))).toThrow();
	process.env.FH_AKM_WEB_RPC_ENABLED = 'invalid';
	await setup(process.cwd());
	expect(readFileSync(join(root, 'degraded-akm-web-rpc'), 'utf8')).toContain(
		'AKM Web RPC unavailable'
	);
	expect(rpc.register).not.toHaveBeenCalled();
});

test('the pinned Web package registers every browser operation in the primary workspace', async () => {
	process.env.FH_AKM_WEB_RPC_ENABLED = '1';
	const { catalog, apiVersion } = await import(
		Bun.resolveSync('akm-web/catalog', join(import.meta.dir, '../containers/assistant/tools'))
	);
	const dispose = mock(async () => {});
	const rpc = { register: mock(async (_definition, _handlers) => ({ dispose })) };
	const close = await plugin.setup({ rpc, location: { directory: process.cwd() } });
	expect(rpc.register).toHaveBeenCalledTimes(1);
	const [[definition, handlers]] = rpc.register.mock.calls;
	expect(definition.id).toBe(`fhold.akm.web.v${apiVersion}`);
	expect(Object.keys(handlers).sort()).toEqual(Object.keys(catalog).sort());
	expect(catalog.postDesktopFileSave.kind).toBe('write');
	expect(catalog.getDesktopFile.kind).toBe('read');
	await close();
	expect(dispose).toHaveBeenCalledTimes(1);
});

test('a secondary OpenCode process cannot report or clear managed RPC health', async () => {
	process.env.FH_AKM_WEB_RPC_ENABLED = '1';
	const warning = join(root, 'degraded-akm-web-rpc');
	const rpc = { register: mock(async () => ({ dispose: async () => {} })) };
	const setup = () => plugin.setup({ rpc, location: { directory: process.cwd() } });
	const close = await setup();
	expect(rpc.register).toHaveBeenCalledTimes(1);

	// A direct OpenCode launch shares boot settings and runtime files, but only
	// the entrypoint exports the resolved password into its managed server.
	writeFileSync(join(root, 'assistant.pid'), `${process.pid + 1}\n`);
	delete process.env.OPENCODE_SERVER_PASSWORD;
	await setup();
	expect(() => readFileSync(warning)).toThrow();
	expect(rpc.register).toHaveBeenCalledTimes(1);

	writeFileSync(warning, 'Managed registration failed');
	process.env.OPENCODE_SERVER_PASSWORD = 'synthetic-opencode-test-password-01';
	await setup();
	expect(readFileSync(warning, 'utf8')).toBe('Managed registration failed');
	expect(rpc.register).toHaveBeenCalledTimes(1);
	await close();
});

test('rejects incompatible, empty and unsafe catalogs before publishing any methods', async () => {
	const rpc = { register: mock(() => {}) };
	for (const catalog of [
		{ apiVersion: 2, operations: { status: read } },
		{ apiVersion: 1, operations: {} },
		...['events', 'then', 'constructor', 'toString', 'a/b', '__proto__'].map((name) => ({
			apiVersion: 1,
			operations: { status: read, [name]: read }
		})),
		{ apiVersion: 1, operations: { status: read, unknown: { kind: 'other', run: read.run } } },
		{ apiVersion: 1, operations: { status: read, unknown: { kind: 'read' } } }
	])
		await expect(registerWebOperations(rpc, catalog, file)).rejects.toThrow();
	expect(rpc.register).not.toHaveBeenCalled();
});

test('requires a separate valid web secret at startup and on every call', async () => {
	const run = mock(read.run);
	const { handlers } = await register({ overview: { ...read, run } });
	const next = 'synthetic-akm-web-test-credential-02';
	writeFileSync(file, next);
	expect(await handlers.overview(payload, call)).toMatchObject({ type: 'denied' });
	expect(run).not.toHaveBeenCalled();
	expect(await handlers.overview({ ...payload, credential: next }, call)).toEqual({
		ok: true,
		data: 'ready'
	});
	for (const invalid of ['short', 'with spaces'.repeat(5), process.env.OPENCODE_SERVER_PASSWORD]) {
		writeFileSync(file, invalid);
		await expect(register({ overview: read })).rejects.toThrow();
	}
	writeFileSync(file, next);
	delete process.env.OPENCODE_SERVER_PASSWORD;
	await expect(register({ overview: read })).rejects.toThrow();
	process.env.OPENCODE_SERVER_PASSWORD = 'restored-password';
	rmSync(file);
	expect(await handlers.overview(payload, call)).toMatchObject({ type: 'unavailable' });
	expect(run).toHaveBeenCalledTimes(1);
});

test('adds new operations by declaration, forwards only parameters and signal, never counts polling as work', async () => {
	const run = mock(async () => ({ ok: true, data: idle() }));
	const { definition, handlers } = await register({ activity: read, newView: { ...read, run } });
	expect(definition.id).toBe('fhold.akm.web.v1');
	expect(Object.keys(definition.methods)).toEqual(['activity', 'newView']);
	expect(Object.keys(handlers)).toEqual(Object.keys(definition.methods));
	expect(await handlers.newView(payload, call)).toEqual({ ok: true, data: 'idle' });
	expect(run).toHaveBeenCalledWith(payload.params, { signal: call.signal });
});

test('returns safe AKM conflicts, redacts exceptions and always clears the write marker', async () => {
	const conflict = { ok: false, code: 'CONFLICT', status: 409, error: 'Reload' };
	const { handlers } = await register({
		save: { kind: 'write', run: async () => conflict },
		broken: {
			kind: 'write',
			run: () => {
				throw Error(credential);
			}
		}
	});
	expect(await handlers.save(payload, call)).toEqual(conflict);
	expect(await handlers.broken(payload, call)).toEqual({
		type: 'unavailable',
		message: 'AKM Web operation unavailable'
	});
	expect(idle()).toBe('idle');
});

test('drains concurrent writes while blocking new or already cancelled work', async () => {
	const started = Promise.withResolvers<void>();
	const first = Promise.withResolvers<unknown>();
	const last = Promise.withResolvers<unknown>();
	const pending = [first, last];
	const run = mock(() => {
		const task = pending.shift();
		if (!pending.length) started.resolve();
		return task?.promise;
	});
	const { handlers, close, dispose } = await register({ save: { kind: 'write', run } });
	await handlers.save(payload, { ...call, signal: AbortSignal.abort() });
	expect(run).not.toHaveBeenCalled();
	const work = [handlers.save(payload, call), handlers.save(payload, call)];
	await started.promise;
	let drained = false;
	const closing = close().then(() => {
		drained = true;
	});
	expect(dispose).toHaveBeenCalledTimes(1);
	expect(idle()).toBe('busy');
	first.resolve({ ok: true, data: null });
	await Promise.race(work);
	expect(await handlers.save(payload, call)).toMatchObject({ type: 'unavailable' });
	expect(run).toHaveBeenCalledTimes(2);
	expect(drained).toBe(false);
	expect(idle()).toBe('busy');
	last.resolve({ ok: true, data: null });
	await Promise.all([...work, closing]);
	expect(drained).toBe(true);
	expect(idle()).toBe('idle');
});
