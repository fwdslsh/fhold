import { expect, it } from 'bun:test';
import { join } from 'node:path';
import { launchAdminRenderer } from './admin-browser-harness.ts';

// Real renderer, synthetic native responses. No checkpoint contents, credentials or hosts are accessed.
it('reviews checkpoint and portable imports and preserves backup drafts, exact schedules and native confirmation boundaries', async () => {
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
	const renderer = await launchAdminRenderer(bootstrap);
	try {
		const page = await renderer.browser.newPage({ viewport: { width: 1280, height: 900 } });
		page.setDefaultTimeout(5000);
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
		await page.goto(renderer.url);
		await page.waitForFunction(() => window.ready);
		await page.locator('#import-recover-choice').click();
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
		await page.locator('#preview-checkpoint').click();
		await idle();
		await page.locator('#checkpoint-home').fill('/synthetic/another-home');
		await page.locator('#checkpoint-backups').fill('/synthetic/another-backups');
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
		expect(await page.locator('#import-checkpoint').isEnabled()).toBe(true);
		expect(await page.locator('#checkpoint-package-summary').isVisible()).toBe(true);
		await page.locator('#checkpoint-source').fill('/synthetic/changed-package');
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
			'Assistant backup package exported'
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
		await page.locator('#import-recover-choice').click();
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
			'Entire-assistant export folder on this computer'
		);
		expect(await page.locator('#instance-restore-source-help').textContent()).toContain(
			'Keep the original assistant stopped'
		);
		await page.locator('#choose-instance-restore-source').click();
		await idle();
		expect(calls.filter((call) => call.name === 'local-directory').at(-1).input).toEqual({
			purpose: 'restore'
		});
		// Native recovery settings remain one draft while focused subeditors navigate away and back.
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { render } = await import('./snapshot.js');
			const { showView } = await import('./ui.js');
			const { openDetail } = await import('./navigation.js');
			window.recoveryQa = { calls: [], snapshot: await state.api.snapshot() };
			const qa = window.recoveryQa,
				snapshot = qa.snapshot;
			for (const name of ['save', 'inspect', 'status'])
				snapshot.operations['data.recovery.' + name] = {
					support: 'supported',
					availability: { state: 'ready' }
				};
			snapshot.data.recovery = {
				state: 'known',
				value: {
					digest: 'original',
					settings: {
						enabled: true,
						destination: 'file:///synthetic/backups',
						instanceId: 'review',
						intervalSeconds: 61,
						maxUnsavedSeconds: 300,
						operationTimeoutSeconds: 120,
						authentication: 'connection-string',
						clientId: ''
					},
					selection: {
						version: 1,
						paths: [],
						sqlite: [],
						excludePaths: [],
						externalMounts: [],
						recoverMounts: [],
						autoExcludeNetworkMounts: false
					}
				}
			};
			state.api.snapshot = async () => structuredClone(qa.snapshot);
			state.api.operation = async (name, input) => {
				qa.calls.push({ name, input });
				if (name === 'data.recovery.status') return { state: 'stopped' };
				if (name === 'data.recovery.inspect') {
					if (qa.failInspect) throw Error('Synthetic coverage read failed');
					if (qa.waitInspect) await new Promise((resolve) => (qa.releaseInspect = resolve));
					return 'Inspected';
				}
				if (name === 'data.recovery.status')
					return { state: 'ready', durable: true, lastPublishedAt: Date.now() };
				if (name === 'data.recovery.save') {
					if (qa.waitSave) await new Promise((resolve) => (qa.releaseSave = resolve));
					qa.snapshot.data.recovery.value = {
						...qa.snapshot.data.recovery.value,
						...input,
						digest: 'saved'
					};
					return {};
				}
				if (name === 'agent.providers') return { inventoryUnavailable: true, providers: [] };
				if (name === 'data.restoreData')
					return {
						digest: 'portable-reviewed',
						copyCount: 2,
						conflicts: 0,
						warnings: [],
						preservation: [
							{ category: 'Conversations', disposition: 'review-required', note: 'Not restored' }
						],
						reviewRequired: true
					};
				throw Error('Unexpected operation ' + name);
			};
			render(snapshot);
			showView('system');
			openDetail('runtime-recovery');
		});
		expect(await page.locator('#runtime-recovery-interval').inputValue()).toBe('61');
		expect(await page.locator('#runtime-recovery-interval-unit').inputValue()).toBe('1');
		await page.locator('#runtime-recovery-directory').fill('/synthetic/draft');
		await page.locator('[data-detail-target="recovery-coverage"]').click();
		expect(await page.locator('#runtime-recovery-directory').isVisible()).toBe(false);
		expect(await page.locator('#save-recovery-settings').isVisible()).toBe(false);
		// Four levels down, one breadcrumb names every ancestor; it replaces the Back
		// link, which would only repeat its last ancestor.
		const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb', exact: true });
		expect(await breadcrumb.locator('ol > li').allInnerTexts()).toEqual([
			'System',
			'Backup and recovery',
			'Automatic backups',
			'Coverage and exclusions'
		]);
		expect(await breadcrumb.getByRole('link').allInnerTexts()).toEqual([
			'System',
			'Backup and recovery',
			'Automatic backups'
		]);
		expect(await breadcrumb.locator('[aria-current="page"]').innerText()).toBe(
			'Coverage and exclusions'
		);
		expect(await page.locator('#page-location').isVisible()).toBe(false);
		expect(await page.locator('#recovery-coverage .detail-back').isVisible()).toBe(false);
		for (const width of [1280, 320]) {
			await page.setViewportSize({ width, height: 900 });
			expect(
				await page.evaluate(() => {
					const trail = document.querySelector('#page-breadcrumb');
					const box = trail.getBoundingClientRect();
					return {
						fits: document.documentElement.scrollWidth <= innerWidth && box.right <= innerWidth,
						targets: [...trail.querySelectorAll('a')].every((link) => {
							const rect = link.getBoundingClientRect();
							return rect.height >= 44 && rect.width >= 44;
						}),
						text: [...trail.querySelectorAll('a, [aria-current]')].every(
							(node) => parseFloat(getComputedStyle(node).fontSize) >= 14
						)
					};
				})
			).toEqual({ fits: true, targets: true, text: true });
		}
		await page.setViewportSize({ width: 1280, height: 900 });
		// An ancestor link opens that ancestor; the trail shortens with the depth.
		await breadcrumb.getByRole('link', { name: 'Automatic backups', exact: true }).click();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe('/synthetic/draft');
		expect(await breadcrumb.locator('ol > li').allInnerTexts()).toEqual([
			'System',
			'Backup and recovery',
			'Automatic backups'
		]);
		await page.locator('[data-detail-target="recovery-coverage"]').click();
		await page.locator('#runtime-recovery-paths').fill('/work/additional');
		await page.locator('#runtime-recovery-sqlite').fill('/work/additional/state.sqlite');
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe('/synthetic/draft');
		await page.locator('[data-detail-target="recovery-expert"]').click();
		await page.locator('#runtime-recovery-timeout').fill('3');
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.locator('#runtime-recovery-interval-unit').selectOption('60');
		await page.locator('#runtime-recovery-interval').fill('1.5');
		await page.setViewportSize({ width: 320, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		if (process.env.FH_ADMIN_UX_OUTPUT)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_UX_OUTPUT, 'recovery-primary-320.png'),
				fullPage: true
			});
		await page.locator('[data-detail-target="recovery-coverage"]').click();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		if (process.env.FH_ADMIN_UX_OUTPUT)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_UX_OUTPUT, 'recovery-coverage-320.png'),
				fullPage: true
			});
		await page.evaluate(() => (window.recoveryQa.waitSave = true));
		await page.locator('#recovery-coverage button[type="submit"]').click();
		await page.waitForFunction(() => !!window.recoveryQa.releaseSave);
		await page.locator('#page-breadcrumb li:nth-last-child(2) a').click();
		await page.locator('#runtime-recovery-directory').fill('/synthetic/newer-edit');
		await page.evaluate(() => window.recoveryQa.releaseSave());
		await idle();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe(
			'/synthetic/newer-edit'
		);
		expect(await page.locator('#runtime-recovery-baseline').inputValue()).toBe('original');
		const saved = await page.evaluate(
			() => window.recoveryQa.calls.find((call) => call.name === 'data.recovery.save').input
		);
		expect(saved).toMatchObject({
			baselineDigest: 'original',
			settings: {
				destination: 'file:///synthetic/draft',
				intervalSeconds: 90,
				operationTimeoutSeconds: 180
			},
			selection: { paths: ['/work/additional'], sqlite: ['/work/additional/state.sqlite'] }
		});
		// Explicit refresh resolves baseline conflicts only after consent and a successful read.
		const inspectedBeforeCancel = await page.evaluate(
			() => window.recoveryQa.calls.filter((call) => call.name === 'data.recovery.inspect').length
		);
		expect(inspectedBeforeCancel).toBeGreaterThan(0); // Opening protection reads its status automatically.
		page.removeAllListeners('dialog');
		page.on('dialog', (dialog) => dialog.dismiss());
		await page.locator('#inspect-recovery').click();
		expect(
			await page.evaluate(
				() => window.recoveryQa.calls.filter((call) => call.name === 'data.recovery.inspect').length
			)
		).toBe(inspectedBeforeCancel);
		page.removeAllListeners('dialog');
		page.on('dialog', (dialog) => dialog.accept());
		await page.evaluate(() => (window.recoveryQa.failInspect = true));
		await page.locator('#inspect-recovery').click();
		await idle();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe(
			'/synthetic/newer-edit'
		);
		expect(await page.locator('#runtime-recovery-baseline').inputValue()).toBe('original');
		await page.evaluate(() => {
			window.recoveryQa.failInspect = false;
			window.recoveryQa.waitInspect = true;
		});
		await page.locator('#inspect-recovery').click();
		await page.waitForFunction(() => !!window.recoveryQa.releaseInspect);
		await page.locator('#runtime-recovery-directory').fill('/synthetic/typed-during-read');
		await page.evaluate(() => window.recoveryQa.releaseInspect());
		await idle();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe(
			'/synthetic/typed-during-read'
		);
		expect(await page.locator('#runtime-recovery-baseline').inputValue()).toBe('original');
		await page.evaluate(() => (window.recoveryQa.waitInspect = false));
		await page.locator('#inspect-recovery').click();
		await idle();
		expect(await page.locator('#runtime-recovery-directory').inputValue()).toBe('/synthetic/draft');
		expect(await page.locator('#runtime-recovery-baseline').inputValue()).toBe('saved');
		// Portable content is a focused fresh-setup flow, with native coverage and explicit sensitive choices.
		await page.evaluate(async () => {
			const { render } = await import('./snapshot.js');
			const { bindBackupEvents, openPortableRestore } = await import('./backup.js');
			bindBackupEvents();
			const snapshot = structuredClone(window.recoveryQa.snapshot);
			snapshot.identity.ref.homeDir = '/synthetic/fresh';
			snapshot.lifecycle = { state: 'known', value: 'setup-incomplete' };
			snapshot.operations['data.restoreData'] = {
				support: 'supported',
				availability: { state: 'ready' }
			};
			window.recoveryQa.snapshot = snapshot;
			render(snapshot);
			await openPortableRestore({ snapshot });
		});
		expect(await page.locator('#portable-restore-page').isVisible()).toBe(true);
		expect(await page.locator('#provider-connection').isVisible()).toBe(false);
		expect(await page.locator('#setup-recovery').isVisible()).toBe(false);
		expect(await page.locator('#restore-choices').textContent()).toContain('on this computer');
		await page.locator('#restore-source').fill('/synthetic/content');
		await page.locator('#preview-restore').click();
		await idle();
		expect(await page.locator('#restore-choices').isVisible()).toBe(false);
		expect(await page.locator('#restore-review').isVisible()).toBe(true);
		expect(await page.locator('#apply-restore').isEnabled()).toBe(false);
		await page.locator('#restore-acknowledge').check();
		expect(await page.locator('#apply-restore').isEnabled()).toBe(true);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true
		);
		if (process.env.FH_ADMIN_UX_OUTPUT)
			await page.screenshot({
				path: join(process.env.FH_ADMIN_UX_OUTPUT, 'portable-review-320.png'),
				fullPage: true
			});
		await page.locator('#portable-restore-review-back').click();
		expect(await page.locator('#restore-acknowledge').isChecked()).toBe(false);
		await page.locator('#restore-choices details summary').click();
		await page.locator('#restore-auth').check();
		await page.locator('#preview-restore').click();
		await idle();
		await page.locator('#restore-acknowledge').check();
		page.removeAllListeners('dialog');
		page.on('dialog', (dialog) => dialog.dismiss());
		await page.locator('#apply-restore').click();
		await idle();
		expect(
			await page.evaluate(() =>
				window.recoveryQa.calls.some((call) => call.name === 'data.restoreData' && call.input.apply)
			)
		).toBe(false);
		page.removeAllListeners('dialog');
		page.on('dialog', (dialog) => dialog.accept());
		await page.locator('#apply-restore').click();
		await idle();
		expect(
			await page.evaluate(
				() =>
					window.recoveryQa.calls.filter((call) => call.name === 'data.restoreData').at(-1).input
			)
		).toMatchObject({
			apply: true,
			previewDigest: 'portable-reviewed',
			includeProviderAuth: true,
			acknowledgeUnrestored: true
		});
		expect(await page.locator('#apply-restore').isEnabled()).toBe(false);
		// A delayed explicit-open read cannot steal navigation or resurrect a superseded target.
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { openPortableRestore } = await import('./backup.js');
			state.api.snapshot = () => new Promise((resolve) => (window.resolvePortable = resolve));
			window.pendingPortable = openPortableRestore();
			document.querySelector('#instance-welcome').hidden = false;
			window.resolvePortable(structuredClone(state.currentSnapshot));
			window.portableResult = await window.pendingPortable;
		});
		expect(await page.evaluate(() => window.portableResult)).toBe(false);
		expect(await page.locator('#instance-welcome').isVisible()).toBe(true);
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { render } = await import('./snapshot.js');
			const snapshot = structuredClone(state.currentSnapshot);
			snapshot.identity.ref.homeDir = '/synthetic/other';
			render(snapshot);
		});
		expect(await page.locator('#restore-auth').isChecked()).toBe(false);
		expect(await page.locator('#restore-source').inputValue()).toBe('');
		expect(await page.locator('#portable-restore-page').isVisible()).toBe(false);
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { render } = await import('./snapshot.js');
			const { openPortableRestore } = await import('./backup.js');
			const previous = state.currentSnapshot;
			const pending = openPortableRestore();
			render(structuredClone(previous));
			window.resolvePortable(previous);
			window.supersededPortable = await pending;
		});
		expect(await page.evaluate(() => window.supersededPortable)).toBe(false);
		await page.evaluate(async () => {
			const { state } = await import('./state.js');
			const { render } = await import('./snapshot.js');
			const { openPortableRestore } = await import('./backup.js');
			const snapshot = structuredClone(state.currentSnapshot);
			snapshot.lifecycle.value = 'ready';
			render(snapshot);
			window.portableReadyResult = await openPortableRestore({ snapshot });
		});
		expect(await page.evaluate(() => window.portableReadyResult)).toBe(false);
		expect(await page.locator('#portable-restore-page').isVisible()).toBe(false);
		expect(errors).toEqual([]);
	} finally {
		await renderer.close();
	}
}, 30000);
