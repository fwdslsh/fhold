import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { installHome } from '../../lib/src/control-plane/install.js';
import { mapPortalUser, saveStackIntent } from '../../lib/src/control-plane/operations.js';
import {
	defaultStackConfig,
	parseStackConfig,
	readStackConfig,
	stackConfigEnv
} from '../../lib/src/control-plane/stack-config.js';
import { adminPortalMappings } from '../../lib/src/management/domain.js';
import { isAllowed, parseIds } from '../../portal/src/runtime.js';
import { PortalCredentialRegistry } from '../../portal/src/credential-registry.js';

type TestWindow = Window & {
	qa: { ready: boolean; state: { operationInFlight: boolean }; open(id: string): void };
};

// The actual renderer saves through the native operation into a disposable home.
// Admission is checked using the exported container environment and real Portal
// predicate; no Docker service, platform API, or real credentials are used.
it('saves bot admission and shared permissions without changing mappings or identities', async () => {
	const root = mkdtempSync(join(tmpdir(), 'fhold-admin-admission-'));
	const home = join(root, 'home');
	const initial = defaultStackConfig(home);
	initial.gateway.enabled = true;
	initial.portals.discord.enabled = true;
	initial.portals.discord.access.users = ['44444'];
	initial.portals.slack.credential = initial.portals.discord.credential;
	await installHome({ homeDir: home, config: initial });
	mapPortalUser(home, { portal: 'discord', userId: '44444', username: 'owner' });
	mapPortalUser(home, { portal: 'slack', userId: 'U88888', username: 'owner' });
	const current = () => {
		const result = readStackConfig(home);
		if (!result.ok) throw new Error(result.error);
		return result.config;
	};
	const mappings = adminPortalMappings(home);
	const credential = current().credentials.discord;
	const registry = new PortalCredentialRegistry(
		'discord',
		join(home, 'state/portal-credentials/discord/credentials.json')
	);
	const keyBefore = registry.defaultCredential().key;
	const known = (value: unknown) => ({ state: 'known', value });
	const ready = { support: 'supported', availability: { state: 'ready' } };
	const snapshot = () => ({
		identity: {
			ref: { kind: 'local-docker', homeDir: home },
			name: 'Disposable test',
			location: home
		},
		lifecycle: known('ready'),
		deployment: known({ warnings: [] }),
		services: known([]),
		operations: Object.fromEntries(
			['docker.saveConfig', 'apps.portal.saveToken', 'apps.portal.mapUser', 'host.restart'].map(
				(name) => [name, ready]
			)
		),
		pendingChanges: known({ pending: false }),
		agent: { access: { state: 'not-inspected' } },
		apps: {
			config: known({
				credentials: current().credentials,
				portalMappings: adminPortalMappings(home),
				portalSecrets: {
					discord: { discord_bot_token: true },
					slack: { slack_bot_token: true, slack_app_token: true }
				}
			}),
			connections: known({}),
			status: known({})
		},
		docker: { homeDir: home, configPath: join(home, 'state/stack.json'), config: current() }
	});
	const admin = join(import.meta.dir, '../admin');
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="enforcement-qa.js"'
	);
	const script = `
import {state} from './state.js';
import {render} from './snapshot.js';
import {bindUiEvents,showView} from './ui.js';
import {bindConnectionsEvents} from './connections.js';
import {bindAccessEvents} from './access.js';
import {openDetail} from './navigation.js';
window.qa={state,open:openDetail};
state.api={saveConfig:window.saveNativeConfig,snapshot:window.readNativeSnapshot,confirmRestart:async()=>false};
bindUiEvents();bindConnectionsEvents();bindAccessEvents();render(await state.api.snapshot());showView('connections');openDetail('discord-connection');window.qa.ready=true;
`;
	let saves = 0;
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (path === '/enforcement-qa.js')
				return new Response(script, { headers: { 'content-type': 'text/javascript' } });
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
		await page.exposeFunction('readNativeSnapshot', snapshot);
		await page.exposeFunction(
			'saveNativeConfig',
			(input: { config: ReturnType<typeof current>; baseConfig: ReturnType<typeof current> }) => {
				saveStackIntent(home, input.config, input.baseConfig);
				saves++;
				return snapshot();
			}
		);
		const errors: string[] = [];
		const consent: string[] = [];
		page.on('pageerror', (error) => {
			errors.push(error.message);
			console.error(error.stack);
		});
		page.on('dialog', (dialog) => {
			consent.push(dialog.message());
			void dialog.accept();
		});
		await page.goto(`http://127.0.0.1:${server.port}`);
		await page.waitForFunction(() => (window as TestWindow).qa?.ready, undefined, {
			timeout: 10_000
		});
		const save = async (portal: string) => {
			await page.locator(`button[form="${portal}-connections-form"]`).click();
			await page.waitForFunction(() => !(window as TestWindow).qa.state.operationInFlight);
		};
		await page.locator('#discord-guilds').fill('11111');
		await page.locator('#discord-roles').fill('22222,33333');
		await page.locator('#discord-users').fill('44444,55555');
		await page.locator('#discord-blocked-users').fill('55555');
		await page.locator('#discord-policy-read').check();
		expect(await page.locator('#discord-policy-help').innerText()).toContain('Slack bot');
		expect(saves).toBe(0);
		await save('discord');
		expect(saves).toBe(1);
		expect(consent[0]).toContain('shared access “discord”');
		expect(consent[0]).toContain('Slack bot');
		expect(parseStackConfig(current()).ok).toBe(true);
		expect(current().credentials.discord).toEqual({ ...credential, policy: 'read' });
		expect(current().credentials[current().portals.slack.credential].policy).toBe('read');
		expect(adminPortalMappings(home)).toEqual(mappings);
		expect(registry.defaultCredential().key).toBe(keyBefore);
		expect(registry.forUser('44444').username).toBe('owner');
		expect(registry.forUser('55555').username).toBe('discord');
		const discordAllowed = (userId: string, guild: string | undefined, roles: string[]) => {
			const env = stackConfigEnv(current());
			return isAllowed({
				userId,
				blockedUsers: parseIds(env.DISCORD_BLOCKED_USERS),
				scopes: [
					{ allowed: parseIds(env.DISCORD_ALLOWED_USERS), actual: [userId] },
					{ allowed: parseIds(env.DISCORD_ALLOWED_GUILDS), actual: guild ? [guild] : [] },
					{ allowed: parseIds(env.DISCORD_ALLOWED_ROLES), actual: roles }
				]
			});
		};
		expect(discordAllowed('44444', '11111', ['33333'])).toBe(true);
		expect(discordAllowed('44444', '11111', ['22222'])).toBe(true);
		expect(discordAllowed('44444', '99999', ['33333'])).toBe(false);
		expect(discordAllowed('44444', '11111', ['99999'])).toBe(false);
		expect(discordAllowed('66666', '11111', ['22222'])).toBe(false);
		expect(discordAllowed('55555', '11111', ['22222'])).toBe(false);
		expect(discordAllowed('44444', undefined, [])).toBe(false);
		await page.locator('#discord-guilds').fill('');
		await page.locator('#discord-roles').fill('');
		await save('discord');
		expect(discordAllowed('44444', undefined, [])).toBe(true);
		expect(discordAllowed('55555', undefined, [])).toBe(false);
		await page.locator('#discord-users').fill('');
		await save('discord');
		expect(saves).toBe(2); // enabled with no allowed people is rejected in the same form
		expect(
			await page.locator('#discord-connections-form [data-action-status]').innerText()
		).toContain('Add at least one');
		await page.locator('#discord').uncheck();
		await save('discord');
		expect(saves).toBe(3);
		expect(discordAllowed('44444', undefined, [])).toBe(false);
		await page.evaluate(() => (window as TestWindow).qa.open('slack-connection'));
		await page.locator('#slack').check();
		await page.locator('#slack-channels').fill('C12345');
		await page.locator('#slack-users').fill('U12345,U67890');
		await page.locator('#slack-blocked-users').fill('U67890');
		await save('slack');
		expect(saves).toBe(4);
		const env = stackConfigEnv(current());
		const slackAllowed = (userId: string, channel: string) =>
			isAllowed({
				userId,
				blockedUsers: parseIds(env.SLACK_BLOCKED_USERS),
				scopes: [
					{ allowed: parseIds(env.SLACK_ALLOWED_USERS), actual: [userId] },
					{ allowed: parseIds(env.SLACK_ALLOWED_CHANNELS), actual: [channel] }
				]
			});
		expect(slackAllowed('U12345', 'C12345')).toBe(true);
		expect(slackAllowed('U12345', 'C99999')).toBe(false);
		expect(slackAllowed('U12345', 'D12345')).toBe(false);
		expect(slackAllowed('U67890', 'C12345')).toBe(false);
		expect(slackAllowed('U88888', 'C12345')).toBe(false); // a mapping does not grant admission
		expect(adminPortalMappings(home)).toEqual(mappings);
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
		server.stop(true);
		rmSync(root, { recursive: true, force: true });
	}
}, 30_000);
