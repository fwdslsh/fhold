import { Plugin } from '@opencode/plugin/effect';
import { Effect, Stream } from 'effect';
import upstream from 'akm-opencode-v2';
import { randomUUID } from 'node:crypto';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assistantRuntime, isManagedOpenCode } from './scripts/runtime.mjs';

function writeDiagnostic(path, message) {
	try {
		if (message) writeFileSync(path, message, { mode: 0o600 });
		else rmSync(path, { force: true });
	} catch {
		/* Diagnostics must not reject a user's prompt. */
	}
}

export default Plugin.define({
	id: 'fhold.knowledge',
	effect: (context) =>
		Effect.gen(function* () {
			const runtime = assistantRuntime();
			// Each live managed plugin instance owns one diagnostic. A different
			// workspace or a replacement cannot clear it with an unrelated success.
			let path = isManagedOpenCode(runtime)
				? join(runtime, `degraded-knowledge-${randomUUID()}`)
				: undefined;
			const failures = new Map();
			const report = (source, message) => {
				if (message) console.error(`fhold: degraded: ${message}`);
				if (!path) return;
				if (message) failures.set(source, message);
				else if (!failures.delete(source)) return;
				writeDiagnostic(path, failures.values().next().value);
			};
			if (path)
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						writeDiagnostic(path);
						path = undefined;
					})
				);

			// Automatic context runs outside native tool permission checks. This is
			// exclusively the Guardian credential boundary, never a local agent policy.
			const allowed = (sessionID) =>
				Effect.gen(function* () {
					const session = yield* context.session.get({ sessionID });
					return (
						!session.metadata?.fholdGuardian || session.metadata.fholdGuardianKnowledge === true
					);
				});
			const safeSessionHook = (name, hook) =>
				context.session.hook(name, (input) =>
					Effect.gen(function* () {
						if (!(yield* allowed(input.sessionID))) return;
						yield* hook(input);
						report(name);
					}).pipe(
						Effect.catchCause(() =>
							Effect.sync(() =>
								report(
									name,
									'A knowledge hook failed. Other tools remain available; review AKM settings and logs. It will retry on subsequent turns.'
								)
							)
						)
					)
				);
			// Use the released plugin and native registration APIs. Its tool write gate
			// is deliberately not caught: rejected knowledge writes must remain rejected.
			yield* Effect.suspend(() =>
				upstream.effect({
					...context,
					event: {
						...context.event,
						subscribe: () =>
							context.event.subscribe().pipe(
								Stream.filterEffect((event) => {
									// Deleted sessions no longer resolve; native cleanup must still run.
									if (event.type === 'session.deleted') return Effect.succeed(true);
									const id = event.data?.sessionID ?? event.data?.session?.id;
									return id
										? allowed(id).pipe(Effect.catchCause(() => Effect.succeed(false)))
										: Effect.succeed(true);
								})
							)
					},
					tool: {
						...context.tool,
						hook: (name, hook) =>
							context.tool.hook(name, (input) =>
								Effect.gen(function* () {
									if (yield* allowed(input.sessionID)) yield* hook(input);
								})
							)
					},
					session: {
						...context.session,
						hook: (name, hook) =>
							name === 'prompt' || name === 'context'
								? safeSessionHook(name, hook)
								: context.session.hook(name, hook)
					}
				})
			).pipe(
				Effect.catchCause(() =>
					Effect.sync(() =>
						report(
							'setup',
							'Knowledge integration is unavailable. Review AKM configuration and recent logs, then reload OpenCode; other agent tools remain available.'
						)
					)
				)
			);
		})
});
