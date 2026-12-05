import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { defaultStackConfig } from '@fhold/lib';

test('navigation, scoped feedback, logs and Knowledge recover without unrelated global UI', async () => {
	const admin = join(import.meta.dir, '../admin');
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="navigation-qa.js"'
	);
	const bootstrap = `
import {state} from './state.js';
import {render} from './snapshot.js';
import {bindUiEvents,showView,operation} from './ui.js';
import {openDetail} from './navigation.js';
const known=value=>({state:'known',value});
const ready={support:'supported',availability:{state:'ready'}};
const config=${JSON.stringify(defaultStackConfig())};
const snapshot={identity:{ref:{kind:'local-docker',homeDir:'/synthetic-navigation'},name:'Sample',location:'/synthetic-navigation'},lifecycle:known('ready'),services:known([]),deployment:known({warnings:[]}),pendingChanges:known({pending:true}),operations:Object.fromEntries(['host.logs','data.knowledgeUi','host.restart'].map(k=>[k,ready])),agent:{access:{state:'not-inspected'}},apps:{config:known({credentials:{},portalMappings:{discord:{users:{}},slack:{users:{}}},portalSecrets:{discord:{},slack:{}}}),connections:known({}),status:known({})},docker:{homeDir:'/synthetic-navigation',configPath:'/synthetic-navigation/state/stack.json',config}};
const qa=window.qa={state,snapshot,open:openDetail,show:showView,knowledgeAttempts:0,logAttempts:0};
state.api={snapshot:async()=>snapshot,openKnowledge:async()=>{if(++qa.knowledgeAttempts===1)throw Error('Knowledge connection failed');},operation:async name=>{if(name==='host.logs'){qa.logAttempts++;if(qa.failLogs)throw Error('Log connection failed');return 'Synthetic service output';}throw Error('Unexpected '+name);}};
qa.slow=()=>operation('Checking task',()=>new Promise((resolve,reject)=>{qa.finish=resolve;qa.reject=reject;}),'Checked',{statusTarget:document.querySelector('#load-logs')});
bindUiEvents();render(snapshot);showView('system');qa.ready=true;
`;
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (path === '/navigation-qa.js')
				return new Response(bootstrap, { headers: { 'content-type': 'text/javascript' } });
			if (!/^\/[a-z0-9.-]+\.(js|css|svg|ttf)$/.test(path)) return new Response('', { status: 404 });
			return new Response(Bun.file(join(admin, path.slice(1))));
		}
	});
	const browser = await chromium.launch({
		executablePath: process.env.FH_ADMIN_PROVIDER_CHROME || '/usr/bin/google-chrome',
		headless: true,
		args: ['--no-sandbox']
	});
	try {
		const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(`http://127.0.0.1:${server.port}`);
		await page.waitForFunction('window.qa?.ready');
		await page.locator('[data-detail-target="keepalive-settings"]').click();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		expect(
			await page.getByRole('button', { name: 'Back to System', exact: true }).isVisible()
		).toBe(true);
		expect(await page.locator('#page-location button').count()).toBe(1);
		expect(
			await page.locator('#page-location button').evaluate((button) => {
				const style = getComputedStyle(button);
				return parseFloat(style.borderTopWidth) >= 1 && button.getBoundingClientRect().height >= 44;
			})
		).toBe(true);
		await page.goBack();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		await page.goForward();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(true);
		await page.locator('[data-view="connections"]').click();
		await page.locator('[data-view="system"]').click();
		expect(await page.locator('#keepalive-settings').isVisible()).toBe(false);
		expect(await page.locator('#pending-restart, #apply-pending-restart').count()).toBe(0);
		await page.evaluate(() => window.qa.open('recent-logs'));
		await page.waitForFunction('window.qa.logAttempts===1');
		expect(await page.locator('#logs').inputValue()).toContain('Synthetic service output');
		expect(await page.locator('#logs-scope').textContent()).toContain('Services');
		await page.evaluate(() => {
			window.qa.failLogs = true;
		});
		await page.locator('#load-logs').click();
		await page.waitForFunction('window.qa.logAttempts===2');
		expect(await page.locator('#logs-scope').textContent()).toContain('Previous output');
		expect(await page.locator('#recent-logs [data-action-status]').textContent()).toContain(
			'Log connection failed'
		);
		await page.evaluate(() => {
			void window.qa.slow();
		});
		expect(await page.locator('[data-view="provider"]').isEnabled()).toBe(true);
		expect(await page.locator('#instance-picker').isDisabled()).toBe(true);
		await page.locator('[data-view="provider"]').click();
		await page.evaluate(() => window.qa.reject(Error('Task observation failed')));
		await page.waitForFunction('!window.qa.state.operationInFlight');
		expect(await page.locator('#notice').isVisible()).toBe(false);
		expect(await page.locator('#view-provider').textContent()).not.toContain(
			'Task observation failed'
		);
		await page.locator('[data-view="knowledge"]').click();
		await page.waitForFunction('!window.qa.state.knowledgeOpening');
		expect(await page.locator('#knowledge-message').textContent()).toBe(
			'Knowledge connection failed'
		);
		expect(await page.locator('#notice').isVisible()).toBe(false);
		await page.locator('#knowledge-retry').click();
		await page.waitForFunction('!window.qa.state.knowledgeOpening');
		expect(await page.locator('#knowledge-status').isVisible()).toBe(false);
		expect(await page.evaluate(() => window.qa.knowledgeAttempts)).toBe(2);
		await page.setViewportSize({ width: 320, height: 844 });
		await page.evaluate(() => document.fonts.ready);
		expect(await page.locator('#primary-nav [data-view="knowledge"] > span:not(.nav-icon)').evaluate((label) =>
			label.getBoundingClientRect().height <= parseFloat(getComputedStyle(label).lineHeight) + 1
		)).toBe(true);
		await page.evaluate(() => {
			document.documentElement.style.fontSize = '32px';
		});
		await page.locator('[data-view="system"]').click();
		await page.locator('[data-detail-target="keepalive-settings"]').click();
		expect(
			await page.evaluate(() => {
				const header = document.querySelector('.app-header').getBoundingClientRect();
				const breadcrumb = document.querySelector('#page-location button').getBoundingClientRect();
				return breadcrumb.top >= header.bottom;
			})
		).toBe(true);
		await page.waitForFunction(
			() =>
				parseFloat(getComputedStyle(document.querySelector('.workspace')).paddingBottom) >=
				document.querySelector('#primary-nav').getBoundingClientRect().height
		);
		expect(
			await page.evaluate(() =>
				[...document.querySelectorAll('#primary-nav .nav-item')].every((button) => {
					const rect = button.getBoundingClientRect();
					const text = button.querySelector('span:not(.nav-icon)').getBoundingClientRect();
					return (
						text.left >= rect.left &&
						text.right <= rect.right &&
						button.scrollWidth <= button.clientWidth
					);
				})
			)
		).toBe(true);
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
		server.stop(true);
	}
}, 30000);
