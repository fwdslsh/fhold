import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { defaultStackConfig } from '@fhold/lib';

test('navigation, scoped feedback, logs and Knowledge recover without unrelated global UI', async () => {
	const admin = join(import.meta.dir, '../admin');
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="navigation-qa.js"'
	);
	const bootstrap = `
import {state} from './state.js';
import {render} from './snapshot.js';
import {bindUiEvents,showView,operation} from './ui.js';
import {openDetail} from './navigation.js';
import {bindInstanceEvents,prepareSetupTarget} from './instances.js';
import {bindAdminSettingsEvents} from './settings.js';
import {bindBackupEvents} from './backup.js';
import {bindAccessEvents} from './access.js';
import {bindRemoteEvents} from './remote.js';
import {bindRuntimeEvents} from './runtime.js';
import {bindCustodyEvents} from './custody.js';
import {bindProvidersEvents} from './providers.js';
import {chooseManagedDirectory} from './directories.js';
const known=value=>({state:'known',value});
const ready={support:'supported',availability:{state:'ready'}};
const config=${JSON.stringify(defaultStackConfig())};
const snapshot={identity:{ref:{kind:'local-docker',homeDir:'/synthetic-navigation'},name:'Sample',location:'/synthetic-navigation'},lifecycle:known('ready'),services:known([]),deployment:known({warnings:[]}),pendingChanges:known({pending:true}),operations:Object.fromEntries(['host.logs','data.knowledgeUi','host.restart','host.deployment.update','agent.remote','agent.custody'].map(k=>[k,ready])),agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:{},portalMappings:{discord:{users:{}},slack:{users:{}}},portalSecrets:{discord:{},slack:{}}}),connections:known({}),status:known({})},docker:{homeDir:'/synthetic-navigation',configPath:'/synthetic-navigation/state/stack.json',config}};
const qa=window.qa={state,snapshot,open:openDetail,show:showView,knowledgeAttempts:0,logAttempts:0,updates:[],confirmations:[],custodyCalls:[],acceptUpdate:false};
state.api={snapshot:async()=>snapshot,openKnowledge:async()=>{if(++qa.knowledgeAttempts===1)throw Error('Knowledge connection failed');},operation:async(name,input)=>{if(name==='agent.custody'){qa.custodyCalls.push(input);return {enabled:true,tasks:[],grants:[]};}if(name==='host.logs'){qa.logAttempts++;if(qa.failLogs)throw Error('Log connection failed');return 'Synthetic service output';}throw Error('Unexpected '+name);}};
state.api.confirmRestart=async action=>{qa.confirmations.push(action);return qa.acceptUpdate;};state.api.update=async input=>{qa.updates.push(input);return {snapshot,outcome:{state:'completed'}};};
qa.nativeChanges=[];qa.prepare=prepareSetupTarget;qa.chooseFolder=async()=>{state.installConnection={id:'ssh',label:'Synthetic'};qa.folderResult=await chooseManagedDirectory('new-instance');state.installConnection=undefined;qa.folderClosed=true;};
Object.assign(state.api,{
welcome:async()=>({instancesDirectory:'/synthetic',recentInstances:[],defaultInstance:{kind:'local',homeDir:'/synthetic-navigation',available:true}}),
hostingDirectory:async()=>({path:'/synthetic',directories:[]}),hostingConnections:async()=>[{id:'local',kind:'local-docker',label:'This computer'}],hostingInstances:async()=>[],installationReadiness:async()=>({ok:true}),
appSettings:async()=>({settings:{updates:{channel:'stable',automatic:false}},update:{supported:false,phase:'idle',version:'test'}}),desktopStatus:async()=>({supported:false}),
prepareNewInstance:async target=>{qa.nativeChanges.push({prepare:target});},openInstance:async target=>{qa.nativeChanges.push({restore:target});},closeInstance:async()=>{qa.nativeChanges.push({close:true});}
});
qa.slow=()=>operation('Checking task',()=>new Promise((resolve,reject)=>{qa.finish=resolve;qa.reject=reject;}),'Checked',{statusTarget:document.querySelector('#load-logs')});
bindUiEvents();bindInstanceEvents();bindAdminSettingsEvents();bindBackupEvents();bindAccessEvents();bindRemoteEvents();bindProvidersEvents();bindRuntimeEvents();bindCustodyEvents();render(snapshot);showView('system');qa.ready=true;
`;
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (path === '/navigation-qa.js')
				return new Response(bootstrap, { headers: { 'content-type': 'text/javascript' } });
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
		const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
		page.setDefaultTimeout(6000);
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(`http://127.0.0.1:${server.port}`);
		await page.waitForFunction('window.qa?.ready');
		expect(await page.locator('#backup-recovery .task-section > h3').allTextContents()).toEqual([
			'Restore',
			'Transfer content'
		]);
		let approve = true;
		page.on('dialog', (dialog) => (approve ? dialog.accept() : dialog.dismiss()));
		// Overview uses observed setup, never live probes or lifecycle reconciliation.
		await page.locator('[data-view="overview"]').click();
		expect(await page.locator('#services').isVisible()).toBe(false);
		expect(await page.locator('#overview-model-name').textContent()).toBe('Not inspected');
		expect(await page.locator('#overview-attention').textContent()).toContain(
			'waiting to be applied'
		);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			window.qa.state.providersLoaded = true;
			window.qa.state.providerCurrentModel = { provider: 'sample', model: 'small' };
			window.qa.state.providerSummaries = [
				{ id: 'sample', name: 'Sample AI', models: [{ id: 'small', name: 'Small model' }] }
			];
			const value = structuredClone(window.qa.snapshot);
			value.agent.access = { state: 'known', value: {} };
			value.services = {
				state: 'known',
				value: [
					{ name: 'assistant', state: 'stopped' },
					{ name: 'discord', state: 'running' }
				]
			};
			value.docker.config.portals.discord.enabled = true;
			renderOverview(value);
		});
		expect(await page.locator('#overview-model-name').textContent()).toBe('Small model');
		expect(await page.locator('#overview-model-provider').textContent()).toBe('Sample AI');
		expect(await page.locator('#overview-attention').textContent()).toContain(
			'assistant is stopped'
		);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			renderOverview({
				agent: { access: { state: 'not-inspected' } },
				services: { state: 'unavailable' },
				pendingChanges: { state: 'known', value: { pending: false } }
			});
		});
		expect(await page.locator('#overview-model-name').textContent()).toBe('Not inspected');
		expect(await page.locator('#overview-model-action-label').textContent()).toBe('Details');
		expect(await page.locator('#overview-attention').textContent()).toContain(
			'Service status is unavailable'
		);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			renderOverview({
				agent: { models: { state: 'known', value: { provider: 'native', model: 'native-model' } } },
				apps: { status: { state: 'known', value: { slack: { configured: true, running: true } } } }
			});
		});
		expect(await page.locator('#overview-model-name').textContent()).toBe('native-model');
		expect(await page.locator('#overview-attention').isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { renderConnectionStatus } = await import('./connections.js');
			const value = structuredClone(window.qa.snapshot);
			value.apps.connections = {
				state: 'known',
				value: { opencode: { url: 'http://assistant.example' } }
			};
			value.services = { state: 'known', value: [{ name: 'assistant', state: 'stopped' }] };
			renderConnectionStatus(value);
		});
		expect(await page.locator('#overview-opencode-link').isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { renderConnectionStatus } = await import('./connections.js');
			const value = structuredClone(window.qa.snapshot);
			value.apps.connections = {
				state: 'known',
				value: { opencode: { url: 'http://assistant.example' } }
			};
			value.services = { state: 'known', value: [{ name: 'assistant', state: 'running' }] };
			renderConnectionStatus(value);
		});
		expect(await page.locator('#overview-opencode-link').isVisible()).toBe(true);

		// Common Overview actions reuse native operations. Cancelling an update
		// must never deploy; opening a client/task page only inspects the runtime.
		await page.locator('#overview-update').click();
		expect(await page.evaluate(() => window.qa.confirmations)).toEqual(['update']);
		expect(await page.evaluate(() => window.qa.updates)).toEqual([]);
		await page.evaluate(() => {
			window.qa.acceptUpdate = true;
		});
		await page.locator('#overview-update').click();
		await page.waitForFunction(
			() => window.qa.updates.length === 1 && !window.qa.state.operationInFlight
		);
		expect(await page.evaluate(() => window.qa.updates)).toEqual([{ confirmed: true }]);
		for (const width of [1280, 390, 320]) {
			await page.setViewportSize({ width, height: 700 });
			for (const [shortcut, destination] of [
				['overview-claude', 'claude-remote-page'],
				['overview-codex', 'codex-connection'],
				['overview-tasks', 'custody-panel']
			]) {
				await page.locator('#' + shortcut).click();
				expect(await page.locator('#' + destination).isVisible()).toBe(true);
				await page.getByRole('button', { name: 'Back to Overview', exact: true }).click();
				await page.waitForFunction(() => !document.querySelector('#view-overview').hidden);
			}
		}
		expect(await page.evaluate(() => window.qa.custodyCalls)).toEqual([
			{ action: 'inspect' },
			{ action: 'inspect' },
			{ action: 'inspect' }
		]);
		expect(await page.evaluate(() => window.qa.nativeChanges)).toEqual([]);
		await page.evaluate(async () => {
			const { renderRuntimeControls } = await import('./runtime.js');
			const value = structuredClone(window.qa.snapshot);
			value.operations['host.deployment.update'] = {
				support: 'unsupported',
				reason: 'Unsupported host'
			};
			renderRuntimeControls(value);
		});
		expect(await page.locator('#overview-update').isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { renderRuntimeControls } = await import('./runtime.js');
			const value = structuredClone(window.qa.snapshot);
			value.operations['host.deployment.update'] = {
				support: 'supported',
				availability: { state: 'unavailable', reason: 'Host is offline.' }
			};
			renderRuntimeControls(value);
		});
		expect(await page.locator('#overview-update').isVisible()).toBe(true);
		expect(await page.locator('#overview-update').isDisabled()).toBe(true);
		expect(await page.locator('#overview-update-help').innerText()).toBe('Host is offline.');

		await page.evaluate(async () => {
			const { renderRuntimeControls } = await import('./runtime.js');
			renderRuntimeControls(window.qa.snapshot);
		});

		// The same detail returns to its actual origin, on desktop and phone. Back
		// consumes history instead of adding another copy of the parent destination.
		for (const width of [1280, 390, 320]) {
			await page.setViewportSize({ width, height: 700 });
			await page.locator('[data-view="overview"]').click();
			if (width < 900) {
				expect(
					await page.evaluate(() => {
						const nav = document.querySelector('#primary-nav').getBoundingClientRect();
						const workspace = document.querySelector('.workspace').getBoundingClientRect();
						return workspace.bottom <= nav.top && nav.bottom <= innerHeight + 1;
					})
				).toBe(true);
			}
			await page.locator('#overview-services-link').click();
			await page.getByRole('button', { name: 'Back to Overview', exact: true }).click();
			await page.waitForFunction(() => !document.querySelector('#view-overview').hidden);
			await page.locator('[data-view="system"]').click();
			await page.locator('[data-detail-target="backup-recovery"]').click();
			await page.getByRole('button', { name: 'Back to System', exact: true }).click();
			await page.waitForFunction(() => document.querySelector('#backup-recovery').hidden);
			await page.goBack();
			await page.waitForFunction(() => !document.querySelector('#view-overview').hidden);
		}
		await page.locator('#overview-services-link').click();
		expect(await page.locator('#runtime-services').isVisible()).toBe(true);
		await page.getByRole('button', { name: 'Back to Overview', exact: true }).click();
		await page.waitForFunction(() => !document.querySelector('#view-overview').hidden);
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="keepalive-settings"]').click();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		expect(
			await page.getByRole('button', { name: 'Back to System', exact: true }).isVisible()
		).toBe(true);
		expect(await page.locator('#page-location button').count()).toBe(1);
		expect(
			await page.locator('#page-location button').evaluate((button) => {
				const style = getComputedStyle(button);
				return style.display !== 'none' && button.getBoundingClientRect().height >= 44;
			})
		).toBe(true);
		await page.goBack();
		await page.waitForFunction(() => document.querySelector('#keepalive-settings').hidden);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		await page.goForward();
		await page.waitForFunction(() => !document.querySelector('#keepalive-settings').hidden);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		// Browser Back cancels native dialogs, clearing their private fields before leaving.
		for (const dialogId of ['permissions-dialog', 'remote-dialog']) {
			await page.evaluate((id) => {
				document.querySelector('#remote-answer').value = 'synthetic-private-answer';
				document.getElementById(id).showModal();
			}, dialogId);
			await page.goBack();
			await page.waitForFunction(() => document.querySelector('#keepalive-settings').hidden);
			expect(await page.locator('#' + dialogId).evaluate((dialog) => dialog.open)).toBe(false);
			if (dialogId === 'remote-dialog')
				expect(await page.locator('#remote-answer').inputValue()).toBe('');
			await page.goForward();
			await page.waitForFunction(() => !document.querySelector('#keepalive-settings').hidden);
		}
		await page.evaluate(() => {
			void window.qa.chooseFolder();
		});
		await page.waitForFunction(() => document.querySelector('#remote-directory-dialog').open);
		await page.goBack();
		await page.waitForFunction(() => window.qa.folderClosed);
		expect(await page.evaluate(() => window.qa.folderResult)).toBeUndefined();
		await page.goForward();
		await page.waitForFunction(() => !document.querySelector('#keepalive-settings').hidden);
		await page.evaluate(() => {
			window.qa.state.activeOAuth = { provider: 'synthetic' };
			document.querySelector('#oauth-code').value = 'synthetic-code';
		});
		await page.goBack();
		await page.waitForFunction(() => document.querySelector('#keepalive-settings').hidden);
		expect(await page.evaluate(() => window.qa.state.activeOAuth)).toBeNull();
		expect(await page.locator('#oauth-code').inputValue()).toBe('');
		await page.goForward();
		await page.waitForFunction(() => !document.querySelector('#keepalive-settings').hidden);
		await page.evaluate(() => {
			window.qa.state.operationInFlight = true;
		});
		await page.goBack();
		await page.waitForFunction(() => document.querySelector('#keepalive-settings').hidden);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		await page.goForward();
		await page.waitForFunction(
			() => history.state?.fholdNavigation?.detail === 'keepalive-settings'
		);
		await page.waitForFunction(() => !document.querySelector('#keepalive-settings').hidden);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		await page.evaluate(() => {
			window.qa.state.operationInFlight = false;
		});
		// Home is a real screen in history, not a hidden assistant view with a changed phase.
		await page.locator('#instance-picker').click();
		await page.waitForFunction(() => !document.querySelector('#instance-welcome').hidden);
		await page.goBack();
		await page.waitForFunction(() => document.querySelector('#instance-welcome').hidden);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		expect(await page.evaluate(() => document.body.dataset.phase)).toBe('ready');
		await page.goForward();
		await page.waitForFunction(() => !document.querySelector('#instance-welcome').hidden);
		await page.locator('#library-back').click();
		await page.waitForFunction(() => document.querySelector('#instance-welcome').hidden);
		expect(await page.evaluate(() => document.body.dataset.phase)).toBe('ready');
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		await page.locator('#app-shell [data-admin-settings]').click();
		await page.goBack();
		await page.waitForFunction(() => !window.qa.state.adminSettingsOpen);
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		expect(await page.locator('#app-shell').evaluate((e) => e.inert)).toBe(false);
		await page.goForward();
		await page.waitForFunction(() => window.qa.state.adminSettingsOpen);
		await page.locator('#admin-settings-back').click();
		await page.locator('#instance-picker').click();
		await page.waitForFunction(() => !document.querySelector('#instance-welcome').hidden);
		await page.locator('#instance-welcome [data-admin-settings]').first().click();
		await page.goBack();
		await page.waitForFunction(() => !window.qa.state.adminSettingsOpen);
		expect(await page.locator('#instance-welcome').isVisible()).toBe(true);
		// Browser Back asks before discarding setup edits; Forward opens a fresh entry without writes.
		await page.locator('#begin-new-instance').click();
		await page.waitForFunction(() => !document.querySelector('#install-section').hidden);
		await page.locator('#install-instance-name').fill('private-draft');
		approve = false;
		await page.goBack();
		await page.waitForFunction(() => history.state?.fholdNavigation?.setup === 'install');
		expect(await page.locator('#install-instance-name').inputValue()).toBe('private-draft');
		expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain('private-draft');
		approve = true;
		await page.goBack();
		await page.waitForFunction(() => !document.querySelector('#instance-welcome').hidden);
		await page.goForward();
		await page.waitForFunction(() => !document.querySelector('#install-section').hidden);
		expect(await page.locator('#install-instance-name').inputValue()).toBe('personal-agent');
		expect(await page.evaluate(() => window.qa.nativeChanges)).toEqual([]);
		await page.locator('#install-cancel').click();
		await page.waitForFunction(() => !document.querySelector('#instance-welcome').hidden);
		await page.locator('#begin-instance-import').click();
		await page.waitForFunction(() => !document.querySelector('#instance-import-section').hidden);
		await page.evaluate(() =>
			window.qa.prepare({ kind: 'local', homeDir: '/synthetic-preview-target' })
		);
		await page.goBack();
		await page.waitForFunction(
			() =>
				!document.querySelector('#instance-welcome').hidden && !window.qa.state.operationInFlight
		);
		expect(await page.evaluate(() => window.qa.nativeChanges)).toEqual([
			{ prepare: { kind: 'local', homeDir: '/synthetic-preview-target' } },
			{ restore: { kind: 'local', homeDir: '/synthetic-navigation' } }
		]);
		await page.locator('#library-back').click();
		await page.waitForFunction(() => document.querySelector('#instance-welcome').hidden);
		await page.locator('[data-view="connections"]').click();
		await page.locator('[data-view="system"]').click();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		expect(await page.locator('#pending-restart, #apply-pending-restart').count()).toBe(0);
		await page.evaluate(() => window.qa.open('recent-logs'));
		await page.waitForFunction('window.qa.logAttempts===1');
		expect(await page.locator('#logs').inputValue()).toContain('Synthetic service output');
		expect(await page.locator('#logs-scope').textContent()).toContain('Services');
		await page.evaluate(() => {
			window.qa.failLogs = true;
		});
		await page.locator('#load-logs').click();
		await page.waitForFunction('window.qa.logAttempts===2');
		expect(await page.locator('#logs-scope').textContent()).toContain('Previous output');
		expect(await page.locator('#recent-logs [data-action-status]').textContent()).toContain(
			'Log connection failed'
		);
		await page.evaluate(() => {
			void window.qa.slow();
		});
		expect(await page.locator('[data-view="provider"]').isEnabled()).toBe(true);
		expect(await page.locator('#instance-picker').isDisabled()).toBe(true);
		await page.locator('[data-view="provider"]').click();
		await page.evaluate(() => window.qa.reject(Error('Task observation failed')));
		await page.waitForFunction('!window.qa.state.operationInFlight');
		expect(await page.locator('#notice').isVisible()).toBe(false);
		expect(await page.locator('#view-provider').textContent()).not.toContain(
			'Task observation failed'
		);
		await page.locator('[data-view="knowledge"]').click();
		await page.waitForFunction('!window.qa.state.knowledgeOpening');
		expect(await page.locator('#knowledge-message').textContent()).toBe(
			'Knowledge connection failed'
		);
		expect(await page.locator('#notice').isVisible()).toBe(false);
		await page.locator('#knowledge-retry').click();
		await page.waitForFunction('!window.qa.state.knowledgeOpening');
		expect(await page.locator('#knowledge-status').isVisible()).toBe(false);
		expect(await page.evaluate(() => window.qa.knowledgeAttempts)).toBe(2);
		await page.setViewportSize({ width: 320, height: 844 });
		await page.evaluate(() => document.fonts.ready);
		expect(
			await page
				.locator('#primary-nav [data-view="knowledge"] > span:not(.nav-icon)')
				.evaluate(
					(label) =>
						label.getBoundingClientRect().height <=
						parseFloat(getComputedStyle(label).lineHeight) + 1
				)
		).toBe(true);
		await page.evaluate(() => {
			document.documentElement.style.fontSize = '32px';
		});
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="keepalive-settings"]').click();
		expect(
			await page.evaluate(() => {
				const header = document.querySelector('.app-header').getBoundingClientRect();
				const breadcrumb = document.querySelector('#page-location button').getBoundingClientRect();
				return breadcrumb.top >= header.bottom;
			})
		).toBe(true);
		await page.waitForFunction(
			() =>
				document.querySelector('.workspace').getBoundingClientRect().bottom <=
				document.querySelector('#primary-nav').getBoundingClientRect().top
		);
		expect(
			await page.evaluate(() =>
				[...document.querySelectorAll('#primary-nav .nav-item')].every((button) => {
					const rect = button.getBoundingClientRect();
					const text = button.querySelector('span:not(.nav-icon)').getBoundingClientRect();
					return (
						text.left >= rect.left &&
						text.right <= rect.right &&
						button.scrollWidth <= button.clientWidth
					);
				})
			)
		).toBe(true);
		// Settings is a round trip from the current task, not a fresh visit to its
		// index. Preserve the internal phone scroller through Done and browser Back.
		await page.evaluate(() => {
			document.documentElement.style.fontSize = '16px';
		});
		await page.setViewportSize({ width: 390, height: 568 });
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="recent-logs"]').click();
		await page.locator('#logs').scrollIntoViewIfNeeded();
		const taskScroll = await page.locator('#workspace').evaluate((node) => node.scrollTop);
		expect(taskScroll).toBeGreaterThan(0);
		for (const exit of ['done', 'back']) {
			await page.locator('#app-shell [data-admin-settings]').click();
			if (exit === 'done') await page.locator('#admin-settings-back').click();
			else await page.goBack();
			await page.waitForFunction(() => !history.state?.fholdNavigation?.settings);
			await page.waitForFunction(
				(top) => Math.abs(document.querySelector('#workspace').scrollTop - top) < 1,
				taskScroll
			);
			expect(await page.locator('#recent-logs').isVisible()).toBe(true);
		}
		await page.locator('[data-view="overview"]').click();
		expect(await page.locator('#workspace').evaluate((node) => node.scrollTop)).toBe(0);
		await page.locator('[data-view="provider"]').click();
		expect(await page.locator('#workspace').evaluate((node) => node.scrollTop)).toBe(0);
		// Jumping past Settings' origin must restore the destination's index,
		// not preserve whichever editor happened to be mounted below Settings.
		await page.locator('[data-view="connections"]').click();
		await page.locator('[data-detail-target="discord-connection"]').click();
		await page.locator('#app-shell [data-admin-settings]').click();
		await page.evaluate(() => history.go(-2));
		await page.waitForFunction(
			() => !history.state?.fholdNavigation?.settings && !history.state?.fholdNavigation?.detail
		);
		await page.waitForFunction(() => document.querySelector('#discord-connection').hidden);
		expect(await page.locator('#view-connections > [data-navigation-index]').isVisible()).toBe(
			true
		);
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
		server.stop(true);
	}
}, 30000);
