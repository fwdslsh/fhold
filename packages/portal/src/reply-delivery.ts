import type { ChatResult, ChatUpdate, GuardianChatClient } from './chat-client.js';
import { PortalConnectionError, portalFailureText } from './chat-client.js';
import type { ConversationStore } from './conversations.js';
import type { PortalCredential } from './credential-registry.js';
import { DeliveryAccess, type PortalDelivery, UnconfirmedDeliveryError } from './delivery.js';
import { promptView, type PendingPrompt, type PortalInteractions } from './interactions.js';
import type { LiveReply } from './live-reply.js';
import { type createLogger, errorMessage, splitMessage } from './runtime.js';

/** What one chat platform does for a reply; the delivery loop stays shared.
 * Every write checks the delivery's access first. */
export type ReplySurface = {
	/** Post or edit one chunk of the answer. */
	post(text: string): Promise<{ id: string }>;
	edit(id: string, text: string): Promise<unknown>;
	/** Post or edit one chunk of a prompt; `controls` marks its last chunk. */
	postPrompt(prompt: PendingPrompt, text: string, controls: boolean): Promise<{ id: string }>;
	editPrompt(prompt: PendingPrompt, id: string, text: string, controls: boolean): Promise<unknown>;
	/** Replace a message's text and remove its controls. */
	closeControls(id: string, text: string): Promise<unknown>;
	/** Remember the message that carries a prompt's controls. */
	showPrompt(prompt: PendingPrompt, id: string): Promise<void>;
	hasPrompt(id: string): boolean;
	forgetPrompt(id: string): void;
	refreshPrompt(prompt: PendingPrompt): Promise<void>;
	/** Platform progress (typing, reactions, controls); returns the answer text to show. */
	progress(update: ChatUpdate, stopId: string): Promise<string>;
	/** The answer is established and work is about to be submitted or tracked. */
	start?(): void;
	/** The agent is waiting for the requester. */
	waiting?(): void;
	/** The run ended, whether or not access remains. */
	end?(stopId: string): void;
	/** The run ended and access remains. */
	cleanup?(): Promise<void>;
	block(reason: string): Promise<void>;
};

export type ReplyContext = {
	adapter: 'discord' | 'slack';
	limit: number;
	chat: GuardianChatClient;
	conversations: ConversationStore;
	interactions: PortalInteractions;
	log: ReturnType<typeof createLogger>;
};

export type ReplyRun = {
	delivery: PortalDelivery;
	key: string;
	user: string;
	credential: PortalCredential;
	resolveCredential: () => PortalCredential;
	logFields?: Record<string, string>;
};

/** Run one accepted platform request to its reply. Call inside the conversation queue. */
export async function deliverReply(
	context: ReplyContext,
	run: ReplyRun,
	createSurface: (access: DeliveryAccess) => ReplySurface
): Promise<void> {
	const { adapter, limit, chat, conversations, interactions, log } = context;
	const { delivery, key, user, credential } = run;
	const access = new DeliveryAccess(delivery, run.resolveCredential);
	// Progress render failures are tolerated by the MCP client. Each surface
	// write rechecks authorization, including cached and terminal replies.
	const currentCredential = () => access.credential();
	currentCredential();
	const surface = createSurface(access);
	if (delivery.record.state === 'submitted' || delivery.record.state === 'blocked') {
		await surface.block(
			'Submission could not be confirmed. Check the original session in OpenCode; it was not repeated.'
		);
		log.warn('delivery_recovery_blocked', { message: delivery.record.reason });
		return;
	}
	let live: LiveReply;
	try {
		live = delivery.liveReply('answer', limit, surface.post, surface.edit);
	} catch (error) {
		await surface.block(errorMessage(error));
		log.warn('delivery_recovery_blocked', { error: errorMessage(error) });
		return;
	}
	surface.start?.();
	let lastText = delivery.record.messages.answer?.[0]?.text ?? '';
	let stopId = '';
	let delivered = false;
	const refresh = (prompt: PendingPrompt) =>
		surface
			.refreshPrompt(prompt)
			.catch((error) => log.warn('prompt_update_failed', { error: errorMessage(error) }));
	const onUpdate = async (update: ChatUpdate) => {
		currentCredential();
		delivery.accepted(update.job, update.conversation);
		if (update.text) lastText = update.text;
		conversations.set(adapter, key, update.conversation);
		stopId = interactions.working(key, user, credential, update.job);
		await live.update(await surface.progress(update, stopId));
	};
	try {
		let result: ChatResult;
		if (delivery.record.state === 'complete') {
			result = {
				text: delivery.record.result ?? '',
				conversation: delivery.record.conversation ?? ''
			};
		} else if (delivery.record.job) {
			result = await chat.resume(delivery.record.job, credential, onUpdate);
		} else {
			const input = delivery.record.input!;
			// Establish an editable platform message before accepting native
			// work, so a lost posting response cannot strand an accepted job.
			await live.update('Working…', true);
			delivery.submitting();
			result = await chat.chat(input, credential, conversations.get(adapter, key), onUpdate);
		}
		while (result.pending) {
			currentCredential();
			surface.waiting?.();
			conversations.set(adapter, key, result.conversation);
			const previous = interactions.forKey(key);
			const prompt = interactions.open(key, user, credential, result);
			if (!prompt) break;
			if (previous && previous.id !== prompt.id) await refresh(previous);
			if (!surface.hasPrompt(prompt.id)) {
				const view = promptView(prompt).text;
				const chunks = splitMessage(view, limit);
				const last = chunks.at(-1);
				delivery.refreshPrompt();
				const promptReply = delivery.liveReply(
					'prompt',
					limit,
					(text) => surface.postPrompt(prompt, text, text === last),
					(id, text) => surface.editPrompt(prompt, id, text, text === last)
				);
				await promptReply.update(view, true);
				const receipts = delivery.record.messages.prompt;
				const lastIndex = chunks.length - 1;
				for (const receipt of receipts.slice(lastIndex + 1))
					await surface.closeControls(
						receipt.id!,
						'Previous controls closed. Use the current controls above.'
					);
				const id = receipts[lastIndex].id!;
				await surface.showPrompt(prompt, id);
				delivery.prompt(id, prompt.questionIndex);
			}
			if ((await interactions.wait(prompt)) === 'cancelled') break;
			result = await chat.resume(prompt.job, currentCredential(), onUpdate);
		}
		currentCredential();
		conversations.set(adapter, key, result.conversation);
		lastText = result.text;
		const text = interactions.cancelled(key) ? 'Work stopped.' : result.text;
		delivery.complete(text, result.conversation);
		await live.update(text, true);
		delivered = true;
	} catch (error) {
		log.warn('conversation_failed', { userId: user, ...run.logFields, error: errorMessage(error) });
		if (access.revoked) return;
		if (error instanceof UnconfirmedDeliveryError) {
			await surface.block(error.message);
		} else if (delivery.record.state !== 'complete') {
			const text = interactions.cancelled(key)
				? 'Work stopped.'
				: `${lastText ? `${lastText}\n\n` : ''}${portalFailureText(error)}`;
			const tracking = Boolean(error instanceof PortalConnectionError && delivery.record.job);
			if (!tracking) delivery.complete(text);
			await live.update(text, true);
			delivered = !tracking;
		}
	} finally {
		surface.end?.(stopId);
		const pending = interactions.forKey(key);
		interactions.close(key);
		try {
			currentCredential();
		} catch {
			/* Never edit private replies after revocation. */
		}
		if (!access.revoked) {
			if (pending) await refresh(pending);
			await surface.cleanup?.();
			const saved = delivery.record.prompt;
			if (!pending && saved)
				await surface
					.closeControls(saved.message, 'Previous controls closed. Use the current response or controls.')
					.catch((error) => log.warn('prompt_update_failed', { error: errorMessage(error) }));
			if (delivered && !access.revoked) delivery.finish();
		}
		if (pending && access.revoked) surface.forgetPrompt(pending.id);
	}
}
