#!/usr/bin/env node
// Offline, disposable image test: a real native shell task and the real cron
// drive HTTP requests. This does not qualify any hosting provider's autoscaler.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const image = process.argv[2];
const endurance = process.argv.includes('--endurance');
const mode =
	process.argv.find((arg) => arg.startsWith('--mode='))?.slice(7) ??
	(process.argv.includes('--always') ? 'always' : endurance ? 'aggressive' : undefined);
assert.ok(
	mode === undefined || ['default', 'off', 'confirmed', 'aggressive', 'always'].includes(mode)
);
assert.ok(
	!endurance || mode === 'aggressive',
	'Endurance exercises the aggressive coverage-loss policy'
);
const always = mode === 'always';
assert.ok(image, 'Usage: node scripts/smoke-keepalive.mjs IMAGE');
const name = `fhold-keepalive-smoke-${randomUUID().slice(0, 8)}`;
const password = 'synthetic-keepalive-smoke-only';

function command(args, timeout = 600000, executable = 'docker') {
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		const chunks = [];
		const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
		child.stdout.on('data', (chunk) => chunks.push(chunk));
		child.stderr.on('data', (chunk) => chunks.push(chunk));
		child.once('error', reject);
		child.once('exit', (code) => {
			clearTimeout(timer);
			const output = Buffer.concat(chunks).toString();
			if (code === 0) resolve(output);
			else
				reject(
					Error(
						`Keep-alive image smoke failed: ${output.slice(-4000).replaceAll(password, '[fixture-password]')}`
					)
				);
		});
	});
}

const probe = `
const endurance = ${endurance};
const always = ${always};
const mode = ${JSON.stringify(mode ?? 'aggressive')};
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { activityStatus, observedActivity, includedRemotes, keepaliveStatus } from '/fhold-plugins/fhold/scripts/activity.mjs';
import { OpenCode } from '/opt/fhold/tools/node_modules/@opencode/client/dist/promise/index.js';
const authorization = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
const events = new AbortController();
let eventStream;
let streamReady = false;
let streamFailure;
let unloaded = 0;
const publications = new Map();
let count = 0;
const requestTimes = [];
const sink = createServer((request, response) => {
  assert.equal(request.url, '/tick');
  assert.equal(request.method, 'GET');
  assert.equal(request.headers.authorization, authorization);
  count++;
  requestTimes.push(Date.now());
  response.writeHead(200); response.end();
});
await new Promise(resolve => sink.listen(4100, '127.0.0.1', resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const observed = async () => (await observedActivity('/tmp/fhold-runtime', JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive.json', 'utf8')))).activity;
// Agreed precedence after a latched coverage gap (#126): work that OpenCode
// itself reports as running is busy with degraded coverage, never unknown.
const visibleDespiteGap = observation => observation.activity === 'busy' && observation.degraded === true && observation.reason === 'opencode-coverage-lost';
const observedVisibleDespiteGap = async () => visibleDespiteGap(await observedActivity('/tmp/fhold-runtime', JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive.json', 'utf8'))));
async function until(check, seconds = 90) {
  const deadline = Date.now() + seconds * 1000;
  while (!await check()) {
    if (Date.now() >= deadline) throw Error('Image smoke deadline exceeded');
    await pause(200);
  }
}
async function api(path, body) {
  const response = await fetch('http://127.0.0.1:4096' + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(body?.command ? 90000 : 3000)
  });
  assert.ok(response.ok, 'Native API request failed: ' + response.status);
  if (response.status === 204) return undefined;
  const payload = await response.json();
  return payload.data ?? payload;
}
const gap = '/tmp/fhold-runtime/activity/opencode-coverage-lost';
// OpenCode lists a starting location before its plugin host publishes: until
// the native plugin.updated event /api/plugin has no rows, although the
// observer's setup may already have run. Observing in that window once latched
// a permanent coverage gap (#126). Observe without pausing from the native
// request that starts the location until its plugins are published.
async function observeStart(directory, start) {
  const before = publications.get(directory) ?? 0;
  const config = JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive.json', 'utf8'));
  const reasons = new Set();
  const deadline = Date.now() + 30000;
  const started = start();
  while ((publications.get(directory) ?? 0) === before) {
    if (Date.now() >= deadline) throw Error('Native location did not publish its plugins: ' + directory);
    reasons.add((await observedActivity('/tmp/fhold-runtime', config)).reason);
    assert.equal(existsSync(gap), false, 'A starting native location must not latch a coverage gap: ' + JSON.stringify([...reasons]));
    // An observation can return without I/O; still let native events arrive.
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(reasons.has('opencode-location-starting'), 'The native starting window was not observed, so this run proves nothing about it: ' + JSON.stringify([...reasons]));
  const inventory = await api('/plugin?' + new URLSearchParams({'location[directory]': directory}));
  assert.ok(inventory.some(plugin => plugin.source?.type === 'builtin'), 'A published native inventory lists built-in plugins; an empty one is unpublished');
  assert.ok(inventory.some(plugin => plugin.id === 'fhold.activity' && plugin.state.status === 'active'));
  // The starting request may itself be long-running work; its caller awaits it.
  return {started};
}
// Off and always never consult activity. Prove that against genuine uncertainty:
// natively remove the observer, then run real work for longer than one interval.
async function unobservedWork() {
  const path = process.env.OPENCODE_CONFIG;
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({...config, plugins:[...(config.plugins || []), '-fhold.activity']}));
  await api('/config?location[directory]=/work');
  await until(async () => {
    const inventory = await api('/plugin?location[directory]=/work');
    return inventory.length > 0 && !inventory.some(plugin => plugin.id === 'fhold.activity');
  }, 40);
  const client = OpenCode.make({ baseUrl: 'http://127.0.0.1:4096', headers: { authorization } });
  const location = {directory:'/work'};
  const job = (await client.shell.create({location,cwd:'/work',command:'sleep 22',timeout:60000})).data;
  try {
    await until(async () => (await client.shell.get({id:job.id,location})).data.status !== 'running', 40);
  } finally {
    await client.shell.remove({id:job.id,location}).catch(() => {});
  }
}
try {
  await until(async () => { try { await api('/info'); return true; } catch { return false; } });
  if (mode === 'off' || mode === 'default') {
    await pause(22000);
    assert.equal(count, 0, 'Disabled keep-alive must never send with a configured URL');
    await unobservedWork();
    assert.equal(count, 0, 'Disabled keep-alive must not send during unobserved real work');
    assert.equal(existsSync('/tmp/fhold-runtime/scheduler.pid'), false);
    assert.equal(existsSync('/tmp/fhold-runtime/remote/codex-activity.json'), false);
    assert.equal(existsSync('/tmp/fhold-runtime/degraded-keepalive'), false);
    assert.deepEqual(keepaliveStatus('/tmp/fhold-runtime'), {enabled:false, activity:'disabled', degraded:false});
    console.log(JSON.stringify({mode, heartbeatDisabled:true, schedulerNotStarted:true, unobservedWorkQuiet:true}));
  } else {
  const client = OpenCode.make({ baseUrl: 'http://127.0.0.1:4096', headers: { authorization } });
  eventStream = (async () => {
    try {
      for await (const event of client.event.subscribe({ signal: events.signal, onActivity: () => { streamReady = true; } })) {
        if (event.type === 'location.shutdown' && event.location?.directory === '/work') unloaded++;
        if (event.type === 'plugin.updated' && event.location?.directory) publications.set(event.location.directory, (publications.get(event.location.directory) ?? 0) + 1);
      }
    } catch (error) { if (!events.signal.aborted) streamFailure = error; }
  })();
  await until(() => streamReady, 10);
  // No location-scoped request before this assertion: startup must establish
  // coverage without a test client supplying missing initialization behavior.
  await until(() => includedRemotes().every(tool => {
    try { return JSON.parse(readFileSync('/tmp/fhold-runtime/remote/' + tool + '.json', 'utf8')).state === 'sign-in-needed'; }
    catch { return false; }
  }), 30);
  try { await until(() => activityStatus('/tmp/fhold-runtime') === 'idle', 15); }
  catch { throw Error('Initial activity was ' + activityStatus('/tmp/fhold-runtime') + ': ' + readdirSync('/tmp/fhold-runtime/activity').join(',')); }
  if (!always) {
    // Location jobs have no session ID. Regress #126 through the public SDK,
    // including overlapping jobs and a fresh observer module reading inventory.
    const location = {directory:'/work'};
    const jobs = [];
    try {
      const long = (await client.shell.create({location,cwd:'/work',command:'sleep 45',timeout:60000})).data;
      jobs.push(long.id);
      const short = (await client.shell.create({location,cwd:'/work',command:'sleep 1',timeout:60000})).data;
      jobs.push(short.id);
      let observation;
      await until(async () => {
        observation = await observedActivity('/tmp/fhold-runtime', JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive.json', 'utf8')));
        return observation.activity === 'busy';
      }, 10).catch(async error => {
        throw new Error('Location-shell busy observation failed: ' + JSON.stringify({
          observation,
          jobs: await Promise.all(jobs.map(async id => ({id,status:(await client.shell.get({id,location})).data.status})))
        }), {cause:error});
      });
      await until(async () => (await client.shell.get({id:short.id,location})).data.status !== 'running', 10);
      assert.equal(await observed(), 'busy', 'Completing one job must not clear overlapping work');
      const fresh = await import('/fhold-plugins/fhold/scripts/activity.mjs?location-regression');
      const config = JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive.json', 'utf8'));
      assert.equal((await fresh.observedActivity('/tmp/fhold-runtime', config)).activity, 'busy');
      // Start another ordinary location, exactly as the entrypoint starts /work,
      // while the long job still runs in /work.
      const second = '/work/keepalive-second-location';
      mkdirSync(second);
      await (await observeStart(second, () => api('/config?' + new URLSearchParams({'location[directory]': second})))).started;
      assert.equal((await client.shell.get({id:long.id,location})).data.status, 'running');
      assert.equal(await observed(), 'busy', 'Work in one location stays busy after another location starts');
      // A tick sends before it writes its receipt, and in aggressive mode the
      // one-tick location-starting unknown also sends: wait for a busy, sent receipt.
      const before = count;
      await until(() => {
        const status = keepaliveStatus('/tmp/fhold-runtime');
        return count > before && status.activity === 'busy' && status.sent === true;
      }, 20);
      await client.shell.remove({id:long.id,location});
      jobs.splice(jobs.indexOf(long.id),1);
      await until(async () => (await observed()) === 'idle', 10);
      console.log(JSON.stringify({locationShell:true, overlappingCompletion:true, freshObserverInventory:true, startingLocationNoGap:true, busyHeartbeat:true, cancellationReturnsIdle:true}));
    } finally {
      for (const id of jobs) await client.shell.remove({id,location}).catch(() => {});
    }
  }
  if (always) {
    await until(() => count > 0, 30);
    const first = count;
    await pause(22000);
    assert.ok(count > first, 'Always mode must send while native work is idle');
    const status = JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8'));
    assert.equal(status.mode, 'always');
    assert.equal(status.activity, 'not-checked');
    assert.equal(status.degraded, false);
    assert.equal(status.sent, true);
    const idleRequests = count;
    await unobservedWork();
    assert.ok(count > idleRequests, 'Always mode must keep sending when the observer is actually lost');
    assert.deepEqual(
      (({mode, activity, degraded, sent}) => ({mode, activity, degraded, sent}))(JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8'))),
      {mode:'always', activity:'not-checked', degraded:false, sent:true}
    );
    console.log(JSON.stringify({ alwaysOn: true, idleRequests, unobservedWorkRequests: count - idleRequests, userSchedulesDisabled: true }));
  } else {
  for (const username of ['', 'user']) {
    const response = await fetch('http://127.0.0.1:4096/api/info', {headers:{authorization:'Basic ' + Buffer.from(username + ':' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64')}});
    assert.equal(response.status, 401, 'Only the configured username should authenticate');
  }
  const quiet = count;
  await pause(22000);
  assert.equal(count, quiet, 'Idle native sessions must not send keep-alive');
  // Shorten only the documented native idle TTL for this regression. Observe
  // actual native cleanup before starting work; never write activity markers.
  if (endurance) {
  await until(() => unloaded > 0, 130);
  assert.equal(streamFailure, undefined);
  assert.equal(activityStatus('/tmp/fhold-runtime'), 'idle', 'Normal native workspace unload must preserve idle');
  const afterUnload = count;
  await pause(62000);
  assert.equal(count, afterUnload, 'Unloaded idle workspace must remain quiet for three intervals');
  }
  if (endurance) await until(async () => (await api('/debug/location')).length === 0, 130);
  const session = await api('/session', {title:'Disposable keep-alive qualification', location:{directory:'/work'}});
  await api('/session/' + session.id + '/synthetic', {resume:false, text:'Append-only history fixture; do not execute.'});
  await pause(500);
  assert.equal(activityStatus('/tmp/fhold-runtime'), 'idle', 'Append-only history is not active work');
  const work = () => api('/session/' + session.id + '/shell', {command:'sleep 45; printf fhold-keepalive-complete'});
  // Creating a session and appending history do not start a location. After a
  // natural unload, real work does: it restarts the location, and its shell
  // exists before the replacement observer's plugins are published.
  if (endurance) assert.deepEqual(await api('/debug/location'), [], 'Only real work restarts the unloaded location');
  const task = endurance ? (await observeStart('/work', work)).started : work();
  await until(() => activityStatus('/tmp/fhold-runtime') === 'busy', 10);
  console.log('Native OpenCode work was observed; waiting for real scheduler ticks.');
  await task;
  assert.ok(count >= quiet + 2, 'The scheduler must keep sending during long native work');
  await until(() => activityStatus('/tmp/fhold-runtime') === 'idle', 10);
  const completed = count;
  await pause(22000);
  assert.equal(count, completed, 'Keep-alive must stop after native work finishes');
  const status = JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8'));
  assert.equal(status.activity, 'idle');
  assert.equal(status.sent, false);
  const cron = readFileSync('/tmp/fhold-crontabs/fhold', 'utf8');
  assert.ok(cron.includes('fhold-keepalive tick'));
  assert.ok(!cron.includes('# akm:task'), 'User scheduling remains disabled');
  console.log(JSON.stringify({nativeActivity:true, conditionalHttp:true, unsignedRemotesIdle:true, userSchedulesDisabled:true, activeRequests:completed-quiet, idleRequests:0}));

  if (!endurance) {
    // Lose the actual native observer while keeping OpenCode usable. Policy
    // changes must not conceal the fault or require simulated activity files.
    const configPath = process.env.OPENCODE_CONFIG;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    writeFileSync(configPath, JSON.stringify({...config, plugins:[...(config.plugins || []), '-fhold.activity']}));
    await api('/config?location[directory]=/work');
    await until(() => keepaliveStatus('/tmp/fhold-runtime').activity === 'unknown', 40);
    assert.equal(existsSync(gap), true);
    // The observer is gone, but OpenCode still reports this shell as running:
    // under either policy that is busy with degraded coverage, and it is paid for.
    const beforeVisible = count;
    const visible = api('/session/' + session.id + '/shell', {command:'sleep 25; printf unobserved-work'});
    await until(() => visibleDespiteGap(keepaliveStatus('/tmp/fhold-runtime')), 40);
    assert.equal(keepaliveStatus('/tmp/fhold-runtime').sent, true);
    assert.ok(count > beforeVisible, 'Work that OpenCode reports as running must keep heartbeats after a coverage gap');
    await visible;
    const visibleRequests = count - beforeVisible;
    // Once nothing is visible the gap is all that is known: unknown, never idle.
    await until(() => keepaliveStatus('/tmp/fhold-runtime').activity === 'unknown', 40);
    const beforeUnknown = count;
    await pause(22000);
    const unknown = keepaliveStatus('/tmp/fhold-runtime');
    assert.equal(unknown.mode, mode);
    assert.equal(unknown.activity, 'unknown');
    assert.equal(unknown.reason, 'opencode-coverage-lost');
    assert.equal(unknown.degraded, true);
    assert.equal(unknown.sent, mode === 'aggressive');
    if (mode === 'confirmed') assert.equal(count, beforeUnknown, 'Confirmed must stop once OpenCode reports no running work after a coverage gap');
    else assert.ok(count > beforeUnknown, 'Aggressive must keep sending while activity is unknown');
    assert.equal(existsSync(gap), true);
    console.log(JSON.stringify({mode, lostObserverDegraded:true, visibleWorkRequests:visibleRequests, unknownRequests:count-beforeUnknown}));
  }

  if (endurance) {
  // Plugin deactivation also calls cleanup, but the location can still accept
  // work. Exercise native config reload and inventory, never activity markers.
  const registered = async () => (await api('/plugin?location[directory]=/work')).some(plugin => plugin.id === 'fhold.activity' && plugin.state.status === 'active');
  await until(registered, 15);
  const configPath = process.env.OPENCODE_CONFIG;
  const originalConfig = readFileSync(configPath, 'utf8');
  const config = JSON.parse(originalConfig);
  // Begin this case without an earlier fault: no cleanup callback is available
  // for a plugin disabled while unloaded. Native inspection must detect the gap,
  // and losing that location again must not erase it while its shell continues.
  await until(async () => (await api('/debug/location')).length === 0, 130);
  assert.equal(await observed(), 'idle');
  writeFileSync(configPath, JSON.stringify({...config, plugins:[...(config.plugins || []), '-fhold.activity']}));
  const unloadedRequests = count;
  const unloadedStarted = Date.now();
  const reloaded = api('/session/' + session.id + '/shell', {command:'sleep 45; printf fhold-unloaded-disable-complete'});
  await until(observedVisibleDespiteGap, 10);
  await reloaded;
  assert.ok(count >= unloadedRequests + 2, 'Removal while unloaded must protect subsequent real work: ' + JSON.stringify({
    requests: count - unloadedRequests,
    elapsedMs: Date.now() - unloadedStarted,
    requestOffsets: requestTimes.slice(unloadedRequests).map(time => time - unloadedStarted),
    receipt: JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8'))
  }));
  const unloadedConservativeRequests = count - unloadedRequests;
  assert.equal(JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8')).reason, 'opencode-coverage-lost');
  writeFileSync(configPath, originalConfig);
  await until(registered, 15);
  assert.equal(await observed(), 'unknown', 'Re-enabling cannot reconstruct missed events');

  writeFileSync(configPath, JSON.stringify({...config, plugins:[...(config.plugins || []), '-fhold.activity']}));
  await until(async () => !await registered(), 15);
  assert.equal(activityStatus('/tmp/fhold-runtime'), 'unknown', 'Plugin removal must invalidate coverage');
  const disabledRequests = count;
  const unobserved = api('/session/' + session.id + '/shell', {command:'sleep 45; printf fhold-unobserved-complete'});
  await pause(1000);
  assert.equal(activityStatus('/tmp/fhold-runtime'), 'unknown', 'Work without an observer must remain conservative');
  await unobserved;
  assert.ok(count >= disabledRequests + 2, 'Unknown observation must keep sending during real work');
  assert.equal(activityStatus('/tmp/fhold-runtime'), 'unknown');
  const conservativeRequests = count - disabledRequests;
  // Re-enable during work whose start event was missed. Plugin presence alone
  // is not idle evidence; native shell inventory must protect this task.
  let gapFinished = false;
  const gapTask = api('/session/' + session.id + '/shell', {command:'sleep 20; printf fhold-gap-complete'}).then(() => { gapFinished = true; });
  await until(async () => (await api('/shell?location[directory]=/work')).length > 0, 10);
  writeFileSync(configPath, originalConfig);
  await until(registered, 15);
  await until(observedVisibleDespiteGap, 10);
  assert.equal(gapFinished, false, 'Restored observer must protect the in-flight shell');
  await gapTask;
  assert.equal(await observed(), 'unknown', 'Re-registration cannot reconstruct missed events');
  console.log(JSON.stringify({restoredDuringShellProtected:true}));
  const replaced = count;
  await pause(22000);
  assert.ok(count > replaced, 'Detected coverage loss must remain conservative after replacement');
  assert.equal(JSON.parse(readFileSync('/tmp/fhold-runtime/keepalive-status.json', 'utf8')).reason, 'opencode-coverage-lost');

  console.log(JSON.stringify({nativeActivity:true, conditionalHttp:true, unsignedRemotesIdle:true, userSchedulesDisabled:true, activeRequests:completed-quiet, initialIdleRequests:0, nativeUnloads:unloaded, afterUnloadQuietIntervals:3, workAfterUnload:true, nativePluginDisableUnknown:true, conservativeRequests, restoredDuringShellProtected:true, replacementPreservesGap:true, removalWhileUnloadedUnknown:true, unloadedConservativeRequests}));
  }
  }
  }
} finally {
  events.abort(); await eventStream;
  sink.closeAllConnections(); await new Promise(resolve => sink.close(resolve));
}
`;

if (mode === undefined) {
	// Run short policies in one lane beside the two native-work cases, keeping
	// both peak memory and elapsed CI time bounded.
	const results = await Promise.allSettled(
		[['aggressive'], ['confirmed'], ['always', 'off', 'default']].map(async (lane) => {
			for (const selected of lane)
				console.log(
					(
						await command([process.argv[1], image, `--mode=${selected}`], 660000, process.execPath)
					).trim()
				);
		})
	);
	for (const result of results) {
		if (result.status === 'rejected') {
			console.error(result.reason);
			process.exitCode = 1;
		}
	}
} else
	try {
		await command([
			'run',
			'-d',
			'--name',
			name,
			'--network',
			'none',
			'--init',
			'--cap-drop=ALL',
			'--security-opt',
			'no-new-privileges:true',
			'-e',
			`OPENCODE_SERVER_PASSWORD=${password}`,
			'-e',
			'FH_SCHEDULER_ENABLED=0',
			...(mode === 'default' ? [] : ['-e', `FH_KEEPALIVE_MODE=${mode}`]),
			...(['off', 'default'].includes(mode)
				? ['-e', 'FH_KEEPALIVE_AUTHORIZATION_FILE=/nonexistent/unused-heartbeat-secret']
				: []),
			'-e',
			'FH_KEEPALIVE_URL=http://127.0.0.1:4100/tick',
			'-e',
			'FH_KEEPALIVE_AUTH=opencode',
			'-e',
			`OPENCODE_CONFIG_CONTENT=${JSON.stringify({ ...(endurance ? { experimental: { location_idle_timeout: '1 second' } } : {}), model: 'openai/gpt-5-nano', provider: { openai: { options: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'offline-fixture' } } } })}`,
			image
		]);
		console.log((await command(['exec', name, 'node', '--input-type=module', '-e', probe])).trim());
		if (endurance && !always) {
			await command(['restart', name]);
			console.log(
				(
					await command([
						'exec',
						name,
						'node',
						'--input-type=module',
						'-e',
						`
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { keepaliveStatus } from '/fhold-plugins/fhold/scripts/activity.mjs';
const deadline = Date.now() + 60000;
let idle = false;
while (Date.now() < deadline) {
  try {
    const status = keepaliveStatus('/tmp/fhold-runtime');
    idle = status.activity === 'idle' && status.sent === false && status.degraded === false;
    if (idle) break;
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 200));
}
assert.ok(idle, 'A fresh container runtime must restore observed quiet idle');
assert.equal(existsSync('/tmp/fhold-runtime/activity/opencode-coverage-lost'), false);
console.log(JSON.stringify({freshRuntimeClearsGap:true, idleWithoutHeartbeat:true}));
`
					])
				).trim()
			);
		}
	} finally {
		await command(['rm', '-f', name]).catch(() => {});
	}
