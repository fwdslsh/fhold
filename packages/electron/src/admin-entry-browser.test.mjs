import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.ts';

it('shows verified status and offers only actions relevant to each assistant', async () => {
	const renderer = await launchAdminRenderer(`
import {state} from './state.js';
import {bindUiEvents} from './ui.js';
import {bindInstanceEvents, initializeAdmin} from './instances.js';
const local = {id:'local', kind:'local-docker', label:'This computer'};
const lab = {id:'lab', kind:'ssh-docker', label:'Lab server', host:'lab.example'};
const azure = {id:'azure', kind:'azure-container-apps', label:'Azure', resourceGroup:'demo-assistants'};
const localRef = (name) => ({kind:'local-docker',connectionId:'local',homeDir:'/demo/assistants/'+name.toLowerCase()});
const labRef = (name) => ({kind:'ssh-docker',connectionId:'lab',remoteHome:'/opt/assistants/'+name.toLowerCase()});
const azureRef = {kind:'azure-container-apps',connectionId:'azure',resourceId:'/subscriptions/demo/resourceGroups/demo-assistants/providers/Microsoft.App/containerApps/support'};
const observedAt = new Date().toISOString();
const item = (name, ref, runtime, updateReference) => ({name,ref,location:ref.homeDir || ref.remoteHome || ref.resourceId,
 inventoryStatus: runtime && {state:runtime, observedAt, updateReference,
   image:'fwdslsh/fhold-assistant:0.5.0-beta.3',
   issue:runtime==='attention' ? {kind:'unhealthy', services:['discord']} : undefined}});
const items = {
 local:[item('April',localRef('April'),'running','fwdslsh/fhold-assistant:0.5.0-beta.4'),item('Writing',localRef('Writing'),'stopped','fwdslsh/fhold-assistant:0.5.0-beta.4')],
 lab:[item('Research',labRef('Research'),'attention'),item('Builds',labRef('Builds'))],
 azure:[item('Support',azureRef,'deployed')]
};
const qa = window.qa = {calls:[], failLab:false, confirmUpdate:false};
const welcome = () => ({recentInstances:[{kind:'local',homeDir:localRef('April').homeDir,name:'April',available:true},
 {kind:'hosted',ref:labRef('Research'),name:'Research',available:true}],
 pinnedInstances:[{kind:'hosted',ref:azureRef,name:'Support',available:true}],
 defaultInstance:{kind:'local',homeDir:'/demo/default',available:false},instancesDirectory:'/demo/assistants'});
state.api = {
 welcome: async () => welcome(),
 hostingConnections: async () => [local,lab,azure],
 hostingInstances: async (id) => {
  if (id==='lab' && qa.failLab) throw Error('Lab is unreachable.');
  return items[id];
 },
 openInstance: async (target) => qa.calls.push({open:target}),
 setAssistantPinned: async (target, pinned) => {
  qa.calls.push({pin:target.homeDir, pinned});
  return pinned ? [{...target, name:'April', available:true}] : welcome().pinnedInstances;
 },
 openAssistantChat: async (target) => { qa.calls.push({chat:target.homeDir}); return true; },
 updateAssistant: async (target, reference) => {
  qa.calls.push({home:target.homeDir,reference,confirmed:qa.confirmUpdate});
  if (!qa.confirmUpdate) return;
  delete items.local[0].inventoryStatus.updateReference;
  return {state:'completed',step:'updated'};
 }
};
bindUiEvents(); bindInstanceEvents(); await initializeAdmin(); qa.ready = true;
`);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1200, height: 540 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.qa?.ready && document.getElementById('instance-checking').hidden);
		expect(errors).toEqual([]);
		expect(await page.locator('#instance-discovery-errors').innerText()).toBe('');
		const names = () => page.locator('#recent-instances .instance-name').allTextContents();
		expect(await names()).toEqual(['Support', 'April', 'Research', 'Builds', 'Writing']);
		expect(await page.locator('#recent-instances .instance-choice').count()).toBe(5);
		expect(await page.locator('#recent-instances .instance-row').evaluateAll((rows) =>
			rows.map((row) => [...row.querySelectorAll('.instance-row-actions button')].map((button) => button.firstChild.textContent))
		)).toEqual([[], ['OpenCode', 'Update'], ['View logs'], [], ['Start', 'Update and start']]);
		expect(await page.locator('#recent-instances [aria-haspopup]').count()).toBe(0);
		expect(await page.locator('.instance-runtime-state').allTextContents()).toEqual([
			'Deployed', 'Running', 'Needs attention', 'Status unavailable', 'Stopped'
		]);
		expect(await page.locator('time.instance-last-checked').count()).toBe(4);
		expect(await page.locator('.instance-choice').first().evaluate((row) =>
			getComputedStyle(row, '::after').content
		)).toBe('none');
		expect(await page.locator('.instance-choice .instance-name').first().evaluate((name) =>
			getComputedStyle(name).textDecorationLine
		)).toBe('underline');
		const nameOffsets = () => page.locator('.instance-name').evaluateAll((names) =>
			names.map((name) => name.getBoundingClientRect().left)
		);
		expect(new Set(await nameOffsets()).size).toBe(2);
		const update = page.locator('.instance-row-actions').getByRole('button', {
			name: 'Update April on This computer to 0.5.0-beta.4', exact: true
		});
		expect(await page.locator('.instance-version').allTextContents()).toEqual(Array(4).fill('0.5.0-beta.3'));
		expect(await page.locator('.instance-issue').innerText()).toBe('Discord unhealthy');
		expect(await update.locator('.instance-update-version').innerText()).toBe('0.5.0-beta.4');
		expect(await update.getAttribute('title')).toContain('0.5.0-beta.4');
		expect(await page.evaluate(() => window.qa.calls)).toEqual([]);
		const alignedActions = () => page.locator('.instance-row-actions').evaluateAll((groups) =>
			groups.every((group) => group.getBoundingClientRect().left === group.closest('li').getBoundingClientRect().left)
		);
		expect(await page.locator('.instance-row-actions').evaluateAll((groups) =>
			groups.every((group) => group.getBoundingClientRect().right === group.closest('li').getBoundingClientRect().right)
		)).toBe(true);
		const output = process.env.FH_ADMIN_LIBRARY_ARTIFACTS;
		if (output) {
			mkdirSync(output, { recursive: true });
			await page.screenshot({ path: join(output, 'fhold-assistant-status.png'), fullPage: true });
		}
		await page.setViewportSize({ width: 320, height: 740 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
		expect(await alignedActions()).toBe(true);
		expect(await page.locator('.instance-row-actions button, .instance-pin').evaluateAll((buttons) =>
			buttons.every((button) => button.getBoundingClientRect().height >= 44)
		)).toBe(true);
		await page.setViewportSize({ width: 390, height: 685 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		expect(new Set(await nameOffsets()).size).toBe(1);
		if (output) await page.screenshot({ path: join(output, 'fhold-assistant-status-mobile.png'), fullPage: true });
		await page.locator('#instance-search').fill('needs attention');
		expect(await names()).toEqual(['Research']);
		await page.locator('#instance-search').fill('update available');
		expect(await names()).toEqual(['April', 'Writing']);
		await page.locator('#instance-search').fill('');
		const pin = page.getByRole('button', { name: 'Pin April', exact: true });
		await pin.click();
		await page.waitForFunction(() => document.querySelector('#recent-instances .instance-name').textContent === 'April');
		expect(await pin.getAttribute('aria-pressed')).toBe('true');
		await pin.press('Enter');
		await page.waitForFunction(() => document.querySelector('#recent-instances .instance-name').textContent === 'Support');
		expect(await pin.getAttribute('aria-pressed')).toBe('false');
		await page.getByRole('button', { name: 'Open OpenCode for April on This computer' }).click();
		await page.locator('#instance-action-feedback').getByText('Opened OpenCode for April.').waitFor();
		expect(await page.locator('#instance-welcome').isVisible()).toBe(true);
		await update.click();
		await page.waitForFunction(() => window.qa.calls.length === 4 && document.body.dataset.busy === 'false');
		expect(await update.isVisible()).toBe(true);
		await page.evaluate(() => { window.qa.confirmUpdate = true; });
		await update.click();
		await update.waitFor({ state: 'hidden' });
		expect(await page.locator('#instance-action-feedback [data-action-status]').innerText()).toBe('Updated April.');
		await page.evaluate(() => {
			window.qa.failLab = true;
			document.getElementById('instance-welcome').dispatchEvent(new Event('library-refresh'));
		});
		await page.getByText('Host unavailable', { exact: true }).waitFor();
		expect(await page.locator('.instance-row').filter({ hasText: 'Research' }).locator('time').count()).toBe(0);
		expect(await page.evaluate(() => window.qa.calls)).toEqual([
			{pin:'/demo/assistants/april',pinned:true},
			{pin:'/demo/assistants/april',pinned:false},
			{chat:'/demo/assistants/april'},
			{home:'/demo/assistants/april',reference:'fwdslsh/fhold-assistant:0.5.0-beta.4',confirmed:false},
			{home:'/demo/assistants/april',reference:'fwdslsh/fhold-assistant:0.5.0-beta.4',confirmed:true}
		]);
	} finally {
		await renderer.close();
	}
}, 20_000);

it('opens targeted logs and uses the normal start confirmation after checking current state', async () => {
	const renderer = await launchAdminRenderer(`
import {state} from './state.js';
import {bindUiEvents} from './ui.js';
import {bindInstanceEvents, initializeAdmin} from './instances.js';
const local = {id:'local', kind:'local-docker', label:'This computer'};
const ref = (name) => ({kind:'local-docker', connectionId:'local', homeDir:'/demo/'+name});
const items = ['research','writing'].map((name,index) => ({
 name, ref:ref(name), inventoryStatus:{state:index ? 'stopped' : 'attention', observedAt:new Date().toISOString()}
}));
const record = (event) => sessionStorage.setItem('calls', JSON.stringify([...JSON.parse(sessionStorage.calls || '[]'), event]));
const selected = () => sessionStorage.getItem('selected');
const known = (value) => ({state:'known',value});
const ready = {support:'supported',availability:{state:'ready'}};
const snapshot = () => ({
 identity:{ref:ref(selected()),name:selected(), location:'/demo/'+selected()},
 lifecycle:known('ready'), deployment:known({warnings:[]}),
 services:known([{name:'assistant', state:selected()==='writing' && sessionStorage.stale!=='1' ? 'exited' : 'running'}]),
 pendingChanges:known({pending:sessionStorage.pending==='1'}),
 operations:{'host.logs':ready, 'host.start':ready, 'host.deployment.apply':ready}
});
state.api = {
 welcome:async () => ({
  recentInstances:[],defaultInstance:{kind:'local',homeDir:'/demo/default',available:false},
  selectedInstance:selected() ? {kind:'local',homeDir:'/demo/'+selected()} : undefined,
 }),
 hostingConnections:async () => [local],
 hostingInstances:async () => items,
 openInstance:async ({homeDir}) => {record(['open',homeDir]); sessionStorage.selected = homeDir.split('/').at(-1);},
 snapshot:async () => snapshot(),
 operation:async (name) => {if(name==='host.logs'){record(['logs',selected()]); return 'Logs for '+selected();}},
 confirmRestart:async (action) => {record(['confirm',action,selected()]); return sessionStorage.confirm==='1';},
 action:async (action,confirmed) => {record([action,confirmed,selected()]); return {snapshot:snapshot(),outcome:{state:'completed'}};}
};
bindUiEvents();bindInstanceEvents();await initializeAdmin();window.ready=true;
`);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 390, height: 800 } });
		await page.goto(renderer.url);
		const calls = () => page.evaluate(() => JSON.parse(sessionStorage.calls || '[]'));
		await page.getByRole('button', { name: 'View logs for research on This computer' }).click();
		await page.waitForFunction(() => document.getElementById('logs').value === 'Logs for research');
		expect(await page.locator('#recent-logs').isVisible()).toBe(true);
		expect(await calls()).toEqual([['open','/demo/research'], ['logs','research']]);
		await page.goBack();
		const start = page.getByRole('button', { name: 'Start writing on This computer' });
		await start.click();
		await page.waitForFunction(() => window.ready);
		expect(await calls()).toEqual([
			['open','/demo/research'], ['logs','research'], ['open','/demo/writing'], ['confirm','start','writing']
		]);
		await page.goBack();
		await page.evaluate(() => { sessionStorage.stale='1'; });
		await start.click();
		await page.locator('#view-overview').getByText('Start is no longer available from the assistant list.', { exact: false }).waitFor();
		expect((await calls()).slice(-1)).toEqual([['open','/demo/writing']]);
		await page.goBack();
		await page.evaluate(() => { sessionStorage.stale='0'; sessionStorage.pending='1'; });
		await start.click();
		await page.waitForFunction(() => window.ready);
		expect((await calls()).slice(-2)).toEqual([['open','/demo/writing'], ['confirm','apply','writing']]);
		await page.goBack();
		await page.evaluate(() => { sessionStorage.pending='0'; sessionStorage.confirm='1'; });
		await start.click();
		await page.waitForFunction(() => window.ready);
		expect((await calls()).slice(-3)).toEqual([
			['open','/demo/writing'], ['confirm','start','writing'], ['start',true,'writing']
		]);
	} finally {
		await renderer.close();
	}
}, 20_000);

it('offers download and install outside Admin settings with a dismissible notice', async () => {
	const renderer = await launchAdminRenderer(`
import {state} from './state.js';
import {bindAdminSettingsEvents} from './settings.js';
const qa = window.updateQa = {download: 0, restart: 0};
const settings = {updates: {channel: 'beta', automatic: false}};
const update = {version: '0.4.1213', supported: true, preview: true, phase: 'idle'};
const snapshot = () => ({settings, update: {...update}});
qa.publish = (phase, availableVersion = '0.5.0-beta.1') => {
  Object.assign(update, {phase, availableVersion});
  qa.changed(snapshot());
};
state.api = {
  appSettings: async () => snapshot(),
  onAppUpdate: changed => { qa.changed = changed; },
  downloadAppUpdate: async () => { qa.download++; qa.publish('ready', update.availableVersion); return snapshot(); },
  installAppUpdate: async () => { qa.restart++; }
};
document.getElementById('loading-state').hidden=true;
document.getElementById('app-shell').hidden=false;
document.getElementById('view-system').hidden=false;
bindAdminSettingsEvents();
`);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1200, height: 800 } });
		await page.goto(renderer.url);
		await page.waitForFunction(() => Boolean(window.updateQa?.changed));
		const notice = page.getByRole('region', { name: 'Admin update' });
		expect(await notice.isHidden()).toBe(true);
		await page.evaluate(() => window.updateQa.publish('available'));
		await notice.getByRole('button', { name: 'Later' }).click();
		expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(
			'Admin settings'
		);
		await page.evaluate(() => window.updateQa.publish('available'));
		expect(await notice.isHidden()).toBe(true);
		await page.setViewportSize({ width: 320, height: 700 });
		await page.evaluate(() => window.updateQa.publish('available', '0.5.0-beta.2'));
		const box = await notice.boundingBox();
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(320);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.y + box.height).toBeLessThanOrEqual(700);
		expect(await notice.evaluate((region) => getComputedStyle(region).position)).toBe('fixed');
		await notice.getByRole('button', { name: 'Download update' }).click();
		await notice.getByRole('button', { name: 'Install update' }).click();
		expect(await page.evaluate(() => [window.updateQa.download, window.updateQa.restart])).toEqual([1, 1]);
		expect(await page.locator('#admin-settings').isHidden()).toBe(true);
	} finally {
		await renderer.close();
	}
}, 20_000);

it('keeps entry tasks reversible and distinguishes unknown reads from accepted writes', async () => {
	const script = `
import {state} from './state.js';
import {bindUiEvents} from './ui.js';
import {bindInstanceEvents,initializeAdmin,beginSetupTask,prepareSetupTarget,cancelSetupTask,confirmInstanceSwitch} from './instances.js';
import {bindAdminSettingsEvents,openAdminSettings,closeAdminSettings} from './settings.js';
import {bindHostingEvents} from './hosting.js';
import {bindProvisioningEvents,submitCloudInstall} from './provisioning.js';
import {bindBackupEvents} from './backup.js';
const local={id:'local',kind:'local-docker',label:'This computer'};
const cloud={id:'cloud',kind:'azure-container-apps',label:'Sample Azure',subscriptionId:'synthetic-subscription',resourceGroup:'synthetic-group'};
const qa=window.qa={state,ready:false,failWelcome:true,failPreferences:true,failHosts:false,failCheck:false,connections:[local,cloud],writes:[],calls:[],beginSetupTask,prepareSetupTarget,cancelSetupTask,confirmInstanceSwitch,openAdminSettings,closeAdminSettings};
const preferences={settings:{updates:{channel:'stable',automatic:false}},update:{version:'0.4.1202-beta',phase:'idle',supported:true}};
const welcome={recentInstances:[],defaultInstance:{kind:'local',homeDir:'/synthetic/default',available:false},instancesDirectory:'/synthetic/assistants'};
const cloudOptions={kind:'azure-container-apps',location:'centralus',timezone:'America/Chicago',image:'fwdslsh/fhold-assistant:0.4.1202-beta',environments:[],storageAccounts:[]};
state.api={
welcome:async()=>{if(qa.failWelcome)throw Error('Synthetic welcome unavailable');return welcome;},
selectedHome:async()=>undefined,
hostingConnections:async()=>{if(qa.failHosts)throw Error('Synthetic host list unavailable');return structuredClone(qa.connections);},
hostingInstances:async()=>[],
appSettings:async()=>{if(qa.failPreferences)throw Error('Synthetic preference read unavailable');return structuredClone(preferences);},
saveAppSettings:async value=>{qa.writes.push(value);Object.assign(preferences.settings.updates,value.updates);return structuredClone(preferences);},
desktopStatus:async()=>({supported:true,installed:false,appImage:'/synthetic/Admin.AppImage',version:'0.4.1202-beta'}),
hostingFeatures:async()=>({directory:true,installation:true}),
hostingInfo:async()=>({instancesDirectory:'/synthetic/assistants'}),
provisioningOptions:async id=>id==='cloud'?cloudOptions:{kind:'directory',instancesDirectory:'/synthetic/assistants'},
installationReadiness:async()=>({ok:true}),
hostingSaveConnection:async value=>{qa.writes.push({host:value});qa.connections.push(value);if(qa.failHostsAfterSave)qa.failHosts=true;return value;},
hostingUpdateConnection:async(id,value)=>{qa.writes.push({host:value});qa.connections=qa.connections.map(item=>item.id===id?value:item);return value;},
hostingCheckConnection:async()=>{if(qa.failCheck)throw Error('Synthetic SSH connection refused');return {ok:true,checks:[]};},
prepareNewInstance:async target=>qa.calls.push({prepare:target}),
openInstance:async target=>{qa.calls.push({open:target});if(qa.failOpen)throw Error('Synthetic selection unavailable');qa.selected=target;},
snapshot:async()=>{
const known=value=>({state:'known',value});
return {identity:{ref:qa.selected.ref,name:'Sample cloud',location:qa.selected.ref.resourceId},lifecycle:known('deployed'),services:known([]),deployment:known({warnings:[]}),operations:{},agent:{access:{state:'not-inspected'}}};
},
closeInstance:async()=>qa.calls.push({close:true}),
provisioningPreview:async input=>{qa.calls.push({preview:input});return {summary:'Create one synthetic assistant.',image:input.request.image,resources:[{action:'create',type:'Container App',name:input.request.name}],warnings:[],ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/synthetic-group/providers/Microsoft.App/containerApps/'+input.request.name}};},
provisioningInstall:async input=>{qa.calls.push({install:input});return {state:'failed',step:'initialization',message:'Synthetic initialization failed.',reference:'synthetic-continuation',ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/synthetic-group/providers/Microsoft.App/containerApps/sample-cloud'}};},
provisioningResume:async input=>{
qa.calls.push({resume:input});
if(qa.finishAzure)return {state:'completed',ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/synthetic-group/providers/Microsoft.App/containerApps/sample-cloud'}};
return {state:'running',step:'initialization',message:'Synthetic work still running.',reference:'synthetic-continuation'};
}
};
bindUiEvents();bindInstanceEvents();bindAdminSettingsEvents();bindHostingEvents();bindProvisioningEvents();bindBackupEvents();
document.getElementById('install-form').addEventListener('submit',event=>{event.preventDefault();void submitCloudInstall();});
await initializeAdmin();qa.ready=true;
`;
	const renderer = await launchAdminRenderer(script);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 900 } });
		const errors = [];
		page.on('pageerror', (error) => {
			errors.push(error.message);
			console.error(error.stack);
		});
		let consent = false;
		page.on('dialog', (dialog) => (consent ? dialog.accept() : dialog.dismiss()));
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.qa?.ready);
		const screenshot = async (name) => {
			if (process.env.FH_ADMIN_ENTRY_EVIDENCE) {
				mkdirSync(process.env.FH_ADMIN_ENTRY_EVIDENCE, { recursive: true });
				await page.screenshot({
					path: join(process.env.FH_ADMIN_ENTRY_EVIDENCE, name + '.png'),
					fullPage: true
				});
			}
		};
		const idle = () => page.waitForFunction(() => !window.qa.state.operationInFlight);
		expect(await page.locator('#error-state').isVisible()).toBe(true);
		expect(await page.locator('#error-message').innerText()).toContain(
			'Synthetic welcome unavailable'
		);
		expect(await page.locator('#retry-startup').isVisible()).toBe(true);
		expect(await page.locator('#retry-snapshot').isHidden()).toBe(true);
		await screenshot('startup-error');
		await page.locator('#error-state [data-admin-settings]').click();
		await page.waitForFunction(() => !document.getElementById('admin-settings-retry').hidden);
		expect(await page.locator('#admin-update-channel').isDisabled()).toBe(true);
		expect(await page.locator('#admin-update-automatic').isDisabled()).toBe(true);
		expect(await page.locator('#admin-update-channel').inputValue()).toBe('');
		expect(
			await page.locator('#admin-update-automatic').evaluate((input) => input.indeterminate)
		).toBe(true);
		expect(await page.locator('#admin-desktop-install').isVisible()).toBe(true);
		expect(await page.locator('#hosting-manager-list').innerText()).toContain('Sample Azure');
		await page.locator('#admin-update-channel').dispatchEvent('change');
		expect(await page.evaluate(() => window.qa.writes.length)).toBe(0);
		await screenshot('settings-partial-failure');
		await page.evaluate(() => (window.qa.failPreferences = false));
		await page.locator('#admin-settings-retry').click();
		await page.waitForFunction(() => !document.getElementById('admin-update-channel').disabled);
		expect(await page.locator('#admin-update-automatic').isChecked()).toBe(false);
		await page.locator('#admin-update-channel').selectOption('beta');
		await page.waitForFunction(() => window.qa.writes.length === 1);
		expect(await page.evaluate(() => window.qa.writes[0])).toEqual({
			updates: { channel: 'beta', automatic: false }
		});
		expect(await page.locator('#admin-settings-message').innerText()).toBe('Saved.');
		await page.locator('#admin-settings-back').click();
		expect(await page.locator('#error-state').isVisible()).toBe(true);
		await page.evaluate(async () => {
			window.qa.state.operationInFlight = true;
			await window.qa.openAdminSettings();
		});
		expect(await page.locator('#admin-settings').isVisible()).toBe(true);
		await page.evaluate(() => {
			window.qa.state.operationInFlight = false;
			window.qa.closeAdminSettings();
		});
		await page.evaluate(() => (window.qa.failWelcome = false));
		await page.locator('#retry-startup').click();
		await page.waitForFunction(() => !document.getElementById('instance-welcome').hidden);
		await page.evaluate(() => {
			window.qa.state.currentSnapshot = {
				identity: {
					ref: { kind: 'local-docker', homeDir: '/synthetic/original' },
					name: 'Original'
				}
			};
			window.qa.state.currentConfig = { marker: 'original' };
			window.qa.state.dirtyForms.add('discord-connections-form');
			document.getElementById('discord-users').value = 'unsaved-original';
		});
		await page.locator('#begin-new-instance').click();
		await page.waitForFunction(() => !document.getElementById('install').disabled);
		expect(await page.evaluate(() => window.qa.state.currentConfig.marker)).toBe('original');
		expect(
			await page.evaluate(() => window.qa.state.dirtyForms.has('discord-connections-form'))
		).toBe(true);
		// An invalid name is explained under the field and stays until corrected.
		await page.locator('#install-instance-name').fill('Bad Name!');
		await page.locator('#install').click();
		expect(await page.locator('#install-instance-name-error').isVisible()).toBe(true);
		expect(await page.locator('#install-instance-name-error').innerText()).toContain(
			'lowercase letters'
		);
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('install-instance-name');
		await page.locator('#install-instance-name').fill('draft-name');
		expect(await page.locator('#install-instance-name-error').isHidden()).toBe(true);
		await page.locator('#install-add-host').click();
		await page.waitForFunction(() => !document.getElementById('hosting-add-form').hidden);
		// A missing host name is explained under its field, as in the installer.
		await page.locator('#hosting-host').fill('sample.invalid');
		await page.locator('#hosting-add-form button[type=submit]').click();
		expect(await page.locator('#hosting-label-error').isVisible()).toBe(true);
		expect(await page.locator('#hosting-label-error').getAttribute('class')).toBe('error-note');
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('hosting-label');
		await page.locator('#hosting-label').fill('Sample SSH');
		expect(await page.locator('#hosting-label-error').isHidden()).toBe(true);
		// The CLI name derives from the label, so its message clears with it.
		expect(await page.locator('#hosting-add-form .error-note:visible').count()).toBe(0);
		await page.evaluate(() => (window.qa.failHostsAfterSave = true));
		await page.locator('#hosting-add-form button[type=submit]').click();
		await idle();
		expect(await page.locator('#hosting-manager-status').innerText()).toContain(
			'Host saved. The host list could not be refreshed.'
		);
		expect(await page.locator('#hosting-add-form').isHidden()).toBe(true);
		expect(await page.locator('#hosting-manager-list').innerText()).toContain('Sample SSH');
		expect(await page.locator('#hosting-retry-list').isVisible()).toBe(true);
		await page.evaluate(() => {
			window.qa.failHosts = false;
			window.qa.failHostsAfterSave = false;
		});
		await page.locator('#hosting-retry-list').click();
		await idle();
		await page.getByRole('button', { name: 'Edit Sample SSH', exact: true }).click();
		await page.locator('#hosting-label').fill('Sample SSH updated');
		await page.evaluate(() => (window.qa.failCheck = true));
		await page.locator('#hosting-add-form button[type=submit]').click();
		await idle();
		expect(await page.locator('#hosting-manager-status').innerText()).toContain(
			'Host saved. Could not check Sample SSH updated.'
		);
		expect(await page.locator('#hosting-manager-list').innerText()).toContain('Sample SSH updated');
		expect(await page.locator('#hosting-add-form').isHidden()).toBe(true);
		expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Edit Sample SSH updated');
		await page.locator('#admin-settings-back').click();
		expect(await page.locator('#install-instance-name').inputValue()).toBe('draft-name');
		await page.waitForFunction(() =>
			[...document.getElementById('install-host').options].some(
				(option) => option.textContent === 'Sample SSH updated'
			)
		);
		// A preview may select a new native target; Cancel restores the original
		// target without starting, stopping or reconciling any container.
		await page.evaluate(() =>
			window.qa.prepareSetupTarget({ kind: 'local', homeDir: '/synthetic/new' })
		);
		await page.locator('#install-cancel').click();
		await idle();
		expect(await page.locator('#instance-welcome').isVisible()).toBe(true);
		expect(await page.evaluate(() => window.qa.calls.at(-1))).toEqual({
			open: { kind: 'local', homeDir: '/synthetic/original' }
		});
		expect(await page.locator('#discord-users').inputValue()).toBe('unsaved-original');
		expect(
			await page.evaluate(() => window.qa.state.dirtyForms.has('discord-connections-form'))
		).toBe(true);
		// Restore opens directly. Cancel returns to the library without changing the selected target.
		const callsBeforeImport = await page.evaluate(() => window.qa.calls.length);
		await page.locator('#begin-instance-import').click();
		expect(await page.locator('#import-task-choice').isHidden()).toBe(true);
		await page.waitForFunction(() => !document.getElementById('preview-instance-restore').disabled);
		expect(await page.locator('#instance-restore-form').isVisible()).toBe(true);
		await page.locator('#instance-import-cancel').click();
		await page.waitForFunction(() => !document.getElementById('instance-welcome').hidden);
		expect(await page.evaluate(() => window.qa.calls.length)).toBe(callsBeforeImport);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('#begin-instance-import').press('Enter');
		expect(await page.locator('#instance-restore-form').isVisible()).toBe(true);
		await page.locator('#instance-restore-source').fill('/synthetic/export');
		await page.locator('#import-choice-back').click();
		expect(await page.locator('#import-task-choice').isVisible()).toBe(true);
		await page.locator('#import-recover-choice').click();
		expect(await page.locator('#instance-restore-source').inputValue()).toBe('/synthetic/export');
		await page.locator('#import-choice-back').click();
		await page.locator('#begin-portable-import').click();
		expect(await page.locator('#install-section').isVisible()).toBe(true);
		expect(await page.evaluate(() => window.qa.state.importContentAfterInstall)).toBe(true);
		await page.locator('#install-cancel').click();
		await idle();
		expect(await page.locator('#instance-welcome').isVisible()).toBe(true);
		await page.setViewportSize({ width: 1280, height: 900 });
		expect(
			await page.evaluate(() => window.qa.state.dirtyForms.has('discord-connections-form'))
		).toBe(true);
		// Azure Configure -> Review -> Edit -> Review -> Outcome is one task at a time.
		await page.locator('#begin-new-instance').click();
		await page.waitForFunction(() =>
			[...document.getElementById('install-host').options].some(
				(option) => option.value === 'cloud'
			)
		);
		await page.locator('#install-host').selectOption('cloud');
		await idle();
		await page.waitForFunction(
			() =>
				window.qa.state.installOptions?.kind === 'azure-container-apps' &&
				!document.getElementById('install').disabled
		);
		expect(await page.locator('#install-region').isVisible()).toBe(true);
		expect(await page.locator('#install-environment').isVisible()).toBe(true);
		await page.locator('[data-install-option="runtime"]').click();
		await page.locator('#install-cpu').fill('0.5');
		expect(await page.locator('#install-actions').isHidden()).toBe(true);
		await page.locator('#install-options-back').click();
		// Back returns to the same option and preserves its values.
		await page.locator('[data-install-option="runtime"]').click();
		expect(await page.locator('#install-cpu').inputValue()).toBe('0.5');
		await page.locator('#install-options-back').click();
		expect(await page.locator('#install-options-back').isHidden()).toBe(true);
		expect(await page.locator('#install-option-summary-runtime').innerText()).toContain('0.5 CPU');
		expect(await page.evaluate(() => document.activeElement?.dataset.installOption)).toBe(
			'runtime'
		);
		await page.locator('#install-instance-name').fill('sample-cloud');
		await page.locator('#install').click();
		await idle();
		expect(await page.locator('#install-configure').isHidden()).toBe(true);
		expect(await page.locator('#install-review').isVisible()).toBe(true);
		expect(await page.locator('#install-review-host').innerText()).toBe(
			'Sample Azure · synthetic-group'
		);
		expect(await page.locator('#install-review-name').innerText()).toBe('sample-cloud');
		expect(await page.locator('#install-continuation').isHidden()).toBe(true);
		await screenshot('azure-review-desktop');
		await page.locator('#install-edit').click();
		expect(await page.locator('#install-configure').isVisible()).toBe(true);
		expect(await page.locator('#install-instance-name').inputValue()).toBe('sample-cloud');
		await page.locator('#install').click();
		await idle();
		await page.locator('#install-cloud-confirm').check();
		await page.locator('#install').click(); // dismiss existing draft-discard confirmation
		await idle();
		expect(await page.evaluate(() => window.qa.calls.filter((call) => call.install).length)).toBe(
			0
		);
		expect(await page.locator('#install-review').isVisible()).toBe(true);
		consent = true;
		await page.locator('#install').click();
		await idle();
		await page.waitForFunction(() => !document.getElementById('install-continuation').hidden);
		expect(await page.locator('#install-configure').isHidden()).toBe(true);
		expect(await page.locator('#install-review').isHidden()).toBe(true);
		expect(await page.locator('#install-actions').isHidden()).toBe(true);
		expect(await page.locator('#install-continuation-title').innerText()).toBe(
			'Installation needs attention'
		);
		expect(await page.locator('#install-continuation-target').innerText()).toContain(
			'Sample Azure'
		);
		expect(await page.locator('#install-cancel').innerText()).toBe('Close setup');
		expect(await page.locator('#install-status').isHidden()).toBe(true);
		expect(await page.evaluate(() => window.qa.calls.filter((call) => call.install).length)).toBe(
			1
		);
		await screenshot('azure-outcome-desktop');
		await page.setViewportSize({ width: 390, height: 844 });
		await screenshot('azure-outcome-mobile');
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
		).toBe(true);
		await page.locator('#install-continue').click();
		await idle();
		expect(await page.locator('#install-continuation-title').innerText()).toBe(
			'Installation in progress'
		);
		expect(await page.locator('#install-retry-step').isHidden()).toBe(true);
		expect(await page.evaluate(() => window.qa.calls.filter((call) => call.resume).length)).toBe(1);
		await page.evaluate(() => {
			window.qa.finishAzure = true;
			window.qa.failOpen = true;
		});
		await page.locator('#install-continue').click();
		await idle();
		expect(await page.locator('#install-continuation-title').innerText()).toBe(
			'Assistant installed'
		);
		expect(await page.locator('#install-continuation-detail').innerText()).toContain(
			'Synthetic selection unavailable'
		);
		expect(await page.locator('#install').isHidden()).toBe(true);
		expect(await page.locator('#install-continue').isHidden()).toBe(true);
		await page.getByRole('button', { name: 'Open assistant', exact: true }).press('Enter');
		await idle();
		const attempts = await page.evaluate(() => window.qa.calls);
		expect(attempts.filter((call) => call.install)).toHaveLength(1);
		expect(attempts.filter((call) => call.resume)).toHaveLength(2);
		const opens = attempts.filter(({ open }) => open?.ref?.resourceId.endsWith('/sample-cloud'));
		expect(opens).toHaveLength(2);
		expect(opens[0]).toEqual(opens[1]);
		// A Knowledge launch cannot change the selected target underneath it.
		await page.evaluate(() => (window.qa.state.knowledgeOpening = true));
		expect(await page.evaluate(() => window.qa.confirmInstanceSwitch())).toBe(false);
		expect(await page.evaluate(() => window.qa.beginSetupTask())).toBe(false);
		expect(
			await page.evaluate(async () => {
				try {
					await window.qa.prepareSetupTarget({ kind: 'local', homeDir: '/blocked' });
					return false;
				} catch {
					return true;
				}
			})
		).toBe(true);
		await page.evaluate(() => {
			window.qa.state.knowledgeOpening = false;
			window.qa.failOpen = false;
		});
		await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
		await page.waitForFunction(() => document.getElementById('install-section').hidden);
		expect(await page.locator('#app-shell').isVisible()).toBe(true);
		expect(await page.evaluate(() => window.qa.state.currentSnapshot.identity.name)).toBe(
			'Sample cloud'
		);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 60000);

it('shows host checks in progress and offers Clear search when nothing matches', async () => {
	const script = `
import {state} from './state.js';
import {bindUiEvents} from './ui.js';
import {bindInstanceEvents,initializeAdmin} from './instances.js';
import {bindAdminSettingsEvents} from './settings.js';
import {bindHostingEvents} from './hosting.js';
import {bindProvisioningEvents} from './provisioning.js';
import {bindBackupEvents} from './backup.js';
const qa=window.qa={state,ready:false,failHosts:false,release:undefined};
const preferences={settings:{updates:{channel:'stable',automatic:false}},update:{version:'0.4.1202-beta',phase:'idle',supported:true}};
state.api={
welcome:async()=>({recentInstances:[{kind:'local',homeDir:'/synthetic/assistants/sample',name:'Sample assistant',available:true}],defaultInstance:{kind:'local',homeDir:'/synthetic/default',available:false},instancesDirectory:'/synthetic/assistants'}),
selectedHome:async()=>undefined,
hostingConnections:async()=>{if(qa.failHosts)throw Error('Synthetic host list unavailable');return [{id:'local',kind:'local-docker',label:'This computer'},{id:'lab',kind:'ssh-docker',label:'Sample SSH',host:'sample.invalid'}];},
hostingInstances:id=>id==='lab'?new Promise(resolve=>{qa.release=()=>resolve([]);}):Promise.resolve([]),
appSettings:async()=>structuredClone(preferences),
desktopStatus:async()=>({supported:false}),
onAppUpdate:()=>{}
};
bindUiEvents();bindInstanceEvents();bindAdminSettingsEvents();bindHostingEvents();bindProvisioningEvents();bindBackupEvents();
await initializeAdmin();qa.ready=true;
`;
	const renderer = await launchAdminRenderer(script);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 800 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.qa?.ready && window.qa.release);
		// The pending host is named on screen, with the shared spinner, not only to screen readers.
		const checking = page.locator('#instance-checking');
		expect(await checking.isVisible()).toBe(true);
		expect(await checking.innerText()).toBe('Checking 1 host…');
		const box = await checking.boundingBox();
		expect(box.width).toBeGreaterThan(100);
		expect(box.height).toBeGreaterThanOrEqual(20);
		expect(await checking.evaluate((element) => element.classList.contains('loading-status'))).toBe(
			true
		);
		expect(await page.locator('#instance-count').getAttribute('aria-live')).toBe('polite');
		expect(await page.locator('#instance-count').textContent()).toBe('1 assistant');
		await page.evaluate(() => window.qa.release());
		await page.waitForFunction(() => document.getElementById('instance-checking').hidden);
		// A search without results is cleared from the empty state; Add host does not help it.
		await page.locator('#instance-search').fill('no-such-assistant');
		expect(await page.locator('#instance-empty-title').innerText()).toBe('No matching assistants');
		expect(await page.locator('#instance-clear-search').isVisible()).toBe(true);
		expect(await page.locator('#instance-empty-add-host').isHidden()).toBe(true);
		await page.locator('#instance-clear-search').click();
		expect(await page.locator('#instance-search').inputValue()).toBe('');
		expect(await page.locator('#instance-empty').isHidden()).toBe(true);
		expect(await page.locator('#recent-instances .instance-choice').count()).toBe(1);
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('instance-search');
		// A failed read of the host list has no host to name.
		await page.evaluate(() => {
			window.qa.failHosts = true;
			document.getElementById('instance-welcome').dispatchEvent(new Event('library-refresh'));
		});
		await page.waitForFunction(() => document.querySelector('#instance-discovery-errors .error-note'));
		expect(await page.locator('#instance-discovery-errors .error-note').innerText()).toBe(
			'Synthetic host list unavailable'
		);
		await page.setViewportSize({ width: 320, height: 740 });
		const retryHosts = page.getByRole('button', { name: 'Retry reading hosts', exact: true });
		await retryHosts.press('Enter');
		await page.waitForFunction(
			() => document.activeElement?.textContent === 'Retry reading hosts',
			undefined,
			{ timeout: 1000 }
		);
		await page.locator('#instance-search').fill('no-such-assistant');
		expect(await page.locator('#instance-empty-title').innerText()).toBe('No matching assistants');
		expect(await page.locator('#instance-clear-search').isVisible()).toBe(true);
		await page.locator('#instance-clear-search').press('Enter');
		expect(await page.locator('#recent-instances .instance-choice').count()).toBe(1);
		expect(await page.evaluate(() => document.activeElement?.id)).toBe('instance-search');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
		expect(await page.locator('#instance-discovery-errors .error-note').isVisible()).toBe(true);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 60000);
