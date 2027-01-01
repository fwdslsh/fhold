import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isIP } from 'node:net';
import { sshArgs } from '../control-plane/ssh-native.js';
import { sshHelperCommand, type SshHelperResolver } from '../control-plane/ssh-helper.js';
import {
	hostingFailure,
	runHostingProcess,
	type HostingProcess
} from '../control-plane/process.js';
import { packTransfer, unpackTransfer, preserveTransferMetadata } from './transfer.js';
import { INSTANCE_BACKUP_MANIFEST } from '../control-plane/instance-backup.js';
import type { HostingConnection } from '../hosting/types.js';
import type {
	InstanceManagement,
	ManagedSnapshot,
	ManagementOperation,
	ManagementOperationMap
} from './types.js';
import type { RequestContext } from './contracts.js';
import { availablePort, SshTunnel } from './tunnel.js';

export type ManagementRequest = {
	id: number;
	homeDir: string;
	setupName?: string;
	operation: ManagementOperation;
	input?: unknown;
	context?: { confirmed?: boolean };
};
export type ManagementResponse =
	| { id: number; ok: true; value: unknown }
	| { id: number; ok: false; error: string }
	| { event: 'open-url'; url: string };

/** One native SSH stdin/stdout session; no remote daemon or listening management port. */
export class SshInstanceManagement implements InstanceManagement {
	private child?: ChildProcessWithoutNullStreams;
	private pending = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
	>();
	private serial = 0;
	private nativeSetup = false;
	private closing = false;
	private imports = new Map<string, { root: string; source: string }>();
	private tunnel?: SshTunnel;
	private knowledgeTunnel?: SshTunnel;
	private fhoneTunnel?: SshTunnel;
	private fhonePort?: number;
	private knowledgePort?: Promise<number>;
	constructor(
		readonly connection: Extract<HostingConnection, { kind: 'ssh-docker' }>,
		readonly homeDir: string,
		private options: {
			setupName?: string;
			openUrl?: (url: string) => void;
			spawn?: typeof spawn;
			run?: HostingProcess;
			helper?: SshHelperResolver;
		} = {}
	) {}
	private connecting?: Promise<void>;
	private async connect(): Promise<void> {
		if (this.connecting) return this.connecting;
		this.connecting = this.openTransport();
		try {
			await this.connecting;
		} finally {
			this.connecting = undefined;
		}
	}
	private async openTransport(): Promise<void> {
		if (this.closing) throw Error('This instance connection is closed. Open the instance again.');
		if (this.child) return;
		const command = await (this.options.helper?.('session') ??
			sshHelperCommand(this.connection, 'session', this.options.run));
		if (this.closing) throw Error('This instance connection is closed. Open the instance again.');
		const native = sshArgs(this.connection);
		const child = (this.options.spawn ?? spawn)(
			'ssh',
			[
				...native.slice(0, -1),
				'-o',
				'ServerAliveInterval=30',
				'-o',
				'ServerAliveCountMax=3',
				this.connection.host,
				command
			],
			{ stdio: 'pipe' }
		);
		this.child = child;
		let stderr = '';
		child.stderr.on('data', (chunk) => {
			stderr = (stderr + String(chunk)).slice(-8192);
		});
		const lines = createInterface({ input: child.stdout });
		lines.on('line', (line) => {
			try {
				const response = JSON.parse(line) as ManagementResponse;
				if ('event' in response) {
					if (response.event === 'open-url' && typeof response.url === 'string')
						this.options.openUrl?.(response.url);
					return;
				}
				const pending = this.pending.get(response.id);
				if (!pending) return;
				this.pending.delete(response.id);
				if (response.ok) pending.resolve(response.value);
				else pending.reject(Error(response.error));
			} catch {
				this.fail(
					Error(
						'Remote management returned unexpected output. Check this tooling distribution and SSH shell startup messages.'
					)
				);
				child.stdin.end();
			}
		});
		child.stdin.on('error', () => {
			/* child completion reports the transport error */
		});
		child.on('error', (error) =>
			this.fail(Error(hostingFailure('ssh', (error as NodeJS.ErrnoException).code, '', stderr)))
		);
		child.on('close', (code) => {
			lines.close();
			if (this.child === child) this.child = undefined;
			this.fail(
				Error(
					`${hostingFailure('ssh', code, '', stderr)} If a change was submitted, check its current state before repeating it.`
				)
			);
		});
	}
	private fail(error: Error): void {
		for (const pending of this.pending.values()) pending.reject(error);
		this.pending.clear();
	}
	private async request(
		operation: ManagementOperation,
		input?: unknown,
		context: RequestContext = {}
	): Promise<unknown> {
		await this.connect();
		const id = ++this.serial;
		const request: ManagementRequest = {
			id,
			homeDir: this.homeDir,
			setupName: this.options.setupName,
			operation,
			input,
			...(context.confirmed === undefined ? {} : { context: { confirmed: context.confirmed } })
		};
		const result = await new Promise<unknown>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.child!.stdin.write(`${JSON.stringify(request)}\n`);
		});
		if (operation === 'agent.remote' && result && typeof result === 'object' && 'running' in result)
			this.nativeSetup = result.running === true;
		return result;
	}
	async rpc<N extends ManagementOperation>(
		operation: N,
		input?: ManagementOperationMap[N]['input']
	): Promise<ManagementOperationMap[N]['result']> {
		return (await this.request(operation, input)) as ManagementOperationMap[N]['result'];
	}
	private location(path: string): string {
		const at = this.connection.host.lastIndexOf('@');
		const user = at >= 0 ? this.connection.host.slice(0, at + 1) : '';
		const host = this.connection.host.slice(at + 1);
		return `${user}${isIP(host) === 6 ? `[${host}]` : host}:${path}`;
	}
	async copyFile(local: string, remote: string, upload: boolean): Promise<void> {
		const args = [
			'-q',
			'-o',
			'BatchMode=yes',
			'-o',
			'ConnectTimeout=10',
			'-o',
			'ServerAliveInterval=30',
			'-o',
			'ServerAliveCountMax=3',
			...(this.connection.port ? ['-P', String(this.connection.port)] : []),
			'--'
		];
		args.push(...(upload ? [local, this.location(remote)] : [this.location(remote), local]));
		await runHostingProcess('scp', args, { timeoutMs: 0 });
	}
	async uploadFile(local: string): Promise<string> {
		if (!lstatSync(local).isFile()) throw Error('Choose a regular input file on this computer.');
		const root = await this.rpc('transfer.create');
		const target = join(root, 'input');
		await this.copyFile(local, target, true);
		return target;
	}
	async call<N extends ManagementOperation>(
		operation: N,
		input?: ManagementOperationMap[N]['input'],
		context?: RequestContext
	): Promise<ManagementOperationMap[N]['result']>;
	async call(
		operation: ManagementOperation,
		value?: unknown,
		context?: RequestContext
	): Promise<unknown> {
		if (operation === 'snapshot') return this.snapshot();
		if (operation === 'apps.fhone.choosePort') {
			// The gateway validates its exact loopback origin on both hosts.
			return this.rpc(operation, await availablePort());
		}
		if (operation === 'apps.fhone.pair') {
			const result = await this.rpc(operation);
			const { port } = result;
			if (!Number.isInteger(port) || port < 1024 || port > 65535 || this.closing)
				throw new Error('Cannot forward this fhone port to the workstation.');
			this.fhoneTunnel ??= new SshTunnel(this.connection, this.options);
			await this.fhoneTunnel.ensure([{ bind: '127.0.0.1', port, localPort: port }]);
			this.fhonePort = port;
			return result;
		}
		if (operation === 'data.knowledgeUi') {
			this.knowledgePort ??= availablePort().catch((error) => {
				this.knowledgePort = undefined;
				throw error;
			});
			const port = await this.knowledgePort;
			const result = await this.rpc('data.knowledgeUi', { loopbackPort: port });
			if (this.closing) throw new Error('This instance connection is closed.');
			const url = new URL(result.url);
			if (result.mode === 'persistent') {
				if (
					!['http:', 'https:'].includes(url.protocol) ||
					url.username ||
					url.password ||
					url.pathname !== '/' ||
					url.search ||
					url.hash ||
					typeof result.secret !== 'string' ||
					!/^[\x21-\x7e]{32,4096}$/.test(result.secret)
				)
					throw Error('The selected Assistant returned an invalid AKM UI address.');
				return result;
			}
			if (
				result.mode !== 'session' ||
				url.protocol !== 'http:' ||
				isIP(url.hostname) !== 4 ||
				Number(url.port) !== port ||
				url.pathname !== '/' ||
				url.search ||
				url.hash ||
				!/^[a-f0-9]{64}$/.test(result.secret) ||
				url.username ||
				url.password
			)
				throw new Error('The selected Assistant returned an invalid AKM UI address.');
			this.knowledgeTunnel ??= new SshTunnel(this.connection);
			// The server was started with this exact loopback browser origin.
			// Preserve native Host and Origin validation; the bearer stays in private management IPC.
			await this.knowledgeTunnel.ensure([
				{ bind: url.hostname, port: Number(url.port), localPort: Number(url.port) }
			]);
			if (this.closing) {
				await this.knowledgeTunnel.close();
				throw new Error('This instance connection is closed.');
			}
			url.hostname = '127.0.0.1';
			return { mode: 'session', url: url.href, secret: result.secret };
		}
		if (operation === 'data.backup') {
			if (
				!value ||
				typeof value !== 'object' ||
				!('destination' in value) ||
				typeof value.destination !== 'string'
			)
				throw Error('Choose an export directory on this computer.');
			const destination = resolve(value.destination);
			const exists = lstatSync(destination, { throwIfNoEntry: false });
			if (exists && (!exists.isDirectory() || readdirSync(destination).length))
				throw Error('Choose an empty export directory.');
			const root = await this.rpc('transfer.create');
			const local = mkdtempSync(join(tmpdir(), 'fhold-transfer-download-'));
			try {
				const result = (await this.request(
					operation,
					{ ...value, destination: join(root, 'export') },
					context
				)) as ManagementOperationMap['data.backup']['result'];
				const archive = await this.rpc('transfer.pack', root);
				await this.copyFile(join(local, 'transfer.tgz'), archive, false);
				await unpackTransfer(join(local, 'transfer.tgz'), join(local, 'unpacked'));
				mkdirSync(destination, { recursive: true, mode: 0o700 });
				chmodSync(destination, 0o700);
				const payload = join(local, 'unpacked', 'payload');
				for (const entry of readdirSync(payload))
					cpSync(join(payload, entry), join(destination, entry), {
						recursive: true,
						dereference: false,
						verbatimSymlinks: true,
						preserveTimestamps: true,
						force: false,
						errorOnExist: true
					});
				preserveTransferMetadata(payload, destination);
				chmodSync(destination, 0o700);
				return 'scope' in result && result.scope === 'instance'
					? { ...result, destination, manifestPath: join(destination, INSTANCE_BACKUP_MANIFEST) }
					: result;
			} finally {
				rmSync(local, { recursive: true, force: true });
				await this.rpc('transfer.release', root).catch(() =>
					console.warn(
						'Temporary export cleanup could not be confirmed; the original instance and selected export are unchanged.'
					)
				);
			}
		}
		if (operation === 'data.restoreData' || operation === 'data.restoreInstance') {
			if (
				!value ||
				typeof value !== 'object' ||
				!('sourceHome' in value) ||
				typeof value.sourceHome !== 'string'
			)
				throw Error('Choose an export on this computer.');
			const source = resolve(value.sourceHome);
			const apply = 'apply' in value && value.apply === true;
			let staged = this.imports.get(source);
			if (!apply) {
				if (staged) {
					await this.rpc('transfer.release', staged.root);
					this.imports.delete(source);
				}
				const root = await this.rpc('transfer.create');
				const local = mkdtempSync(join(tmpdir(), 'fhold-transfer-upload-'));
				try {
					await packTransfer(source, join(local, 'transfer.tgz'));
					await this.copyFile(join(local, 'transfer.tgz'), join(root, 'transfer.tgz'), true);
					staged = { root, source: await this.rpc('transfer.unpack', root) };
					this.imports.set(source, staged);
				} finally {
					rmSync(local, { recursive: true, force: true });
				}
			}
			if (!staged) throw Error('Preview this import before applying it.');
			const result = await this.request(
				operation,
				{ ...value, sourceHome: staged.source },
				context
			);
			if (!result || typeof result !== 'object' || Array.isArray(result))
				throw new Error(
					'Remote import returned an invalid plan. Inspect the selected instance before retrying.'
				);
			return { ...result, sourceHome: source };
		}
		return this.request(operation, value, context);
	}
	/** The owning host's snapshot, with its links forwarded to this computer. */
	private async snapshot(): Promise<ManagedSnapshot> {
		const snapshot = await this.rpc('snapshot');
		if (this.fhonePort && (snapshot.config.assistant.fhonePort !== this.fhonePort ||
			!snapshot.services.some((service) => service.name === 'assistant' && service.state === 'running'))) {
			await this.fhoneTunnel?.close();
			this.fhonePort = undefined;
		}
		if (snapshot.connectionDetails) {
			this.tunnel ??= new SshTunnel(this.connection);
			try {
				const apps = (['opencode', 'mcp'] as const).filter(
					(app) => snapshot.connectionDetails![app].url
				);
				if (!apps.length) {
					await this.tunnel.close();
					return snapshot;
				}
				const targets = apps.map((app) => {
					const url = new URL(snapshot.connectionDetails![app].url);
					return { bind: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 80) };
				});
				const ports = await this.tunnel.ensure(targets);
				for (const [index, app] of apps.entries())
					snapshot.connectionDetails[app].url =
						`http://127.0.0.1:${ports[index]}${app === 'mcp' ? '/mcp' : ''}`;
				for (const details of Object.values(snapshot.connectionDetails))
					details.sessionBound = true;
				snapshot.connectionDetails.claude.url = snapshot.connectionDetails.mcp.url;
				snapshot.connectionDetails.opencode.note = `Connected through ${this.connection.label}. Keep Admin open while using this browser connection.`;
			} catch (error) {
				snapshot.connectionError =
					error instanceof Error ? error.message : 'Browser forwarding is unavailable.';
				for (const details of Object.values(snapshot.connectionDetails)) {
					details.url = '';
					details.note = `SSH management remains available. ${snapshot.connectionError}`;
				}
			}
		}
		return snapshot;
	}
	busy(): boolean {
		return this.nativeSetup;
	}
	async close(): Promise<void> {
		this.closing = true;
		await this.tunnel?.close();
		await this.knowledgeTunnel?.close();
		await this.fhoneTunnel?.close();
		const child = this.child;
		if (!child) return;
		await new Promise<void>((resolve) => {
			child.once('close', () => resolve());
			child.stdin.end();
		});
	}
}
