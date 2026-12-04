import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

// Real renderer, synthetic native responses. No checkpoint contents, credentials or hosts are accessed.
it('imports a checkpoint without an existing instance, reviews native coverage and preserves confirmation/digest boundaries', async () => {
	const admin = join(import.meta.dir, '../admin');
	const known = (value) => ({ state: 'known', value });
	const snapshot = {
		identity: {
			ref: { kind: 'local-docker', connectionId: 'local', homeDir: '/synthetic/restored' },
			name: 'Restored',
			location: '/synthetic/restored'
		},
		lifecycle: known('ready'),
		deployment: known({ warnings: [] }),
		services: known([]),
		operations: {
			'data.recovery.package': { support: 'supported', availability: { state: 'ready' } }
		},
		pendingChanges: known({ pending: false }),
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
	};
	const plan = {
		product: 'fhold',
		scope: 'assistant-checkpoint',
		instanceId: 'review-assistant',
		createdAt: Date.UTC(2026, 11, 1),
		generation: 'a'.repeat(64),
		previewDigest: 'b'.repeat(64),
		files: 125,
		totalBytes: 10485760,
		selection: {
			paths: ['workspace'],
			sqlite: ['state/opencode.db'],
			excludePaths: ['workspace/cache'],
			externalMounts: ['/shared']
		},
		warnings: ['Original writers must remain stopped.']
	};
	const calls = [],
		errors = [];
	let approved = false,
		rejectImport = false,
		confirmGate,
		previewGate;
	const bootstrap = `import { state } from './state.js'; import { bindUiEvents } from './ui.js'; import { bindInstanceRestoreEvents } from './backup.js'; import { bindRecoveryEvents } from './recovery.js'; state.api={prepareNewInstance:target=>window.bridge('prepare',target),operation:(name,input,context)=>window.bridge(name,input,context),confirmRestart:action=>window.bridge('confirm',action),snapshot:()=>window.bridge('snapshot'),hostingDirectory:input=>window.bridge('directory',input),chooseDirectory:input=>window.bridge('local-directory',input),hostingConnections:()=>window.bridge('connections'),hostingInstances:async()=>[],hostingFeatures:id=>window.bridge('features',id),hostingInfo:id=>window.bridge('info',id),installationReadiness:id=>window.bridge('readiness',id)};state.installationReadiness={ok:true};bindUiEvents();bindInstanceRestoreEvents();bindRecoveryEvents();document.querySelector('#loading-state').hidden=true;document.querySelector('#begin-instance-import').click();window.ready=true;`;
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
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('dialog', (dialog) => dialog.accept());
		await page.exposeFunction('bridge', async (name, input, context) => {
			calls.push({ name, input, context });
			if (name === 'prepare') return;
			if (name === 'connections')
				return [
					{ id: 'local', kind: 'local-docker', label: 'This computer' },
					{ id: 'lab', kind: 'ssh-docker', label: 'Lab' }
				];
			if (name === 'features') return { installation: true, directory: true };
			if (name === 'info')
				return { instancesDirectory: input === 'local' ? '/synthetic' : '/remote' };
			if (name === 'readiness') return { ok: true };
			if (name === 'confirm') {
				await confirmGate;
				return approved;
			}
			if (name === 'snapshot') return snapshot;
			if (name === 'directory')
				return { path: '/remote/packages', parent: '/remote', directories: [] };
			if (name === 'local-directory') return '/synthetic/full-export';
			if (name === 'data.recovery.package') {
				if (input.operation === 'import' && rejectImport)
					throw Error('Synthetic import rejected: stop original writers.');
				if (input.operation === 'preview') await previewGate;
				return {
					...plan,
					...(input.operation === 'export' ? { createdAt: 0 } : {}),
					...(input.operation === 'import'
						? { restored: true, homeDir: input.destinationHome }
						: {})
				};
			}
			throw Error(`Unexpected native operation: ${name}`);
		});
		await page.goto(`http://127.0.0.1:${server.port}`);
		await page.waitForFunction(
			() =>
				window.ready &&
				!document.querySelector('#preview-instance-restore').disabled &&
				!document.querySelector('#instance-import-host').disabled
		);
		const idle = () => page.waitForFunction(() => document.body.dataset.busy !== 'true');
		await page.locator('#instance-restore-format').selectOption('checkpoint');
		await page.locator('#instance-restore-source').fill('/synthetic/package');
		await page.locator('#instance-restore-home').fill('/synthetic/restored');
		await page.locator('#instance-restore-backups').fill('/synthetic/new-backups');
		expect(
			await page.evaluate(async () => (await import('./state.js')).state.currentSnapshot)
		).toBeNull();
		await page.locator('#preview-instance-restore').click();
		await idle();
		expect(calls.find((call) => call.name === 'prepare').input).toEqual({
			kind: 'local',
			homeDir: '/synthetic/restored'
		});
		expect(calls.find((call) => call.name === 'data.recovery.package').input).toEqual({
			operation: 'preview',
			directory: '/synthetic/package'
		});
		expect(await page.locator('#instance-checkpoint-summary').textContent()).toContain('10 MiB');
		expect(await page.locator('#instance-checkpoint-summary').textContent()).toContain(
			'state/opencode.db'
		);
		expect(await page.locator('#instance-checkpoint-summary').textContent()).toContain(
			'Original writers must remain stopped.'
		);
		expect(await page.locator('#instance-restore-name').textContent()).toBe('review-assistant');
		expect(await page.locator('#instance-checkpoint-summary').textContent()).not.toContain(
			'review-assistant'
		);
		expect(await page.locator('#instance-restore-result').isVisible()).toBe(false);
		await page.locator('#apply-instance-restore').click();
		await idle();
		expect(calls.filter((call) => call.name === 'confirm').at(-1).input).toBe('checkpoint-import');
		expect(calls.some((call) => call.input?.operation === 'import')).toBe(false);
		// Editing a destination while the native confirmation is open must not apply the old preview.
		approved = true;
		let releaseConfirm;
		confirmGate = new Promise((resolve) => {
			releaseConfirm = resolve;
		});
		await page.locator('#apply-instance-restore').click();
		await page.waitForFunction(() => document.body.dataset.busy === 'true');
		await page.evaluate(() => {
			const input = document.querySelector('#instance-restore-backups');
			input.value = '/synthetic/changed-backups';
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
		releaseConfirm();
		confirmGate = undefined;
		await idle();
		expect(calls.some((call) => call.input?.operation === 'import')).toBe(false);
		await page.locator('#preview-instance-restore').click();
		await idle();
		expect(await page.locator('#instance-import-review').textContent()).not.toContain(
			'Import choices changed.'
		);
		if (process.env.FH_ADMIN_UX_OUTPUT)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_UX_OUTPUT, 'checkpoint-library-review.png'),
				fullPage: true
			});
		await page.locator('#apply-instance-restore').click();
		await idle();
		expect(calls.find((call) => call.input?.operation === 'import')).toEqual({
			name: 'data.recovery.package',
			input: {
				operation: 'import',
				directory: '/synthetic/package',
				destinationHome: '/synthetic/restored',
				backupDirectory: '/synthetic/changed-backups',
				previewDigest: plan.previewDigest
			},
			context: { confirmed: true }
		});
		expect(calls.some((call) => /start|install|restoreInstance/.test(call.name))).toBe(false);
		// The selected-instance page uses the same readable plan, above its import action.
		await page.evaluate(async () => {
			const { showView } = await import('./ui.js');
			const { openDetail } = await import('./navigation.js');
			showView('system');
			openDetail('checkpoint-import-page');
		});
		await page.locator('#checkpoint-source').fill('/synthetic/package');
		await page.locator('#checkpoint-home').fill('/synthetic/another-home');
		await page.locator('#checkpoint-backups').fill('/synthetic/another-backups');
		await page.locator('#preview-checkpoint').click();
		await idle();
		expect(await page.locator('#checkpoint-package-summary').textContent()).toContain(
			'review-assistant'
		);
		expect(await page.locator('#checkpoint-package-summary').textContent()).toContain(
			'Excluded paths'
		);
		expect(await page.locator('#checkpoint-package-summary').textContent()).toContain('/shared');
		const summaryText = await page.locator('#checkpoint-package-summary').textContent();
		expect(summaryText.indexOf('Warnings to review')).toBeLessThan(
			summaryText.indexOf('Included files and folders')
		);
		expect(await page.locator('#checkpoint-package-result').isVisible()).toBe(false);
		expect(await page.locator('#import-checkpoint').isEnabled()).toBe(true);
		rejectImport = true;
		await page.locator('#import-checkpoint').click();
		await idle();
		expect(
			await page.locator('#checkpoint-import-form [data-action-status]').textContent()
		).toContain('stop original writers');
		expect(await page.locator('#checkpoint-import-form [data-action-status]').isVisible()).toBe(
			true
		);
		rejectImport = false;
		await page.setViewportSize({ width: 390, height: 844 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		if (process.env.FH_ADMIN_UX_OUTPUT)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_UX_OUTPUT, 'checkpoint-readable-mobile.png'),
				fullPage: true
			});
		await page.locator('#checkpoint-home').fill('/synthetic/changed-again');
		expect(await page.locator('#import-checkpoint').isEnabled()).toBe(false);
		expect(await page.locator('#checkpoint-package-summary').isVisible()).toBe(false);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.locator('#preview-checkpoint').click();
		await idle();
		await page.evaluate(async () => {
			const { openDetail } = await import('./navigation.js');
			openDetail('checkpoint-packages');
		});
		await page.locator('#checkpoint-export-directory').fill('/synthetic/exported-package');
		await page.locator('#export-checkpoint').click();
		await idle();
		expect(await page.locator('#checkpoint-export-summary').textContent()).toContain(
			'Assistant backup exported'
		);
		expect(await page.locator('#checkpoint-export-summary').textContent()).toContain(
			'Not reported'
		);
		expect(await page.locator('#checkpoint-export-summary').textContent()).not.toMatch(/1969|1970/);
		expect(
			await page
				.locator('#checkpoint-export-summary')
				.evaluate((element) => element.closest('form'))
		).toBeNull();
		expect(await page.locator('#checkpoint-package-summary').isVisible()).toBe(false);
		expect(await page.locator('#import-checkpoint').isEnabled()).toBe(false);
		// SSH checkpoint directories stay on the selected host (full-instance imports still use local transfer).
		await page.evaluate(async () => {
			const { renderWelcome } = await import('./instances.js');
			renderWelcome({
				instancesDirectory: '/synthetic',
				defaultInstance: { kind: 'local', homeDir: '/synthetic/default', available: false },
				recentInstances: []
			});
		});
		await page.locator('#begin-instance-import').click();
		await page.waitForFunction(() => !document.querySelector('#instance-import-host').disabled);
		await page.locator('#instance-import-host').selectOption('lab');
		await idle();
		expect(await page.locator('#instance-import-host').inputValue()).toBe('lab');
		expect(await page.locator('#instance-restore-source').inputValue()).toBe('');
		expect(await page.locator('#instance-restore-home').inputValue()).toBe('');
		await page.locator('#instance-restore-home').fill('/remote/restored');
		await page.locator('#instance-restore-backups').fill('/remote/new-backups');
		expect(await page.locator('#instance-restore-source-label').textContent()).toContain(
			'selected host'
		);
		await page.locator('#choose-instance-restore-source').click();
		await page.waitForFunction(
			() => document.querySelector('#remote-directory-path').value === '/remote/packages'
		);
		await page.locator('#remote-directory-select').click();
		await idle();
		expect(calls.find((call) => call.name === 'directory').input.connectionId).toBe('lab');
		expect(await page.locator('#instance-restore-source').inputValue()).toBe('/remote/packages');
		await page.locator('#preview-instance-restore').click();
		await idle();
		expect(calls.filter((call) => call.name === 'prepare').at(-1).input).toEqual({
			kind: 'hosted',
			ref: { kind: 'ssh-docker', connectionId: 'lab', remoteHome: '/remote/restored' }
		});
		await page.locator('#instance-restore-back').click();
		let releasePreview;
		previewGate = new Promise((resolve) => {
			releasePreview = resolve;
		});
		await page.locator('#preview-instance-restore').click();
		await page.waitForFunction(() => document.body.dataset.busy === 'true');
		await page.locator('#instance-restore-format').selectOption('instance');
		releasePreview();
		previewGate = undefined;
		await idle();
		expect(await page.locator('#instance-import-review').isVisible()).toBe(false);
		expect(await page.locator('#apply-instance-restore').isEnabled()).toBe(false);
		expect(await page.locator('#instance-restore-backups').isEnabled()).toBe(false);
		expect(await page.locator('#instance-restore-source-label').textContent()).toBe(
			'Export folder on this computer'
		);
		expect(await page.locator('#instance-restore-source-help').textContent()).toContain(
			'Keep the original assistant stopped'
		);
		await page.locator('#choose-instance-restore-source').click();
		await idle();
		expect(calls.filter((call) => call.name === 'local-directory').at(-1).input).toEqual({
			purpose: 'restore'
		});
		expect(errors).toEqual([]);
	} finally {
		await browser?.close();
		server.stop(true);
	}
}, 30000);
