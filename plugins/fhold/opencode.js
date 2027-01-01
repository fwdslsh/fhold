import { Plugin } from '@opencode/plugin';
import { createHash, randomUUID } from 'node:crypto';
import { activity, openCodeCoverage, endSession, report } from './scripts/activity.mjs';
import { isManagedOpenCode } from './scripts/runtime.mjs';

// Session IDs are stored in a shared native database. An independent process
// can resume the same ID, but cannot finish another process's observed work.
const standaloneSource = randomUUID();

export function observeOpenCode(event, managed = true) {
	const data = event.data ?? {};
	const id = data.sessionID;
	const session =
		!managed && typeof id === 'string' && id && id.length <= 1024
			? createHash('sha256')
					.update(JSON.stringify([standaloneSource, id]))
					.digest('hex')
			: id;
	const mark = (token, busy) => activity('opencode', session, token, busy);
	const token = (kind, id) => {
		if (typeof id !== 'string' || !id || id.length > 1024)
			throw Error('Missing native activity identity');
		return `${kind}:${id}`;
	};
	const record = () => {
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
	};
	if (managed) report(record, undefined, { tool: 'opencode', session });
	else {
		try {
			record();
		} catch {
			console.error('fhold: standalone OpenCode activity observation failed');
		}
	}
}

export default Plugin.define({
	id: 'fhold.activity',
	setup(context) {
		// HTTP inventories and coverage describe the same managed server.
		// Independent OpenCode processes can only contribute observed work.
		const managed = isManagedOpenCode();
		let loseCoverage = () => {};
		if (managed)
			report(() => {
				loseCoverage = openCodeCoverage(context.location);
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
					observeOpenCode(event, managed);
				}
			} catch {
				// A failed subscription must not prevent native work.
			} finally {
				// An unexpected clean end also loses observation.
				if (managed && !abort.signal.aborted && !locationClosed) report(loseCoverage);
			}
		})();
		return () => {
			// Native location shutdown precedes plugin cleanup. Preserve the last
			// observation only for that lifecycle; plugin removal/replacement also
			// calls cleanup, but leaves the location able to accept unobserved work.
			// A replacement observer establishes its own coverage during setup.
			if (managed && !locationClosed) report(loseCoverage);
			abort.abort();
		};
	}
});
