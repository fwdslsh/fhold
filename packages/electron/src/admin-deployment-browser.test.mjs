import { expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.ts';
import { defaultStackConfig } from '../../lib/src/control-plane/stack-config.ts';
import { dockerDeploymentOperations } from '../../lib/src/hosting/docker-deployment.ts';
import { invokeOperation, supportedOperation } from '../../lib/src/management/contracts.ts';

// Actual renderer and shared draft backend; only host IO is synthetic. No live instance is used.
it('preserves edits, removes reverted pending values and refreshes saved settings after explicit apply', async () => {
	const temporary = mkdtempSync(join(tmpdir(), 'fhold-deployment-browser-'));
	const output = process.env.FH_ADMIN_UX_OUTPUT || temporary;
	mkdirSync(output, { recursive: true });
	let config = defaultStackConfig('/synthetic/review');
	config.assistant.keepalive = {
		mode: 'off',
		url: 'https://original.example/api/info',
		auth: 'opencode'
	};
	let record = {},
		confirmed = false,
		failed = false,
		inspectionGate;
	const calls = [],
		errors = [];
	const ref = { kind: 'local-docker', connectionId: 'local', homeDir: '/synthetic/review' };
	const store = {
		deployment: () => structuredClone(record),
		saveDeployment: (_ref, value) => {
			record = structuredClone(value);
		}
	};
	const ops = dockerDeploymentOperations(
		ref,
		{
			saveConfig: supportedOperation(async (input) => {
				config = structuredClone(input.config);
			})
		},
		{
			restart: supportedOperation(async () => {
				if (failed) throw Error('Synthetic activation failed');
				return { state: 'completed' };
			})
		},
		async () => ({ ref, name: 'Review', services: [], warnings: [], capabilities: {} }),
		async () => structuredClone(config),
		store
	).operations;
	const known = (value) => ({ state: 'known', value });
	const snapshot = () => ({
		identity: { ref, name: 'Review', location: '/synthetic/review' },
		lifecycle: known('ready'),
		deployment: known({ warnings: [] }),
		services: known(config.assistant.fhonePort ? [{ name: 'assistant', state: 'running' }] : []),
		operations: {
			...Object.fromEntries(
				['inspect', 'prepare', 'discard', 'apply'].map((key) => [
					'host.deployment.' + key,
					{ support: 'supported', availability: { state: 'ready' } }
				])
			),
			'apps.fhone.choosePort': { support: 'supported', availability: { state: 'ready' } },
			'apps.fhone.pair': { support: 'supported', availability: { state: 'ready' } },
			'host.start': { support: 'supported', availability: { state: 'ready' } }
		},
		pendingChanges: known({ pending: !!record.draft }),
		agent: {
			access: { state: 'not-inspected' },
			account: { state: 'not-inspected' },
			models: { state: 'not-inspected' },
			readiness: { state: 'not-inspected' }
		},
		apps: {
			config: known({
				credentials: {},
				portalMappings: { discord: { default: '', users: {} }, slack: { default: '', users: {} } },
				portalSecrets: { discord: {}, slack: {} }
			}),
			connections: { state: 'not-inspected' },
			status: { state: 'not-inspected' }
		},
		data: {}
	});
	const bootstrap = `import {state} from './state.js'; import {bindUiEvents,showView} from './ui.js'; import {render} from './snapshot.js'; import {bindConfigurationEvents} from './configuration.js'; import {bindRuntimeEvents} from './runtime.js'; import {openDetail} from './navigation.js'; state.api={snapshot:()=>window.bridge('snapshot'),operation:(name,input)=>window.bridge(name,input),confirmRestart:()=>window.bridge('confirm'),applyDeployment:()=>window.bridge('apply')}; bindUiEvents();bindConfigurationEvents();bindRuntimeEvents();render(await state.api.snapshot());showView('system');openDetail('keepalive-settings');window.ready=true;`;
	const renderer = await launchAdminRenderer(bootstrap);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 900 } });
		page.setDefaultTimeout(5000);
		page.on('pageerror', (error) => errors.push(error.message));
		await page.exposeFunction('bridge', async (name, input) => {
			calls.push({ name, input });
			if (name === 'snapshot') return snapshot();
			if (name === 'confirm') return confirmed;
			if (name === 'apps.fhone.choosePort') return 48174;
			if (name === 'apps.fhone.pair')
				return { port: config.assistant.fhonePort, code: '012345ABCD', expires: Date.now() + 300000 };
			if (name === 'apply') {
				const outcome = await invokeOperation(ops.apply, undefined, { confirmed: true });
				return { snapshot: snapshot(), outcome };
			}
			const key = name.split('.').at(-1);
			if (key === 'inspect') await inspectionGate;
			return invokeOperation(ops[key], input);
		});
		await page.goto(renderer.url);
		const idle = () => page.waitForFunction(() => document.body.dataset.busy === 'false');
		await page.waitForFunction(
			() => window.ready && !document.querySelector('#keepalive-edit-form').hidden
		);
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('off');
		expect(await page.locator('#deployment-keepalive-auth').inputValue()).toBe('opencode');
		expect(await page.locator('#keepalive-connection-fields').isVisible()).toBe(false);
		// The footer is always present; Save waits for an unsaved change.
		expect(await page.locator('#keepalive-edit-form [type=submit]').isVisible()).toBe(true);
		expect(await page.locator('#keepalive-edit-form [type=submit]').isDisabled()).toBe(true);
		expect(await page.locator('#keepalive-edit-form [type=submit]').innerText()).toBe('Save changes');
		expect(
			await page.getByRole('button', { name: 'Cancel', exact: true }).and(page.locator('#keepalive-edit-form button')).isEnabled()
		).toBe(true);
		// A response must preserve even edits made after the refresh began.
		let releaseInspection;
		inspectionGate = new Promise((resolve) => {
			releaseInspection = resolve;
		});
		await page.locator('#load-keepalive-settings').click();
		await page.waitForFunction(() => document.body.dataset.busy === 'true');
		await page.locator('#deployment-keepalive-mode').selectOption('always');
		await page.locator('#deployment-keepalive-url').fill('https://pending.example/api/info');
		releaseInspection();
		inspectionGate = undefined;
		await idle();
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('always');
		expect(await page.locator('#deployment-keepalive-url').inputValue()).toBe(
			'https://pending.example/api/info'
		);
		await page
			.locator('#page-location')
			.getByRole('button', { name: 'Back to System', exact: true })
			.click();
		await page.locator('#keepalive-settings').waitFor({ state: 'hidden' });
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		await page.locator('[data-detail-target="keepalive-settings"]').click();
		await idle();
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('always');
		// Another form's saved draft must survive saving/reverting this one.
		await invokeOperation(ops.prepare, { environment: { FH_TIMEZONE: 'UTC' } });
		await page.locator('#keepalive-edit-form [type=submit]').click();
		await idle();
		expect(record.draft.environment).toEqual({
			FH_TIMEZONE: 'UTC',
			FH_KEEPALIVE_MODE: 'always',
			FH_KEEPALIVE_URL: 'https://pending.example/api/info'
		});
		expect(config.assistant.keepalive.mode).toBe('off');
		expect(calls.some((call) => call.name === 'apply')).toBe(false);
		expect(await page.locator('#keepalive-edit-form [data-draft-action]').first().isDisabled()).toBe(
			true
		);
		expect(await page.locator('#keepalive-edit-form [type=submit]').isVisible()).toBe(true);
		expect(await page.locator('#discard-keepalive').isVisible()).toBe(true);
		await page.locator('#deployment-keepalive-url').fill('https://original.example/api/info');
		await page.locator('#deployment-keepalive-mode').selectOption('off');
		await page.locator('#keepalive-edit-form [type=submit]').click();
		await idle();
		expect(record.draft).toEqual({ environment: { FH_TIMEZONE: 'UTC' } });
		expect(await page.locator('#keepalive-pending').isVisible()).toBe(false);
		// Explicit discard cancels safely and only removes this editor's pending values.
		await page.locator('#deployment-keepalive-mode').selectOption('confirmed');
		await page.locator('#keepalive-edit-form [type=submit]').click();
		await idle();
		page.once('dialog', (dialog) => dialog.dismiss());
		await page.locator('#discard-keepalive').click();
		expect(record.draft.environment.FH_KEEPALIVE_MODE).toBe('confirmed');
		page.once('dialog', (dialog) => dialog.accept());
		await page.locator('#discard-keepalive').click();
		await idle();
		expect(record.draft).toEqual({ environment: { FH_TIMEZONE: 'UTC' } });
		// A failed activation retains the pending draft and exposes the error; success refreshes the form.
		await page.locator('#deployment-keepalive-mode').selectOption('confirmed');
		await page.locator('#keepalive-edit-form [type=submit]').click();
		await idle();
		confirmed = true;
		failed = true;
		await page.locator('[data-view=system]').click();
		await page.locator('[data-detail-target=runtime-services]').click();
		await page.locator('#start-stack').click();
		await idle();
		expect(record.draft.environment.FH_KEEPALIVE_MODE).toBe('confirmed');
		expect(await page.locator('.runtime-panel [data-action-status]').textContent()).toContain(
			'Synthetic activation failed'
		);
		expect(await page.locator('#deployment-keepalive-current').textContent()).toContain(
			'confirmed'
		);
		expect(await page.locator('#keepalive-pending').textContent()).toContain('not active');
		failed = false;
		await page.locator('#start-stack').click();
		await idle();
		await page.waitForFunction(() =>
			document.querySelector('#deployment-keepalive-current').textContent.includes('confirmed')
		);
		expect(record.draft).toBeUndefined();
		await page.evaluate(async () => {
			const { showView } = await import('./ui.js');
			const { openDetail } = await import('./navigation.js');
			showView('system');
			openDetail('keepalive-settings');
		});
		await idle();
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('confirmed');
		expect(await page.locator('#keepalive-pending').isVisible()).toBe(false);
		await page.screenshot({ path: join(output, 'keepalive-desktop.png'), fullPage: true });
		await page.setViewportSize({ width: 390, height: 844 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		await page.screenshot({ path: join(output, 'keepalive-mobile.png'), fullPage: true });
		const saveDistance = await page
			.locator('#keepalive-edit-form [type=submit]')
			.evaluate(
				(element) =>
					element.getBoundingClientRect().top -
					document.querySelector('#deployment-keepalive-mode').getBoundingClientRect().top
			);
		expect(saveDistance).toBeLessThan(900);

		// The Apps switch owns only the voice port in the same deployment draft.
		await invokeOperation(ops.prepare, { environment: { FH_TIMEZONE: 'Asia/Tokyo' } });
		confirmed = false;
		await page.locator('[data-view="connections"]').click();
		await page.locator('[data-detail-target="fhone-connection"]').click();
		const gateway = page.getByRole('switch', { name: 'Voice gateway' });
		const pair = page.locator('#fhone-pair');
		await gateway.check();
		await page.locator('#fhone-apply').waitFor();
		await idle();
		expect(config.assistant.fhonePort).toBeUndefined();
		expect(record.draft.environment).toEqual({ FH_FHONE_PORT: '48174', FH_TIMEZONE: 'Asia/Tokyo' });
		expect(await pair.isVisible()).toBe(false);
		await gateway.uncheck();
		await idle();
		expect(record.draft.environment).toEqual({ FH_TIMEZONE: 'Asia/Tokyo' });
		await gateway.check();
		await page.locator('#fhone-apply').waitFor();
		await idle();
		confirmed = true;
		await page.locator('#fhone-apply').click();
		await pair.waitFor();
		await page.screenshot({ path: join(output, 'fhone-mobile.png') });
		expect(config.assistant.fhonePort).toBe(48174);
		expect(calls.some((call) => call.name === 'apps.fhone.pair')).toBe(false);
		await pair.click();
		await page.locator('#fhone-pairing').waitFor();
		await page.screenshot({ path: join(output, 'fhone-pairing-mobile.png') });
		expect(await page.locator('#fhone-open').getAttribute('href')).toBe('http://127.0.0.1:48174/#pair=012345ABCD');
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.keyboard.press('Escape');
		await page.waitForFunction(() => !document.querySelector('#fhone-code').textContent);
		expect(await page.locator('#fhone-open').getAttribute('href')).toBeNull();
		await page.evaluate(async () => {
			const { render } = await import('./snapshot.js');
			const { state } = await import('./state.js');
			render({ ...state.currentSnapshot, services: { state: 'known', value: [] } });
		});
		expect(await pair.isVisible()).toBe(false);
		expect(await page.locator('#fhone-status').textContent()).toContain('Start the Assistant');
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.screenshot({ path: join(output, 'fhone-desktop.png') });
		await gateway.uncheck();
		await idle();
		expect(config.assistant.fhonePort).toBeUndefined();
		expect(await pair.isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { renderNavigationCapabilities } = await import('./navigation.js');
			renderNavigationCapabilities({ operations: { 'apps.fhone.choosePort': { support: 'unsupported' } } });
		});
		expect(await page.locator('[data-detail-target="fhone-connection"]').evaluate((row) => row.hidden)).toBe(true);
		await page.setViewportSize({ width: 390, height: 844 });
		// Failed discovery is not an empty success; retry only the failed host.
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { renderWelcome } = await import('./instances.js');
			state.api.hostingConnections = async () => [
				{ id: 'lab', kind: 'ssh-docker', label: 'Lab', host: 'lab.example' }
			];
			window.hostReads = 0;
			state.api.hostingInstances = async () => {
				window.hostReads++;
				if (window.hostReads === 1) throw Error('Connection timed out');
				return [];
			};
			renderWelcome({
				defaultInstance: { kind: 'local', homeDir: '/missing', available: false },
				recentInstances: []
			});
		});
		await page.waitForFunction(() =>
			document.querySelector('#instance-discovery-errors').textContent.includes('timed out')
		);
		expect(await page.locator('#instance-empty-title').textContent()).toBe(
			'Some hosts could not be checked'
		);
		await page.locator('#instance-discovery-errors button').click();
		await page.waitForFunction(
			() => document.querySelector('#instance-empty-title').textContent === 'No assistants found'
		);
		expect(await page.evaluate(() => window.hostReads)).toBe(2);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
		rmSync(temporary, { recursive: true, force: true });
	}
}, 30000);

// Review fixes for System: problem states in words with a mark, one title for the
// image page and its row, a timezone chosen from the runtime's list, and a retry
// beside a failed read.
it('names stopped and unhealthy services, validates the timezone and retries a failed read', async () => {
	const bootstrap = `
import {state} from './state.js';
import {bindUiEvents,showView} from './ui.js';
import {render} from './snapshot.js';
import {bindConfigurationEvents} from './configuration.js';
import {bindRuntimeEvents} from './runtime.js';
import {openDetail} from './navigation.js';
const known=value=>({state:'known',value});
const ready={support:'supported',availability:{state:'ready'}};
const snapshot={identity:{ref:{kind:'local-docker',homeDir:'/synthetic/system'},name:'Sample',location:'/synthetic/system'},lifecycle:known('ready'),deployment:known({warnings:[]}),pendingChanges:known({pending:false}),
services:known([{name:'assistant',state:'exited'},{name:'guardian',state:'running',health:'unhealthy'},{name:'discord',state:'running',health:'healthy'},{name:'slack',state:'running',health:'starting'}]),
operations:Object.fromEntries(['host.deployment.inspect','host.deployment.prepare'].map(key=>[key,ready])),
agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:{},portalMappings:{discord:{users:{}},slack:{users:{}}},portalSecrets:{discord:{},slack:{}}}),connections:{state:'not-inspected'},status:{state:'not-inspected'}},data:{},docker:{homeDir:'/synthetic/system',configPath:'/synthetic/system/state/stack.json'}};
const deployment={environment:{FH_TIMEZONE:'UTC',FH_SCHEDULER_ENABLED:'1'},containers:[{name:'assistant',image:'fhold:1.0.0'}],unavailable:{availability:'Use Start and Stop on this host.'}};
window.qa={state,open:openDetail,failRead:true,reads:0,patches:[]};
state.api={snapshot:async()=>snapshot,confirmRestart:async()=>false,operation:async(name,input)=>{
if(name==='host.deployment.inspect'){window.qa.reads++;if(window.qa.failRead)throw Error('Saved service settings could not be read.');return structuredClone(deployment);}
if(name==='host.deployment.prepare'){window.qa.patches.push(input);return structuredClone(deployment);}
throw Error('Unexpected '+name);}};
bindUiEvents();bindConfigurationEvents();bindRuntimeEvents();render(snapshot);showView('system');window.ready=true;`;
	const renderer = await launchAdminRenderer(bootstrap);
	const errors = [];
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 800 } });
		page.setDefaultTimeout(5000);
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.ready);
		const idle = () => page.waitForFunction(() => document.body.dataset.busy === 'false');

		// The index row and its page share one title before any settings are read.
		const imageRow = page.locator('[data-detail-target=deployment-image-settings]');
		expect(await imageRow.locator('strong').innerText()).toBe('Container images');
		expect(
			await page.locator('#deployment-image-settings h2').evaluate((node) => node.textContent)
		).toBe('Container images');
		expect(
			await page.locator('[data-detail-target=deployment-edition] span').innerText()
		).not.toContain('AIO');
		expect(
			(await page.locator('[data-detail-target=recent-logs] span').innerText()).length
		).toBeGreaterThan(0);

		// Problem states are worded, toned and marked at least as strongly as Healthy.
		await page.locator('[data-detail-target=runtime-services]').click();
		const badges = await page.locator('#services .service').evaluateAll((rows) =>
			rows.map((row) => {
				const badge = row.querySelector('.status-badge');
				const mark = getComputedStyle(badge, '::before');
				return {
					name: row.querySelector('strong').textContent,
					text: badge.textContent,
					tone: badge.className.replace('status-badge ', ''),
					mark: mark.content === 'none' ? 0 : parseFloat(mark.width)
				};
			})
		);
		expect(badges).toEqual([
			{ name: 'Personal Assistant', text: 'Stopped', tone: 'warning', mark: 18 },
			{ name: 'Protected access', text: 'Unhealthy', tone: 'warning', mark: 18 },
			{ name: 'Discord', text: 'Healthy', tone: 'success', mark: 6 },
			{ name: 'Slack', text: 'Starting', tone: 'neutral', mark: 0 }
		]);
		expect(await page.locator('#services').innerText()).not.toMatch(/exited|unhealthy|running/);

		// A failed read on Remote workers shows one error and a retry beside it.
		await page.locator('#page-location').getByRole('button', { name: 'Back to System' }).click();
		await page.locator('[data-detail-target=deployment-workers]').click();
		await idle();
		expect(await page.locator('#deployment-workers [role=alert]:visible').allInnerTexts()).toEqual([
			'Saved service settings could not be read.'
		]);
		expect(await page.locator('#workers-retry').isVisible()).toBe(true);

		// A failed read on Scheduling shows one error and a retry beside it.
		await page.locator('#page-location').getByRole('button', { name: 'Back to System' }).click();
		await page.locator('[data-detail-target=deployment-scheduling]').click();
		await idle();
		expect(await page.locator('#deployment-scheduling [role=alert]:visible').allInnerTexts()).toEqual([
			'Saved service settings could not be read.'
		]);
		expect(await page.locator('#scheduling-edit-form').isVisible()).toBe(false);
		await page.evaluate(() => {
			window.qa.failRead = false;
		});
		await page.locator('#scheduling-retry').click();
		await idle();
		// One failed read on each of the two pages above, then this retry.
		expect(await page.evaluate(() => window.qa.reads)).toBe(3);
		expect(await page.locator('#scheduling-retry').isVisible()).toBe(false);
		expect(await page.locator('#workers-retry-row').isHidden()).toBe(true);
		expect(await page.locator('#deployment-scheduling [role=alert]:visible').count()).toBe(0);
		expect(await page.locator('#scheduling-edit-form').isVisible()).toBe(true);

		// The timezone comes from the runtime's IANA list and is checked before saving.
		const timezone = page.locator('#deployment-timezone');
		expect(await timezone.inputValue()).toBe('UTC');
		expect(await timezone.getAttribute('list')).toBe('deployment-timezone-options');
		expect(
			await page.evaluate(() =>
				[...document.querySelectorAll('#deployment-timezone-options option')].some(
					(option) => option.value === 'America/Chicago'
				)
			)
		).toBe(true);
		for (const wrong of ['Chicago', 'america/chicago', '+05:00', 'America/Chicgo']) {
			await timezone.fill(wrong);
			expect(await timezone.evaluate((field) => field.validity.valid)).toBe(false);
		}
		await page.locator('#scheduling-edit-form [type=submit]').click();
		expect(await page.evaluate(() => window.qa.patches)).toEqual([]);
		// The message stays under the field until the value is corrected.
		expect(await page.locator('#deployment-timezone-error').textContent()).toContain(
			'Choose a timezone from the list'
		);
		await timezone.fill('America/Chicago');
		expect(await timezone.evaluate((field) => field.validity.valid)).toBe(true);
		expect(await page.locator('#deployment-timezone-error').isHidden()).toBe(true);
		await page.locator('#scheduling-edit-form [type=submit]').click();
		await idle();
		expect(await page.evaluate(() => window.qa.patches.map((patch) => patch.environment))).toEqual([
			{ FH_TIMEZONE: 'America/Chicago' }
		]);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 30000);
