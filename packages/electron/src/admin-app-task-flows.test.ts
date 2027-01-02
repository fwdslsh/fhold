import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.js';
import { defaultStackConfig } from '@fhold/lib';

type QaWindow = Window & {
	qa: {
		ready: boolean;
		config: ReturnType<typeof defaultStackConfig>;
		state: { operationInFlight: boolean; dirtyForms: Set<string> };
		operations: Record<
			string,
			{ support: string; reason?: string; availability?: { state: string } }
		>;
		calls: Array<{ name: string; input: { action?: string } }>;
		saves: unknown[];
		confirmations: unknown[];
		open(id: string): void;
		refresh(): void;
		copied?: string;
		failSnapshot?: boolean;
		staleSnapshot?: boolean;
		failAfterMapping?: boolean;
		finishRemote?: boolean;
		opencodeOpens: number;
		progressReads: number;
	};
};

it('completes reconnect, partial credential writes, bot configuration and remote observation without duplicate mutations', async () => {
	const config = defaultStackConfig();
	config.credentials['existing-desktop'] = { id: 'existing-desktop', policy: 'read' };
	config.gateway.enabled = true;
	config.assistant.claudeRemote = true;
	config.assistant.codexRemote = false;
	const script = `
import {state} from './state.js';
import {render} from './snapshot.js';
import {bindUiEvents,showView} from './ui.js';
import {bindConnectionsEvents} from './connections.js';
import {bindAccessEvents} from './access.js';
import {bindRemoteEvents} from './remote.js';
import {openDetail} from './navigation.js';
const known=value=>({state:'known',value:structuredClone(value)});
const ready={support:'supported',availability:{state:'ready'}};
const config=${JSON.stringify(config)};
const operations=Object.fromEntries(['docker.saveConfig','apps.portal.saveToken','apps.portal.mapUser','apps.credentials.create','apps.credentials.updatePolicy','apps.credentials.revealKey','agent.remote','agent.codexRecall','host.restart'].map(name=>[name,ready]));
const secrets={discord:{discord_bot_token:false},slack:{slack_bot_token:true,slack_app_token:true}};
const portalUsers={discord:{},slack:{}};
const qa=window.qa={config,operations,secrets,state,calls:[],saves:[],confirmations:[],open:openDetail,progressReads:0,opencodeOpens:0};
const snapshot=()=>({identity:{ref:{kind:'local-docker',homeDir:'/synthetic-task-flows'},name:'Sample',location:'/synthetic-task-flows'},lifecycle:known('ready'),deployment:known({warnings:[]}),services:known([]),operations,pendingChanges:known({pending:false}),agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:config.credentials,portalMappings:Object.fromEntries(['discord','slack'].map(portal=>[portal,{default:config.portals[portal].credential,users:portalUsers[portal]}])),portalSecrets:secrets}),connections:known({opencode:{url:'http://127.0.0.1:3810'},mcp:{url:'http://127.0.0.1:8787/mcp'}}),status:known({})},docker:{homeDir:'/synthetic-task-flows',configPath:'/synthetic-task-flows/state/stack.json',config:structuredClone(config)}});
qa.refresh=()=>render(snapshot());
state.api={snapshot:async()=>{if(qa.failSnapshot)throw Error('Synthetic snapshot unavailable');return qa.staleSnapshot ? structuredClone(state.currentSnapshot) : snapshot();},saveConfig:async input=>{qa.saves.push(structuredClone(input));await qa.saveGate;Object.assign(config,structuredClone(input.config));return snapshot();},confirmRestart:async action=>{qa.confirmations.push(action);return action==='remote-setup';},copyText:async text=>qa.copied=text,openOpenCode:async()=>{qa.opencodeOpens++;},operation:async(name,input)=>{qa.calls.push({name,input});if(name==='apps.credentials.create'){if(config.credentials[input.username])throw Error('Duplicate identity');config.credentials[input.username]={policy:input.policy};return {username:input.username};}if(name==='apps.credentials.updatePolicy'){config.credentials[input.username].policy=input.policy;return {updated:true};}if(name==='apps.credentials.revealKey')return {key:'synthetic-private-key'};if(name==='apps.portal.mapUser'){portalUsers[input.portal][input.userId]=input.username;qa.failSnapshot=qa.failAfterMapping;return {saved:true};}if(name==='apps.portal.saveToken'){secrets[input.portal][input.portal+'_bot_token']=true;return {saved:true};}if(name==='agent.codexRecall')return {status:'approval-needed',hooks:[]};if(name==='agent.remote'){if(input.action==='enable')return {running:true,stage:'starting',output:''};if(input.action==='progress'){qa.progressReads++;if(qa.progressReads===1)throw Error('Synthetic transport interruption');return {running:!qa.finishRemote,enabled:!!qa.finishRemote,stage:qa.finishRemote?'connection':'account',output:''};}if(input.action==='cancel'){throw Error('Synthetic cancellation transport failure');}if(input.action==='disable'){config.assistant[input.tool+'Remote']=false;return {saved:true};}}throw Error('Unexpected operation '+name);}};
bindUiEvents();bindConnectionsEvents();bindAccessEvents();bindRemoteEvents();render(snapshot());showView('connections');qa.ready=true;
`;
	const renderer = await launchAdminRenderer(script);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 900 } });
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('dialog', (dialog) => dialog.accept());
		await page.goto(renderer.url);
		await page.waitForFunction(() => (window as unknown as QaWindow).qa?.ready);
		const open = (id: string) =>
			page.evaluate((id) => (window as unknown as QaWindow).qa.open(id), id);
		const idle = () =>
			page.waitForFunction(() => !(window as unknown as QaWindow).qa.state.operationInFlight);
		const evidence = process.env.FH_ADMIN_APPS_EVIDENCE;
		if (evidence) {
			mkdirSync(evidence, { recursive: true });
			await page.screenshot({ path: join(evidence, 'apps-active-shortcuts-desktop.png') });
		}
		await page.setViewportSize({ width: 390, height: 844 });
		if (evidence) await page.screenshot({ path: join(evidence, 'apps-active-shortcuts-390.png') });
		await page.locator('[data-detail-target="opencode-connection"]').click();
		await idle();
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.opencodeOpens)).toBe(1);
		expect(await page.locator('#opencode-connection').isVisible()).toBe(false);
		await page.getByRole('button', { name: 'OpenCode settings', exact: true }).click();
		expect(await page.locator('#opencode-connection').isVisible()).toBe(true);
		await page.locator('[data-view="connections"]').click();
		for (const [detail, dialogTitle, trust] of [
			['claude-remote-page', 'Connect Claude Code', false],
			['codex-connection', 'Enable Codex remote', true]
		] as const) {
			const shortcut = page.locator(`[data-detail-target="${detail}"]`);
			await shortcut.click();
			expect(await page.locator('#remote-heading').innerText()).toContain(dialogTitle);
			expect(await page.locator('#remote-trust-field').isVisible()).toBe(trust);
			expect(await page.locator(`#${detail}`).isVisible()).toBe(false);
			await page.locator('#remote-cancel').click();
			expect(await shortcut.evaluate((el) => el === document.activeElement)).toBe(true);
		}
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.confirmations)).toEqual([]);
		await page.setViewportSize({ width: 1280, height: 900 });
		await open('claude-desktop-page');
		await page.locator('#claude-credential').selectOption('existing-desktop');
		await page.locator('[data-copy-client-key="claude"]').click();
		await idle();
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.copied)).toBe(
			'synthetic-private-key'
		);
		expect(
			await page.evaluate(
				() =>
					(window as unknown as QaWindow).qa.calls.filter(
						(x) => x.name === 'apps.credentials.create'
					).length
			)
		).toBe(0);
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.operations['apps.credentials.updatePolicy'] = {
				support: 'unsupported',
				reason: 'Read-only connection'
			};
			(window as unknown as QaWindow).qa.refresh();
		});
		expect(await page.locator('#claude-desktop-fields').isVisible()).toBe(false);
		expect(await page.locator('[data-copy-client-key="claude"]').isVisible()).toBe(true);
		await page.locator('#claude-credential').selectOption('');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.failSnapshot = true;
		});
		await page.locator('#save-claude-permissions').click();
		await idle();
		expect(await page.locator('#claude-connection-feedback').innerText()).toContain('was saved');
		expect(await page.locator('[data-copy-client-key="claude"]').isVisible()).toBe(false);
		expect(await page.locator('#save-claude-permissions').innerText()).toBe(
			'Check saved connection'
		);
		await page.evaluate(() => {
			const q = (window as unknown as QaWindow).qa;
			q.failSnapshot = false;
			q.staleSnapshot = true;
			q.operations['apps.credentials.updatePolicy'] = {
				support: 'supported',
				availability: { state: 'ready' }
			};
		});
		await page.locator('#save-claude-permissions').click();
		await idle();
		expect(await page.locator('#claude-connection-feedback').innerText()).toContain(
			'could not be confirmed'
		);
		expect(await page.locator('#save-claude-permissions').innerText()).toBe(
			'Check saved connection'
		);
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.staleSnapshot = false;
		});
		await page.locator('#save-claude-permissions').click();
		await idle();
		expect(await page.locator('#claude-credential').inputValue()).toBe('claude-desktop');
		expect(await page.locator('[data-copy-client-key="claude"]').isVisible()).toBe(true);
		expect(
			await page.evaluate(
				() =>
					(window as unknown as QaWindow).qa.calls.filter((x) =>
						['apps.credentials.create', 'apps.credentials.updatePolicy'].includes(x.name)
					).length
			)
		).toBe(1);
		await page.reload();
		await page.waitForFunction(() => (window as unknown as QaWindow).qa?.ready);
		await open('mcp-connection');
		await page.locator('#mcp-credential').selectOption('existing-desktop');
		expect(await page.locator('#mcp-permissions-form').isVisible()).toBe(false);
		await page.locator('[data-edit-client-permissions="mcp"]').click();
		expect(await page.locator('#save-mcp-permissions').innerText()).toBe('Save permissions');
		await page.locator('[data-cancel-client-permissions="mcp"]').click();
		expect(await page.locator('#mcp-permissions-form').isVisible()).toBe(false);
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.config.gateway.enabled = false;
			(window as unknown as QaWindow).qa.refresh();
		});
		await page.locator('#gateway').check();
		await page.locator('#mcp-connections-form button[type=submit]').click();
		await idle();
		expect(await page.locator('#mcp-connections-form').innerText()).toContain('MCP settings saved');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.saves.length = 0;
			(window as unknown as QaWindow).qa.confirmations.length = 0;
		});
		await open('advanced-access');
		expect(await page.locator('[data-rotate-saved-access]').count()).toBe(0);
		expect(await page.locator('#saved-access').isVisible()).toBe(true);
		await page.locator('[data-new-saved-access]').click();
		await page.locator('#saved-access-name').fill('new-person-access');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.failSnapshot = true;
		});
		await page.locator('#save-permissions').click();
		await idle();
		expect(await page.locator('#permissions-dialog').isVisible()).toBe(true);
		expect(await page.locator('#cancel-permissions').innerText()).toBe('Done');
		expect(await page.locator('#permissions-error').isVisible()).toBe(false);
		const permissionFailure = page.locator('#permissions-form > [data-action-status]');
		expect(await permissionFailure.getAttribute('role')).toBe('alert');
		expect(await permissionFailure.innerText()).toContain(
			'was saved. Its current permissions could not be confirmed'
		);
		expect(await page.locator('#save-permissions').innerText()).toBe('Check saved permissions');
		expect(await page.locator('#permissions-dialog [role="alert"]:visible').count()).toBe(1);
		// Every dialog keeps its footer inside the dialog and the window, with the
		// result beside it, while only the body scrolls.
		const viewport = page.viewportSize()!;
		await page.setViewportSize({ width: 900, height: 640 });
		expect(
			await page.evaluate(() => {
				const dialog = document.querySelector('#permissions-dialog')!;
				const box = dialog.getBoundingClientRect();
				const inside = (node: Element) => {
					const rect = node.getBoundingClientRect();
					return (
						rect.top >= box.top &&
						rect.bottom <= box.bottom &&
						rect.left >= box.left &&
						rect.right <= box.right
					);
				};
				const body = dialog.querySelector('.dialog-body')!;
				return {
					bounded: box.top >= 0 && box.bottom <= innerHeight,
					footer: [...dialog.querySelectorAll('.dialog-footer, .dialog-footer button')].every(
						inside
					),
					status: inside(dialog.querySelector('[data-action-status]')!),
					dialogScrolls: dialog.scrollHeight > dialog.clientHeight,
					bodyScrolls:
						getComputedStyle(body).overflowY === 'auto' && body.scrollHeight > body.clientHeight,
					titleGap:
						dialog.querySelector('#permissions-guidance')!.getBoundingClientRect().top -
						dialog.querySelector('h2')!.getBoundingClientRect().bottom
				};
			})
		).toEqual({
			bounded: true,
			footer: true,
			status: true,
			dialogScrolls: false,
			bodyScrolls: true,
			titleGap: 12
		});
		await page.setViewportSize(viewport);
		expect(await page.locator('#saved-access-name').inputValue()).toBe('new-person-access');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.failSnapshot = false;
		});
		await page.locator('#save-permissions').click();
		await idle();
		expect(await page.locator('#permissions-dialog').isVisible()).toBe(false);
		expect(
			await page.evaluate(
				() =>
					(window as unknown as QaWindow).qa.calls.filter((x) =>
						['apps.credentials.create', 'apps.credentials.updatePolicy'].includes(x.name)
					).length
			)
		).toBe(1);
		await page.locator('[data-new-saved-access]').click();
		expect(await page.locator('#permissions-form > [data-action-status]').isVisible()).toBe(false);
		await page.locator('#saved-access-name').fill('existing-desktop');
		await page.locator('#save-permissions').click();
		await idle();
		expect(await permissionFailure.innerText()).toBe('Duplicate identity');
		expect(await page.locator('#permissions-dialog [role="alert"]:visible').count()).toBe(1);
		expect(await page.locator('#saved-access-name').inputValue()).toBe('existing-desktop');
		expect(await page.locator('#cancel-permissions').innerText()).toBe('Cancel');
		await page.locator('#cancel-permissions').click();
		await page.locator('[data-new-saved-access]').click();
		expect(await permissionFailure.isVisible()).toBe(false);
		await page.locator('#cancel-permissions').click();
		await open('discord-connection');
		expect(await page.locator('#discord-user-access').isVisible()).toBe(false);
		expect(await page.locator('#discord-configuration').isVisible()).toBe(false);
		await page.locator('#discord-bot-token').fill('synthetic-bot-token');
		await page.locator('#discord-token-form button[type=submit]').click();
		await idle();
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('');
		expect(await page.locator('#discord-token-editor').isVisible()).toBe(false);
		expect(await page.locator('#discord-configuration').isVisible()).toBe(true);
		expect(await page.locator('#discord-user-access').isVisible()).toBe(true);
		await page.locator('[data-edit-portal-token="discord"]').click();
		await page.locator('#discord-bot-token').fill('discard-this-token');
		await page.locator('[data-cancel-portal-token="discord"]').click();
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('');
		expect(await page.locator('#discord-configuration').isVisible()).toBe(true);
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.confirmations.length)).toBe(
			0
		);
		await page.locator('#discord').check();
		await page.locator('#discord-users').fill('12345');
		expect(await page.locator('#discord-permissions-page').isVisible()).toBe(true);
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.saves.length)).toBe(0);
		await page.locator('#discord-policy-chat').check();
		await page.locator('button[form="discord-connections-form"]').click();
		await idle();
		expect(await page.evaluate(() => (window as unknown as QaWindow).qa.saves.length)).toBe(1);
		expect(
			await page.evaluate(() => (window as unknown as QaWindow).qa.config.portals.discord.enabled)
		).toBe(true);
		expect(
			await page.evaluate(() => {
				const q = (window as unknown as QaWindow).qa;
				return q.config.credentials[q.config.portals.discord.credential].policy;
			})
		).toBe('chat');
		await page.locator('#discord-policy-read').check();
		await page.evaluate(
			'window.qa.saveGate = new Promise(resolve => window.qa.finishSave = resolve); undefined'
		);
		await page.locator('button[form="discord-connections-form"]').click();
		await page.locator('#discord-policy-chat').check();
		await page.evaluate('window.qa.finishSave()');
		await idle();
		expect(await page.locator('#discord-policy-chat').isChecked()).toBe(true);
		expect(await page.evaluate('window.qa.state.dirtyForms.has("discord-connections-form")')).toBe(
			true
		);
		expect(
			await page.evaluate(
				'window.qa.config.credentials[window.qa.config.portals.discord.credential].policy'
			)
		).toBe('read');
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('[data-add-person-permissions="discord"]').click();
		await page.locator('#person-id').fill('12345');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.failAfterMapping = true;
		});
		await page.locator('#save-permissions').click();
		await idle();
		expect(await permissionFailure.innerText()).toContain('assignment could not be confirmed');
		expect(await page.locator('#save-permissions').innerText()).toBe('Check saved permissions');
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.failSnapshot = false;
		});
		await page.locator('#save-permissions').click();
		await idle();
		expect(await page.locator('#permissions-dialog').isVisible()).toBe(false);
		expect(await page.locator('#discord-mappings').innerText()).toContain('Discord user 12345');
		expect(
			await page.evaluate(() => {
				const q = (window as unknown as QaWindow).qa;
				return q.calls.filter(({ name }) => name === 'apps.portal.mapUser').length;
			})
		).toBe(1);
		await page.setViewportSize(viewport);
		await open('claude-remote-page');
		expect(await page.locator('[data-remote-disable="claude"]').isVisible()).toBe(true);
		await page.locator('[data-remote-disable="claude"]').click();
		await idle();
		expect(await page.locator('#claude-remote-status').innerText()).toBe('Disabled');
		await page.locator('[data-remote-enable="claude"]').click();
		await page.locator('#remote-trust').check();
		await page.locator('#remote-begin').click();
		await page.waitForFunction(() => (window as unknown as QaWindow).qa.progressReads >= 2);
		expect(await page.locator('#remote-stage').innerText()).toBe('Checking your account…');
		await page.locator('#remote-cancel').click();
		expect(await page.locator('#remote-stage').innerText()).toContain(
			'Cancellation was not confirmed'
		);
		await page.evaluate(() => {
			(window as unknown as QaWindow).qa.finishRemote = true;
		});
		await page.waitForFunction(() => !(window as unknown as QaWindow).qa.state.operationInFlight);
		expect(
			await page.evaluate(
				() =>
					(window as unknown as QaWindow).qa.calls.filter(
						(x) => x.name === 'agent.remote' && x.input.action === 'enable'
					).length
			)
		).toBe(1);
		await page.locator('#remote-cancel').click();
		await page.setViewportSize({ width: 320, height: 800 });
		await open('discord-connection');
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 30000);
