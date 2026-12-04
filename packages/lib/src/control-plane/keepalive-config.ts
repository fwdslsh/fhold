import { asRecord, hasOnlyKeys } from './foundation.js';

export const KEEPALIVE_MODES = ['off', 'confirmed', 'aggressive', 'always'] as const;
export type KeepaliveSettings = {
	mode?: (typeof KEEPALIVE_MODES)[number];
	url?: string;
	auth?: 'none' | 'opencode';
};
export const KEEPALIVE_FIELDS = {
	FH_KEEPALIVE_MODE: 'mode',
	FH_KEEPALIVE_URL: 'url',
	FH_KEEPALIVE_AUTH: 'auth'
} as const;

/** Deployment preferences only. The image owns observation and credential resolution. */
export function parseKeepaliveSettings(value: unknown): KeepaliveSettings | undefined {
	if (value === undefined) return undefined;
	const input = asRecord(value);
	if (!input || !hasOnlyKeys(input, ['mode', 'url', 'auth'])) throw Error('Invalid keep-alive settings.');
	if (input.mode !== undefined && !KEEPALIVE_MODES.some(mode => mode === input.mode))
		throw Error('Choose off, confirmed, aggressive or always for keep-alive.');
	if (input.auth !== undefined && input.auth !== 'none' && input.auth !== 'opencode')
		throw Error('Choose none or opencode for keep-alive authentication.');
	if (input.url !== undefined) {
		if (typeof input.url !== 'string' || /[\0\r\n]/.test(input.url)) throw Error('Provide a valid heartbeat URL.');
		if (input.url) {
			let url: URL;
			try { url = new URL(input.url); } catch { throw Error('Heartbeat URL must be an absolute HTTP(S) URL.'); }
			if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
				throw Error('Heartbeat URL must use HTTP(S), without inline credentials or a fragment.');
		}
	}
	return { ...input } as KeepaliveSettings;
}

export function keepaliveEnvironment(settings?: KeepaliveSettings): Record<string, string> {
	return Object.fromEntries(Object.entries(KEEPALIVE_FIELDS).flatMap(([env, key]) =>
		settings?.[key] === undefined ? [] : [[env, settings[key]!]]));
}
