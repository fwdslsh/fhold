import type { RemoteProgress } from '@fhold/lib';
import qrcode from 'qrcode-generator';

type NativeConnection = NonNullable<RemoteProgress['connection']>;
export type AdminRemoteProgress = Omit<RemoteProgress, 'connection'> & {
	connection?:
		| Exclude<NativeConnection, { kind: 'codex-code' }>
		| { kind: 'codex-code'; code?: string; qr?: string[]; expiresAt: number };
};

/** The full native credential stays in the main process. The renderer gets only the QR image data. */
export function adminRemoteProgress(progress: RemoteProgress): AdminRemoteProgress {
	const { connection, ...rest } = progress;
	if (connection?.kind !== 'codex-code') return progress;
	const { pairingCode, code, expiresAt } = connection;
	if (expiresAt <= Date.now() / 1000)
		return { ...rest, connection: { kind: 'unavailable' } };
	let qr: string[] | undefined;
	if (pairingCode) {
		// Desktop-compatible link. URLSearchParams preserves the opaque native token.
		// See https://github.com/openai/codex/issues/31183
		const url = new URL('https://chatgpt.com/codex/pair');
		url.searchParams.set('pairing_code', pairingCode);
		const matrix = qrcode(0, 'M');
		matrix.addData(url.href);
		matrix.make();
		const size = matrix.getModuleCount();
		qr = Array.from({ length: size }, (_, row) =>
			Array.from({ length: size }, (_, column) => matrix.isDark(row, column) ? '1' : '0').join('')
		);
	}
	return { ...rest, connection: { kind: 'codex-code', code, qr, expiresAt } };
}
