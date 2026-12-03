import { Plugin } from '@opencode/plugin';
import { activity, openCodeCoverage, endSession, report } from './scripts/activity.mjs';

export function observeOpenCode(event) {
	const data = event.data ?? {};
	const session = data.sessionID;
	const mark = (token, busy) => activity('opencode', session, token, busy);
	const token = (kind, id) => {
		if (typeof id !== 'string' || !id || id.length > 1024)
			throw Error('Missing native activity identity');
		return `${kind}:${id}`;
	};
	report(
		() => {
			if (event.type === 'session.execution.started') mark('turn', true);
			if (event.type === 'session.shell.started') mark(token('shell', data.shell?.id), true);
			if (event.type === 'session.shell.ended') mark(token('shell', data.shell?.id), false);
			if (
				[
					'session.execution.succeeded',
					'session.execution.failed',
					'session.execution.interrupted',
					'session.idle'
				].includes(event.type)
			)
				mark('turn', false);
			if (event.type === 'session.deleted') endSession('opencode', session);
			if (event.type === 'session.tool.called') mark(token('tool', data.id), true);
			if (event.type === 'session.tool.success' || event.type === 'session.tool.failed')
				mark(token('tool', data.id), false);
		},
		undefined,
		{ tool: 'opencode', session }
	);
}

export default Plugin.define({
	id: 'fhold.activity',
	setup(context) {
		// Loading occurs before workspace initialization completes. No HTTP callback.
		let setCoverage = () => {};
		report(() => {
			setCoverage = openCodeCoverage(context.location);
		});
		const abort = new AbortController();
		let locationClosed = false;
		void (async () => {
			try {
				for await (const event of context.event.subscribe({ signal: abort.signal })) {
					if (
						event.location &&
						(event.location.directory !== context.location.directory ||
							event.location.workspaceID !== context.location.workspaceID)
					)
						continue;
					if (
						event.type === 'location.shutdown' &&
						event.location?.directory === context.location.directory &&
						event.location.workspaceID === context.location.workspaceID
					)
						locationClosed = true;
					observeOpenCode(event);
				}
			} catch {
				// A failed subscription must not prevent native work.
			} finally {
				// An unexpected clean end also loses observation.
				if (!abort.signal.aborted && !locationClosed) report(() => setCoverage(false));
			}
		})();
		return () => {
			// Native location shutdown precedes plugin cleanup. Preserve the last
			// observation only for that lifecycle; plugin removal/replacement also
			// calls cleanup, but leaves the location able to accept unobserved work.
			// A replacement observer establishes its own coverage during setup.
			if (!locationClosed) report(() => setCoverage(false));
			abort.abort();
		};
	}
});
