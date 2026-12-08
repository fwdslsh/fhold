import { copyAccessKey, credentialOptions, usages } from './access.js';
import { instanceCapability } from './instance-presentation.js';
import { offerRestart } from './restart.js';
import { render } from './snapshot.js';
import { state } from './state.js';
import { byId, message, notice, operation, setOptions } from './ui.js';

// Only a public identity is retained; private values are fetched on explicit copy.
let rotatedUsername;
function renderImpact() {
	const username = byId('key-rotation-credential').value;
	const uses = usages(username);
	byId('key-rotation-impact').hidden = !username;
	byId('key-rotation-impact').textContent = uses.length
		? `Known uses: ${uses.join(', ')}. Other external clients may also use this key.`
		: 'No bot mappings use this connection. External clients may still use its key.';
}

export function renderConnectionKeys(snapshot) {
	const select = byId('key-rotation-credential');
	setOptions(
		select,
		[{ value: '', label: 'Choose a connection…' }, ...credentialOptions(snapshot)],
		select.value
	);
	byId('rotated-key-details').hidden = !rotatedUsername || select.value !== rotatedUsername;
	byId('copy-rotated-key').hidden = !instanceCapability('apps.credentials.revealKey', snapshot)
		.supported;
	renderImpact();
}

export function bindKeyEvents() {
	byId('key-rotation-credential').addEventListener('change', () => {
		rotatedUsername = undefined;
		byId('rotated-key-details').hidden = true;
		renderImpact();
	});
	byId('key-rotation-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (state.operationInFlight || !instanceCapability('apps.credentials.rotate').supported) return;
		const statusTarget = event.currentTarget;
		const select = byId('key-rotation-credential');
		const username = select.value;
		const apps =
			state.currentSnapshot?.apps?.config?.state === 'known'
				? state.currentSnapshot.apps.config.value
				: undefined;
		if (!apps?.credentials[username]) return;
		if (
			!window.confirm(
				`Rotate the key for “${username}”? The old key will stop working. Update every external app using it. Permissions and conversations stay unchanged.`
			)
		)
			return;
		select.disabled = true;
		let saved;
		try {
			saved = await operation(
				'Rotating connection key',
				async () => {
					await state.api.operation('apps.credentials.rotate', { username });
					try {
						return { snapshot: await state.api.snapshot() };
					} catch (error) {
						return { refreshError: message(error) };
					}
				},
				'Connection key rotated. Update external apps using this connection.',
				{ statusTarget }
			);
		} finally {
			select.disabled = false;
		}
		if (!saved) return;
		rotatedUsername = username;
		select.value = username;
		byId('rotated-key-details').hidden = false;
		if (saved.snapshot) {
			render(saved.snapshot);
			await offerRestart(saved.snapshot, statusTarget);
		} else
			notice(
				`The key was replaced. Copy the new key below; do not replace it again. Current settings could not be refreshed: ${saved.refreshError}`,
				'error',
				{ persist: true, statusTarget }
			);
	});
	byId('copy-rotated-key').addEventListener('click', () => {
		if (rotatedUsername && byId('key-rotation-credential').value === rotatedUsername)
			void copyAccessKey(rotatedUsername);
	});
}
