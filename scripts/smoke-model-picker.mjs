// Real OpenCode UI, fresh browser storage and a disposable native configuration.
// No model calls, visibility injection, vendor patches or real credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(process.env.FH_BROWSER_TOOLS_MANIFEST || '/opt/fhold/tools/package.json');
const { chromium } = require('playwright');
const root = mkdtempSync(join(tmpdir(), 'fhold-model-picker-'));
for (const name of ['home', 'config', 'data', 'state', 'cache', 'project'])
	mkdirSync(join(root, name));
const password = 'synthetic-model-picker-fixture';
const config = {
	providers: {
		fixture: {
			package: '@opencode/ai/providers/openai-compatible',
			settings: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'synthetic' },
			models: {
				'unknown-date': {
					name: 'Fhold unknown date',
					capabilities: { tools: true, input: ['text'], output: ['text'] }
				}
			}
		}
	}
};
const server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
	cwd: join(root, 'project'),
	env: {
		PATH: process.env.PATH,
		...(process.env.BUN_OPTIONS ? { BUN_OPTIONS: process.env.BUN_OPTIONS } : {}),
		HOME: join(root, 'home'),
		XDG_CONFIG_HOME: join(root, 'config'),
		XDG_DATA_HOME: join(root, 'data'),
		XDG_STATE_HOME: join(root, 'state'),
		XDG_CACHE_HOME: join(root, 'cache'),
		OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
		OPENCODE_SERVER_PASSWORD: password
	},
	stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
let launchError;
server.on('error', (error) => { launchError = error; });
const captureLog = (data) => { log = (log + data).slice(-8192); };
server.stdout.on('data', captureLog);
server.stderr.on('data', captureLog);
let browser;
try {
	const deadline = Date.now() + 60_000;
	while (!log.match(/http:\/\/127\.0\.0\.1:\d+/)) {
		if (launchError) throw launchError;
		assert(server.exitCode === null && Date.now() < deadline, `OpenCode startup failed: ${log}`);
		await delay(100);
	}
	const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
	const headers = { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
	// A fresh server lists no project until a location request registers its
	// directory, and "New session" does nothing without one. Register it first.
	assert((await fetch(`${url}/api/location`, { headers })).ok, 'Native location request failed');
	const projects = await (await fetch(`${url}/api/project`, { headers })).json();
	const directory = realpathSync(join(root, 'project'));
	assert(
		projects.some((project) => project.canonical === directory),
		`Native project was not registered: ${JSON.stringify(projects)}`
	);
	browser = await chromium.launch();
	// OpenCode draws its page on a canvas and mirrors it as accessible elements
	// beneath. A forced click still lands at the element's position, on the canvas.
	const click = (locator) => locator.click({ force: true });
	const composer = (page) => page.getByRole('button', { name: /^Choose model: / });
	// OpenCode's home page also ignores a click made before its own project state
	// loads, and shows nothing to wait for; repeat the click until the composer opens.
	const newSession = async (page) => {
		for (let attempt = 1; ; attempt++) {
			await click(page.getByRole('button', { name: 'New session', exact: true }));
			try {
				return await composer(page).waitFor({ timeout: 10_000 });
			} catch (error) {
				if (attempt === 3) throw error;
			}
		}
	};
	const newPage = async () => {
		const context = await browser.newContext();
		const response = await fetch(`${url}/api/pair`, { method: 'POST', headers });
		assert(response.ok, 'Native browser pairing failed');
		const { code } = await response.json();
		const page = await context.newPage();
		page.setDefaultTimeout(15_000);
		await page.goto(`${url}/auth/connect/${code}`);
		await newSession(page);
		return page;
	};
	const option = (page) => page.getByRole('menu').getByRole('option', { name: /^Fhold unknown date/ });
	const picker = async (page) => {
		await click(composer(page));
		await page.getByRole('menu').waitFor();
		await page.keyboard.type('Fhold unknown');
		// Recent models leave the list once the search applies.
		await page.getByRole('menu').getByRole('group', { name: 'Recent' }).waitFor({ state: 'hidden' });
	};
	const toggle = async (page, expected) => {
		await page.keyboard.press('Escape');
		await page.keyboard.press('Control+Comma');
		await click(page.getByRole('main').getByRole('tab', { name: 'Models', exact: true }));
		const control = (checked) => page.getByRole('switch', { name: 'Fhold unknown date', exact: true, checked });
		await control(!expected).waitFor();
		await click(control(!expected));
		await control(expected).waitFor();
		await page.reload();
		await newSession(page);
	};
	const page = await newPage();
	await picker(page);
	await option(page).waitFor();
	await toggle(page, false);
	await picker(page);
	await page.getByText('No model results', { exact: true }).waitFor();
	await toggle(page, true);
	await picker(page);
	await click(option(page));
	await page.getByRole('button', { name: /^Choose model: .*Fhold unknown date/ }).waitFor();
	const fresh = await newPage();
	await picker(fresh);
	await option(fresh).waitFor();
	console.log('Model picker passed: fresh unknown-date visibility, explicit hide/show after reload, selection and independent fresh profile');
} catch (error) {
	for (const context of browser?.contexts() || [])
		for (const page of context.pages()) console.error(await page.locator('body').ariaSnapshot());
	throw error;
} finally {
	await browser?.close();
	if (server.exitCode === null && server.pid) {
		const exited = once(server, 'exit');
		server.kill('SIGTERM');
		const killTimer = setTimeout(() => server.kill('SIGKILL'), 5000);
		await exited;
		clearTimeout(killTimer);
	}
	rmSync(root, { recursive: true, force: true });
}
