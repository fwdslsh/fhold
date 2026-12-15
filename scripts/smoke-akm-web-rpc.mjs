// Run with Node inside an opted-in disposable Assistant after it becomes healthy.
// Only owner reads. Exercise the published catalog and the actual OpenCode transport.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OpenCode } from '@opencode/client';
import { apiVersion, catalog, resolveOperation } from 'akm-web/catalog';

assert.equal(apiVersion, 1);

const read = (path) => readFileSync(path, 'utf8').trim();
const password =
	process.env.OPENCODE_SERVER_PASSWORD || read(process.env.OPENCODE_SERVER_PASSWORD_FILE);
const credential = read(process.env.FH_AKM_WEB_SECRET_FILE || '/run/secrets/akm_web_secret');
const wrongCredential = (credential[0] === '0' ? '1' : '0').repeat(credential.length);
const baseUrl = `http://127.0.0.1:${process.env.OPENCODE_PORT || 4096}`;
const headers = {
	Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
};
const methods = Object.fromEntries(Object.keys(catalog).map((name) => [name, {}]));
const client = OpenCode.make({ baseUrl, headers });
const rpc = client.rpc({ id: 'fhold.akm.web.v1', methods, events: {} });
const options = { location: { directory: '/work' }, signal: AbortSignal.timeout(15000) };

for (const path of ['/api/desktop', '/api/bundles']) {
	const { name, params } = resolveOperation(path, { method: 'GET' });
	assert.equal(catalog[name].kind, 'read');
	await assert.rejects(
		rpc[name]({ credential: wrongCredential, params }, options),
		(error) => error.type === 'denied'
	);
	const result = await rpc[name]({ credential, params }, options);
	assert.equal(result.ok, true, `${name} failed`);
}
console.log(`AKM Web v${apiVersion} owner reads passed using OpenCode RPC`);
