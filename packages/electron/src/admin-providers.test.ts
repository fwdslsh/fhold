import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultStackConfig } from '@fhold/lib';
import {
	bindProvidersEvents,
	closeProviderEditor,
	loadProviders,
	openProviderEditor,
	renderProviders,
	renderProviderAvailability,
	resetProviderState,
	verifyProvider
// @ts-expect-error: untyped JavaScript module.
} from '../admin/providers.js';
// @ts-expect-error: untyped JavaScript module.
import { createAdminState, state } from '../admin/state.js';

let operations: Record<string, (input: never) => unknown> = {};

// Decision/action tests, not evidence of browser layout or live native inference.
class Control {
	id = '';
	tagName = 'INPUT';
	type = 'text';
	value = '';
	checked = false;
	disabled = false;
	hidden = false;
	textContent = '';
	className = '';
	open = false;
	dataset: Record<string, string> = {};
	children: Control[] = [];
	attributes = new Map<string, string>();
	listeners = new Map<string, (event: unknown) => unknown>();
	get options() {
		return this.children;
	}
	setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
	}
	getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}
	hasAttribute(name: string) {
		return this.attributes.has(name);
	}
	toggleAttribute(name: string, enabled: boolean) {
		if (enabled) this.attributes.set(name, '');
		else this.attributes.delete(name);
	}
	addEventListener(name: string, listener: (event: unknown) => unknown) {
		this.listeners.set(name, listener);
	}
	append(...children: Control[]) {
		this.children.push(...children);
	}
	replaceChildren(...children: Control[]) {
		this.children = children;
		if (this.tagName === 'SELECT') this.value = children[0]?.value ?? '';
	}
	querySelectorAll() {
		return this.children;
	}
	querySelector() {
		return this.children[0] ?? null;
	}
	closest() {
		return this;
	}
	matches() {
		return false;
	}
	getClientRects() {
		return [];
	}
	contains(child: Control) {
		return this.children.includes(child);
	}
	focus() {
		Object.defineProperty(document, 'activeElement', { value: this, configurable: true });
	}
	scrollIntoView() {}
	click() {
		if (!this.disabled) this.listeners.get('click')?.({ target: this });
	}
}
const html = readFileSync(join(import.meta.dir, '..', 'admin', 'index.html'), 'utf8');
const globals = {
	document: globalThis.document,
	window: globalThis.window,
	HTMLInputElement: globalThis.HTMLInputElement
};
let controls: Map<string, Control>;
let shortcuts: Control[];
function control(id: string) {
	const found = controls.get(id);
	if (!found) throw new Error(`Unknown actual Admin control: ${id}`);
	return found;
}
function descendants(root: Control): Control[] {
	return root.children.flatMap((child) => [child, ...descendants(child)]);
}
function content(root: Control): string {
	return [root.textContent, ...root.children.map(content)].join(' ');
}
function account(id: string, options: Record<string, unknown> = {}) {
	return {
		id,
		name: id,
		source: 'api',
		authenticated: true,
		connected: true,
		configured: false,
		models: [
			{ id: 'first-model', name: 'First model' },
			{ id: 'team/second-model', name: 'Second model' }
		],
		authMethods: [{ index: 0, type: 'api', label: 'API key' }],
		...options
	};
}
function settings() {
	return {
		providers: [
			account('alphabetical-first'),
			account('current-service'),
			account('orphan', { connected: false, models: [] }),
			account('public', { authenticated: false, source: 'custom' }),
			account('uncommon', { authenticated: false, connected: false })
		],
		currentModel: { provider: 'current-service', model: 'team/second-model' }
	};
}
function snapshot(homeDir = '/disposable-provider-fixture') {
	const config = defaultStackConfig();
	return {
		identity: {
			ref: { kind: 'local-docker', homeDir },
			name: 'provider-fixture',
			location: homeDir
		},
		lifecycle: {
			state: 'known' as const,
			value: 'ready' as const,
			observedAt: '2026-10-22T00:00:00.000Z'
		},
		deployment: {
			state: 'known' as const,
			value: { warnings: [] },
			observedAt: '2026-10-22T00:00:00.000Z'
		},
		services: { state: 'known' as const, value: [], observedAt: '2026-10-22T00:00:00.000Z' },
		operations: {
			'agent.providers': {
				support: 'supported' as const,
				availability: { state: 'ready' as const }
			}
		},
		pendingChanges: {
			state: 'known' as const,
			value: { pending: false },
			observedAt: '2026-10-22T00:00:00.000Z'
		},
		agent: {
			access: {
				state: 'known' as const,
				value: { endpoint: 'http://127.0.0.1' },
				observedAt: '2026-10-22T00:00:00.000Z'
			},
			account: { state: 'not-inspected' as const, reason: 'fixture' },
			models: { state: 'not-inspected' as const, reason: 'fixture' },
			readiness: { state: 'not-inspected' as const, reason: 'fixture' }
		},
		apps: {
			config: {
				state: 'known' as const,
				value: {
					credentials: {},
					portalMappings: {
						discord: { default: '', users: {} },
						slack: { default: '', users: {} }
					},
					portalSecrets: {}
				},
				observedAt: '2026-10-22T00:00:00.000Z'
			},
			status: { state: 'not-inspected' as const, reason: 'fixture' }
		},
		data: {},
		docker: { homeDir, configPath: `${homeDir}/state/stack.json`, config }
	};
}
function fire(id: string, event = 'click', value: unknown = {}) {
	return control(id).listeners.get(event)?.(value);
}
async function settled() {
	for (let index = 0; index < 50; index++)
		await new Promise<void>((resolve) => queueMicrotask(resolve));
	expect(state.operationInFlight).toBe(false);
}
beforeEach(() => {
	Object.assign(state, createAdminState());
	controls = new Map(
		[...html.matchAll(/<([a-z0-9]+)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)].map((match) => {
			const element = new Control();
			element.id = match[3];
			element.tagName = match[1].toUpperCase();
			element.hidden = /\bhidden\b/.test(match[2]);
			element.disabled = /\bdisabled\b/.test(match[2]);
			return [element.id, element];
		})
	);
	// The match above files this page under its `data-summary-id`. Services render
	// its title, so register the page and its heading under the page's own id.
	const imagePage = new Control();
	imagePage.id = 'deployment-image-settings';
	imagePage.append(new Control());
	controls.set(imagePage.id, imagePage);
	shortcuts = [...html.matchAll(/data-provider-shortcut="([^"]+)"/g)].map((match) => {
		const button = new Control();
		button.tagName = 'BUTTON';
		button.dataset.providerShortcut = match[1];
		return button;
	});
	control('install-section').hidden = true;
	control('instance-import-section').hidden = true;
	const query = (selector: string) => {
		const dynamic = descendants(control('provider-saved-list'));
		if (selector === '[data-provider-shortcut]') return shortcuts;
		if (selector.includes('[data-provider-id]'))
			return dynamic.filter((element) => element.dataset.providerId);
		if (selector === 'button')
			return [...controls.values(), ...shortcuts, ...dynamic].filter(
				(element) => element.tagName === 'BUTTON'
			);
		if (selector.includes('#provider-editor'))
			return [...controls.values()].filter(
				(element) =>
					/^provider-|^oauth-/.test(element.id) && ['INPUT', 'SELECT'].includes(element.tagName)
			);
		return [];
	};
	globalThis.document = {
		addEventListener() {},
		body: new Control(),
		getElementById: (id: string) => controls.get(id) ?? null,
		querySelectorAll: query,
		querySelector: () => null,
		createElementNS: (_namespace: string, tag: string) => {
			const element = new Control();
			element.tagName = tag.toUpperCase();
			return element;
		},
		createElement: (tag: string) => {
			const element = new Control();
			element.tagName = tag.toUpperCase();
			return element;
		}
	} as unknown as Document;
	globalThis.HTMLInputElement = Control as unknown as typeof HTMLInputElement;
	globalThis.window = { confirm: () => false } as unknown as Window & typeof globalThis;
	state.currentSnapshot = snapshot();
	operations = { 'agent.providers': async () => settings() };
	state.api = {
		snapshot: async () => state.currentSnapshot,
		operation: (name: string, input?: unknown) => {
			const handler = operations[name];
			if (!handler) throw new Error(`Unexpected operation ${name}`);
			return handler(input as never);
		}
	};
	bindProvidersEvents();
	renderProviders(settings());
});
afterEach(() => {
	clearTimeout(state.noticeTimer);
	Object.assign(globalThis, globals);
});

describe('Model-first provider manager', () => {
	it('shows the actual current model, not the first saved account, and keeps inventory collapsed', () => {
		expect(control('provider-default-service').textContent).toBe('current-service');
		expect(control('provider-default-model').textContent).toBe('Second model');
		expect(control('provider-saved-accounts').open).toBe(false);
		expect(control('provider-editor').hidden).toBe(true);
		expect(content(control('provider-default-status'))).not.toMatch(/verified|connected/i);
	});
	it('includes orphan saved auth but excludes anonymous availability from saved setups', () => {
		const ids = descendants(control('provider-saved-list'))
			.filter((row) => row.dataset.providerAction === 'edit')
			.map((row) => row.dataset.providerId);
		expect(ids).toContain('orphan');
		expect(ids).not.toContain('public');
		expect(content(control('provider-saved-list'))).not.toMatch(/verified|connected/i);
	});
	it('opens native catalog search only in the explicit add another-provider flow', () => {
		fire('add-provider-service');
		expect(state.providerEditor.stage).toBe('service');
		expect(control('provider-catalog').hidden).toBe(true);
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'other')
			?.listeners.get('click')?.({});
		expect(control('provider-catalog').hidden).toBe(false);
		control('provider-search').value = 'uncommon';
		fire('provider-search', 'input');
		expect(
			control('provider')
				.options.filter((option) => option.value)
				.map((option) => option.value)
		).toEqual(['uncommon']);
		control('provider-search').value = 'no-such-service';
		fire('provider-search', 'input');
		expect(control('provider').value).toBe('');
		expect(control('provider').options.filter((option) => option.value)).toHaveLength(0);
	});
	it('lists and refreshes settings without sending an inference request', async () => {
		let billed = 0;
		operations['agent.readiness'] = async () => {
			billed++;
		};
		await loadProviders(false, true);
		await loadProviders(true, true);
		expect(billed).toBe(0);
	});
	it('saves a key and shows model choices without testing or switching the default', async () => {
		const calls: unknown[] = [];
		operations['agent.setKey'] = async (value: unknown) => {
			calls.push(value);
		};
		operations['agent.readiness'] = async () => {
			throw new Error('Save must not call readiness');
		};
		operations['agent.selectModel'] = async () => {
			throw new Error('Save must not choose default');
		};
		openProviderEditor('edit', 'current-service');
		control('provider-key').value = 'synthetic-new-key';
		fire('provider-form', 'submit', { preventDefault() {} });
		await settled();
		expect(calls).toEqual([{ provider: 'current-service', key: 'synthetic-new-key' }]);
		expect(control('provider-key').value).toBe('');
		expect(state.providerEditor.stage).toBe('model');
		expect(state.providerCurrentModel).toEqual(settings().currentModel);
		expect(control('use-provider-model').disabled).toBe(true);
	});
	it('tests the exact selected model and changes the default only on explicit Use', async () => {
		const calls: unknown[] = [];
		state.currentView = 'provider';
		operations['agent.readiness'] = async (value: { provider: string; model: string }) => {
			calls.push(value);
			return { ok: true, ...value, response: 'FH_READY' };
		};
		operations['agent.selectModel'] = async (value: { provider: string; model: string }) => {
			calls.push({ use: value });
			return { ...settings(), currentModel: value };
		};
		openProviderEditor('change', 'current-service');
		control('provider-model').value = 'first-model';
		fire('provider-model', 'change');
		fire('test-provider');
		await settled();
		expect(calls).toEqual([{ provider: 'current-service', model: 'first-model' }]);
		expect(state.providerCurrentModel).toEqual(settings().currentModel);
		expect(control('use-provider-model').disabled).toBe(false);
		// Selecting a model does not require a prior response test.
		control('provider-model').value = 'team/second-model';
		fire('provider-model', 'change');
		expect(control('use-provider-model').disabled).toBe(false);
		expect(calls).toHaveLength(1);
		fire('use-provider-model');
		await settled();
		expect(calls).toEqual([
			{ provider: 'current-service', model: 'first-model' },
			{ use: { provider: 'current-service', model: 'team/second-model' } }
		]);
		expect(state.currentView).toBe('provider');
	});
	it('reports a native result for a different model as unverified', async () => {
		openProviderEditor('change', 'current-service');
		control('provider-model').value = 'first-model';
		fire('provider-model', 'change');
		expect(
			await verifyProvider('Test selected', async () => ({
				ok: true,
				provider: 'current-service',
				model: 'other-model'
			}))
		).toBe(false);
		expect(content(control('provider-status'))).toContain('different model');
	});
	it('invalidates passing readiness on failed recheck and never automatically advances management', async () => {
		state.currentView = 'provider';
		openProviderEditor('change', 'current-service');
		control('provider-model').value = 'first-model';
		await verifyProvider('Pass', async () => ({
			ok: true,
			provider: 'current-service',
			model: 'first-model'
		}));
		expect(state.lastReadiness.ok).toBe(true);
		await verifyProvider('Fail', async () => {
			throw new Error('Test account denied');
		});
		expect(state.lastReadiness.ok).toBe(false);
		expect(content(control('provider-status'))).toContain('Test account denied');
		expect(state.currentView).toBe('provider');
	});
	it('requires confirmation and sends an exact auth-only removal request', async () => {
		const calls: unknown[] = [];
		operations['agent.removeProvider'] = async (value: unknown) => {
			calls.push(value);
			return settings();
		};
		const target = new Control();
		target.dataset = { providerId: 'orphan', providerAction: 'auth' };
		fire('provider-editor-actions', 'click', { target });
		await settled();
		expect(calls).toHaveLength(0);
		window.confirm = () => true;
		fire('provider-editor-actions', 'click', { target });
		await settled();
		expect(calls).toEqual([{ provider: 'orphan' }]);
	});
	it('does not publish a slow prior-instance inventory into the newly selected home', async () => {
		let finish!: (value: unknown) => void;
		operations['agent.providers'] = () =>
			new Promise((resolve) => {
				finish = resolve;
			});
		const loading = loadProviders(false, true);
		state.currentSnapshot = snapshot('/another-isolated-home');
		resetProviderState();
		finish(settings());
		await loading;
		expect(state.providerSummaries).toEqual([]);
		expect(state.providerCurrentModel).toBeUndefined();
	});
	it('waits for initial inventory before opening Add and retains the resolved catalog', async () => {
		resetProviderState();
		let finish!: (value: unknown) => void;
		operations['agent.providers'] = () =>
			new Promise((resolve) => {
				finish = resolve;
			});
		const loading = loadProviders(false);
		fire('add-provider-service');
		expect(state.providerEditor).toBeNull();
		expect(control('provider-fields').hidden).toBe(true);
		finish(settings());
		await loading;
		expect(state.providerEditor).toBeNull();
		expect(state.providersLoaded).toBe(true);
		expect(state.providerCurrentModel).toEqual(settings().currentModel);
		expect(state.providerSummaries.some((provider: { id: string }) => provider.id === 'uncommon')).toBe(true);
		fire('add-provider-service');
		expect(state.providerEditor.stage).toBe('service');
		fire('cancel-provider-editor');
		expect(state.providerCurrentModel).toEqual(settings().currentModel);
	});
	it('forced catalog refresh supersedes a pending pre-save read without reverting returned settings', async () => {
		let finishOld!: (value: unknown) => void;
		let reads = 0;
		const latest = {
			...settings(),
			currentModel: { provider: 'current-service', model: 'first-model' }
		};
		operations['agent.providers'] = () => {
			reads++;
			return reads === 1
				? new Promise((resolve) => {
						finishOld = resolve;
					})
				: Promise.resolve(latest);
		};
		const oldRead = loadProviders(false, true);
		const freshRead = loadProviders(false, true);
		await freshRead;
		expect(reads).toBe(2);
		finishOld(settings());
		await oldRead;
		expect(state.providerCurrentModel).toEqual(latest.currentModel);
		expect(state.providerLoadPromise).toBeUndefined();
	});
	it('does not overwrite effective returned settings with a late pre-mutation catalog response', async () => {
		let finishOld!: (value: unknown) => void;
		operations['agent.providers'] = () =>
			new Promise((resolve) => {
				finishOld = resolve;
			});
		const oldRead = loadProviders(false, true);
		const effective = {
			...settings(),
			currentModel: { provider: 'current-service', model: 'first-model' }
		};
		renderProviders(effective);
		finishOld(settings());
		await oldRead;
		expect(state.providerCurrentModel).toEqual(effective.currentModel);
		expect(state.providerLoadPromise).toBeUndefined();
	});
	it('saves existing connection details without visiting model selection or requesting inference', async () => {
		const saved = {
			...settings(),
			providers: [
				...settings().providers,
				account('existing', {
					endpoint: { editable: true, name: 'Existing', url: 'http://192.0.2.1:8080/v1' }
				})
			]
		};
		renderProviders(saved);
		openProviderEditor('edit', 'existing');
		control('provider-base-url').value = 'http://192.0.2.2:8080/v1';
		fire('provider-base-url', 'input');
		let payload: unknown;
		operations['agent.saveEndpoint'] = async (input: unknown) => {
			payload = input;
			return saved;
		};
		fire('save-provider-details');
		await settled();
		expect(payload).toEqual({
			provider: 'existing',
			name: 'Existing',
			url: 'http://192.0.2.2:8080/v1'
		});
		expect(state.providerEditor.stage).toBe('details');
		expect(state.providerEditor.saved).toBe(true);
		expect(state.providerCurrentModel).toEqual(settings().currentModel);
		expect(control('provider-editor-message').textContent).toContain('default model is unchanged');
	});

	it('saves an endpoint independently of optional inference and labels completion honestly', async () => {
		openProviderEditor('add');
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'custom')
			?.listeners.get('click')?.({});
		control('provider-endpoint-name').value = 'Disposable server';
		control('provider-base-url').value = 'http://192.0.2.1:8080/v1';
		fire('provider-details-next');
		control('provider-model-manual').checked = true;
		fire('provider-model-manual', 'change');
		control('provider-model-id').value = 'team/test-model';
		fire('provider-model-id', 'input');
		const provider = state.providerEditor.provider;
		let saves = 0;
		let requests = 0;
		operations['agent.saveEndpoint'] = async () => {
			saves++;
			return {
				...settings(),
				providers: [...settings().providers, account(provider, { configured: true })]
			};
		};
		operations['agent.readiness'] = async () => {
			requests++;
			return { ok: false, error: 'Synthetic failed test' };
		};
		expect(control('test-provider').disabled).toBe(true);
		fire('save-provider-endpoint');
		await settled();
		expect(saves).toBe(1);
		expect(requests).toBe(0);
		expect(state.providerEditor.saved).toBe(true);
		expect(control('cancel-provider-editor').textContent).toBe('Done');
		expect(control('use-provider-model').hidden).toBe(false);
		fire('test-provider');
		await settled();
		expect(requests).toBe(1);
		expect(saves).toBe(1);
		expect(state.providerEditor.saved).toBe(true);
	});
	it('does not send a paid response request when endpoint save fails to confirm it enabled', async () => {
		openProviderEditor('add');
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'custom')
			?.listeners.get('click')?.({});
		control('provider-endpoint-name').value = 'Disposable server';
		control('provider-base-url').value = 'http://192.0.2.1:8080/v1';
		fire('provider-details-next');
		control('provider-model-manual').checked = true;
		fire('provider-model-manual', 'change');
		control('provider-model-id').value = 'team/test-model';
		fire('provider-model-id', 'input');
		const provider = state.providerEditor.provider;
		operations['agent.saveEndpoint'] = async () => ({
			...settings(),
			providers: [
				...settings().providers,
				account(provider, { disabled: true, configured: true, models: [] })
			]
		});
		let requests = 0;
		operations['agent.readiness'] = async () => {
			requests++;
			return { ok: true, provider, model: 'team/test-model' };
		};
		fire('save-provider-endpoint');
		await settled();
		expect(requests).toBe(0);
		expect(control('use-provider-model').disabled).toBe(true);
		expect(state.providerEditor.saved).toBe(false);
		expect(content(control('provider-editor-message'))).toContain(
			'its enabled state could not be confirmed'
		);
	});
	it('does not send a paid response request when a previously enabled endpoint cannot be read after saving', async () => {
		openProviderEditor('add');
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'custom')
			?.listeners.get('click')?.({});
		control('provider-endpoint-name').value = 'Disposable server';
		control('provider-base-url').value = 'http://192.0.2.1:8080/v1';
		fire('provider-details-next');
		control('provider-model-manual').checked = true;
		fire('provider-model-manual', 'change');
		control('provider-model-id').value = 'team/test-model';
		fire('provider-model-id', 'input');
		const provider = state.providerEditor.provider;
		state.providerSummaries.push(account(provider, { configured: true }));
		operations['agent.saveEndpoint'] = async () => ({
			providers: [],
			inventoryUnavailable: true,
			configurationIssue: 'Preferences were saved, but inventory is unavailable.',
			write: { saved: true, effective: 'unconfirmed' }
		});
		let requests = 0;
		operations['agent.readiness'] = async () => {
			requests++;
			return { ok: true, provider, model: 'team/test-model' };
		};
		fire('save-provider-endpoint');
		await settled();
		expect(requests).toBe(0);
		expect(control('use-provider-model').disabled).toBe(true);
		expect(state.providerEditor.saved).toBe(false);
		expect(content(control('provider-editor-message'))).toContain(
			'its enabled state could not be confirmed'
		);
	});
	it('does not confirm a cached default after an unavailable native write result', async () => {
		openProviderEditor('change', 'current-service');
		operations['agent.selectModel'] = async () => ({
			providers: [],
			inventoryUnavailable: true,
			configurationIssue: 'Preferences were saved, but inventory is unavailable.',
			write: { saved: true, effective: 'unconfirmed' }
		});
		fire('use-provider-model');
		await settled();
		expect(state.providerEditor).not.toBeNull();
		expect(control('provider-fields').hidden).toBe(true);
		expect(control('provider-access-message').textContent).toContain('Preferences were saved');
	});
	it('ignores a pending exact response after editor cancellation or instance change', async () => {
		openProviderEditor('change', 'current-service');
		control('provider-model').value = 'first-model';
		let finish!: (value: unknown) => void;
		const checking = verifyProvider(
			'Test pending',
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		state.currentSnapshot = snapshot('/another-isolated-home');
		resetProviderState();
		closeProviderEditor({ focus: false });
		finish({ ok: true, provider: 'current-service', model: 'first-model' });
		expect(await checking).toBe(false);
		expect(state.lastReadiness).toBeNull();
		expect(state.providerCurrentModel).toBeUndefined();
	});
	it('does not chain a response test after endpoint save completes for a previous instance', async () => {
		openProviderEditor('add');
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'custom')
			?.listeners.get('click')?.({});
		control('provider-endpoint-name').value = 'Disposable server';
		control('provider-base-url').value = 'http://192.0.2.1:8080/v1';
		fire('provider-details-next');
		control('provider-model-manual').checked = true;
		fire('provider-model-manual', 'change');
		control('provider-model-id').value = 'team/test-model';
		fire('provider-model-id', 'input');
		let finish!: (value: unknown) => void;
		let tests = 0;
		operations['agent.saveEndpoint'] = () =>
			new Promise((resolve) => {
				finish = resolve;
			});
		operations['agent.readiness'] = async () => {
			tests++;
			return { ok: true };
		};
		fire('save-provider-endpoint');
		expect(typeof finish).toBe('function');
		state.currentSnapshot = snapshot('/another-isolated-home');
		resetProviderState();
		finish(settings());
		// Instance switching normally reloads the page and is blocked while busy.
		// Simulate an externally changed home here to exercise request ownership;
		// the obsolete request must not clear another operation's busy state.
		for (let index = 0; index < 50; index++)
			await new Promise<void>((resolve) => queueMicrotask(resolve));
		expect(tests).toBe(0);
		expect(state.providerSummaries).toEqual([]);
		expect(state.providerCurrentModel).toBeUndefined();
		expect(state.lastReadiness).toBeNull();
	});
});

describe('AI model page states and navigation', () => {
	it('keeps fixed connection edits focused and separates model-selection actions', () => {
		openProviderEditor('edit', 'orphan');
		expect(control('provider-editor-title').textContent).toBe('Edit orphan');
		expect(control('provider-connection-choice').hidden).toBe(true);
		expect(control('provider-service-back').hidden).toBe(true);
		expect(control('provider-account-help').hidden).toBe(true);
		expect(control('provider-key-submit').hidden).toBe(false);
		expect(control('start-provider-oauth').hidden).toBe(true);
		fire('provider-details-next');
		expect(control('provider-editor-title').textContent).toBe('Choose model');
		expect(control('provider-connection-choice').hidden).toBe(false);
		expect(control('provider-editor-actions').hidden).toBe(true);
		fire('provider-editor-back');
		expect(control('provider-editor-actions').hidden).toBe(false);
	});
	it('shows address warnings only for loopback or wildcard endpoints', () => {
		openProviderEditor('add');
		shortcuts
			.find((button) => button.dataset.providerShortcut === 'custom')
			?.listeners.get('click')?.({});
		expect(control('provider-editor-title').textContent).toBe('Add endpoint');
		expect(control('provider-connection-choice').hidden).toBe(true);
		expect(control('provider-service-back').hidden).toBe(false);
		for (const url of [
			'http://localhost:8080/v1',
			'http://127.0.0.1/v1',
			'http://[::1]:11434/v1',
			'http://0.0.0.0:8080/v1'
		]) {
			control('provider-base-url').value = url;
			fire('provider-base-url', 'input');
			expect(control('provider-local-url-help').hidden).toBe(false);
		}
		for (const url of [
			'',
			'not a URL',
			'https://api.example.com/v1',
			'http://192.0.2.30:1234/v1'
		]) {
			control('provider-base-url').value = url;
			fire('provider-base-url', 'input');
			expect(control('provider-local-url-help').hidden).toBe(true);
		}
		fire('provider-service-back');
		expect(control('provider-service-step').hidden).toBe(false);
	});
	it('routes keyboard submission through the selected OAuth method and keeps its active actions focused', async () => {
		renderProviders({
			...settings(),
			providers: [
				...settings().providers,
				account('oauth', { authMethods: [{ index: 0, type: 'oauth', label: 'Browser' }] })
			]
		});
		operations['agent.oauthStart'] = async () => ({
			method: 'code',
			instructions: 'Enter the native code.'
		});
		openProviderEditor('edit', 'oauth');
		expect(control('provider-key-submit').hidden).toBe(true);
		expect(control('start-provider-oauth').hidden).toBe(false);
		fire('provider-form', 'submit', { preventDefault() {} });
		await settled();
		expect(state.activeOAuth.provider).toBe('oauth');
		expect(control('provider-details-actions').hidden).toBe(true);
		expect(control('provider-oauth-help').hidden).toBe(true);
		expect(control('oauth-progress').hidden).toBe(false);
		fire('cancel-provider-oauth');
		expect(state.activeOAuth).toBeNull();
		expect(control('provider-details-actions').hidden).toBe(false);
	});
	it('distinguishes a known empty inventory from unavailable and disconnected settings', () => {
		renderProviders({ providers: [] });
		expect(control('provider-fields').hidden).toBe(false);
		expect(control('provider-default-model').textContent).toBe('No model selected');
		expect(control('provider-default-service').hidden).toBe(true);
		expect(control('provider-default-status').hidden).toBe(true);
		expect(control('change-provider-model').textContent).toBe('Choose model');
		expect(control('test-current-model').hidden).toBe(true);
		renderProviders({ providers: [], inventoryUnavailable: true });
		expect(control('provider-fields').hidden).toBe(true);
		expect(control('provider-agent-access').hidden).toBe(false);
		expect(control('provider-access-message').hidden).toBe(false);
		expect(control('provider-retry-load').hidden).toBe(false);
		state.currentSnapshot.agent.access = { state: 'not-inspected' };
		state.currentSnapshot.operations['agent.connect'] = {
			support: 'supported',
			availability: { state: 'ready' }
		};
		renderProviderAvailability();
		expect(control('provider-fields').hidden).toBe(true);
		expect(control('provider-connect-agent').hidden).toBe(false);
		expect(control('provider-retry-load').hidden).toBe(true);
		expect(control('provider-access-message').textContent).toContain('wake');
		state.currentSnapshot.operations['agent.connect'] = {
			support: 'unsupported',
			reason: 'No agent connection'
		};
		renderProviderAvailability();
		expect(control('provider-connect-agent').hidden).toBe(true);
	});
	it('preserves the editor and pending sign-in through failed inventory reads and explicit retry', async () => {
		openProviderEditor('edit', 'current-service');
		const editor = state.providerEditor;
		control('provider-key').value = 'synthetic-unsaved-key';
		state.dirtyForms.add('provider-form');
		state.activeOAuth = { provider: 'current-service', method: 0, mode: 'auto' };
		renderProviders({ providers: [], inventoryUnavailable: true });
		expect(state.providerEditor).toBe(editor);
		expect(editor.provider).toBe('current-service');
		expect(control('provider-key').value).toBe('synthetic-unsaved-key');
		operations['agent.providers'] = async () => {
			throw Error('Synthetic connection refused');
		};
		await loadProviders(true, true);
		expect(control('provider-fields').hidden).toBe(true);
		expect(control('provider-access-message').hidden).toBe(false);
		expect(control('provider-access-message').textContent).toBe('Synthetic connection refused');
		operations['agent.providers'] = async () => settings();
		await loadProviders(true, true);
		expect(control('provider-fields').hidden).toBe(false);
		expect(control('provider-editor').hidden).toBe(false);
		expect(control('provider-current-model').hidden).toBe(true);
		expect(control('provider-saved-accounts').hidden).toBe(true);
		expect(state.providerEditor).toBe(editor);
		expect(state.activeOAuth.provider).toBe('current-service');
		expect(control('provider-key').value).toBe('synthetic-unsaved-key');
		expect(state.dirtyForms.has('provider-form')).toBe(true);
	});
	it('preserves a saved but unconfirmed result when native inventory cannot be read', () => {
		renderProviders({
			providers: [],
			inventoryUnavailable: true,
			configurationIssue: 'Preferences were saved, but current inventory could not be read.',
			write: { saved: true, effective: 'unconfirmed' }
		});
		expect(state.providerWriteUnconfirmed).toBe(true);
		expect(control('provider-fields').hidden).toBe(true);
		expect(control('provider-access-message').hidden).toBe(false);
		expect(control('provider-access-message').textContent).toContain('Preferences were saved');
	});
	it('keeps an unconfirmed native write visible across editor navigation', () => {
		renderProviders({ ...settings(), write: { saved: true, effective: 'unconfirmed' } });
		expect(content(control('provider-default-status'))).toContain('confirmation pending');
		openProviderEditor('change', 'current-service');
		expect(control('provider-model').value).toBe('team/second-model');
		expect(control('provider-model-heading').textContent).toContain('current-service');
		expect(control('provider-editor-back').textContent).toBe('Change');
		closeProviderEditor();
		expect(control('provider-default-status').hidden).toBe(false);
		expect(content(control('provider-default-status'))).toContain('confirmation pending');
		renderProviders(settings());
		expect(control('provider-default-status').hidden).toBe(true);
	});
	it('returns to the invoking action and puts destructive connection actions only in its editor', () => {
		openProviderEditor('add');
		closeProviderEditor();
		expect(document.activeElement as unknown).toBe(control('add-provider-service'));
		openProviderEditor('change', 'current-service');
		closeProviderEditor();
		expect(document.activeElement as unknown).toBe(control('change-provider-model'));
		expect(
			descendants(control('provider-saved-list')).filter(
				(item) => item.dataset.providerAction && item.dataset.providerAction !== 'edit'
			)
		).toHaveLength(0);
		openProviderEditor('edit', 'current-service');
		expect(control('provider-editor-actions').hidden).toBe(true);
		closeProviderEditor();
		openProviderEditor('edit', 'orphan');
		expect(control('provider-editor-actions').hidden).toBe(false);
		expect(
			control('provider-editor-actions').children.map((item) => item.dataset.providerAction)
		).toEqual(['auth']);
		renderProviders(settings()); // Row replacement must not lose the return target.
		closeProviderEditor();
		const active = document.activeElement as unknown as Control;
		expect(active.dataset.providerId).toBe('orphan');
		expect(active.dataset.providerAction).toBe('edit');
	});
});
