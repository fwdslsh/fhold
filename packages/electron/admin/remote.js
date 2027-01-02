import { state } from './state.js';
import { all, byId, message, operation, setBadge, setBusy } from './ui.js';
import { refresh } from './snapshot.js';
import { offerRestart } from './restart.js';

let tool;
let running = false;
let timer;
let starting = false;
// The initial private-PTY handshake is asynchronous. Keep a distinct flag so
// Cancel becomes available only after the setup request exists; closing the
// consent dialog before that remains a local, non-interrupting dismissal.
let pendingStart = false;
let connectionOnly = false;
let recallOnly = false;
let recallReview;
let reviewRequest = 0;
let progressRequest = 0;
let connection;
let pairingExpiry;

function clearConnection() {
	clearTimeout(pairingExpiry);
	connection = undefined;
	byId('remote-pairing-code').textContent = '';
	byId('remote-pairing').hidden = true;
	byId('remote-pairing-manual').hidden = true;
	byId('remote-pairing-scan').hidden = true;
	const canvas = byId('remote-pairing-qr');
	canvas.width = 1;
	canvas.height = 1;
	byId('remote-copy-code').textContent = 'Copy code';
	byId('remote-open-claude').hidden = true;
	byId('remote-sign-in').hidden = true;
}

function drawPairingQr(rows) {
	const canvas = byId('remote-pairing-qr');
	const context = canvas.getContext('2d');
	if (!context) return false;
	// Four light modules around the symbol keep it readable on dark themes.
	const margin = 4;
	const cell = Math.floor(252 / (rows.length + 2 * margin));
	canvas.width = canvas.height = cell * (rows.length + 2 * margin);
	context.fillStyle = '#fff';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.fillStyle = '#000';
	rows.forEach((row, y) => {
		for (let x = 0; x < row.length; x++)
			if (row[x] === '1') context.fillRect((x + margin) * cell, (y + margin) * cell, cell, cell);
	});
	return true;
}

function showConnection(result) {
	clearConnection();
	connection = result;
	byId('remote-guidance').hidden = true;
	const stage = byId('remote-stage');
	const retry = byId('remote-begin');
	if (result.kind === 'codex-code') {
		const remaining = result.expiresAt * 1000 - Date.now();
		if (remaining <= 0) {
			showConnection({ kind: 'unavailable' });
			stage.textContent = 'This code expired.';
			return;
		}
		const scan = result.qr && drawPairingQr(result.qr);
		stage.textContent = scan || result.code ? '' : 'Could not display the pairing code.';
		byId('remote-pairing-scan').hidden = !scan;
		byId('remote-pairing-code').textContent = result.code || '';
		byId('remote-pairing-manual').hidden = !result.code;
		byId('remote-pairing').hidden = !scan && !result.code;
		pairingExpiry = setTimeout(() => {
			showConnection({ kind: 'unavailable' });
			stage.textContent = 'This code expired.';
		}, Math.min(remaining, 2_147_483_647));
	} else if (result.kind === 'claude-link') {
		stage.textContent = 'Claude Code is ready to connect.';
		byId('remote-open-claude').hidden = false;
	} else if (result.kind === 'sign-in-needed' || result.kind === 'approval-needed') {
		const signIn = result.kind === 'sign-in-needed';
		stage.textContent = signIn
			? tool === 'claude' ? 'Sign in to Claude Code to connect.' : 'Sign in to Codex to pair a device.'
			: 'Claude Code needs your approval for remote access.';
		byId('remote-sign-in').textContent = signIn ? 'Sign in' : 'Review setup';
		byId('remote-sign-in').hidden = false;
	} else {
		stage.textContent = tool === 'claude'
			? 'Claude Code is not ready for remote access yet.'
			: 'Codex could not issue a pairing code. Check that the Codex worker is running and signed in.';
		retry.textContent = tool === 'claude' ? 'Check again' : 'Get a new code';
		retry.hidden = !connectionOnly;
		if (!connectionOnly) {
			byId('remote-sign-in').textContent = 'Connect';
			byId('remote-sign-in').hidden = false;
		}
	}
}

function renderSandboxHelp() {
	byId('remote-sandbox-help').textContent =
		byId('remote-sandbox').value === 'danger-full-access'
			? 'Use only when the container is your isolation boundary. Codex can access every file, credential and network connection available inside it. Task permissions follow the assistant’s policy.'
			: 'Uses Codex’s native sandbox and the assistant’s task permission policy. This requires host sandbox support.';
}

export function recallStatusLabel(review) {
	return (
		{ installed: 'Installed', 'approval-needed': 'Approval needed', ready: 'Ready' }[
			review?.status
		] ?? 'Not checked'
	);
}

function renderRecallStatus(review, error) {
	setBadge(
		byId('codex-recall-status'),
		recallStatusLabel(review),
		review?.status === 'ready' ? 'success' : 'neutral'
	);
	byId('codex-recall-status').hidden = !review;
	byId('codex-recall-guidance').textContent =
		error ??
		(review?.status === 'approval-needed'
			? 'AKM hooks need approval or are partly disabled. Review to enable complete automatic recall.'
			: review?.status === 'ready'
				? 'Native approval was verified in this explicit review. Review again after a restart or hook changes.'
				: '');
	byId('codex-recall-guidance').hidden = !byId('codex-recall-guidance').textContent;
}

export function renderRemoteStatus(snapshot) {
	// General inspection never invokes native hook inventory.  Remote worker
	// setup is a named agent operation, not a Docker-config feature.
	renderRecallStatus(undefined);
	const remote = snapshot.operations?.['agent.remote'];
	const available = remote?.support === 'supported' && remote.availability?.state === 'ready';
	for (const name of ['claude', 'codex']) {
		const enabled = snapshot.docker?.config?.assistant?.[`${name}Remote`];
		for (const button of all(`[data-remote-shortcut="${name}"]`)) {
			const label = button.querySelector('[data-remote-shortcut-label]');
			if (label)
				label.textContent = enabled ? (name === 'claude' ? 'Connect' : 'Pair device') : 'Set up';
		}
		setBadge(
			byId(`${name}-remote-status`),
			!available
				? 'Unavailable for this assistant'
				: enabled === true
					? 'Enabled'
					: enabled === false
						? 'Disabled'
						: 'Not reported',
			'neutral'
		);
		for (const button of all(`[data-remote-enable="${name}"]`)) {
			button.className = enabled === true ? 'secondary' : 'primary';
			button.textContent = enabled === true ? 'Sign in again' : 'Sign in & set up';
		}
		for (const button of all(`[data-remote-connect="${name}"]`)) {
			button.className = enabled === true ? 'primary' : 'secondary';
			button.hidden = enabled === false;
			button.disabled = state.operationInFlight || !available;
		}
		for (const button of all(`[data-remote-disable="${name}"]`)) {
			button.hidden = !available || enabled !== true;
			button.disabled = state.operationInFlight || !available;
		}
	}
}

export function openRemoteShortcut(tool) {
	if (state.operationInFlight || byId('remote-dialog').open || !['claude', 'codex'].includes(tool))
		return;
	const snapshot = state.currentSnapshot;
	const capability = snapshot?.operations?.['agent.remote'];
	if (capability?.support !== 'supported' || capability.availability?.state !== 'ready') return;
	const configured = snapshot.docker?.config?.assistant?.[`${tool}Remote`] === true;
	document.querySelector(`[data-remote-${configured ? 'connect' : 'enable'}="${tool}"]`)?.click();
}

async function loadRecall() {
	const request = ++reviewRequest;
	recallReview = undefined;
	renderRecallStatus(undefined);
	byId('remote-recall').checked = false;
	byId('remote-recall').disabled = true;
	byId('remote-begin').disabled = true;
	byId('remote-recall-status').textContent = 'Checking native hook approval…';
	byId('remote-recall-definitions').value = '';
	byId('remote-recall-disable').hidden = true;
	try {
		const review = await state.api.operation('agent.codexRecall', { action: 'review' });
		if (request !== reviewRequest || !byId('remote-dialog').open) return;
		recallReview = review;
		renderRecallStatus(review);
		byId('remote-recall-status').textContent =
			`${recallStatusLabel(review)}${review.hooks.some((h) => h.trust === 'modified') ? ' · definitions changed; review again' : ''}`;
		byId('remote-recall-definitions').value = review.hooks
			.map(
				(h) =>
					`${h.event} (${h.trust}${h.enabled ? '' : ', off'})\n${h.command}\nDefinition: ${h.sourcePath}\nHash: ${h.hash}`
			)
			.join('\n\n');
		byId('remote-recall').disabled = false;
		byId('remote-recall').required = recallOnly;
		byId('remote-recall').checked = review.status === 'ready';
		byId('remote-recall-disable').hidden = !recallOnly || !review.hooks.some((h) => h.enabled);
		byId('remote-begin').hidden = false;
		byId('remote-begin').disabled = false;
	} catch (error) {
		if (request !== reviewRequest || !byId('remote-dialog').open) return;
		renderRecallStatus(undefined, message(error));
		byId('remote-recall-status').textContent = message(error);
		byId('remote-begin').disabled = recallOnly;
	}
}

export function remoteStageText(progress) {
	if (progress.error) return progress.error;
	if (progress.enabled && !progress.running && progress.stage !== 'failed')
		return 'Startup enabled. Connect your client and verify a real request.';
	return (
		{
			starting: 'Preparing your agent…',
			sandbox: 'Checking that this computer can safely run Codex…',
			'container-isolation': 'Using your explicitly selected container isolation…',
			'sign-in': 'Finish account sign-in in your browser.',
			account: 'Checking your account…',
			'trust-and-consent': 'Review the workspace and remote-access prompts below.',
			enabling: 'Enabling remote startup…',
			pairing: 'Getting your connection details…',
			connection: 'Your private connection details are below.',
			failed: 'Setup did not finish. The existing startup setting was preserved.'
		}[progress.stage] ?? 'Preparing remote access…'
	);
}

function scheduleProgress(delay = 1000) {
	clearTimeout(timer);
	if (!running || !byId('remote-dialog').open) return;
	const request = ++progressRequest;
	timer = setTimeout(async () => {
		try {
			const progress = await state.api.operation('agent.remote', { action: 'progress', tool });
			if (request !== progressRequest || !byId('remote-dialog').open) return;
			showProgress(progress);
		} catch (error) {
			if (request !== progressRequest || !byId('remote-dialog').open) return;
			byId('remote-stage').textContent =
				`Could not read setup progress. Setup may still be running; checking again. ${message(error)}`;
			scheduleProgress(3000);
		}
	}, delay);
}

function showProgress(progress) {
	running = progress.running;
	byId('remote-stage').textContent = remoteStageText(progress);
	const answering =
		running &&
		tool === 'claude' &&
		['sign-in', 'trust-and-consent'].includes(progress.stage) &&
		Boolean(progress.output.trim());
	byId('remote-answer-field').hidden = !answering;
	byId('remote-answer-label').textContent =
		progress.stage === 'trust-and-consent'
			? 'Your answer, as requested in the native prompt'
			: 'Sign-in code, if requested';
	byId('remote-guidance').textContent =
		progress.stage === 'trust-and-consent'
			? 'Read the native prompts before answering. fhold will not approve workspace trust or remote access for you.'
			: progress.stage === 'sign-in'
				? tool === 'claude'
					? 'Sign in in your browser. Paste a code below only if Claude requests one.'
					: 'Enter the Codex device code in your browser.'
				: progress.stage === 'connection' || progress.enabled
					? 'Keep pairing codes and links private.'
					: '';
	byId('remote-guidance').hidden = !byId('remote-guidance').textContent;
	const step = ['starting', 'sandbox', 'container-isolation'].includes(progress.stage)
		? 'access'
		: ['sign-in', 'account', 'trust-and-consent'].includes(progress.stage)
			? 'sign-in'
			: 'connect';
	for (const item of all('[data-remote-step]'))
		item.setAttribute('aria-current', item.dataset.remoteStep === step ? 'step' : 'false');
	byId('remote-begin').hidden = running || progress.enabled;
	if (!running && progress.enabled) {
		for (const id of ['remote-trust-field', 'remote-recall-field', 'remote-advanced'])
			byId(id).hidden = true;
	}
	const showNativePrompt = !connectionOnly && !progress.connection && Boolean(progress.output.trim()) &&
		(answering || progress.stage === 'sign-in' || Boolean(progress.error));
	byId('remote-output').textContent = showNativePrompt ? progress.output : '';
	byId('remote-output').hidden = !showNativePrompt;
	byId('remote-prompts').hidden = !showNativePrompt && !answering;
	if (progress.connection) showConnection(progress.connection);
	byId('remote-output').scrollTop = byId('remote-output').scrollHeight;
	byId('remote-send').disabled = !answering;
	byId('remote-send').hidden = !answering;
	byId('remote-cancel').textContent = running ? 'Cancel setup' : 'Close';
	if (!running) {
		clearTimeout(timer);
		setBusy(false);
		byId('remote-begin').disabled = false;
		byId('remote-trust').disabled = false;
		byId('remote-sandbox').disabled = false;
		byId('remote-recall').disabled = !recallReview;
		byId('remote-answer').value = '';
		void refresh();
	} else {
		scheduleProgress();
	}
}

export function bindRemoteEvents() {
	byId('remote-sandbox').addEventListener('change', renderSandboxHelp);
	byId('remote-copy-code').addEventListener('click', async () => {
		if (connection?.kind !== 'codex-code' || !connection.code || connection.expiresAt <= Date.now() / 1000) return;
		try {
			await state.api.copyText(connection.code);
			if (connection?.kind === 'codex-code') byId('remote-copy-code').textContent = 'Copied';
		} catch {
			byId('remote-stage').textContent = 'Could not copy the code. You can select it to copy manually.';
		}
	});
	byId('remote-open-claude').addEventListener('click', async () => {
		if (connection?.kind !== 'claude-link') return;
		try {
			await state.api.openExternal(connection.url);
		} catch {
			byId('remote-stage').textContent = 'Could not open Claude. Try opening it again.';
		}
	});
	byId('remote-sign-in').addEventListener('click', () => {
		if (starting || running) return;
		const action = connection?.kind === 'unavailable' ? 'connect' : 'enable';
		clearConnection();
		byId('remote-dialog').close();
		document.querySelector(`[data-remote-${action}="${tool}"]`)?.click();
	});
	byId('app-shell').addEventListener('click', (event) => {
		const button = event.target.closest('[data-remote-shortcut]');
		if (button && !button.disabled) openRemoteShortcut(button.dataset.remoteShortcut);
	});
	for (const button of all(
		'[data-remote-enable], [data-remote-connect], [data-codex-recall-review]'
	))
		button.addEventListener('click', () => {
			reviewRequest++;
			recallOnly = Object.hasOwn(button.dataset, 'codexRecallReview');
			connectionOnly = Boolean(button.dataset.remoteConnect);
			tool = recallOnly ? 'codex' : (button.dataset.remoteEnable ?? button.dataset.remoteConnect);
			byId('remote-heading').textContent = recallOnly
				? 'Automatic knowledge recall for Codex'
				: connectionOnly
					? tool === 'claude'
						? 'Connect Claude Code'
						: 'Pair a Codex device'
					: tool === 'claude'
						? 'Set up Claude remote access (experimental)'
						: 'Enable Codex remote (experimental)';
			byId('remote-trust-field').hidden = connectionOnly || recallOnly;
			byId('remote-trust').required = !connectionOnly && !recallOnly;
			byId('remote-begin').textContent = recallOnly
				? 'Save knowledge recall approval'
				: connectionOnly
					? 'Get connection details'
					: 'Continue';
			byId('remote-begin').hidden = false;
			byId('remote-begin').disabled = false;
			byId('remote-advanced').hidden = connectionOnly || recallOnly || tool !== 'codex';
			byId('remote-sandbox-field').hidden = connectionOnly || recallOnly || tool !== 'codex';
			byId('remote-recall-field').hidden = connectionOnly || tool !== 'codex';
			byId('remote-recall-heading').hidden = recallOnly;
			byId('remote-recall').required = recallOnly;
			byId('remote-sandbox').value =
				state.currentConfig?.assistant.codexSandbox ?? 'workspace-write';
			renderSandboxHelp();
			byId('remote-trust').checked = false;
			byId('remote-stage').textContent = recallOnly
				? 'Review the AKM commands, then save your choice. Remote startup is unchanged.'
				: connectionOnly
					? 'Get fresh private connection details from the running agent.'
					: 'Ready to begin. Startup settings stay unchanged until native setup succeeds.';
			clearConnection();
			byId('remote-output').textContent = '';
			byId('remote-output').hidden = true;
			byId('remote-prompts').hidden = true;
			byId('remote-answer-field').hidden = true;
			byId('remote-send').hidden = true;
			byId('remote-guidance').textContent = recallOnly
				? 'Approve only the commands you want Codex to run. No account sign-in is needed for this review.'
				: connectionOnly
					? 'Use these details in a supported client. Do not share pairing codes or links.'
					: 'Sign in through your browser, then approve any account or workspace prompts yourself.';
			byId('remote-guidance').hidden = connectionOnly;
			for (const item of all('[data-remote-step]'))
				item.setAttribute(
					'aria-current',
					!connectionOnly && item.dataset.remoteStep === 'access' ? 'step' : 'false'
				);
			byId('remote-steps').hidden = connectionOnly || recallOnly;
			byId('remote-answer').value = '';
			byId('remote-send').disabled = true;
			byId('remote-cancel').textContent = connectionOnly ? 'Close' : 'Cancel';
			byId('remote-dialog').showModal();
			if (connectionOnly) {
				byId('remote-form').requestSubmit();
				byId('remote-begin').hidden = true;
			}
			if (!connectionOnly && tool === 'codex') void loadRecall();
		});
	byId('remote-form').addEventListener('submit', async (event) => {
		event.preventDefault();
		if (running) {
			byId('remote-send').click();
			return;
		}
		if (
			starting ||
			byId('remote-begin').disabled ||
			(!connectionOnly && !recallOnly && !byId('remote-trust').checked) ||
			(recallOnly && !byId('remote-recall').checked)
		)
			return;
		starting = true;
		clearConnection();
		const recallRequested = byId('remote-recall').checked;
		byId('remote-recall').disabled = true;
		setBusy(true);
		byId('remote-prompts').hidden = true;
		byId('remote-stage').textContent = connectionOnly
			? tool === 'claude' ? 'Checking Claude Code…' : 'Getting a pairing code…'
			: 'Preparing Assistant…';
		try {
			if (!connectionOnly && !recallOnly && !(await state.api.confirmRestart('remote-setup'))) {
				byId('remote-stage').textContent = 'Setup postponed. No containers were restarted.';
				return;
			}
			if (!connectionOnly && tool === 'codex' && recallRequested) {
				if (!recallReview) throw new Error('Review current AKM hooks first.');
				{
					const review = await state.api.operation(
						'agent.codexRecall',
						{ action: 'approve', digest: recallReview.digest },
						{ confirmed: true }
					);
					if (review.status !== 'ready')
						throw new Error('Native hook approval did not become ready.');
					recallReview = review;
				}
				byId('remote-recall-status').textContent = 'Ready · native approval saved';
			}
			if (
				!connectionOnly &&
				!recallOnly &&
				tool === 'codex' &&
				!recallRequested &&
				recallReview?.status === 'ready'
			) {
				await state.api.operation(
					'agent.codexRecall',
					{ action: 'disable', digest: recallReview.digest },
					{ confirmed: true }
				);
			}
			if (recallOnly) {
				byId('remote-stage').textContent =
					'Knowledge recall is ready for new Codex sessions. No remote connection was enabled.';
				byId('remote-begin').hidden = true;
				byId('remote-recall-disable').hidden = false;
				setBusy(false);
				await refresh();
				renderRecallStatus(recallReview);
				return;
			}
			pendingStart = !connectionOnly;
			if (pendingStart) {
				byId('remote-cancel').disabled = false;
				byId('remote-cancel').textContent = 'Cancel setup';
			}
			const progress = await state.api.operation(
				'agent.remote',
				connectionOnly
					? { action: 'connection', tool }
					: {
							action: 'enable',
							tool,
							trusted: true,
							...(tool === 'codex' ? { sandbox: byId('remote-sandbox').value } : {})
						},
				{ confirmed: !connectionOnly }
			);
			byId('remote-trust').disabled = true;
			byId('remote-sandbox').disabled = true;
			byId('remote-cancel').disabled = false;
			showProgress(progress);
		} catch (error) {
			setBusy(false);
			if (connectionOnly) showConnection({ kind: 'unavailable' });
			else byId('remote-stage').textContent = message(error);
			byId('remote-cancel').disabled = false;
			if (tool === 'codex' && !connectionOnly) {
				byId('remote-recall').checked = false;
				await loadRecall();
			}
		} finally {
			pendingStart = false;
			starting = false;
			if (!running) setBusy(false);
			if (!running) byId('remote-recall').disabled = !recallReview;
		}
	});
	byId('remote-send').addEventListener('click', async () => {
		const answer = byId('remote-answer').value;
		byId('remote-answer').value = '';
		try {
			await state.api.operation('agent.remote', { action: 'input', tool, input: answer });
		} catch (error) {
			byId('remote-stage').textContent = message(error);
		}
	});
	const cancel = async () => {
		progressRequest++;
		if (starting) {
			if (!pendingStart) return;
			byId('remote-cancel').disabled = true;
			byId('remote-stage').textContent =
				'Cancelling setup; the existing startup setting will be preserved…';
			try {
				await state.api.operation('agent.remote', { action: 'cancel', tool });
			} catch (error) {
				byId('remote-stage').textContent = `Cancellation was not confirmed. ${message(error)}`;
			} finally {
				byId('remote-cancel').disabled = false;
			}
			return;
		}
		clearTimeout(timer);
		if (running) {
			byId('remote-cancel').disabled = true;
			byId('remote-stage').textContent =
				'Cancelling setup; the existing startup setting will be preserved…';
			try {
				showProgress(await state.api.operation('agent.remote', { action: 'cancel', tool }));
			} catch (error) {
				byId('remote-stage').textContent =
					`Cancellation was not confirmed. Setup may still be running; checking again. ${message(error)}`;
				scheduleProgress();
			} finally {
				byId('remote-cancel').disabled = false;
			}
		}
		if (running) return;
		reviewRequest++;
		recallReview = undefined;
		byId('remote-answer').value = '';
		byId('remote-output').textContent = '';
		clearConnection();
		byId('remote-dialog').close();
	};
	byId('remote-cancel').addEventListener('click', cancel);
	byId('remote-dialog').addEventListener('cancel', (event) => {
		event.preventDefault();
		void cancel();
	});
	byId('remote-recall-disable').addEventListener('click', async () => {
		if (starting || running || !recallOnly || !recallReview) return;
		starting = true;
		setBusy(true);
		try {
			await state.api.operation(
				'agent.codexRecall',
				{ action: 'disable', digest: recallReview.digest },
				{ confirmed: true }
			);
			byId('remote-stage').textContent =
				'Automatic knowledge recall is off. Native approval is retained; remote startup is unchanged.';
			byId('remote-begin').hidden = false;
			await refresh();
			await loadRecall();
		} catch (error) {
			byId('remote-stage').textContent = message(error);
			await loadRecall();
		} finally {
			starting = false;
			setBusy(false);
		}
	});
	for (const button of all('[data-remote-disable]'))
		button.addEventListener('click', async () => {
			const name = button.dataset.remoteDisable;
			const result = await operation(
				'Disabling remote startup',
				() => state.api.operation('agent.remote', { action: 'disable', tool: name }),
				'Remote startup setting saved. Apply it with a restart; account sign-in is retained.'
			);
			if (result) {
				await refresh();
				await offerRestart();
			}
		});
}
