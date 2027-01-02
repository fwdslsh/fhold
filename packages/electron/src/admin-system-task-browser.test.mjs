import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.ts';

// Focused real-DOM task transitions with synthetic native services. Snapshot
// rendering is isolated here; the provider browser suite covers full integration.
test('System tasks preserve native boundaries and provide coherent completion and cancellation', async () => {
	const bootstrap = `
import {state} from './state.js';
import {bindUiEvents, captureDirtyForms, restoreDirtyForms} from './ui.js';
import {bindConfigurationEvents, loadDeploymentSettings} from './configuration.js';
import {bindRecoveryEvents, renderRecovery} from './recovery.js';
import {bindCustodyEvents} from './custody.js';
import {bindKeyEvents} from './keys.js';
import {renderCredentials} from './access.js';
import {bindBackupEvents} from './backup.js';
import {openDetail} from './navigation.js';
const known=value=>({state:'known',value});
const operations=Object.fromEntries(['host.deployment.inspect','host.deployment.prepare','host.deployment.discard','host.stop','host.start','data.recovery.inspect','data.recovery.status','data.recovery.save','data.recovery.initialize','data.recovery.restore','data.recovery.package','agent.custody','apps.credentials.rotate','apps.credentials.revealKey','data.backup'].map(key=>[key,{support:'supported',availability:{state:'ready'}}]));
const settings={enabled:true,destination:'file:///backup',authentication:'connection-string',clientId:'',instanceId:'synthetic',intervalSeconds:60,maxUnsavedSeconds:300,operationTimeoutSeconds:60};
const snapshot={identity:{ref:{kind:'ssh-docker',connectionId:'lab',remoteHome:'/old'},name:'Synthetic',location:'/old'},operations,lifecycle:known('ready'),pendingChanges:known({pending:false}),services:known([{name:'assistant',state:'running'}]),deployment:known({warnings:[]}),agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:{bot:{policy:'read'}},portalMappings:{discord:{default:'bot',users:{}},slack:{users:{}}},portalSecrets:{}})},data:{recovery:known({digest:'saved-digest',settings,selection:{paths:[],sqlite:[],excludePaths:[],externalMounts:[],recoverMounts:[]}})}};
const deployment={environment:{FH_KEEPALIVE_MODE:'off',FH_KEEPALIVE_URL:'',FH_KEEPALIVE_AUTH:'none',FH_TIMEZONE:'UTC'},containers:[{name:'assistant',image:'fhold:1.0.0'}],pending:{environment:{FH_TIMEZONE:'Europe/London'}}};
window.qa={state,snapshot,deployment,calls:[],credentials:[],open:openDetail,confirm:true,failRead:false,renderRecovery,loadDeploymentSettings};
state.currentSnapshot=snapshot;state.currentView='system';
state.api={snapshot:async()=>{if(window.qa.failRead)throw Error('Synthetic read failure');return snapshot;},confirmRestart:async action=>{window.qa.calls.push({confirm:action});await window.qa.confirmGate;return window.qa.confirm;},action:async action=>{window.qa.calls.push({lifecycle:action});if(action==='stop')snapshot.services.value=[{name:'assistant',state:'stopped'}];return {snapshot};},operation:async(name,input,context)=>{
window.qa.calls.push({name,input:input?.action==='set-secret'?{action:input.action,name:input.name}:structuredClone(input),context});
if(name==='host.deployment.inspect')return structuredClone(deployment);
if(name==='host.deployment.prepare'){for(const key of input.reset?.environment||[])delete deployment.pending.environment[key];Object.assign(deployment.pending.environment,input.environment);return structuredClone(deployment);}
if(name==='data.recovery.inspect')return snapshot.data.recovery.value;
if(name==='data.recovery.status')return window.qa.unknownBackup?{state:'stopped'}:{state:'ready',durable:true,lastPublishedAt:1733313600000};
if(name==='data.recovery.restore'&&window.qa.failRestore)throw Error('Synthetic backup is unreachable.');
if(name==='data.recovery.package')return {instanceId:'synthetic',createdAt:1733313600000,previewDigest:'source-digest',files:3,totalBytes:100,selection:{paths:[],sqlite:[]},warnings:[],restored:input.operation==='import'};
if(name==='data.backup')return {...(input.full?{scope:'instance',entryCount:1,totalBytes:100,destination:input.destination,manifestPath:input.destination+'/fhold-backup.json'}:{files:['one']}),warnings:['External mounted drive is not included.']};
if(name==='agent.custody'){
 if(input.action==='inspect')return {enabled:true,tasks:['probe'],grants:['probe'],credentials:window.qa.credentials};
 if(input.action==='set-secret'){window.qa.secretCleared=document.querySelector('#custody-secret-value').value==='';window.qa.credentials.push(input.name);return {saved:true};}
 if(input.action==='save-task')return {saved:true};
 return {review:{name:input.name,task:'version: 5-beta.1',script:'#!/bin/sh\\nprintf safe',command:'akm run tasks/admin-probe',digest:'immutable-digest',approved:input.name==='probe'}};
}
return true;}};
window.qa.render=(value)=>{const drafts=captureDirtyForms();state.currentSnapshot=value;renderRecovery(value);renderCredentials(value);restoreDirtyForms(drafts);};
for(const id of ['loading-state','instance-welcome','install-section','instance-import-section'])document.getElementById(id).hidden=true;
document.body.dataset.phase='ready';document.querySelector('#app-shell').hidden=false;document.querySelector('#view-system').hidden=false;document.querySelector('#active-assistant-name').textContent=snapshot.identity.name;
bindUiEvents();bindConfigurationEvents();bindRecoveryEvents();bindCustodyEvents();bindKeyEvents();bindBackupEvents();window.qa.render(snapshot);window.qa.ready=true;
`;
	const renderer = await launchAdminRenderer(bootstrap, {
		'snapshot.js':
			`export function render(value){window.qa.render(value);} export async function refresh(){const value=await window.qa.state.api.snapshot();render(value);return value;} export function showFatalError(){};`
	});
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 390, height: 844 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('dialog', (dialog) => dialog.accept());
		await page.goto(renderer.url);
		await page.waitForFunction('window.qa?.ready');
		const open = async (id) => {
			await page.evaluate(async (id) => {
				const { showView } = await import('./ui.js');
				showView(id === 'advanced-access' ? 'connections' : 'system', { reset: true });
				window.qa.open(id);
			}, id);
			await page.waitForFunction('!window.qa.state.operationInFlight');
		};
		await page.evaluate(() => {
			window.qa.snapshot.data.recovery.value.settings.enabled = false;
			window.qa.render(window.qa.snapshot);
		});
		await open('backup-recovery');
		expect(await page.locator('#backup-health').innerText()).toBe('Off');
		expect(await page.locator('#refresh-backup-health').isHidden()).toBe(true);
		expect(await page.locator('#backup-saved-summary').isHidden()).toBe(true);
		expect(await page.locator('#backup-restore-current').isHidden()).toBe(true);
		expect(await page.locator('#backup-secondary-action').isVisible()).toBe(true);
		expect(await page.locator('#backup-recovery [role=alert]:visible').count()).toBe(0);
		expect(await page.evaluate(() => window.qa.calls.filter((call) => call.name?.startsWith('data.recovery')))).toEqual([]);
		const evidence = process.env.FH_ADMIN_SYSTEM_CAPTURE;
		if (evidence) {
			await page.setViewportSize({ width: 1280, height: 900 });
			await page.screenshot({ path: join(evidence, 'backup-off-desktop.png') });
			await page.setViewportSize({ width: 390, height: 844 });
			await page.screenshot({ path: join(evidence, 'backup-off-mobile.png') });
		}
		await page.evaluate(() => {
			window.qa.snapshot.data.recovery.value.settings.enabled = true;
			window.qa.render(window.qa.snapshot);
		});
		await open('backup-recovery');
		expect(await page.locator('#backup-health').textContent()).toContain('Last successful backup:');
		expect(await page.locator('#backup-primary-action').textContent()).toBe('Backup settings');
		expect(await page.locator('#backup-secondary-action strong').textContent()).toBe(
			'Save a backup package'
		);
		expect(await page.locator('#backup-schedule-summary').textContent()).toBe(
			'Every 1 minute while the assistant runs'
		);
		expect(await page.locator('#backup-destination-summary').textContent()).toBe('/backup');
		expect(
			await page
				.locator('#backup-recovery > [data-navigation] > [data-navigation-index] button')
				.count()
		).toBe(0);
		expect(
			await page
				.locator('#backup-recovery [data-section-target="recovery-maintenance"]')
				.isVisible()
		).toBe(true);
		await page.locator('#backup-secondary-action').click();
		expect(await page.locator('#checkpoint-packages').isVisible()).toBe(true);
		// Two levels down, the breadcrumb is the one way up; no duplicate Back link.
		expect(await page.locator('#page-location').isVisible()).toBe(false);
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.locator('#backup-primary-action').click();
		expect(await page.locator('#runtime-recovery').isVisible()).toBe(true);
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.evaluate(() => window.qa.renderRecovery(window.qa.snapshot));
		expect(await page.locator('#backup-health').textContent()).toContain('Checked at');
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([]);
		await page.evaluate(async () => {
			const { renderRecoveryStatus } = await import('./recovery.js');
			renderRecoveryStatus({
				state: 'ready',
				durable: false,
				lastAttemptFailed: true,
				failure: 'Synthetic destination is full.'
			});
		});
		expect(await page.locator('#backup-primary-action').textContent()).toBe('Backup settings');
		expect(await page.locator('#backup-secondary-action strong').textContent()).toBe(
			'Save a backup package'
		);
		expect(await page.locator('#backup-health').textContent()).toContain(
			'Synthetic destination is full.'
		);
		expect(await page.locator('#system-backup-summary').textContent()).toContain('need attention');
		await open('runtime-recovery');
		expect(await page.locator('#prepare-backup-destination').isVisible()).toBe(false);
		expect(await page.locator('#prepare-backup-help').isVisible()).toBe(false);
		expect(await page.locator('#check-recovery-status').count()).toBe(0);
		if (process.env.FH_ADMIN_SYSTEM_CAPTURE) {
			mkdirSync(process.env.FH_ADMIN_SYSTEM_CAPTURE, { recursive: true });
			await page.screenshot({
				path: join(process.env.FH_ADMIN_SYSTEM_CAPTURE, 'automatic-backups-healthy-390.png'),
				fullPage: true
			});
		}
		await page.locator('#runtime-recovery-directory').fill('/unsaved');
		expect(
			await page.locator('.recovery-save-actions').evaluate((row) => {
				const heights = [...row.querySelectorAll('button')]
					.filter((button) => button.checkVisibility())
					.map((button) => button.getBoundingClientRect().height);
				return Math.max(...heights) - Math.min(...heights);
			})
		).toBeLessThan(1);
		await page.locator('#cancel-recovery-edits').click();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe('/backup');
		await page.evaluate(() => {
			window.qa.snapshot.services.value = [];
			window.qa.render(window.qa.snapshot);
		});
		expect(await page.locator('#restore-runtime-recovery').isEnabled()).toBe(false);
		await page.evaluate(() => {
			window.qa.snapshot.services.value = [{ name: 'assistant', state: 'running' }];
			window.qa.render(window.qa.snapshot);
		});
		await open('recovery-maintenance');
		expect(await page.locator('#recovery-stop').isVisible()).toBe(true);
		expect(await page.locator('#restore-runtime-recovery').isVisible()).toBe(false);
		const restoreDetails = page.locator('details:has(#recovery-maintenance-details)');
		expect(await restoreDetails.isVisible()).toBe(false);
		expect(await page.locator('#initialize-recovery').isVisible()).toBe(false);
		if (process.env.FH_ADMIN_SYSTEM_CAPTURE)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_SYSTEM_CAPTURE, 'restore-running-390.png'),
				fullPage: true
			});
		expect(await page.locator('#initialize-recovery').isDisabled()).toBe(true);
		await page.evaluate(() => (window.qa.confirm = false));
		await page.locator('#recovery-stop').click();
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([]);
		await page.evaluate(() => {
			window.qa.confirm = true;
			window.qa.snapshot.services.value = [{ name: 'assistant', state: 'stopped' }];
			window.qa.render(window.qa.snapshot);
		});
		expect(await page.locator('#recovery-start').textContent()).toBe('Start normally');
		expect(await page.locator('#recovery-start').isVisible()).toBe(true);
		expect(await page.locator('#restore-runtime-recovery').isEnabled()).toBe(true);
		await page.evaluate(() => (window.qa.failRestore = true));
		await page.locator('#restore-runtime-recovery').click();
		await page.getByRole('alert').filter({ hasText: 'Synthetic backup is unreachable.' }).waitFor();
		expect(await page.locator('#recovery-start').isEnabled()).toBe(true);
		expect(await restoreDetails.isVisible()).toBe(false);
		await page.evaluate(() => (window.qa.confirm = false));
		await page.locator('#recovery-start').click();
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([]);
		await page.evaluate(() => {
			window.qa.confirm = true;
			window.qa.failRestore = false;
		});
		await page.locator('#restore-runtime-recovery').click();
		await page.getByRole('button', { name: 'Start this assistant', exact: true }).last().waitFor();
		expect(await page.locator('#restore-runtime-recovery').isVisible()).toBe(false);
		expect(await restoreDetails.isVisible()).toBe(true);
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('recovery-start');
		expect(await page.locator('#initialize-recovery').isEnabled()).toBe(true);
		await page.evaluate(() => {
			window.qa.unknownBackup = true;
			window.qa.snapshot.data.recovery.value.settings.destination = 'file:///new-destination';
			window.qa.snapshot.data.recovery.value.digest = 'new-destination-digest';
			window.qa.render(window.qa.snapshot);
		});
		await open('runtime-recovery');
		expect(await page.locator('#prepare-backup-help').textContent()).toContain(
			'only if it is new and unused'
		);
		await page.locator('#prepare-backup-destination').click();
		expect(await page.locator('#recovery-initialize').isVisible()).toBe(true);
		expect(await page.locator('#initialize-start').isVisible()).toBe(true);
		expect(await page.locator('#restore-runtime-recovery').isVisible()).toBe(false);
		expect(await page.locator('[data-detail-target="recovery-initialize"]').count()).toBe(0);
		await open('checkpoint-import-page');
		await page.locator('#checkpoint-source').fill('/package');
		await page.locator('#preview-checkpoint').click();
		await page.waitForFunction('window.qa.state.checkpointPackagePreview');
		expect(await page.locator('#checkpoint-home').isVisible()).toBe(true);
		expect(await page.locator('#checkpoint-home').inputValue()).toBe('');
		await page.locator('#checkpoint-home').fill('/restored');
		await page.locator('#checkpoint-backups').fill('/new-backups');
		expect(await page.locator('#import-checkpoint').isEnabled()).toBe(true);
		await page.evaluate(() => {
			window.qa.confirmGate = new Promise((resolve) => (window.qa.release = resolve));
		});
		await page.locator('#import-checkpoint').click();
		await page.waitForFunction(() =>
			window.qa.calls.some((c) => c.confirm === 'checkpoint-import')
		);
		await page.locator('#checkpoint-home').fill('/changed-after-confirm');
		await page.evaluate(() => window.qa.release());
		await page.waitForFunction('!window.qa.state.operationInFlight');
		expect(
			await page.evaluate(() => window.qa.calls.filter((c) => c.input?.operation === 'import'))
		).toEqual([]);
		await page.locator('#preview-checkpoint').click();
		await page.waitForFunction('window.qa.state.checkpointPackagePreview');
		await page.locator('#import-checkpoint').click();
		await page.waitForFunction('!document.querySelector("#open-restored-checkpoint").hidden');
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([]);
		expect(
			await page.evaluate(
				() => window.qa.calls.find((c) => c.input?.operation === 'import').input.previewDigest
			)
		).toBe('source-digest');
		await open('keepalive-settings');
		await page.locator('#deployment-keepalive-mode').selectOption('always');
		await page.locator('#discard-runtime-edits').click();
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('off');
		expect(await page.evaluate(() => window.qa.deployment.pending.environment.FH_TIMEZONE)).toBe(
			'Europe/London'
		);
		await page.evaluate(async () => {
			const { deployment, loadDeploymentSettings } = window.qa;
			deployment.environment.FH_KEEPALIVE_MODE = 'confirmed';
			deployment.pending.environment.FH_KEEPALIVE_URL = 'https://assistant.example/api/info';
			deployment.pending.environment.FH_KEEPALIVE_AUTH = 'opencode';
			await loadDeploymentSettings();
		});
		const mode = page.locator('#deployment-keepalive-mode');
		const url = page.locator('#deployment-keepalive-url');
		const saveKeepalive = page.locator('#keepalive-edit-form button[type=submit]');
		await url.fill('ftp://assistant.example/api/info');
		await saveKeepalive.click();
		await page.getByRole('alert').filter({ hasText: 'Enter an HTTP(S) URL' }).waitFor();
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('deployment-keepalive-url');
		expect(await page.evaluate(() => window.qa.calls.filter((c) =>
			c.name === 'host.deployment.prepare'
		))).toEqual([]);
		await mode.selectOption('off');
		expect(await url.isVisible()).toBe(false);
		expect(await url.isDisabled()).toBe(true);
		await saveKeepalive.click();
		await page.waitForFunction(() =>
			window.qa.deployment.pending.environment.FH_KEEPALIVE_MODE === 'off'
		);
		expect(await page.evaluate(() => window.qa.calls.find((c) =>
			c.name === 'host.deployment.prepare'
		).input)).toEqual({
			reset: { fields: [], environment: ['FH_KEEPALIVE_MODE', 'FH_TIMEZONE'] },
			environment: { FH_KEEPALIVE_MODE: 'off', FH_TIMEZONE: 'Europe/London' }
		});
		expect(await page.evaluate(() => window.qa.deployment.pending.environment)).toEqual({
			FH_TIMEZONE: 'Europe/London',
			FH_KEEPALIVE_URL: 'https://assistant.example/api/info',
			FH_KEEPALIVE_AUTH: 'opencode',
			FH_KEEPALIVE_MODE: 'off'
		});
		await open('advanced-access');
		await page.evaluate(() => (window.qa.failRead = true));
		let rotationPrompt;
		page.removeAllListeners('dialog');
		page.once('dialog', async (dialog) => {
			rotationPrompt = dialog.message();
			await dialog.accept();
		});
		const replaceKey = page.getByRole('button', { name: 'Replace key for bot' });
		await replaceKey.click();
		await page.getByRole('alert').filter({ hasText: 'Key replaced. Use Copy key' }).waitFor();
		expect(rotationPrompt).toContain('Discord bot');
		expect(await page.getByRole('button', { name: 'Copy key for bot' }).isVisible()).toBe(true);
		page.on('dialog', (dialog) => dialog.accept());
		expect(
			await page.evaluate(
				() => window.qa.calls.filter((c) => c.name === 'apps.credentials.rotate').length
			)
		).toBe(1);
		await page.evaluate(() => (window.qa.failRead = false));
		await open('custody-panel');
		expect(await page.locator('#custody-task-list .collection-identity strong').textContent()).toBe(
			'probe'
		);
		expect(await page.getByRole('button', { name: 'Copy run request for probe' }).isVisible()).toBe(true);
		await page.locator('#custody-manage-credentials').click();
		await page.locator('#custody-add-credential').click();
		await page.locator('#custody-secret-name').fill('service');
		await page.locator('#custody-secret-value').fill('synthetic-canary');
		await page.locator('#custody-secret-form button[type=submit]').click();
		await page.waitForFunction('window.qa.secretCleared');
		expect(await page.locator('body').textContent()).not.toContain('synthetic-canary');
		await page.getByRole('button', { name: 'Use credential service in a task' }).click();
		expect(await page.locator('#custody-task-credential').inputValue()).toBe('service');
		await page.locator('#custody-task-discard').click();
		await page.locator('#custody-credentials-panel').waitFor({ state: 'visible' });
		await open('custody-panel');
		await page.locator('#custody-task-list button[aria-label="Open probe"]').click();
		await page.locator('#custody-revise').click();
		expect(await page.locator('#custody-panel [data-action-status]').count()).toBe(0);
		expect(await page.locator('#custody-task-name').inputValue()).toBe('');
		expect(await page.locator('#custody-task-script').inputValue()).toContain('printf safe');
		expect(
			await page.evaluate(() => window.qa.calls.filter((c) => c.input?.action === 'revoke'))
		).toEqual([]);
		await open('import-export');
		await page.locator('#backup-destination').fill('/export');
		await page.locator('#export-backup').click();
		await page.waitForFunction('document.querySelector("#backup-summary li")');
		expect(await page.locator('#backup-summary').textContent()).toContain(
			'External mounted drive is not included.'
		);
		await page.locator('#backup-scope').selectOption('instance');
		const exportBackup = page.locator('#export-backup');
		expect(await exportBackup.isEnabled()).toBe(true);
		await page.evaluate(async () => {
			const { renderRuntimeControls } = await import('./runtime.js');
			const { snapshot } = window.qa;
			snapshot.services.value = [{ name: 'assistant', state: 'paused' }];
			renderRuntimeControls(snapshot);
			window.qa.confirm = false;
		});
		expect(await exportBackup.isDisabled()).toBe(true);
		await page.getByRole('button', { name: 'Stop assistant', exact: true }).click();
		expect(await exportBackup.isDisabled()).toBe(true);
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([]);
		await page.evaluate(() => (window.qa.confirm = true));
		await page.getByRole('button', { name: 'Stop assistant', exact: true }).click();
		await page.waitForFunction(() => !document.getElementById('export-backup').disabled);
		expect(await page.locator('#backup-destination').inputValue()).toBe('/export');
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.lifecycle))).toEqual([
			{ lifecycle: 'stop' }
		]);
		expect(await page.evaluate(() => window.qa.calls.filter((c) => c.input?.full))).toEqual([]);
		await page.locator('#export-backup').click();
		await page.waitForFunction(
			'document.querySelector("#backup-summary").textContent.includes("1 entire-assistant items exported.")'
		);
		expect(await page.locator('#backup-result').inputValue()).not.toContain('"files"');
		await page.setViewportSize({ width: 320, height: 740 });
		const captureDir = process.env.FH_ADMIN_SYSTEM_CAPTURE;
		if (captureDir) mkdirSync(captureDir, { recursive: true });
		if (captureDir) {
			await page.setViewportSize({ width: 1280, height: 900 });
			await open('backup-recovery');
			await page.screenshot({ path: join(captureDir, 'backup-goals-desktop.png'), fullPage: true });
			await page.setViewportSize({ width: 320, height: 740 });
		}
		for (const id of [
			'backup-recovery',
			'recovery-initialize',
			'runtime-recovery',
			'recovery-maintenance',
			'checkpoint-import-page',
			'checkpoint-packages',
			'keepalive-settings',
			'runtime-services',
			'advanced-access',
			'custody-panel'
		]) {
			await open(id);
			if (id === 'runtime-recovery') {
				expect(await page.locator('#recovery-coverage').isVisible()).toBe(true);
				expect(await page.locator('#recovery-expert').isVisible()).toBe(true);
			}
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
				`${id} fits a 320px viewport`
			).toBe(true);
			if (captureDir)
				await page.screenshot({ path: join(captureDir, `${id}-320.png`), fullPage: true });
		}
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 60000);
