import { state, viewMeta } from './state.js';

let restoringHistory = false;
let returnFocus;
let preserveReturnScroll;
const instanceKey = () => JSON.stringify(state.currentSnapshot?.identity?.ref || null);

// A task's origin is a position in the existing browser history, not another
// router or a copy of its form. Only public navigation metadata is recorded.
export function navigationOrigin() {
	const entry = globalThis.history?.state;
	return Number.isInteger(entry?.fholdIndex)
		? { instance: instanceKey(), index: entry.fholdIndex }
		: undefined;
}

export function returnToNavigation(origin, focus, { preserveScroll = false } = {}) {
	const entry = globalThis.history?.state;
	if (
		restoringHistory ||
		!origin ||
		origin.instance !== instanceKey() ||
		!Number.isInteger(entry?.fholdIndex) ||
		origin.index >= entry.fholdIndex
	)
		return false;
	returnFocus = focus;
	preserveReturnScroll = preserveScroll ? origin : undefined;
	history.go(origin.index - entry.fholdIndex);
	return true;
}

export function rememberNavigation({ replace = false } = {}) {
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
		(state.currentView === 'provider' || detail === 'model-settings') && !state.providerEditor?.suspended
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
			? {
					providerEditor: {
						kind: editor.kind,
						provider: editor.provider,
						stage: editor.stage,
						origin: editor.navigationOrigin
					}
				}
			: {})
	};
	const key = JSON.stringify(route);
	if (key === JSON.stringify(history.state?.fholdNavigation)) return;
	const previous = history.state;
	if (replace)
		history.replaceState(
			{ ...previous, fholdNavigation: route, fholdIndex: previous?.fholdIndex || 0 },
			''
		);
	else if (
		!previous?.fholdNavigation ||
		(previous.fholdNavigation.instance !== route.instance && !previous.fholdNavigation.library)
	)
		history.replaceState({ fholdNavigation: route, fholdIndex: 0 }, '');
	else
		history.pushState(
			{
				fholdNavigation: route,
				fholdPrevious: previous.fholdNavigation,
				fholdIndex: (previous.fholdIndex || 0) + 1
			},
			''
		);
	renderLocation();
}

// The one Back control: an arrow and "Back to X", placed above the page title.
function backLink(text) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'back-link';
	const arrow = document.createElement('span');
	arrow.textContent = '←';
	arrow.setAttribute('aria-hidden', 'true');
	const label = document.createElement('span');
	label.textContent = text;
	button.append(arrow, label);
	return button;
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

export function openDetail(id, { focus = true, resetChildren = true, replaceHistory = false } = {}) {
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
	if (focus) rememberNavigation({ replace: replaceHistory });
	if (focus) {
		page.querySelector('h2').focus({ preventScroll: true });
		const location =
			document.querySelector('#page-breadcrumb:not([hidden]), #page-location:not([hidden])') ||
			page;
		location.scrollIntoView({ block: 'start' });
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
			const back = backLink(`Back to ${scope.dataset.navigation}`);
			back.classList.add('detail-back');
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
		if (!route || (route.instance !== instanceKey() && !route.library) || !viewMeta[route.view])
			return;
		// Same-assistant navigation leaves mounted drafts intact, just like the tabs.
		// Changing instance/setup surfaces still waits for the native action to finish.
		if (
			state.operationInFlight &&
			(route.library ||
				route.setup ||
				route.settings ||
				state.adminSettingsOpen ||
				!document.getElementById('install-section').hidden ||
				!document.getElementById('instance-import-section').hidden)
		) {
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
		let preserveScroll =
			preserveReturnScroll?.instance === route.instance &&
			preserveReturnScroll?.index === event.state.fholdIndex;
		try {
			const { restoreInstanceSurface, showInstanceLibrary, cancelSetupTask, openNewInstanceTask } =
				await import('./instances.js');
			const { openAdminSettings, closeAdminSettings, isAdminSettingsReturn } = await import('./settings.js');
			preserveScroll ||= state.adminSettingsOpen && isAdminSettingsReturn(event.state);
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
			if (route.library) {
				await showInstanceLibrary();
				if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			} else if (!route.setup || currentSetup !== route.setup)
				restoreInstanceSurface(Boolean(route.setup), { focus: false });
			if (route.setup && currentSetup !== route.setup) {
				const opened =
					route.setup === 'install'
						? await openNewInstanceTask()
						: await (await import('./backup.js')).openInstanceImportTask();
				if (!opened || JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
			}
			if (!route.library && !route.setup)
				showView(route.view, { focus: !preserveScroll, reset: !preserveScroll });
			if (!route.library && !route.setup && route.detail) {
				if (route.detail === 'custody-review-panel') {
					const { restoreCustodyReview } = await import('./custody.js');
					if (JSON.stringify(event.state) !== JSON.stringify(history.state)) return;
					if ((await restoreCustodyReview(route.custodyReview)) === false) {
						restoringHistory = false;
						rememberNavigation();
						return;
					}
				} else openDetail(route.detail, { focus: !preserveScroll });
			}
			if (
				!route.library && !route.setup &&
				(route.view === 'provider' || route.detail === 'model-settings')
			)
				document.dispatchEvent(
					new CustomEvent('provider-route', { detail: route.providerEditor || null })
				);
			if (route.settings) void openAdminSettings();
			else if (route.library) document.getElementById('instance-library-title').focus();
		} finally {
			restoringHistory = false;
			if (returnFocus?.isConnected && returnFocus.checkVisibility?.())
				returnFocus.focus({ preventScroll: preserveScroll });
			returnFocus = undefined;
			preserveReturnScroll = undefined;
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
		if (page.hasAttribute('data-hide-unsupported'))
			entry.closest('button').hidden = capability?.support !== 'supported';
		entry.textContent = capabilities.some(
			(item) => item?.support === 'supported' && item.availability?.state === 'ready'
		)
			? page.dataset.description
			: capability?.reason ||
				capability?.availability?.reason ||
				'Unavailable on this host.';
	}
}

// Back retraces the actual entry path, with the structural parent as fallback.
// It never changes an instance, saves a form, or records credentials/drafts.
export function renderLocation() {
	const location = document.getElementById('page-location');
	if (!location) return;
	location.replaceChildren();
	const view = document.getElementById(`view-${state.currentView}`);
	const selected = [...(view?.querySelectorAll('[data-detail-page]') || [])].filter(
		(page) => !page.closest('[hidden]')
	);
	const breadcrumb = document.getElementById('page-breadcrumb');
	breadcrumb.hidden = selected.length < 2;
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
	const previous = globalThis.history?.state?.fholdPrevious;
	const previousPage = previous?.detail ? document.getElementById(previous.detail) : null;
	// An explicit parent link moves up the page hierarchy. Its in-app Back
	// control should not immediately take the user down to the child they left.
	const canReturn =
		previous?.instance === instanceKey() &&
		history.state.fholdIndex > 0 &&
		!selected.at(-1).contains(previousPage);
	const previousTitle = previous?.settings
		? 'Admin settings'
		: previous?.library
			? 'Assistants'
			: previous?.providerEditor
				? 'Model settings'
				: previousPage
					? previousPage.dataset.title
					: viewMeta[previous?.view]?.title;
	// Two or more levels down, the breadcrumb is the way up. Back stays only when
	// it leads somewhere the breadcrumb does not: a different entry point.
	if (!breadcrumb.hidden) {
		const trail = breadcrumb.querySelector('ol');
		trail.replaceChildren();
		for (const item of items) {
			const link = document.createElement('a');
			link.href = '#main-content';
			link.textContent = item.title;
			link.addEventListener('click', (event) => {
				event.preventDefault();
				item.action();
			});
			const entry = document.createElement('li');
			entry.append(link);
			trail.append(entry);
		}
		const current = document.createElement('span');
		current.setAttribute('aria-current', 'page');
		current.textContent = selected.at(-1).dataset.title;
		const entry = document.createElement('li');
		entry.append(current);
		trail.append(entry);
		const onTrail =
			previous?.view === state.currentView &&
			!previous.settings &&
			!previous.library &&
			!previous.providerEditor &&
			(!previous.detail || selected.slice(0, -1).some((page) => page.id === previous.detail));
		location.hidden = !canReturn || onTrail;
		if (location.hidden) return;
	}
	const element = backLink(
		`Back to ${canReturn && previousTitle ? previousTitle : parent.title}`
	);
	element.addEventListener('click', () => {
		if (canReturn) {
			const previousView = document.getElementById(`view-${previous.view}`);
			const shortcut = previousView?.querySelector(
				`[data-section-target="${selected.at(-1).id}"]`
			);
			returnToNavigation(
				{ instance: instanceKey(), index: history.state.fholdIndex - 1 },
				shortcut
			);
		} else parent.action();
	});
	location.append(element);
}
