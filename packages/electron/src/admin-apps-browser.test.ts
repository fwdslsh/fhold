import { expect, it } from 'bun:test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { defaultStackConfig } from '@fhold/lib';

// Real renderer, disposable native DTOs, and no Docker/host/model connections.
it('separates app connection tasks while preserving independent drafts and native writes', async () => {
	const admin = join(import.meta.dir, '../admin');
	const config = defaultStackConfig();
	config.gateway.enabled = true;
	config.portals.discord.enabled = true;
	config.portals.discord.access.users = ['12345'];
	config.portals.slack.access.users = ['U12345'];
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="apps-qa.js"'
	);
	const script = `
import {state} from './state.js';
import {render} from './snapshot.js';
import {bindUiEvents,showView} from './ui.js';
import {bindConnectionsEvents} from './connections.js';
import {bindAccessEvents} from './access.js';
import {bindConfigurationEvents} from './configuration.js';
import {openDetail} from './navigation.js';
const known=value=>({state:'known',value:structuredClone(value),observedAt:'2026-12-04T00:00:00Z'});
const ready={support:'supported',availability:{state:'ready'}};
const config=${JSON.stringify(config)};
const operations=Object.fromEntries(['agent.connect','docker.saveConfig','apps.portal.saveToken','apps.portal.mapUser','apps.credentials.create','apps.credentials.updatePolicy','apps.credentials.revealKey','host.restart'].map(name=>[name,ready]));
const secrets={discord:{discord_bot_token:true},slack:{slack_bot_token:true,slack_app_token:true}};
const qa=window.qa={ready:false,services:[{name:'assistant',state:'running',health:'healthy',running:true}],config,saves:[],calls:[],confirmations:[],state,open:openDetail,operations,secrets,failed:false};
const snapshot=()=>({identity:{ref:{kind:'local-docker',homeDir:'/synthetic-apps'},name:'Sample assistant',location:'/synthetic-apps'},lifecycle:known('ready'),deployment:known({warnings:[]}),services:qa.servicesUnavailable?{state:'unavailable',reason:'Synthetic inventory unavailable'}:known(qa.services),operations,pendingChanges:known({pending:false}),agent:{access:{state:'not-inspected',reason:'Synthetic test'}},apps:{config:known({credentials:config.credentials,portalMappings:Object.fromEntries(['discord','slack'].map(portal=>[portal,{default:config.portals[portal].credential,users:{}}])),portalSecrets:secrets}),connections:known({mcp:{url:'http://127.0.0.1:8787/mcp'}}),status:known({})},docker:{homeDir:'/synthetic-apps',configPath:'/synthetic-apps/state/stack.json',config:structuredClone(config)}});
qa.refresh=()=>render(snapshot());
state.api={saveConfig:async input=>{qa.saves.push(structuredClone(input));if(qa.failed)throw Error('Synthetic settings failure');Object.assign(config,structuredClone(input.config));return snapshot();},snapshot:async()=>{if(qa.failSnapshot)throw Error("Synthetic read failure");return snapshot();},confirmRestart:async action=>{qa.confirmations.push(action);return false;},copyText:async value=>{qa.copied=value;},operation:async(name,input)=>{qa.calls.push({name,input});if(qa.failed)throw Error('Synthetic operation failure');if(name==='apps.portal.saveToken'){await qa.tokenGate;secrets[input.portal][input.portal+'_bot_token']=true;if(input.appToken)secrets.slack.slack_app_token=true;return {saved:true};}if(name==='apps.credentials.create'){config.credentials[input.username]={policy:input.policy};return {username:input.username};}if(name==='apps.credentials.updatePolicy'){config.credentials[input.username].policy=input.policy;return {updated:true};}if(name==='apps.credentials.revealKey')return {key:'synthetic-key'};throw Error('Unexpected operation: '+name);}};
bindUiEvents();bindConnectionsEvents();bindAccessEvents();bindConfigurationEvents();render(snapshot());showView('connections');openDetail('discord-connection');qa.ready=true;
`;
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (path === '/apps-qa.js')
				return new Response(script, { headers: { 'content-type': 'text/javascript' } });
			if (!/^\/[a-z0-9.-]+\.(js|css|svg|ttf)$/.test(path)) return new Response('', { status: 404 });
			return new Response(Bun.file(join(admin, path.slice(1))));
		}
	});
	const browser = await chromium.launch({
		executablePath: process.env.FH_ADMIN_PROVIDER_CHROME || '/usr/bin/google-chrome',
		headless: true,
		args: ['--no-sandbox']
	});
	try {
		const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
		const errors: string[] = [];
		let consent = false;
		page.on('pageerror', (error) => {
			errors.push(error.message);
			console.error(error.stack);
		});
		page.on('dialog', (dialog) => (consent ? dialog.accept() : dialog.dismiss()));
		await page.goto(`http://127.0.0.1:${server.port}`);
		await page.waitForFunction(() => (window as any).qa?.ready);
		const open = async (id: string) => {
			await page.evaluate((id) => (window as any).qa.open(id), id);
		};
		const save = async (form: string) => {
			await page
				.locator(
					form.endsWith('-connections-form') && !form.startsWith('mcp')
						? `button[form="${form}"]`
						: `#${form} button[type=submit]`
				)
				.click();
			await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		};
		const screenshot = async (name: string) => {
			if (!process.env.FH_ADMIN_APPS_EVIDENCE) return;
			mkdirSync(process.env.FH_ADMIN_APPS_EVIDENCE, { recursive: true });
			await page.screenshot({
				path: join(process.env.FH_ADMIN_APPS_EVIDENCE, name + '.png'),
				fullPage: true
			});
		};
		const summary = page.locator('#discord-connection [data-app-summary]');
		// Shared form geometry: utilities do not touch fields; nested sections
		// keep their parent's gutter on desktop and phones.
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 900 });
			await open('opencode-connection');
			const layout = await page.evaluate(() => {
				const field = document.querySelector('#direct-password')!;
				const utility = document.querySelector('#load-direct-password')!;
				const copy = document.querySelector('[data-copy-field="direct-username"]')!;
				const copyPassword = document.querySelector('#copy-direct-password')!;
				return {
					gap: utility.getBoundingClientRect().top - field.getBoundingClientRect().bottom,
					fieldLeft: field.getBoundingClientRect().left,
					copyStyle: [copy, copyPassword].map((button) => {
						const style = getComputedStyle(button);
						return [style.fontSize, style.color, style.borderColor, style.backgroundColor];
					}),
					formTopMargin: getComputedStyle(
						document.querySelector('#opencode-network-form > .field-grid')!
					).marginTop
				};
			});
			expect(layout.gap).toBeGreaterThanOrEqual(8);
			expect(layout.gap).toBeLessThanOrEqual(16);
			expect(layout.copyStyle[0]).toEqual(layout.copyStyle[1]);
			expect(layout.formTopMargin).toBe('0px');
			expect(await page.locator('#opencode-network-form').isVisible()).toBe(false);
			await page.locator('[data-detail-target="opencode-network-page"]').click();
			expect(await page.locator('#opencode-network-form').isVisible()).toBe(true);
			const networkLeft = await page
				.locator('#assistant-bind')
				.evaluate((el) => el.getBoundingClientRect().left);
			expect(Math.abs(networkLeft - layout.fieldLeft)).toBeLessThan(1);
		}
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.locator('[data-view="connections"]:visible').first().click();
		const discordEntry = page.locator('[data-detail-target="discord-connection"]');
		expect(await discordEntry.innerText()).toContain('Enabled · runtime not reported');
		expect(await page.locator('[data-detail-target="mcp-connection"]').innerText()).toContain(
			'Access enabled'
		);
		await page.evaluate(
			"window.qa.services.push({name:'discord',state:'running',health:'healthy'});window.qa.refresh()"
		);
		expect(await discordEntry.innerText()).toContain('Running');
		await page.evaluate('window.qa.servicesUnavailable=true;window.qa.refresh()');
		expect(await discordEntry.innerText()).toContain('Status unavailable');
		expect(await discordEntry.innerText()).not.toContain('Running');
		await page.evaluate(
			'window.qa.servicesUnavailable=false;window.qa.services.pop();window.qa.refresh()'
		);
		await discordEntry.click();
		expect(await summary.isVisible()).toBe(true);
		expect(await page.locator('#discord-connection-status').innerText()).toBe(
			'Enabled · runtime not reported'
		);
		expect(await page.locator('#discord-connection form:visible').count()).toBe(1);
		expect(
			await summary.evaluate((el) => el.nextElementSibling?.hasAttribute('data-navigation-index'))
		).toBe(true);
		await screenshot('discord-overview-desktop');
		expect(await page.locator('#discord-token-editor').isVisible()).toBe(false);
		expect(await page.locator('#discord-configuration').isVisible()).toBe(true);
		const accessFields = await page
			.locator('#discord-access-fields input:not([type="checkbox"])')
			.evaluateAll((fields) =>
				fields.map((field) => {
					const { top, height } = field.getBoundingClientRect();
					return { top, height };
				})
			);
		expect(accessFields).toHaveLength(4);
		for (const [left, right] of [
			[0, 1],
			[2, 3]
		]) {
			expect(Math.abs(accessFields[left].top - accessFields[right].top)).toBeLessThan(1);
			expect(Math.abs(accessFields[left].height - accessFields[right].height)).toBeLessThan(1);
		}
		await screenshot('discord-settings-desktop');
		await page.locator('#discord-policy-full').check();
		await page
			.locator('#page-location button')
			.filter({ hasText: /Back to Apps$/ })
			.click();
		await page.locator('[data-detail-target="discord-connection"]').waitFor({ state: 'visible' });
		expect(await page.locator('[data-detail-target="discord-connection"]').isVisible()).toBe(true);
		await page.locator('[data-detail-target="discord-connection"]').click();
		expect(await summary.isVisible()).toBe(true);
		await page.locator('#discord-users').fill('12345,67890');
		await page.locator('#discord-blocked-users').fill('55555');
		const beforeDeniedSave = await page.evaluate('window.qa.saves.length');
		await save('discord-connections-form');
		expect(await page.evaluate('window.qa.saves.length')).toBe(beforeDeniedSave);
		consent = true;
		await save('discord-connections-form');
		expect(
			await page.evaluate(
				'window.qa.config.credentials[window.qa.config.portals.discord.credential].policy'
			)
		).toBe('full');
		expect(await page.evaluate('window.qa.config.portals.discord.access')).toEqual({
			guilds: [],
			roles: [],
			users: ['12345', '67890'],
			blockedUsers: ['55555']
		});
		expect(await page.evaluate('window.qa.state.dirtyForms.has("discord-connections-form")')).toBe(
			false
		);
		await page.locator('#discord-users').fill('unsaved-user');
		expect(await page.locator('#discord-policy-full').isChecked()).toBe(true);
		expect(await page.evaluate('window.qa.config.portals.discord.access.users')).toEqual([
			'12345',
			'67890'
		]);
		expect(await page.locator('#discord-users').inputValue()).toBe('unsaved-user');
		await page.evaluate(
			'window.qa.config.credentials[window.qa.config.portals.discord.credential].policy="chat";window.qa.refresh()'
		);
		expect(await page.locator('#discord-policy-full').isChecked()).toBe(true);
		expect(await page.locator('#discord-users').inputValue()).toBe('unsaved-user');
		await open('discord-connection');
		await page.locator('#discord-users').fill('');
		await save('discord-connections-form');
		expect(await page.locator('#discord-access-page').isVisible()).toBe(true);
		expect(
			await page.locator('#discord-users').evaluate((el) => el === document.activeElement)
		).toBe(true);
		await page.locator('#discord-users').fill('12345');
		await page.evaluate('window.qa.secrets.discord.discord_bot_token=false;window.qa.refresh()');
		expect(await page.locator('#discord-connections-form').isVisible()).toBe(false);
		expect(await page.locator('#discord-connection').isVisible()).toBe(true);
		await screenshot('discord-first-credentials');
		await page.locator('#discord-bot-token').fill('synthetic-private-token');
		const beforeToken = await page.evaluate('window.qa.saves.length');
		await page.evaluate('window.qa.failed=true');
		await save('discord-token-form');
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('synthetic-private-token');
		expect(await page.locator('#discord-token-form [data-action-status]').innerText()).toContain(
			'Synthetic operation failure'
		);
		expect(await page.evaluate('window.qa.secrets.discord.discord_bot_token')).toBe(false);
		await page.evaluate('window.qa.failed=false');
		await save('discord-token-form');
		expect(await page.evaluate('window.qa.saves.length')).toBe(beforeToken);
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('');
		expect(await page.locator('#discord-configuration').isVisible()).toBe(true);
		expect(await page.evaluate('window.qa.calls.at(-1).name')).toBe('apps.portal.saveToken');
		await page.locator('[data-edit-portal-token="discord"]').click();
		await page.locator('#discord-bot-token').fill('synthetic-submitted-token');
		await page.evaluate(
			'window.qa.tokenGate=new Promise(resolve=>window.qa.finishToken=resolve);undefined'
		);
		await page.locator('#discord-token-form button[type=submit]').click();
		await page.locator('#discord-bot-token').fill('synthetic-newer-token');
		await page.evaluate('window.qa.finishToken()');
		await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('synthetic-newer-token');
		expect(await page.evaluate('window.qa.state.dirtyForms.has("discord-token-form")')).toBe(true);
		await page.evaluate('window.qa.failSnapshot=true');
		await save('discord-token-form');
		expect(await page.locator('#discord-bot-token').inputValue()).toBe('');
		expect(await page.locator('#discord-token-form [data-action-status]').innerText()).toContain(
			'tokens were saved privately, but their status could not be refreshed'
		);
		expect(await page.evaluate('window.qa.state.dirtyForms.has("discord-token-form")')).toBe(false);
		await page.evaluate('window.qa.failSnapshot=false');
		expect(await page.evaluate('window.qa.state.dirtyForms.has("discord-connections-form")')).toBe(
			true
		);
		await open('discord-user-access');
		await page.locator('[data-add-person-permissions="discord"]').click();
		expect(await page.locator('#permissions-dialog').isVisible()).toBe(true);
		expect(await page.locator('#person-id').isVisible()).toBe(true);
		await page.locator('#cancel-permissions').click();
		for (const width of [390, 320]) {
			await page.setViewportSize({ width, height: 844 });
			await page.locator('[data-view="connections"]').click();
			await page.locator('[data-detail-target="slack-connection"]').click();
			expect(await page.locator('#slack-connections-form').isVisible()).toBe(true);
			await screenshot('slack-overview-' + width);
			await page.locator('#slack-users').fill('U12345,U67890');
			await save('slack-connections-form');
			expect(await page.evaluate('window.qa.config.portals.slack.access.users')).toEqual([
				'U12345',
				'U67890'
			]);
			expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
			await screenshot('slack-access-' + width);
			await page
				.locator('#page-location button')
				.filter({ hasText: /Back to Apps$/ })
				.click();
		}
		await open('mcp-connection');
		expect(await page.locator('#mcp-permissions-form').isVisible()).toBe(true);
		await save('mcp-permissions-form');
		expect(await page.evaluate('window.qa.calls.at(-1).name')).toBe('apps.credentials.create');
		expect(await page.locator('#mcp-connect-details').isVisible()).toBe(true);
		expect(await page.locator('#mcp-access-summary').isHidden()).toBe(true);
		await screenshot('mcp-overview-320');
		await page.locator('[data-copy-client-key="mcp"]').click();
		await page.waitForFunction(() => (window as any).qa.copied === 'synthetic-key');
		await open('mcp-availability-page');
		await page.locator('#gateway').uncheck();
		const beforeDisable = await page.evaluate('window.qa.saves.length');
		await save('mcp-connections-form');
		expect(await page.evaluate('window.qa.saves.length')).toBe(beforeDisable);
		await open('mcp-network-page');
		await page.locator('#gateway-port').fill(String(config.assistant.port));
		await save('mcp-network-form');
		expect(await page.evaluate('window.qa.saves.length')).toBe(beforeDisable);
		await page.locator('#gateway-port').fill('9876');
		await save('mcp-network-form');
		expect(await page.evaluate('window.qa.config.gateway.port')).toBe(9876);
		expect(await page.evaluate('window.qa.config.gateway.enabled')).toBe(true);
		expect(await page.locator('#gateway').isChecked()).toBe(false); // independent unsaved availability draft
		await page.evaluate(
			'window.qa.operations["apps.portal.saveToken"]={support:"unsupported",availability:{state:"unavailable",reason:"Tokens unavailable"}};window.qa.operations["apps.credentials.create"]={support:"unsupported",availability:{state:"unavailable",reason:"Creation unavailable"}};window.qa.refresh()'
		);
		await open('discord-connection');
		expect(await page.locator('#discord-token-form').isHidden()).toBe(true);
		expect(await page.locator('#discord-saved-token').isVisible()).toBe(true);
		await open('discord-connection');
		expect(await page.locator('#discord-connections-form').isVisible()).toBe(true);
		await open('mcp-connection');
		await page.locator('[data-edit-client-permissions="mcp"]').click();
		expect(await page.locator('#mcp-permissions-form').isVisible()).toBe(true); // update is independently supported
		expect(await page.locator('#mcp-fields').isDisabled()).toBe(false);
		await page.locator('#mcp-policy-chat').check();
		await save('mcp-permissions-form');
		expect(await page.evaluate('window.qa.calls.at(-1).name')).toBe(
			'apps.credentials.updatePolicy'
		);
		await open('advanced-access');
		expect(await page.locator('#saved-access').isVisible()).toBe(true);
		expect(await page.locator('[data-new-saved-access]').isVisible()).toBe(false);
		expect(await page.locator('[data-manage-saved-access]').first().isVisible()).toBe(true);
		expect(await page.locator('[data-copy-saved-access]').first().isVisible()).toBe(true);
		await page.evaluate('window.qa.failed=true');
		await open('slack-connection');
		await page.locator('#slack-users').fill('U99999');
		await save('slack-connections-form');
		expect(await page.locator('#slack-users').inputValue()).toBe('U99999');
		expect(await page.evaluate('window.qa.state.dirtyForms.has("slack-connections-form")')).toBe(
			true
		);
		expect(
			await page.locator('#slack-connections-form [data-action-status]').innerText()
		).toContain('Synthetic settings failure');
		expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
		await screenshot('slack-save-error-320');
		expect(await page.evaluate('window.qa.confirmations')).toEqual([]);
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
		server.stop(true);
	}
}, 90_000);
