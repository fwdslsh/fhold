import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.ts';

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
		await page.evaluate(() => window.updateQa.publish('available'));
		expect(await notice.isHidden()).toBe(true);
		await page.setViewportSize({ width: 390, height: 700 });
		await page.evaluate(() => window.updateQa.publish('available', '0.5.0-beta.2'));
		const box = await notice.boundingBox();
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(390);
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
openInstance:async target=>qa.calls.push({open:target}),
closeInstance:async()=>qa.calls.push({close:true}),
provisioningPreview:async input=>{qa.calls.push({preview:input});return {summary:'Create one synthetic assistant.',image:input.request.image,resources:[{action:'create',type:'Container App',name:input.request.name}],warnings:[],ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/synthetic-group/providers/Microsoft.App/containerApps/'+input.request.name}};},
provisioningInstall:async input=>{qa.calls.push({install:input});return {state:'failed',step:'initialization',message:'Synthetic initialization failed.',reference:'synthetic-continuation',ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/synthetic-group/providers/Microsoft.App/containerApps/sample-cloud'}};},
provisioningResume:async input=>{qa.calls.push({resume:input});return {state:'running',step:'initialization',message:'Synthetic work still running.',reference:'synthetic-continuation'};}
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
		// Import task choices do not select a host or clear existing edits.
		await page.locator('#begin-instance-import').click();
		expect(await page.locator('#import-task-choice').isVisible()).toBe(true);
		expect(await page.locator('#instance-restore-form').isHidden()).toBe(true);
		expect(await page.locator('#instance-import-progress').isHidden()).toBe(true);
		await page.locator('#import-recover-choice').click();
		await page.waitForFunction(() => !document.getElementById('preview-instance-restore').disabled);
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
		await page.locator('[data-install-option="runtime"]').click();
		await page.locator('#install-cpu').fill('0.5');
		expect(await page.locator('#install-actions').isHidden()).toBe(true);
		await page.locator('#install-options-back').click();
		// Each option panel ends with Done, and its row then shows the kept values.
		await page.locator('[data-install-option="runtime"]').click();
		expect(await page.locator('#install-cpu').inputValue()).toBe('0.5');
		await page.locator('#install-options-done').click();
		expect(await page.locator('#install-options-done').isHidden()).toBe(true);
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
		expect(await page.locator('#instance-count').isVisible()).toBe(true);
		expect(await page.locator('#instance-count').innerText()).toBe('1 assistant');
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
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 60000);
