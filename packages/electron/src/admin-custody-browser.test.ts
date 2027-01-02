import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.js';

// Explicit focused renderer qualification, independent of Docker qualification.
it('keeps credential entry transient and requires a review before granting task access', async () => {
	const script = `
import {state} from './state.js';
import {bindCustodyEvents,renderCustodyChatAction,resetCustody} from './custody.js';
import {bindUiEvents,captureDirtyForms} from './ui.js';
import {bindInstanceEvents,confirmInstanceSwitch,openInstance} from './instances.js';
import {openDetail} from './navigation.js';
window.qa={calls:[],credentials:['service'],reset:resetCustody,approved:false,grants:new Set(),failed:false,state,drafts:captureDirtyForms,canSwitch:confirmInstanceSwitch,switch:()=>openInstance({kind:'local',homeDir:'/other'}),refreshChat:()=>renderCustodyChatAction(state.currentSnapshot)};
state.currentSnapshot={identity:{ref:{kind:'local-docker',homeDir:'/test'},name:'Test',location:'/test'},lifecycle:{state:'known',value:'ready'},operations:{'agent.custody':{support:'supported',availability:{state:'ready'}},'agent.browserLink':{support:'supported',availability:{state:'ready'}}}};
state.api={welcome:async()=>({defaultInstance:{kind:'local',homeDir:'/test',available:true},recentInstances:[]}),hostingConnections:async()=>[],openInstance:target=>window.recordOpen(target),copyText:async text=>{window.qa.copied=text;},openOpenCode:async()=>{window.qa.chats=(window.qa.chats||0)+1;},operation:async(name,input,context)=>{
 if(input.action==='set-secret') {
  window.qa.secretWasCleared=document.getElementById('custody-secret-value').value==='';
  window.qa.calls.push({action:input.action,name:input.name,confirmed:context.confirmed,createOnly:input.createOnly});
  if(window.qa.failed)throw Error('Credential custody operation failed.');
  if(input.createOnly&&window.qa.credentials.includes(input.name))throw Error('That credential name already exists.');
  if(!window.qa.credentials.includes(input.name))window.qa.credentials.push(input.name);
  return {enabled:true,saved:true};
 }
 window.qa.calls.push({...input,confirmed:context.confirmed});
 if(input.action==='save-task') {await window.qa.saveGate;if(window.qa.failedTasks)throw Error('Synthetic host permission error: task could not be saved.');window.qa.savedTask=input;}
 if(input.action==='inspect'&&window.qa.failInspect)throw Error('Synthetic inspection unavailable');
 if(input.action==='inspect')return window.qa.needsSetup ? {enabled:false} : {enabled:true,tasks:window.qa.empty?[]:['probe','second'],grants:window.qa.approved?['probe']:[],credentials:window.qa.empty?[]:window.qa.credentials};
 if(input.action==='review')await window.qa.reviewGate;
 if(input.action==='review'&&(window.qa.corrupt||window.qa.failedReview===input.name))throw Error('Credential custody operation failed.');
 if(input.action==='approve'){
  if(input.name==='probe')window.qa.approved=true;
  else window.qa.grants.add(input.name);
  if(window.qa.loseApprovalResponse)throw Error('Lost response after grant');
 }
 if(input.action==='revoke'){window.qa.approved=false;return {enabled:true,saved:true};}
 const saved=window.qa.savedTask?.name===input.name?window.qa.savedTask:undefined;
 const script=window.qa.changeStoredScript&&saved ? saved.script+'# changed' : saved?.script||'#!/bin/sh\\n# <img src=x onerror=alert(1)>';
 return {enabled:true,review:{name:input.name,task:JSON.stringify({version:'5-beta.1',steps:[{secret:['secrets/'+(saved?.credential||'service')+':CREDENTIAL']}]}),script,digest:'a'.repeat(64),command:'sudo -n -H -u fhold-credentials /usr/local/bin/akm run tasks/admin-'+input.name,approved:input.name==='probe'?window.qa.approved:window.qa.grants.has(input.name)}};
}};
for(const id of ['loading-state','instance-welcome','install-section','instance-import-section'])document.getElementById(id).hidden=true;
document.body.dataset.phase='ready';
document.getElementById('active-assistant-name').textContent='Test';
document.getElementById('view-title').textContent='System';
document.getElementById('primary-nav').hidden=false;
document.getElementById('mobile-navigation').hidden=false;
document.getElementById('app-shell').hidden=false;
document.getElementById('view-system').hidden=false;
state.currentView='system';
bindUiEvents();bindInstanceEvents();bindCustodyEvents();openDetail('custody-panel');window.qa.ready=true;
`;
	const renderer = await launchAdminRenderer(script);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1100, height: 900 } });
		const artifactDir = process.env.FH_ADMIN_CUSTODY_ARTIFACTS;
		if (artifactDir) mkdirSync(artifactDir, { recursive: true });
		const capture = async (name: string) => {
			if (!artifactDir) return;
			await page.evaluate(() => {
				window.scrollTo(0, 0);
				document.getElementById('workspace')?.scrollTo(0, 0);
			});
			await page.screenshot({ path: join(artifactDir, name), fullPage: true });
		};
		const errors: string[] = [];
		const opened: unknown[] = [];
		let acceptDialog = true;
		await page.exposeFunction('recordOpen', (target: unknown) => opened.push(target));
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('dialog', (dialog) => (acceptDialog ? dialog.accept() : dialog.dismiss()));
		await page.goto(renderer.url);
		await page.waitForFunction(() => (window as any).qa?.ready);
		await page.locator('#custody-load').click();
		expect(await page.locator('#custody-task-inventory').isVisible()).toBe(true);

		// A failed refresh must not present the old inventory as editable/current.
		await page.evaluate(() => (window as any).qa.failInspect = true);
		await page.locator('#custody-load').click();
		await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		expect(await page.locator('#custody-forms').isHidden()).toBe(true);
		expect(await page.locator('#custody-status').innerText()).toContain('could not be loaded');
		// The failure is the one standard error note, with its retry beside it.
		expect(await page.locator('#custody-panel [role=alert]:visible').count()).toBe(1);
		expect(await page.locator('#custody-status').getAttribute('class')).toBe('error-note');
		const inspections = () =>
			page.evaluate(
				() => (window as any).qa.calls.filter((call: any) => call.action === 'inspect').length
			);
		const before = await inspections();
		await page.locator('#custody-retry').click();
		await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		expect(await inspections()).toBe(before + 1);
		expect(await page.locator('#custody-retry').isVisible()).toBe(true);
		await page.evaluate(() => {
			(window as any).qa.failInspect = false;
		});
		await page.locator('#custody-retry').click();
		await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		expect(await page.locator('#custody-forms').isVisible()).toBe(true);
		expect(await page.locator('#custody-retry').isVisible()).toBe(false);
		expect(await page.locator('#custody-panel [role=alert]:visible').count()).toBe(0);
		await page.evaluate(() => {
			(window as any).qa.state.currentSnapshot.operations['agent.custody'] = {support:'unsupported',reason:'Unavailable on this host'};
		});
		await page.locator('#custody-load').click();
		expect(await page.locator('#custody-forms').isHidden()).toBe(true);
		expect(await page.locator('#custody-status').innerText()).toBe('Unavailable on this host');
		await page.evaluate(() => (window as any).qa.state.currentSnapshot.operations['agent.custody'] = {support:'supported',availability:{state:'ready'}});
		await page.evaluate(() => (window as any).qa.needsSetup = true);
		await page.locator('#custody-load').click();
		expect(await page.locator('#custody-setup-guide').isVisible()).toBe(true);
		expect(await page.locator('#custody-forms').isHidden()).toBe(true);
		await page.evaluate(() => { (window as any).qa.needsSetup = false; (window as any).qa.empty = true; });
		await page.locator('#custody-load').click();
		expect(await page.locator('#custody-forms').isVisible()).toBe(true);
		expect(await page.locator('#custody-empty').isVisible()).toBe(true);
		expect(await page.locator('#custody-task-list').isHidden()).toBe(true);
		await page.getByRole('button', { name: 'New assistant task' }).click();
		expect(await page.locator('#custody-credential-picker').isHidden()).toBe(true);
		expect(await page.locator('#custody-task-form').getByLabel('Credential name').isVisible()).toBe(true);
		expect(await page.locator('#custody-task-form').getByLabel('Secret value').isVisible()).toBe(true);
		await page.locator('#custody-task-discard').click();
		await page.locator('#custody-task-inventory').waitFor();
		await capture('empty-desktop.png');
		await page.evaluate(() => (window as any).qa.empty = false);
		await page.locator('#custody-load').click();
		await capture('tasks-desktop.png');
		expect(await page.locator('#custody-secret-form').isHidden()).toBe(true);
		expect(await page.locator('#custody-task-form').isHidden()).toBe(true);
		// Discard returns to the existing origin; Back must not reopen a discarded draft.
		const listHistory = await page.evaluate(() => history.state.fholdIndex);
		await page.locator('#custody-add-task').click();
		await page.locator('#custody-task-script').fill('#!/bin/sh\necho discarded');
		await page.locator('#custody-task-discard').click();
		await page.waitForFunction(() => document.querySelector('#custody-task-inventory')?.checkVisibility());
		expect(await page.evaluate(() => history.state.fholdIndex)).toBe(listHistory);
		expect(await page.locator('#page-location').innerText()).not.toContain('New task draft');
		expect(await page.locator('#custody-task-script').inputValue()).toBe('');
		expect(await page.locator('#custody-add-credential').isHidden()).toBe(true);
		await page.locator('#custody-manage-credentials').click();
		await page.locator('#custody-add-credential').click();
		await page.locator('#custody-secret-name').fill('service');
		await page.locator('#custody-secret-value').fill('synthetic-renderer-canary');
		await page.locator('#custody-secret-form button[type=submit]').click();
		await page.waitForFunction(() => (window as any).qa.secretWasCleared);
		expect(await page.locator('#custody-secret-form [role=alert]').innerText()).toContain(
			'already exists'
		);
		expect(await page.locator('#custody-secret-form').isVisible()).toBe(true);
		await page.locator('#custody-secret-cancel').click();
		const replace = page.getByRole('button', { name: 'Replace credential service' });
		await replace.click();
		expect(await page.locator('#custody-secret-heading').innerText()).toBe('Replace service');
		expect(await page.locator('#custody-secret-name').isHidden()).toBe(true);
		await page.locator('#custody-secret-value').fill('synthetic-renderer-canary');
		await page.getByRole('button', { name: 'Replace credential', exact: true }).click();
		expect(await page.locator('#custody-secret-saved').innerText()).toBe('Replaced service.');
		expect(
			await page.evaluate(() =>
				(window as any).qa.calls
					.filter((call: any) => call.action === 'set-secret' && call.name === 'service')
					.map((call: any) => call.createOnly === true)
			)
		).toEqual([true, false]);
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		expect(await page.locator('body').innerText()).not.toContain('synthetic-renderer-canary');
		expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
			'synthetic-renderer-canary'
		);
		const script = '#!/bin/sh\nprintf "synthetic task\\n"\n';
		expect(await page.locator('#custody-back').count()).toBe(0);
		expect(await page.locator('#custody-credentials-panel').isVisible()).toBe(true);
		await page.getByRole('button', { name: 'Use credential service in a task' }).click();
		expect(await page.locator('#custody-task-credential').inputValue()).toBe('service');
		await page.locator('#custody-task-discard').click();
		await page.locator('#custody-credentials-panel').waitFor();
		await page.locator('#custody-add-credential').click();
		await capture('credential-desktop.png');
		await page.locator('#custody-secret-value').fill('unsaved-secret-canary');
		expect(await page.evaluate('JSON.stringify(window.qa.drafts())')).not.toContain(
			'unsaved-secret-canary'
		);
		await page.goBack();
		await page.waitForFunction(() => document.querySelector<HTMLElement>('#custody-credentials-panel')?.hidden === false);
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		await page.goForward();
		await page.waitForFunction(() => document.querySelector<HTMLElement>('#custody-secret-form')?.hidden === false);
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		await page.locator('#custody-add-task').click();
		expect(await page.locator('#custody-task-credential').inputValue()).toBe('');
		await page.locator('#custody-task-name').fill('check-service');
		await page.locator('#custody-task-credential').selectOption('service');
		await page.locator('#custody-task-script').fill(script);
		expect(await page.locator('#custody-back').count()).toBe(0);
		expect(await page.locator('#page-breadcrumb').innerText()).toContain(
			'Tasks & credentials'
		);
		expect(await page.locator('#custody-task-discard').isVisible()).toBe(true);
		// Nested task pages own one parent return, preserve nonsecret drafts, and use normal history.
		await page.goBack();
		await page.waitForFunction(() => document.querySelector<HTMLElement>('#custody-task-inventory')?.hidden === false);
		expect(await page.locator('#custody-task-script').inputValue()).toBe(script);
		await page.goForward();
		await page.waitForFunction(() => document.querySelector<HTMLElement>('#custody-task-form')?.hidden === false);
		expect(await page.locator('#custody-task-script').inputValue()).toBe(script);
		expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(script);
		expect(await page.locator('#page-breadcrumb li:nth-last-child(2) a').count()).toBe(1);
		expect(await page.locator('#page-location button').count()).toBe(0);
		await page.locator('#instance-picker').click();
		await page.locator('#library-back').click();
		await page.waitForFunction(() => document.querySelector<HTMLElement>('#instance-welcome')?.hidden === true);
		expect(await page.locator('#custody-task-script').inputValue()).toBe(script);
		acceptDialog = false;
		await page.evaluate('window.qa.switch()');
		expect(opened).toEqual([]);
		expect(await page.locator('#custody-task-script').inputValue()).toBe(script);
		acceptDialog = true;
		await capture('task-desktop.png');
		// Failure is announced beside Save and remains in the narrow viewport.
		await page.setViewportSize({ width: 390, height: 844 });
		await capture('task-mobile.png');
		await page.locator('#custody-task-credential').selectOption({ label: 'Add a credential' });
		await page.locator('#custody-task-form').getByLabel('Credential name').fill('rotated-service');
		await capture('task-new-credential-mobile.png');
		await page.locator('#custody-task-form').getByLabel('Secret value').fill('another-synthetic-credential');
		expect(await page.evaluate('JSON.stringify(window.qa.drafts())')).not.toContain(
			'another-synthetic-credential'
		);
		await page.evaluate('window.qa.failedTasks=true');
		await page.getByRole('button', { name: 'Save task', exact: true }).click();
		await page.waitForFunction(
			'document.querySelector("#custody-task-form [data-action-status]")?.textContent.includes("permission error")'
		);
		const status = page.locator('#custody-task-form [data-action-status]');
		expect(await status.getAttribute('role')).toBe('alert');
		expect(await status.innerText()).toContain('Credential saved.');
		expect(await page.locator('#custody-task-credential').inputValue()).toBe('rotated-service');
		expect(await page.locator('#custody-task-credential-value').inputValue()).toBe('');
		expect(await page.locator('#custody-task-credential-value').isHidden()).toBe(true);
		expect(
			await status.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				return rect.top >= 0 && rect.bottom <= innerHeight;
			})
		).toBe(true);
		expect(await page.locator('#custody-task-script').inputValue()).toBe(script);
		expect(await page.evaluate('window.qa.state.dirtyForms.has("custody-task-form")')).toBe(true);
		if (process.env.FH_ADMIN_CUSTODY_SCREENSHOT)
			await page.screenshot({ path: process.env.FH_ADMIN_CUSTODY_SCREENSHOT });
		await page.evaluate(
			'window.qa.failedTasks=false;window.qa.saveGate=new Promise(resolve=>window.qa.finishSave=resolve);undefined'
		);
		await page.getByRole('button', { name: 'Save task', exact: true }).click();
		expect(await page.locator('#custody-task-script').isEditable()).toBe(false);
		await page.evaluate('window.qa.finishSave()');
		await page.waitForFunction('!window.qa.state.dirtyForms.has("custody-task-form")');
		await page.locator('#custody-review-panel').waitFor();
		expect(
			await page.evaluate('window.qa.calls.filter(call=>call.action==="set-secret"&&call.name==="rotated-service")')
		).toEqual([{ action: 'set-secret', name: 'rotated-service', confirmed: true, createOnly: true }]);
		expect(await page.locator('#custody-task-form').isHidden()).toBe(true);
		expect(await page.locator('#custody-review').textContent()).toBe(script);
		expect(await page.evaluate('window.qa.calls.filter(call=>call.action==="review")')).toEqual([]);
		await page.setViewportSize({ width: 1100, height: 900 });
		await page.goBack();
		await page.locator('#custody-task-inventory').waitFor();
		expect(await page.locator('#custody-task-script').inputValue()).toBe('');
		await page.getByRole('button', { name: 'Open probe' }).click();
		expect(await page.locator('#custody-task-inventory').isHidden()).toBe(true);
		expect(await page.locator('#custody-task-form').isHidden()).toBe(true);
		expect(await page.locator('#custody-review-heading').innerText()).toBe('probe');
		// The breadcrumb names the page as its heading does.
		expect(await page.locator('#page-breadcrumb [aria-current=page]').innerText()).toBe(
			'probe'
		);
		expect(await page.locator('#custody-approve').isEnabled()).toBe(true);
		expect(await page.locator('#custody-access-decision').isVisible()).toBe(true);
		expect(await page.locator('#custody-use-task').isHidden()).toBe(true);
		expect(await page.locator('#custody-review-credential').innerText()).toContain('service');
		await capture('review-desktop.png');
		await page.setViewportSize({ width: 375, height: 800 });
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.getByRole('button', { name: 'Open probe', exact: true }).click();
		await page.locator('#page-breadcrumb [aria-current=page]').waitFor();
		expect(
			await page.evaluate(() => {
				const parent = document.querySelector('#page-breadcrumb li:nth-last-child(2) a');
				const workspace = document.getElementById('workspace');
				return !!parent && !!workspace &&
					parent.getBoundingClientRect().top >= workspace.getBoundingClientRect().top;
			})
		).toBe(true);
		await capture('review-mobile.png');
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.setViewportSize({ width: 1100, height: 900 });
		// A history entry names the public task, never whichever review was displayed last.
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.getByRole('button', { name: 'Open second', exact: true }).click();
		await page.waitForFunction(
			() => document.querySelector('#custody-review-heading')?.textContent === 'second'
		);
		await page.goBack();
		await page.waitForFunction(
			() =>
				document.querySelector('#custody-task-inventory')?.checkVisibility() &&
				!(window as any).qa.state.operationInFlight
		);
		await page.goForward();
		await page.waitForFunction(
			() =>
				document.querySelector('#custody-review-panel')?.checkVisibility() &&
				document.querySelector('#custody-review-heading')?.textContent === 'second'
		);
		expect(
			await page.evaluate(
				() => (window as any).qa.calls.filter((call: any) => call.action === 'review').at(-1).name
			)
		).toBe('second');
		const savedHistory = await page.evaluate(() => history.state.fholdNavigation);
		expect(savedHistory.custodyReview).toBe('second');
		expect(Object.keys(savedHistory).sort()).toEqual([
			'custodyReview',
			'detail',
			'instance',
			'view'
		]);
		// A failed different-task read leaves no stale task actionable and the error stays visible.
		await page.evaluate(() => {
			(window as any).qa.failedReview = 'probe';
		});
		await page.goBack();
		await page.waitForFunction(
			() =>
				document.querySelector('#custody-task-inventory')?.checkVisibility() &&
				!(window as any).qa.state.operationInFlight
		);
		await page.getByRole('button', { name: 'Open probe', exact: true }).click();
		await page.waitForFunction(() =>
			document
				.querySelector('#custody-task-inventory [data-action-status]')
				?.textContent.includes('operation failed')
		);
		expect(await page.locator('#custody-review-panel').isVisible()).toBe(false);
		expect(await page.locator('#custody-approve').isHidden()).toBe(true);
		expect(await page.locator('#custody-task-inventory [data-action-status]').isVisible()).toBe(
			true
		);
		await page.evaluate(() => {
			(window as any).qa.failedReview = undefined;
		});
		await page.getByRole('button', { name: 'Open probe', exact: true }).click();
		await page.waitForFunction(() =>
			document.querySelector('#custody-review-panel')?.checkVisibility()
		);
		// Visit another task via the hub, then restore the earlier review through history.
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="custody-panel"]').click();
		await page.getByRole('button', { name: 'Open second', exact: true }).click();
		await page.waitForFunction(
			() => document.querySelector('#custody-review-heading')?.textContent === 'second'
		);
		// A late read cannot reopen its task after the user leaves the screen.
		await page.evaluate(() => {
			(window as any).qa.reviewGate = new Promise((resolve) => {
				(window as any).qa.finishReview = resolve;
			});
		});
		await page.goBack();
		await page.waitForFunction(() =>
			document.querySelector('#custody-task-inventory')?.checkVisibility()
		);
		await page.goBack();
		await page.waitForFunction(() =>
			document.querySelector('#view-system > nav')?.checkVisibility()
		);
		await page.goBack();
		await page.waitForFunction(() => (window as any).qa.state.operationInFlight);
		await page.locator('[data-view="overview"]').click();
		await page.evaluate(() => {
			(window as any).qa.finishReview();
		});
		await page.waitForFunction(() => !(window as any).qa.state.operationInFlight);
		expect(await page.locator('#view-overview').isVisible()).toBe(true);
		await page.waitForFunction(() => history.state?.fholdNavigation?.view === 'overview');
		expect(await page.locator('#custody-review-panel').isVisible()).toBe(false);
		expect(await page.locator('#custody-approve').isHidden()).toBe(true);
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="custody-panel"]').click();
		await page.getByRole('button', { name: 'Open probe', exact: true }).click();
		await page.waitForFunction(() =>
			document.querySelector('#custody-review-panel')?.checkVisibility()
		);
		expect(await page.locator('#custody-approve').isEnabled()).toBe(true);
		expect(
			await page.evaluate(
				() => (window as any).qa.calls.filter((r: any) => r.action === 'approve').length
			)
		).toBe(0);
		expect(await page.locator('#custody-review img').count()).toBe(0);
		await page.locator('#custody-approve').click();
		await page.waitForFunction(() => (window as any).qa.approved);
		expect(
			await page.evaluate(() => (window as any).qa.calls.find((call: any) => call.action === 'approve'))
		).toEqual({ action: 'approve', name: 'probe', digest: 'a'.repeat(64), confirmed: true });
		expect(await page.locator('#custody-access-decision').isHidden()).toBe(true);
		expect(await page.locator('#custody-review-heading').innerText()).toBe('probe');
		expect(await page.locator('#custody-copy-command').isVisible()).toBe(true);
		expect(await page.locator('#custody-review').isVisible()).toBe(true);
		await capture('enabled-desktop.png');
		await page.setViewportSize({ width: 375, height: 800 });
		await capture('enabled-mobile.png');
		await page.setViewportSize({ width: 320, height: 740 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		await page.setViewportSize({ width: 1100, height: 900 });
		const command = 'sudo -n -H -u fhold-credentials /usr/local/bin/akm run tasks/admin-probe';
		await page.getByRole('button', { name: 'Copy request & open chat' }).click();
		expect(await page.evaluate(() => (window as any).qa.chats)).toBe(1);
		expect(await page.evaluate(() => (window as any).qa.copied)).toBe(
			`Run my private task "probe" using this command:\n\n${command}`
		);
		await page.evaluate(() => {
			const qa = (window as any).qa;
			delete qa.state.currentSnapshot.operations['agent.browserLink'];
			qa.refreshChat();
		});
		await page.getByRole('button', { name: 'Copy chat request' }).click();
		expect(await page.evaluate(() => (window as any).qa.chats)).toBe(1);
		await page.locator('#custody-copy-command').click();
		expect(await page.evaluate(() => (window as any).qa.copied)).toBe(command);
		expect(await page.locator('#custody-definition [role=status]').innerText()).toBe(
			'Task command copied.'
		);
		await page.locator('#custody-revoke').click();
		await page.waitForFunction(() => !(window as any).qa.approved);
		await page.evaluate(() => {
			(window as any).qa.approved = true;
			(window as any).qa.corrupt = true;
		});
		await page.locator('#custody-load').click();
		await page.getByRole('button', { name: 'Open probe' }).click();
		await page.getByRole('button', { name: 'Revoke probe', exact: true }).click();
		await page.waitForFunction(() => !(window as any).qa.approved);
		await page.evaluate(() => {
			(window as any).qa.failed = true;
		});
		await page.locator('#custody-manage-credentials').click();
		await page.locator('#custody-add-credential').click();
		await page.locator('#custody-secret-value').fill('synthetic-failure-canary');
		await page.locator('#custody-secret-name').fill('service');
		await page.locator('#custody-secret-form button[type=submit]').click();
		await page.waitForFunction(() =>
			document
				.querySelector('#custody-secret-form [data-action-status]')
				?.textContent?.includes('operation failed')
		);
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		expect(await page.locator('body').innerText()).not.toContain('synthetic-failure-canary');
		await page.locator('#custody-secret-value').fill('unsaved-secret');
		await page.evaluate(() => (window as any).qa.reset());
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		expect(await page.locator('#custody-review').innerText()).toBe('');
		await page.locator('#custody-load').click();
		await page.locator('#custody-add-task').click();
		await page.locator('#custody-task-script').fill(script);
		await Promise.all([page.waitForEvent('load'), page.evaluate('window.qa.switch()')]);
		await page.waitForFunction('window.qa.ready');
		expect(opened).toEqual([{ kind: 'local', homeDir: '/other' }]);
		expect(await page.locator('#custody-task-script').inputValue()).toBe('');
		expect(await page.locator('#custody-secret-value').inputValue()).toBe('');
		// The same editor accepts a new secret, script and deliberate approval.
		await page.setViewportSize({ width: 390, height: 844 });
		await page.getByRole('button', { name: 'New assistant task', exact: true }).click();
		await page.getByLabel('Task name').fill('direct-task');
		await page.getByLabel('Script the assistant can run').fill(script);
		await page.locator('#custody-task-credential').selectOption({ label: 'Add a credential' });
		await page.getByLabel('Credential name', { exact: true }).fill('direct-credential');
		await page.locator('#custody-task-credential-value').fill('synthetic-direct-secret');
		await page.evaluate('window.qa.loseApprovalResponse = true');
		expect(await page.locator('#custody-task-allow').isChecked()).toBe(false);
		await page.getByLabel('Let the assistant run this script').check();
		await page.getByRole('button', { name: 'Save task', exact: true }).click();
		await page.locator('#custody-invocation').getByText('Assistant access enabled.', { exact: true }).waitFor();
		expect(await page.locator('#custody-grant-status').textContent()).toBe('Assistant can run');
		expect(await page.locator('#custody-task-credential-value').inputValue()).toBe('');
		const directCalls = await page.evaluate('window.qa.calls.filter(call => ["direct-task", "direct-credential"].includes(call.name))');
		expect(directCalls).toEqual([
			{ action: 'set-secret', name: 'direct-credential', confirmed: true, createOnly: true },
			{ action: 'save-task', name: 'direct-task', credential: 'direct-credential', script, confirmed: true },
			{ action: 'approve', name: 'direct-task', digest: 'a'.repeat(64), confirmed: true },
			{ action: 'review', name: 'direct-task', confirmed: false }
		]);
		expect(await page.locator('body').innerText()).not.toContain('synthetic-direct-secret');
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.getByRole('button', { name: 'New assistant task', exact: true }).click();
		await page.getByLabel('Task name').fill('changed-task');
		await page.getByLabel('Script the assistant can run').fill(script);
		await page.locator('#custody-task-credential').selectOption('service');
		await page.evaluate('window.qa.changeStoredScript = true');
		expect(await page.locator('#custody-task-allow').isChecked()).toBe(false);
		await page.getByLabel('Let the assistant run this script').check();
		await page.getByRole('button', { name: 'Save task', exact: true }).click();
		await page.getByRole('alert').filter({ hasText: 'The stored script or credential differs' }).waitFor();
		expect(await page.locator('#custody-grant-status').textContent()).toBe('Assistant access off');
		expect(await page.evaluate('window.qa.calls.some(call => call.action === "approve" && call.name === "changed-task")')).toBe(false);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 45_000);
