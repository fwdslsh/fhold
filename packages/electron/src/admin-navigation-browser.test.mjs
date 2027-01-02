import { expect, test } from 'bun:test';
import { launchAdminRenderer } from './admin-browser-harness.ts';
import { defaultStackConfig } from '@fhold/lib';
import { adminRemoteProgress } from './admin-pairing.ts';
import { readRemoteConnection } from '../../lib/src/control-plane/remote.ts';

test('navigation, scoped feedback, logs and Knowledge recover without unrelated global UI', async () => {
	const pairingCode = 'fixture+remote/code=123456789012345678901234567890123456789012345678901234567890';
	const expiresAt = Math.ceil(Date.now() / 1000) + 300;
	const codexPairing = adminRemoteProgress({
		tool: 'codex', stage: 'connection', running: false, enabled: true, output: '',
		connection: readRemoteConnection('codex', JSON.stringify({ manualPairingCode: 'DEMO-1234', pairingCode, expiresAt }))
	});
	expect(JSON.stringify(codexPairing)).not.toContain(pairingCode);
	const bootstrap = `
import {state} from './state.js';
import {render,refreshVisibleStatus} from './snapshot.js';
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
config.assistant.claudeRemote=false;
config.assistant.codexRemote=false;
const snapshot={identity:{ref:{kind:'local-docker',homeDir:'/synthetic-navigation'},name:'Sample',location:'/synthetic-navigation'},lifecycle:known('ready'),services:known([]),deployment:known({warnings:[]}),pendingChanges:known({pending:true}),operations:Object.fromEntries(['host.logs','data.knowledgeUi','host.restart','host.deployment.update','agent.remote','agent.custody'].map(k=>[k,ready])),agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:{},portalMappings:{discord:{users:{}},slack:{users:{}}},portalSecrets:{discord:{},slack:{}}}),connections:known({}),status:known({})},docker:{homeDir:'/synthetic-navigation',configPath:'/synthetic-navigation/state/stack.json',config}};
const qa=window.qa={state,snapshot,open:openDetail,show:showView,knowledgeAttempts:0,logAttempts:0,updates:[],confirmations:[],custodyCalls:[],acceptUpdate:false};
qa.remoteCalls=[];
qa.codexPairing=${JSON.stringify(codexPairing)};
state.api={snapshot:async()=>structuredClone(snapshot),copyText:async(text)=>{qa.copied=text;},openKnowledge:async()=>{if(++qa.knowledgeAttempts===1)throw Error('Knowledge connection failed');await qa.knowledgeGate;},operation:async(name,input)=>{if(name==='agent.remote'){qa.remoteCalls.push(input);if(input.action==='connection')return input.tool==='claude'?{tool:'claude',stage:'connection',connection:{kind:'sign-in-needed'},running:false,enabled:true,output:''}:qa.codexPairing;}if(name==='agent.custody'){qa.custodyCalls.push(input);return {enabled:true,tasks:[],grants:[]};}if(name==='host.logs'){qa.logAttempts++;if(qa.failLogs)throw Error('Log connection failed');return 'Synthetic service output';}throw Error('Unexpected '+name);}};
qa.observeKnowledge=async available=>{
 snapshot.operations['data.knowledgeUi']=available?ready:{support:'supported',availability:{state:'unavailable',reason:'Knowledge is temporarily offline.'}};
 await refreshVisibleStatus();
};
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
	const renderer = await launchAdminRenderer(bootstrap);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 390, height: 844 } });
		page.setDefaultTimeout(6000);
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.qa?.ready);
		expect(await page.locator('#backup-recovery .backup-workspace h3').allTextContents()).toEqual([
			'Automatic backups',
			'Restore'
		]);
		let approve = true;
		page.on('dialog', (dialog) => (approve ? dialog.accept() : dialog.dismiss()));
		// Overview uses observed setup, never live probes or lifecycle reconciliation.
		await page.locator('[data-view="overview"]').click();
		expect(await page.locator('#services').isVisible()).toBe(false);
		expect(await page.locator('#overview-attention').textContent()).toContain(
			'waiting to be applied'
		);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			const value = structuredClone(window.qa.snapshot);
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
		expect(await page.locator('#overview-service-list dt').allTextContents()).toEqual(['Discord']);
		expect(await page.locator('#overview-service-list dd').allTextContents()).toEqual(['Running']);
		expect(await page.locator('#overview-logs-link').isVisible()).toBe(true);
		expect(await page.locator('#view-overview [data-section-target="runtime-services"]').count()).toBe(1);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			renderOverview({
				agent: { access: { state: 'not-inspected' } },
				services: { state: 'unavailable' },
				pendingChanges: { state: 'known', value: { pending: false } }
			});
		});
		expect(await page.locator('#overview-service-count').textContent()).toBe('Unavailable');
		expect(await page.locator('#overview-service-list').isHidden()).toBe(true);
		expect(await page.locator('#overview-logs-link').isHidden()).toBe(true);
		expect(await page.locator('#overview-attention').isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			renderOverview({
				agent: { models: { state: 'known', value: { provider: 'native', model: 'native-model' } } },
				apps: { status: { state: 'known', value: { slack: { configured: true, running: true } } } }
			});
		});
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
		// Stopped is a problem state on Apps too: the same warning tone as Services.
		expect(
			await page.evaluate(() => document.getElementById('opencode-connection-status').className)
		).toBe('status-badge warning');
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
		await page.evaluate(async () => {
			const { renderConnectionStatus } = await import('./connections.js');
			const value = structuredClone(window.qa.snapshot);
			value.services = {
				state: 'known',
				value: ['assistant', 'discord', 'slack'].map((name) => ({
					name, state: 'running', health: 'starting'
				}))
			};
			renderConnectionStatus(value);
		});
		for (const app of ['opencode', 'discord', 'slack']) {
			const badge = page.locator(`#${app}-connection-status`);
			expect(await badge.textContent()).toBe('Starting');
			expect(await badge.getAttribute('class')).toBe('status-badge neutral');
		}

		// Common Overview actions reuse native operations. Cancelling an update
		// must never deploy; opening a client/task page only inspects the runtime.
		expect(await page.locator('#overview-update').isHidden()).toBe(true);
		await page.locator('#overview-update').evaluate((button) => button.dispatchEvent(new MouseEvent('click')));
		expect(await page.evaluate(() => window.qa.confirmations)).toEqual([]);
		await page.evaluate(async () => {
			const { render } = await import('./snapshot.js');
			const service = { name: 'assistant', state: 'running', health: 'healthy',
				image: 'fwdslsh/fhold-assistant:0.5.0-beta.2',
				imageProvenance: { updateCandidate: { reference: 'fwdslsh/fhold-assistant:0.5.0-beta.3', source: 'bundled release' } },
				warnings: ['Converse plugin is warming up; the next health check will retry.'] };
			window.qa.snapshot.services.value = [service];
			window.qa.snapshot.pendingChanges.value.pending = false;
			render(window.qa.snapshot);
		});
		expect(await page.locator('#overview-startup-notice').innerText()).toBe('Converse is starting…');
		expect(await page.locator('#overview-attention').isHidden()).toBe(true);
		expect(await page.locator('#assistant-summary').innerText()).toBe('Running');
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
		await page.evaluate(async () => {
			window.qa.snapshot.docker.config.assistant.claudeRemote = true;
			window.qa.snapshot.docker.config.assistant.codexRemote = true;
			const { render } = await import('./snapshot.js');
			render(window.qa.snapshot);
		});
		await page.locator('#overview-claude').click();
		await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
		expect(await page.locator('#remote-stage').innerText()).toBe('Sign in to Claude Code to connect.');
		expect(await page.locator('#remote-output').isHidden()).toBe(true);
		await page.getByRole('button', { name: 'Sign in', exact: true }).click();
		expect(await page.locator('#remote-trust').isVisible()).toBe(true);
		await page.locator('#remote-cancel').click();
		await page.locator('#overview-codex').click();
		const qr = page.getByRole('img', { name: 'Codex pairing QR code' });
		await qr.waitFor();
		expect(await qr.evaluate((canvas) => {
			const colors = canvas.getContext('2d');
			const sample = (position) => colors.getImageData(position, position, 1, 1).data[0];
			return canvas.width >= 200 && canvas.width === canvas.height &&
				sample(0) === 255 && sample(Math.floor(canvas.width / (window.qa.codexPairing.connection.qr.length + 8)) * 4) === 0;
		})).toBe(true);
		if (process.env.FH_TEST_PAIRING_QR) await qr.screenshot({ path: process.env.FH_TEST_PAIRING_QR });
		await page.getByRole('button', { name: 'Copy code' }).click();
		expect(await page.evaluate(() => window.qa.copied)).toBe('DEMO-1234');
		expect(await page.locator('#remote-dialog details:visible').count()).toBe(0);
		await page.locator('#remote-cancel').click();
		expect(await page.locator('#remote-pairing-code').textContent()).toBe('');
		expect(await page.locator('#remote-pairing-qr').evaluate((canvas) => canvas.width)).toBe(1);
		await page.evaluate(() => {
			window.qa.codexPairing.connection.expiresAt = Math.ceil(Date.now() / 1000) + 1;
		});
		await page.locator('#overview-codex').click();
		await qr.waitFor();
		await page.getByText('This code expired.', { exact: true }).waitFor();
		expect(await qr.isHidden()).toBe(true);
		expect(await page.locator('#remote-pairing-code').textContent()).toBe('');
		await page.locator('#remote-cancel').click();
		expect(await page.evaluate(() => window.qa.remoteCalls.filter((call) => call.action !== 'connection'))).toEqual([]);
		await page.evaluate(() => {
			window.qa.snapshot.docker.config.assistant.claudeRemote = false;
			window.qa.snapshot.docker.config.assistant.codexRemote = false;
		});
		for (const width of [1280, 390, 320]) {
			await page.setViewportSize({ width, height: 700 });
			for (const tool of ['claude', 'codex']) {
				const shortcut = page.locator('#overview-' + tool);
				await shortcut.click();
				expect(await page.locator('#remote-dialog').isVisible()).toBe(true);
				expect(await page.locator('#remote-heading').innerText()).toContain(
					tool === 'claude' ? 'Claude' : 'Codex'
				);
				expect(await page.locator('#view-overview').isVisible()).toBe(true);
				await page.locator('#remote-cancel').click();
				await page.locator('#remote-dialog').waitFor({ state: 'hidden' });
				expect(await shortcut.evaluate((button) => button === document.activeElement)).toBe(true);
			}
			await page.locator('#overview-tasks').click();
			expect(await page.locator('#custody-panel').isVisible()).toBe(true);
			await page.getByRole('button', { name: 'Back to Overview', exact: true }).click();
			await page.waitForFunction(() => !document.querySelector('#view-overview').hidden);
		}
		expect(await page.evaluate(() => window.qa.custodyCalls)).toEqual([
			{ action: 'inspect' },
			{ action: 'inspect' },
			{ action: 'inspect' }
		]);
		expect(await page.evaluate(() => window.qa.nativeChanges)).toEqual([]);
		// An unsupported host has nothing to configure under these shortcuts.
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			const hosted = structuredClone(window.qa.snapshot);
			for (const operation of ['agent.remote', 'agent.custody'])
				hosted.operations[operation] = { support: 'unsupported', reason: 'Unavailable on this host' };
			renderOverview(hosted);
		});
		expect(await page.locator('#overview-claude').isHidden()).toBe(true);
		expect(await page.locator('#overview-services-link').isVisible()).toBe(true);
		await page.evaluate(async () => {
			const { renderOverview } = await import('./overview.js');
			renderOverview(window.qa.snapshot);
		});
		expect(await page.locator('#overview-claude').isVisible()).toBe(true);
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
		for (const width of [1280, 768, 390, 320]) {
			await page.setViewportSize({ width, height: 700 });
			await page.locator('[data-view="overview"]').click();
			expect(
				await page.evaluate(() => {
					const nav = document.querySelector('#mobile-navigation').getBoundingClientRect();
					const workspace = document.querySelector('.workspace').getBoundingClientRect();
					const items = [...document.querySelectorAll('#primary-nav .nav-item')];
					return (
						nav.right <= workspace.left && workspace.right <= innerWidth &&
						items.every((item) => {
							const box = item.getBoundingClientRect();
							return box.width >= 44 && box.height >= 44 &&
								box.left >= nav.left && box.right <= nav.right;
						})
					);
				})
			).toBe(true);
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
		await page.evaluate(() => window.qa.open('runtime-recovery'));
		await page.getByRole('link', { name: 'Backup and recovery', exact: true }).click();
		expect(await page.getByRole('button', { name: 'Back to System', exact: true }).isVisible()).toBe(
			true
		);
		expect(await page.getByRole('button', { name: 'Back to Automatic backups', exact: true }).count()).toBe(
			0
		);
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
		await page.waitForFunction(() => window.qa.logAttempts === 1);
		expect(await page.locator('#logs').inputValue()).toContain('Synthetic service output');
		expect(await page.locator('#logs-scope').textContent()).toContain('Services');
		await page.evaluate(() => {
			window.qa.failLogs = true;
		});
		await page.locator('#load-logs').click();
		await page.waitForFunction(() => window.qa.logAttempts === 2);
		expect(await page.locator('#logs-scope').textContent()).toContain('Previous output');
		// One error with its retry; the earlier output stays in place.
		expect(await page.locator('#logs-error-message').textContent()).toBe(
			'Logs could not be loaded. Log connection failed'
		);
		expect(await page.locator('#recent-logs [role=alert]:visible').count()).toBe(1);
		expect(await page.locator('#logs').isVisible()).toBe(true);
		await page.evaluate(() => {
			window.qa.failLogs = false;
		});
		await page.locator('#retry-logs').click();
		await page.waitForFunction(() => window.qa.logAttempts === 3);
		await page.waitForFunction(() => document.querySelector('#logs-error').hidden);
		expect(await page.locator('#logs').inputValue()).toContain('Synthetic service output');
		await page.evaluate(() => {
			void window.qa.slow();
		});
		expect(await page.locator('[data-view="system"]').isEnabled()).toBe(true);
		expect(await page.locator('#instance-picker').isDisabled()).toBe(true);
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="model-settings"]').click();
		await page.evaluate(() => window.qa.reject(Error('Task observation failed')));
		await page.waitForFunction(() => !window.qa.state.operationInFlight);
		expect(await page.locator('#notice').isVisible()).toBe(false);
		expect(await page.locator('#model-settings').textContent()).not.toContain(
			'Task observation failed'
		);
		await page.locator('[data-view="knowledge"]').click();
		await page.waitForFunction(() => !window.qa.state.knowledgeOpening);
		expect(await page.locator('#knowledge-message').textContent()).toBe(
			'Knowledge connection failed'
		);
		expect(await page.locator('#notice').isVisible()).toBe(false);
		await page.locator('#knowledge-retry').focus();
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => !window.qa.state.knowledgeOpening);
		expect(await page.locator('#knowledge-status').isVisible()).toBe(false);
		expect(await page.evaluate(() => document.activeElement?.getAttribute('data-view'))).toBe(
			'knowledge'
		);
		expect(await page.evaluate(() => window.qa.knowledgeAttempts)).toBe(2);
		expect(await page.locator('#knowledge-viewport').isVisible()).toBe(true);
		await page.evaluate(() => window.qa.observeKnowledge(false));
		expect(await page.locator('#knowledge-fields-unavailable').innerText()).toBe(
			'Knowledge is temporarily offline.'
		);
		expect(await page.locator('#knowledge-viewport').isHidden()).toBe(true);
		await page.evaluate(() => {
			window.qa.knowledgeGate = new Promise((resolve) => (window.qa.finishKnowledge = resolve));
			return window.qa.observeKnowledge(true);
		});
		expect(await page.evaluate(() => window.qa.knowledgeAttempts)).toBe(3);
		await page.evaluate(async () => {
			await window.qa.observeKnowledge(false);
			window.qa.finishKnowledge();
		});
		await page.waitForFunction(() => !window.qa.state.knowledgeOpening);
		expect(await page.locator('#knowledge-viewport').isHidden()).toBe(true);
		expect(await page.locator('#knowledge-status').isHidden()).toBe(true);
		await page.evaluate(() => window.qa.observeKnowledge(true));
		await page.locator('#knowledge-viewport').waitFor();
		expect(await page.evaluate(() => window.qa.knowledgeAttempts)).toBe(4);
		await page.setViewportSize({ width: 320, height: 844 });
		await page.evaluate(() => document.fonts.ready);
		// The restored phone rail keeps accessible names on its icon buttons.
		expect(
			await page.evaluate(() =>
				[...document.querySelectorAll('#primary-nav .nav-item')].map(
					(button) => button.getAttribute('aria-label') || button.textContent.trim()
				)
			)
		).toEqual(['Overview', 'Apps', 'Knowledge', 'System']);
		expect(
			await page.locator('#primary-nav .nav-item svg[aria-hidden=true]').count()
		).toBe(4);
		expect(await page.getByRole('button', { name: 'Knowledge', exact: true }).isVisible()).toBe(
			true
		);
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
		expect(
			await page.evaluate(
				() => {
					const nav = document.querySelector('#mobile-navigation').getBoundingClientRect();
					const workspace = document.querySelector('.workspace').getBoundingClientRect();
					return document.documentElement.scrollWidth <= innerWidth &&
					nav.right <= workspace.left && nav.bottom <= innerHeight &&
					[...document.querySelectorAll('#primary-nav .nav-item')].every((button) => {
						const rect = button.getBoundingClientRect();
						return (
							rect.width >= 44 &&
							rect.height >= 44 &&
							rect.left >= nav.left &&
							rect.right <= nav.right
						);
					});
				}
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
		await page.locator('[data-view="system"]').click();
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
		await renderer.close();
	}
}, 30000);
