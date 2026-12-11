import { readCredentialKey } from './credential-store.js';
import { assistantEndpoint, localOpencodePassword } from './opencode.js';
import { readStackConfig } from './stack-config.js';
import { requireInstall } from './state.js';
import { isCredentialUsername } from './stack-config.js';
import { dialAddress, stateSecretFile } from './foundation.js';
import { FH_BRIDGE_VERSION } from './release.js';

export type ConnectionDetails = {
	type: 'opencode' | 'mcp' | 'claude';
	url: string;
	username?: string;
	passwordFile?: string;
	password?: string;
	credential?: string;
	credentialKeyFile?: string;
	credentialKey?: string;
	extension?: string;
	sessionBound?: true;
	note: string;
};

export type ConnectionDetailOptions = {
	credential?: string;
	showCredentialKey?: boolean;
	showAssistantPassword?: boolean;
};

function guardianEndpoint(bindAddress: string, port: number): string {
	const address = dialAddress(bindAddress);
	return `http://${address.includes(':') ? `[${address}]` : address}:${port}/mcp`;
}

export function connectionDetails(
	homeDir: string,
	type: ConnectionDetails['type'],
	options: ConnectionDetailOptions = {}
): ConnectionDetails {
	requireInstall(homeDir);
	const result = readStackConfig(homeDir);
	if (!result.ok) throw new Error(result.error);
	if (type === 'opencode') {
		return {
			type,
			url: assistantEndpoint(homeDir),
			username: 'opencode',
			passwordFile: stateSecretFile(homeDir, 'fhold_opencode_password'),
			...(options.showAssistantPassword ? { password: localOpencodePassword(homeDir) } : {}),
			note: 'Trusted native access bypasses Guardian and should remain on loopback or a trusted private network.'
		};
	}
	const username = options.credential ?? 'owner';
	if (!isCredentialUsername(username) || !Object.hasOwn(result.config.credentials, username)) {
		throw new Error(`Unknown credential: ${username}`);
	}
	const common = {
		url: guardianEndpoint(result.config.gateway.bindAddress, result.config.gateway.port),
		credential: username,
		credentialKeyFile: `${homeDir}/state/credentials/${username}/key`,
		...(options.showCredentialKey ? { credentialKey: readCredentialKey(homeDir, username) } : {})
	};
	if (type === 'claude') {
		return {
			type,
			...common,
			extension: `https://github.com/fwdslsh/fhold/releases/download/${FH_BRIDGE_VERSION}/fhold-claude-desktop-${FH_BRIDGE_VERSION}.mcpb`,
			note: `Download fhold-claude-desktop-${FH_BRIDGE_VERSION}.mcpb from the matching GitHub release and install it in Claude Desktop. Enable Guardian, then enter this loopback URL and credential key.`
		};
	}
	return {
		type: 'mcp',
		...common,
		note: 'Use Streamable HTTP MCP and send the credential as Authorization: Bearer <key>.'
	};
}
