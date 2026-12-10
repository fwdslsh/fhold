import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';

const admin = join(import.meta.dir, '..', 'admin');

/**
 * Serve the unmodified renderer with a fixture module in place of admin.js and
 * launch headless Chrome (FH_ADMIN_PROVIDER_CHROME, else /usr/bin/google-chrome).
 * `modules` replaces named renderer modules for tests that stub one.
 */
export async function launchAdminRenderer(
	fixture: string,
	modules: Record<string, string> = {}
): Promise<{ url: string; browser: Browser; close(): Promise<void> }> {
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="fixture.js"'
	);
	const scripts: Record<string, string> = { ...modules, 'fixture.js': fixture };
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const name = new URL(request.url).pathname.slice(1);
			if (!name) return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (Object.hasOwn(scripts, name))
				return new Response(scripts[name], { headers: { 'content-type': 'text/javascript' } });
			if (!/^[a-z0-9.-]+$/.test(name)) return new Response('', { status: 404 });
			const file = Bun.file(join(admin, name));
			return (await file.exists()) ? new Response(file) : new Response('', { status: 404 });
		}
	});
	try {
		const browser = await chromium.launch({
			executablePath: process.env.FH_ADMIN_PROVIDER_CHROME || '/usr/bin/google-chrome',
			headless: true,
			args: ['--no-sandbox']
		});
		return {
			url: `http://127.0.0.1:${server.port}/`,
			browser,
			async close() {
				await browser.close();
				server.stop(true);
			}
		};
	} catch (error) {
		server.stop(true);
		throw error;
	}
}
