import {
	app,
	clipboard,
	dialog,
	shell,
	BrowserWindow,
	WebContentsView,
	desktopCapturer
} from 'electron';
import axe from 'axe-core';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:net';
import { get as httpGet, request as httpRequest } from 'node:http';

import {
	createBackup,
	defaultStackConfig,
	markInstalled,
	saveStackIntent,
	MANAGED_FILES,
	SEEDED_FILES,
	createFholdState,
	deactivateComposeCommand,
	runDocker,
	testAssistantReadiness,
	configureSshHelperDirectory,
	installFromAdmin
} from '@fhold/lib';

import {
	adminSnapshot as readAdminSnapshot,
	createAdminWindow,
	registerAdminIpc,
	runAdminAction
} from './admin-app.js';
import type { AdminSnapshot } from './admin-types.js';

async function adminSnapshot(): Promise<AdminSnapshot> {
	const snapshot = await readAdminSnapshot();
	if (snapshot.lifecycle.state === 'known' && snapshot.lifecycle.value === 'deployed')
		throw new Error('The local installer fixture selected an externally managed instance.');
	return snapshot;
}

function dockerConfig(snapshot: AdminSnapshot) {
	if (!snapshot.docker) throw new Error('The local fixture did not expose Docker configuration.');
	return snapshot.docker.config;
}
function services(snapshot: AdminSnapshot) {
	return snapshot.services.state === 'known' ? snapshot.services.value : [];
}
function pendingChanges(snapshot: AdminSnapshot) {
	return snapshot.pendingChanges.state === 'known' ? snapshot.pendingChanges.value : undefined;
}
function appConfig(snapshot: AdminSnapshot) {
	if (snapshot.apps.config.state !== 'known')
		throw new Error('App configuration was not observed.');
	return snapshot.apps.config.value;
}

type RendererWaitState = { ready: boolean; error: string };

const visualAudits: Array<Record<string, unknown>> = [];

async function configureFixtureAssistant(homeDir: string, args: string[]): Promise<void> {
	const cli = join(requiredEnvironment('FH_REPO_ROOT'), 'packages', 'cli', 'dist', 'fhold-cli');
	assert(existsSync(cli), 'Build the standalone CLI before qualifying external settings changes.');
	await promisify(execFile)(
		cli,
		['--name', homeDir, 'config', 'assistant', ...args, '--no-apply'],
		{
			cwd: homeDir,
			maxBuffer: 1024 * 1024
		}
	);
}

async function sizeViewport(
	window: BrowserWindow,
	width: number,
	height: number,
	zoom = 1
): Promise<void> {
	window.webContents.setZoomFactor(zoom);
	window.setContentSize(width, height);
	await waitForRenderer(
		window,
		`Math.abs(innerWidth - ${width / zoom}) < 2 && Math.abs(innerHeight - ${height / zoom}) < 2`,
		'actual test viewport dimensions',
		10_000,
		true
	);
}

async function keyboardNavigation(window: BrowserWindow): Promise<void> {
	const press = async (keyCode: string, modifiers: Array<'shift'> = []) => {
		window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
		if (keyCode === 'Return' || keyCode === 'Space')
			window.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
		window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
		await window.webContents.executeJavaScript(
			'new Promise(resolve => requestAnimationFrame(resolve))'
		);
	};
	await window.webContents.executeJavaScript(
		'document.body.tabIndex=-1; document.body.focus(); window.scrollTo(0,0)'
	);
	// Traverse from document start with actual keyboard events, not programmatic focus.
	await waitForRenderer(
		window,
		"document.querySelector('#primary-nav').checkVisibility()",
		'persistent narrow navigation',
		10_000,
		true
	);
	await press('Tab');
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript("document.activeElement?.id === 'instance-picker'"),
		'Keyboard did not reach the instance picker after the skip link.'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement?.matches('[data-admin-settings]')"
		),
		'Keyboard did not reach Admin settings after the assistant picker.'
	);
	await press('Tab', ['shift']);
	assert(
		await window.webContents.executeJavaScript("document.activeElement?.id === 'instance-picker'"),
		'Reverse traversal did not reach the instance picker.'
	);
	await press('Tab', ['shift']);
	assert(
		await window.webContents.executeJavaScript("document.activeElement?.id === 'skip-link'"),
		'Reverse traversal did not reach the skip link.'
	);
	await press('Tab');
	await press('Tab');
	for (const view of ['overview', 'provider', 'knowledge', 'connections']) {
		await press('Tab');
		assert(
			await window.webContents.executeJavaScript(
				`document.activeElement?.dataset.view === ${JSON.stringify(view)}`
			),
			`Navigation task order did not include ${view}.`
		);
	}
	await press('Return');
	assert(
		await window.webContents.executeJavaScript(
			"document.querySelector('#primary-nav').checkVisibility() && !document.querySelector('#view-connections').hidden && document.activeElement?.id === 'view-title'"
		),
		'Selecting a page did not retain navigation and focus its heading.'
	);
	visualAudits.push({
		keyboard:
			'Tab, Shift+Tab, assistant picker, Admin settings, persistent navigation, Enter page selection',
		passed: true
	});
}

async function welcomeKeyboardNavigation(window: BrowserWindow): Promise<void> {
	const press = async (keyCode: string, modifiers: Array<'shift'> = [], waitFrame = true) => {
		window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
		if (keyCode === 'Return')
			window.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
		window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
		if (waitFrame)
			await window.webContents.executeJavaScript(
				'new Promise(resolve => requestAnimationFrame(resolve))'
			);
	};
	await window.webContents.executeJavaScript(
		'document.body.tabIndex=-1; document.body.focus(); window.scrollTo(0,0)'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript("document.activeElement.id === 'skip-link'"),
		'Welcome skip link was not first in keyboard order.'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement.matches('[data-admin-settings]')"
		),
		'Settings was not reachable immediately after the skip link.'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript("document.activeElement.id === 'instance-search'"),
		'Search was not keyboard reachable.'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement.id === 'begin-new-instance'"
		),
		'New assistant did not follow the empty library search in keyboard order.'
	);
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement.id === 'begin-instance-import'"
		),
		'Import was not next to new setup.'
	);
	await press('Tab', ['shift']);
	await press('Return');
	assert(
		await window.webContents.executeJavaScript(
			"!document.querySelector('#install-section').hidden && document.activeElement.id === 'install-instance-name'"
		),
		'Setup did not reveal the one install form and move focus to its name.'
	);
	await waitForRenderer(
		window,
		"!document.querySelector('#install-host').disabled",
		'setup host choices loaded'
	);
	await press('Tab', ['shift']);
	assert(
		await window.webContents.executeJavaScript("document.activeElement.id === 'install-host'"),
		'Setup host was not keyboard reachable.'
	);
	await press('Tab', ['shift']);
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement.matches('#install-section [data-instance-switch]')"
		),
		'Cancel was not reachable from naming.'
	);
	await press('Return', [], false);
	await waitForRenderer(
		window,
		"document.querySelector('#install-section').hidden && !document.querySelector('#instance-options').hidden && document.body.dataset.phase==='welcome'",
		'Cancel returns to Welcome through the normal renderer reload',
		10_000
	);
	await window.webContents.executeJavaScript('document.body.tabIndex=-1; document.body.focus()');
	await press('Tab');
	await press('Tab');
	await press('Tab');
	await press('Tab');
	assert(
		await window.webContents.executeJavaScript(
			"document.activeElement.id === 'begin-new-instance'"
		),
		'Setup was not keyboard reachable after cancelling.'
	);
	await press('Return');
	visualAudits.push({
		keyboard: 'Welcome choices, Enter, install-name focus, Shift+Tab, Cancel',
		passed: true
	});
}

function requiredEnvironment(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`${name} is required for the Admin E2E test.`);
	return value;
}

function requiredPort(name: string): number {
	const value = Number(requiredEnvironment(name));
	if (!Number.isInteger(value) || value < 1 || value > 65_535) {
		throw new Error(`${name} must be an integer from 1 through 65535.`);
	}
	return value;
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function progress(value: string): void {
	process.stdout.write(`[admin-e2e] ${value}\n`);
}

async function waitForAppReady(): Promise<void> {
	let timeout: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			app.whenReady(),
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(
					() => reject(new Error('Electron did not become ready within 30 seconds.')),
					30_000
				);
			})
		]);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

async function waitForLoad(window: BrowserWindow): Promise<void> {
	if (!window.webContents.isLoading()) return;
	await new Promise<void>((resolve, reject) => {
		window.webContents.once('did-finish-load', () => resolve());
		window.webContents.once('did-fail-load', (_event, code, description) => {
			reject(new Error(`Admin renderer failed to load (${code}): ${description}`));
		});
	});
}

async function waitForRenderer(
	window: BrowserWindow,
	expression: string,
	description: string,
	timeoutMs = 180_000,
	allowError = false
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (window.webContents.isLoading()) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			continue;
		}
		const state = (await window.webContents.executeJavaScript(`(async () => {
			const notice = document.querySelector('#notice');
			const inlineError = [...document.querySelectorAll('#install-status, #instance-import-status, #hosting-manager-status, [data-action-status]')]
				.find(element => !element.hidden && element.getAttribute('role') === 'alert' && element.getBoundingClientRect().height > 0);
			return {
				ready: Boolean(await (${expression})),
				error: inlineError?.textContent || (notice && !notice.hidden && notice.classList.contains('error') ? notice.textContent || 'Unknown Admin error' : '')
			};
		})()`)) as RendererWaitState;
		if (state.error && !allowError) throw new Error(`Admin renderer reported: ${state.error}`);
		if (state.ready) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	const diagnostics = await window.webContents.executeJavaScript(`({
		phase: document.body.dataset.phase,
		busy: document.body.dataset.busy,
		services: [...document.querySelectorAll('#services .service')].map(row => row.textContent),
		notice: document.querySelector('#notice-message')?.textContent,
		hostingStatus: document.querySelector('#hosting-manager-status')?.textContent,
		importDisabled: document.querySelector('#begin-instance-import')?.disabled,
		restoreSummary: document.querySelector('#restore-summary')?.textContent,
		restoreDisabled: document.querySelector('#apply-restore')?.disabled
	})`);
	throw new Error(`Timed out waiting for ${description}: ${JSON.stringify(diagnostics)}.`);
}

async function capture(
	window: BrowserWindow,
	directory: string,
	name: string,
	preserveFocus = false
): Promise<string> {
	let timeout: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			captureScreenshot(window, directory, name, preserveFocus),
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(
					() => reject(new Error(`Rendered screenshot/audit timed out: ${name}`)),
					45_000
				);
			})
		]);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

async function captureScreenshot(
	window: BrowserWindow,
	directory: string,
	name: string,
	preserveFocus: boolean
): Promise<string> {
	const embedded = window.contentView.children.find(
		(view) =>
			view instanceof WebContentsView &&
			view.webContents !== window.webContents &&
			view.getVisible()
	) as WebContentsView | undefined;
	// capturePage records one webContents, not the composed native window.
	// Label the shell honestly and retain AKM's rendered pixels separately.
	const path = join(directory, embedded ? name.replace(/\.png$/, '-admin-shell.png') : name);
	progress(`capturing ${name}`);
	const evaluate = async (script: string, step: string) => {
		try {
			return await window.webContents.executeJavaScript(script);
		} catch (error) {
			throw new Error(`${name} (${step}): ${message(error)}`);
		}
	};
	// Native screenshot tests own this window's focus, just as a manual tester
	// does. Do not rely on animation frames from an occluded/background window.
	window.focus();
	window.webContents.focus();
	if (!preserveFocus)
		await evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)', 'focus');
	await evaluate(
		'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
		'paint'
	);
	// Let the 120ms control transitions finish before recording presentation pixels.
	await new Promise((resolve) => setTimeout(resolve, 180));
	await evaluate(axe.source, 'load accessibility audit');
	const audit = await evaluate(
		`(async () => {
		const result = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21aa','wcag22aa'] } });
		return { width: innerWidth, height: innerHeight, zoom: ${window.webContents.getZoomFactor()}, overflow: document.documentElement.scrollWidth - innerWidth,
			violations: result.violations.map(({id,impact,nodes}) => ({id,impact,targets:nodes.map(node=>node.target)})),
			incomplete: result.incomplete.map(({id,nodes}) => ({id,targets:nodes.map(node=>node.target)})) };
	})()`,
		'accessibility audit'
	);
	visualAudits.push({ screenshot: name, ...audit });
	assert(audit.overflow <= 1, `Screenshot ${name} has horizontal overflow.`);
	assert(
		!audit.violations.some((item: { impact: string }) =>
			['critical', 'serious'].includes(item.impact)
		),
		`Accessibility blockers in ${name}: ${JSON.stringify(audit.violations)}`
	);
	let timeout: NodeJS.Timeout | undefined;
	const image = await Promise.race([
		window.webContents.capturePage(),
		new Promise<never>((_resolve, reject) => {
			timeout = setTimeout(() => reject(new Error(`Screenshot timed out: ${name}`)), 10_000);
		})
	]).finally(() => {
		if (timeout) clearTimeout(timeout);
	});
	writeFileSync(path, image.toPNG());
	if (embedded)
		writeFileSync(
			join(directory, name.replace(/\.png$/, '-akm.png')),
			(await embedded.webContents.capturePage()).toPNG()
		);
	return path;
}

async function assertRenderedFloor(window: BrowserWindow, label: string): Promise<void> {
	// Exercise real keyboard modality; focus-visible should not decorate mouse clicks.
	window.focus();
	window.webContents.focus();
	window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
	window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
	await window.webContents.executeJavaScript(
		'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
	);
	const result = (await window.webContents.executeJavaScript(`(() => {
		const visible = (element) => {
			const modal = document.querySelector('dialog[open]');
			if (modal && !modal.contains(element)) return false;
			if (element.tagName !== 'SUMMARY' && element.closest('details:not([open])')) return false;
			const style = getComputedStyle(element);
			const rect = element.getBoundingClientRect();
			return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
		};
		const controls = [...document.querySelectorAll('button,input,select,summary')].filter(visible);
		const undersized = controls
			.map((element) => {
				// Native choice glyphs are not the complete pointer target: clicking
				// their associated label also activates them. Measure that real target.
				const target = element.matches('input[type="radio"],input[type="checkbox"]')
					? [...element.labels].find(visible) || element : element;
				const rect = target.getBoundingClientRect();
				return { tag: element.tagName, id: element.id, target: target.tagName, width: rect.width, height: rect.height };
			})
			.filter((item) => item.width < 24 || item.height < 24);
		const focusTarget = document.activeElement;
		const focusStyle = focusTarget ? getComputedStyle(focusTarget) : null;
		return {
			overflow: document.documentElement.scrollWidth - window.innerWidth,
			overflowing: [...document.querySelectorAll('body *')].filter(element => {
				const rect = element.getBoundingClientRect();
				return rect.width > 0 && rect.right > window.innerWidth + 1;
			}).map(element => ({ id: element.id, tag: element.tagName, right: element.getBoundingClientRect().right })),
			undersized,
			focus: focusStyle ? { id: focusTarget.id, tag: focusTarget.tagName, style: focusStyle.outlineStyle, width: focusStyle.outlineWidth } : null
		};
	})()`)) as {
		overflow: number;
		undersized: Array<{ tag: string; id: string; width: number; height: number }>;
		overflowing: Array<{ id: string; tag: string; right: number }>;
		focus: { style: string; width: string } | null;
	};
	assert(
		result.overflow <= 1,
		`${label} has ${result.overflow}px of horizontal overflow: ${JSON.stringify(result.overflowing)}.`
	);
	assert(
		result.undersized.length === 0,
		`${label} has undersized controls: ${JSON.stringify(result.undersized)}`
	);
	assert(
		result.focus !== null && result.focus.style !== 'none' && result.focus.width !== '0px',
		`${label} does not expose a visible focus outline: ${JSON.stringify(result.focus)}`
	);
}

async function assertRadioLabelClick(window: BrowserWindow, id: string): Promise<void> {
	window.focus();
	window.webContents.focus();
	const point = (await window.webContents.executeJavaScript(`(async () => {
		const input = document.getElementById(${JSON.stringify(id)});
		const label = input?.labels?.[0];
		if (input?.type !== 'radio' || !label || input.checked || input.disabled) throw new Error('Expected an enabled, unselected radio with an associated label.');
		label.scrollIntoView({block:'center'});
		await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const rect = label.getBoundingClientRect();
		if (rect.width < 40 || rect.height < 40) throw new Error('The radio label is not a 40px desktop pointer target.');
		const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
		if (!hit || !label.contains(hit)) throw new Error('The radio label is obscured at its click target.');
		return {x:Math.round(rect.left + rect.width / 2),y:Math.round(rect.top + rect.height / 2)};
	})()`)) as { x: number; y: number };
	const zoom = window.webContents.getZoomFactor();
	point.x = Math.round(point.x * zoom);
	point.y = Math.round(point.y * zoom);
	progress(`clicking ${id}: ${JSON.stringify({ ...point, zoom })}`);
	window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
	window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
	window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
	await waitForRenderer(
		window,
		`document.getElementById(${JSON.stringify(id)}).checked`,
		`real label click selects ${id}`,
		10_000
	);
	visualAudits.push({
		pointer: 'native radio associated label',
		id,
		targetMinimum: 40,
		activationPassed: true
	});
}

async function browseLocalInstances(window: BrowserWindow): Promise<void> {
	await window.webContents.executeJavaScript("document.querySelector('#instance-picker').click()");
	await waitForRenderer(
		window,
		"!document.querySelector('#instance-welcome').hidden && document.body.dataset.busy !== 'true' && !document.querySelector('#begin-new-instance').disabled",
		'cross-host instance library'
	);
}

async function openControlDisclosures(window: BrowserWindow, selector: string): Promise<void> {
	// Open only ordinary native disclosures. Do not change hidden/disabled state,
	// bypass application handlers, or turn a control on an inactive page visible.
	await window.webContents.executeJavaScript(`(async () => {
		const control = document.querySelector(${JSON.stringify(selector)});
		if (!control) throw new Error('Missing expected control.');
		const page = control.closest('[data-detail-page]');
		// Task pages without an index card open through the renderer's own navigation.
		const card = page && document.querySelector('[data-detail-target=' + page.id + ']');
		if (card) card.click();
		else if (page) (await import('./navigation.js')).openDetail(page.id);
		const ancestors = [];
		for (let node = control.parentElement; node; node = node.parentElement)
			if (node.tagName === 'DETAILS') ancestors.push(node);
		for (const details of ancestors.reverse()) details.open = true;
		control.scrollIntoView({block:'center'});
	})()`);
	await waitForRenderer(
		window,
		`(() => {
		const control = document.querySelector(${JSON.stringify(selector)});
		const rect = control.getBoundingClientRect();
		const style = getComputedStyle(control);
		return !control.closest('details:not([open])') && rect.width > 0 && rect.height > 0 &&
			style.display !== 'none' && style.visibility !== 'hidden';
	})()`,
		`visible control ${selector}`,
		10_000
	);
}

async function verifySidebar(window: BrowserWindow, outputDir: string): Promise<string[]> {
	const originalSize = window.getSize().join('x');
	const viewport = await window.webContents.executeJavaScript(
		'({width:innerWidth,height:innerHeight})'
	);
	const screenshots: string[] = [];
	try {
		assert(
			await window.webContents.executeJavaScript(`(async () => {
			const snapshot = await window.fholdAdmin.snapshot();
			const homeDir = snapshot.docker?.homeDir;
			if (!homeDir) throw new Error('The selected local fixture has no managed home.');
			const picker = document.querySelector('#instance-picker');
			return picker.tagName === 'BUTTON' && picker.textContent === 'Assistants' &&
				document.querySelector('#active-assistant-name').textContent === snapshot.identity.name &&
				picker.title === 'Back to all assistants' && picker.getBoundingClientRect().height >= 40 &&
				!document.querySelector('.sidebar-footer') && !document.querySelector('#refresh') &&
				!document.querySelector('#selected-instance-path') &&
				document.querySelector('#home').textContent === homeDir &&
				document.querySelector('#assistant-summary').textContent === 'Running';
		})()`),
			'Sidebar did not expose a simple named picker with identity and runtime details.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click()"
		);
		screenshots.push(await capture(window, outputDir, '04d-sidebar-system.png'));

		// Presentation-only extremes use the ordinary renderer. They never alter
		// the selected home, Docker, account policy or persisted configuration.
		await window.webContents.executeJavaScript(`(async () => {
			const {render} = await import('./snapshot.js');
			const snapshot = await window.fholdAdmin.snapshot();
			if (!snapshot.docker || snapshot.identity.ref.kind !== 'local-docker')
				throw new Error('The selected fixture is not a local managed instance.');
			const homeDir = '/home/person/fhold/instances/' + 'long-folder-'.repeat(14);
			const name = 'personal-agent-' + 'a'.repeat(48);
			render({...snapshot,
				identity:{...snapshot.identity,name,location:homeDir,ref:{...snapshot.identity.ref,homeDir}},
				docker:{...snapshot.docker,homeDir,config:{...snapshot.docker.config,deployment:{...snapshot.docker.config.deployment,projectName:name}}}});
		})()`);
		assert(
			await window.webContents.executeJavaScript(`(() => {
			const picker = document.querySelector('#instance-picker');
			return document.querySelector('#active-assistant-name').textContent.length > 50 &&
				document.querySelector('.sidebar').scrollWidth <= document.querySelector('.sidebar').clientWidth + 1;
		})()`),
			'Long identity spilled out of the instance picker.'
		);
		screenshots.push(await capture(window, outputDir, '04e-picker-long-name.png'));
		await window.webContents.executeJavaScript(
			"(async () => { await (await import('./snapshot.js')).refresh(); document.querySelector('[data-view=overview]').click(); })()"
		);
		assert(
			await window.webContents.executeJavaScript(`(async () => {
			const {state} = await import('./state.js');
			const {refresh} = await import('./snapshot.js');
			const original = state.api;
			try {
				state.api = {...original,snapshot:async () => {throw new Error('Isolated renderer transport-failure fixture');}};
				await refresh({statusOnly:true});
				return document.querySelector('#assistant-summary').textContent === 'Status unavailable' &&
					!document.querySelector('#runtime-status-detail').hidden &&
					!document.querySelector('#services .status-badge.success');
			} finally {state.api = original;}
		})()`),
			'Failed status read kept a misleading healthy Overview.'
		);
		screenshots.push(await capture(window, outputDir, '04f-overview-unavailable.png'));
		await window.webContents.executeJavaScript("window.dispatchEvent(new Event('focus'))");
		await waitForRenderer(
			window,
			"document.querySelector('#assistant-summary').textContent === 'Running' && document.querySelector('#runtime-status-detail').hidden",
			'automatic status recovers on focus'
		);
		for (const zoom of [1, 2]) {
			await sizeViewport(window, 640, 640, zoom);
			await window.webContents.executeJavaScript('window.scrollTo(0,0)');
			assert(
				await window.webContents.executeJavaScript(`(() => {
				const visible = (element) => {
					const box = element.getBoundingClientRect();
					return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
				};
				return visible(document.querySelector('#instance-picker')) &&
					[...document.querySelectorAll('.sidebar button,.sidebar select')].filter(visible).every(control => control.getBoundingClientRect().height >= 40);
			})()`),
				`Sidebar lost identity/actions or touch targets at ${zoom * 100}% zoom.`
			);
			await assertRenderedFloor(window, `expanded sidebar at ${zoom * 100}% zoom`);
			// Keyboard focus can scroll the long System view. Show the actual sidebar
			// header in responsive screenshots without clearing its tested focus state.
			await window.webContents.executeJavaScript('window.scrollTo(0, 0)');
			screenshots.push(
				await capture(
					window,
					outputDir,
					zoom === 1 ? '04g-sidebar-narrow.png' : '04h-sidebar-zoom.png',
					true
				)
			);
		}
	} finally {
		await sizeViewport(window, viewport.width, viewport.height);
		await window.webContents.executeJavaScript(`(async () => {
			const {refresh} = await import('./snapshot.js');
			await refresh();
			document.querySelector('[data-view=overview]').click();
		})()`);
	}
	assert(
		window.getSize().join('x') === originalSize,
		'Sidebar interaction changed the user window size.'
	);
	progress(
		'sidebar: named picker without footer, Overview identity/runtime, automatic recovery, keyboard, narrow/200% zoom and stable size passed'
	);
	return screenshots;
}

function rpcPayload(text: string): Record<string, unknown> | null {
	try {
		const value = JSON.parse(text) as unknown;
		return value !== null && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		for (const line of text.split(/\r?\n/)) {
			if (!line.startsWith('data:')) continue;
			try {
				const value = JSON.parse(line.slice(5).trim()) as unknown;
				if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
					return value as Record<string, unknown>;
				}
			} catch {
				// Continue to the next server-sent event.
			}
		}
	}
	return null;
}

async function guardianRequest(
	url: string,
	body: Record<string, unknown>,
	key?: string,
	timeoutMs = 15_000
): Promise<{ status: number; text: string; payload: Record<string, unknown> | null }> {
	const headers = new Headers({
		accept: 'application/json, text/event-stream',
		'content-type': 'application/json',
		'mcp-protocol-version': '2025-06-18'
	});
	if (key) headers.set('authorization', `Bearer ${key}`);
	const response = await fetch(url, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(timeoutMs)
	});
	const text = await response.text();
	return { status: response.status, text, payload: rpcPayload(text) };
}

function toolNames(payload: Record<string, unknown> | null): string[] {
	const result = payload?.result;
	if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
	const tools = (result as Record<string, unknown>).tools;
	if (!Array.isArray(tools)) return [];
	return tools
		.map((tool) =>
			tool && typeof tool === 'object' && !Array.isArray(tool)
				? (tool as Record<string, unknown>).name
				: undefined
		)
		.filter((name): name is string => typeof name === 'string');
}

async function connectProviderUi(
	window: BrowserWindow,
	provider: string,
	key: string
): Promise<Record<string, unknown>> {
	await waitForRenderer(
		window,
		"(await import('./state.js')).state.providersLoaded && !(await import('./state.js')).state.providerLoadPromise && document.body.dataset.busy !== 'true'",
		'provider discovery before sign-in',
		240_000
	);
	await window.webContents.executeJavaScript(`(() => {
		document.querySelector('#add-provider-service').click();
		document.querySelector('[data-provider-shortcut="other"]').click();
		document.querySelector('#provider-search').value = ${JSON.stringify(provider)};
		document.querySelector('#provider-search').dispatchEvent(new Event('input', { bubbles: true }));
	})()`);
	assert(
		await window.webContents.executeJavaScript(
			`[...document.querySelectorAll('#provider option')].some(option => option.value === ${JSON.stringify(provider)})`
		),
		`Provider ${provider} was not discovered by OpenCode.`
	);
	await window.webContents.executeJavaScript(`(() => {
		document.querySelector('#provider').value = ${JSON.stringify(provider)};
		document.querySelector('#provider').dispatchEvent(new Event('change', { bubbles: true }));
		const apiMethod = [...document.querySelectorAll('#provider-method option')].find(option => /api/i.test(option.textContent));
		if (apiMethod) {
			document.querySelector('#provider-method').value = apiMethod.value;
			document.querySelector('#provider-method').dispatchEvent(new Event('change', { bubbles: true }));
		}
		document.querySelector('#provider-key').value = ${JSON.stringify(key)};
		document.querySelector('#provider-form').requestSubmit();
	})()`);
	await waitForRenderer(
		window,
		"document.body.dataset.busy !== 'true' && !document.querySelector('#provider-model-step').hidden && [...document.querySelector('#provider-model').options].some(option => option.value)",
		'native model choices after saving sign-in',
		180_000
	);
	assert(
		await window.webContents.executeJavaScript(
			"(async () => !(await import('./state.js')).state.lastReadiness?.ok)()"
		),
		'Saving sign-in unexpectedly tested a paid response.'
	);
	const model = process.env.FH_ADMIN_E2E_MODEL || 'gpt-5.6-luna';
	await window.webContents.executeJavaScript(`(() => {
		const select = document.querySelector('#provider-model');
		if (![...select.options].some(option => option.value === ${JSON.stringify(model)})) throw new Error('Requested native eligible model was not available.');
		select.value = ${JSON.stringify(model)};
		select.dispatchEvent(new Event('change', {bubbles:true}));
	})()`);
	if (
		await window.webContents.executeJavaScript(
			"document.querySelector('#save-provider-endpoint').checkVisibility()"
		)
	) {
		await window.webContents.executeJavaScript(
			"document.querySelector('#save-provider-endpoint').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && (await import('./state.js')).state.providerEditor?.saved === true && !document.querySelector('#test-provider').disabled",
			'explicit endpoint save before response testing'
		);
	}
	await window.webContents.executeJavaScript("document.querySelector('#test-provider').click()");
	await waitForRenderer(
		window,
		"(await import('./state.js')).state.lastReadiness?.ok === true && !document.querySelector('#use-provider-model').hidden && document.body.dataset.busy !== 'true'",
		'explicit exact-model response test',
		180_000
	);
	const readiness = (await window.webContents.executeJavaScript(
		"(async () => (await import('./state.js')).state.lastReadiness)()"
	)) as Record<string, unknown>;
	assert(readiness.ok === true, `Provider readiness failed: ${JSON.stringify(readiness)}`);
	assert(
		readiness.provider === provider && readiness.model === model,
		'Native readiness did not confirm the exact chosen provider/model.'
	);
	progress('explicit exact-model response completed');
	assert(
		await window.webContents.executeJavaScript("!document.querySelector('#view-provider').hidden"),
		'Response test unexpectedly navigated away.'
	);
	await window.webContents.executeJavaScript(
		"document.querySelector('#use-provider-model').click()"
	);
	await waitForRenderer(
		window,
		`(await import('./state.js')).state.providerCurrentModel?.provider === ${JSON.stringify(provider)} && (await import('./state.js')).state.providerCurrentModel?.model === ${JSON.stringify(model)} && document.querySelector('#provider-editor').hidden && document.body.dataset.busy !== 'true'`,
		'explicit native default model selection'
	);
	if (
		await window.webContents.executeJavaScript(
			"!document.querySelector('#finish-provider-setup').hidden"
		)
	) {
		await window.webContents.executeJavaScript(
			"document.querySelector('#finish-provider-setup').click()"
		);
		await waitForRenderer(
			window,
			"document.querySelector('#view-overview')?.hidden === false",
			'explicit setup continuation'
		);
	}
	return readiness;
}

async function connectFixtureAgent(window: BrowserWindow): Promise<void> {
	await window.webContents.executeJavaScript(`(() => {
		document.querySelector('[data-view=provider]').click();
		if (!document.querySelector('#provider-connect-agent').hidden)
			document.querySelector('#provider-connect-agent').click();
	})()`);
	await waitForRenderer(
		window,
		"document.body.dataset.busy !== 'true' && (await import('./state.js')).state.currentSnapshot.agent?.access?.state === 'known'",
		'explicit native agent connection'
	);
}

async function verifyKnowledgeBrowser(window: BrowserWindow): Promise<WebContentsView> {
	const deadline = Date.now() + 30_000;
	let embedded: WebContentsView | undefined;
	while (Date.now() < deadline) {
		embedded = window.contentView.children.find(
			(view) => view instanceof WebContentsView && view.webContents !== window.webContents
		) as WebContentsView | undefined;
		if (
			embedded &&
			(await embedded.webContents
				.executeJavaScript(
					"!new URL(location.href).searchParams.has('desktop_session') && !![...document.querySelectorAll('a')].find(link => link.textContent.trim() === 'Library')"
				)
				.catch(() => false))
		)
			break;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert(embedded, 'Knowledge did not attach a native embedded browser.');
	// Hydration alone does not prove that the user can see the native view.
	// Wait for the application's own layout sync; never repair it from the test.
	while (Date.now() < deadline && !embedded.getVisible())
		await new Promise((resolve) => setTimeout(resolve, 50));
	assert(embedded.getVisible(), 'Hydrated AKM browser remained hidden after Knowledge navigation.');
	assert(
		embedded.getBounds().height > 0 && embedded.getBounds().width > 0,
		'Embedded AKM browser has no visible area.'
	);
	const contents = embedded.webContents;
	assert(
		await contents.executeJavaScript(
			"!![...document.querySelectorAll('a')].find(link => link.textContent.trim() === 'Library')"
		),
		'Embedded AKM Library did not hydrate.'
	);
	const knowledge = new URL(contents.getURL());
	assert(
		!knowledge.searchParams.has('desktop_session'),
		'AKM bootstrap stayed in the embedded URL.'
	);
	assert(
		(await fetch(new URL('/api/session', knowledge.origin))).status === 401,
		'AKM knowledge was exposed without native authentication.'
	);
	const cookies = await contents.session.cookies.get({
		url: knowledge.origin
	});
	assert(
		!cookies.some((cookie) => cookie.name.startsWith('akm_desktop_session_')),
		'Bearer-authenticated Admin unexpectedly created an AKM session cookie.'
	);
	const invalidHost = await new Promise<number | undefined>((resolve, reject) => {
		httpGet(knowledge.origin, { headers: { Host: 'untrusted.invalid' } }, (response) => {
			response.resume();
			resolve(response.statusCode);
		}).once('error', reject);
	});
	assert(invalidHost === 403, 'Native AKM accepted a forged Host.');
	// Chromium hides the rejected response behind a CORS network error. Inspect
	// the native response directly, as for Host, rather than weakening CORS.
	const invalidOrigin = await new Promise<number | undefined>((resolve, reject) => {
		httpRequest(
			knowledge.origin,
			{ method: 'POST', headers: { Origin: 'http://untrusted.invalid' } },
			(response) => {
				response.resume();
				resolve(response.statusCode);
			}
		)
			.once('error', reject)
			.end();
	});
	assert(
		invalidOrigin === 403,
		`Native AKM did not reject a forged write Origin: ${invalidOrigin}.`
	);
	await contents.loadURL(knowledge.origin);
	const reloadDeadline = Date.now() + 30_000;
	while (
		!(await contents.executeJavaScript(
			"!![...document.querySelectorAll('a')].find(link => link.textContent.trim() === 'Library')"
		)) &&
		Date.now() < reloadDeadline
	)
		await new Promise((resolve) => setTimeout(resolve, 50));
	assert(
		await contents.executeJavaScript(
			"typeof window.fholdAdmin === 'undefined' && typeof require === 'undefined'"
		),
		'Embedded AKM inherited Admin IPC or Node access.'
	);
	if (await contents.executeJavaScript("typeof navigator.clipboard?.writeText === 'function'")) {
		const previous = await clipboard.readText();
		try {
			contents.focus();
			await contents.executeJavaScript(
				"navigator.clipboard.writeText('fhold-knowledge-copy-test')",
				true
			);
			const copyDeadline = Date.now() + 2000;
			while (
				(await clipboard.readText()) !== 'fhold-knowledge-copy-test' &&
				Date.now() < copyDeadline
			)
				await new Promise((resolve) => setTimeout(resolve, 50));
			assert(
				(await clipboard.readText()) === 'fhold-knowledge-copy-test',
				'Native AKM browser could not copy text with a user gesture.'
			);
		} finally {
			await clipboard.writeText(previous);
		}
	}
	const adminHtml = await window.webContents.executeJavaScript(
		'document.documentElement.outerHTML'
	);
	assert(
		!adminHtml.includes('desktop_session='),
		'The native AKM bootstrap entered the Admin renderer.'
	);
	await waitForRenderer(
		window,
		"document.body.dataset.busy !== 'true'",
		'Knowledge operation completion',
		30_000
	);
	return embedded;
}

async function run(): Promise<Record<string, unknown>> {
	const homeDir = requiredEnvironment('FH_HOME');
	const projectName = requiredEnvironment('FH_PROJECT_NAME');
	const outputDir = requiredEnvironment('FH_ADMIN_E2E_OUTPUT');
	const assistantPort = requiredPort('FH_ADMIN_E2E_ASSISTANT_PORT');
	const guardianPort = requiredPort('FH_ADMIN_E2E_GUARDIAN_PORT');
	let secondAssistantPort = 0;
	let secondGuardianPort = 0;
	const portBlockers: Server[] = [];
	const ingressSubnet = process.env.FH_ADMIN_E2E_INGRESS_SUBNET?.trim() || '';
	const assistantImageTag = process.env.FH_ADMIN_E2E_LOCAL_ASSISTANT_TAG?.trim();
	const keepRunning = process.env.FH_ADMIN_E2E_KEEP_RUNNING === 'true';
	const provider = process.env.FH_ADMIN_E2E_PROVIDER?.trim() || '';
	const keyFile = process.env.FH_ADMIN_E2E_PROVIDER_KEY_FILE;
	const providerKey = keyFile
		? readFileSync(keyFile, 'utf8').trim()
		: process.env.FH_ADMIN_E2E_PROVIDER_KEY || '';
	assert(Boolean(provider) === Boolean(providerKey), 'Set both E2E provider variables or neither.');
	mkdirSync(outputDir, { recursive: true });
	app.setName('fhold Admin E2E');
	app.setPath('userData', join(outputDir, 'electron-profile'));
	process.env.XDG_CONFIG_HOME = join(outputDir, 'host-config');

	progress(
		`waiting for Electron ${process.versions.electron ?? 'unknown'} (${process.type ?? 'unknown process'})`
	);
	app.once('will-finish-launching', () => progress('Electron will finish launching'));
	app.once('ready', () => progress('Electron ready event received'));
	await waitForAppReady();
	progress('opening the real Admin renderer');
	// This development harness intentionally leaves configureAdminResources unset:
	// it swaps FH_SKELETON_DIR below to exercise seed failures. Packaged resource
	// selection is tested in admin-resources.test.ts and smoke-admin-artifact.mjs.
	registerAdminIpc();
	const window = createAdminWindow({ show: true });
	window.webContents.on('console-message', (event) => {
		if (event.level === 'error')
			process.stderr.write(
				`[admin-e2e renderer] ${providerKey ? event.message.replaceAll(providerKey, '[redacted]') : event.message}\n`
			);
	});
	window.setTitle('fhold Admin — automated UI test');
	window.on('page-title-updated', (event) => event.preventDefault());
	const otherHome = join(outputDir, 'other-empty-instance');
	const fullRestoredHome = join(outputDir, 'full-restored-instance');
	const originalMessageBox = dialog.showMessageBox;
	const confirmations: number[] = [];
	const prompts: string[] = [];
	const waitForPrompt = async (count: number) => {
		const deadline = Date.now() + 10_000;
		while (prompts.length < count && Date.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 50));
		assert(prompts.length === count, 'Expected native confirmation was not presented.');
	};
	// Only replace the human's native dialog response. Save, IPC, Compose and
	// health checks below all exercise the real application and Docker daemon.
	dialog.showMessageBox = (async (...args: unknown[]) => {
		const prompt = args.at(-1) as Electron.MessageBoxOptions;
		assert(
			prompt.defaultId === 0 && prompt.cancelId === 0,
			'Interrupting action did not default to postponement.'
		);
		assert(prompt.buttons?.length === 2, 'Restart choice is missing.');
		const response = confirmations.shift();
		assert(response !== undefined, `Unexpected interruption prompt: ${prompt.message}`);
		prompts.push(prompt.message);
		return { response, checkboxChecked: false };
	}) as typeof dialog.showMessageBox;
	let succeeded = false;
	try {
		await waitForLoad(window);
		await waitForRenderer(
			window,
			"document.body.dataset.phase === 'welcome'",
			'the instance welcome screen'
		);
		assert(
			!existsSync(join(homeDir, 'state')),
			'Welcome seeded the default home before selection.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-section').hidden && !document.querySelector('#instance-options').hidden && document.querySelector('#recent-instances-section').hidden"
			),
			'First launch should show only setup/open choices, not a form or nonexistent home.'
		);
		await assertRenderedFloor(window, 'instance welcome');
		const welcomeScreenshot = await capture(window, outputDir, '00-instance-welcome.png');
		await sizeViewport(window, 640, 640);
		await assertRenderedFloor(window, 'narrow instance welcome');
		const narrowWelcomeScreenshot = await capture(
			window,
			outputDir,
			'00b-instance-welcome-narrow.png'
		);
		await sizeViewport(window, 640, 640, 2);
		await assertRenderedFloor(window, 'instance welcome at 200% zoom');
		const zoomWelcomeScreenshot = await capture(window, outputDir, '00d-instance-welcome-zoom.png');
		await welcomeKeyboardNavigation(window);
		await assertRenderedFloor(window, 'new-agent naming at 200% zoom');
		const zoomNamingScreenshot = await capture(window, outputDir, '00e-new-instance-name-zoom.png');
		await window.webContents.executeJavaScript(
			"document.querySelector('#install-advanced > summary').click()"
		);
		await assertRenderedFloor(window, 'custom agent folder at 200% zoom');
		const zoomFolderScreenshot = await capture(
			window,
			outputDir,
			'00f-new-instance-folder-zoom.png'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#install-instance-name').focus()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#install').disabled",
			'installation prerequisites'
		);
		for (const selector of [
			'#install-advanced > summary',
			'#install-home',
			'#install-browse',
			'#install-automatic-ports',
			'#install-edition',
			'#install'
		]) {
			window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
			window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
			await window.webContents.executeJavaScript(
				'new Promise(resolve => requestAnimationFrame(resolve))'
			);
			assert(
				await window.webContents.executeJavaScript(
					`document.activeElement === document.querySelector(${JSON.stringify(selector)})`
				),
				`New setup keyboard traversal did not reach ${selector}.`
			);
		}
		assert(
			await window.webContents.executeJavaScript(
				"(() => { const r = document.querySelector('#install').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()"
			),
			'Continue to setup was not reachable with keyboard scrolling at 200% zoom.'
		);
		const zoomFolderActionsScreenshot = await capture(
			window,
			outputDir,
			'00g-new-instance-folder-zoom-actions.png',
			true
		);
		await sizeViewport(window, 1120, 780);
		const originalPicker = dialog.showOpenDialog;
		const incompatibleHome = join(outputDir, 'legacy-instance');
		mkdirSync(otherHome);
		mkdirSync(incompatibleHome);
		writeFileSync(join(incompatibleHome, 'user-data'), 'preserve this');
		await window.webContents.executeJavaScript(
			"document.querySelector('#install-advanced').open = false"
		);
		await assertRenderedFloor(window, 'new-agent naming');
		const newInstanceScreenshot = await capture(window, outputDir, '00c-new-instance-name.png');
		const suggestedHome = await window.webContents.executeJavaScript(
			"document.querySelector('#install-home').value"
		);
		try {
			dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-section [data-instance-switch]').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase==='welcome' && document.body.dataset.busy!=='true'",
				'Cancel reload completed',
				10000
			);
			await waitForRenderer(
				window,
				"!document.querySelector('#choose-instance').hidden && document.body.dataset.busy!=='true'",
				'local instance discovery completed',
				10000
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#choose-instance').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase === 'welcome' && document.body.dataset.busy === 'false' && !document.querySelector('#choose-instance').disabled",
				'cancelled existing-folder picker returns to available Welcome controls',
				10_000
			);
			assert(
				await window.webContents.executeJavaScript("document.body.dataset.phase === 'welcome'"),
				'Cancelled folder selection left welcome.'
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#begin-new-instance').click(); document.querySelector('#install-advanced > summary').click()"
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-browse').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.busy === 'false'",
				'cancelled new-instance folder picker'
			);
			assert(
				await window.webContents.executeJavaScript(
					`document.querySelector('#install-home').value === ${JSON.stringify(suggestedHome)} && !document.querySelector('#install-section').hidden`
				),
				'Cancelling new-instance folder selection changed the selection.'
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-section [data-instance-switch]').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase==='welcome' && document.body.dataset.busy!=='true'",
				'Cancel reload completed',
				10000
			);
			await waitForRenderer(
				window,
				"!document.querySelector('#choose-instance').hidden && document.body.dataset.busy!=='true'",
				'local instance discovery completed',
				10000
			);
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [incompatibleHome] });
			await window.webContents.executeJavaScript(
				"document.querySelector('#choose-instance').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.busy === 'false' && document.querySelector('#notice-message').textContent.includes('not a compatible fhold')",
				'incompatible folder rejection',
				10_000,
				true
			);
			assert(!existsSync(join(incompatibleHome, 'state')), 'Invalid folder was modified.');
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [otherHome] });
			await window.webContents.executeJavaScript(
				"document.querySelector('#choose-instance').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.busy === 'false' && document.querySelector('#notice-message').textContent.includes('No fhold instance was found')",
				'empty folder rejected as an existing instance',
				10_000,
				true
			);
			assert(!existsSync(join(otherHome, 'state')), 'Opening an empty folder began installation.');
			await window.webContents.executeJavaScript(`(() => {
				document.querySelector('#begin-new-instance').click();
				document.querySelector('#install-home').value = ${JSON.stringify(incompatibleHome)};
				document.querySelector('#install-form').requestSubmit();
			})()`);
			await waitForRenderer(
				window,
				"document.body.dataset.busy === 'false' && document.querySelector('#notice-message').textContent.includes('empty or new folder')",
				'new-instance populated-folder rejection',
				10_000,
				true
			);
			assert(
				readFileSync(join(incompatibleHome, 'user-data'), 'utf8') === 'preserve this' &&
					!existsSync(join(incompatibleHome, 'state')),
				'Creating a new instance touched a populated folder.'
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#dismiss-notice').click()"
			);
			await waitForRenderer(
				window,
				"document.querySelector('#notice').hidden",
				'the dismissed folder error',
				10_000
			);
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [otherHome] });
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-browse').click()"
			);
			await waitForRenderer(
				window,
				`document.body.dataset.busy === 'false' && document.querySelector('#install-home').value === ${JSON.stringify(otherHome)}`,
				'the chosen new-instance folder'
			);
			assert(
				!existsSync(join(otherHome, 'state')),
				'Browsing installed the new instance before confirmation.'
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-section [data-instance-switch]').click()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase === 'welcome'",
				'cancelled install draft'
			);
			assert(
				!existsSync(join(otherHome, 'state')),
				'Cancelling installed the chosen empty folder.'
			);
			await window.webContents.executeJavaScript(`(() => {
				document.querySelector('#begin-new-instance').click();
				document.querySelector('#install-instance-name').value = ${JSON.stringify(projectName)};
				document.querySelector('#install-instance-name').dispatchEvent(new Event('input', {bubbles:true}));
				document.querySelector('#install-advanced > summary').click();
				document.querySelector('#install-home').value = ${JSON.stringify(homeDir)};
				document.querySelector('#install-advanced').open = false;
			})()`);
		} finally {
			dialog.showOpenDialog = originalPicker;
		}
		await waitForRenderer(
			window,
			"document.querySelector('#install-section')?.hidden === false && document.querySelector('#install')?.disabled === false",
			'the fresh-install screen'
		);
		progress('fresh-install screen loaded');
		const initialScreenshot = await capture(window, outputDir, '01-fresh-install.png');
		const automaticPorts = (await window.webContents.executeJavaScript(
			"!document.querySelector('#install-advanced').open && document.querySelector('#install-automatic-ports').checked && document.querySelector('#install-assistant-port').disabled && document.querySelector('#install-gateway-port').disabled"
		)) as boolean;
		assert(
			automaticPorts,
			'Fresh setup did not default to automatic ports under collapsed Advanced.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#install').getBoundingClientRect().bottom <= innerHeight"
			),
			'Install button requires scrolling at the default window size.'
		);
		await assertRenderedFloor(window, 'fresh setup');
		assert(
			await window.webContents.executeJavaScript(`(() => {
				const name = document.querySelector('#install-instance-name');
				name.value = 'Invalid Name';
				document.querySelector('#install-form').requestSubmit();
				return name.validity.patternMismatch && document.body.dataset.busy !== 'true';
			})()`),
			'Invalid instance names were not blocked by browser form validation.'
		);
		assert(!existsSync(join(homeDir, 'state')), 'Invalid name validation materialized the home.');

		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#install-instance-name').value = ${JSON.stringify(projectName)};
			document.querySelector('#install-advanced').open = true;
			document.querySelector('#install-automatic-ports').checked = false;
			document.querySelector('#install-automatic-ports').dispatchEvent(new Event('change'));
			document.querySelector('#install-assistant-port').value = ${JSON.stringify(String(assistantPort))};
			document.querySelector('#install-gateway-port').value = ${JSON.stringify(String(guardianPort))};
			})()`);
		const advancedPortsScreenshot = await capture(window, outputDir, '01a-advanced-ports.png');
		await window.webContents.executeJavaScript(
			"document.querySelector('#install-form').requestSubmit()"
		);
		const installLocked = (await window.webContents.executeJavaScript(
			"document.body.dataset.busy === 'true' && document.querySelector('#install').disabled"
		)) as boolean;
		assert(installLocked, 'Install did not lock duplicate operations while pending.');
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent === 'fhold is installed. Next, connect your AI provider.' &&
					document.querySelector('#view-provider')?.hidden === false &&
					getComputedStyle(document.querySelector('#primary-nav')).display === 'none' &&
					[...document.querySelectorAll('#services .service')].some((row) =>
						row.querySelector('.service-name')?.textContent === 'Personal Assistant' && row.textContent.includes('Running normally'))`,
			'the Assistant to become healthy'
		);
		progress('Assistant is healthy and provider setup is active');
		assert(
			JSON.parse(readFileSync(join(homeDir, 'state/stack.json'), 'utf8')).deployment.projectName ===
				projectName,
			'The E2E project intent was not persisted.'
		);
		if (ingressSubnet) {
			// Test-only override in this freshly installed disposable fixture, never product defaults.
			const overlay = join(homeDir, 'config/stack/custom.compose.yml');
			const seeded = readFileSync(overlay, 'utf8');
			assert(
				/\nservices: \{\}\s*$/.test(seeded) && !/^networks:/m.test(seeded),
				'Refusing to replace a non-seeded test overlay.'
			);
			writeFileSync(
				overlay,
				`${seeded}\nnetworks:\n  ingress_net:\n    ipam:\n      config:\n        - subnet: ${JSON.stringify(ingressSubnet)}\n`
			);
			progress(`test-only ingress subnet: ${ingressSubnet}; Compose validates the CIDR`);
		}
		if (assistantImageTag) {
			// Exercise a locally built candidate without changing shipped defaults.
			const baseline = dockerConfig(await adminSnapshot());
			const candidate = structuredClone(baseline);
			candidate.deployment.imageNamespace = 'fhold';
			candidate.deployment.images.assistant = assistantImageTag;
			saveStackIntent(homeDir, candidate, baseline);
			await runAdminAction('restart');
			await window.webContents.executeJavaScript(
				"(async () => { await (await import('./snapshot.js')).refresh(); })()"
			);
			assert(
				services(await adminSnapshot()).some(
					(service) =>
						service.name === 'assistant' &&
						service.image === `fhold/fhold-assistant:${assistantImageTag}`
				),
				'The locally selected Assistant image is not running.'
			);
		}
		const assistantScreenshot = await capture(window, outputDir, '02-provider-required.png');
		await assertRenderedFloor(window, 'provider setup');
		// Management inspection no longer acquires native agent access implicitly.
		// Follow the same explicit connection action as an operator.
		await window.webContents.executeJavaScript(
			"document.querySelector('#provider-connect-agent').click()"
		);

		const sourceFixture = join(homeDir, '..', 'restore-source-fixture');
		const restoreFixture = join(homeDir, '..', 'restore-backup-fixture');
		await installFromAdmin(defaultStackConfig(sourceFixture), sourceFixture);
		writeFileSync(join(sourceFixture, 'knowledge/restore-test.md'), 'synthetic preservation test');
		writeFileSync(join(sourceFixture, 'data/assistant/runtime-artifact'), 'not portable');
		await createBackup({ sourceHome: sourceFixture, destination: restoreFixture });
		await waitForRenderer(
			window,
			"(await import('./state.js')).state.providersLoaded && !(await import('./state.js')).state.providerLoadPromise && document.body.dataset.busy !== 'true'",
			'provider discovery after explicitly connecting to the agent',
			240_000
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#begin-portable-restore').click()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#portable-restore-page').hidden",
			'the portable restore page'
		);
		await window.webContents.executeJavaScript(`(() => {
			const input=document.querySelector('#restore-source');
			input.value=${JSON.stringify(restoreFixture)};
			input.dispatchEvent(new Event('input',{bubbles:true}));
			document.querySelector('#preview-restore').click();
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && !document.querySelector('#restore-acknowledge-row').hidden && document.querySelector('#apply-restore').disabled",
			'restore omissions and acknowledgement gate'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#restore-preservation').textContent.includes('Native history')"
			),
			'Restore history omission was hidden in technical details.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#restore-acknowledge').click()"
		);
		assert(
			await window.webContents.executeJavaScript(
				"!document.querySelector('#apply-restore').disabled"
			),
			'Reviewed omission acknowledgement did not allow the portable copy.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#portable-restore-page').scrollIntoView({block:'start'})"
		);
		const restoreScreenshot = await capture(
			window,
			outputDir,
			'02c-restore-preservation.png',
			true
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && !document.querySelector('#apply-restore').disabled",
			'reviewed restore action to be available'
		);
		await window.webContents.executeJavaScript(
			"window.confirm = () => true; document.querySelector('#apply-restore').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#restore-summary').textContent.includes('does not restore native conversations')",
			'verified portable restore receipt'
		);
		assert(
			readFileSync(join(homeDir, 'knowledge/restore-test.md'), 'utf8') ===
				'synthetic preservation test',
			'Portable restore did not preserve fixture content.'
		);
		assert(
			!existsSync(join(homeDir, 'data/assistant/runtime-artifact')),
			'Portable restore activated an old runtime artifact.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#portable-restore-back').click()"
		);
		progress('restore preservation preview, acknowledgement and verified portable copy passed');
		await waitForRenderer(
			window,
			"!(await import('./state.js')).state.providerLoadPromise && document.body.dataset.busy !== 'true'",
			'provider discovery after restore'
		);

		await runAdminAction('stop');
		await window.webContents.executeJavaScript("window.dispatchEvent(new Event('focus'))");
		await waitForRenderer(
			window,
			`document.querySelector('#setup-recovery')?.hidden === false &&
					document.querySelector('#recovery-assistant-port')?.value === ${JSON.stringify(String(assistantPort))}`,
			'the visible startup recovery controls'
		);
		const recoveryScreenshot = await capture(window, outputDir, '02b-startup-recovery.png');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#provider-connection').hidden && !/running locally/.test(document.querySelector('#setup-runtime').textContent)"
			),
			'Recovery contradicts the agent status.'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#recovery-form').requestSubmit()"
		);
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent === 'completed: start' &&
					document.querySelector('#setup-recovery')?.hidden === true &&
					[...document.querySelectorAll('#services .service')].some((row) => row.textContent.includes('Running normally'))`,
			'the Assistant to recover through setup'
		);
		progress('visible startup recovery passed');
		window.setSize(640, 720);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await assertRenderedFloor(window, 'provider setup at minimum width');
		window.webContents.setZoomFactor(2);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await assertRenderedFloor(window, 'provider setup at 200% zoom');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('.sidebar').getBoundingClientRect().height < 70 && document.querySelector('#provider-connection').getBoundingClientRect().top < innerHeight * 0.65"
			),
			'Setup chrome crowds out the account form at 200% zoom.'
		);
		const reflowScreenshot = await capture(window, outputDir, '03-provider-reflow.png');
		window.webContents.setZoomFactor(1);
		window.setSize(1120, 780);
		await new Promise((resolve) => setTimeout(resolve, 300));

		progress('refreshing native provider inventory');
		await window.webContents.executeJavaScript(
			"document.querySelector('#load-providers').click(); undefined"
		);
		await waitForRenderer(
			window,
			"(await import('./state.js')).state.providersLoaded && !(await import('./state.js')).state.providerLoadPromise",
			'OpenCode provider discovery',
			60_000
		);
		const providerCatalog = (await window.webContents.executeJavaScript(
			"(async () => (await import('./state.js')).state.providerSummaries)()"
		)) as Array<Record<string, unknown>>;
		progress(`OpenCode discovered ${providerCatalog.length} providers`);
		// Account discovery never performs a paid/native verification on its own.
		// Wait for discovery to finish before the explicit account operation below.
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true'",
			'account discovery to finish',
			180_000,
			true
		);

		let readiness: Record<string, unknown> = { attempted: false };
		const providerPickerScreenshot = await capture(window, outputDir, '03a-provider-picker.png');
		let readyScreenshot: string | undefined;
		if (provider && providerKey) {
			readiness = await connectProviderUi(window, provider, providerKey);
			progress('provider readiness passed');
			readyScreenshot = await capture(window, outputDir, '04-agent-ready.png');
		} else {
			await window.webContents.executeJavaScript(`(async () => {
				document.querySelector('#add-provider-service').click();
				document.querySelector('[data-provider-shortcut="other"]').click();
				const provider = document.querySelector('#provider');
				provider.value = [...provider.options].find(option => option.value === 'anthropic')?.value || [...provider.options].find(option => option.value)?.value;
				provider.dispatchEvent(new Event('change', { bubbles: true }));
				if (!document.querySelector('#provider-model-step').hidden || (await import('./state.js')).state.lastReadiness?.ok) throw new Error('Sign-in choice claimed a tested model without saving or testing.');
				document.querySelector('#cancel-provider-editor').click();
			})()`);
			readiness = {
				attempted: false,
				reason: 'No provider account was supplied to this isolated management fixture.'
			};
			progress('provider sign-in remained incomplete without claiming a verification attempt');
			markInstalled(homeDir);
			await window.webContents.executeJavaScript(
				"(async () => { await (await import('./snapshot.js')).refresh(); })()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase === 'ready' && !(await import('./state.js')).state.snapshotPromise && !document.querySelector('#primary-nav').hidden",
				'the explicitly marked management-only phase'
			);
			await window.webContents.executeJavaScript(`(() => {
				const overview = document.querySelector('[data-view=overview]');
				if (!overview.getBoundingClientRect().height || overview.disabled) throw new Error('Overview navigation is not rendered and available.');
				overview.focus();
			})()`);
			window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
			window.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' });
			window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
			await waitForRenderer(
				window,
				`document.querySelector('#view-overview')?.hidden === false &&
						document.querySelector('#primary-nav')?.hidden === false &&
						!(await import('./state.js')).state.snapshotPromise`,
				'the isolated management UI fixture',
				10_000,
				true
			);
			progress('entered ready management UI through an explicit test-only fixture');
		}

		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#dismiss-notice').click();
			document.querySelector('[data-view=connections]').click();
			document.querySelector('[data-detail-target=codex-connection]').click();
			document.querySelector('[data-remote-enable=codex]').focus();
			document.querySelector('[data-remote-enable=codex]').click();
			if (!document.querySelector('#remote-dialog').open) throw new Error('Remote setup dialog did not open.');
			if (document.querySelector('#remote-trust').checked) throw new Error('Native trust was preaccepted.');
			if (document.querySelector('#remote-sandbox-field').hidden) throw new Error('Codex sandbox choice is missing.');
			if (document.querySelector('#remote-advanced').open || document.querySelector('#remote-sandbox').value !== 'workspace-write') throw new Error('Safe sandbox default is not tucked into Advanced settings.');
			if (!document.querySelector('#remote-send').hidden) throw new Error('An irrelevant native answer control is exposed before setup.');
			const isolation = document.querySelector('#remote-sandbox');
			if (![...isolation.options].some(option => option.value === 'danger-full-access' && /container isolation/i.test(option.textContent))) throw new Error('Explicit container isolation is unavailable.');
			isolation.value = 'danger-full-access';
			isolation.dispatchEvent(new Event('change'));
			if (!document.querySelector('#remote-sandbox-help').textContent.includes('every file, credential')) throw new Error('Full container access warning is missing.');
			if (document.querySelector('#remote-trust').checked) throw new Error('Selecting container isolation preaccepted trust.');
			isolation.value = 'workspace-write';
			isolation.dispatchEvent(new Event('change'));
		})()`);
		await waitForRenderer(
			window,
			`['Approval needed','Ready'].includes(document.querySelector('#remote-recall-status')?.textContent) && !document.querySelector('#remote-recall').disabled`,
			'native AKM hook review',
			60_000,
			!provider
		);
		assert(
			await window.webContents.executeJavaScript(
				"!document.querySelector('#remote-recall').disabled && !document.querySelector('#remote-recall-field').hidden"
			),
			'Native recall consent was not left under operator control in Codex setup.'
		);
		await assertRenderedFloor(window, 'native remote setup dialog');
		const nativeRemoteScreenshot = await capture(window, outputDir, '04-native-remote-setup.png');
		await sizeViewport(window, 640, 640, 2);
		await assertRenderedFloor(window, 'native consent at 200%');
		for (const consentId of ['remote-trust', 'remote-recall']) {
			await window.webContents.executeJavaScript(
				`document.querySelector('#${consentId}').closest('label').scrollIntoView({block:'start'})`
			);
			assert(
				await window.webContents.executeJavaScript(`(() => {
				const label = document.querySelector('#${consentId}').closest('label').getBoundingClientRect();
				const dialog = document.querySelector('#remote-dialog').getBoundingClientRect();
				const footer = document.querySelector('#remote-form > .button-row');
				return label.top >= dialog.top && label.bottom <= dialog.bottom &&
					getComputedStyle(footer).position === 'static' && footer.getBoundingClientRect().top >= label.bottom;
			})()`),
				`${consentId} consent is obscured by dialog actions at 200% zoom.`
			);
		}
		const narrowConsentScreenshot = await capture(
			window,
			outputDir,
			'04j-native-consent-reflow.png'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#remote-begin').scrollIntoView({block:'end'})"
		);
		assert(
			await window.webContents.executeJavaScript(`(() => {
				const dialog = document.querySelector('#remote-dialog').getBoundingClientRect();
				return ['remote-begin','remote-cancel'].every(id => {
					const rect = document.getElementById(id).getBoundingClientRect();
					return rect.top >= dialog.top && rect.bottom <= dialog.bottom && rect.height >= 40;
				});
			})()`),
			'Consent actions cannot both be reached at 200% zoom.'
		);
		const narrowConsentActionsScreenshot = await capture(
			window,
			outputDir,
			'04m-native-consent-actions.png'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#remote-advanced').open = true;
			const isolation = document.querySelector('#remote-sandbox');
			isolation.value = 'danger-full-access';
			isolation.dispatchEvent(new Event('change'));
			isolation.scrollIntoView({block:'center'});
		})()`);
		await assertRenderedFloor(window, 'container isolation choice at 200%');
		const narrowIsolationScreenshot = await capture(
			window,
			outputDir,
			'04n-native-container-isolation.png'
		);
		await window.webContents.executeJavaScript(`(() => {
			const isolation = document.querySelector('#remote-sandbox');
			isolation.value = 'workspace-write';
			isolation.dispatchEvent(new Event('change'));
			document.querySelector('#remote-advanced').open = false;
		})()`);
		await sizeViewport(window, 1120, 780);
		window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
		window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
		await waitForRenderer(
			window,
			"!document.querySelector('#remote-dialog').open && document.activeElement?.dataset.remoteEnable === 'codex'",
			'Escape closes consent and restores trigger focus',
			10_000,
			true
		);
		await openControlDisclosures(window, '[data-remote-enable=claude]');
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-remote-enable=claude]').click();
			if (!document.querySelector('#remote-sandbox-field').hidden) throw new Error('Codex-only sandbox option appears for Claude.');
			document.querySelector('#remote-cancel').click();
		})()`);
		progress(
			'native remote setup opens from Admin with explicit trust and safe sandbox choices; no subscription login was performed'
		);
		const remoteStartupBeforeRecall = dockerConfig(await adminSnapshot()).assistant.codexRemote;
		await openControlDisclosures(window, '[data-codex-recall-review]');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-codex-recall-review]').click()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#remote-recall').disabled && ['Approval needed','Ready'].includes(document.querySelector('#remote-recall-status').textContent)",
			'standalone native recall review',
			60_000,
			!provider
		);
		await window.webContents.executeJavaScript(`(async () => {
			const review = await window.fholdAdmin.operation('agent.codexRecall',{action:'review'});
			if (!['approval-needed','ready'].includes(review.status)) throw new Error('Native recall review failed.');
			if (review.status !== 'ready') await window.fholdAdmin.operation('agent.codexRecall',{action:'approve',digest:review.digest},{confirmed:true});
		})()`);
		const recallScreenshot = await capture(window, outputDir, '04a-codex-knowledge-recall.png');
		await window.webContents.executeJavaScript("document.querySelector('#remote-cancel').click()");
		await runAdminAction('restart');
		await window.webContents.executeJavaScript(
			"(async () => { await (await import('./snapshot.js')).refresh(); })()"
		);
		await waitForRenderer(
			window,
			"document.querySelector('#codex-recall-status').textContent === 'Not checked' && !(await import('./state.js')).state.snapshotPromise",
			'read-only refresh clears the prior explicit recall review',
			60_000,
			!provider
		);
		const recallSnapshot = await adminSnapshot();
		assert(
			dockerConfig(recallSnapshot).assistant.codexRemote === remoteStartupBeforeRecall,
			'Status implicitly reviewed native hooks or enabled remote startup.'
		);
		await openControlDisclosures(window, '[data-codex-recall-review]');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-codex-recall-review]').click()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#remote-recall-disable').hidden && !document.querySelector('#remote-recall').disabled && document.querySelector('#remote-recall-status').textContent === 'Ready' && document.querySelector('#codex-recall-status').textContent === 'Ready'",
			'explicit native review verifies approved recall persisted after recreation',
			60_000,
			!provider
		);
		await window.webContents.executeJavaScript("document.querySelector('#remote-cancel').click()");
		progress(
			'native AKM recall stayed ready across recreation after explicit hook approval, without remote startup or vendor login'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#page-location button').click()"
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		const overviewScreenshot = await capture(window, outputDir, '04b-overview.png');
		const sidebarScreenshots = await verifySidebar(window, outputDir);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#stop-stack').getBoundingClientRect().bottom < innerHeight && !document.querySelector('#starter-heading') && !document.querySelector('.choice-grid')"
			),
			'Overview still crowds out service controls or duplicates the connection catalog.'
		);
		await assertRenderedFloor(window, 'overview');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#view-title').focus(); getComputedStyle(document.querySelector('#view-title')).outlineStyle === 'none'"
			),
			'Programmatically focused headings have a decorative outline.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=connections]').click()"
		);
		const connectionsScreenshot = await capture(window, outputDir, '04c-connections.png');
		await assertRenderedFloor(window, 'connections');
		assert(
			await window.webContents.executeJavaScript(`(() => {
			return [...document.querySelectorAll('[data-connection-app]')].map(app => app.dataset.connectionApp).join(',') === 'opencode,claude,codex,discord,slack,mcp' &&
				document.querySelector('#direct-url').tagName === 'A' &&
				document.querySelector('#direct-url').href === document.querySelector('#overview-opencode-link').href &&
				!document.querySelector('[data-view="access"], #native-connections, #portal-tokens');
		})()`),
			'Optional connections are not collapsed, OpenCode links disagree, or client selection looks like a primary action.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click()"
		);
		assert(
			await window.webContents.executeJavaScript(`(() => {
				const cards = [...document.querySelectorAll('#view-system > [data-detail-page]')];
				const backup = document.querySelector('#backup-recovery');
				return cards.map(card => card.id).join(',') === 'runtime-services,backup-recovery,keepalive-settings,deployment-edition,deployment-image-settings,deployment-scheduling,deployment-workers,installation-details,recent-logs,custody-panel' &&
					cards.every(card => card.hidden) &&
					backup.querySelector('h2').textContent.startsWith('Backup and recovery') &&
					backup.contains(document.querySelector('#import-export')) &&
					backup.contains(document.querySelector('#runtime-recovery'));
			})()`),
			'System pages are not in the requested order, hidden behind their navigation cards, or consistently named.'
		);
		await assertRenderedFloor(window, 'System section order');
		const systemScreenshot = await capture(window, outputDir, '04k-system.png');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-detail-target=backup-recovery]').click(); document.querySelector('[data-section-target=import-export]').click(); document.querySelector('#import-export').scrollIntoView({block:'start'})"
		);
		await assertRenderedFloor(window, 'import and export');
		const backupScreenshot = await capture(window, outputDir, '04d-backup.png');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click(); document.querySelector('[data-detail-target=installation-details]').click(); document.querySelector('#installation-details').scrollIntoView({block:'start'})"
		);
		await assertRenderedFloor(window, 'troubleshooting');
		const troubleshootingScreenshot = await capture(window, outputDir, '04e-troubleshooting.png');
		assert(
			await window.webContents.executeJavaScript(`(() => {
				const link = document.querySelector('#assistant-url-detail');
				return link?.tagName === 'A' && link.href === 'http://127.0.0.1:${assistantPort}/' &&
					link.tabIndex === 0 &&
					document.querySelector('label[for="gateway-bind"]')?.textContent.includes('Bind address') &&
					document.querySelector('#mcp-url')?.textContent === 'Not connected' &&
					!document.querySelector('#guardian-health-url-detail')?.textContent;
			})()`),
			'Network details fabricated an unbound MCP endpoint or omitted the accessible OpenCode link.'
		);
		const openedUrls: string[] = [];
		const originalOpenExternal = shell.openExternal;
		const adminPageUrl = window.webContents.getURL();
		// Exercise native pairing through IPC; intercept only the OS browser launch.
		shell.openExternal = async (url) => {
			openedUrls.push(url);
		};
		const waitForBrowserOpen = async (count: number) => {
			const deadline = Date.now() + 10_000;
			while (openedUrls.length < count && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			assert(openedUrls.length === count, 'OpenCode link did not dispatch to the browser.');
		};
		try {
			await window.webContents.executeJavaScript(
				"document.querySelector('[data-view=knowledge]').click()"
			);
			await verifyKnowledgeBrowser(window);
			assert(openedUrls.length === 0, 'Knowledge launched an external browser.');
			await capture(window, outputDir, '05a-knowledge-browser.png');
			await window.webContents.executeJavaScript(
				"document.querySelector('[data-view=system]').click()"
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('[data-detail-target=installation-details]').click(); document.querySelector('#assistant-url-detail').focus()"
			);
			window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
			window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
			await waitForBrowserOpen(1);
			await window.webContents.executeJavaScript(
				"document.querySelector('#assistant-url-detail').click()"
			);
			await waitForBrowserOpen(2);
			assert(
				Number(openedUrls.length) === 2 &&
					openedUrls.every(
						(url) =>
							new URL(url).origin === `http://127.0.0.1:${assistantPort}` &&
							/^\/auth\/connect\/[A-Za-z0-9_-]+$/.test(new URL(url).pathname)
					) &&
					openedUrls[0] !== openedUrls[1],
				'OpenCode did not issue distinct native one-use browser links on the selected route.'
			);
			const signedIn = await fetch(openedUrls[0]!, {
				headers: { accept: 'text/html' },
				redirect: 'manual'
			});
			assert(signedIn.status === 302, 'Native browser pairing did not redirect to OpenCode.');
			const cookie = signedIn.headers.get('set-cookie')?.split(';')[0];
			assert(cookie, 'Native browser pairing did not set a session cookie.');
			assert(
				(await fetch(`http://127.0.0.1:${assistantPort}/api/info`, { headers: { cookie } })).ok,
				'The native browser session could not access OpenCode.'
			);
			assert(
				(await fetch(openedUrls[0]!, { redirect: 'manual' })).status === 401,
				'Native browser pairing link was reusable.'
			);
			assert(
				await window.webContents.executeJavaScript(
					"window.fholdAdmin.openExternal('file:///tmp/private').then(() => false, () => true)"
				),
				'Browser dispatch accepted a non-web URL.'
			);
			assert(
				window.webContents.getURL() === adminPageUrl,
				'OpenCode link navigated the Admin renderer.'
			);
		} finally {
			shell.openExternal = originalOpenExternal;
		}
		progress(
			'MCP details and native OpenCode browser sign-in verified with real keyboard/click events'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=provider]').click()"
		);

		const containerId = async () => {
			const result = await runDocker([
				'inspect',
				'--format',
				'{{.Id}}',
				`${projectName}-assistant-1`
			]);
			assert(result.ok, 'Could not inspect the isolated Assistant.');
			return result.stdout.trim();
		};
		const runtimeSettings = async () => {
			const result = await runDocker(['exec', `${projectName}-assistant-1`, 'printenv', 'TZ']);
			assert(result.ok, 'Could not read non-secret runtime settings.');
			return result.stdout.trim();
		};
		const beforeDeferredSave = { id: await containerId(), settings: await runtimeSettings() };
		const sizeBeforeSave = window.getSize();
		// Advanced native settings are CLI-owned, not controls in the AI-account UI.
		// The normal CLI creates pending intent; Overview Start/Restart explicitly activates it.
		await configureFixtureAssistant(homeDir, ['--timezone', 'Europe/London']);
		await window.webContents.executeJavaScript(
			"(async () => { await (await import('./snapshot.js')).refresh(); })()"
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		await waitForRenderer(
			window,
			`document.body.dataset.busy !== 'true' && document.querySelector('#runtime-pending-note').checkVisibility() &&
				(await import('./state.js')).state.currentConfig.assistant.timezone === 'Europe/London'`,
			'CLI-generated pending intent visible in Admin without restarting'
		);
		assert((await containerId()) === beforeDeferredSave.id, 'Postponed save recreated Assistant.');
		assert(
			(await runtimeSettings()) === beforeDeferredSave.settings,
			'Postponed save applied runtime settings.'
		);
		assert(
			pendingChanges(await adminSnapshot())?.pending,
			'Pending state was not saved with the instance.'
		);
		await browseLocalInstances(window);
		await waitForRenderer(
			window,
			"!document.querySelector('#instance-welcome').hidden && document.body.dataset.busy!=='true'",
			'browse instances with saved changes'
		);
		// Opening the same instance reloads the renderer; its old DOM already
		// satisfies the pending-state assertion, so wait for the new document.
		const reopenedPendingInstance = new Promise<void>((resolve) => {
			window.webContents.once('did-finish-load', () => resolve());
		});
		await window.webContents.executeJavaScript(
			`[...document.querySelectorAll('#recent-instances .instance-choice')].find(button => button.dataset.instanceKey === ${JSON.stringify(homeDir)}).click()`
		);
		await reopenedPendingInstance;
		await waitForRenderer(
			window,
			"document.body.dataset.phase === 'ready' && !document.querySelector('#runtime-pending-note').hidden",
			'pending restart after reopening the instance'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		assert(
			JSON.stringify(window.getSize()) === JSON.stringify(sizeBeforeSave),
			'Saving/reopening changed the user window size.'
		);
		const pendingRestartScreenshot = await capture(window, outputDir, '04o-pending-restart.png');
		confirmations.push(1);
		await window.webContents.executeJavaScript("document.querySelector('#restart-stack').click()");
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#runtime-pending-note').hidden && document.querySelector('.runtime-panel [data-action-status]')?.textContent === 'completed: Saved settings applied. Containers started or restarted.'",
			'confirmed restart applies saved settings'
		);
		assert(
			(await containerId()) !== beforeDeferredSave.id,
			'Confirmed apply did not recreate Assistant.'
		);
		assert(
			(await runtimeSettings()) === 'Europe/London',
			'Recreated Assistant did not load saved settings.'
		);
		assert(
			!pendingChanges(await adminSnapshot())?.pending,
			'Successful apply left a pending alert.'
		);
		progress(
			'CLI deferred settings, Admin reopen, persistent alert and confirmed apply verified against real container ID and settings'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=provider]').click()"
		);
		assert(
			await window.webContents.executeJavaScript(
				"!document.querySelector('#agent-preferences, #automatic-memory, #agent-timezone')"
			),
			'AI account view still exposes retired memory/timezone controls.'
		);
		await window.webContents.executeJavaScript("document.querySelector('#dismiss-notice').click()");
		const agentSettingsScreenshot = await capture(window, outputDir, '04i-agent-settings.png');

		await connectFixtureAgent(window);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=connections]').click(); document.querySelector('[data-detail-target=opencode-connection]').click()"
		);
		await waitForRenderer(
			window,
			`document.querySelector('#view-connections')?.hidden === false &&
					document.querySelector('#opencode-connection')?.checkVisibility() === true &&
					document.querySelector('#direct-url')?.textContent.startsWith('http://') &&
					document.querySelector('#direct-username')?.textContent === 'opencode'`,
			'the complete OpenCode connection recipe'
		);
		await window.webContents.executeJavaScript(`(() => {
			window.confirm = () => true;
			document.querySelector('#load-direct-password').click();
		})()`);
		await waitForRenderer(
			window,
			"document.querySelector('#direct-password')?.value.length >= 32",
			'the explicit OpenCode password reveal'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=connections]').click(); document.querySelector('[data-detail-target=claude-connection]').click(); document.querySelector('[data-detail-target=claude-desktop-page]').click(); document.querySelector('#claude-credential').value=''; document.querySelector('#claude-credential').dispatchEvent(new Event('change',{bubbles:true}))"
		);
		await waitForRenderer(
			window,
			"document.querySelector('#claude-permissions-form').getBoundingClientRect().height>0 && !document.querySelector('#claude-permissions-form').closest('details:not([open])')",
			'Claude Desktop method and permission controls are visible before submission'
		);
		await openControlDisclosures(window, '#save-claude-permissions');
		await window.webContents.executeJavaScript(
			"document.querySelector('#claude-permissions-form').requestSubmit()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelector('#claude-credential').value && !document.querySelector('#claude-connect-details').hidden",
			'explicit Claude Desktop connection creation'
		);
		const claudeRecipe = (await window.webContents.executeJavaScript(`(() => ({
			url: document.querySelector('#claude-url')?.textContent,
			credential: document.querySelector('#claude-credential')?.value,
			extension: document.querySelector('#claude-extension-help')?.textContent,
			download: document.querySelector('#claude-extension-download')?.getAttribute('href'),
			downloadHidden: document.querySelector('#claude-extension-download')?.hidden
		}))()`)) as {
			url?: string;
			credential?: string;
			extension?: string;
			download?: string;
			downloadHidden?: boolean;
		};
		assert(
			claudeRecipe.url === 'Not connected',
			'Disabled Guardian advertised a live Claude MCP endpoint.'
		);
		assert(
			claudeRecipe.credential?.startsWith('claude-desktop'),
			'Claude recipe omitted its explicitly created access identity.'
		);
		assert(
			claudeRecipe.extension?.includes('matching GitHub release') &&
				claudeRecipe.download?.startsWith('https://github.com/fwdslsh/fhold/releases/download/') &&
				claudeRecipe.download.endsWith('.mcpb') &&
				claudeRecipe.downloadHidden === false,
			'Claude recipe omitted the matching public extension download.'
		);
		await assertRenderedFloor(window, 'Claude Desktop recipe');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#claude-connect-details').getBoundingClientRect().height>0 && !document.querySelector('#claude-connect-details').closest('details:not([open])')"
			),
			'Claude Desktop connection recipe was hidden at capture.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#claude-connect-details').scrollIntoView({block:'center'})"
		);
		const claudeScreenshot = await capture(window, outputDir, '04f-claude-desktop.png', true);
		await openControlDisclosures(window, '#save-mcp-permissions');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=connections]').click(); document.querySelector('[data-detail-target=mcp-connection]').click(); document.querySelector('#mcp-credential').value=''; document.querySelector('#mcp-credential').dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#mcp-permissions-form').requestSubmit()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelector('#mcp-credential').value && !document.querySelector('#mcp-connect-details').hidden",
			'explicit MCP connection creation'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-edit-client-permissions=mcp]').click()"
		);
		await assertRadioLabelClick(window, 'mcp-policy-chat');
		await assertRadioLabelClick(window, 'mcp-policy-read');
		const previousClipboard = await clipboard.readText();
		try {
			await window.webContents.executeJavaScript(
				'document.querySelector(\'[data-copy-client-key="mcp"]\').click()'
			);
			await waitForRenderer(
				window,
				"document.body.dataset.busy!=='true' && document.querySelector('#notice-message').textContent.includes('Connection key copied.')",
				'explicit IPC connection-key copy'
			);
			const username = (await window.webContents.executeJavaScript(
				"document.querySelector('#mcp-credential').value"
			)) as string;
			assert(
				(await clipboard.readText()) ===
					readFileSync(join(homeDir, 'state/credentials', username, 'key'), 'utf8').trim(),
				'Copy did not place the exact selected connection key on the clipboard.'
			);
			assert(
				await window.webContents.executeJavaScript(
					"!document.querySelector('#credential-key, #mcp-key')"
				),
				'Copy revealed a private key in the renderer.'
			);
		} finally {
			await clipboard.writeText(previousClipboard);
		}
		assert(
			(await window.webContents.executeJavaScript(
				"document.querySelector('#mcp-url')?.textContent === 'Not connected' && document.querySelector('#mcp-credential')?.value.startsWith('mcp-app')"
			)) as boolean,
			'The generic MCP recipe was incomplete.'
		);
		progress('all three complete client connection recipes rendered');
		await assertRenderedFloor(window, 'MCP connection recipe');
		await window.webContents.executeJavaScript(
			"document.querySelector('#mcp-connect-details').scrollIntoView({block:'start'})"
		);
		const mcpScreenshot = await capture(window, outputDir, '04g-mcp.png', true);
		await sizeViewport(window, 640, 640, 2);
		await keyboardNavigation(window);
		await assertRenderedFloor(window, 'MCP recipe at minimum size and 200% zoom');
		await window.webContents.executeJavaScript(
			"document.querySelector('#mcp-connect-details').scrollIntoView({block:'start'})"
		);
		const narrowMcpScreenshot = await capture(window, outputDir, '04h-mcp-reflow.png', true);
		await sizeViewport(window, 1120, 780);

		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-detail-target=discord-connection]').click();
			document.querySelector('#discord').checked = true;
			document.querySelector('#discord').dispatchEvent(new Event('change', { bubbles: true }));
			document.querySelector('#discord-connections-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			`document.querySelector('#notice')?.classList.contains('error') &&
					document.querySelector('#discord-access-page')?.checkVisibility() === true &&
					document.activeElement?.id === 'discord-users'`,
			'the Discord access-scope guidance',
			10_000,
			true
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#discord-users').value = '123456789012345678';
			document.querySelector('#discord-users').dispatchEvent(new Event('input', { bubbles: true }));
			document.querySelector('#discord-connections-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent === 'Save a Discord bot token before enabling Discord.' &&
					document.querySelector('#discord-connection')?.checkVisibility() === true &&
					document.activeElement?.id === 'discord-bot-token'`,
			'the Discord private-token guidance',
			10_000,
			true
		);
		progress('portal setup errors opened and focused the required controls');
		await window.webContents.executeJavaScript(
			"document.querySelector('#dismiss-notice').click(); document.querySelector('#discord-connection').scrollIntoView({block:'start'})"
		);
		const chatAppsScreenshot = await capture(window, outputDir, '04l-chat-apps.png', true);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#discord').checked = false;
			document.querySelector('#discord-users').value = '';
			document.querySelector('#discord').dispatchEvent(new Event('change', { bubbles: true }));
		})()`);

		const beforeAppSave = await containerId();
		await openControlDisclosures(window, '#slack-channels');
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#slack-channels').value='C012TEST';
			document.querySelector('#slack-channels').dispatchEvent(new Event('input',{bubbles:true}));
		})()`);
		await openControlDisclosures(window, '#gateway');
		confirmations.push(0);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#gateway').checked = true;
			document.querySelector('#gateway').dispatchEvent(new Event('change', { bubbles: true }));
			document.querySelector('[data-detail-target=mcp-connection]').click();
			document.querySelector('#mcp-connections-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && !document.querySelector('#runtime-pending-note').hidden && document.querySelector('#mcp-connections-form [data-action-status]')?.textContent.includes('unchanged')",
			'MCP app save with restart postponed'
		);
		assert(
			(await containerId()) === beforeAppSave,
			'Postponing an app settings restart recreated the Assistant.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#slack-channels').value==='C012TEST'"
			),
			'Saving MCP settings discarded another app draft.'
		);
		assert(
			dockerConfig(await adminSnapshot()).portals.slack.access.channels.length === 0,
			'Saving MCP settings silently persisted the Slack draft.'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click(); document.querySelector('#restart-stack').click()"
		);
		await waitForRenderer(
			window,
			`document.querySelector('.runtime-panel [data-action-status]')?.textContent === 'completed: Saved settings applied. Containers started or restarted.' &&
					[...document.querySelectorAll('#services .service')].some((row) =>
						row.querySelector('.service-name')?.textContent === 'Protected access' && row.textContent.includes('Running normally'))`,
			'the Guardian to become healthy'
		);
		progress('Guardian is healthy');
		await connectFixtureAgent(window);
		assert(
			await window.webContents.executeJavaScript(`
			document.querySelector('#mcp-url')?.textContent === 'http://127.0.0.1:${guardianPort}/mcp' &&
			document.querySelector('#claude-url')?.textContent === 'http://127.0.0.1:${guardianPort}/mcp' &&
			document.querySelector('#guardian-health-url-detail')?.textContent === 'http://127.0.0.1:${guardianPort}/health'
		`),
			'Connected Guardian did not report its actual published endpoints.'
		);

		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-view=connections]').click();
			document.querySelector('[data-detail-target=advanced-access]').click();
			document.querySelector('[data-new-saved-access]').click();
			document.querySelector('#saved-access-name').value = 'e2e-reader';
			document.querySelector('#dialog-policy-read').checked = true;
			document.querySelector('#permissions-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent.includes('Permissions saved.') &&
					[...document.querySelectorAll('[data-manage-saved-access]')].some(button => button.dataset.manageSavedAccess === 'e2e-reader')`,
			'the read credential to be created'
		);
		progress('read credential created');
		await window.webContents.executeJavaScript(`(() => {
			window.confirm = () => false;
			document.querySelector('[data-manage-saved-access="e2e-reader"]').click();
			document.querySelector('#dialog-policy-full').checked=true;
			document.querySelector('#permissions-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"document.querySelector('#permissions-dialog').open && document.body.dataset.busy!=='true'",
			'cancelled Full access escalation'
		);
		assert(
			appConfig(await adminSnapshot()).credentials['e2e-reader'].policy === 'read',
			'Cancelling Full access escalated the saved identity.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#cancel-permissions').click(); window.confirm=()=>true; void 0"
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-manage-saved-access="e2e-reader"]').click();
			document.querySelector('#dialog-policy-full').checked=true;
			document.querySelector('#permissions-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"!document.querySelector('#permissions-dialog').open && document.body.dataset.busy!=='true'",
			'confirmed Full access escalation'
		);
		assert(
			appConfig(await adminSnapshot()).credentials['e2e-reader'].policy === 'full',
			'Confirmed Full access was not saved.'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-manage-saved-access="e2e-reader"]').click();
			document.querySelector('#dialog-policy-read').checked=true;
			document.querySelector('#permissions-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"!document.querySelector('#permissions-dialog').open && document.body.dataset.busy!=='true'",
			'restored Read access after confirmed Full'
		);
		assert(
			appConfig(await adminSnapshot()).credentials['e2e-reader'].policy === 'read',
			'Read access was not restored for the guarded MCP test.'
		);

		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-detail-target=discord-connection]').click();
			document.querySelector('[data-add-person-permissions="discord"]').click();
			document.querySelector('#person-id').value = '123456789012345678';
			document.querySelector('#dialog-policy-read').checked = true;
			document.querySelector('#permissions-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent === 'Permissions saved.' &&
					document.querySelector('#discord-mappings').textContent.includes('123456789012345678')`,
			'the Discord identity mapping to persist'
		);
		progress('Discord identity mapping persisted');
		const guardianScreenshot = await capture(window, outputDir, '05-people-access.png');
		await sizeViewport(window, 640, 640);
		await assertRenderedFloor(window, 'people and access at minimum size');
		const narrowAccessScreenshot = await capture(window, outputDir, '05a-people-access-narrow.png');
		const keyboardScreenshot = await capture(window, outputDir, '05b-keyboard-focus.png', true);
		await sizeViewport(window, 1120, 780);

		confirmations.push(1);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-view=overview]').click();
			document.querySelector('#restart-stack').click();
		})()`);
		await waitForRenderer(
			window,
			`document.querySelector('#notice-message')?.textContent === 'completed: restart' &&
					document.querySelectorAll('#services .service').length === 2 &&
					[...document.querySelectorAll('#services .service')].every((row) => row.textContent.includes('Running normally'))`,
			'a healthy stack restart'
		);
		progress('stack restart passed');

		const reloaded = new Promise<void>((resolve, reject) => {
			window.webContents.once('did-finish-load', () => resolve());
			window.webContents.once('did-fail-load', (_event, code, description) => {
				reject(new Error(`Admin renderer failed to reload (${code}): ${description}`));
			});
		});
		window.webContents.reload();
		await reloaded;
		await waitForRenderer(
			window,
			`document.querySelector('#install-section')?.hidden === true &&
					document.querySelector('#app-shell')?.hidden === false &&
					document.querySelector('#assistant-port')?.value === ${JSON.stringify(String(assistantPort))} &&
				document.querySelector('#gateway-port')?.value === ${JSON.stringify(String(guardianPort))} &&
				(await import('./state.js')).state.currentConfig.assistant.timezone === 'Europe/London' &&
				document.querySelector('#discord-mappings')?.textContent.includes('123456789012345678')`,
			'persistent configuration after renderer reload'
		);
		progress('renderer reload preserved configuration');

		const guardianUrl = `http://127.0.0.1:${guardianPort}`;
		const health = await fetch(`${guardianUrl}/health`, { signal: AbortSignal.timeout(5_000) });
		assert(health.ok, `Guardian health returned HTTP ${health.status}.`);
		const initialize = {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-06-18',
				capabilities: {},
				clientInfo: { name: 'fhold-admin-e2e', version: '1' }
			}
		};
		const unauthorized = await guardianRequest(`${guardianUrl}/mcp`, initialize);
		assert(unauthorized.status === 401, `Unauthenticated MCP returned ${unauthorized.status}.`);
		const key = readFileSync(
			join(homeDir, 'state', 'credentials', 'e2e-reader', 'key'),
			'utf8'
		).trim();
		const authorized = await guardianRequest(`${guardianUrl}/mcp`, initialize, key);
		assert(
			authorized.status === 200,
			`Authenticated MCP initialize returned ${authorized.status}.`
		);
		const listed = await guardianRequest(
			`${guardianUrl}/mcp`,
			{ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
			key
		);
		assert(listed.status === 200, `Authenticated MCP tools/list returned ${listed.status}.`);
		const tools = toolNames(listed.payload);
		assert(
			tools.includes('fhold.workspace.read'),
			'The read policy did not expose workspace.read.'
		);
		assert(
			!tools.includes('fhold.session.delete'),
			'The read policy exposed full-only session.delete.'
		);
		progress('Guardian authentication and read-policy MCP catalog passed');
		let providerRuntime: Record<string, unknown> | undefined;
		if (provider) {
			const native = await testAssistantReadiness(homeDir);
			assert(native.ok, 'The installed default provider failed a real request after restart.');
			progress('native default response completed after restart');
			let response = await guardianRequest(
				`${guardianUrl}/mcp`,
				{
					jsonrpc: '2.0',
					id: 3,
					method: 'tools/call',
					params: {
						name: 'fhold.agent.run',
						arguments: {
							message: 'Reply with exactly FH_MCP_READY. Do not use any tools.',
							waitMs: 30_000
						}
					}
				},
				key,
				45_000
			);
			const output = (rpc: typeof response): Record<string, unknown> => {
				assert(rpc.status === 200 && !rpc.payload?.error, 'The live MCP request failed.');
				const result = rpc.payload?.result as Record<string, unknown> | undefined;
				assert(result && !result.isError, 'Guardian rejected the live MCP request.');
				return result.structuredContent as Record<string, unknown>;
			};
			let result = output(response);
			const deadline = Date.now() + 120_000;
			while (result.status === 'running' && Date.now() < deadline) {
				response = await guardianRequest(
					`${guardianUrl}/mcp`,
					{
						jsonrpc: '2.0',
						id: 4,
						method: 'tools/call',
						params: {
							name: 'fhold.job.get',
							arguments: { job: result.job, waitMs: 30_000 }
						}
					},
					key,
					45_000
				);
				result = output(response);
			}
			assert(
				result.status === 'completed' && String(result.text).includes('FH_MCP_READY'),
				'The installed agent did not complete a real MCP response after restart.'
			);
			providerRuntime = {
				nativeDefaultVerified: true,
				provider: native.provider,
				model: native.model,
				mcpAgentVerified: true
			};
			progress('installed default provider and live MCP agent response passed after restart');
		}

		const savedPreferences = await adminSnapshot();
		assert(
			dockerConfig(savedPreferences).assistant.timezone === 'Europe/London',
			'Agent preferences were not persisted after restart and renderer reload.'
		);
		const finalSnapshot = await adminSnapshot();
		assert(
			dockerConfig(finalSnapshot).gateway.enabled,
			'Guardian configuration was not persisted.'
		);
		assert(
			appConfig(finalSnapshot).portalMappings.discord?.users['123456789012345678']?.startsWith(
				'discord-user-'
			),
			'Discord credential mapping was not persisted.'
		);
		const originalConfig = readFileSync(join(homeDir, 'state', 'stack.json'), 'utf8');
		const managedWindowSize = window.getSize();
		await window.webContents.executeJavaScript(`(() => {
			window.confirm = () => true;
			document.querySelector('#provider-key').value = 'transient-key-must-not-survive';
			document.querySelector('#provider-endpoint-key').value = 'transient-credential-must-not-survive';
		})()`);
		await browseLocalInstances(window);
		await waitForRenderer(
			window,
			"!document.querySelector('#instance-welcome').hidden && document.body.dataset.busy!=='true'",
			'instance browsing from management'
		);
		assert(
			window.getSize().join('x') === managedWindowSize.join('x'),
			'Returning to welcome resized Admin.'
		);
		const recentScreenshot = await capture(window, outputDir, '06-recent-instances.png');
		await sizeViewport(window, 640, 640);
		await assertRenderedFloor(window, 'narrow recent-instance list');
		window.setSize(managedWindowSize[0], managedWindowSize[1]);
		await window.webContents.executeJavaScript(
			"document.querySelector('#begin-new-instance').click()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#install-section').hidden && document.body.dataset.busy!=='true'",
			'new setup from local chooser'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#install-advanced > summary').click();
			document.querySelector('#install-home').value = ${JSON.stringify(otherHome)};
		})()`);
		await waitForRenderer(
			window,
			`document.body.dataset.phase === 'not_installed' && document.querySelector('#install-home').value === ${JSON.stringify(otherHome)}`,
			'separate instance setup'
		);
		assert(
			window.getSize().join('x') === managedWindowSize.join('x'),
			'Opening another instance resized Admin.'
		);
		assert(
			await window.webContents.executeJavaScript(`(() => {
			return !document.querySelector('#provider-key').value && !document.querySelector('#provider-endpoint-key').value;
		})()`),
			'Transient keys survived the instance switch.'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#install-instance-name').value = ${JSON.stringify(projectName)};
			document.querySelector('#install-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy === 'false' && !document.querySelector('#install').disabled && !document.querySelector('#install-status').hidden && document.querySelector('#install-status').getAttribute('role') === 'alert' && document.querySelector('#install-status').textContent.includes('already in use')",
			'duplicate instance-name rejection',
			10_000,
			true
		);
		assert(!existsSync(join(otherHome, 'state')), 'A duplicate name materialized the second home.');
		assert(
			readFileSync(join(homeDir, 'state', 'stack.json'), 'utf8') === originalConfig,
			'A duplicate name changed the original instance.'
		);
		const secondProject = `${projectName}-other`;
		const previousSkeleton = process.env.FH_SKELETON_DIR;
		try {
			// Own disposable listeners prove automatic fallback on any test host.
			// Existing listeners are observed, never stopped or replaced.
			for (const port of [3810, 3830]) {
				const server = createServer();
				try {
					await new Promise<void>((resolve, reject) => {
						server.once('error', reject);
						server.listen(port, '127.0.0.1', resolve);
					});
					portBlockers.push(server);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
				}
			}
			const subnet = process.env.FH_ADMIN_E2E_SECOND_AGENT_SUBNET?.trim();
			if (subnet) {
				assert(
					/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(subnet),
					'Invalid test-only second-instance subnet.'
				);
				// Test-only seed: no daemon settings or operator overlays are changed.
				const source =
					previousSkeleton || join(requiredEnvironment('FH_REPO_ROOT'), 'packages', 'skeleton');
				const seed = join(outputDir, 'second-instance-skeleton');
				for (const path of [...MANAGED_FILES, ...SEEDED_FILES]) {
					mkdirSync(dirname(join(seed, path)), { recursive: true });
					copyFileSync(join(source, path), join(seed, path));
				}
				const custom = join(seed, 'config/stack/custom.compose.yml');
				writeFileSync(
					custom,
					`${readFileSync(custom, 'utf8')}\nnetworks:\n  agent_net:\n    ipam:\n      config:\n        - subnet: ${JSON.stringify(subnet)}\n`
				);
				process.env.FH_SKELETON_DIR = seed;
			}
			await window.webContents.executeJavaScript(`(() => {
				document.querySelector('#install-instance-name').value = ${JSON.stringify(secondProject)};
				document.querySelector('#install-instance-name').dispatchEvent(new Event('input', {bubbles:true}));
				document.querySelector('#install-home').value = ${JSON.stringify(otherHome)};
				document.querySelector('#install-advanced').open=false;
				document.querySelector('#install-form').requestSubmit();
			})()`);
			await waitForRenderer(
				window,
				"document.body.dataset.phase === 'setup_incomplete' && [...document.querySelectorAll('#services .service')].some(row => row.textContent.includes('Running normally'))",
				'second named instance startup'
			);
			const selected = JSON.parse(readFileSync(join(otherHome, 'state', 'stack.json'), 'utf8'));
			secondAssistantPort = selected.assistant.port;
			secondGuardianPort = selected.gateway.port;
			assert(
				secondAssistantPort !== 3810 && secondGuardianPort !== 3830,
				'Automatic setup reused occupied default ports.'
			);
			assert(
				new Set([assistantPort, guardianPort, secondAssistantPort, secondGuardianPort]).size === 4,
				'Automatic second-instance ports were not distinct from the running primary.'
			);
			assert(
				await window.webContents.executeJavaScript(
					"!document.querySelector('#install-advanced').open"
				),
				'Automatic second-instance setup required opening Advanced.'
			);
		} finally {
			await Promise.all(
				portBlockers
					.splice(0)
					.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
			);
			if (previousSkeleton === undefined) delete process.env.FH_SKELETON_DIR;
			else process.env.FH_SKELETON_DIR = previousSkeleton;
		}
		if (provider && providerKey) await connectProviderUi(window, provider, providerKey);
		else {
			markInstalled(otherHome);
			await window.webContents.executeJavaScript(
				"(async () => { await (await import('./snapshot.js')).refresh(); })()"
			);
			await waitForRenderer(
				window,
				"document.body.dataset.phase === 'ready' && !(await import('./state.js')).state.snapshotPromise && !document.querySelector('#primary-nav').hidden",
				'second management-only fixture'
			);
			await window.webContents.executeJavaScript(`(() => {
				const overview = document.querySelector('[data-view=overview]');
				if (!overview.getBoundingClientRect().height || overview.disabled) throw new Error('Second instance Overview navigation is not rendered and available.');
				overview.focus();
			})()`);
			window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
			window.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' });
			window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
			await waitForRenderer(
				window,
				"!document.querySelector('#view-overview').hidden",
				'second instance Overview through ordinary navigation',
				10_000
			);
		}
		const secondInstanceScreenshot = await capture(
			window,
			outputDir,
			'06b-second-instance-ready.png'
		);
		const firstContainer = `${projectName}-assistant-1`;
		const secondContainer = `${secondProject}-assistant-1`;
		for (const [container, hostname] of [
			[firstContainer, projectName],
			[secondContainer, secondProject]
		]) {
			const inspected = await runDocker(['inspect', '--format', '{{json .}}', container]);
			assert(inspected.ok, `Could not inspect named container ${container}.`);
			const actual = JSON.parse(inspected.stdout);
			assert(
				actual.Name === `/${container}` &&
					actual.Config.Hostname === hostname &&
					actual.State.Health.Status === 'healthy',
				`Container name, hostname or health did not match ${container}.`
			);
			const osHostname = await runDocker(['exec', container, 'cat', '/etc/hostname']);
			assert(
				osHostname.ok && osHostname.stdout.trim() === hostname,
				`The actual OS hostname did not match ${hostname}.`
			);
		}
		assert(
			window.getSize().join('x') === managedWindowSize.join('x'),
			'Creating another instance resized Admin.'
		);
		progress(
			'two named agents are healthy simultaneously with distinct ports and matching OS hostnames'
		);
		await window.webContents.executeJavaScript(
			"window.fholdAdmin.operation('apps.credentials.create', { username: 'other-instance-only', policy: 'read' })"
		);
		assert(
			readFileSync(join(homeDir, 'state', 'stack.json'), 'utf8') === originalConfig,
			'A second-instance operation changed the first instance.'
		);
		assert(
			readFileSync(join(otherHome, 'state', 'stack.json'), 'utf8').includes('other-instance-only'),
			'The credential was not written to the selected instance.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"window.fholdAdmin.operation('agent.oauthFinish',{provider:'openai',method:0}).then(() => false, () => true)"
			),
			'A stale sign-in step was accepted after switching.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=connections]').click()"
		);
		await openControlDisclosures(window, '#assistant-bind');
		assert(
			await window.webContents.executeJavaScript(`(() => {
			window.confirm = () => false;
			document.querySelector('#assistant-bind').value = '192.0.2.77';
			document.querySelector('#assistant-bind').dispatchEvent(new Event('input', {bubbles:true}));
			return document.querySelector('#assistant-bind').value === '192.0.2.77';
		})()`),
			'The connection draft was not entered.'
		);
		await browseLocalInstances(window);
		await window.webContents.executeJavaScript(
			`[...document.querySelectorAll('#recent-instances .instance-choice')].find(button => button.dataset.instanceKey === ${JSON.stringify(homeDir)}).click()`
		);
		assert(
			(await adminSnapshot()).docker?.homeDir === otherHome,
			'Cancelled picker switch changed the actual managed home.'
		);
		await window.webContents.executeJavaScript("document.querySelector('#library-back').click()");
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#assistant-bind').checkVisibility() && document.querySelector('#assistant-bind').value === '192.0.2.77'"
			),
			'Cancelling an instance switch lost the visible connection draft.'
		);
		const instancePickerScreenshot = await capture(
			window,
			outputDir,
			'06c-recent-instance-picker.png'
		);
		await browseLocalInstances(window);
		await window.webContents.executeJavaScript(`(() => {
			window.confirm = () => true;
			const card = [...document.querySelectorAll('#recent-instances .instance-choice')].find(button => button.dataset.instanceKey === ${JSON.stringify(homeDir)});
			if (card?.querySelector('.instance-name')?.textContent !== ${JSON.stringify(projectName)})
				throw new Error('Instance card lost the saved name.');
			card.click();
		})()`);
		await waitForRenderer(
			window,
			`document.body.dataset.phase === 'ready' && document.querySelector('#home').textContent === ${JSON.stringify(homeDir)}`,
			'returning to the original instance'
		);
		assert(
			services(await adminSnapshot()).every((service) => service.state === 'running'),
			'Switching stopped the original stack.'
		);
		assert(process.env.FH_HOME === homeDir, 'Instance selection mutated the global FH_HOME.');
		assert(
			window.getSize().join('x') === managedWindowSize.join('x'),
			'Returning to the original instance resized Admin.'
		);
		progress('two-instance isolation, renderer key reset and stale sign-in rejection verified');
		// Exercise the actual managed recovery path, not a separately wired container.
		const checkpointDirectory = join(outputDir, 'runtime-checkpoints');
		const beforeRecoverySave = await containerId();
		const recoveryWindowSize = window.getSize().join('x');
		const recoveryViewport = await window.webContents.executeJavaScript(
			'({width:innerWidth,height:innerHeight})'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-view=system]').click();
			document.querySelector('[data-detail-target=backup-recovery]').click(); document.querySelector('[data-backup-target=runtime-recovery]').click();
			document.querySelector('#runtime-recovery').scrollIntoView({block:'start'});
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && !document.querySelector('#runtime-recovery-enabled').disabled",
			'initial recovery observation before editing'
		);
		await assertRenderedFloor(window, 'portable versus runtime recovery');
		const runtimeRecoveryOffScreenshot = await capture(
			window,
			outputDir,
			'07-runtime-recovery-off.png'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#runtime-recovery-enabled').checked = true;
			document.querySelector('#runtime-recovery-enabled').dispatchEvent(new Event('change', {bubbles:true}));
		})()`);
		await openControlDisclosures(window, '#runtime-recovery-paths');
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#runtime-recovery-directory').value = ${JSON.stringify(checkpointDirectory)};
			document.querySelector('#runtime-recovery-paths').value = '/tmp/fhold-custom-client';
			document.querySelector('#runtime-recovery-sqlite').value = '/tmp/fhold-custom-client/state.sqlite';
			document.querySelector('#runtime-recovery-interval-unit').value = '1';
			document.querySelector('#runtime-recovery-max-unsaved-unit').value = '1';
			document.querySelector('#runtime-recovery-interval').value = '2';
			document.querySelector('#runtime-recovery-max-unsaved').value = '120';
			document.querySelector('#runtime-recovery-directory').dispatchEvent(new Event('input', {bubbles:true}));
			document.querySelector('#runtime-recovery-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#runtime-recovery-form [data-action-status]')?.textContent.startsWith('Checkpoint settings saved.') && !document.querySelector('#runtime-pending-note').hidden",
			'saved recovery settings without initializing or restarting'
		);
		assert(
			(await containerId()) === beforeRecoverySave,
			'Saving recovery restarted the Assistant.'
		);
		assert(
			!existsSync(join(checkpointDirectory, 'descriptor.json')),
			'Saving settings initialized the namespace.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#initialize-recovery').disabled && document.querySelector('#restore-runtime-recovery').disabled"
			),
			'Offline actions were enabled with live writers.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"window.fholdAdmin.operation('data.recovery.initialize',undefined,{confirmed:true}).then(() => false, error => error.message.includes('Stop this instance'))"
			),
			'Backend initialized with live writers.'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		await window.webContents.executeJavaScript("document.querySelector('#stop-stack').click()");
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#notice-message').textContent === 'completed: stop' && !document.querySelector('#initialize-recovery').disabled",
			'confirmed stop enables offline recovery operations'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click()"
		);
		await openControlDisclosures(window, '#initialize-recovery');
		confirmations.push(0);
		const promptsBeforeInitCancellation = prompts.length;
		await window.webContents.executeJavaScript(
			"document.querySelector('#initialize-recovery').click()"
		);
		await waitForPrompt(promptsBeforeInitCancellation + 1);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true'",
			'cancelled recovery remains idle'
		);
		assert(
			!existsSync(join(checkpointDirectory, 'descriptor.json')),
			'Cancelling initialized the namespace.'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#initialize-recovery').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#notice-message').textContent.startsWith('New destination initialized.')",
			'explicit initialization of an unused destination'
		);
		assert(
			existsSync(join(checkpointDirectory, 'descriptor.json')),
			'Native namespace was not initialized.'
		);
		const initializedDescriptor = readFileSync(join(checkpointDirectory, 'descriptor.json'));
		assert(
			await window.webContents.executeJavaScript(
				"window.fholdAdmin.operation('data.recovery.initialize',undefined,{confirmed:true}).then(() => false, () => true)"
			),
			'Native initialization accepted an existing namespace.'
		);
		assert(
			readFileSync(join(checkpointDirectory, 'descriptor.json')).equals(initializedDescriptor),
			'Refused reinitialization modified checkpoint authority.'
		);
		const operatorContainers = await runDocker([
			'ps',
			'-a',
			'--filter',
			`label=com.docker.compose.project=${projectName}`,
			'--format',
			'{{.Names}}'
		]);
		assert(
			operatorContainers.ok && !operatorContainers.stdout.includes('-recovery-'),
			'A failed operator run left its container behind.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#inspect-recovery').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#runtime-recovery-details').value.startsWith('{')",
			'read-only image coverage inspection'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		await window.webContents.executeJavaScript("document.querySelector('#start-stack').click()");
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('.runtime-panel [data-action-status]')?.textContent.startsWith('completed:') && document.querySelector('#runtime-pending-note').hidden",
			'starting initialized recovery with saved settings'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click()"
		);
		await openControlDisclosures(window, '#inspect-recovery');
		const customState = await runDocker([
			'exec',
			`${projectName}-assistant-1`,
			'bun',
			'--no-env-file',
			'-e',
			`const fs=require('node:fs');const {Database}=require('bun:sqlite');fs.mkdirSync('/tmp/fhold-custom-client',{recursive:true});fs.writeFileSync('/tmp/fhold-custom-client/settings.json','preserved operator settings');const db=new Database('/tmp/fhold-custom-client/state.sqlite');db.exec("PRAGMA journal_mode=WAL;CREATE TABLE state(value TEXT);INSERT INTO state VALUES('preserved SQLite data')");db.close();`
		]);
		assert(customState.ok, 'Could not create synthetic custom state using native SQLite.');
		const publishedBefore = Date.now();
		await window.webContents.executeJavaScript(`(async () => {
			const deadline = Date.now() + 90000;
			while (Date.now() < deadline) {
				document.querySelector('#inspect-recovery').click();
				await new Promise(resolve => setTimeout(resolve, 1500));
				if (document.body.dataset.busy === 'true') continue;
				const status = await window.fholdAdmin.operation('data.recovery.status');
				if (status.healthy === true && status.lastPublishedAt >= ${publishedBefore}) return;
			}
			throw new Error('No fresh accepted checkpoint of the custom state.');
		})()`);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#runtime-recovery-status').textContent.startsWith('Last successful backup:')"
			),
			'Admin did not display actual accepted publication.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-detail-target=backup-recovery]').click(); document.querySelector('[data-backup-target=runtime-recovery]').click(); document.querySelector('#runtime-recovery-enabled').focus()"
		);
		await assertRenderedFloor(window, 'running runtime recovery');
		assert(
			await window.webContents.executeJavaScript(
				"!document.querySelector('#runtime-recovery').hidden && document.querySelector('#runtime-recovery-storage').getBoundingClientRect().height > 0"
			),
			'Runtime recovery controls were not visible for their rendered audit.'
		);
		const runtimeRecoveryReadyScreenshot = await capture(
			window,
			outputDir,
			'07b-runtime-recovery-ready.png',
			true
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-detail-target=recovery-coverage]').click(); document.querySelector('#runtime-recovery-sqlite').focus()"
		);
		await assertRenderedFloor(window, 'additional runtime paths and SQLite coverage');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#recovery-coverage').checkVisibility() && document.querySelector('#runtime-recovery-sqlite').getBoundingClientRect().height > 0"
			),
			'Additional SQLite controls were not visible for their rendered audit.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"Number(document.querySelector('#runtime-recovery-interval').value) * Number(document.querySelector('#runtime-recovery-interval-unit').value) === 2 && Number(document.querySelector('#runtime-recovery-max-unsaved').value) * Number(document.querySelector('#runtime-recovery-max-unsaved-unit').value) === 120"
			),
			'Keyboard traversal changed saved recovery timing fields.'
		);
		const runtimeRecoveryAdvancedScreenshot = await capture(
			window,
			outputDir,
			'07c-runtime-recovery-advanced.png',
			true
		);
		await sizeViewport(window, 640, 640, 2);
		await assertRenderedFloor(window, 'runtime recovery at minimum size and 200% zoom');
		const narrowRecoveryFields = await window.webContents.executeJavaScript(`(async () => {
			const {state} = await import('./state.js');
			const config = state.currentSnapshot.docker?.config;
			if (!config) throw new Error('The selected fixture has no managed recovery configuration.');
			return {
			interval: Number(document.querySelector('#runtime-recovery-interval').value) * Number(document.querySelector('#runtime-recovery-interval-unit').value),
			maxUnsaved: Number(document.querySelector('#runtime-recovery-max-unsaved').value) * Number(document.querySelector('#runtime-recovery-max-unsaved-unit').value),
			focus: document.activeElement?.id,
			savedInterval: config.recovery.intervalSeconds,
			savedMaxUnsaved: config.recovery.maxUnsavedSeconds,
			dirty: [...state.dirtyForms]
			};
		})()`);
		assert(
			narrowRecoveryFields.interval === 2 && narrowRecoveryFields.maxUnsaved === 120,
			`Recovery timing fields changed during narrow keyboard traversal: ${JSON.stringify(narrowRecoveryFields)}.`
		);
		const runtimeRecoveryNarrowScreenshot = await capture(
			window,
			outputDir,
			'07d-runtime-recovery-reflow.png',
			true
		);
		await sizeViewport(window, recoveryViewport.width, recoveryViewport.height);
		await window.webContents.executeJavaScript(
			"document.querySelector('#recovery-coverage > .detail-back').click()"
		);
		const priorContainer = await containerId();
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		await window.webContents.executeJavaScript("document.querySelector('#stop-stack').click()");
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#notice-message').textContent === 'completed: stop'",
			'final managed checkpoint and stopped writers'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click()"
		);
		await openControlDisclosures(window, '#restore-runtime-recovery');
		confirmations.push(0);
		const promptsBeforeRestoreCancellation = prompts.length;
		await window.webContents.executeJavaScript(
			"document.querySelector('#restore-runtime-recovery').click()"
		);
		await waitForPrompt(promptsBeforeRestoreCancellation + 1);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true'",
			'cancelled offline restore'
		);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#restore-runtime-recovery').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#notice-message').textContent.startsWith('Recovery validated.')",
			'native offline restore leaves writers stopped'
		);
		assert(services(await adminSnapshot()).length === 0, 'Offline validation started a service.');
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click()"
		);
		await window.webContents.executeJavaScript("document.querySelector('#start-stack').click()");
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && document.querySelector('#notice-message').textContent === 'completed: start'",
			'transparent same-instance recovery after container removal'
		);
		assert((await containerId()) !== priorContainer, 'Recovery reused the old container.');
		const restoredCustomState = await runDocker([
			'exec',
			`${projectName}-assistant-1`,
			'bun',
			'--no-env-file',
			'-e',
			`const fs=require('node:fs');const {Database}=require('bun:sqlite');if(fs.readFileSync('/tmp/fhold-custom-client/settings.json','utf8')!=='preserved operator settings')throw Error('settings lost');const db=new Database('/tmp/fhold-custom-client/state.sqlite',{readonly:true});if(db.query('PRAGMA integrity_check').get().integrity_check!=='ok'||db.query('SELECT value FROM state').get().value!=='preserved SQLite data')throw Error('database lost');console.log('custom state restored');db.close();`
		]);
		assert(
			restoredCustomState.ok && restoredCustomState.stdout.includes('custom state restored'),
			'Custom files/SQLite did not survive fresh containers.'
		);
		assert(
			window.getSize().join('x') === recoveryWindowSize,
			'Recovery controls resized the Admin window.'
		);
		progress(
			'real managed recovery: deferred save, stop/cancel/init/inspect/start/checkpoint/offline restore and cold custom-file/SQLite resume passed'
		);

		// Exercise full import/export through the real renderer and IPC. Only
		// human dialog choices are simulated, never Docker or native databases.
		const instanceAuth = Buffer.from(
			`opencode:${readFileSync(join(homeDir, 'state/secrets/fhold_opencode_password'), 'utf8').trim()}`
		).toString('base64');
		const nativeSession = await fetch(`http://127.0.0.1:${assistantPort}/api/session`, {
			method: 'POST',
			headers: { authorization: `Basic ${instanceAuth}`, 'content-type': 'application/json' },
			body: JSON.stringify({
				title: 'Full-instance preservation check',
				location: { directory: '/work' }
			}),
			signal: AbortSignal.timeout(10_000)
		});
		assert(nativeSession.ok, `Native preservation session returned HTTP ${nativeSession.status}.`);
		const { data: savedSession } = (await nativeSession.json()) as {
			data: { id: string; title: string };
		};
		assert(typeof savedSession?.id === 'string', 'Native session creation omitted its session ID.');
		const fullExport = join(outputDir, 'full-instance-export');
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('[data-view=system]').click();
			document.querySelector('[data-detail-target=backup-recovery]').click(); document.querySelector('[data-section-target=import-export]').click();
			document.querySelector('#backup-scope').value='instance';
			document.querySelector('#backup-scope').dispatchEvent(new Event('change'));
			document.querySelector('#backup-destination').value=${JSON.stringify(fullExport)};
		})()`);
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#backup-form').requestSubmit()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelector('#notice-message').textContent.includes('all containers stopped')",
			'full export rejects live writers',
			30_000,
			true
		);
		assert(!existsSync(fullExport), 'Live export wrote a destination.');
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click(); document.querySelector('#stop-stack').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelectorAll('#services .service').length===0",
			'stopped source before full export'
		);
		const sourceIntent = readFileSync(join(homeDir, 'state/stack.json'));
		const sourceKey = readFileSync(join(homeDir, 'state/secrets/fhold_opencode_password'));
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=system]').click(); document.querySelector('[data-detail-target=backup-recovery]').click(); document.querySelector('[data-section-target=import-export]').click()"
		);
		confirmations.push(0);
		const cancelledExportPrompt = prompts.length + 1;
		await window.webContents.executeJavaScript(
			"document.querySelector('#backup-form').requestSubmit()"
		);
		await waitForPrompt(cancelledExportPrompt);
		await waitForRenderer(
			window,
			"document.body.dataset.busy !== 'true' && !document.querySelector('#export-backup').disabled && document.querySelector('#backup-scope').value === 'instance'",
			'cancelled full export leaves the ordinary export action available',
			10_000
		);
		assert(!existsSync(fullExport), 'Cancelled full export wrote a destination.');
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#backup-form').requestSubmit()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelector('#backup-summary').textContent.includes('full-instance items exported')",
			'full stopped export'
		);
		assert(
			JSON.parse(readFileSync(join(fullExport, 'fhold-backup.json'), 'utf8')).scope === 'instance',
			'Full export did not publish its manifest.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#backup-form').scrollIntoView({block:'start'})"
		);
		const fullExportScreenshot = await capture(
			window,
			outputDir,
			'08-full-instance-export.png',
			true
		);
		await browseLocalInstances(window);
		await waitForRenderer(
			window,
			"!document.querySelector('#instance-welcome').hidden && document.body.dataset.busy!=='true' && document.querySelector('#begin-instance-import').checkVisibility() && !document.querySelector('#begin-instance-import').disabled",
			'local chooser ready to import'
		);
		await window.webContents.executeJavaScript(
			"window.confirm = () => true; document.querySelector('#begin-instance-import').click()"
		);
		await waitForRenderer(
			window,
			"!document.querySelector('#instance-import-section').hidden && document.body.dataset.busy!=='true'",
			'import from local chooser'
		);
		await window.webContents.executeJavaScript(`(() => {
			document.querySelector('#instance-restore-source').value=${JSON.stringify(fullExport)};
			document.querySelector('#instance-restore-home').value=${JSON.stringify(fullRestoredHome)};
			document.querySelector('#instance-restore-source').dispatchEvent(new Event('input'));
			document.querySelector('#instance-restore-form').requestSubmit();
		})()`);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && !document.querySelector('#apply-instance-restore').disabled",
			'full import preview'
		);
		assert(!existsSync(fullRestoredHome), 'Full import preview seeded the target.');
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#install-section').hidden && !document.querySelector('#instance-import-section').hidden"
			),
			'Fresh installation remained available while full import was selected.'
		);
		await window.webContents.executeJavaScript(
			"document.querySelector('#instance-restore-back').focus()"
		);
		window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
		window.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' });
		window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
		await waitForRenderer(
			window,
			`document.activeElement?.id === 'instance-restore-source' &&
			document.querySelector('#instance-import-review').hidden && document.querySelector('#apply-instance-restore').disabled &&
			document.querySelector('#instance-restore-source').value === ${JSON.stringify(fullExport)} &&
			document.querySelector('#instance-restore-home').value === ${JSON.stringify(fullRestoredHome)}`,
			'import Back preserves choices and invalidates the preview'
		);
		assert(!existsSync(fullRestoredHome), 'Import Back wrote the destination.');
		window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
		window.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' });
		window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && !document.querySelector('#instance-import-review').hidden && !document.querySelector('#apply-instance-restore').disabled",
			'Enter previews import without applying it'
		);
		assert(!existsSync(fullRestoredHome), 'Enter applied import instead of previewing it.');
		await window.webContents.executeJavaScript(
			"document.querySelector('#instance-import-review').scrollIntoView({block:'start'})"
		);
		const fullImportScreenshot = await capture(
			window,
			outputDir,
			'08a-full-instance-import.png',
			true
		);
		confirmations.push(0);
		const cancelledImportPrompt = prompts.length + 1;
		await window.webContents.executeJavaScript(
			"document.querySelector('#apply-instance-restore').click()"
		);
		await waitForPrompt(cancelledImportPrompt);
		await waitForRenderer(
			window,
			"document.body.dataset.busy === 'false' && !document.querySelector('#instance-import-section').hidden && !document.querySelector('#instance-import-review').hidden && !document.querySelector('#apply-instance-restore').disabled",
			'cancelled full import preserves the review and re-enables its visible action',
			10_000
		);
		assert(!existsSync(fullRestoredHome), 'Cancelled full import changed its destination.');
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('#apply-instance-restore').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.phase==='ready' && document.body.dataset.busy!=='true'",
			'full import preserves the completed instance, without setup or startup'
		);
		assert(
			readFileSync(join(fullRestoredHome, 'state/stack.json')).equals(sourceIntent),
			'Full import changed instance intent.'
		);
		assert(
			readFileSync(join(fullRestoredHome, 'state/secrets/fhold_opencode_password')).equals(
				sourceKey
			),
			'Full import replaced the native account key.'
		);
		assert(services(await adminSnapshot()).length === 0, 'Full import started a service.');
		confirmations.push(1);
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click(); document.querySelector('#start-stack').click()"
		);
		await waitForRenderer(
			window,
			"document.body.dataset.busy!=='true' && document.querySelector('#notice-message').textContent === 'completed: start'",
			'explicit start of the restored instance'
		);
		const restoredSession = await fetch(
			`http://127.0.0.1:${assistantPort}/api/session/${savedSession.id}`,
			{ headers: { authorization: `Basic ${instanceAuth}` }, signal: AbortSignal.timeout(10_000) }
		);
		assert(
			restoredSession.ok &&
				((await restoredSession.json()) as { data: { title: string } }).data.title ===
					savedSession.title,
			'Native session was not visible after full import/start.'
		);
		assert(
			window.getSize().join('x') === recoveryWindowSize,
			'Full import/export resized the Admin window.'
		);
		progress(
			'full stopped instance: live-writer refusal, cancel/confirm, export, empty-folder preview/import, unchanged keys/intent and native session after explicit startup passed'
		);
		assert(confirmations.length === 0, 'An expected interruption prompt was not shown.');
		succeeded = true;
		return {
			ok: true,
			homeDir,
			projectName,
			assistantPort,
			guardianPort,
			...(ingressSubnet ? { testIngressSubnet: ingressSubnet } : {}),
			...(assistantImageTag
				? { localAssistantImage: `fhold/fhold-assistant:${assistantImageTag}` }
				: {}),
			services: finalSnapshot.services,
			providersDiscovered: providerCatalog.length,
			providerReadiness: readiness,
			...(providerRuntime ? { providerRuntime } : {}),
			visibleSetupJourneyComplete: Boolean(provider && providerKey),
			managementUiFixtureUsed: !provider,
			startupRecoveryVerified: true,
			welcomeVerified: {
				separateSetupOpenImportChoices: true,
				singleEditableName: true,
				cancelAndKeyboardFocus: true,
				optionalFolderLocation: true,
				emptyExistingFolderRefused: true,
				narrowAndZoom: true,
				zoomActionsReachable: true
			},
			restorePreservationVerified: true,
			fullInstanceVerified: {
				liveWriterRefused: true,
				cancelledOperationsPreserved: true,
				backPreservesChoicesAndInvalidatesPreview: true,
				enterPreviewsOnly: true,
				previewReadOnly: true,
				containersStayStopped: true,
				identityAndKeysPreserved: true,
				nativeSessionResumed: true,
				home: fullRestoredHome
			},
			sidebarVerified: {
				recentInstancePicker: true,
				footerRemoved: true,
				identityAndRuntimeOnOverview: true,
				automaticStatusRecovery: true,
				unavailableStatusFixture: true,
				longNameFixture: true,
				labeledActions: true,
				narrowAndZoom: true,
				windowSizeStable: true
			},
			instanceWelcomeVerified: {
				defaultOneClick: true,
				folderSelectionAndCancellation: true,
				invalidFolderPreserved: true,
				recentFoldersPersisted: true,
				switchReloadsRenderer: true,
				twoInstanceIsolation: true,
				transientKeysCleared: true,
				staleSignInRejected: true,
				windowSizeStable: true
			},
			newInstanceVerified: {
				folderPickerCancellation: true,
				populatedFolderPreserved: true,
				typedFolder: true,
				duplicateNameRejectedBeforeInstall: true,
				twoRunningNamedAgents: true,
				osHostnamesVerified: true,
				automaticPortFallbackWithoutAdvanced: true,
				secondProviderVerified: Boolean(provider && providerKey),
				secondHome: otherHome,
				secondProject,
				secondAssistantPort,
				secondGuardianPort
			},
			nativeRemoteSetup: {
				dialogVerified: true,
				explicitTrust: true,
				sandboxChoices: ['workspace-write', 'read-only', 'danger-full-access'],
				subscriptionLoginVerified: false
			},
			codexRecall: {
				nativePluginRegistration: true,
				explicitHookApproval: true,
				restartPersistence: true,
				noRemoteStartup: true
			},
			restartConfirmation: {
				prompts,
				deferredSave: true,
				pendingAfterReopen: true,
				realContainerRecreated: true,
				runtimeSettingsVerified: true,
				windowSizePreserved: true
			},
			runtimeRecoveryVerified: {
				savedWithoutRestart: true,
				noAutomaticInitialization: true,
				liveWriterRefused: true,
				cancelVerified: true,
				readOnlyInspect: true,
				acceptedPublication: true,
				stoppedRestore: true,
				coldContainerCustomFilesAndSqlite: true,
				windowSizeStable: true
			},
			agentPreferencesVerified: {
				timezone: 'Europe/London'
			},
			connectionRecipesVerified: ['opencode', 'claude', 'mcp'],
			appSettingsVerified: {
				explicitConnectionCreation: true,
				privateKeyCopyViaIpc: true,
				anotherAppDraftPreservedWithoutSaving: true,
				restartPostponedWithoutContainerChange: true,
				cancelledFullAccessPreserved: true
			},
			networkDetailsVerified: {
				mcpApiLabels: true,
				fullMcpAndHealthUrls: true,
				openCodeKeyboardAndClick: true,
				standardBrowserLink: true,
				rendererNavigationPrevented: true
			},
			credential: { username: 'e2e-reader', policy: 'read' },
			portalMapping: { portal: 'discord', user: '123456789012345678' },
			visualAudits,
			guardian: {
				healthStatus: health.status,
				unauthenticatedStatus: unauthorized.status,
				authenticatedInitializeStatus: authorized.status,
				toolsListStatus: listed.status,
				toolCount: tools.length
			},
			screenshots: [
				...sidebarScreenshots,
				fullExportScreenshot,
				fullImportScreenshot,
				welcomeScreenshot,
				narrowWelcomeScreenshot,
				newInstanceScreenshot,
				zoomWelcomeScreenshot,
				zoomNamingScreenshot,
				zoomFolderScreenshot,
				zoomFolderActionsScreenshot,
				secondInstanceScreenshot,
				recentScreenshot,
				instancePickerScreenshot,
				initialScreenshot,
				advancedPortsScreenshot,
				assistantScreenshot,
				recoveryScreenshot,
				reflowScreenshot,
				providerPickerScreenshot,
				nativeRemoteScreenshot,
				recallScreenshot,
				overviewScreenshot,
				connectionsScreenshot,
				backupScreenshot,
				systemScreenshot,
				agentSettingsScreenshot,
				pendingRestartScreenshot,
				chatAppsScreenshot,
				narrowConsentScreenshot,
				narrowConsentActionsScreenshot,
				narrowIsolationScreenshot,
				restoreScreenshot,
				troubleshootingScreenshot,
				claudeScreenshot,
				mcpScreenshot,
				narrowMcpScreenshot,
				...(readyScreenshot ? [readyScreenshot] : []),
				guardianScreenshot,
				narrowAccessScreenshot,
				keyboardScreenshot,
				runtimeRecoveryOffScreenshot,
				runtimeRecoveryReadyScreenshot,
				runtimeRecoveryAdvancedScreenshot,
				runtimeRecoveryNarrowScreenshot
			],
			keptRunning: keepRunning,
			homeRetained: process.env.FH_ADMIN_E2E_KEEP_HOME === 'true'
		};
	} finally {
		dialog.showMessageBox = originalMessageBox;
		await Promise.all(
			portBlockers
				.splice(0)
				.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
		);
		if (existsSync(join(otherHome, 'system', 'stack', 'stack.compose.yml'))) {
			await deactivateComposeCommand(createFholdState(otherHome));
		}
		if (existsSync(join(fullRestoredHome, 'system/stack/stack.compose.yml'))) {
			await deactivateComposeCommand(createFholdState(fullRestoredHome));
		}
		if (!keepRunning || !succeeded) {
			try {
				await deactivateComposeCommand(createFholdState(homeDir));
			} catch {
				// The runner performs a targeted Compose cleanup if setup failed early.
			}
		}
		window.destroy();
	}
}

async function verifyReopenedLaunch(): Promise<Record<string, unknown>> {
	const outputDir = requiredEnvironment('FH_ADMIN_E2E_OUTPUT');
	process.env.XDG_CONFIG_HOME = join(outputDir, 'host-config');
	const prior = JSON.parse(readFileSync(join(outputDir, 'report.json'), 'utf8'));
	const expectedHome = prior.fullInstanceVerified?.home;
	assert(
		typeof expectedHome === 'string' && existsSync(expectedHome),
		'The completed walkthrough did not retain its restored instance.'
	);
	const preferencesPath = join(outputDir, 'host-config', 'fhold', 'hosting.json');
	const preferences = readFileSync(preferencesPath, 'utf8');
	const intent = readFileSync(join(expectedHome, 'state', 'stack.json'), 'utf8');
	app.setName('fhold Admin E2E');
	app.setPath('userData', join(outputDir, 'electron-profile'));
	await waitForAppReady();
	registerAdminIpc();
	const window = createAdminWindow();
	const size = window.getSize().join('x');
	try {
		await waitForLoad(window);
		await waitForRenderer(
			window,
			"document.body.dataset.phase === 'welcome' && !document.querySelector('#instance-welcome').hidden",
			'cross-host library on a new app launch'
		);
		assert(
			await window.webContents.executeJavaScript(
				'(async () => !(await window.fholdAdmin.welcome()).selectedInstance)()'
			),
			'Launch implicitly selected an instance.'
		);
		assert(
			readFileSync(preferencesPath, 'utf8') === preferences,
			'Library startup rewrote preferences.'
		);
		await waitForRenderer(
			window,
			`[...document.querySelectorAll('#recent-instances button')].some(button => button.dataset.homeDir === ${JSON.stringify(expectedHome)} && !button.disabled)`,
			'saved instance card'
		);
		await window.webContents.executeJavaScript(
			`[...document.querySelectorAll('#recent-instances button')].find(button => button.dataset.homeDir === ${JSON.stringify(expectedHome)}).click()`
		);
		await waitForRenderer(
			window,
			"document.body.dataset.phase === 'ready' && !document.querySelector('#app-shell').hidden",
			'explicit instance opening from the library'
		);
		assert(
			await window.webContents.executeJavaScript(
				`document.querySelector('#instance-picker').tagName === 'BUTTON' && document.querySelector('#home').textContent === ${JSON.stringify(expectedHome)}`
			),
			'Explicit Open did not select the requested instance.'
		);
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#instance-welcome').hidden && !document.querySelector('.sidebar .brand-subtitle')"
			),
			'Reopened instance showed Welcome or the removed sidebar subtitle.'
		);
		assert(
			window.getTitle() === 'fhold Admin',
			'Native window title still contains the old subtitle.'
		);
		assert(
			services(await adminSnapshot()).length === 0,
			'Opening the instance started a container.'
		);
		const reopened = await capture(window, outputDir, '09-reopened-instance.png');
		await browseLocalInstances(window);
		await waitForRenderer(
			window,
			"!document.querySelector('#instance-welcome').hidden && document.body.dataset.busy!=='true'",
			'browse other instances after explicit opening'
		);
		assert(
			await window.webContents.executeJavaScript(
				'(async () => !!(await window.fholdAdmin.welcome()).selectedInstance)()'
			),
			'Browsing cleared the current instance before an explicit Open.'
		);
		await window.webContents.executeJavaScript("document.querySelector('#library-back').click()");
		assert(
			await window.webContents.executeJavaScript(
				"document.querySelector('#instance-welcome').hidden && !document.querySelector('#app-shell').hidden"
			),
			'Back did not return to the selected instance.'
		);
		window.webContents.reload();
		await waitForLoad(window);
		await waitForRenderer(
			window,
			"document.body.dataset.phase === 'ready'",
			'selected instance survives a cancelled browse and renderer reload'
		);
		assert(window.getSize().join('x') === size, 'Reopening or switching resized the window.');
		assert(
			readFileSync(preferencesPath, 'utf8') === preferences,
			'Library browsing rewrote recent-instance preferences.'
		);
		assert(
			readFileSync(join(expectedHome, 'state', 'stack.json'), 'utf8') === intent,
			'Library browsing changed instance intent.'
		);
		const welcome = await capture(window, outputDir, '09a-manual-instance-selection.png');
		progress(
			'new process opened the library; explicit selection and browsing/Back preserved drafts across renderer reload without resizing or container startup'
		);
		return {
			ok: true,
			instanceLaunchVerified: {
				libraryOnEveryLaunch: true,
				explicitOpenOnly: true,
				noHomeOrPreferenceWrites: true,
				noContainerStartup: true,
				subtitleRemoved: true,
				windowSizeStable: true
			},
			screenshots: [reopened, welcome],
			visualAudits
		};
	} finally {
		window.destroy();
	}
}

// Focused real renderer/IPC/browser test against an explicitly supplied disposable
// running home. It changes no stack settings and never starts/stops containers.
async function verifyKnowledgeLaunch(): Promise<Record<string, unknown>> {
	const homeDir = requiredEnvironment('FH_HOME');
	const persistentWeb = process.env.FH_ADMIN_E2E_PERSISTENT_WEB === '1';
	const outputDir = requiredEnvironment('FH_ADMIN_E2E_OUTPUT');
	mkdirSync(outputDir, { recursive: true });
	app.setPath('userData', join(outputDir, 'knowledge-electron-profile'));
	process.env.XDG_CONFIG_HOME = join(outputDir, 'knowledge-host-config');
	await waitForAppReady();
	configureSshHelperDirectory(join(import.meta.dirname, '../../cli/embedded'));
	registerAdminIpc();
	const window = createAdminWindow({ show: true });
	const originalPicker = dialog.showOpenDialog;
	const originalOpen = shell.openExternal;
	const openedUrls: string[] = [];
	try {
		progress('knowledge: waiting for Admin welcome');
		await waitForLoad(window);
		progress('knowledge: Admin document loaded');
		await waitForRenderer(window, "document.body.dataset.phase === 'welcome'", 'welcome', 15_000);
		// Replace only the human folder selection. Remote mode uses the same
		// native connection/instance IPC as the host picker, never a fake tunnel.
		const sshHost = process.env.FH_ADMIN_E2E_SSH_HOST?.trim();
		if (sshHost) {
			const connection = {
				kind: 'ssh-docker',
				id: 'knowledge-e2e',
				label: 'Disposable SSH test',
				host: sshHost,
				roots: [dirname(homeDir)]
			};
			const target = {
				kind: 'hosted',
				ref: { kind: 'ssh-docker', connectionId: 'knowledge-e2e', remoteHome: homeDir }
			};
			await window.webContents.executeJavaScript(`(async () => {
				await window.fholdAdmin.hostingSaveConnection(${JSON.stringify(connection)});
				await window.fholdAdmin.openInstance(${JSON.stringify(target)});
			})()`);
			await window.webContents.reload();
		} else {
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [homeDir] });
			await waitForRenderer(
				window,
				"!document.querySelector('#choose-instance').hidden && document.body.dataset.busy !== 'true'",
				'folder picker'
			);
			await window.webContents.executeJavaScript(
				"document.querySelector('#choose-instance').click()"
			);
		}
		await waitForRenderer(
			window,
			`(() => {
				if (document.body.dataset.phase === 'setup_incomplete' && document.body.dataset.busy !== 'true')
					throw new Error('Knowledge verification requires a disposable instance with completed setup; use the full Admin walkthrough to prepare it.');
				return document.body.dataset.phase === 'ready' && document.body.dataset.busy !== 'true';
			})()`,
			'running instance'
		);
		progress('knowledge: connected to disposable instance');
		shell.openExternal = async (url) => {
			openedUrls.push(url);
		};
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=knowledge]').click()"
		);
		let embedded = await verifyKnowledgeBrowser(window);
		assert(openedUrls.length === 0, 'Knowledge launched an external browser.');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=overview]').click(); window.fholdAdmin.syncKnowledge()"
		);
		assert(!embedded.getVisible(), 'Knowledge remained over another Admin section.');
		await window.webContents.executeJavaScript(
			"document.querySelector('[data-view=knowledge]').click()"
		);
		assert(
			(await verifyKnowledgeBrowser(window)) === embedded,
			'Knowledge did not reuse the native browser session.'
		);
		await window.webContents.executeJavaScript('window.fholdAdmin.syncKnowledge()');
		assert(embedded.getVisible(), 'Embedded AKM did not become visible.');
		const assertBounds = async () => {
			await window.webContents.executeJavaScript(
				'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
			);
			await window.webContents.executeJavaScript('window.fholdAdmin.syncKnowledge()');
			const bounds = embedded.getBounds();
			const [width, height] = window.getContentSize();
			assert(
				bounds.x >= 0 &&
					bounds.y >= 0 &&
					bounds.x + bounds.width <= width &&
					bounds.y + bounds.height <= height,
				'Embedded browser escaped its owner window.'
			);
			const rect = await window.webContents.executeJavaScript(
				"document.getElementById('knowledge-viewport').getBoundingClientRect().toJSON()"
			);
			assert(
				bounds.x ===
					Math.min(width, Math.max(0, Math.ceil(rect.x * window.webContents.getZoomFactor()))),
				'Embedded browser missed its zoomed placeholder.'
			);
			const layout = await window.webContents.executeJavaScript(`(() => {
				const header = document.getElementById('instance-page-header').getBoundingClientRect();
				const slot = document.getElementById('knowledge-viewport').getBoundingClientRect();
				const workspace = document.querySelector('.workspace').getBoundingClientRect();
				return {ok: document.documentElement.scrollWidth <= innerWidth + 1 &&
					slot.top >= header.bottom - 1 && slot.height > 0 &&
					Math.abs(slot.width - workspace.width) < 1 &&
					Math.abs(slot.bottom - innerHeight) < 1,
					header:header.toJSON(),slot:slot.toJSON(),workspace:workspace.toJSON(), width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth};
			})()`);
			assert(layout.ok, `Knowledge viewport/header layout mismatch: ${JSON.stringify(layout)}`);
		};
		const layoutScreenshots: string[] = [];
		await assertBounds();
		layoutScreenshots.push(await capture(window, outputDir, 'knowledge-header.png'));
		window.webContents.setZoomFactor(2);
		await assertBounds();
		layoutScreenshots.push(await capture(window, outputDir, 'knowledge-200pct.png'));
		window.webContents.setZoomFactor(1);
		window.setSize(640, 780);
		await assertBounds();
		layoutScreenshots.push(await capture(window, outputDir, 'knowledge-narrow.png'));
		window.setSize(1000, 720);
		await assertBounds();
		await window.webContents.executeJavaScript(
			"document.getElementById('knowledge-viewport').scrollIntoView(); window.fholdAdmin.syncKnowledge()"
		);
		await assertBounds();
		await window.webContents.executeJavaScript(
			"const modal = document.createElement('dialog'); modal.id = 'knowledge-e2e-modal'; document.body.append(modal); modal.showModal(); window.fholdAdmin.syncKnowledge()"
		);
		assert(!embedded.getVisible(), 'Embedded browser covered an Admin modal.');
		await window.webContents.executeJavaScript(
			"document.getElementById('knowledge-e2e-modal').remove(); window.fholdAdmin.syncKnowledge()"
		);
		assert(embedded.getVisible(), 'Embedded browser did not return after modal dismissal.');
		await window.webContents.executeJavaScript(
			"document.querySelector('#app-shell [data-admin-settings]').click(); window.fholdAdmin.syncKnowledge()"
		);
		assert(!embedded.getVisible(), 'Embedded browser covered Admin settings.');
		await window.webContents.executeJavaScript(
			"document.querySelector('#admin-settings-back').click(); window.fholdAdmin.syncKnowledge()"
		);
		assert(embedded.getVisible(), 'Embedded browser did not return from Admin settings.');
		await embedded.webContents.executeJavaScript(
			"[...document.querySelectorAll('a')].find(link => link.textContent.trim() === 'Activity').click()"
		);
		const healthDeadline = Date.now() + 30_000;
		while (
			!(await embedded.webContents.executeJavaScript(
				"location.pathname.startsWith('/activity') && document.body.textContent.includes('Health')"
			)) &&
			Date.now() < healthDeadline
		)
			await new Promise((resolve) => setTimeout(resolve, 50));
		assert(
			await embedded.webContents.executeJavaScript(
				"location.pathname.startsWith('/activity') && document.body.textContent.includes('Health')"
			),
			'Native AKM Health page did not render.'
		);
		const origin = new URL(embedded.webContents.getURL()).origin;
		await embedded.webContents.executeJavaScript(
			"const link = document.createElement('a'); link.href = 'https://example.invalid/'; document.body.append(link); link.click(); link.remove();"
		);
		assert(
			new URL(embedded.webContents.getURL()).origin === origin && openedUrls.length === 0,
			'AKM navigated outside its native origin.'
		);
		await embedded.webContents.executeJavaScript(
			"window.open('https://example.invalid/help', '_blank')",
			true
		);
		assert(
			Number(openedUrls.length) === 1 && openedUrls[0] === 'https://example.invalid/help',
			'Native external web link did not use the validated OS launcher.'
		);
		openedUrls.length = 0;
		await embedded.webContents.executeJavaScript(
			"window.open('file:///tmp/private', '_blank'); window.open('https://private:credential@example.invalid/', '_blank')",
			true
		);
		assert(
			openedUrls.length === 0,
			'Native external link accepted a file URL or embedded credentials.'
		);
		const restartContainer = process.env.FH_ADMIN_E2E_RESTART_WEB_CONTAINER;
		if (restartContainer) {
			assert(!persistentWeb, 'The session restart probe requires on-demand hosting.');
			assert(
				/^[a-f0-9]{12,64}$/.test(restartContainer),
				'Choose an exact disposable container ID.'
			);
			const previous = embedded;
			const pattern = '^node /usr/local/bin/akm-web( |$)';
			if (sshHost)
				await promisify(execFile)('ssh', [
					sshHost,
					`docker exec ${restartContainer} pkill -f '${pattern}'`
				]);
			else await promisify(execFile)('docker', ['exec', restartContainer, 'pkill', '-f', pattern]);
			await window.webContents.executeJavaScript(
				"document.querySelector('[data-view=overview]').click(); document.querySelector('[data-view=knowledge]').click()"
			);
			const restartDeadline = Date.now() + 30_000;
			while (window.contentView.children.includes(previous) && Date.now() < restartDeadline)
				await new Promise((resolve) => setTimeout(resolve, 50));
			embedded = await verifyKnowledgeBrowser(window);
			assert(embedded !== previous, 'A new native bootstrap reused a stale browser.');
			if (sshHost)
				assert(
					new URL(embedded.webContents.getURL()).origin === origin,
					'SSH restart did not exercise the fixed browser origin.'
				);
		}
		const screenshot = await capture(window, outputDir, 'knowledge-admin.png');
		const guestScreenshot = join(outputDir, 'knowledge-native.png');
		writeFileSync(guestScreenshot, (await embedded.webContents.capturePage()).toPNG());
		const { width, height } = window.getBounds();
		const nativeWindow = (
			process.env.FH_ADMIN_E2E_CAPTURE_WINDOW === '1'
				? await desktopCapturer
						.getSources({ types: ['window'], thumbnailSize: { width, height } })
						.catch(() => [])
				: []
		).find((source) => source.id.split(':')[1] === window.getMediaSourceId().split(':')[1]);
		const windowScreenshot = join(outputDir, 'knowledge-window.png');
		const nativeWindowCaptured = !!nativeWindow && !nativeWindow.thumbnail.isEmpty();
		if (process.env.FH_ADMIN_E2E_CAPTURE_WINDOW === '1')
			assert(nativeWindowCaptured, 'Native window capture was requested but unavailable.');
		if (nativeWindowCaptured) writeFileSync(windowScreenshot, nativeWindow.thumbnail.toPNG());
		const guest = embedded.webContents;
		const concurrentRead = await window.webContents.executeJavaScript(`(async () => {
			const closing = window.fholdAdmin.closeInstance();
			const read = window.fholdAdmin.snapshot().then(() => false, () => true);
			await closing;
			return await read;
		})()`);
		assert(concurrentRead, 'A concurrent status read reopened the instance during disconnect.');
		assert(guest.isDestroyed(), 'Knowledge browser survived instance disconnect.');
		await capture(window, outputDir, 'knowledge-after-disconnect.png');
		if (persistentWeb) {
			assert(
				(await fetch(new URL('/api/session', origin), { signal: AbortSignal.timeout(2000) }))
					.status === 401,
				'Persistent AKM must remain running and authenticated after Admin disconnects.'
			);
		} else {
			assert(
				await fetch(origin, { signal: AbortSignal.timeout(2000) }).then(
					() => false,
					() => true
				),
				'Native AKM server/tunnel survived instance disconnect.'
			);
		}
		return {
			ok: true,
			knowledgeAutoNavigation: true,
			persistentWeb,
			transport: sshHost ? 'native-ssh' : 'local-docker',
			bearerAuthenticatedReload: true,
			embedded: true,
			reused: true,
			disconnectCleanup: true,
			nativeServerRestart: !!restartContainer,
			nativeWindowCaptured,
			screenshots: [
				screenshot,
				guestScreenshot,
				...layoutScreenshots,
				...(nativeWindowCaptured ? [windowScreenshot] : [])
			]
		};
	} finally {
		dialog.showOpenDialog = originalPicker;
		shell.openExternal = originalOpen;
		window.destroy();
	}
}

async function main(): Promise<void> {
	const outputDir = process.env.FH_ADMIN_E2E_OUTPUT?.trim();
	const reopenedLaunch = process.argv.includes('--verify-reopened-launch');
	try {
		const report = await (process.argv.includes('--verify-knowledge')
			? verifyKnowledgeLaunch()
			: reopenedLaunch
				? verifyReopenedLaunch()
				: run());
		if (outputDir)
			writeFileSync(
				join(outputDir, reopenedLaunch ? 'reopen-report.json' : 'report.json'),
				`${JSON.stringify(report, null, 2)}\n`
			);
		process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
		app.exit(0);
	} catch (error) {
		const failure = {
			ok: false,
			error: message(error),
			...(error instanceof Error ? { stack: error.stack } : {}),
			homeDir: process.env.FH_HOME,
			homeRetained: process.env.FH_ADMIN_E2E_KEEP_HOME === 'true'
		};
		if (outputDir) {
			mkdirSync(outputDir, { recursive: true });
			writeFileSync(join(outputDir, 'failure.json'), `${JSON.stringify(failure, null, 2)}\n`);
		}
		process.stderr.write(`Admin E2E failed: ${failure.error}\n`);
		app.exit(1);
	}
}

void main();
