import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultStackConfig } from '@fhold/lib';
import { FH_RUNTIME_VERSION } from '../../lib/src/control-plane/release.js';
import { parseDeploymentPatch } from '../../lib/src/control-plane/provisioning-input.js';
import axe from 'axe-core';

type DebuggerResult = {
	result?: { value?: unknown };
	exceptionDetails?: { text: string; exception?: { description?: string } };
	data?: string;
	cssContentSize?: { width: number; height: number };
};

// Explicit focused Chromium qualification, not a Docker/provider end-to-end test.
// Invoke directly with FH_ADMIN_PROVIDER_CHROME pointing to an installed browser.
it('qualifies AI account controls in real headless Chromium with the actual renderer modules', async () => {
	const chrome = process.env.FH_ADMIN_PROVIDER_CHROME || '/usr/bin/google-chrome';
	const root = mkdtempSync(join(tmpdir(), 'fhold-provider-chromium-'));
	const admin = join(import.meta.dir, '..', 'admin');
	const hashSources = () =>
		Object.fromEntries(
			readdirSync(admin)
				.filter((name) => /\.(?:js|css|html|ttf)$/.test(name))
				.map((name) => [
					name,
					createHash('sha256')
						.update(readFileSync(join(admin, name)))
						.digest('hex')
				])
		);
	const sourceHashes = hashSources();
	const html = readFileSync(join(admin, 'index.html'), 'utf8').replace(
		'src="admin.js"',
		'src="provider-qa.js"'
	);
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
			if (path === '/provider-qa.js')
				return new Response('window.providerQaReady = true;', {
					headers: { 'content-type': 'text/javascript' }
				});
			if (!/^\/[a-z0-9.-]+\.(js|css|svg|png|ico|ttf)$/.test(path))
				return new Response('Not found', { status: 404 });
			const file = Bun.file(join(admin, path.slice(1)));
			if (!(await file.exists())) return new Response('Not found', { status: 404 });
			return new Response(file);
		}
	});
	const processHandle = Bun.spawn(
		[
			chrome,
			'--headless=new',
			'--no-sandbox',
			'--disable-dev-shm-usage',
			'--no-first-run',
			'--remote-debugging-port=0',
			`--user-data-dir=${join(root, 'profile')}`,
			'about:blank'
		],
		{ stdout: 'ignore', stderr: 'pipe' }
	);
	let socket: WebSocket | undefined;
	const pending = new Map<
		number,
		{ resolve: (value: DebuggerResult) => void; reject: (error: Error) => void }
	>();
	let nextId = 0;
	let debugOutput = '';
	try {
		const reader = processHandle.stderr.getReader();
		const decoder = new TextDecoder();
		while (!/DevTools listening on (ws:\/\/[^\s]+)/.test(debugOutput)) {
			const read = await reader.read();
			if (read.done) throw new Error(`Chromium did not start: ${debugOutput.slice(-2000)}`);
			debugOutput += decoder.decode(read.value);
		}
		const browserSocket = debugOutput.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
		if (!browserSocket) throw new Error('Missing Chromium debugger address');
		const debuggerHttp = browserSocket.replace('ws://', 'http://').split('/devtools/')[0];
		let target: { type: string; webSocketDebuggerUrl: string } | undefined;
		const pageDeadline = Date.now() + 5_000;
		while (!target && Date.now() < pageDeadline) {
			const targets = (await (await fetch(`${debuggerHttp}/json/list`)).json()) as Array<{
				type: string;
				webSocketDebuggerUrl: string;
			}>;
			target = targets.find((entry) => entry.type === 'page');
			if (!target) await Bun.sleep(25);
		}
		if (!target) throw new Error('Chromium did not create a page');
		socket = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise<void>((resolve, reject) => {
			socket?.addEventListener('open', () => resolve(), { once: true });
			socket?.addEventListener(
				'error',
				() => reject(new Error('Chromium debugger connection failed')),
				{ once: true }
			);
		});
		socket.addEventListener('message', (event) => {
			const value = JSON.parse(String(event.data)) as {
				id?: number;
				error?: { message: string };
				result?: DebuggerResult;
			};
			if (!value.id) return;
			const waiting = pending.get(value.id);
			pending.delete(value.id);
			if (value.error) waiting?.reject(new Error(value.error.message));
			else waiting?.resolve(value.result ?? {});
		});
		const command = (
			method: string,
			params: Record<string, unknown> = {}
		): Promise<DebuggerResult> =>
			new Promise((resolve, reject) => {
				const id = ++nextId;
				pending.set(id, { resolve, reject });
				socket?.send(JSON.stringify({ id, method, params }));
			});
		const evaluate = async (expression: string) => {
			const result = await command('Runtime.evaluate', {
				expression,
				awaitPromise: true,
				returnByValue: true
			});
			if (result.exceptionDetails)
				throw new Error(
					result.exceptionDetails.exception?.description || result.exceptionDetails.text
				);
			return result.result?.value;
		};
		const keyboardTrace: Array<{ key: string; modifiers: number; focus: string }> = [];
		const keypress = async (
			key: string,
			code: string,
			windowsVirtualKeyCode: number,
			modifiers = 0
		) => {
			await command('Input.dispatchKeyEvent', {
				type: 'keyDown',
				key,
				code,
				windowsVirtualKeyCode,
				modifiers,
				...(key === 'Enter' ? { text: '\r' } : key === ' ' ? { text: ' ' } : {})
			});
			await command('Input.dispatchKeyEvent', {
				type: 'keyUp',
				key,
				code,
				windowsVirtualKeyCode,
				modifiers
			});
			keyboardTrace.push({
				key,
				modifiers,
				focus: String(
					await evaluate(
						'document.activeElement.id || document.activeElement.dataset.providerId || document.activeElement.tagName'
					)
				)
			});
		};
		await command('Page.enable');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await command('Page.navigate', { url: `http://127.0.0.1:${server.port}/` });
		const deadline = Date.now() + 10_000;
		while (!(await evaluate('window.providerQaReady === true'))) {
			if (Date.now() > deadline) throw new Error('Renderer fixture module did not load');
			await Bun.sleep(50);
		}
		const config = defaultStackConfig();
		const observedAt = '2026-10-22T00:00:00.000Z';
		const known = (value: unknown) => ({ state: 'known', value, observedAt });
		const snapshot = {
			identity: {
				ref: { kind: 'local-docker', homeDir: '/disposable-provider-fixture' },
				name: 'provider-fixture',
				location: '/disposable-provider-fixture'
			},
			lifecycle: known('ready'),
			deployment: known({ warnings: [] }),
			services: known([{ name: 'assistant', state: 'running', health: 'healthy', running: true }]),
			operations: {
				'agent.providers': { support: 'supported', availability: { state: 'ready' } },
				'agent.connect': { support: 'supported', availability: { state: 'ready' } },
				'agent.assistantPassword': { support: 'supported', availability: { state: 'ready' } },
				'agent.remote': { support: 'supported', availability: { state: 'ready' } },
				'agent.codexRecall': { support: 'supported', availability: { state: 'ready' } },
				'host.start': { support: 'supported', availability: { state: 'ready' } },
				'host.stop': { support: 'supported', availability: { state: 'ready' } },
				'host.restart': { support: 'supported', availability: { state: 'ready' } },
				'docker.saveConfig': { support: 'supported', availability: { state: 'ready' } },
				'data.backup': { support: 'supported', availability: { state: 'ready' } },
				'data.restoreData': { support: 'supported', availability: { state: 'ready' } },
				'data.restoreInstance': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.status': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.inspect': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.initialize': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.restore': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.save': { support: 'supported', availability: { state: 'ready' } },
				'data.recovery.setCredential': {
					support: 'supported',
					availability: { state: 'ready' }
				},
				'host.deployment.update': { support: 'supported', availability: { state: 'ready' } }
			},
			pendingChanges: known({ pending: false }),
			agent: {
				access: known({ endpoint: 'http://127.0.0.1:3810' }),
				account: { state: 'not-inspected', reason: 'fixture' },
				models: { state: 'not-inspected', reason: 'fixture' },
				readiness: { state: 'not-inspected', reason: 'fixture' }
			},
			apps: {
				config: known({
					credentials: Object.fromEntries(
						Object.entries(config.credentials).map(([name, credential]) => [
							name,
							{ policy: credential.policy }
						])
					),
					portalMappings: {
						discord: { default: config.portals.discord.credential, users: {} },
						slack: { default: config.portals.slack.credential, users: {} }
					},
					portalSecrets: {
						discord: { discord_bot_token: true },
						slack: { slack_bot_token: true, slack_app_token: true }
					}
				}),
				connections: { state: 'not-inspected', reason: 'fixture' },
				status: { state: 'not-inspected', reason: 'fixture' }
			},
			data: { recovery: { state: 'not-inspected', reason: 'fixture' } },
			docker: {
				homeDir: '/disposable-provider-fixture',
				configPath: '/disposable-provider-fixture/state/stack.json',
				config
			}
		};
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');const {render}=await import('./snapshot.js');const {showView,bindUiEvents}=await import('./ui.js');const providers=await import('./providers.js');
			const account=(id,extra={})=>({id,name:id,source:'api',authenticated:false,connected:false,configured:false,models:[{id:'first-model',name:'First model'},{id:'team/second-model',name:'Second model'}],authMethods:[{index:0,type:'api',label:'API key'}],...extra});
			window.providerQa={state,providers,calls:[],confirmations:[],confirmRemoval:false,failCheck:false,settings:{providers:[account('current-service',{authenticated:true,connected:true}),account('alphabetical-first',{authenticated:true,connected:true}),account('openai'),account('opencode',{source:'custom',connected:true}),account('uncommon-provider'),account('orphan',{authenticated:true,models:[]}),account('oauth-provider',{authMethods:[{index:0,type:'oauth',label:'Browser'}]})],currentModel:{provider:'current-service',model:'team/second-model'}}};
			const qa=window.providerQa;window.confirm=prompt=>{qa.confirmations.push(prompt);return qa.confirmRemoval;};
			state.api={snapshot:async()=>({...${JSON.stringify(snapshot)},lifecycle:{state:'known',value:qa.setup?'setup-incomplete':'ready',observedAt:'2026-10-22T00:00:00.000Z'}}),operation:(name,input,context)=>{const handler=window.qaOps[name];if(!handler)throw Error('Unexpected operation '+name);return handler(input,context);},
				confirmRestart:async()=>{throw new Error('No automatic provider restart');}};
			window.qaOps={'agent.providers':async()=>{qa.calls.push({operation:'list'});return structuredClone(qa.settings);},
				'agent.readiness':async value=>{qa.calls.push({operation:'test',...value});if(qa.failCheck)return {ok:false,error:'Check this server address and model access. This model could not respond.'};if(qa.settings.currentModel?.provider===value.provider&&qa.settings.currentModel?.model===value.model)qa.setup=false;return {ok:true,...value,response:'FH_READY'};},
				'agent.setKey':async value=>{qa.calls.push({operation:'key',provider:value.provider});Object.assign(qa.settings.providers.find(item=>item.id===value.provider),{authenticated:true,connected:true});},
				'agent.oauthStart':async value=>{qa.calls.push({operation:'oauth-start',provider:value.provider});return {method:'code',instructions:'Return with the authorization code from your provider.'};},
				'agent.oauthFinish':async value=>{qa.calls.push({operation:'oauth-save',provider:value.provider});Object.assign(qa.settings.providers.find(item=>item.id===value.provider),{authenticated:true,connected:true});},
				'agent.discoverModels':async value=>{qa.calls.push({operation:'discover',url:value.url});return ['team/local-model','team/long-model-name-with-an-exact-native-id'];},
				'agent.saveEndpoint':async value=>{qa.calls.push({operation:'endpoint-save',provider:value.provider,model:value.model,url:value.url});let item=qa.settings.providers.find(item=>item.id===value.provider);if(!item){item=account(value.provider);qa.settings.providers.push(item);}Object.assign(item,{name:value.name,configured:true,disabled:false,connected:true,source:'config',models:[{id:value.model,name:value.model}],endpoint:{name:value.name,url:value.url,models:[value.model],editable:true}});if(value.key)item.authenticated=true;return structuredClone(qa.settings);},
				'agent.selectModel':async value=>{qa.calls.push({operation:'use',...value});if(!qa.rejectUse)qa.settings.currentModel={...value};return structuredClone(qa.settings);},
				'agent.removeProvider':async value=>{qa.calls.push({operation:'remove',...value});const item=qa.settings.providers.find(item=>item.id===value.provider);if(value.endpoint){item.disabled=true;item.connected=false;item.models=[];}else item.authenticated=false;return structuredClone(qa.settings);},
};
			window.openAdminDetail=(await import('./navigation.js')).openDetail;bindUiEvents();render(${JSON.stringify(snapshot)});showView('provider');providers.bindProvidersEvents();await providers.loadProviders(false,true);
		})()`);
		const waitRenderer = async (expression: string) => {
			const deadline = Date.now() + 10000;
			while (!(await evaluate(expression))) {
				if (Date.now() > deadline) throw new Error(`Renderer did not settle: ${expression}`);
				await Bun.sleep(10);
			}
		};
		const idle = async () => {
			const deadline = Date.now() + 10000;
			while (
				await evaluate(
					'window.providerQa.state.operationInFlight || !!window.providerQa.state.providerLoadPromise'
				)
			) {
				if (Date.now() > deadline) throw new Error('Provider action timed out');
				await Bun.sleep(10);
			}
			await Bun.sleep(10);
		};
		const click = async (selector: string) => {
			await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
			await idle();
		};
		const pointerClick = async (selector: string) => {
			const point = (await evaluate(
				`(()=>{const selector=${JSON.stringify(selector)};const target=document.querySelector(selector);target.scrollIntoView({block:'center'});const r=target.getBoundingClientRect();if(!r.width||!r.height){let p=target;const hidden=[];while(p){if(p.hidden||getComputedStyle(p).display==='none')hidden.push(p.id||p.tagName);p=p.parentElement;}throw Error('Pointer target is not rendered: '+selector+'; hidden ancestors: '+hidden.join(', '));}return {x:r.left+r.width/2,y:r.top+r.height/2};})()`
			)) as { x: number; y: number };
			await command('Input.dispatchMouseEvent', {
				type: 'mousePressed',
				button: 'left',
				clickCount: 1,
				...point
			});
			await command('Input.dispatchMouseEvent', {
				type: 'mouseReleased',
				button: 'left',
				clickCount: 1,
				...point
			});
		};
		const value = async (selector: string, value: string, event = 'input') => {
			await evaluate(
				`(()=>{const control=document.querySelector(${JSON.stringify(selector)});control.value=${JSON.stringify(value)};control.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));})()`
			);
		};
		const count = async (operation: string) =>
			Number(
				await evaluate(
					`window.providerQa.calls.filter(call=>call.operation===${JSON.stringify(operation)}).length`
				)
			);
		await evaluate(axe.source);
		const accessibility: Array<{
			screen: string;
			width: number;
			violations: Array<{ id: string; impact: string; nodes: unknown[] }>;
		}> = [];
		const capture = async (name: string) => {
			await evaluate('document.fonts.ready.then(() => true)');
			const audit = (await evaluate(`(async()=>{
				const result=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
				return {screen:${JSON.stringify(name)},width:innerWidth,violations:result.violations.map(({id,impact,nodes})=>({id,impact,nodes:nodes.map(({target,failureSummary})=>({target,failureSummary}))}))};
			})()`)) as (typeof accessibility)[number];
			accessibility.push(audit);
			// Full-page captures start at the page origin so offscreen fixed
			// controls are not composited into the middle of a tall screenshot.
			await evaluate('window.scrollTo(0, 0)');
			const size = (await command('Page.getLayoutMetrics')).cssContentSize;
			const modalSize = (await evaluate(
				"document.querySelector('dialog:modal')?{width:innerWidth,height:innerHeight}:null"
			)) as { width: number; height: number } | null;
			// Full-page capture removes the scrollbar while composing. Keep the
			// viewport width so that this reflow cannot crop the rightmost controls.
			const viewportWidth = Number(await evaluate('innerWidth'));
			const clipSize =
				modalSize || (size && { ...size, width: Math.max(size.width, viewportWidth) });
			const result = await command('Page.captureScreenshot', {
				format: 'png',
				captureBeyondViewport: true,
				...(clipSize
					? { clip: { x: 0, y: 0, width: clipSize.width, height: clipSize.height, scale: 1 } }
					: {})
			});
			if (typeof result.data !== 'string') throw new Error('Missing screenshot');
			writeFileSync(join(root, name), Buffer.from(result.data, 'base64'));
		};
		// Actual Overview renderer, with synthetic read-only status rather than a live instance.
		await evaluate(`(async()=>{
			const {state}=await import('./state.js'); const {render}=await import('./snapshot.js');
			state.currentView='overview';
			const observedAt='2026-10-22T00:00:00.000Z';
			const overview=window.overviewQa={...${JSON.stringify(snapshot)},
				identity:{ref:{kind:'local-docker',homeDir:'/home/user/fhold/instances/april'},name:'april',location:'/home/user/fhold/instances/april'},
				docker:{...${JSON.stringify(snapshot.docker)},homeDir:'/home/user/fhold/instances/april',updateImageTag:${JSON.stringify(FH_RUNTIME_VERSION)},config:{...${JSON.stringify(snapshot.docker.config)},deployment:{...${JSON.stringify(snapshot.docker.config.deployment)},projectName:'april'},gateway:{...${JSON.stringify(snapshot.docker.config.gateway)},enabled:true},portals:{...${JSON.stringify(snapshot.docker.config.portals)},discord:{...${JSON.stringify(snapshot.docker.config.portals.discord)},enabled:true}}}},
				apps:{...${JSON.stringify(snapshot.apps)},connections:{state:'known',observedAt,value:{opencode:{url:'http://127.0.0.1:3810',note:'Open native OpenCode.'},mcp:{url:'http://127.0.0.1:3830/mcp',note:'Connect an MCP client.'},claude:{url:'http://127.0.0.1:3830/mcp',note:'Install the local bridge.'}}}},
				services:{state:'known',observedAt,value:[
					{name:'assistant',state:'running',health:'healthy',image:'fwdslsh/fhold-assistant:0.2.2610211-beta.13'},
					{name:'guardian',state:'running',health:'healthy',image:'fwdslsh/fhold-guardian:${FH_RUNTIME_VERSION}'},
					{name:'discord',state:'running',health:'healthy',image:'fwdslsh/fhold-portal:${FH_RUNTIME_VERSION}'}]}};
			render(overview,{preserveDirty:false});
		})()`);
		expect(await evaluate("document.querySelector('#update-image-tag').hidden")).toBe(true);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#services .service-image code')].map(item=>item.textContent)"
			)
		).toEqual(['0.2.2610211-beta.13', FH_RUNTIME_VERSION, FH_RUNTIME_VERSION]);
		expect(await evaluate("document.querySelector('#services .service-image').title")).toBe(
			'fwdslsh/fhold-assistant:0.2.2610211-beta.13'
		);
		expect(
			await evaluate(
				"document.querySelector('#update-stack').contains(document.querySelector('#update-image-tag'))"
			)
		).toBe(true);
		expect(
			await evaluate(
				"!document.querySelector('.runtime-actions').contains(document.querySelector('#update-stack')) && document.querySelector('#runtime-services').contains(document.querySelector('#update-stack'))"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#update-stack').textContent.trim()")).toBe(
			'Update'
		);
		expect(
			await evaluate("document.querySelector('.overview-actions [data-view-target=connections]')")
		).toBeNull();
		await capture('overview-desktop.png');
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');
			const {bindConnectionsEvents}=await import('./connections.js');bindConnectionsEvents();
			window.browserOpenQa=0;
			state.api.openOpenCode=async()=>{window.browserOpenQa++;};
		})()`);
		await pointerClick('#overview-opencode-link');
		await idle();
		expect(await evaluate('window.browserOpenQa')).toBe(1);
		await evaluate("document.querySelector('#overview-opencode-link').focus()");
		await keypress('Enter', 'Enter', 13);
		await idle();
		expect(await evaluate('window.browserOpenQa')).toBe(2);
		// Transient results disappear at their real owner. Replacing a success with
		// an error must cancel its timer rather than hide the later error.
		await evaluate(`(async()=>{
			const {notice}=await import('./ui.js');
			notice('Temporary result', 'success', {statusTarget:document.querySelector('#overview-opencode-link')});
			notice('Old result', 'success', {statusTarget:document.querySelector('#restart-stack')});
			notice('Action failed', 'error', {statusTarget:document.querySelector('#restart-stack')});
			await new Promise(resolve=>setTimeout(resolve,3700));
		})()`);
		expect(
			await evaluate("document.querySelector('#view-overview > [data-action-status]').hidden")
		).toBe(true);
		expect(
			await evaluate("document.querySelector('.runtime-panel > [data-action-status]').hidden")
		).toBe(false);
		await evaluate(
			`import('./ui.js').then(({notice})=>notice('', 'success', {statusTarget:document.querySelector('#restart-stack')}))`
		);
		expect(await evaluate('location.pathname')).toBe('/');
		expect(await evaluate("document.querySelector('#direct-password').value")).toBe('');
		expect(await evaluate("document.querySelector('#overview-name').textContent")).toBe('Overview');
		expect(await evaluate("document.querySelector('#overview-home')")).toBeNull();
		expect(await evaluate("document.querySelector('#overview-location')")).toBeNull();
		expect(await evaluate("document.querySelector('#instance-page-header').hidden")).toBe(true);
		expect(await evaluate("document.querySelector('#services .service').children.length")).toBe(3);
		const managementStructure = await evaluate(`({
			navigation:[...document.querySelectorAll('[data-view]')].map(button=>button.dataset.view),
			apps:[...document.querySelectorAll('[data-connection-app]')].map(app=>app.dataset.connectionApp),
			system:[...document.querySelectorAll('#view-system > [data-detail-page]')].map(section=>section.id)
		})`);
		expect(await evaluate('document.fonts.check(\'14px "Instrument Sans"\')')).toBe(true);
		expect(
			await evaluate("[...document.fonts].find(font=>font.family==='Instrument Sans')?.status")
		).toBe('loaded');
		expect(await evaluate("document.querySelector('.sidebar .brand-mark')")).toBeNull();
		expect(
			await evaluate(
				"!!document.querySelector('.app-header #instance-picker') && !document.querySelector('.sidebar #instance-picker') && document.querySelector('#active-assistant-name').checkVisibility() && document.querySelector('#instance-picker').getAttribute('aria-label') === 'All assistants' && document.querySelector('#instance-picker').textContent.trim() === ''"
			)
		).toBe(true);
		await evaluate(
			`(async()=>{const {renderServices}=await import('./runtime.js');renderServices({...window.overviewQa,docker:{...window.overviewQa.docker,updateImageTag:undefined},operations:{...window.overviewQa.operations,'host.deployment.update':{support:'unsupported',reason:'This host does not report image updates.'}},services:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:[{name:'assistant',state:'running',health:'healthy'}]}});})()`
		);
		await evaluate('document.body.tabIndex=-1;document.body.focus();window.scrollTo(0,0)');
		await keypress('Tab', 'Tab', 9);
		expect(
			await evaluate(
				"document.activeElement.id==='skip-link' && getComputedStyle(document.activeElement).clipPath==='none'"
			)
		).toBe(true);
		await keypress('Tab', 'Tab', 9);
		expect(
			await evaluate(
				"document.activeElement.id==='instance-picker' && getComputedStyle(document.querySelector('#skip-link')).clipPath==='inset(50%)'"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#update-stack').hidden")).toBe(true);
		expect(await evaluate("document.querySelector('#runtime-version-help').hidden")).toBe(true);
		expect(await evaluate("document.querySelector('#update-stack').disabled")).toBe(true);
		await capture('overview-missing-host-metadata.png');
		// Permanent unsupported actions disappear; transient host trouble remains visible
		// with one reason, and later recovery clears both disabled state and stale text.
		await evaluate(
			`(async()=>{const {renderServices}=await import('./runtime.js');const unavailable={support:'supported',availability:{state:'unavailable',reason:'Reconnect to the host.'}};renderServices({...window.overviewQa,operations:{...window.overviewQa.operations,'host.start':{support:'unsupported',reason:'Not supported.'},'host.restart':unavailable,'host.stop':unavailable,'host.deployment.update':unavailable}});})()`
		);
		expect(await evaluate("document.querySelector('#start-stack').hidden")).toBe(true);
		expect(
			await evaluate(
				"!document.querySelector('#restart-stack').hidden && document.querySelector('#restart-stack').disabled"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#runtime-action-help').textContent")).toBe(
			'Reconnect to the host.'
		);
		expect(
			await evaluate(
				"!document.querySelector('#update-stack').hidden && document.querySelector('#update-stack').disabled"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#runtime-version-help').hidden")).toBe(true);
		await capture('overview-transient-host-error.png');
		await evaluate(`window.overviewQa.services.value[0].image='registry.example.com:5000/team/assistant:long-custom-image-tag-for-multiple-release-channels-2026';
			import('./runtime.js').then(({renderServices})=>renderServices(window.overviewQa));`);
		expect(
			await evaluate(
				"!document.querySelector('#restart-stack').hidden && !document.querySelector('#restart-stack').disabled && document.querySelector('#runtime-action-help').hidden"
			)
		).toBe(true);
		await command('Emulation.setDeviceMetricsOverride', {
			width: 620,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('overview-narrow.png');
		await evaluate("document.documentElement.style.fontSize='200%'");
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('overview-200pct.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			document.documentElement.style.fontSize=''; const {renderServices}=await import('./runtime.js');
			renderServices({...window.overviewQa,services:{state:'unavailable',reason:'Cannot connect to Docker.'}});
		})()`);
		expect(await evaluate("document.querySelector('#assistant-summary').textContent")).toBe(
			'Status unavailable'
		);
		expect(await evaluate("document.querySelector('#update-stack').disabled")).toBe(false);
		await capture('overview-unavailable.png');
		// Component coverage uses the same actual instance renderer, not standalone
		// lookalikes. Only native IPC is synthetic; no lab instance is mutated.
		await evaluate(
			`(async()=>{const {state}=await import('./state.js');const {render}=await import('./snapshot.js');state.currentView='connections';render(window.overviewQa,{preserveDirty:false});})()`
		);
		await capture('apps-desktop.png');
		for (const app of ['opencode', 'claude', 'codex', 'discord', 'slack', 'mcp']) {
			await evaluate(`window.openAdminDetail('${app}-connection')`);
			await capture(`app-${app}-desktop.png`);
			if (app === 'claude') {
				for (const method of ['desktop', 'remote']) {
					await evaluate(`window.openAdminDetail('claude-${method}-page')`);
					expect(
						await evaluate(
							`!document.querySelector('#claude-${method === 'desktop' ? 'remote' : 'desktop'}-page').checkVisibility()`
						)
					).toBe(true);
					await capture(`app-claude-${method}-desktop.png`);
					await evaluate("document.querySelector('#page-location button').click()");
					await waitRenderer(
						"document.activeElement === document.querySelector('#claude-connection > h2')"
					);
					expect(
						await evaluate(
							"document.activeElement === document.querySelector('#claude-connection > h2')"
						)
					).toBe(true);
				}
			}
		}
		// Back retains drafts and restores focus. Snapshot refreshes keep the editor open.
		await pointerClick('[data-view="connections"]');
		await pointerClick('[data-detail-target="discord-connection"]');
		expect(
			await evaluate(
				"document.activeElement === document.querySelector('#discord-connection > h2')"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#view-connections > nav').hidden")).toBe(true);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#view-connections details > summary')].map(item=>item.textContent)"
			)
		).toEqual(['Discord setup requirements', 'Slack setup requirements']);
		expect(
			await evaluate(
				"document.querySelectorAll('#view-connections details input, #view-connections details select, #view-connections details form').length"
			)
		).toBe(0);
		await value('#discord-users', '123456789');
		await evaluate("document.querySelector('#page-location button').click()");
		await waitRenderer("document.querySelector('#view-connections > nav').checkVisibility()");
		await evaluate("document.querySelector('[data-detail-target=discord-connection]').focus()");
		await keypress('Enter', 'Enter', 13);
		expect(await evaluate("document.querySelector('#discord-users').value")).toBe('123456789');
		await evaluate("import('./snapshot.js').then(({render})=>render(window.overviewQa))");
		expect(await evaluate("document.querySelector('#discord-users').checkVisibility()")).toBe(true);
		expect(await evaluate("document.querySelector('#discord-users').value")).toBe('123456789');
		await evaluate('window.providerQa.state.dirtyForms.clear()');
		expect(
			await evaluate(
				"(()=>{const workspace=document.querySelector('.workspace');const content=document.querySelector('#main-content');const style=getComputedStyle(content);return Math.abs(content.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight) - workspace.clientWidth) < 1;})()"
			)
		).toBe(true);
		await evaluate("import('./ui.js').then(({showView})=>showView('system'))");
		await capture('system-desktop.png');
		// Backups have one predictable System destination. Visiting its page must
		// not start a backup operation.
		const callsBeforeShortcut = await evaluate('window.providerQa.calls.length');
		await pointerClick('[data-view="system"]');
		await evaluate("document.querySelector('[data-detail-target=backup-recovery]').focus()");
		await keypress('Enter', 'Enter', 13);
		expect(await evaluate('document.body.dataset.activeView')).toBe('system');
		expect(await evaluate("!document.querySelector('#backup-recovery').hidden")).toBe(true);
		expect(
			await evaluate("document.activeElement === document.querySelector('#backup-recovery > h2')")
		).toBe(true);
		expect(await evaluate('window.providerQa.calls.length')).toBe(callsBeforeShortcut);
		expect(
			await evaluate("document.querySelector('#view-system > [data-detail-page]:not([hidden])').id")
		).toBe('backup-recovery');
		await capture('system-backup-entry.png');
		await evaluate("document.querySelector('#page-location button').focus()");
		await keypress('Enter', 'Enter', 13);
		await waitRenderer("document.querySelector('#backup-recovery').hidden");
		expect(await evaluate("!document.querySelector('#backup-recovery').hidden")).toBe(false);
		for (const view of ['overview', 'provider', 'connections', 'system']) {
			await command('Emulation.setEmulatedMedia', {
				features: [{ name: 'prefers-color-scheme', value: 'light' }]
			});
			await evaluate(`import('./ui.js').then(({showView})=>showView(${JSON.stringify(view)}))`);
			// Admin's existing palette is fixed dark, including on light OS
			// preference. This exercises the preference without inventing a theme.
			await capture(`${view}-light-preference-desktop.png`);
		}
		await command('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-color-scheme', value: 'dark' }]
		});
		await evaluate("import('./ui.js').then(({showView})=>showView('system'))");
		for (const section of ['installation-details', 'import-export', 'runtime-recovery']) {
			await evaluate(`window.openAdminDetail(${JSON.stringify(section)})`);
			await capture(`system-${section}-desktop.png`);
		}
		for (const view of ['overview', 'provider', 'knowledge', 'connections', 'system']) {
			await evaluate(`import('./ui.js').then(({showView})=>showView(${JSON.stringify(view)}))`);
			if (view === 'knowledge') {
				expect(
					await evaluate("document.querySelector('#active-assistant-name').checkVisibility()")
				).toBe(true);
				expect(await evaluate("document.querySelector('#view-title').textContent")).toBe(
					'Knowledge'
				);
				expect(await evaluate("document.querySelector('#view-description').textContent")).toBe(
					'Browse and manage your assistant’s knowledge with AKM.'
				);
			}
			for (const width of [320, 360, 375, 414, 480, 640, 768, 1024, 1280, 1440]) {
				await command('Emulation.setDeviceMetricsOverride', {
					width,
					height: 900,
					deviceScaleFactor: 1,
					mobile: false
				});
				expect(
					await evaluate(
						'document.documentElement.scrollWidth<=document.documentElement.clientWidth'
					)
				).toBe(true);
				if ([320, 768, 1280].includes(width)) await capture(`${view}-${width}.png`);
			}
		}
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		// Native dialog presentation and Escape/focus containment, without starting
		// vendor sign-in, changing a policy or granting tool access.
		await evaluate(
			`(async()=>{const {bindRemoteEvents}=await import('./remote.js');const {showView}=await import('./ui.js');bindRemoteEvents();showView('connections');window.openAdminDetail('claude-connection');window.openAdminDetail('claude-remote-page');})()`
		);
		await pointerClick('[data-remote-enable="claude"]');
		expect(await evaluate("document.querySelector('#remote-trust').checked")).toBe(false);
		await capture('remote-dialog-desktop.png');
		for (const id of ['remote-cancel', 'remote-begin']) {
			await keypress('Tab', 'Tab', 9);
			expect(await evaluate('document.activeElement.id')).toBe(id);
		}
		await keypress('Tab', 'Tab', 9, 8);
		expect(await evaluate('document.activeElement.id')).toBe('remote-cancel');
		await keypress('Escape', 'Escape', 27);
		expect(await evaluate("document.querySelector('#remote-dialog').open")).toBe(false);
		await evaluate(
			`window.openAdminDetail('advanced-access');document.querySelector('#permissions-dialog').showModal()`
		);
		await capture('permissions-dialog-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 844,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate(
				`(() => { const dialog=document.querySelector('#permissions-dialog');const cancel=document.querySelector('#cancel-permissions');return dialog.scrollWidth <= dialog.clientWidth && cancel.getBoundingClientRect().height >= 44 && getComputedStyle(cancel).fontSize === getComputedStyle(document.querySelector('#cancel-provider-editor')).fontSize;})()`
			)
		).toBe(true);
		await capture('permissions-dialog-320.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});

		expect(await evaluate("document.querySelector('#permissions-dialog').open")).toBe(true);
		for (let index = 0; index < 2; index++) {
			await keypress('Tab', 'Tab', 9);
			expect(
				await evaluate(
					"document.querySelector('#permissions-dialog').contains(document.activeElement)"
				)
			).toBe(true);
		}
		await keypress('Tab', 'Tab', 9, 8);
		expect(
			await evaluate(
				"document.querySelector('#permissions-dialog').contains(document.activeElement)"
			)
		).toBe(true);
		await keypress('Escape', 'Escape', 27);
		expect(await evaluate("document.querySelector('#permissions-dialog').open")).toBe(false);
		await evaluate("document.querySelector('#remote-directory-dialog').showModal()");
		await capture('directory-dialog-desktop.png');
		await keypress('Escape', 'Escape', 27);
		expect(await evaluate("document.querySelector('#remote-directory-dialog').open")).toBe(false);
		await evaluate(`(async()=>{const {state}=await import('./state.js');const {render}=await import('./snapshot.js');
			render(${JSON.stringify(snapshot)},{preserveDirty:false});(await import('./ui.js')).showView('provider');})()`);
		expect(await evaluate("document.querySelector('#provider-default-service').textContent")).toBe(
			'current-service'
		);
		expect(await evaluate("document.querySelector('#provider-default-model').textContent")).toBe(
			'Second model'
		);
		expect(await evaluate("document.querySelector('#provider-editor').hidden")).toBe(true);
		expect(await evaluate("document.querySelector('#provider-saved-accounts').tagName")).toBe(
			'SECTION'
		);
		expect(await count('test')).toBe(0);
		await capture('model-current-unverified.png');
		await pointerClick('[data-view="overview"]');
		await pointerClick('#overview-model-action');
		await pointerClick('#cancel-provider-editor');
		await waitRenderer("document.querySelector('#view-overview').checkVisibility()");
		await pointerClick('[data-view="provider"]');

		await evaluate(
			"window.providerQa.providers.renderProviders({providers:[],inventoryUnavailable:true,configurationIssue:'Preferences were saved, but the current inventory could not be read.',write:{saved:true,effective:'unconfirmed'}})"
		);
		expect(
			await evaluate(
				"document.querySelector('#provider-fields').hidden && document.querySelector('#provider-access-message').checkVisibility()"
			)
		).toBe(true);
		expect(
			await evaluate("document.querySelector('#provider-access-message').textContent")
		).toContain('Preferences were saved');
		await capture('model-inventory-unavailable.png');
		await click('#provider-retry-load');
		expect(
			await evaluate(
				"document.querySelector('#provider-agent-access').hidden && !document.querySelector('#provider-fields').hidden"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#instance-page-header').hidden")).toBe(false);
		await click('#change-provider-model');
		await click('#test-provider');
		expect(
			await evaluate("window.providerQa.calls.filter(call=>call.operation==='test').at(-1)")
		).toEqual({ operation: 'test', provider: 'current-service', model: 'team/second-model' });
		expect(await count('use')).toBe(0);
		await capture('model-current-pass.png');
		await evaluate('window.providerQa.failCheck=true');
		await click('#test-provider');
		expect(
			String(await evaluate("document.querySelector('#provider-status').textContent"))
		).toContain('could not respond');
		await capture('model-current-fail.png');
		await evaluate('window.providerQa.failCheck=false');
		await click('#cancel-provider-editor');
		await click('#add-provider-service');
		await capture('model-service-choices.png');
		await click('[data-provider-shortcut="other"]');
		await value('#provider-search', 'uncommon');
		expect(
			await evaluate(
				"[...document.querySelector('#provider').options].filter(item=>item.value).map(item=>item.value)"
			)
		).toEqual(['uncommon-provider']);
		await evaluate("document.querySelector('#provider-search').focus()");
		await keypress('Tab', 'Tab', 9);
		expect(await evaluate('document.activeElement.id')).toBe('provider');
		await keypress('Tab', 'Tab', 9, 8);
		expect(await evaluate('document.activeElement.id')).toBe('provider-search');
		await value('#provider-search', 'no-such-service');
		expect(await evaluate("document.querySelector('#provider').value")).toBe('');
		expect(
			await evaluate(
				"[...document.querySelector('#provider').options].filter(item=>item.value).length"
			)
		).toBe(0);
		await capture('model-search-empty.png');
		await click('#cancel-provider-editor');
		await click('#add-provider-service');
		await click('[data-provider-shortcut="openai"]');
		expect(await evaluate("document.querySelector('#provider-editor-title').textContent")).toBe(
			'Connect openai'
		);
		expect(await evaluate("document.querySelector('#provider-connection-choice').hidden")).toBe(
			true
		);
		expect(await evaluate("document.querySelector('#provider-account-help').hidden")).toBe(true);
		await capture('model-cloud-key.png');
		const beforeKey = await count('test');
		await value('#provider-key', 'synthetic-key-browser-only');
		await click('#provider-key-submit');
		expect(await count('key')).toBe(1);
		expect(await count('test')).toBe(beforeKey);
		expect(await evaluate("document.querySelector('#provider-key').value")).toBe('');
		expect(await evaluate("document.querySelector('#provider-model-step').hidden")).toBe(false);
		expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
			provider: 'current-service',
			model: 'team/second-model'
		});
		await value('#provider-model', 'first-model', 'change');
		await evaluate("document.querySelector('#provider-model').focus()");
		for (const id of ['load-provider-models', 'provider-model-manual', 'test-provider']) {
			await keypress('Tab', 'Tab', 9);
			expect(await evaluate('document.activeElement.id')).toBe(id);
		}
		await keypress('Enter', 'Enter', 13);
		await idle();
		expect(await evaluate("document.querySelector('#use-provider-model').hidden")).toBe(false);
		expect(await evaluate("document.querySelector('#use-provider-model').disabled")).toBe(false);
		expect(
			await evaluate(
				"!document.querySelector('#provider-badge') || !document.querySelector('#provider-badge').checkVisibility()"
			)
		).toBe(true);
		expect(
			String(await evaluate("document.querySelector('#provider-editor-message').textContent"))
		).not.toMatch(/not.*(?:response.?tested|test)|untested/i);
		expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
			provider: 'current-service',
			model: 'team/second-model'
		});
		await capture('model-tested-explicit-use.png');
		await value('#provider-model', 'team/second-model', 'change');
		// Use does not require a prior response test.
		expect(await evaluate("document.querySelector('#use-provider-model').disabled")).toBe(false);
		await click('#test-provider');
		await evaluate("document.querySelector('#test-provider').focus()");
		expect(
			await evaluate(
				"[...document.querySelectorAll('[data-action-status].progress')].filter(node=>node.checkVisibility()).length"
			)
		).toBe(0);
		await keypress('Tab', 'Tab', 9);
		expect(await evaluate('document.activeElement.id')).toBe('cancel-provider-editor');
		await keypress('Tab', 'Tab', 9);
		expect(await evaluate('document.activeElement.id')).toBe('use-provider-model');
		await keypress('Enter', 'Enter', 13);
		await idle();
		expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
			provider: 'openai',
			model: 'team/second-model'
		});
		expect(await evaluate('window.providerQa.state.currentView')).toBe('provider');
		expect(await evaluate("document.querySelector('#provider-editor').hidden")).toBe(true);
		await capture('model-default-after-use.png');
		for (const preset of ['ollama', 'lmstudio', 'llama.cpp', 'custom']) {
			await click('#add-provider-service');
			expect(
				await evaluate(
					"[...document.querySelectorAll('#view-provider > [data-action-status]')].filter(node=>node.checkVisibility()).length"
				)
			).toBe(0);
			await click(`[data-provider-shortcut="${preset}"]`);
			expect(await evaluate("document.querySelector('#provider-base-url').value")).toBe('');
			await value('#provider-endpoint-name', `QA ${preset}`);
			await value('#provider-base-url', 'not a url');
			await click('#provider-details-next');
			expect(await evaluate('window.providerQa.state.providerEditor.stage')).toBe('details');
			expect(await evaluate('document.activeElement.id')).toBe('provider-base-url');
			await value('#provider-base-url', 'http://localhost:1234/v1');
			expect(
				await evaluate("document.querySelector('#provider-local-url-help').checkVisibility()")
			).toBe(true);
			await value('#provider-base-url', 'http://192.0.2.30:1234/v1');
			expect(await evaluate("document.querySelector('#provider-local-url-help').hidden")).toBe(
				true
			);
			expect(await evaluate("document.querySelector('#provider-connection-choice').hidden")).toBe(
				true
			);
			if (preset === 'ollama') await value('#provider-endpoint-key', 'synthetic-fixture-key');
			await capture(`model-${preset}-endpoint.png`);
			await click('#provider-details-next');
			if (preset === 'ollama') {
				expect(String(await evaluate('JSON.stringify(history.state)'))).not.toContain(
					'synthetic-fixture-key'
				);
				await evaluate(
					"new Promise(resolve=>{window.addEventListener('popstate',()=>setTimeout(resolve,0),{once:true});history.back()})"
				);
				await waitRenderer("window.providerQa.state.providerEditor?.stage === 'details'");
				expect(await evaluate('window.providerQa.state.providerEditor.stage')).toBe('details');
				expect(await evaluate("document.querySelector('#provider-endpoint-key').value")).toBe(
					'synthetic-fixture-key'
				);
				await evaluate(
					"new Promise(resolve=>{window.addEventListener('popstate',()=>setTimeout(resolve,0),{once:true});history.forward()})"
				);
				await waitRenderer("window.providerQa.state.providerEditor?.stage === 'model'");
				expect(await evaluate('window.providerQa.state.providerEditor.stage')).toBe('model');
			}
			const beforeTest = await count('test');
			const beforeSave = await count('endpoint-save');
			await click('#load-provider-models');
			expect(await count('test')).toBe(beforeTest);
			expect(await count('endpoint-save')).toBe(beforeSave);
			expect(
				await evaluate(
					"[...document.querySelector('#provider-model').options].map(item=>item.value)"
				)
			).toContain('team/local-model');
			await value('#provider-model', 'team/local-model', 'change');
			if (preset === 'custom') await evaluate('window.providerQa.failCheck=true');
			await click('#save-provider-endpoint');
			expect(await count('test')).toBe(beforeTest);
			await click('#test-provider');
			expect(await count('endpoint-save')).toBe(beforeSave + 1);
			expect(
				await evaluate(
					"[...document.querySelectorAll('[data-action-status].progress')].filter(node=>node.checkVisibility()).length"
				)
			).toBe(0);
			expect(
				await evaluate("window.providerQa.calls.filter(call=>call.operation==='test').at(-1).model")
			).toBe('team/local-model');
			expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
				provider: 'openai',
				model: 'team/second-model'
			});
			if (preset === 'custom') {
				expect(
					String(await evaluate("document.querySelector('#provider-editor-message').textContent"))
				).toContain('saved');
				expect(await evaluate("document.querySelector('#use-provider-model').disabled")).toBe(
					false
				);
				await capture('model-custom-saved-response-failed.png');
				await evaluate('window.providerQa.failCheck=false');
			}
			await click('#cancel-provider-editor');
		}
		await capture('model-saved-setups.png');
		await click('[data-provider-id=custom][data-provider-action=edit]');
		expect(
			await evaluate(
				"document.querySelector('#provider-connection-choice').hidden && document.querySelector('#provider-service-back').hidden"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#provider-editor-title').textContent")).toBe(
			'Edit QA custom'
		);
		await capture('model-custom-endpoint-edit.png');
		await click('#provider-details-next');
		expect(await evaluate("document.querySelector('#provider-editor-actions').hidden")).toBe(true);
		await click('#cancel-provider-editor');
		await click('[data-provider-id=orphan][data-provider-action=edit]');
		expect(
			await evaluate(
				"!!document.querySelector('[data-provider-id=orphan][data-provider-action=auth]')"
			)
		).toBe(true);
		const beforeRemove = await count('remove');
		await click('[data-provider-id=orphan][data-provider-action=auth]');
		expect(await count('remove')).toBe(beforeRemove);
		await evaluate('window.providerQa.confirmRemoval=true');
		await click('[data-provider-id=orphan][data-provider-action=auth]');
		expect(
			await evaluate("window.providerQa.calls.filter(call=>call.operation==='remove').at(-1)")
		).toEqual({ operation: 'remove', provider: 'orphan' });
		await click('[data-provider-id=ollama][data-provider-action=edit]');
		expect(await evaluate("document.querySelector('#provider-endpoint-id').readOnly")).toBe(true);
		await evaluate("document.querySelector('#provider-endpoint-id').focus()");
		await command('Input.insertText', { text: 'cannot-change-existing-id' });
		expect(await evaluate("document.querySelector('#provider-endpoint-id').value")).toBe('ollama');
		await value('#provider-base-url', 'http://192.0.2.31:1234/v1');
		await click('#provider-details-next');
		await value('#provider-model', 'team/local-model', 'change');
		await click('#save-provider-endpoint');
		await click('#test-provider');
		expect(
			await evaluate(
				"window.providerQa.calls.filter(call=>call.operation==='endpoint-save').at(-1).url"
			)
		).toBe('http://192.0.2.31:1234/v1');
		await click('#cancel-provider-editor');
		await evaluate(
			"import('./providers.js').then(({renderProviderAccounts})=>renderProviderAccounts())"
		);
		await click('[data-provider-id=ollama][data-provider-action=edit]');
		expect(
			await evaluate(
				"[...document.querySelectorAll('[data-provider-id]')].map(item=>({id:item.dataset.providerId,action:item.dataset.providerAction}))"
			)
		).toContainEqual({ id: 'ollama', action: 'endpoint' });
		await click('[data-provider-id=ollama][data-provider-action=endpoint]');
		expect(
			await evaluate("window.providerQa.calls.filter(call=>call.operation==='remove').at(-1)")
		).toEqual({ operation: 'remove', provider: 'ollama', endpoint: true });
		expect(String(await evaluate('window.providerQa.confirmations.at(-1)'))).toContain('Disable');
		expect(
			await evaluate("window.providerQa.settings.providers.find(item=>item.id==='ollama').disabled")
		).toBe(true);
		expect(
			await evaluate(
				"window.providerQa.settings.providers.find(item=>item.id==='ollama').authenticated"
			)
		).toBe(true);
		expect(
			await evaluate(
				"window.providerQa.settings.providers.find(item=>item.id==='ollama').endpoint.url"
			)
		).toBe('http://192.0.2.31:1234/v1');
		expect(
			String(
				await evaluate(
					"document.querySelector('[data-provider-id=ollama]').closest('li').textContent"
				)
			)
		).toContain('Disabled');
		expect(
			await evaluate(
				"!!document.querySelector('[data-provider-id=ollama][data-provider-action=endpoint]')"
			)
		).toBe(false);
		await capture('model-endpoint-disabled.png');
		await click('[data-provider-id=ollama][data-provider-action=edit]');
		await click('#provider-details-next');
		await click('#load-provider-models');
		await value('#provider-model', 'team/local-model', 'change');
		expect(
			String(await evaluate("document.querySelector('#save-provider-endpoint').textContent"))
		).toContain('re-enable');
		expect(await evaluate("document.querySelector('#use-provider-model').disabled")).toBe(true);
		const beforeEnable = await count('endpoint-save');
		await click('#save-provider-endpoint');
		await click('#test-provider');
		expect(await count('endpoint-save')).toBe(beforeEnable + 1);
		expect(
			await evaluate("window.providerQa.settings.providers.find(item=>item.id==='ollama').disabled")
		).toBe(false);
		expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
			provider: 'openai',
			model: 'team/second-model'
		});
		await capture('model-endpoint-reenabled-tested.png');
		await evaluate('window.providerQa.rejectUse=true');
		await click('#use-provider-model');
		expect(await evaluate("document.querySelector('#provider-editor').hidden")).toBe(false);
		expect(await evaluate("document.querySelector('#use-provider-model').disabled")).toBe(false);
		expect(await evaluate('window.providerQa.settings.currentModel')).toEqual({
			provider: 'openai',
			model: 'team/second-model'
		});
		expect(
			String(await evaluate("document.querySelector('#provider-editor-message').textContent"))
		).toContain('did not confirm this model as its default');
		await capture('model-default-use-refused.png');
		await evaluate('window.providerQa.rejectUse=false');
		await click('#cancel-provider-editor');
		await click('#add-provider-service');
		await click('[data-provider-shortcut="other"]');
		await value('#provider-search', 'oauth-provider');
		await value('#provider', 'oauth-provider', 'change');
		await capture('model-oauth-before-signin.png');
		await click('#start-provider-oauth');
		expect(
			await evaluate(
				"document.querySelector('#provider-details-actions').hidden && document.querySelector('#provider-oauth-help').hidden"
			)
		).toBe(true);
		expect(await evaluate('!!window.providerQa.state.activeOAuth')).toBe(true);
		expect(await evaluate("document.querySelector('#provider-method').disabled")).toBe(true);
		await capture('model-oauth-pending.png');
		await value('#oauth-code', 'synthetic-authorization-code');
		const beforeOauth = await count('test');
		await click('#finish-provider-oauth');
		expect(await count('oauth-save')).toBe(1);
		expect(await count('test')).toBe(beforeOauth);
		expect(await evaluate("document.querySelector('#oauth-code').value")).toBe('');
		expect(await evaluate("document.querySelector('#provider-model-step').hidden")).toBe(false);
		await click('#cancel-provider-editor');
		await evaluate(
			"(async()=>{window.providerQa.setup=true;const {refresh}=await import('./snapshot.js');await refresh();})()"
		);
		await click('#test-current-model');
		expect(await evaluate("document.querySelector('#finish-provider-setup').hidden")).toBe(false);
		await capture('model-setup-explicit-continue.png');
		await evaluate("document.querySelector('#change-provider-model').focus()");
		for (const id of ['test-current-model', 'finish-provider-setup']) {
			await keypress('Tab', 'Tab', 9);
			expect(await evaluate('document.activeElement.id')).toBe(id);
		}
		await keypress('Enter', 'Enter', 13);
		await idle();
		expect(await evaluate('window.providerQa.state.currentView')).toBe('overview');
		// Mobile wayfinding: primary tabs stay reachable, revisiting a tab keeps
		// the user's place, and choosing an existing connection stays in the model task.
		for (const width of [320, 390]) {
			await command('Emulation.setDeviceMetricsOverride', {
				width,
				height: 844,
				deviceScaleFactor: 1,
				mobile: false
			});
			await pointerClick('[data-view="provider"]');
			await pointerClick('#change-provider-model');
			expect(
				await evaluate(`(() => {
					const footer=document.querySelector('.provider-task-actions');
					return footer.contains(document.querySelector('#cancel-provider-editor')) &&
						footer.contains(document.querySelector('#use-provider-model')) &&
						!footer.contains(document.querySelector('#test-provider')) &&
						getComputedStyle(footer).position === 'static' &&
						document.querySelector('#provider-details-footer').hidden &&
						!document.querySelector('#provider-model-commit').hidden;
				})()`)
			).toBe(true);
			expect(
				await evaluate("document.querySelector('#provider-model-connection').checkVisibility()")
			).toBe(true);
			// Shared roles must remain readable rather than inheriting smaller header/card text.
			expect(
				await evaluate(
					`["#provider-model", "label[for=provider-model]"].every(selector => getComputedStyle(document.querySelector(selector)).fontSize === "16px") && getComputedStyle(document.querySelector('#cancel-provider-editor')).fontSize === getComputedStyle(document.querySelector('#test-provider')).fontSize`
				)
			).toBe(true);
			expect(
				await evaluate(
					`(() => { const button=document.querySelector('#cancel-provider-editor'); const style=getComputedStyle(button); return button.getBoundingClientRect().height >= 44 && style.color === getComputedStyle(document.body).color; })()`
				)
			).toBe(true);
			expect(await evaluate("document.querySelector('#pending-restart')")).toBeNull();
			const modelDraft = await evaluate("document.querySelector('#provider-model').value");
			await pointerClick('[data-view="connections"]');
			await evaluate("window.openAdminDetail('discord-connection')");
			expect(await evaluate("document.querySelector('#page-location').textContent")).toContain(
				'Apps'
			);
			await pointerClick('[data-view="provider"]');
			await pointerClick('#add-provider-service');
			expect(await evaluate("document.querySelector('#provider-model').value")).toBe(modelDraft);
			expect(await evaluate("document.querySelector('#provider-editor').checkVisibility()")).toBe(
				true
			);
			await pointerClick('[data-view="connections"]');
			expect(
				await evaluate("document.querySelector('#instance-page-header').checkVisibility()")
			).toBe(true);
			expect(
				await evaluate("document.querySelector('#discord-connection').checkVisibility()")
			).toBe(false);
			await pointerClick('[data-detail-target="discord-connection"]');
			expect(
				await evaluate("document.querySelector('#discord-configuration').checkVisibility()")
			).toBe(true);
			await evaluate('window.scrollTo(0,document.body.scrollHeight)');
			expect(
				await evaluate(
					"[...document.querySelectorAll('#primary-nav button')].every(b=>{const r=b.getBoundingClientRect();return r.height>=44&&r.top>=0&&r.bottom<=innerHeight&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})"
				)
			).toBe(true);
			expect(await evaluate('document.documentElement.scrollWidth<=innerWidth')).toBe(true);
			await pointerClick('[data-view="provider"]');
			await pointerClick('#add-provider-service');
			await capture(`mobile-model-navigation-${width}.png`);
			expect(await evaluate("document.querySelector('#page-location').hidden")).toBe(true);
			await pointerClick('#cancel-provider-editor');
			expect(
				await evaluate("document.querySelector('#provider-current-model').checkVisibility()")
			).toBe(true);
		}
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(
			`(async()=>{const {showView}=await import('./ui.js');showView('provider');window.providerQa.setup=false;window.providerQa.settings.currentModel=undefined;await window.providerQa.providers.loadProviders(false,true);})()`
		);
		await capture('model-no-default.png');
		expect(await evaluate("document.querySelector('#test-current-model').disabled")).toBe(true);
		await click('#add-provider-service');
		await click('[data-provider-shortcut="custom"]');
		await value(
			'#provider-endpoint-name',
			'Long local service name for narrow viewport qualification'
		);
		await value('#provider-base-url', 'http://192.0.2.30:1234/v1');
		await click('#provider-details-next');
		await click('#load-provider-models');
		await value('#provider-model', 'team/long-model-name-with-an-exact-native-id', 'change');
		await evaluate('window.providerQa.failCheck=true');
		await click('#save-provider-endpoint');
		await click('#test-provider');
		await evaluate("document.documentElement.style.fontSize='200%'");
		await command('Emulation.setDeviceMetricsOverride', {
			width: 620,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('model-narrow-200pct-error.png');
		expect(
			await evaluate(
				"!!document.querySelector('#provider-result,#automatic-memory,#agent-timezone')"
			)
		).toBe(false);
		// Reproduce the real installer retry race without Docker or a billed request.
		// Only IPC is controlled; clicks go through Chromium's native pointer events.
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			document.documentElement.style.fontSize='';
			const {state,createAdminState}=await import('./state.js');
			const {renderWelcome,renderInstallationReadiness,bindInstanceEvents}=await import('./instances.js');
			const {bindRuntimeEvents}=await import('./runtime.js');
			Object.assign(state,createAdminState());
			const qa=window.installQa={names:[],reads:0,installs:0,readPending:false,release:null,name:'duplicate-name'};
			const snapshot=()=>({...${JSON.stringify(snapshot)},identity:{ref:{kind:'local-docker',homeDir:'/disposable-installs/'+qa.name},name:qa.name,location:'/disposable-installs/'+qa.name},lifecycle:{state:'known',value:'not-installed',observedAt:'2026-10-22T00:00:00.000Z'},services:{state:'known',value:[],observedAt:'2026-10-22T00:00:00.000Z'},docker:{...${JSON.stringify(snapshot.docker)},homeDir:'/disposable-installs/'+qa.name,config:{...${JSON.stringify(snapshot.docker.config)},deployment:{...${JSON.stringify(snapshot.docker.config.deployment)},projectName:qa.name}},installationReadiness:{ok:true}}});
			state.api={
				installationReadiness:async()=>({ok:true}),
				prepareNewInstance:async value=>{if(qa.readPending)throw Error('Wait for the current operation to finish');qa.name=value.name;qa.names.push(value.name);},
				snapshot:async()=>{if(++qa.reads===2){qa.readPending=true;return new Promise(resolve=>{qa.release=()=>{qa.readPending=false;resolve(snapshot());};});}return snapshot();},
			install:async()=>{if(++qa.installs===1)throw Error('Instance name is already in use.');return {...snapshot(),lifecycle:{state:'known',value:'setup-incomplete',observedAt:'2026-10-22T00:00:00.000Z'},services:{state:'known',value:[{name:'assistant',state:'running',health:'healthy',running:true}],observedAt:'2026-10-22T00:00:00.000Z'}};},
				operation:(name,input,context)=>{const handler=window.qaOps[name];if(!handler)throw Error('Unexpected operation '+name);return handler(input,context);}};
			window.qaOps['agent.providers']=async()=>({providers:[]});
			renderWelcome({defaultInstance:{homeDir:'/disposable-installs/default',available:false},instancesDirectory:'/disposable-installs',recentInstances:[]});
			renderInstallationReadiness({ok:true});bindInstanceEvents();bindRuntimeEvents();
		})()`);
		await pointerClick('#begin-new-instance');
		await value('#install-instance-name', 'duplicate-name');
		await pointerClick('#install');
		await waitRenderer('window.installQa.readPending');
		expect(
			await evaluate(
				"!document.querySelector('#install-section').hidden && document.querySelector('#install').getBoundingClientRect().height>0"
			)
		).toBe(true);
		expect(
			await evaluate(
				"document.querySelector('#install').disabled && document.body.dataset.busy==='true'"
			)
		).toBe(true);
		await capture('install-failure-recovery-busy.png');
		await pointerClick('#install');
		expect(await evaluate('window.installQa.names')).toEqual(['duplicate-name']);
		await evaluate('window.installQa.release(); void 0');
		await waitRenderer(
			"document.body.dataset.busy==='false' && document.querySelector('#install-form [data-action-status][role=alert]')?.checkVisibility()"
		);
		expect(
			await evaluate(
				"document.querySelector('#install-form [data-action-status][role=alert]').textContent"
			)
		).toBe('Instance name is already in use.');
		expect(
			await evaluate(
				"document.querySelector('#notice').hidden && document.querySelector('#install-status').hidden"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#install').disabled")).toBe(false);
		await capture('install-failure-retry-ready.png');
		await value('#install-instance-name', 'distinct-name');
		await pointerClick('#install');
		await waitRenderer(
			"document.body.dataset.busy==='false' && document.body.dataset.phase==='setup_incomplete'"
		);
		expect(await evaluate('window.installQa.names')).toEqual(['duplicate-name', 'distinct-name']);
		expect(await evaluate('window.installQa.installs')).toBe(2);
		expect(await evaluate('window.installQa.reads')).toBe(3);
		await capture('install-distinct-retry-passed.png');
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');const {render}=await import('./snapshot.js');
			state.providersLoaded=true;state.currentView='overview';
			render({...window.overviewQa,
				identity:{ref:{kind:'ssh-docker',connectionId:'krang',remoteHome:'/opt/stacks/agent'},name:'ssh-agent',location:'/opt/stacks/agent'},
				deployment:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{warnings:[],providerLabel:'Krang'}},
				docker:{...window.overviewQa.docker,homeDir:'/opt/stacks/agent',configPath:'/opt/stacks/agent/state/stack.json'}
			});
		})()`);
		for (const view of ['overview', 'provider', 'knowledge', 'connections', 'system']) {
			await pointerClick(`[data-view="${view}"]`);
			await capture(`ssh-${view}-desktop.png`);
		}
		expect(await evaluate("document.querySelector('#provider-fields').disabled")).toBe(false);
		expect(await evaluate("document.querySelector('#transfer-fields').disabled")).toBe(false);
		await evaluate(
			`(async()=>{const {state}=await import('./state.js');state.currentSnapshot.operations['host.logs']={support:'supported',availability:{state:'ready'}};window.logQa=[];window.qaOps['host.logs']=async options=>{window.logQa.push(options??null);return 'Synthetic logs';};window.openAdminDetail('recent-logs');})()`
		);
		await click('#load-logs');
		expect(await evaluate('window.logQa.at(-1)')).toEqual({ tail: 250 });
		// Every hosting connection uses the same actual screens. This deliberately does
		// not qualify SSH/Azure connectivity or any native account/deployment.
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');
			const {render}=await import('./snapshot.js');
			window.qaOps['agent.providers']=async()=>{throw Error('Remote view attempted local provider discovery');};
			state.currentView='overview';
			render({
				identity:{ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/example/resourceGroups/agents/providers/Microsoft.App/containerApps/agent'},name:'cloud-agent',location:'/subscriptions/example/resourceGroups/agents/providers/Microsoft.App/containerApps/agent'},
				lifecycle:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:'deployed'},
				deployment:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{providerLabel:'Azure Container Apps · experimental',state:'Scaled to zero',clientUrl:'https://agent.example.com',containers:[{name:'assistant',image:'fwdslsh/fhold-assistant:${FH_RUNTIME_VERSION}'}],logSources:[{type:'system',label:'Platform'},{type:'console',label:'Agent console'}],warnings:[]}},
				services:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:[]},
				operations:{'host.start':{support:'supported',availability:{state:'ready'}},'host.stop':{support:'supported',availability:{state:'ready'}},'host.restart':{support:'unsupported',reason:'Ordered replacement uses deployment tooling.'},'host.logs':{support:'supported',availability:{state:'ready'}},'agent.providers':{support:'unsupported',reason:'Connect to the agent first.'},'agent.connect':{support:'unsupported',reason:'Use the deployment address.'},'agent.remote':{support:'unsupported',reason:'Connect to the agent first.'},'data.backup':{support:'unsupported',reason:'No local instance folder.'},'data.restoreData':{support:'unsupported',reason:'No local instance folder.'},'data.restoreInstance':{support:'unsupported',reason:'No local instance folder.'},'host.deployment.update':{support:'unsupported',reason:'Managed by the deployment platform.'}},
				pendingChanges:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{pending:false}},
				agent:{access:{state:'not-inspected',reason:'Connect explicitly.'},account:{state:'not-inspected',reason:'Connect explicitly.'},models:{state:'not-inspected',reason:'Connect explicitly.'},readiness:{state:'not-inspected',reason:'Connect explicitly.'}},
				apps:{config:{state:'not-inspected',reason:'Not managed through this connection.'},connections:{state:'not-inspected',reason:'Connect explicitly.'},status:{state:'not-inspected',reason:'Not managed through this connection.'}},
				data:{recovery:{state:'not-inspected',reason:'Not managed through this connection.'}}
			});
		})()`);
		expect(
			await evaluate(
				"!document.querySelector('#view-overview').hidden && !document.querySelector('#mobile-navigation').hidden"
			)
		).toBe(true);
		expect(
			await evaluate(
				"document.querySelector('#restart-stack').disabled && document.querySelector('#restart-stack').hidden"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#update-stack').disabled")).toBe(true);
		expect(await evaluate("document.querySelector('#active-assistant-name').textContent")).toBe(
			'cloud-agent · cloud'
		);
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');
			const {bindHostingEvents}=await import('./hosting.js');
			window.hostingQa={actions:0,approved:false,dialogFails:true};
			state.api.confirmRestart=async()=>{if(window.hostingQa.dialogFails) throw Error('Native confirmation unavailable'); return window.hostingQa.approved;};
			state.api.action=async()=>{window.hostingQa.actions++;return {snapshot:{...state.currentSnapshot,deployment:{...state.currentSnapshot.deployment,value:{...state.currentSnapshot.deployment.value,warnings:['Azure accepted start. Agent readiness remains unverified.']}}},outcome:{state:'submitted',step:'start',message:'Azure accepted start. Agent readiness remains unverified.'}};};
			bindHostingEvents();
		})()`);
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#start-stack');
		expect(await evaluate("document.querySelector('#notice-message').textContent")).toBe(
			'Native confirmation unavailable'
		);
		expect(await evaluate('document.body.dataset.busy')).toBe('false');
		await evaluate('window.hostingQa.dialogFails=false');
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#start-stack');
		expect(await evaluate('window.hostingQa.actions')).toBe(0);
		await evaluate('window.hostingQa.approved=true');
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#start-stack');
		expect(await evaluate('window.hostingQa.actions')).toBe(1);
		expect(await evaluate("document.querySelector('#notice-message').textContent")).toBe(
			'submitted: Azure accepted start. Agent readiness remains unverified.'
		);
		expect(
			await evaluate("document.querySelector('#runtime-status-detail').textContent")
		).toContain('readiness remains unverified');
		await capture('aca-overview-desktop.png');
		const expectedNavigation = ['overview', 'provider', 'knowledge', 'connections', 'system'];
		expect(
			await evaluate(
				"[...document.querySelectorAll('[data-view]')].map(button=>button.dataset.view)"
			)
		).toEqual(expectedNavigation);
		expect(
			await evaluate(`({
			navigation:[...document.querySelectorAll('[data-view]')].map(button=>button.dataset.view),
			apps:[...document.querySelectorAll('[data-connection-app]')].map(app=>app.dataset.connectionApp),
			system:[...document.querySelectorAll('#view-system > [data-detail-page]')].map(section=>section.id)
		})`)
		).toEqual(managementStructure);
		for (const view of ['provider', 'knowledge', 'connections', 'system']) {
			await pointerClick(`[data-view="${view}"]`);
			expect(await evaluate(`!document.querySelector('#view-${view}').hidden`)).toBe(true);
			await capture(`aca-${view}-desktop.png`);
		}
		expect(
			await evaluate(
				"!document.querySelector('#open-knowledge') && !document.querySelector('#knowledge-fields-unavailable').hidden"
			)
		).toBe(true);
		await evaluate(
			"window.openAdminDetail('backup-recovery'); window.openAdminDetail('import-export')"
		);
		await value('#log-source', 'console');
		await click('#load-logs');
		expect(await evaluate('window.logQa.at(-1)')).toEqual({ tail: 250, type: 'console' });
		expect(
			await evaluate(
				"!document.querySelector('#transfer-fields').checkVisibility() && document.querySelector('#transfer-fields-unavailable').checkVisibility()"
			)
		).toBe(true);
		await capture('aca-export-unavailable.png');
		await pointerClick('[data-view="provider"]');
		expect(
			await evaluate(
				"document.querySelector('#provider-fields').hidden && !document.querySelector('#provider-agent-access').hidden"
			)
		).toBe(true);
		await click('#add-provider-service');
		expect(await evaluate("document.querySelector('#provider-editor').hidden")).toBe(true);
		await evaluate("document.querySelector('#add-provider-service').focus()");
		expect(await evaluate("document.activeElement.id==='add-provider-service'")).toBe(false);
		await pointerClick('[data-view="connections"]');
		await pointerClick('[data-detail-target=discord-connection]');
		expect(
			await evaluate(
				"!document.querySelector('#discord-fields').checkVisibility() && document.querySelector('#discord-fields-unavailable').checkVisibility()"
			)
		).toBe(true);
		await capture('aca-discord-unavailable.png');
		await pointerClick('[data-view="overview"]');
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#restart-stack');
		expect(await evaluate('window.hostingQa.actions')).toBe(1);
		await command('Emulation.setDeviceMetricsOverride', {
			width: 620,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('aca-overview-narrow.png');
		for (const width of [320, 620, 1120]) {
			await command('Emulation.setDeviceMetricsOverride', {
				width,
				height: 900,
				deviceScaleFactor: 1,
				mobile: false
			});
			for (const view of ['overview', 'provider', 'knowledge', 'connections', 'system']) {
				await evaluate(`import('./ui.js').then(({showView})=>showView('${view}'))`);
				expect(
					await evaluate(
						`(() => {
							const width = document.documentElement.clientWidth;
							if (document.documentElement.scrollWidth <= width) return [];
							return [...document.querySelectorAll('body *')].filter(el => {
								const r = el.getBoundingClientRect();
								return r.width > 0 && r.right > width + 1;
							}).map(el => ({view: document.body.dataset.activeView, width, tag: el.tagName, id: el.id, className: el.className, right: el.getBoundingClientRect().right})).slice(-12);
						})()`
					)
				).toEqual([]);
				await capture(`aca-${view}-${width}.png`);
			}
		}
		await evaluate("document.documentElement.style.fontSize='200%'");
		await capture('aca-system-200pct.png');
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await evaluate("document.documentElement.style.fontSize=''");
		await evaluate("import('./ui.js').then(({showView})=>showView('overview'))");
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');
			const {render}=await import('./snapshot.js');
			render({...state.currentSnapshot,
				identity:{ref:{kind:'ssh-docker',connectionId:'lab',remoteHome:'/opt/stacks/agent'},name:'cloud-agent',location:'/opt/stacks/agent'},
				deployment:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{warnings:[],providerLabel:'lab'}},
				services:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:[{name:'assistant',state:'running',health:'healthy'}]},
				operations:{...state.currentSnapshot.operations,'host.restart':{support:'supported',availability:{state:'ready'}}},
				pendingChanges:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{pending:true}},
				docker:{...window.overviewQa.docker,homeDir:'/opt/stacks/agent',configPath:'/opt/stacks/agent/state/stack.json',pendingRestart:{required:true}}
			});
		})()`);
		expect(await evaluate("!document.querySelector('#runtime-pending-note').hidden")).toBe(true);
		expect(await evaluate("document.querySelector('#active-assistant-name').textContent")).toBe(
			'cloud-agent · lab'
		);
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#restart-stack');
		expect(await evaluate('window.hostingQa.actions')).toBe(2);
		expect(
			await evaluate(
				"!document.querySelector('#runtime-services').hidden && !document.querySelector('#runtime-pending-note').hidden"
			)
		).toBe(true);
		// App settings is a page, independent of the selected remote/local instance.
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');
			const {bindAdminSettingsEvents,openAdminSettings}=await import('./settings.js');
			window.appQa={snapshot:{settings:{updates:{channel:'stable',automatic:true}},update:{version:'0.3.261001-beta',supported:true,phase:'idle'}},installs:0,saves:[],failSave:false};
			state.api.appSettings=async()=>structuredClone(window.appQa.snapshot);
			state.api.saveAppSettings=async settings=>{window.appQa.saves.push(structuredClone(settings));if(window.appQa.failSave)throw Error('Unable to save update preferences.');window.appQa.snapshot.settings=settings;return structuredClone(window.appQa.snapshot);};
			state.api.onAppUpdate=listener=>{window.appQa.emit=listener;return()=>{};};
			state.api.checkAppUpdate=async()=>{window.appQa.snapshot.update={...window.appQa.snapshot.update,phase:'ready',availableVersion:'0.3.261002-beta'};return structuredClone(window.appQa.snapshot);};
			state.api.installAppUpdate=async()=>{window.appQa.installs++;};
			state.api.desktopStatus=async()=>({supported:true,installed:false,replacesExistingCopy:false,runningInstalledCopy:false,appImage:'/test/fhold-admin.AppImage',version:'0.3.261001-beta'});
			state.api.installDesktop=async()=>({supported:true,installed:true,replacesExistingCopy:true,runningInstalledCopy:false,appImage:'/test/fhold-admin.AppImage',version:'0.3.261001-beta'});
			window.connectionQa={connections:[{kind:'local-docker',id:'local',label:'This computer'},{kind:'ssh-docker',id:'krang',label:'Krang',host:'krang',roots:[]}],saved:0,removed:0,repair:0,approve:false,checkFails:true};const qa=window.connectionQa;
			state.api.hostingConnections=async()=>structuredClone(qa.connections);
			state.api.hostingSaveConnection=async value=>{qa.saved++;qa.connections.push(value);return value;};
			state.api.hostingUpdateConnection=async(id,value)=>{qa.saved++;qa.connections=qa.connections.map(item=>item.id===id?value:item);return value;};
			state.api.hostingRemoveConnection=async id=>{if(!qa.approve)return false;qa.removed++;qa.connections=qa.connections.filter(item=>item.id!==id);return true;};
			state.api.hostingCheckConnection=async()=>({ok:!qa.checkFails,instances:[],checks:[{name:'SSH',ok:true,detail:'Connected to krang.'},{name:'Management helper',ok:!qa.checkFails,detail:qa.checkFails?'Cache needs writable executable storage.':'Helper ready.'}]});
			state.api.hostingFeatures=async()=>({installation:true,directory:true});
			state.api.hostingInstances=async()=>{throw Error('SSH sign-in failed. Review native SSH configuration.');};
			bindAdminSettingsEvents();await openAdminSettings('connections');
		})()`);
		expect(
			await evaluate(
				"!document.querySelector('#admin-settings').hidden && document.body.dataset.adminSettings==='true'"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#admin-update-channel').value")).toBe('stable');
		expect(await evaluate("document.querySelector('#admin-desktop-install').textContent")).toBe(
			'Add to application menu'
		);
		await click('#admin-desktop-install');
		expect(await evaluate("document.querySelector('#admin-desktop-install').textContent")).toBe(
			'Replace menu copy with 0.3.261001-beta'
		);
		expect(await evaluate("document.querySelector('#admin-desktop-status').textContent")).toContain(
			'may be newer'
		);
		expect(await evaluate("document.querySelector('#app-shell').inert")).toBe(true);
		expect(
			await evaluate("document.querySelector('#hosting-manager').closest('#admin-settings')!==null")
		).toBe(true);
		await capture('admin-settings-stable-desktop.png');
		await evaluate("document.querySelector('#admin-settings-back').focus()");
		await keypress('Tab', 'Tab', 9);
		expect(await evaluate('document.activeElement.id')).toBe('hosting-new');
		for (const label of ['Edit Krang', 'Check Krang']) {
			await keypress('Tab', 'Tab', 9);
			expect(await evaluate('document.activeElement.getAttribute("aria-label")')).toBe(label);
		}
		for (const id of [
			'admin-desktop-install',
			'admin-update-channel',
			'admin-update-automatic',
			'admin-update-check'
		]) {
			await keypress('Tab', 'Tab', 9);
			expect(await evaluate('document.activeElement.id')).toBe(id);
			if (id === 'admin-desktop-install') {
				await keypress('Tab', 'Tab', 9);
				expect(
					await evaluate(
						"document.activeElement === document.querySelector('#admin-desktop-section details > summary')"
					)
				).toBe(true);
			}
		}
		await value('#admin-update-channel', 'beta', 'change');
		await waitRenderer(
			"window.appQa.snapshot.settings.updates.channel==='beta' && !document.querySelector('#admin-update-channel').disabled"
		);
		expect(await evaluate('window.appQa.snapshot.settings.updates.channel')).toBe('beta');
		expect(await evaluate("document.querySelector('#admin-updates-save')")).toBeNull();
		await pointerClick('#admin-update-automatic');
		await waitRenderer(
			"window.appQa.snapshot.settings.updates.automatic===false && !document.querySelector('#admin-update-automatic').disabled"
		);
		expect(await evaluate('window.appQa.saves.at(-1)')).toEqual({
			updates: { channel: 'beta', automatic: false }
		});
		await evaluate('window.appQa.failSave=true');
		await value('#admin-update-channel', 'alpha', 'change');
		await waitRenderer(
			"document.querySelector('#admin-settings-message').getAttribute('role')==='alert' && !document.querySelector('#admin-update-channel').disabled"
		);
		expect(await evaluate("document.querySelector('#admin-update-channel').value")).toBe('beta');
		expect(await evaluate('window.appQa.snapshot.settings.updates')).toEqual({
			channel: 'beta',
			automatic: false
		});
		expect(await evaluate("document.querySelector('#admin-settings-message').textContent")).toBe(
			'Unable to save update preferences.'
		);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#admin-settings [role=alert]')].filter(element=>element.checkVisibility()).length"
			)
		).toBe(1);
		expect(await evaluate("document.querySelector('#admin-update-status').hidden")).toBe(true);
		await capture('admin-settings-save-failed.png');
		await evaluate('window.appQa.failSave=false');
		await pointerClick('#admin-update-automatic');
		await waitRenderer(
			"window.appQa.snapshot.settings.updates.automatic===true && !document.querySelector('#admin-update-automatic').disabled"
		);
		expect(
			await evaluate("document.querySelector('#admin-settings-message').getAttribute('role')")
		).toBe('status');
		await click('#admin-update-check');
		expect(await evaluate("document.querySelector('#admin-update-install').hidden")).toBe(false);
		expect(await evaluate('window.appQa.installs')).toBe(0);
		await capture('admin-settings-update-ready.png');
		await click('#admin-update-install');
		expect(await evaluate('window.appQa.installs')).toBe(1);
		await click('button[aria-label="Check Krang"]');
		expect(
			await evaluate("document.querySelector('#hosting-manager-status').textContent")
		).toContain('needs attention');
		expect(await evaluate("document.querySelector('#hosting-check-details button')===null")).toBe(
			true
		);
		await evaluate('window.connectionQa.checkFails=false');
		await click('button[aria-label="Check Krang"]');
		expect(
			await evaluate("document.querySelector('#hosting-manager-status').textContent")
		).toContain('ready');
		await pointerClick('button[aria-label="Edit Krang"]');
		expect(
			await evaluate(
				"!document.querySelector('#hosting-manager-list').checkVisibility() && !document.querySelector('#admin-desktop-section').checkVisibility() && !document.querySelector('#admin-updates-form').checkVisibility()"
			)
		).toBe(true);
		await pointerClick('#hosting-edit-cancel');
		expect(await evaluate('document.activeElement.getAttribute("aria-label")')).toBe('Edit Krang');
		await pointerClick('button[aria-label="Edit Krang"]');
		await capture('hosting-connection-editor-desktop.png');
		expect(await evaluate("document.querySelector('#hosting-id').readOnly")).toBe(true);
		await value('#hosting-label', 'Krang lab');
		await value('#hosting-roots', '/opt/stacks');
		await click('#hosting-save');
		expect(await evaluate('document.activeElement.getAttribute("aria-label")')).toBe(
			'Edit Krang lab'
		);
		expect(
			await evaluate('window.connectionQa.connections.find(item=>item.id==="krang").roots')
		).toEqual(['/opt/stacks']);
		await capture('hosting-connections-desktop.png');
		await click('button[aria-label="Edit Krang lab"]');
		await click('#hosting-remove');
		expect(await evaluate('window.connectionQa.removed')).toBe(0);
		await click('#hosting-edit-cancel');
		await click('#hosting-new');
		await value('#hosting-label', 'Second host');
		await value('#hosting-host', 'second');
		await click('#hosting-save');
		expect(
			await evaluate('window.connectionQa.connections.find(item=>item.id==="second-host").host')
		).toBe('second');
		await evaluate('window.connectionQa.approve=true');
		await click('button[aria-label="Edit Second host"]');
		await click('#hosting-remove');
		expect(await evaluate('window.connectionQa.removed')).toBe(1);
		await evaluate(
			`window.connectionQa.setupCalls=[]; window.providerQa.state.api.hostingSetup=async input=>{window.connectionQa.setupCalls.push(input);return input.action==='sign-in'?undefined:input.field==='subscriptionId'?[{value:'synthetic-subscription',label:'Test subscription'}]:[{value:'test-rg',label:'Test group'}];}`
		);
		await click('#hosting-new');
		await value('#hosting-label', 'Azure test');
		await value('#hosting-provider', 'azure-container-apps', 'change');
		expect(
			await evaluate("window.connectionQa.setupCalls.some(call=>call.field==='subscriptionId')")
		).toBe(true);
		expect(
			await evaluate(
				`document.querySelector('#hosting-subscription option[value="synthetic-subscription"]')!==null`
			)
		).toBe(true);
		await value('#hosting-subscription', 'synthetic-subscription', 'change');
		await value('#hosting-group', 'test-rg', 'change');
		await click('#hosting-sign-in');
		expect(
			await evaluate(
				`window.connectionQa.setupCalls.slice(-3).map(call=>call.action==='sign-in'?call.action:call.field)`
			)
		).toEqual(['sign-in', 'subscriptionId', 'resourceGroup']);
		expect(await evaluate("document.querySelector('#hosting-group').value")).toBe('test-rg');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('hosting-azure-320.png');
		await click('#hosting-edit-cancel');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 620,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('hosting-connections-narrow.png');
		await evaluate("document.documentElement.style.fontSize='200%'");
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('admin-settings-narrow-200pct.png');
		await evaluate("document.documentElement.style.fontSize=''");
		await click('#admin-settings-back');
		expect(
			await evaluate(
				"document.querySelector('#admin-settings').hidden && !document.querySelector('#app-shell').inert"
			)
		).toBe(true);
		expect(
			await evaluate(
				"document.querySelector('#open-hosting')===null && document.querySelector('#connect-host')===null"
			)
		).toBe(true);
		// Walk the flat library and creation/import controls. Only native IPC is a fixture;
		// no host, selected instance, container or user directory is changed.
		await evaluate(`(async()=>{
			const {state,createAdminState}=await import('./state.js');const {renderWelcome}=await import('./instances.js');
			const {bindInstanceRestoreEvents}=await import('./backup.js');
			const api=state.api;Object.assign(state,createAdminState());state.api=api;
			window.instanceQa={opens:[],prepares:[],imports:0,confirmations:0,discoveries:[],approve:false};const qa=window.instanceQa;
			state.api.installationReadiness=async()=>({ok:true});
			state.api.hostingInstances=async id=>{qa.discoveries.push(id);return [{name:id==='local'?'april':'lab-agent',location:id==='local'?'/home/user/fhold/instances/april':'/opt/stacks/lab-agent',ref:id==='local'?{kind:'local-docker',connectionId:'local',homeDir:'/home/user/fhold/instances/april'}:{kind:'ssh-docker',connectionId:id,remoteHome:'/opt/stacks/lab-agent'}}];};
			state.api.hostingInfo=async id=>({instancesDirectory:id==='local'?'/home/user/fhold/instances':'/opt/stacks',defaultHome:id==='local'?'/home/user/fhold/instances/default':'/opt/stacks/default'});
			state.api.provisioningOptions=async id=>({kind:'directory',...await state.api.hostingInfo(id),config:window.overviewQa.docker.config});
			state.api.chooseDirectory=async()=>undefined;
			state.api.openInstance=async target=>{qa.opens.push(target);throw Error('This instance is not available. Choose another instance or check its host connection.');};
			state.api.prepareNewInstance=async target=>{qa.prepares.push(target);};
			window.qaOps['data.restoreInstance']=async input=>{if(input.apply)qa.imports++;return {projectName:'restored-agent',sourceHome:input.sourceHome,destinationHome:'/home/user/fhold/instances/restored-agent',copyCount:142,skipped:[],warnings:['The source export must remain private: it includes sign-ins and access keys.'],digest:'fixture-preview'};};
			state.api.confirmRestart=async()=>{qa.confirmations++;return qa.approve;};
			window.instanceQaWelcome={instancesDirectory:'/home/user/fhold/instances',defaultInstance:{kind:'local',homeDir:'/home/user/fhold/instances/default',available:false},recentInstances:[]};
			state.api.welcome=async()=>window.instanceQaWelcome;
			state.recentInstances=[];renderWelcome(window.instanceQaWelcome);bindInstanceRestoreEvents();
			document.querySelector('#install-instance-name').value='personal-agent';
		})()`);
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await capture('instances-first-use-desktop.png');
		expect(
			await evaluate(
				"!document.querySelector('.library-rail') && !document.querySelector('#instance-refresh')"
			)
		).toBe(true);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#recent-instances .instance-name')].map(el=>el.textContent)"
			)
		).toEqual(['april', 'lab-agent']);
		await value('#instance-search', 'KRANG');
		expect(
			await evaluate(
				"[...document.querySelectorAll('#recent-instances .instance-name')].map(el=>el.textContent)"
			)
		).toEqual(['lab-agent']);
		await capture('instances-host-filter.png');
		await value('#instance-search', 'no such assistant');
		expect(await evaluate("document.querySelector('#instance-empty-title').textContent")).toBe(
			'No matching assistants'
		);
		await value('#instance-search', '');
		expect(
			await evaluate(
				`(async()=>{const card=document.querySelector('#recent-instances button');card.focus();const key=card.dataset.instanceKey;const {renderInstanceLibrary}=await import('./library.js');renderInstanceLibrary();return document.activeElement?.dataset.instanceKey===key;})()`
			)
		).toBe(true);
		// Browsing from a cloud instance preserves its view behind the chooser;
		// finishing discovery must refresh controls, not navigate back to that view.
		await evaluate(`(async()=>{const {state}=await import('./state.js');const {render}=await import('./snapshot.js');render({
			identity:{ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/agent'},name:'cloud-agent',location:'/agent'},
			lifecycle:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:'deployed'},
			deployment:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{warnings:[]}},
			services:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:[]},
			operations:{'host.start':{support:'supported',availability:{state:'ready'}},'host.stop':{support:'supported',availability:{state:'ready'}},'host.restart':{support:'unsupported',reason:'No restart.'},'agent.providers':{support:'unsupported',reason:'Connect first.'}},
			pendingChanges:{state:'known',observedAt:'2026-10-22T00:00:00.000Z',value:{pending:false}},
			agent:{access:{state:'not-inspected',reason:'Connect explicitly.'},account:{state:'not-inspected',reason:'Connect explicitly.'},models:{state:'not-inspected',reason:'Connect explicitly.'},readiness:{state:'not-inspected',reason:'Connect explicitly.'}},
			apps:{config:{state:'not-inspected',reason:'Not managed.'},connections:{state:'not-inspected',reason:'Connect explicitly.'},status:{state:'not-inspected',reason:'Not managed.'}},
			data:{recovery:{state:'not-inspected',reason:'Not managed.'}}
		});state.dirtyForms.add('preferences-form');})()`);
		await evaluate(`(async()=>{const {setBusy}=await import('./ui.js');setBusy(true);})()`);
		expect(await evaluate("document.querySelector('#instance-picker').disabled")).toBe(true);
		await evaluate(`(async()=>{const {setBusy}=await import('./ui.js');setBusy(false);})()`);
		expect(await evaluate("document.querySelector('#instance-picker').disabled")).toBe(false);
		await click('#instance-picker');
		expect(
			await evaluate(
				"!document.querySelector('#instance-welcome').hidden && document.querySelector('#app-shell').hidden"
			)
		).toBe(true);
		expect(
			await evaluate("document.querySelector('#recent-instances .instance-name').textContent")
		).toBe('april');
		expect(
			await evaluate("document.querySelector('#instance-welcome').getAttribute('aria-busy')")
		).not.toBe('true');
		expect(await evaluate('window.providerQa.state.currentSnapshot.identity.name')).toBe(
			'cloud-agent'
		);
		await capture('instances-from-aca-desktop.png');
		await click('#library-back');
		expect(
			await evaluate(
				"document.querySelector('#instance-welcome').hidden && !document.querySelector('#app-shell').hidden"
			)
		).toBe(true);
		expect(await evaluate("window.providerQa.state.dirtyForms.has('preferences-form')")).toBe(true);
		await evaluate(
			`(async()=>{const {state}=await import('./state.js');const {renderWelcome}=await import('./instances.js');state.currentSnapshot=null;state.dirtyForms.clear();renderWelcome(window.instanceQaWelcome);})()`
		);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#instance-create-actions > button')].map(button=>button.id)"
			)
		).toEqual(['begin-new-instance', 'begin-instance-import', 'choose-instance']);
		expect(
			await evaluate(
				"[...document.querySelectorAll('#instance-create-actions > button')].every(button=>button.getBoundingClientRect().height<100)"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#recent-instances .instance-meta')")).toBeNull();
		expect(
			await evaluate(
				"[...document.querySelectorAll('#recent-instances .instance-choice')].every(card=>card.title===card.dataset.homeDir && card.getAttribute('aria-label').includes(card.dataset.homeDir))"
			)
		).toBe(true);
		await click('#choose-instance');
		expect(await evaluate('window.instanceQa.opens.length')).toBe(0);
		await capture('instances-recents-desktop.png');
		await click('#recent-instances button');
		expect(await evaluate('window.instanceQa.opens.at(-1).homeDir')).toBe(
			'/home/user/fhold/instances/april'
		);
		expect(await evaluate("document.querySelector('#instance-preference-warning').hidden")).toBe(
			false
		);
		await capture('instances-open-error.png');
		await value('#instance-search', 'KRANG');
		await click('#recent-instances button');
		expect(await evaluate('window.instanceQa.opens.at(-1).ref')).toEqual({
			kind: 'ssh-docker',
			connectionId: 'krang',
			remoteHome: '/opt/stacks/lab-agent'
		});
		await capture('instances-ssh-open-error.png');
		await click('#begin-new-instance');
		await value('#install-host', 'krang', 'change');
		expect(await evaluate("document.querySelector('#install-home').value")).toBe(
			'/opt/stacks/personal-agent'
		);
		expect(
			await evaluate("document.querySelector('#install-section [data-setup-location]').textContent")
		).toBe('On Krang lab');
		expect(await evaluate('window.instanceQa.prepares.length')).toBe(0);
		await capture('instances-new-ssh-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 620,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('instances-new-ssh-narrow.png');
		await evaluate("document.documentElement.style.fontSize='200%'");
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('instances-new-ssh-200pct.png');
		await evaluate("document.documentElement.style.fontSize=''");
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1120,
			height: 780,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(
			`(async()=>{const {state}=await import('./state.js');const {renderWelcome}=await import('./instances.js');state.installConnection=undefined;renderWelcome(window.instanceQaWelcome);})()`
		);
		await click('#begin-instance-import');
		await click('#import-recover-choice');
		expect(await evaluate("document.querySelector('#instance-restore-back').hidden")).toBe(true);
		await value('#instance-restore-source', '/home/user/fhold/backups/april-export');
		await value('#instance-restore-home', '/home/user/fhold/instances/restored-agent');
		await capture('instances-import-choose-desktop.png');
		await click('#preview-instance-restore');
		expect(await evaluate('window.instanceQa.prepares.at(-1)')).toEqual({
			kind: 'local',
			homeDir: '/home/user/fhold/instances/restored-agent'
		});
		expect(await evaluate("document.querySelector('#instance-import-review').hidden")).toBe(false);
		expect(await evaluate('window.instanceQa.imports')).toBe(0);
		await capture('instances-import-review-desktop.png');
		await click('#apply-instance-restore');
		expect(await evaluate('window.instanceQa.confirmations')).toBe(1);
		expect(await evaluate('window.instanceQa.imports')).toBe(0);
		await click('#instance-restore-back');
		expect(await evaluate("document.querySelector('#instance-restore-source').value")).toBe(
			'/home/user/fhold/backups/april-export'
		);
		expect(await evaluate("document.querySelector('#instance-restore-home').value")).toBe(
			'/home/user/fhold/instances/restored-agent'
		);
		expect(await evaluate("document.querySelector('#apply-instance-restore').disabled")).toBe(true);
		await evaluate(
			`(async()=>{const {state}=await import('./state.js');const {loadSetupHosts}=await import('./hosting.js');window.connectionQa.connections.push({id:'cloud',kind:'azure-container-apps',label:'Cloud test',subscriptionId:'synthetic',resourceGroup:'agents'});state.api.hostingFeatures=async()=>({installation:false,directory:false});await loadSetupHosts('instance-import-host');})()`
		);
		await evaluate('window.confirm=()=>true');
		await value('#instance-import-host', 'cloud', 'change');
		expect(await evaluate("document.querySelector('#instance-import-host').value")).toBe('local');
		expect(
			await evaluate(
				"document.querySelector('#instance-import-section [data-action-status][role=alert]').textContent"
			)
		).toContain('Import is not supported');
		expect(
			await evaluate(
				"document.querySelector('#instance-import-section [data-action-status][role=alert]').checkVisibility() && document.querySelector('#instance-import-status').hidden && document.querySelector('#notice').hidden"
			)
		).toBe(true);
		expect(await evaluate("document.querySelector('#instance-restore-home').value")).toBe(
			'/home/user/fhold/instances/restored-agent'
		);
		await capture('instances-cloud-import-unavailable.png');
		await evaluate(
			"window.providerQa.state.api.hostingFeatures=async id=>({installation:true,directory:id!=='cloud'});window.confirm=()=>false"
		);
		await value('#instance-import-host', 'krang', 'change');
		expect(await evaluate("document.querySelector('#instance-import-host').value")).toBe('local');
		expect(await evaluate("document.querySelector('#instance-restore-source').value")).toBe(
			'/home/user/fhold/backups/april-export'
		);
		await evaluate('window.confirm=()=>true');
		await value('#instance-import-host', 'krang', 'change');
		expect(await evaluate("document.querySelector('#instance-restore-source').value")).toBe('');
		expect(await evaluate("document.querySelector('#instance-restore-home').value")).toBe('');
		expect(await evaluate('window.providerQa.state.instanceRestorePreview')).toBeNull();
		await value('#instance-restore-source', '/opt/backups/export');
		await value('#instance-restore-home', '/opt/stacks/restored-agent');
		await click('#preview-instance-restore');
		expect(await evaluate('window.instanceQa.prepares.at(-1)')).toEqual({
			kind: 'hosted',
			ref: { kind: 'ssh-docker', connectionId: 'krang', remoteHome: '/opt/stacks/restored-agent' }
		});
		expect(await evaluate('window.instanceQa.imports')).toBe(0);
		await capture('instances-import-ssh-review.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1060,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			const {state}=await import('./state.js'); const {renderWelcome}=await import('./instances.js');
			window.cloudInstallQa={previews:[],installs:[],connections:[]};
			state.api.hostingFeatures=async()=>({installation:true,directory:false});
			state.api.provisioningOptions=async()=>({kind:'azure-container-apps',location:'centralus',timezone:'America/Chicago',image:'fwdslsh/fhold-assistant:0.4.1001',environments:[],storageAccounts:[]});
			state.api.provisioningPreview=async input=>{window.cloudInstallQa.previews.push(input);return {ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/subscriptions/synthetic/resourceGroups/agents/providers/Microsoft.App/containerApps/personal-agent'},image:input.request.image,summary:'Install the selected assistant with private recovery storage.',resources:[{name:'assistant-environment',type:'Container Apps environment',action:'create'},{name:'assistantstore',type:'Storage account',action:'create'}],warnings:['Shared project folders are protected independently. Azure usage may incur charges.']};};
			state.api.provisioningInstall=async input=>{window.cloudInstallQa.installs.push(input);return {ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/resource/agent'},state:'unknown',reference:'synthetic-native-operation',step:'deployment',message:'Inspect the accepted native operation before continuing.'};};
			renderWelcome(window.instanceQaWelcome);
		})()`);
		await click('#begin-instance-import');
		await click('#begin-portable-import');
		expect(await evaluate('window.providerQa.state.importContentAfterInstall')).toBe(true);
		await value('#install-host', 'cloud', 'change');
		expect(await evaluate("document.querySelector('#install-host').value")).toBe('local');
		expect(await evaluate('window.cloudInstallQa.previews.length')).toBe(0);
		expect(await evaluate('window.cloudInstallQa.installs.length')).toBe(0);
		await evaluate(
			`(async()=>{const {renderWelcome}=await import('./instances.js');renderWelcome(window.instanceQaWelcome);})()`
		);
		await click('#begin-new-instance');
		expect(await evaluate('window.providerQa.state.importContentAfterInstall')).toBe(false);
		await value('#install-host', 'cloud', 'change');
		expect(await evaluate("document.querySelector('#install-environment-name').value")).toMatch(
			/-env$/
		);
		expect(await evaluate("document.querySelector('#install-storage-name').value")).toMatch(
			/^[a-z0-9]{3,24}$/
		);
		await evaluate("document.querySelector('#install-advanced').open=false");
		await value('#install-region', '');
		await value('#install-timezone', '');
		await click('#install');
		expect(await evaluate('document.activeElement.id')).toBe('install-region');
		expect(await evaluate('window.cloudInstallQa.previews.length')).toBe(0);
		await value('#install-region', 'centralus');
		await click('#install-options-back');
		await click('#install');
		expect(await evaluate('document.activeElement.id')).toBe('install-timezone');
		await value('#install-timezone', 'America/Chicago');
		await click('#install-options-back');
		await click('#install');
		expect(await evaluate('window.cloudInstallQa.previews.length')).toBe(1);
		expect(await evaluate('window.cloudInstallQa.installs.length')).toBe(0);
		await capture('instances-cloud-default-review-desktop.png');
		await click('[data-install-option="resources"]');
		await value('#install-environment-name', 'assistant-environment');
		await click('#install-options-back');
		await click('[data-install-option="backups"]');
		await value('#install-storage-name', 'assistantstore');
		await click('#install-options-back');
		await click('[data-install-option="mounts"]');
		await click('#install-add-mount');
		await value('[data-mount-storage]', 'project-files');
		await value('[data-mount-path]', '/work/project');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('instances-cloud-mounts-320.png');
		await click('#install-options-back');
		await capture('instances-cloud-install-desktop.png');
		await click('#install');
		expect(await evaluate('window.cloudInstallQa.previews.length')).toBe(2);
		expect(await evaluate('window.cloudInstallQa.previews.at(-1).request.mounts')).toEqual([
			{ storageName: 'project-files', mountPath: '/work/project' }
		]);
		await click('#install-cloud-confirm');
		await click('[data-install-option="mounts"]');
		expect(await evaluate("document.querySelector('#install-cloud-confirm').checked")).toBe(false);
		await click('#install-add-mount');
		await value('[data-install-mount]:last-child [data-mount-storage]', 'discarded-storage');
		await value('[data-install-mount]:last-child [data-mount-path]', '/work/discarded');
		await click('[data-install-mount]:last-child button');
		await click('#install-options-back');
		await click('#install');
		expect(await evaluate('window.cloudInstallQa.previews.at(-1).request.mounts')).toEqual([
			{ storageName: 'project-files', mountPath: '/work/project' }
		]);
		expect(await evaluate('window.cloudInstallQa.installs.length')).toBe(0);
		expect(await evaluate("document.querySelector('#install-review').hidden")).toBe(false);
		await capture('instances-cloud-review-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('instances-cloud-review-320.png');
		await click('#install-cloud-confirm');
		await click('#install');
		expect(await evaluate('window.cloudInstallQa.installs.length')).toBe(1);
		expect(
			await evaluate("document.querySelector('#install-continuation-reference').textContent")
		).toBe('synthetic-native-operation');
		expect(await evaluate("document.querySelector('#install').checkVisibility()")).toBe(false);
		expect(await evaluate("document.querySelector('#install-continue').checkVisibility()")).toBe(
			true
		);
		await click('#install');
		expect(await evaluate('window.cloudInstallQa.installs.length')).toBe(1);
		await capture('instances-cloud-progress-320.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1060,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			const {state}=await import('./state.js'); const {render}=await import('./snapshot.js');
			window.cloudAccessQa={...window.overviewQa,identity:{ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/resource/agent'},name:'Cloud assistant',location:'/resource/agent'},docker:undefined,lifecycle:{state:'known',value:'deployed'},agent:{access:{state:'not-inspected',reason:'Connect explicitly'}},operations:{...window.overviewQa.operations,'agent.connect':{support:'supported',availability:{state:'ready'},input:{acceptsPassword:true,requiresPassword:false}}}};
			state.api.snapshot=async()=>window.cloudAccessQa;
			window.qaOps['agent.connect']=async input=>{window.cloudInstallQa.connections.push(input);if(!input.password)throw Error('Azure secret access is unavailable. Enter the native OpenCode password.');return {endpoint:'https://private.example.test',username:'custom-user'};};
			state.awaitingSetupFinish=true; render(window.cloudAccessQa);
		})()`);
		await click('#provider-connect-agent');
		expect(await evaluate("document.querySelector('#native-agent-password-field').hidden")).toBe(
			false
		);
		await value('#native-agent-password', 'synthetic-private-password');
		await click('#connect-native-agent');
		expect(await evaluate("document.querySelector('#native-agent-password').value")).toBe('');
		expect(await evaluate("import('./state.js').then(({state})=>state.awaitingSetupFinish)")).toBe(
			true
		);
		expect(await evaluate('window.cloudInstallQa.connections')).toEqual([
			{},
			{ password: 'synthetic-private-password' }
		]);
		await capture('instances-cloud-connected-awaiting-verification.png');
		await evaluate(`(async()=>{
			const {state}=await import('./state.js'); const {render}=await import('./snapshot.js');
			const {bindConfigurationEvents}=await import('./configuration.js');
			window.cloudDraftQa={prepared:[],applied:0,confirmations:[],settings:{containers:[{name:'assistant',image:'fwdslsh/fhold-assistant:0.4.1001'}],availability:'always',environment:{FH_TIMEZONE:'America/Chicago',FH_SCHEDULER_ENABLED:'1',FH_CLAUDE_REMOTE:'0',FH_CODEX_REMOTE:'0'}}};
			state.awaitingSetupFinish=false; state.currentView='system';
			window.cloudAccessQa={...window.cloudAccessQa,operations:{...window.cloudAccessQa.operations,...Object.fromEntries(['inspect','prepare','apply','discard'].map(name=>['host.deployment.'+name,{support:'supported',availability:{state:'ready'}}]))}};
			window.qaOps['host.deployment.inspect']=async()=>window.cloudDraftQa.settings;
			window.qaOps['host.deployment.prepare']=async patch=>{window.cloudDraftQa.prepared.push(patch);window.cloudDraftQa.settings={...window.cloudDraftQa.settings,pending:patch};window.cloudAccessQa={...window.cloudAccessQa,pendingChanges:{state:'known',value:{pending:true,detail:'Deployment changes are saved locally. Apply them when you are ready to interrupt the current instance.'}}};return window.cloudDraftQa.settings;};
			state.api.applyDeployment=async()=>{window.cloudDraftQa.applied++;throw Error('Later must not apply cloud changes');};
			state.api.confirmRestart=async action=>{window.cloudDraftQa.confirmations.push(action);return false;};
			bindConfigurationEvents();render(window.cloudAccessQa);
			window.openAdminDetail('keepalive-settings');
		})()`);
		await click('#load-keepalive-settings');
		await value('#deployment-keepalive-mode', 'confirmed', 'change');
		expect(await evaluate("document.querySelector('#keepalive-edit-form').checkValidity()")).toBe(
			false
		);
		await value('#deployment-keepalive-url', 'https://assistant.example/api/info');
		await value('#deployment-keepalive-auth', 'opencode');
		for (const [mode, wording] of [
			['off', 'Never'],
			['confirmed', 'unobserved work'],
			['aggressive', 'incurring charges'],
			['always', 'even while idle']
		]) {
			await value('#deployment-keepalive-mode', mode, 'change');
			expect(
				await evaluate("document.querySelector('#deployment-keepalive-help').textContent")
			).toContain(wording);
		}
		await value('#deployment-keepalive-mode', 'confirmed', 'change');
		await capture('keepalive-confirmed-desktop.png');
		await click('#keepalive-edit-form button[type="submit"]');
		expect(await evaluate('window.cloudDraftQa.prepared')).toEqual([
			{
				reset: {
					fields: [],
					environment: ['FH_KEEPALIVE_MODE', 'FH_KEEPALIVE_URL', 'FH_KEEPALIVE_AUTH']
				},
				environment: {
					FH_KEEPALIVE_MODE: 'confirmed',
					FH_KEEPALIVE_URL: 'https://assistant.example/api/info',
					FH_KEEPALIVE_AUTH: 'opencode'
				}
			}
		]);
		expect(parseDeploymentPatch(await evaluate('window.cloudDraftQa.prepared[0]'))).toMatchObject({
			environment: { FH_KEEPALIVE_MODE: 'confirmed' }
		});
		expect(await evaluate('window.cloudDraftQa.confirmations')).toEqual(['apply']);
		expect(await evaluate('window.cloudDraftQa.applied')).toBe(0);
		expect(
			await evaluate(
				"document.querySelector('#keepalive-edit-form [data-action-status]').textContent"
			)
		).toContain('Saved for the next start or restart.');
		await evaluate('window.scrollTo(0,0)');
		await capture('aca-pending-apply-later-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('aca-pending-apply-later-320.png');
		for (const kind of ['local-docker', 'ssh-docker']) {
			await command('Emulation.setDeviceMetricsOverride', {
				width: 1060,
				height: 900,
				deviceScaleFactor: 1,
				mobile: false
			});
			await evaluate(`(async()=>{
				const {state}=await import('./state.js');const {render}=await import('./snapshot.js');
				window.cloudDraftQa.prepared=[];window.cloudDraftQa.confirmations=[];
				window.cloudDraftQa.settings={containers:[{name:'assistant',image:'fwdslsh/fhold-assistant:0.4.1001'}],environment:{FH_TIMEZONE:'America/Chicago',FH_CLAUDE_REMOTE:'1',FH_CODEX_REMOTE:'1'},unavailable:{availability:'Automatic scale-to-zero is not available on this host. Use Start and Stop.',FH_SCHEDULER_ENABLED:'Scheduling overrides are configured in this instance’s custom Compose file.'}};
				window.cloudAccessQa={...window.cloudAccessQa,identity:{name:'Test assistant',location:'/synthetic/instance',ref:{kind:${JSON.stringify(kind)},connectionId:'synthetic',homeDir:'/synthetic/instance',remoteHome:'/synthetic/instance'}}};
				render(window.cloudAccessQa);(await import('./ui.js')).showView('system');window.openAdminDetail('deployment-image-settings');
			})()`);
			await click('#load-deployment-settings');
			await click('#page-location button');
			await click('[data-detail-target="deployment-scheduling"]');
			expect(await evaluate("document.querySelector('#deployment-fields').disabled")).toBe(false);
			expect(await evaluate("document.querySelector('#deployment-schedule').disabled")).toBe(true);
			expect(await evaluate("document.querySelector('#deployment-availability').disabled")).toBe(
				true
			);
			await value('#deployment-timezone', 'Asia/Tokyo');
			await click('#scheduling-edit-form button[type="submit"]');
			expect(parseDeploymentPatch(await evaluate('window.cloudDraftQa.prepared[0]'))).toEqual({
				environment: { FH_TIMEZONE: 'Asia/Tokyo' },
				reset: {
					fields: [],
					environment: ['FH_TIMEZONE']
				}
			});
			expect(await evaluate('window.cloudDraftQa.confirmations')).toEqual(['apply']);
			await evaluate("document.querySelector('#page-location button').click()");
			await click('[data-detail-target="deployment-workers"]');
			await value('#deployment-claude', '0');
			await click('#workers-edit-form button[type="submit"]');
			expect(parseDeploymentPatch(await evaluate('window.cloudDraftQa.prepared[1]'))).toEqual({
				environment: { FH_CLAUDE_REMOTE: '0' },
				reset: { fields: [], environment: ['FH_CLAUDE_REMOTE', 'FH_CODEX_REMOTE'] }
			});
			expect(await evaluate('window.cloudDraftQa.applied')).toBe(0);
			expect(
				await evaluate(
					"document.querySelector('#workers-edit-form [data-action-status]').textContent"
				)
			).toContain('Saved for the next start or restart.');
			await capture(`${kind}-deployment-settings-desktop.png`);
			await command('Emulation.setDeviceMetricsOverride', {
				width: 320,
				height: 900,
				deviceScaleFactor: 1,
				mobile: false
			});
			expect(
				await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
			).toBe(true);
			await capture(`${kind}-deployment-settings-320.png`);
		}
		// One backup form and capability-driven actions also work without Docker
		// settings. These are the real renderer modules with synthetic IPC only.
		await command('Emulation.setDeviceMetricsOverride', {
			width: 1060,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');const {render}=await import('./snapshot.js');const {showView}=await import('./ui.js');const {bindRecoveryEvents}=await import('./recovery.js');
			const known=value=>({state:'known',value,observedAt:'2026-11-10T00:00:00Z'});
			const ready={support:'supported',availability:{state:'ready'}};
			const recovery={settings:{enabled:true,destination:'file:///recovery/agent',instanceId:'agent',intervalSeconds:60,maxUnsavedSeconds:300,operationTimeoutSeconds:120,akmIndexCapture:false,akmIndexRestore:false,authentication:'managed-identity',clientId:''},selection:{version:1,paths:[],sqlite:[]},digest:'reviewed-checkpoint-settings',credentialConfigured:true,policyPath:'/run/fhold-recovery/include.json'};
			const qa=window.backupQa={calls:[],confirmations:[],recovery};
			qa.snapshot={...${JSON.stringify(snapshot)},identity:{ref:{kind:'azure-container-apps',connectionId:'cloud',resourceId:'/resource/agent'},name:'Cloud assistant',location:'/resource/agent'},docker:undefined,lifecycle:known('deployed'),services:known([{name:'assistant',state:'Stopped'}]),data:{recovery:{state:'not-inspected',reason:'Inspect saved coverage to read backup settings.'}},operations:{...${JSON.stringify(snapshot.operations)},'data.recovery.save':ready,'data.recovery.inspect':ready,'data.recovery.initialize':ready,'data.recovery.restore':{support:'unsupported',reason:'Start restores the app before writers run. A separate offline Job cannot restore its writable layer.'},'data.recovery.setCredential':{support:'unsupported',reason:'Use a native storage secret or identity.'},'docker.directory':{support:'unsupported',reason:'Use an existing mounted container path.'},'data.backup':{support:'unsupported',reason:'Cloud full-instance export is not implemented.'}}};
			state.dirtyForms.clear();state.api.snapshot=async()=>qa.snapshot;
			state.api.confirmRestart=async action=>{qa.confirmations.push(action);return false;};
			window.qaOps['data.recovery.inspect']=async()=>{qa.calls.push({action:'inspect'});qa.snapshot.data.recovery=known(recovery);return JSON.stringify({selection:recovery.selection});};
			window.qaOps['data.recovery.status']=async()=>{qa.calls.push({action:'status'});return {state:'ready',lastPublishedAt:Date.now()};};
			window.qaOps['data.recovery.save']=async input=>{qa.calls.push({action:'save',...input});recovery.settings=input.settings;qa.snapshot.pendingChanges=known({pending:true});};
			render(qa.snapshot,{preserveDirty:false});showView('system');bindRecoveryEvents();
			window.openAdminDetail('backup-recovery');
			window.openAdminDetail('runtime-recovery');
		})()`);
		expect(await evaluate("document.querySelector('#inspect-recovery').disabled")).toBe(false);
		expect(await evaluate("document.querySelector('#runtime-recovery-form').hidden")).toBe(false);
		expect(
			await evaluate('window.backupQa.calls.filter(call=>call.action==="inspect").length')
		).toBe(1);
		expect(await evaluate('window.backupQa.calls.filter(call=>call.action==="save").length')).toBe(
			0
		);
		await click('#inspect-recovery');
		expect(await evaluate("document.querySelector('#runtime-recovery-directory').value")).toBe(
			'/recovery/agent'
		);
		expect(await evaluate("document.querySelector('#initialize-recovery').disabled")).toBe(false);
		expect(await evaluate("document.querySelector('#restore-runtime-recovery').disabled")).toBe(
			true
		);
		expect(
			await evaluate("document.querySelector('#runtime-recovery-offline-availability').textContent")
		).toContain('offline Job');
		expect(await evaluate("document.querySelector('#choose-recovery-directory').hidden")).toBe(
			true
		);
		expect(
			await evaluate("document.querySelector('#runtime-recovery-credential-status').textContent")
		).toContain('no Blob credential');
		expect(await evaluate("document.querySelector('#transfer-fields').disabled")).toBe(true);
		await click('#inspect-recovery');
		expect(
			await evaluate("document.querySelector('#runtime-recovery-status').textContent")
		).toContain('Last successful backup:');
		await value('#runtime-recovery-directory', '/recovery/100% complete/日本語');
		await value('#runtime-recovery-interval-unit', '1');
		await value('#runtime-recovery-interval', '90');
		await click('#save-recovery-settings');
		expect(await evaluate('window.backupQa.calls.filter(call=>call.action==="save").length')).toBe(
			1
		);
		expect(
			await evaluate('window.backupQa.calls.find(call=>call.action==="save").settings.destination')
		).toBe('file:///recovery/100%25%20complete/%E6%97%A5%E6%9C%AC%E8%AA%9E');
		expect(await evaluate('window.backupQa.confirmations')).toEqual([]);
		expect(await evaluate("document.querySelector('#pending-restart')")).toBeNull();
		await capture('backup-recovery-cloud-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('backup-recovery-cloud-320.png');
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');const {render}=await import('./snapshot.js');
			const qa=window.backupQa;qa.packageCalls=[];qa.approveImport=false;
			qa.snapshot.operations['data.recovery.package']={support:'supported',availability:{state:'ready'}};
			window.qaOps['data.recovery.package']=async(input,context)=>{qa.packageCalls.push({input,context});return {product:'fhold',scope:'assistant-checkpoint',instanceId:'agent',generation:'b'.repeat(64),previewDigest:'a'.repeat(64),files:3,totalBytes:4000,warnings:['Private sign-ins and task intent'],...(input.operation==='import'?{restored:true,homeDir:input.destinationHome}:{})};};
			state.api.confirmRestart=async action=>{qa.confirmations.push(action);return qa.approveImport;};
			render(qa.snapshot,{preserveDirty:false});window.openAdminDetail('checkpoint-import-page');
		})()`);
		await value('#checkpoint-source', '/private/package');
		expect(await evaluate("document.querySelector('#checkpoint-home').disabled")).toBe(true);
		await click('#preview-checkpoint');
		await value('#checkpoint-home', '/private/restored');
		await value('#checkpoint-backups', '/private/new-backups');
		expect(await evaluate("document.querySelector('#import-checkpoint').disabled")).toBe(false);
		await click('#import-checkpoint');
		expect(await evaluate('window.backupQa.packageCalls.length')).toBe(1);
		expect(await evaluate('window.backupQa.confirmations.at(-1)')).toBe('checkpoint-import');
		await value('#checkpoint-home', '/private/reviewed-home');
		expect(await evaluate("document.querySelector('#import-checkpoint').disabled")).toBe(false);
		await value('#checkpoint-source', '/private/reviewed-package');
		expect(await evaluate("document.querySelector('#import-checkpoint').disabled")).toBe(true);
		await click('#preview-checkpoint');
		await evaluate('window.backupQa.approveImport=true');
		await click('#import-checkpoint');
		expect(await evaluate('window.backupQa.packageCalls.at(-1)')).toEqual({
			input: {
				operation: 'import',
				directory: '/private/reviewed-package',
				destinationHome: '/private/reviewed-home',
				backupDirectory: '/private/new-backups',
				previewDigest: 'a'.repeat(64)
			},
			context: { confirmed: true }
		});
		expect(await evaluate("document.querySelector('#checkpoint-package-result').value")).toContain(
			'restored'
		);
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('checkpoint-package-import-320.png');
		// Docker Update remains available for managed files and custom images;
		// completion belongs to the stable Services panel.
		await evaluate(`(async()=>{
			const {state}=await import('./state.js');const {render}=await import('./snapshot.js');
			state.currentView='overview';state.dirtyForms.clear();
			const before=structuredClone(window.overviewQa), after=structuredClone(window.overviewQa);
			after.services.value=after.services.value.map(service=>({...service,image:'fwdslsh/fhold-'+service.name+':'+after.docker.updateImageTag}));
			window.updateFeedbackQa={calls:0};state.api.confirmRestart=async()=>true;
			state.api.update=async()=>{window.updateFeedbackQa.calls++;return {snapshot:after,outcome:{state:'completed',step:'update',message:'Services updated.'}};};
			render(before,{preserveDirty:false});
		})()`);
		await pointerClick('[data-view=system]');
		await pointerClick('[data-detail-target=runtime-services]');
		await click('#update-stack');
		expect(await evaluate('window.updateFeedbackQa.calls')).toBe(1);
		expect(
			await evaluate(
				"!document.querySelector('#update-stack').hidden && !document.querySelector('#update-stack').disabled"
			)
		).toBe(true);
		expect(
			await evaluate(
				"document.querySelector('.runtime-panel > [data-action-status]')?.checkVisibility()"
			)
		).toBe(true);
		expect(
			await evaluate("document.querySelector('.runtime-panel > [data-action-status]').textContent")
		).toContain('Services updated');
		await capture('overview-update-complete-320.png');
		await evaluate(
			`import('./snapshot.js').then(({showFatalError})=>showFatalError(Error('The selected folder is not an fhold instance. Choose another instance, or check the folder and try again.')))`
		);
		expect(await evaluate("document.querySelector('#error-home').hidden")).toBe(true);
		await capture('instance-error-desktop.png');
		await command('Emulation.setDeviceMetricsOverride', {
			width: 320,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		expect(
			await evaluate('document.documentElement.scrollWidth<=document.documentElement.clientWidth')
		).toBe(true);
		await capture('instance-error-320.png');
		await evaluate(
			"document.querySelector('#error-state').hidden=true;document.querySelector('#loading-state').hidden=false"
		);
		await command('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
		});
		expect(
			await evaluate(
				"Number.parseFloat(getComputedStyle(document.querySelector('.loading-mark')).animationDuration)"
			)
		).toBeLessThan(0.001);
		await capture('initial-loading-reduced-motion.png');
		expect(hashSources()).toEqual(sourceHashes);
		writeFileSync(join(root, 'accessibility.json'), JSON.stringify(accessibility, null, 2));
		writeFileSync(
			join(root, 'qa-manifest.json'),
			JSON.stringify(
				{
					browser: await command('Browser.getVersion'),
					sourceHashes,
					keyboardTrace,
					evidence:
						'Actual unmodified renderer modules in headless Chromium; synthetic IPC responses only. No Docker or native provider request.',
					captures: readdirSync(root).filter((name) => name.endsWith('.png'))
				},
				null,
				2
			)
		);
		console.info(`Chromium account QA artifacts: ${root}`);
		expect(
			accessibility.flatMap(({ screen, violations }) =>
				violations
					.filter(({ impact }) => impact === 'serious' || impact === 'critical')
					.map(({ id, nodes }) => ({ screen, id, nodes }))
			)
		).toEqual([]);
	} finally {
		socket?.close();
		processHandle.kill();
		server.stop(true);
	}
}, 120_000);
