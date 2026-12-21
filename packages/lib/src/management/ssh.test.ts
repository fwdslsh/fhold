import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packTransfer } from './transfer.js';
import { SshInstanceManagement } from './ssh.js';
import { configureSshHelperResources } from '../control-plane/ssh-helper.js';
import type { HostingProcess } from '../control-plane/process.js';
configureSshHelperResources(async () => Buffer.from('session-fixture'));
const run: HostingProcess = async (_binary, args) =>
	args.at(-1) === 'uname -sm' ? 'Linux x86_64' : 'ready';
const connection = {
	kind: 'ssh-docker' as const,
	id: 'lab',
	label: 'Lab',
	host: 'owner@lab',
	port: 2222,
	roots: []
};
test.skipIf(process.env.FH_SOCKET_TESTS !== '1' || process.platform === 'win32')(
	'fhone pairs through an acknowledged same-port SSH forward and closes it when disabled',
	async () => {
		let forward = '';
		let closed = false;
		const native = ((_binary: string, args: string[]) => {
			if (args.includes('-M')) {
				const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'pipe' });
				child.on('close', () => { closed = true; });
				return child;
			}
			return spawn(process.execPath, ['-e', `
				let port;
				require('node:readline').createInterface({input: process.stdin}).on('line', line => {
					const { id, operation, input } = JSON.parse(line);
					const value = operation === 'apps.fhone.choosePort' ? (port = input)
						: operation === 'apps.fhone.pair' ? {port, code:'123456ABCD', expires:Date.now()+300000}
						: {config:{assistant:{}},services:[]};
					console.log(JSON.stringify({id,ok:true,value}));
				});`], { stdio: 'pipe' });
		}) as typeof spawn;
		const api = new SshInstanceManagement(connection, '/synthetic/home', {
			spawn: native,
			helper: async () => 'fixture',
			run: async (_binary, args) => {
				if (args.includes('forward')) forward = args[args.indexOf('-L') + 1];
				return 'ready';
			}
		});
		try {
			const port = await api.call('apps.fhone.choosePort');
			expect(port).toBeGreaterThan(1023);
			expect(forward).toBe('');
			await api.call('apps.fhone.pair');
			expect(forward).toBe(`127.0.0.1:${port}:127.0.0.1:${port}`);
			await api.call('snapshot');
			expect(closed).toBe(true);
		} finally {
			await api.close();
		}
	}
);

test('full SSH export reports receiving-computer paths and retains the complete transferred manifest', async () => {
	const root = mkdtempSync(join(tmpdir(), 'fhold-ssh-summary-'));
	const source = join(root, 'source');
	const destination = join(root, 'received');
	const archive = join(root, 'fixture.tgz');
	mkdirSync(source);
	const manifest = { scope: 'instance', files: [{ path: 'private-file' }], totalBytes: 42 };
	writeFileSync(join(source, 'fhold-backup.json'), JSON.stringify(manifest));
	await packTransfer(source, archive);
	const native = (() =>
		spawn(
			process.execPath,
			[
				'-e',
				`
const {createInterface}=require('node:readline');
createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);
 const value=r.operation==='data.backup'?{scope:'instance',entryCount:1,totalBytes:42,warnings:[],destination:r.input.destination,manifestPath:r.input.destination+'/fhold-backup.json'}:'/remote/transfer';
 console.log(JSON.stringify({id:r.id,ok:true,value}));
});`
			],
			{ stdio: 'pipe' }
		)) as typeof spawn;
	const api = new SshInstanceManagement(connection, '/remote/home', { spawn: native, run });
	api.copyFile = async (local) => {
		copyFileSync(archive, local);
	};
	try {
		expect(await api.call('data.backup', { destination, full: true }, { confirmed: true })).toEqual(
			{
				scope: 'instance',
				entryCount: 1,
				totalBytes: 42,
				warnings: [],
				destination,
				manifestPath: join(destination, 'fhold-backup.json')
			}
		);
		expect(JSON.parse(readFileSync(join(destination, 'fhold-backup.json'), 'utf8'))).toEqual(
			manifest
		);
	} finally {
		await api.close();
		rmSync(root, { recursive: true, force: true });
	}
});
test.skipIf(process.env.FH_SOCKET_TESTS !== '1')(
	'persistent Knowledge access preserves its canonical origin and does not start an SSH forwarding process',
	async () => {
		let spawns = 0;
		const secret = 'a'.repeat(64);
		const native = (() => {
			spawns++;
			return spawn(
				process.execPath,
				[
					'-e',
					`const {createInterface}=require('node:readline');createInterface({input:process.stdin}).on('line',line=>{const request=JSON.parse(line);console.log(JSON.stringify({id:request.id,ok:true,value:{mode:'persistent',url:'https://knowledge.example/',secret:'${secret}'}}));});`
				],
				{ stdio: 'pipe' }
			);
		}) as typeof spawn;
		const api = new SshInstanceManagement(connection, '/synthetic/home', {
			spawn: native,
			helper: async () => 'fixture'
		});
		try {
			expect(await api.call('data.knowledgeUi')).toEqual({
				mode: 'persistent',
				url: 'https://knowledge.example/',
				secret
			});
			expect(spawns).toBe(1);
		} finally {
			await api.close();
		}
	}
);
test('one native SSH process preserves setup context and delivers browser events on the management computer', async () => {
	const commands: Array<{ binary: string; args: readonly string[] }> = [];
	const urls: string[] = [];
	const native: typeof spawn = ((binary: string, args: readonly string[]) => {
		commands.push({ binary, args });
		return spawn(
			process.execPath,
			[
				'-e',
				`const {createInterface}=require('node:readline');const input=createInterface({input:process.stdin});input.on('line',line=>{const request=JSON.parse(line);if(request.operation==='agent.oauthStart')console.log(JSON.stringify({event:'open-url',url:'https://example.com/authorize'}));console.log(JSON.stringify({id:request.id,ok:true,value:{homeDir:request.homeDir,setupName:request.setupName,operation:request.operation,context:request.context}}));});`
			],
			{ stdio: 'pipe' }
		);
	}) as typeof spawn;
	const home = "/opt/stacks/owner's agent; not shell";
	const api = new SshInstanceManagement(connection, home, {
		setupName: 'named-agent',
		spawn: native,
		run,
		openUrl: (url) => urls.push(url)
	});
	try {
		expect(await api.call('docker.directory', {})).toMatchObject({
			homeDir: home,
			setupName: 'named-agent',
			operation: 'docker.directory'
		});
		await api.call('agent.oauthStart', { provider: 'example', method: 0 });
		expect(await api.call('docker.update', {}, { confirmed: true })).toMatchObject({
			operation: 'docker.update',
			context: { confirmed: true }
		});
		expect(commands).toHaveLength(1);
		expect(commands[0]?.binary).toBe('ssh');
		expect(commands[0]?.args.at(-1)).toMatch(/^exec .*\/fhold hosting session$/);
		expect(commands[0]?.args).toContain('BatchMode=yes');
		expect(commands[0]?.args).toContain('2222');
		expect(commands[0]?.args.join(' ')).not.toContain(home);
		expect(urls).toEqual(['https://example.com/authorize']);
	} finally {
		await api.close();
	}
});
test('a disconnected submitted operation is reported, never silently replayed', async () => {
	let starts = 0;
	const native: typeof spawn = (() => {
		starts++;
		return spawn(process.execPath, ['-e', `process.stdin.once('data',()=>process.exit(1));`], {
			stdio: 'pipe'
		});
	}) as typeof spawn;
	const api = new SshInstanceManagement(connection, '/opt/stacks/qa', { spawn: native, run });
	try {
		await expect(api.call('docker.saveConfig', {} as never)).rejects.toThrow(
			'check its current state'
		);
		expect(starts).toBe(1);
	} finally {
		await api.close();
	}
});
test('closing while helper preparation is pending never starts an orphan session', async () => {
	let release!: (value: string) => void;
	let starts = 0;
	let preparing = true;
	const api = new SshInstanceManagement(connection, '/opt/stacks/qa', {
		run: async () =>
			preparing
				? new Promise<string>((resolve) => {
						release = resolve;
						preparing = false;
					})
				: 'ready',
		spawn: (() => {
			starts++;
			throw Error('must not spawn');
		}) as typeof spawn
	});
	const pending = api.call('docker.directory', {});
	await Promise.resolve();
	await api.close();
	release('Linux x86_64');
	await expect(pending).rejects.toThrow('connection is closed');
	expect(starts).toBe(0);
});
