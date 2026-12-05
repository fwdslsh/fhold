import { state, viewMeta } from './state.js';

// Local view navigation: keep the existing form nodes (and unsaved drafts)
// mounted while moving between a card index and its editors.
function pages(scope) {
	return [...scope.children].filter((element) => element.hasAttribute('data-detail-page'));
}

function display(scope, selected) {
	for (const page of pages(scope)) page.hidden = page !== selected;
	scope.querySelector(':scope > [data-navigation-index]').hidden = !!selected;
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
	page.dispatchEvent(new CustomEvent('detail-open'));
	renderLocation();
	if (focus) {
		page.querySelector('h2').focus();
		page.scrollIntoView({ block: 'start' });
	}
}

export function resetDetails(view) {
	for (const scope of document.querySelectorAll(
		`#${view.id}[data-navigation], #${view.id} [data-navigation]`
	))
		display(scope, null);
}

export function bindDetailNavigation() {
	for (const scope of document.querySelectorAll('[data-navigation]')) {
		const index = document.createElement('nav');
		index.dataset.navigationIndex = '';
		index.className = 'navigation-cards';
		index.setAttribute('aria-label', scope.dataset.navigation);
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
			button.append(title, description);
			button.addEventListener('click', () => openDetail(page.id));
			index.append(button);
			const back = document.createElement('button');
			back.type = 'button';
			back.className = 'text-button detail-back';
			back.textContent = `← Back to ${scope.dataset.navigation}`;
			back.addEventListener('click', () => {
				display(scope, null);
				renderLocation();
				button.focus();
			});
			page.prepend(back);
		}
		const summary = scope.querySelector(
			':scope > [data-app-summary], :scope > [data-task-summary]'
		);
		if (summary) summary.after(index);
		else scope.prepend(index);
	}
}

// A small breadcrumb uses the existing screen actions; it never changes an
// instance, saves a form, or encodes credentials/drafts into a URL.
export function renderLocation() {
	const location = document.getElementById('page-location');
	if (!location) return;
	location.replaceChildren();
	const view = document.getElementById(`view-${state.currentView}`);
	const selected = [...(view?.querySelectorAll('[data-detail-page]') || [])].filter(
		(page) => !page.closest('[hidden]')
	);
	const editor = state.currentView === 'provider' && state.providerEditor;
	location.hidden = !selected.length && !editor;
	if (location.hidden) return;
	const items = [];
	items.push({
		title: viewMeta[state.currentView].title,
		action: () => {
			if (editor) document.getElementById('cancel-provider-editor').click();
			else document.querySelector(`[data-view="${state.currentView}"]`).click();
		}
	});
	if (editor) items.push({ title: document.getElementById('provider-editor-title').textContent });
	else
		for (const page of selected)
			items.push({ title: page.dataset.title, action: () => openDetail(page.id) });
	items.forEach((item, index) => {
		if (index) {
			const separator = document.createElement('span');
			separator.textContent = '/';
			separator.setAttribute('aria-hidden', 'true');
			location.append(separator);
		}
		const current = index === items.length - 1;
		const element = document.createElement(current ? 'span' : 'button');
		element.textContent = item.title;
		if (current) element.setAttribute('aria-current', 'page');
		else {
			element.type = 'button';
			element.addEventListener('click', item.action);
		}
		location.append(element);
	});
}
