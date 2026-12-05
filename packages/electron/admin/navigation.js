import { state, viewMeta } from './state.js';

let restoringHistory = false;
const instanceKey = () => JSON.stringify(state.currentSnapshot?.identity?.ref || null);

export function rememberNavigation() {
	if (restoringHistory || !globalThis.history) return;
	const library = !document.getElementById('instance-welcome').hidden;
	const setup = !document.getElementById('install-section').hidden
		? 'install'
		: !document.getElementById('instance-import-section').hidden
			? 'import'
			: undefined;
	if (!state.currentSnapshot && !library && !setup && !state.adminSettingsOpen) return;
	const view = document.getElementById(`view-${state.currentView}`);
	const detail = [...(view?.querySelectorAll('[data-detail-page]') || [])]
		.filter((page) => !page.closest('[data-detail-page][hidden]'))
		.at(-1)?.id;
	const editor =
		state.currentView === 'provider' && !state.providerEditor?.suspended
			? state.providerEditor
			: undefined;
	const route = {
		instance: instanceKey(),
		view: state.currentView,
		detail,
		...(detail === 'custody-review-panel' && document.getElementById(detail).dataset.reviewTask
			? { custodyReview: document.getElementById(detail).dataset.reviewTask }
			: {}),
		...(library ? { library: true } : {}),
		...(state.adminSettingsOpen ? { settings: true } : {}),
		...(setup ? { setup } : {}),
		...(editor
			? { providerEditor: { kind: editor.kind, provider: editor.provider, stage: editor.stage } }
			: {})
	};
	const key = JSON.stringify(route);
	if (key === JSON.stringify(history.state?.fholdNavigation)) return;
	if (!history.state?.fholdNavigation || history.state.fholdNavigation.instance !== route.instance)
		history.replaceState({ fholdNavigation: route }, '');
	else history.pushState({ fholdNavigation: route }, '');
}

// Local view navigation: keep the existing form nodes (and unsaved drafts)
// mounted while moving between a card index and its editors.
function pages(scope) {
	return [...scope.children].filter((element) => element.hasAttribute('data-detail-page'));
}

function display(scope, selected) {
	for (const page of pages(scope)) page.hidden = page !== selected;
	scope.querySelector(':scope > [data-navigation-index]').hidden = !!selected;
	scope.dispatchEvent(new CustomEvent('detail-change', { detail: { id: selected?.id || null } }));
}

export function openDetail(id, { focus = true, resetChildren = true } = {}) {
	const page = document.getElementById(id);
	if (!page?.hasAttribute('data-detail-page')) return;
	const scope = page.parentElement;
	const parent = scope.closest('[data-detail-page]');
	if (parent) openDetail(parent.id, { focus: false, resetChildren: false });
	if (resetChildren) {
		for (const nested of page.querySelectorAll('[data-navigation]')) display(nested, null);
	}
	display(scope, page);
	page.dispatchEvent(new CustomEvent('detail-open', { detail: { resetChildren } }));
	renderLocation();
	if (focus) rememberNavigation();
	if (focus) {
		page.querySelector('h2').focus({ preventScroll: true });
		const location = document.getElementById('page-location') || page;
		location.scrollIntoView({ block: 'start' });
		const header = document.querySelector('.app-header');
		if (header && getComputedStyle(header).position === 'sticky') {
			const overlap =
				location.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 8;
			if (overlap < 0) window.scrollBy({ top: overlap });
		}
	}
}

export function resetDetails(view) {
	for (const scope of document.querySelectorAll(
		`#${view.id}[data-navigation], #${view.id} [data-navigation]`
	))
		display(scope, null);
}

export function bindDetailNavigation(showView) {
	for (const scope of document.querySelectorAll('[data-navigation]')) {
		const index = document.createElement('nav');
		index.dataset.navigationIndex = '';
		index.className = 'navigation-cards';
		index.setAttribute('aria-label', scope.dataset.navigation);
		const groups = new Map();
		for (const page of pages(scope)) {
			// A detail replaces its index header and owns the visible page heading.
			page.querySelector('h2').setAttribute('aria-level', '1');
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'navigation-card';
			button.dataset.detailTarget = page.id;
			const title = document.createElement('strong');
			title.textContent = page.dataset.title;
			const description = document.createElement('span');
			description.textContent = page.dataset.description;
			if (page.dataset.summaryId) description.id = page.dataset.summaryId;
			button.append(title, description);
			button.addEventListener('click', () => openDetail(page.id));
			if (!page.hasAttribute('data-navigation-hidden')) {
				const group = page.dataset.navigationGroup;
				if (group && !groups.has(group)) {
					const section = document.createElement('section');
					section.className = 'task-group';
					const heading = document.createElement('h3');
					heading.className = 'navigation-group-title';
					heading.textContent = group;
					const items = document.createElement('div');
					items.className = 'task-group-items';
					section.append(heading, items);
					index.append(section);
					groups.set(group, items);
				}
				(groups.get(group) || index).append(button);
			}
			const back = document.createElement('button');
			back.type = 'button';
			back.className = 'text-button detail-back';
			back.textContent = `Back to ${scope.dataset.navigation}`;
			back.addEventListener('click', () => {
				display(scope, null);
				renderLocation();
				rememberNavigation();
				if (button.isConnected) button.focus();
				else scope.closest('[data-detail-page]')?.querySelector('h2')?.focus();
			});
			page.prepend(back);
		}
		const summary = scope.querySelector(
			':scope > [data-app-summary], :scope > [data-task-summary]'
		);
		if (summary) summary.after(index);
		else scope.prepend(index);
	}
	window.addEventListener('popstate', async (event) => {
		const route = event.state?.fholdNavigation;
		if (!route || route.instance !== instanceKey() || !viewMeta[route.view]) return;
		// Browser navigation uses the same cancellation boundary as the visible controls.
		// A native action or unconfirmed cancellation must keep its owning screen visible.
		if (state.operationInFlight) {
			rememberNavigation();
			return;
		}
		for (const [dialogId, cancelId] of [
			['permissions-dialog', 'cancel-permissions'],
			['remote-dialog', 'remote-cancel'],
			['remote-directory-dialog', 'remote-directory-cancel']
		]) {
			const dialog = document.getElementById(dialogId);
			if (!dialog.open) continue;
			document.getElementById(cancelId).click();
			if (dialog.open) {
				rememberNavigation();
				return;
			}
		}
		if (state.activeOAuth) {
			const { resetOAuthAttempt } = await import('./providers.js');
			if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			resetOAuthAttempt();
		}
		restoringHistory = true;
		try {
			const { restoreInstanceSurface, cancelSetupTask, openNewInstanceTask } = await import(
				'./instances.js'
			);
			const { openAdminSettings, closeAdminSettings } = await import('./settings.js');
			if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			const currentSetup = !document.getElementById('install-section').hidden
				? 'install'
				: !document.getElementById('instance-import-section').hidden
					? 'import'
					: undefined;
			if (
				currentSetup &&
				currentSetup !== route.setup &&
				!(await cancelSetupTask({ ifActiveOnly: true, confirmDiscard: true }))
			) {
				restoringHistory = false;
				rememberNavigation();
				return;
			}
			if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			if (state.adminSettingsOpen) closeAdminSettings({ restore: false });
			if (!route.setup || currentSetup !== route.setup)
				restoreInstanceSurface(Boolean(route.library || route.setup), { focus: false });
			if (route.setup && currentSetup !== route.setup) {
				const opened =
					route.setup === 'install'
						? await openNewInstanceTask()
						: await (await import('./backup.js')).openInstanceImportTask();
				if (!opened || JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			}
			if (!route.library && !route.setup) showView(route.view);
			if (!route.library && !route.setup && route.detail) {
				if (route.detail === 'custody-review-panel') {
					const { restoreCustodyReview } = await import('./custody.js');
					if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
					if ((await restoreCustodyReview(route.custodyReview)) === false) {
						restoringHistory = false;
						rememberNavigation();
						return;
					}
				} else openDetail(route.detail);
			}
			if (!route.library && !route.setup && route.view === 'provider')
				document.dispatchEvent(
					new CustomEvent('provider-route', { detail: route.providerEditor || null })
				);
			if (route.settings) void openAdminSettings();
			else if (route.library) document.getElementById('instance-library-title').focus();
		} finally {
			restoringHistory = false;
		}
	});
}

export function renderNavigationCapabilities(snapshot) {
	for (const page of document.querySelectorAll('[data-task-capability]')) {
		const entry = document.querySelector(`[data-detail-target="${page.id}"] span`);
		if (!entry) continue;
		const capabilities = page.dataset.taskCapability
			.split(' ')
			.map((key) => snapshot.operations?.[key]);
		const capability =
			capabilities.find((item) => item?.support === 'supported') || capabilities[0];
		entry.textContent = capabilities.some(
			(item) => item?.support === 'supported' && item.availability?.state === 'ready'
		)
			? page.dataset.description
			: capability?.reason ||
				capability?.availability?.reason ||
				'Unavailable through this connection.';
	}
}

// One explicit parent destination uses the existing screen actions; it never changes an
// instance, saves a form, or encodes credentials/drafts into a URL.
export function renderLocation() {
	const location = document.getElementById('page-location');
	if (!location) return;
	location.replaceChildren();
	const view = document.getElementById(`view-${state.currentView}`);
	const selected = [...(view?.querySelectorAll('[data-detail-page]') || [])].filter(
		(page) => !page.closest('[hidden]')
	);
	location.hidden = !selected.length;
	if (location.hidden) return;
	const items = [];
	items.push({
		title: viewMeta[state.currentView].title,
		action: () => {
			document.querySelector(`[data-view="${state.currentView}"]`).click();
		}
	});
	for (const page of selected.slice(0, -1))
		items.push({ title: page.dataset.title, action: () => openDetail(page.id) });
	const parent = items.at(-1);
	const element = document.createElement('button');
	element.className = 'secondary';
	element.type = 'button';
	const arrow = document.createElement('span');
	arrow.textContent = '←';
	arrow.setAttribute('aria-hidden', 'true');
	const label = document.createElement('span');
	label.textContent = `Back to ${parent.title}`;
	element.append(arrow, label);
	element.addEventListener('click', parent.action);
	location.append(element);
}
