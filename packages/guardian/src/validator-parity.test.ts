import { describe, expect, it } from 'bun:test';

// Guardian's and Portal's images do not ship packages/lib, so each keeps its own
// copies of these validators. This test keeps the copies in agreement.
import { asRecord as libAsRecord } from '../../lib/src/control-plane/foundation.js';
import {
	parseOAuthConfig,
	parseOAuthIdentityMap
} from '../../lib/src/control-plane/oauth-store.js';
import { isCredentialUsername as libIsCredentialUsername } from '../../lib/src/control-plane/stack-config.js';
import {
	asRecord as portalAsRecord,
	validUsername as portalIsCredentialUsername
} from '../../portal/src/credential-registry.js';
import { isCredentialUsername } from './credentials.js';
import { asRecord } from './http-util.js';
import { parseGuardianOAuthConfig, parseGuardianOAuthIdentityMap } from './oauth.js';

function outcome(parse: () => unknown): { ok: true; value: unknown } | { ok: false } {
	try {
		return { ok: true, value: parse() };
	} catch {
		return { ok: false };
	}
}

const config = {
	version: 1,
	enabled: true,
	resource: 'https://agent.example/mcp',
	issuer: 'https://identity.example/',
	jwksUrl: 'https://identity.example/jwks.json',
	audience: 'https://agent.example/mcp',
	scopes: ['fhold'],
	algorithms: ['RS256']
};
const configs: unknown[] = [
	config,
	{ version: 1, enabled: false },
	{ version: 1, enabled: false, issuer: 'https://identity.example/' },
	{ version: 2, enabled: false },
	{ version: 1 },
	{ ...config, extra: true },
	{ ...config, issuer: 'http://identity.example/' },
	{ ...config, jwksUrl: 'https://user:secret@identity.example/jwks.json' },
	{ ...config, resource: 'https://agent.example/' },
	{ ...config, resource: 'https://agent.example/mcp?x=1' },
	{ ...config, audience: '' },
	{ ...config, audience: 'a\u0001b' },
	{ ...config, audience: 'a'.repeat(513) },
	{ ...config, scopes: [] },
	{ ...config, scopes: ['fhold', 'fhold'] },
	{ ...config, scopes: ['bad scope'] },
	{ ...config, scopes: Array.from({ length: 17 }, (_, index) => `s${index}`) },
	{ ...config, algorithms: ['HS256'] },
	{ ...config, algorithms: ['ES256', 'EdDSA', 'PS256'] },
	null,
	[],
	'config'
];

const identity = (issuer: string, subject: string, username: string) => ({
	issuer,
	subject,
	username
});
const identityMaps: unknown[] = [
	{
		version: 1,
		identities: [
			identity('https://z.example/', 'b', 'owner'),
			identity('https://a.example/', 'z', 'reader'),
			identity('https://a.example/', 'a', 'owner')
		]
	},
	{ version: 1, identities: [] },
	{ version: 2, identities: [] },
	{ version: 1, identities: [], extra: true },
	{ version: 1, identities: {} },
	{
		version: 1,
		identities: [identity('https://a.example/', 'a', 'owner'), identity('https://a.example/', 'a', 'other')]
	},
	{ version: 1, identities: [identity('https://a.example/', 'a', 'constructor')] },
	{ version: 1, identities: [identity('https://a.example/', 'a', 'prototype')] },
	{ version: 1, identities: [identity('https://a.example/', 'a', 'Owner')] },
	{ version: 1, identities: [identity('https://a.example/', '', 'owner')] },
	{ version: 1, identities: [identity('http://a.example/', 'a', 'owner')] },
	{ version: 1, identities: [{ ...identity('https://a.example/', 'a', 'owner'), extra: 1 }] },
	{ version: 1, identities: [null] },
	null
];

const usernames: unknown[] = [
	'owner',
	'a',
	'a.b-c_d9',
	'a'.repeat(64),
	'a'.repeat(65),
	'1owner',
	'Owner',
	'own er',
	'_owner',
	'constructor',
	'prototype',
	'',
	42,
	null
];

const records: unknown[] = [{}, { a: 1 }, Object.create(null), [], null, undefined, 'x', 1, true];

describe('Guardian and lib validator parity', () => {
	it('parses OAuth configs identically', () => {
		for (const value of configs) {
			// Guardian represents a disabled config as null.
			const guardian = outcome(
				() => parseGuardianOAuthConfig(value) ?? { version: 1, enabled: false }
			);
			expect({ value, result: guardian }).toEqual({
				value,
				result: outcome(() => parseOAuthConfig(value))
			});
		}
	});

	it('parses OAuth identity maps identically', () => {
		for (const value of identityMaps) {
			expect({ value, result: outcome(() => parseGuardianOAuthIdentityMap(value)) }).toEqual({
				value,
				result: outcome(() => parseOAuthIdentityMap(value))
			});
		}
	});

	it('accepts the same credential usernames', () => {
		for (const value of usernames) {
			expect({ value, accepted: isCredentialUsername(value) }).toEqual({
				value,
				accepted: libIsCredentialUsername(value)
			});
			expect({ value, accepted: portalIsCredentialUsername(value) }).toEqual({
				value,
				accepted: libIsCredentialUsername(value)
			});
		}
	});

	it('recognizes the same records', () => {
		for (const value of records) {
			expect({ value, record: asRecord(value) ?? undefined }).toEqual({
				value,
				record: libAsRecord(value)
			});
			expect({ value, record: portalAsRecord(value) ?? undefined }).toEqual({
				value,
				record: libAsRecord(value)
			});
		}
	});
});
