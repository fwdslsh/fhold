import { expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { defaultStackConfig } from '../../lib/src/control-plane/stack-config.ts';
import { dockerDeploymentOperations } from '../../lib/src/hosting/docker-deployment.ts';
import { invokeOperation, supportedOperation } from '../../lib/src/management/contracts.ts';

// Actual renderer and shared draft backend; only host IO is synthetic. No live instance is used.
it('preserves edits, removes reverted pending values and refreshes saved settings after explicit apply', async () => {
	const admin = join(import.meta.dir, '../admin');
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
		services: known([]),
		operations: {
			...Object.fromEntries(
				['inspect', 'prepare', 'discard', 'apply'].map((key) => [
					'host.deployment.' + key,
					{ support: 'supported', availability: { state: 'ready' } }
				])
			),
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
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="fixture.js"'
	);
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const name = new URL(request.url).pathname.slice(1);
			if (!name) return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (name === 'fixture.js')
				return new Response(bootstrap, { headers: { 'content-type': 'text/javascript' } });
			if (!/^[a-z0-9.-]+$/.test(name)) return new Response('', { status: 404 });
			const file = Bun.file(join(admin, name));
			return (await file.exists()) ? new Response(file) : new Response('', { status: 404 });
		}
	});
	let browser;
	try {
		browser = await chromium.launch({
			headless: true,
			executablePath: process.env.FH_ADMIN_PROVIDER_CHROME || '/usr/bin/google-chrome',
			args: ['--no-sandbox']
		});
		const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
		page.setDefaultTimeout(5000);
		page.on('pageerror', (error) => errors.push(error.message));
		await page.exposeFunction('bridge', async (name, input) => {
			calls.push({ name, input });
			if (name === 'snapshot') return snapshot();
			if (name === 'confirm') return confirmed;
			if (name === 'apply') {
				await invokeOperation(ops.apply, undefined, { confirmed: true });
				return { snapshot: snapshot(), outcome: { state: 'completed' } };
			}
			const key = name.split('.').at(-1);
			if (key === 'inspect') await inspectionGate;
			return invokeOperation(ops[key], input);
		});
		await page.goto(`http://127.0.0.1:${server.port}`);
		const idle = () => page.waitForFunction(() => document.body.dataset.busy === 'false');
		await page.waitForFunction(
			() => window.ready && !document.querySelector('#keepalive-edit-form').hidden
		);
		expect(await page.locator('#deployment-keepalive-mode').inputValue()).toBe('off');
		expect(await page.locator('#deployment-keepalive-auth').inputValue()).toBe('opencode');
		expect(await page.locator('#keepalive-connection-fields').isVisible()).toBe(false);
		expect(await page.locator('#keepalive-edit-form [type=submit]').isVisible()).toBe(false);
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
		expect(await page.locator('#keepalive-edit-form [data-draft-action]').first().isVisible()).toBe(
			false
		);
		expect(await page.locator('#keepalive-edit-form [type=submit]').isVisible()).toBe(false);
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
		await browser?.close();
		server.stop(true);
		rmSync(temporary, { recursive: true, force: true });
	}
}, 30000);
