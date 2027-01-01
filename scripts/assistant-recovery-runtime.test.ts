import { describe, expect, it } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = readFileSync(
	new URL('../containers/assistant/entrypoint.sh', import.meta.url),
	'utf8'
);

function fixture(extra: Record<string, string | undefined> = {}, args: string[] = []) {
	const root = mkdtempSync(join(tmpdir(), 'fhold-recovery-runtime-'));
	const bin = join(root, 'bin');
	mkdirSync(bin);
	const imageManifest = join(root, 'image.json');
	const edition = extra.FIXTURE_EDITION ?? 'aio';
	const editions = JSON.parse(readFileSync(new URL('../packages/skeleton/assistant-editions.json', import.meta.url), 'utf8'));
	writeFileSync(imageManifest, JSON.stringify({ harnesses: editions[edition].harnesses }));
	const log = join(root, 'events');
	const script = join(root, 'entrypoint.sh');
	// Substitute only physical image filesystem preparation in this host fixture.
	// Real command stubs and the production restore/supervision code still run.
	let isolated = source
		.replaceAll('/opt/fhold/tools/package.json', imageManifest)
		.replace('prepare_identity\numask', 'printf "identity\\n" >>"$EVENTS"\numask')
		.replace(
			'\nprepare_filesystem\n',
			'\nprintf "seed\\n" >>"$EVENTS"\n'
		)
		.replace('cd /work', 'cd "$FIXTURE_ROOT"')
		.replace(
			'readonly TASK_SPOOL_DIR=/tmp/fhold-crontabs',
			`readonly TASK_SPOOL_DIR="${root}/crontabs"`
		)
		.replace('if ! refresh_native_plugins >', 'if ! true >');
	if (extra.FIXTURE_MIGRATE_HANG === '1') {
		// Exercise the real timeout/kill path with a shorter fixture deadline.
		isolated = isolated.replace(
			'timeout --kill-after=5s 10m akm',
			'timeout --kill-after=0.1s 0.1s akm'
		);
	}
	if (extra.FIXTURE_HOOK) {
		// The host fixture cannot install a root-owned executable in the image.
		isolated = isolated.replace('if ! trusted_pre_start "$FH_PRE_START_HOOK";', 'if ! test -x "$FH_PRE_START_HOOK";');
		extra.FH_PRE_START_HOOK = join(bin, 'operator hook');
	}
	if (extra.FIXTURE_PROC_EXIT_RACE === '1') {
		// Exit a real writer descendant after its /proc readability check,
		// before the production read. Its owning writer reaps it normally.
		isolated = isolated.replace(
			'IFS= read -r children <"/proc/$parent/task/$parent/children"',
			`if [ "$parent" = "$(<"$FIXTURE_ROOT/proc-race.pid")" ]; then
      kill -KILL "$parent" 2>/dev/null || true
      while [ -e "/proc/$parent" ]; do sleep 0.01; done
      printf 'proc-race-reaped\\n' >>"$EVENTS"
    fi
    IFS= read -r children <"/proc/$parent/task/$parent/children"`
		);
	}
	writeFileSync(script, isolated);
	const writerCheck = `
if [ "$FIXTURE_CHECK_ENV" = 1 ]; then
  for name in FH_RECOVERY_URL FH_RECOVERY_INCLUDE_FILE FH_RECOVERY_PARENT_PID FH_INSTANCE_ID AZURE_CLIENT_ID IDENTITY_ENDPOINT MSI_ENDPOINT IMDS_ENDPOINT; do
    if printenv "$name" >/dev/null; then printf 'environment-leak\n' >>"$EVENTS"; exit 71; fi
  done
  test "\${AKM_AUTO_MEMORY:-1}" != 0
  test -n "$OPENCODE_SERVER_PASSWORD"
  test "$AZURE_OPENAI_API_KEY" = synthetic-provider-value
fi
`;
	const stub = (name: string, body: string) => {
		const path = join(bin, name);
		const check = ['akm', 'supercronic', 'opencode', 'fhold-remote'].includes(name)
			? writerCheck
			: '';
		writeFileSync(path, `#!/usr/bin/env bash\nset -eu\n${check}${body}\n`);
		chmodSync(path, 0o755);
	};
	stub(
		'akm',
		`case "$*" in 'doctor scheduler sync'*)
  printf "sync\\nsync-args %s\\n" "$*" >>"$EVENTS"; sleep "\${FIXTURE_SYNC_SECONDS:-0}"; exit "\${FIXTURE_SYNC_EXIT:-0}" ;;
esac
if [ "\${FIXTURE_HOOK:-}" = success ]; then
  test "$(cat "$FIXTURE_ROOT/draft")" = retained
  test ! -e "$FIXTURE_ROOT/stale"
fi
if [ "$1 $2" = 'config path' ]; then
  printf '%s\\n' "$FIXTURE_ROOT/akm.json"
  exit 0
fi
if [ "$1 $2" = 'config set' ]; then
  test "$3 $5" = 'plugins.redact --silent'
  printf 'redaction-%s\\n' "$4" >>"$EVENTS"
  exit "\${FIXTURE_REDACTION_EXIT:-0}"
fi
if [ "$1" = index ]; then
  test "$*" = 'index --format json -q'
  printf 'index\\n' >>"$EVENTS"
  exit "\${FIXTURE_INDEX_EXIT:-0}"
fi
test "$1 $2" = 'migrate apply'
printf 'migrate\\n' >>"$EVENTS"
if [ "\${FIXTURE_MIGRATE_HANG:-0}" = 1 ]; then trap '' TERM; sleep 10; fi
json='{"status":"current"}'
printf '%s\\n' "\${FIXTURE_MIGRATE_JSON:-$json}"
if [ "\${FIXTURE_MIGRATE_EXIT:-0}" != 0 ]; then printf 'private migration detail\\n' >&2; fi
exit "\${FIXTURE_MIGRATE_EXIT:-0}"`
	);
	writeFileSync(join(root, 'akm.json'), extra.FIXTURE_AKM_CONFIG ?? JSON.stringify({ plugins: { redact: { pii: true, highEntropy: true } } }));
	stub('fhold-keepalive', `if [ "\${FIXTURE_KEEPALIVE_EXIT:-0}" != 0 ]; then exit "$FIXTURE_KEEPALIVE_EXIT"; fi
exec '${process.execPath}' '${new URL('../plugins/fhold/scripts/activity.mjs', import.meta.url).pathname}' "$@"`);
	stub(
		'curl',
		`if [ "\${FIXTURE_DELAY_READY:-0}" = 1 ]; then test -e "$FIXTURE_ROOT/native-ready"; fi
if [[ "\${!#}" = */api/config ]]; then
  printf 'workspace-init\\n' >>"$EVENTS"
  exit "\${FIXTURE_WORKSPACE_EXIT:-0}"
fi`
	);
	stub('supercronic', "trap 'exit 0' TERM; while sleep 0.1; do :; done");
	stub(
		'fhold-remote',
		'printf "remote\\nremote-%s\\n" "$1" >>"$EVENTS"; trap \'exit 0\' TERM; while sleep 0.1; do :; done'
	);
	stub(
		'fixture-descendant',
		'printf "descendant\\n" >>"$EVENTS"; trap \'printf "descendant-stopped\\n" >>"$EVENTS"; exit 0\' TERM; while sleep 0.1; do :; done'
	);
	stub(
		'opencode',
		`
if [ "\${FIXTURE_DESCENDANT:-0}" = 1 ]; then
  setsid fixture-descendant &
fi
trap 'printf "native-stopped\\n" >>"$EVENTS"; exit 0' TERM
if [ "\${FIXTURE_PROC_EXIT_RACE:-0}" = 1 ]; then
  sleep 30 &
  race_pid=$!
  printf '%s\\n' "$race_pid" >"$FIXTURE_ROOT/proc-race.pid"
  printf 'native\\n' >>"$EVENTS"
  wait "$race_pid" 2>/dev/null || true
else
  printf '%s\\n' "$@" >"$FIXTURE_ROOT/opencode-args"
  printf 'native\\n' >>"$EVENTS"
fi
while sleep 0.1; do :; done`
	);
	stub(
		'fhold-recovery',
		`
if [ "$1" = status ]; then exit 0; fi
printf 'recovery\n' >>"$EVENTS"
if [ "$FIXTURE_CHECK_ENV" = 1 ]; then
  test -n "$FH_RECOVERY_URL"
  test "$FH_RECOVERY_INCLUDE_FILE" = /run/synthetic-includes.json
  test -n "$FH_RECOVERY_PARENT_PID"
  test "$FH_INSTANCE_ID" = synthetic-instance
  test "$AZURE_CLIENT_ID" = synthetic-identity
  printf 'recovery-environment-retained\n' >>"$EVENTS"
fi
test ! -e "$FH_RUNTIME_DIR/recovery-writers-started"
if [ "\${FIXTURE_BLOCKED_STATUS:-0}" != 1 ]; then test ! -e "$FH_RUNTIME_DIR/recovery-status.json"; fi
trap 'printf "final-checkpoint\\n" >>"$EVENTS"; sleep "\${FIXTURE_FINAL_SECONDS:-0}"; if [ "\${FIXTURE_FINAL_EXIT:-0}" != 0 ]; then exit "$FIXTURE_FINAL_EXIT"; fi; printf "final-complete\\n" >>"$EVENTS"; printf "released\\n" >>"$EVENTS"; exit 0' TERM
if [ "\${FIXTURE_RESTORE_FAIL:-0}" = 1 ]; then exit 1; fi
sleep 0.3
printf 'restored\n' >>"$EVENTS"
touch "$FH_RUNTIME_DIR/recovery-restored"
while sleep 0.1; do :; done`
	);
	if (extra.FIXTURE_HOOK) {
		stub('operator hook', `
echo hook >>"$EVENTS"
echo private-diagnostic >&2
test -z "\${FH_RECOVERY_URL:-}\${FH_RECOVERY_CREDENTIAL_FILE:-}\${FH_RECOVERY_PARENT_PID:-}\${IDENTITY_HEADER:-}"
case "$FIXTURE_HOOK" in
  success)
    test -f "$FIXTURE_ROOT/stale"
    rm "$FIXTURE_ROOT/stale"
    echo retained >"$FIXTURE_ROOT/draft" ;;
  fail) exit 42 ;;
  wait) setsid "$FIXTURE_ROOT/bin/fixture-descendant" & wait ;;
esac`);
		writeFileSync(join(root, 'stale'), 'boot without recovery');
		// Use the real recovery loop and signals, substituting only storage.
		const runner = join(root, 'worker.mjs');
		writeFileSync(runner, `
import {runRecovery} from '${new URL('../containers/assistant/fhold-recovery.mjs', import.meta.url).href}';
import {appendFileSync,writeFileSync} from 'node:fs';
const event = name => appendFileSync(process.env.EVENTS, name+'\\n');
const engine = {
  status: () => ({lastCheckpointTick:null,lastCheckpointAt:null}),
  async acquireRestore(){writeFileSync(process.env.FIXTURE_ROOT+'/stale','restored');event('restored');},
  async renew(){event('renew');if(process.env.FIXTURE_LOST) throw Error('private-diagnostic');},
  async checkpoint(){event('checkpoint');},
  async release(){event('released');}
};
try {await runRecovery({runtimeDir:process.env.FH_RUNTIME_DIR,probePort:0,intervalSeconds:60,maxUnsavedSeconds:300},{engine});}
catch {process.exitCode=1;}`);
		stub('fhold-recovery', `test "$FH_RECOVERY_AKM_INDEX_RESTORE" = 0
exec '${process.execPath}' --no-env-file '${runner}'`);
	}
	if (extra.FIXTURE_STALE_RUNTIME === '1') {
		const runtime = join(root, 'runtime');
		mkdirSync(runtime);
		for (const name of ['recovery-restored', 'recovery-writers-started', 'recovery-status.json', 'degraded-activity', 'pre-start-complete', 'pre-start-accepted']) {
			writeFileSync(join(runtime, name), 'stale fixture');
		}
	}
	if (extra.FIXTURE_BLOCKED_STATUS === '1')
		mkdirSync(join(root, 'runtime/recovery-status.json'), { recursive: true });
	if (extra.FIXTURE_BLOCKED_OPTIONAL_PID)
		mkdirSync(join(root, `runtime/${extra.FIXTURE_BLOCKED_OPTIONAL_PID}.pid`), { recursive: true });
	const child = spawn('bash', [script, ...args], {
		env: {
			...process.env,
			PATH: `${bin}:/usr/bin:/bin`,
			EVENTS: log,
			FIXTURE_ROOT: root,
			FIXTURE_CHECK_ENV: '0',
			FH_RUNTIME_DIR: join(root, 'runtime'),
			// Lifecycle command fixtures must never connect to the desktop's bus.
			// Native keyring behavior is covered by shipped-image smokes.
			XDG_RUNTIME_DIR: undefined,
			DBUS_SESSION_BUS_ADDRESS: undefined,
			FH_SCHEDULER_ENABLED: '0',
			FH_CODEX_REMOTE: '0',
			FH_CLAUDE_REMOTE: '0',
			AKM_AUTO_MEMORY: undefined,
			AKM_AUTO_LEARNING: undefined,
			FH_SHUTDOWN_SECONDS: '2',
			OPENCODE_SERVER_PASSWORD: 'fixture-only',
			...extra
		},
		stdio: ['ignore', 'ignore', 'pipe']
	});
	let stderr = '';
	child.stderr?.on('data', (chunk) => {
		stderr += chunk.toString();
	});
	return {
		child,
		root,
		stderr: () => stderr,
		events: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
	};
}

const finished = (child: ChildProcess) =>
	new Promise<number | null>((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode);
		else child.once('close', resolve);
	});

async function until(check: () => boolean) {
	const deadline = Date.now() + 4000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error('fixture deadline exceeded');
		await Bun.sleep(20);
	}
}

describe('Assistant recovery lifecycle command fixtures', () => {
	it.each(['--help', '-h'])('%s exits without running startup or changing live runtime files', async (flag) => {
		const run = fixture({ FIXTURE_STALE_RUNTIME: '1' }, [flag]);
		try {
			// Before the fix, this ran startup until the server was launched.
			await until(() => run.child.exitCode !== null || run.events().includes('native'));
			expect(run.child.exitCode).toBe(0);
			expect(run.events()).toEqual([]);
			expect(readFileSync(join(run.root, 'runtime/recovery-restored'), 'utf8')).toBe('stale fixture');
			expect(existsSync(join(run.root, 'runtime/assistant.pid'))).toBe(false);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});

	const hookEnv = {
		FH_RECOVERY_URL: 'file:///fixture',
		FH_RECOVERY_CREDENTIAL_FILE: '/fixture/credential',
		FH_RECOVERY_AKM_INDEX_RESTORE: '1',
		IDENTITY_HEADER: 'synthetic',
		FIXTURE_STALE_RUNTIME: '1'
	};
	for (const recovery of [true, false])
		it(`prepares files once before first native access with recovery ${recovery ? 'on' : 'off'}`, async () => {
			const run = fixture({ ...hookEnv, FH_RECOVERY_URL: recovery ? hookEnv.FH_RECOVERY_URL : '', FIXTURE_HOOK: 'success' });
			try {
				await until(() => run.events().includes('native'));
				expect(run.events().slice(0, recovery ? 6 : 4)).toEqual(recovery
					? ['identity', 'restored', 'seed', 'hook', 'renew', 'migrate']
					: ['identity', 'seed', 'hook', 'migrate']);
				expect(run.events().filter(event => event === 'hook')).toHaveLength(1);
				expect(run.stderr()).not.toContain('private-diagnostic');
			} finally {
				run.child.kill('SIGTERM');
				expect(await finished(run.child)).toBe(0);
			}
			if (recovery) expect(run.events().slice(-2)).toEqual(['checkpoint', 'released']);
		}, 10000);

	for (const reason of ['fail', 'timeout', 'cancel', 'ownership loss', 'ownership loss during hook'])
		it(`blocks startup and skips publication on pre-start ${reason}`, async () => {
			const run = fixture({
				...hookEnv,
				FIXTURE_HOOK: reason === 'fail' ? 'fail' : reason === 'ownership loss' ? 'success' : 'wait',
				FH_PRE_START_TIMEOUT_SECONDS: reason === 'timeout' ? '1' : '5',
				FIXTURE_LOST: reason.startsWith('ownership loss') ? '1' : undefined
			});
			try {
				if (reason === 'cancel') {
					await until(() => run.events().includes('descendant'));
					run.child.kill('SIGTERM');
				}
				expect(await finished(run.child)).toBe(1);
				expect(run.events()).toContain('hook');
				if (run.events().includes('descendant')) {
					expect(run.events()).toContain('descendant-stopped');
					expect(run.events().indexOf('descendant-stopped')).toBeLessThan(run.events().indexOf('released'));
				}
				expect(run.events()).not.toContain('migrate');
				expect(run.events()).not.toContain('native');
				expect(run.events()).not.toContain('checkpoint');
				expect(run.events()).toContain('released');
				expect(run.stderr()).not.toContain('private-diagnostic');
				expect(JSON.parse(readFileSync(join(run.root, 'runtime/recovery-status.json'), 'utf8')).state).toBe('failed');
			} finally { run.child.kill('SIGTERM'); await finished(run.child); }
		}, 10000);

	it('rejects a relative or assistant-controlled executable before native access', async () => {
		for (const path of ['relative', '/tmp/../usr/bin/true', '/proc/self/exe']) {
			const run = fixture({ FH_PRE_START_HOOK: path });
			expect(await finished(run.child)).toBe(1);
			expect(run.stderr()).toContain('operator-controlled executable');
			expect(run.events()).not.toContain('migrate');
		}
	});
	for (const edition of ['slim', 'claude', 'codex', 'aio'])
		it(`${edition} starts only its included native supervisors with default-on remote flags`, async () => {
			const run = fixture({ FIXTURE_EDITION: edition, FH_CODEX_REMOTE: undefined, FH_CLAUDE_REMOTE: undefined });
			try {
				const included = ['claude', 'codex'].filter((tool) => edition === 'aio' || edition === tool);
				await until(() => ['native', ...included.map((tool) => `remote-${tool}`)].every((name) => run.events().includes(name)));
				for (const tool of ['claude', 'codex']) expect(run.events().includes(`remote-${tool}`)).toBe(included.includes(tool));
				expect(run.events()).not.toContain('sync');
			} finally { run.child.kill('SIGTERM'); await finished(run.child); }
		});

	it('bounds a stuck optional native migration before starting the core', async () => {
		const run = fixture({ FIXTURE_MIGRATE_HANG: '1' });
		try {
			await until(() => run.events().includes('native'));
			expect(run.child.exitCode).toBeNull();
			expect(run.stderr()).toContain('AKM migration did not finish within 10 minutes');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	// The fixture permits up to 4s for startup, 2s for TERM and 2s to reap
	// descendants. A 5s harness cutoff can kill cleanup before final checkpoint.
	it('runs native migration after restore and before agent/task writers, retaining optional failures privately', async () => {
		const run = fixture({
			FH_RECOVERY_URL: 'file:///synthetic',
			FH_SCHEDULER_ENABLED: '1',
			FIXTURE_MIGRATE_EXIT: '1'
		});
		try {
			await until(() => run.events().includes('native') && run.events().includes('sync'));
			const events = run.events();
			expect(events.indexOf('migrate')).toBeGreaterThan(events.indexOf('restored'));
			expect(events.indexOf('migrate')).toBeLessThan(events.indexOf('native'));
			expect(events.indexOf('migrate')).toBeLessThan(events.indexOf('sync'));
			expect(run.child.exitCode).toBeNull();
			expect(run.stderr()).toContain('AKM migration needs attention');
			expect(run.stderr()).not.toContain('private migration detail');
			expect(readFileSync(join(run.root, 'runtime/akm-migration.log'), 'utf8')).toContain(
				'private migration detail'
			);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	}, 10_000);

	for (const [config, saved] of [
		['{}', ['{"pii":true,"highEntropy":true}']],
		['{"plugins":{"redact":{"pii":false},"curateLimit":9}}', ['{"pii":false,"highEntropy":true}']],
		['{"plugins":{"redact":{"pii":false,"highEntropy":false}}}', []],
		['{"plugins":{"redact":"invalid"}}', []],
		['{invalid', []]
	] as const) {
		it(`turns on only redaction settings that are not set: ${config}`, async () => {
			const run = fixture({ FIXTURE_AKM_CONFIG: config, FH_RECOVERY_URL: 'file:///synthetic' });
			try {
				await until(() => run.events().includes('native'));
				const events = run.events();
				const set = events.filter((event) => event.startsWith('redaction-'));
				expect(set).toEqual(saved.map((value) => `redaction-${value}`));
				for (const event of set) {
					expect(events.indexOf(event)).toBeGreaterThan(events.indexOf('migrate'));
					expect(events.indexOf(event)).toBeLessThan(events.indexOf('native'));
				}
				expect(existsSync(join(run.root, 'runtime/degraded-akm-redaction'))).toBe(false);
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		}, 10_000);
	}

	it('warns when redaction cannot be turned on', async () => {
		const run = fixture({ FIXTURE_AKM_CONFIG: '{}', FIXTURE_REDACTION_EXIT: '1' });
		try {
			await until(() => run.events().includes('native'));
			expect(readFileSync(join(run.root, 'runtime/degraded-akm-redaction'), 'utf8')).toContain('could not be turned on');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	}, 10_000);

	it('shows what AKM says a converted task may need, grouped by note', async () => {
		const task = (name: string, notes?: string[], status = 'converted') => ({
			filePath: `/stash/tasks/${name}.yml`, status, notes
		});
		const run = fixture({
			FIXTURE_MIGRATE_JSON: JSON.stringify({
				status: 'current',
				taskFilesV5: [task('a', ['clean env']), task('b', ['bash dropped', 'clean env']), task('c'), task('d', ['ignored'], 'skipped')]
			})
		});
		try {
			await until(() => run.events().includes('native'));
			expect(readFileSync(join(run.root, 'runtime/degraded-akm-migration-notes'), 'utf8')).toBe(
				'AKM converted scheduled tasks that may need changes by hand. b.yml: bash dropped a.yml, b.yml: clean env\n'
			);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	}, 10_000);

	it('shows no conversion warning when AKM converted nothing or its result is unreadable', async () => {
		for (const FIXTURE_MIGRATE_JSON of ['{"status":"current"}', 'not json']) {
			const run = fixture({ FIXTURE_MIGRATE_JSON });
			try {
				await until(() => run.events().includes('native'));
				expect(existsSync(join(run.root, 'runtime/degraded-akm-migration-notes'))).toBe(false);
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		}
	}, 10_000);

	it('builds the AKM index once after migration, reporting failure as degraded', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///synthetic', FIXTURE_INDEX_EXIT: '1' });
		const degraded = join(run.root, 'runtime/degraded-akm-index');
		try {
			await until(() => run.events().includes('native') && existsSync(degraded));
			const events = run.events();
			expect(events.filter((event) => event === 'index')).toHaveLength(1);
			expect(events.indexOf('index')).toBeGreaterThan(events.indexOf('migrate'));
			expect(readFileSync(degraded, 'utf8')).toContain('AKM index could not be built');
			expect(run.child.exitCode).toBeNull();
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	}, 10_000);

	it('uses safe default recovery budgets when numeric settings are malformed', async () => {
		for (const value of ['0', '-1', 'false', '1.5', '3601']) {
			const run = fixture({ FH_RECOVERY_OPERATION_TIMEOUT_SECONDS: value });
			try {
				await until(() => run.events().includes('native'));
				expect(run.child.exitCode).toBeNull();
				expect(readFileSync(join(run.root, 'runtime/degraded-configuration'), 'utf8')).toContain(
					'defaults'
				);
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		}
	});

	it('defers periodic snapshots until native database startup has finished', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_DELAY_READY: '1' });
		try {
			await until(() => run.events().includes('native'));
			await Bun.sleep(300);
			expect(existsSync(join(run.root, 'runtime/recovery-writers-started'))).toBe(false);
			expect(run.child.exitCode).toBeNull();
			writeFileSync(join(run.root, 'native-ready'), 'ready');
			await until(() => existsSync(join(run.root, 'runtime/recovery-writers-started')));
		} finally {
			run.child.kill('SIGTERM');
			expect(await finished(run.child)).toBe(0);
		}
	});
	it('allows final recovery to outlast the independent writer shutdown budget', async () => {
		const run = fixture({
			FH_RECOVERY_URL: 'file:///fixture',
			FH_SHUTDOWN_SECONDS: '1',
			FH_RECOVERY_OPERATION_TIMEOUT_SECONDS: '2',
			FIXTURE_FINAL_SECONDS: '2'
		});
		await until(() => run.events().includes('native'));
		run.child.kill('SIGTERM');
		expect(await finished(run.child)).toBe(0);
		const events = run.events();
		expect(events).toContain('final-complete');
		expect(events).toContain('released');
		expect(events.indexOf('native-stopped')).toBeLessThan(events.indexOf('final-checkpoint'));
		expect(events.indexOf('final-complete')).toBeLessThan(events.indexOf('released'));
		expect(run.stderr()).toContain('recovery checkpoint completed and owner released');
	});
	it('ignores repeated TERM while the stopped-writer checkpoint is finishing', async () => {
		const run = fixture({
			FH_RECOVERY_URL: 'file:///fixture',
			FIXTURE_FINAL_SECONDS: '1'
		});
		try {
			await until(() => run.events().includes('native'));
			run.child.kill('SIGTERM');
			await until(() => run.events().includes('final-checkpoint'));
			expect(run.child.kill('SIGTERM')).toBe(true);
			expect(await finished(run.child)).toBe(0);
			expect(run.events().filter((event) => event === 'final-checkpoint')).toHaveLength(1);
			expect(run.events().filter((event) => event === 'released')).toHaveLength(1);
			expect(run.stderr()).toContain('recovery checkpoint completed and owner released');
			expect(run.stderr()).not.toContain('recovery failed');
		} finally {
			// A failed assertion must not leave this fixture waiting for its full
			// production shutdown budget or leave its isolated recovery stub alive.
			if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill('SIGKILL');
			await finished(run.child);
			if (run.child.exitCode !== 0) {
				try {
					const pid = Number(readFileSync(join(run.root, 'runtime/recovery.pid'), 'utf8'));
					if (
						readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(
							join(run.root, 'bin/fhold-recovery')
						)
					)
						process.kill(-pid, 'SIGKILL');
				} catch {
					// Already stopped, or startup never reached the recovery worker.
				}
			}
		}
	});
	it('finishes recovery when a writer exits between its /proc check and read', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_PROC_EXIT_RACE: '1' });
		try {
			await until(() => run.events().includes('native'));
			run.child.kill('SIGTERM');
			expect(await finished(run.child)).toBe(0);
			expect(run.events()).toContain('proc-race-reaped');
			expect(run.events()).toContain('final-complete');
			expect(run.events()).toContain('released');
			expect(run.stderr()).not.toContain('/proc/');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
			// A failing regression must not leave its isolated recovery stub alive.
			const pidFile = join(run.root, 'runtime/recovery.pid');
			if (existsSync(pidFile)) {
				try {
					process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
				} catch {
					// The successful production shutdown already reaped this group.
				}
			}
		}
	});
	it('reports recovery shutdown failure instead of claiming a successful stop', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_FINAL_EXIT: '1' });
		await until(() => run.events().includes('native'));
		run.child.kill('SIGTERM');
		expect(await finished(run.child)).toBe(1);
		expect(run.events()).toContain('final-checkpoint');
		expect(run.events()).not.toContain('released');
		expect(run.stderr()).toContain('shutdown: recovery failed');
		expect(run.stderr()).not.toContain('recovery checkpoint completed and owner released');
		expect(run.stderr()).not.toContain('shutdown complete');
	});
	it('disables malformed scheduling intent without preventing native startup', async () => {
		const run = fixture({ FH_SCHEDULER_ENABLED: 'false' });
		try {
			await until(() => run.events().includes('native'));
			expect(run.events()).not.toContain('sync');
			expect(run.child.exitCode).toBeNull();
			expect(existsSync(join(run.root, 'runtime/degraded-configuration'))).toBe(true);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('does not block native startup on slow or failing initial task sync', async () => {
		const run = fixture({
			FH_SCHEDULER_ENABLED: '1',
			FIXTURE_SYNC_SECONDS: '30',
			FIXTURE_SYNC_EXIT: '1'
		});
		try {
			await until(() => ['native', 'sync'].every((event) => run.events().includes(event)));
			expect(run.child.exitCode).toBeNull();
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('reports a failed boot task sync as degraded scheduling without stopping the agent', async () => {
		const run = fixture({ FH_SCHEDULER_ENABLED: '1', FIXTURE_SYNC_EXIT: '1' });
		try {
			await until(() => existsSync(join(run.root, 'runtime/degraded-task-sync')));
			expect(readFileSync(join(run.root, 'runtime/degraded-task-sync'), 'utf8')).toContain(
				'retries every minute'
			);
			expect(run.events()).toContain('native');
			expect(run.child.exitCode).toBeNull();
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('a stopped scheduler does not stop native sessions or the recovery owner', async () => {
		const run = fixture({ FH_SCHEDULER_ENABLED: '1', FH_RECOVERY_URL: 'file:///fixture' });
		try {
			await until(() => ['native', 'sync'].every((event) => run.events().includes(event)));
			process.kill(Number(readFileSync(join(run.root, 'runtime/scheduler.pid'), 'utf8')), 'SIGTERM');
			await Bun.sleep(150);
			expect(run.child.exitCode).toBeNull();
			expect(run.events()).not.toContain('native-stopped');
			expect(run.events()).not.toContain('released');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('a keep-alive initialization failure disables only keep-alive', async () => {
		const run = fixture({
			FH_SCHEDULER_ENABLED: '1',
			FH_KEEPALIVE_URL: 'invalid',
			FIXTURE_KEEPALIVE_EXIT: '1'
		});
		try {
			await until(() => ['native', 'sync'].every((event) => run.events().includes(event)));
			expect(run.child.exitCode).toBeNull();
			expect(readFileSync(join(run.root, 'runtime/degraded-keepalive'), 'utf8')).toContain(
				'Correct'
			);
			expect(readFileSync(join(run.root, 'crontabs/fhold'), 'utf8')).not.toContain(
				'fhold-keepalive tick'
			);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	for (const mode of [undefined, 'off', 'confirmed', 'aggressive', 'always'])
		it(`keepalive mode ${mode ?? 'default'} controls scheduler startup despite a configured URL`, async () => {
			const run = fixture({ FH_KEEPALIVE_MODE: mode, FH_KEEPALIVE_URL: 'http://synthetic.invalid/tick' });
			try {
				await until(() => run.events().includes('native'));
				const enabled = mode !== undefined && mode !== 'off';
				if (enabled) await until(() => existsSync(join(run.root, 'runtime/scheduler.pid')));
				expect(existsSync(join(run.root, 'runtime/scheduler.pid'))).toBe(enabled);
				const cron = join(run.root, 'crontabs/fhold');
				expect(existsSync(cron) && readFileSync(cron, 'utf8').includes('fhold-keepalive tick')).toBe(enabled);
				expect(existsSync(join(run.root, 'runtime/degraded-keepalive'))).toBe(false);
				expect(run.child.exitCode).toBeNull();
			} finally { run.child.kill('SIGTERM'); await finished(run.child); }
		});
	it('keep-alive alone starts the scheduler without installing task rows', async () => {
		const run = fixture({ FH_KEEPALIVE_MODE: 'aggressive', FH_KEEPALIVE_URL: 'http://synthetic.invalid/tick' });
		try {
			await until(() => existsSync(join(run.root, 'runtime/scheduler.pid')));
			await Bun.sleep(150);
			expect(run.events()).not.toContain('sync');
		} finally { run.child.kill('SIGTERM'); await finished(run.child); }
	});
	for (const recovery of ['', 'file:///fixture'])
		it(`initializes native workspace once for unused keepalive with recovery ${Boolean(recovery)}`, async () => {
			const run = fixture({
				FH_KEEPALIVE_MODE: 'aggressive',
				FH_KEEPALIVE_URL: 'http://synthetic.invalid/tick',
				FH_RECOVERY_URL: recovery,
				FIXTURE_DELAY_READY: '1'
			});
			try {
				await until(() => run.events().includes('native'));
				expect(run.events()).not.toContain('workspace-init');
				writeFileSync(join(run.root, 'native-ready'), 'ready');
				await until(() => run.events().includes('workspace-init'));
				await Bun.sleep(150);
				expect(run.events().filter((event) => event === 'workspace-init')).toHaveLength(1);
				expect(run.child.exitCode).toBeNull();
				expect(existsSync(join(run.root, 'runtime/recovery-writers-started'))).toBe(
					Boolean(recovery)
				);
				// Only the actual native plugin may establish activity coverage.
				expect(existsSync(join(run.root, 'runtime/activity/opencode.ready'))).toBe(false);
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});
	it('failed workspace activation stays conservative without blocking essential recovery', async () => {
		const run = fixture({
			FH_KEEPALIVE_MODE: 'aggressive',
			FH_KEEPALIVE_URL: 'http://synthetic.invalid/tick',
			FH_RECOVERY_URL: 'file:///fixture',
			FIXTURE_WORKSPACE_EXIT: '22'
		});
		try {
			await until(() => run.stderr().includes('default workspace activity could not initialize'));
			expect(existsSync(join(run.root, 'runtime/degraded-activity'))).toBe(false);
			expect(run.child.exitCode).toBeNull();
			expect(existsSync(join(run.root, 'runtime/recovery-writers-started'))).toBe(true);
			expect(existsSync(join(run.root, 'runtime/activity/opencode.ready'))).toBe(false);
			expect(run.events().filter((event) => event === 'workspace-init')).toHaveLength(1);
			run.child.kill('SIGTERM');
			expect(await finished(run.child)).toBe(0);
			expect(run.events()).toContain('final-complete');
			expect(run.events()).toContain('released');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('passes each configured browser origin to OpenCode as --cors', async () => {
		const run = fixture({ FH_OPENCODE_CORS: 'https://ui.example.com, http://localhost:5173' });
		try {
			await until(() => run.events().includes('native'));
			const args = readFileSync(join(run.root, 'opencode-args'), 'utf8').trim().split('\n');
			expect(args.slice(-4)).toEqual([
				'--cors',
				'https://ui.example.com',
				'--cors',
				'http://localhost:5173'
			]);
			expect(existsSync(join(run.root, 'runtime/degraded-configuration'))).toBe(false);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	for (const value of ['*', 'https://ui.example.com/', 'https://ui.example.com,https://*.example.com'])
		it(`ignores an invalid browser origin list (${value}) and still starts OpenCode`, async () => {
			const run = fixture({ FH_OPENCODE_CORS: value });
			try {
				await until(() => run.events().includes('native'));
				expect(readFileSync(join(run.root, 'opencode-args'), 'utf8')).not.toContain('--cors');
				expect(readFileSync(join(run.root, 'runtime/degraded-configuration'), 'utf8')).toContain(
					'runtime settings are invalid'
				);
				expect(run.stderr()).toContain('FH_OPENCODE_CORS');
				expect(run.child.exitCode).toBeNull();
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});
	for (const name of ['FH_CODEX_REMOTE', 'FH_CLAUDE_REMOTE', 'FH_CODEX_SANDBOX'])
		it(`invalid optional ${name} does not prevent native assistant startup`, async () => {
			const run = fixture({ [name]: 'false' });
			try {
				await until(() => run.events().includes('native'));
				expect(run.child.exitCode).toBeNull();
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});

	for (const tool of ['codex', 'claude'] as const)
		it(`restores before writers and starts enabled ${tool} with scheduling off on every boot`, async () => {
			const run = fixture({
				FH_RECOVERY_URL: 'file:///fixture',
				[`FH_${tool.toUpperCase()}_REMOTE`]: '1',
				FH_CODEX_SANDBOX: 'danger-full-access'
			});
			try {
				await until(() =>
					[`remote-${tool}`, 'native'].every((event) => run.events().includes(event))
				);
				const events = run.events();
				expect(events.indexOf('restored')).toBeLessThan(events.indexOf('seed'));
				expect(events.indexOf('seed')).toBeLessThan(events.indexOf('native'));
				expect(events.indexOf('restored')).toBeLessThan(events.indexOf(`remote-${tool}`));
				expect(events).not.toContain(`remote-${tool === 'claude' ? 'codex' : 'claude'}`);
				expect(events).not.toContain('sync');
				expect(existsSync(join(run.root, 'crontabs'))).toBe(false);
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});

	for (const recoveryUrl of [undefined, 'file:///fixture'])
		it(`starts both native workers with omitted flags, scheduling off and recovery ${recoveryUrl ? 'on' : 'off'}`, async () => {
			const run = fixture({
				FH_RECOVERY_URL: recoveryUrl,
				FH_CODEX_REMOTE: undefined,
				FH_CLAUDE_REMOTE: undefined
			});
			try {
				await until(() =>
					['remote-claude', 'remote-codex', 'native'].every((event) => run.events().includes(event))
				);
				if (recoveryUrl) {
					for (const tool of ['claude', 'codex'])
						expect(run.events().indexOf('restored')).toBeLessThan(
							run.events().indexOf(`remote-${tool}`)
						);
				}
				expect(run.events()).not.toContain('sync');
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});

	it('keeps explicitly disabled native workers off even though startup defaults on', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture' });
		try {
			await until(() => run.events().includes('native'));
			expect(run.events()).not.toContain('remote');
			expect(run.events()).not.toContain('sync');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});

	it('failed restore never starts state writers', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_RESTORE_FAIL: '1' });
		expect(await finished(run.child)).toBe(1);
		expect(run.events()).not.toContain('seed');
		expect(run.events()).not.toContain('sync');
		expect(run.events()).not.toContain('native');
	});
	it('retains recovery authority only in the recovery worker environment', async () => {
		const run = fixture({
			FIXTURE_CHECK_ENV: '1',
			FH_RECOVERY_URL: 'file:///fixture',
			FH_INSTANCE_ID: 'synthetic-instance',
			FH_RECOVERY_INCLUDE_FILE: '/run/synthetic-includes.json',
			AZURE_CLIENT_ID: 'synthetic-identity',
			AZURE_OPENAI_API_KEY: 'synthetic-provider-value',
			IDENTITY_ENDPOINT: 'synthetic-endpoint',
			MSI_ENDPOINT: 'synthetic-endpoint',
			IMDS_ENDPOINT: 'synthetic-endpoint',
			FH_CODEX_REMOTE: '1',
			FH_SCHEDULER_ENABLED: '1'
		});
		try {
			await until(() =>
				['remote', 'native', 'sync', 'recovery-environment-retained'].every((event) =>
					run.events().includes(event)
				)
			);
			expect(run.events()).toContain('recovery-environment-retained');
			expect(run.events()).toContain('sync');
			expect(run.events()).toContain('native');
			expect(run.events()).not.toContain('environment-leak');
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});

	it('clears generated stale restore and writer gates before the new worker starts', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_STALE_RUNTIME: '1' });
		try {
			await until(() => run.events().includes('native'));
			expect(run.events().indexOf('restored')).toBeLessThan(run.events().indexOf('seed'));
			expect(existsSync(join(run.root, 'runtime/degraded-activity'))).toBe(false);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	it('does not block startup when an old diagnostic status cannot be removed', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_BLOCKED_STATUS: '1' });
		try {
			await until(() => run.events().includes('native'));
			expect(run.events().indexOf('restored')).toBeLessThan(run.events().indexOf('native'));
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
	for (const feature of ['scheduler', 'codex', 'claude']) {
		it(`a blocked optional ${feature} PID file does not stop the agent`, async () => {
			const run = fixture({
				FIXTURE_BLOCKED_OPTIONAL_PID: feature,
				FH_SCHEDULER_ENABLED: feature === 'scheduler' ? '1' : '0',
				FH_CODEX_REMOTE: feature === 'codex' ? '1' : '0',
				FH_CLAUDE_REMOTE: feature === 'claude' ? '1' : '0'
			});
			try {
				await until(() => run.events().includes('native'));
				await new Promise((resolve) => setTimeout(resolve, 100));
				expect(run.child.exitCode).toBeNull();
			} finally {
				run.child.kill('SIGTERM');
				await finished(run.child);
			}
		});
	}

	it('refuses relative, root-alias, and symbolic-link runtime paths before writes', async () => {
		for (const runtime of ['relative', '/', '/tmp/..', '/tmp/./private', '/tmp//private']) {
			const run = fixture({ FH_RUNTIME_DIR: runtime });
			expect(await finished(run.child)).toBe(1);
			expect(run.events()).toEqual([]);
		}
	});

	it('stops native writers and descendants before final checkpoint and release', async () => {
		const run = fixture({ FH_RECOVERY_URL: 'file:///fixture', FIXTURE_DESCENDANT: '1' });
		await until(() => run.events().includes('descendant'));
		run.child.kill('SIGTERM');
		expect(await finished(run.child)).toBe(0);
		const events = run.events();
		expect(events).toContain('descendant-stopped');
		expect(events).toContain('native-stopped');
		expect(events.indexOf('descendant-stopped')).toBeLessThan(events.indexOf('final-checkpoint'));
		expect(events.indexOf('native-stopped')).toBeLessThan(events.indexOf('final-checkpoint'));
		expect(events.indexOf('final-checkpoint')).toBeLessThan(events.indexOf('released'));
	});

	it('default scheduler syncs tasks once at boot, capturing the image runtime', async () => {
		const run = fixture({ FH_SCHEDULER_ENABLED: '1' });
		try {
			await until(() => ['native', 'sync'].every((event) => run.events().includes(event)));
			await Bun.sleep(150);
			expect(run.events().filter((event) => event.startsWith('sync-args'))).toEqual([
				'sync-args doctor scheduler sync --dispatch --rebind'
			]);
			expect(existsSync(join(run.root, 'runtime', 'scheduler.pid'))).toBe(true);
			expect(existsSync(join(run.root, 'runtime', 'degraded-task-sync'))).toBe(false);
		} finally {
			run.child.kill('SIGTERM');
			await finished(run.child);
		}
	});
});
