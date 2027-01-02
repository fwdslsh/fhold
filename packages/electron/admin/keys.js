import { usages } from './access.js';
import { instanceCapability } from './instance-presentation.js';
import { offerRestart } from './restart.js';
import { render } from './snapshot.js';
import { state } from './state.js';
import { all, byId, message, notice, operation } from './ui.js';

export function bindKeyEvents() {
	byId('saved-access').addEventListener('click', async (event) => {
		const button = event.target.closest('[data-rotate-saved-access]');
		if (!button || state.operationInFlight || !instanceCapability('apps.credentials.rotate').supported)
			return;
		const username = button.dataset.rotateSavedAccess;
		const target = JSON.stringify(state.currentSnapshot?.identity?.ref);
		const config = state.currentSnapshot.apps?.config;
		if (config?.state !== 'known' || !Object.hasOwn(config.value.credentials, username)) return;
		const uses = usages(username);
		const affected = uses.length ? ` Known uses: ${uses.join(', ')}.` : '';
		if (!window.confirm(
			`Replace the key for “${username}”? The old key stops working.${affected} Update every external app using it.`
		)) return;

		const saved = await operation(
			'Replacing app connection key',
			async () => {
				await state.api.operation('apps.credentials.rotate', { username });
				try {
					return { snapshot: await state.api.snapshot() };
				} catch (error) {
					return { refreshError: message(error) };
				}
			},
			'',
			{ statusTarget: button }
		);
		if (!saved || target !== JSON.stringify(state.currentSnapshot?.identity?.ref)) return;
		if (!saved.snapshot) {
			notice(`Key replaced. Use Copy key for “${username}”. Could not refresh settings: ${saved.refreshError}`,
				'error', { persist: true, statusTarget: button });
			return;
		}
		render(saved.snapshot);
		const replacement = all('[data-rotate-saved-access]').find(
			(item) => item.dataset.rotateSavedAccess === username
		);
		if (document.activeElement === document.body && replacement?.checkVisibility())
			replacement.focus();
		const destination = replacement || byId('advanced-access');
		notice('Key replaced. Update any external apps using it.', 'success', { statusTarget: destination });
		await offerRestart(saved.snapshot, destination);
	});
}
