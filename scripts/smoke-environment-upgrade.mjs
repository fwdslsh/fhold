// Populated older native state, followed by the image's ordinary startup.
// Only disposable fixture data is written here; product files stay read-only.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { includedRemotes } from '/fhold-plugins/fhold/scripts/activity.mjs';
const remotes = includedRemotes();
const fixture = '/tmp/environment-upgrade';
const home = '/home/fhold';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
function json(path, value) {
	mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
function run(args, allowed = [0]) {
	const result = Bun.spawnSync(args, {
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe',
		timeout: 30000
	});
	assert.ok(allowed.includes(result.exitCode), `${args.join(' ')}: ${result.stderr}`);
	return result.stdout.toString();
}
function plugins(tool) {
	const result = JSON.parse(run([tool, 'plugin', 'list', '--json']));
	return tool === 'codex' ? result.installed : result;
}
function selected(tool, id) {
	return plugins(tool).find((plugin) => (plugin.pluginId ?? plugin.id) === id);
}
function verifyReadOnlyDiagnostics() {
	const original = readFileSync(configPath, 'utf8');
	function snapshot() {
		const hashes = {};
		function visit(path) {
			if (!existsSync(path)) return;
			for (const item of readdirSync(path, { withFileTypes: true })) {
				const file = `${path}/${item.name}`;
				if (item.isDirectory()) visit(file);
				// SQLite creates an empty WAL file for any open connection to a WAL
				// database (AKM's metrics.db too since 0.10.261125); it holds no data.
				else if (item.isFile() && !file.endsWith('-shm') && !(file.endsWith('-wal') && statSync(file).size === 0))
					hashes[file] = createHash('sha256').update(readFileSync(file)).digest('hex');
			}
		}
		for (const directory of ['/etc/akm', '/stash', '/opt/akm/data']) visit(directory);
		return hashes;
	}
	function inspect() {
		// Fixture introspection records ordinary native CLI usage. The product's
		// passive doctor path below uses only native read-only entrypoints.
		const info = JSON.parse(run(['akm', 'doctor', 'info', '--format', 'json', '--quiet']));
		const before = snapshot();
		const inspected = Bun.spawnSync(['akm', 'doctor', '--read-only', '--no-probe', '--format', 'json', '--quiet'], {
			stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 30000
		});
		if (info.configError) {
			assert.equal(inspected.exitCode, 78);
			assert.equal(inspected.stdout.length, 0);
			assert.equal(JSON.parse(inspected.stderr.toString()).code, 'INVALID_CONFIG_FILE');
		} else {
			assert.ok([0, 4, 1].includes(inspected.exitCode));
			const health = JSON.parse(inspected.stdout.toString());
			assert.equal(health.schemaVersion, 3);
			assert.ok(['pass', 'warn', 'fail'].includes(health.status));
			assert.ok(health.hardChecks.length > 0);
		}
		run(['akm', 'migrate', 'status', '--read-only', '--format', 'json', '--quiet'], [0, 1]);
		assert.deepEqual(snapshot(), before, 'Read-only diagnostics changed AKM config, catalog or state');
		return info;
	}
	try {
		assert.equal(inspect().configError, undefined);
		writeFileSync(configPath, '{invalid');
		assert.ok(inspect().configError, 'Malformed configuration must not pass native inspection');
		const missing = JSON.parse(original);
		missing.harnesses.opencode.bin = 'missing-upgrade-harness';
		json(configPath, missing);
		assert.ok(inspect().connectionsAndHarnesses.some((row) => row.type === 'harness' && row.installed === false));
		const external = JSON.parse(original);
		external.bundles = { external: external.bundles.external };
		external.defaultBundle = 'external'; external.defaultWriteTarget = 'external';
		json(configPath, external);
		assert.equal(inspect().configError, undefined);
		// No inference/queue write is attempted: native info cannot certify the
		// writable proposal destination. fhold's corresponding check is unknown.
		writeFileSync(configPath, original);
		assert.equal(inspect().configError, undefined);
		console.log('Native read-only diagnostics passed: malformed config, missing harness, external-only catalog and repair; config/catalog/state hashes unchanged by inspection.');
	} finally { writeFileSync(configPath, original); }
}
async function verifyAgentAndProposal() {
	const originalConfig = readFileSync(configPath, 'utf8');
	// Keep background learning off while creating this manual-extraction fixture.
	// Retired env switches do not disable it; otherwise native session-end work
	// can legitimately hold the same extraction lock on a slower native runner.
	run(['akm', 'config', 'set', 'improve.enabled', 'false', '--silent']);
	mkdirSync('/stash/agents', { recursive: true });
	writeFileSync('/stash/agents/upgrade-dispatch.md', '---\ndescription: Disposable agent for native dispatch checks.\n---\nComplete the request.\n');
	run(['akm', 'index', '--format', 'json', '-q']);
	const requests = [];
	const marker = 'upgrade-native-proposal';
	const model = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
		if (new URL(request.url).pathname.endsWith('/models')) return Response.json({ data: [{ id: 'model' }] });
		const body = await request.json();
		requests.push(body);
		const extraction = JSON.stringify(body.messages).includes('extracting durable engineering insights');
		const content = extraction ? JSON.stringify({ candidates: [{
			type: 'knowledge', name: marker, description: 'Native upgrade retains writable proposal ownership.',
			when_to_use: '', body: 'The synthetic upgrade preserved native configuration and bundle ownership. Native agent execution and a persisted reviewable proposal independently verified the migrated environment.',
			confidence: 0.99, evidence: 'The operator explicitly requested independent verification of the upgraded native environment.'
		}], rationale_if_empty: '' }) : 'FH_UPGRADE_AGENT_COMPLETE. Native harness execution works with the preserved invocation. The upgrade retained bundle ownership and user settings without a configuration repair.';
		const chunk = (delta, finish_reason) => ({ id: 'upgrade-fixture', object: 'chat.completion.chunk', model: 'model', choices: [{ index: 0, delta, finish_reason }] });
		return body.stream ? new Response(`data: ${JSON.stringify(chunk({ role: 'assistant', content }, null))}\n\ndata: ${JSON.stringify(chunk({}, 'stop'))}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
			: Response.json({ id: 'upgrade-fixture', object: 'chat.completion', model: 'model', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
	} });
	// Operator-owned provider configuration in this disposable upgraded home.
	// Keep the migrated AKM config, harness selection, catalog and native state.
	const providerConfig = `${fixture}/opencode.json`;
	json(providerConfig, { model: 'fixture/model', providers: { fixture: {
		package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: 'synthetic' },
		models: { model: { capabilities: { tools: true, input: ['text'], output: ['text'] } } }
	} } });
	async function native(args) {
		const child = Bun.spawn(args, { cwd: '/work', env: { ...process.env, OPENCODE_CONFIG: providerConfig }, stdout: 'pipe', stderr: 'pipe', timeout: 90_000 });
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		assert.equal(code, 0, `${args.slice(0, 3).join(' ')}: ${err}\n${out}`);
		return out;
	}
	try {
		const prompt = `Verify the upgraded native environment. ${'We fixed the root cause of the old harness failure, migrated configuration, retained operator settings and verified the writable bundle owner before extracting a reviewable proposal. '.repeat(30)}`;
		// Format migration must not silently rewrite an operator's invocation.
		// Current OpenCode runs the preserved native invocation successfully;
		// do not retain an expected vendor failure or repair the test environment.
		const preservedConfig = readFileSync(configPath, 'utf8');
		assert.equal(read(configPath).harnesses.opencode.args, undefined);
		assert.match(await native(['akm', 'run', 'agents/upgrade-dispatch', '--prompt', prompt, '--quiet']), /FH_UPGRADE_AGENT_COMPLETE/);
		assert.equal(readFileSync(configPath, 'utf8'), preservedConfig, 'Native execution changed operator AKM configuration');
		// Retain a second turn with the verification evidence in native history.
		assert.match(await native(['opencode', 'run', '--standalone', '--continue', '--', prompt]), /FH_UPGRADE_AGENT_COMPLETE/);
		run(['akm', 'config', 'set', 'improve.enabled', 'true', '--silent']);
		const extractionConfig = readFileSync(configPath, 'utf8');
		// The AKM OpenCode plugin extracts a finished session in the background and
		// holds its lock meanwhile; wait for that run instead of losing the race.
		let extracted;
		for (const deadline = Date.now() + 60_000; ; await Bun.sleep(1000)) {
			extracted = await native(['akm', 'proposal', 'extract', '--sessions', 'opencode', '--force', '--timeout', '30s', '--quiet']);
			if (!JSON.parse(extracted).skipReasons?.locked_concurrent || Date.now() > deadline) break;
		}
		assert.ok(requests.some((request) => JSON.stringify(request.messages).includes('extracting durable engineering insights')), extracted);
		// Do not trust the extraction aggregate alone: upstream #1290 can report
		// success when persistence failed. The proposal must actually be present.
		assert.match(await native(['akm', 'proposal', 'list', '--quiet']), new RegExp(marker));
		assert.equal(readFileSync(configPath, 'utf8'), extractionConfig, 'Native proposal extraction changed operator AKM configuration');
		console.log('Upgraded native AKM agent execution and persisted proposal passed using a loopback model.');
	} finally { model.stop(true); writeFileSync(configPath, originalConfig); }
}
const configPath = '/etc/akm/config.json';
const claudeSettings = `${home}/.claude/settings.json`;
const codexConfig = `${home}/.codex/config.toml`;
const oldVersion = '0.10.26101002-alpha';

if (process.argv[2] === 'prepare') {
	mkdirSync(fixture, { recursive: true });
	if (remotes.length) {
	const market = `${fixture}/old-market`;
	cpSync('/akm-marketplace', market, { recursive: true });
	for (const file of [
		'claude/.claude-plugin/plugin.json',
		'claude/.codex-plugin/plugin.json',
		'claude/package.json'
	]) {
		const path = `${market}/${file}`;
		const value = read(path);
		chmodSync(path, 0o600);
		json(path, { ...value, version: oldVersion });
	}
	// Native tools create the old installation metadata and cache selection.
	if (remotes.includes('claude')) {
	run(['claude', 'plugin', 'marketplace', 'add', market]);
	run(['claude', 'plugin', 'update', 'akm@akm-plugins', '--scope', 'user', '--json']);
	run(['claude', 'plugin', 'marketplace', 'add', '/akm-marketplace']);
	}
	// The source path in this synthetic old home represents the same immutable
	// image marketplace before and after a replacement; it is not a test repair.
	if (remotes.includes('codex')) {
	writeFileSync(
		codexConfig,
		readFileSync(codexConfig, 'utf8').replace('source = "/akm-marketplace"', `source = "${market}"`)
	);
	run(['codex', 'plugin', 'add', 'akm@akm-plugins', '--json']);
	writeFileSync(
		codexConfig,
		readFileSync(codexConfig, 'utf8').replace(`source = "${market}"`, 'source = "/akm-marketplace"')
	);
	assert.equal(selected('codex', 'akm@akm-plugins').version, oldVersion);
	}
	if (remotes.includes('claude')) assert.equal(selected('claude', 'akm@akm-plugins').version, oldVersion);

	const custom = `${fixture}/custom-market`;
	json(`${custom}/.claude-plugin/marketplace.json`, {
		name: 'upgrade-fixture',
		owner: { name: 'fixture' },
		plugins: [{ name: 'personal', source: './personal' }]
	});
	json(`${custom}/.agents/plugins/marketplace.json`, {
		name: 'upgrade-fixture',
		interface: { displayName: 'fixture' },
		plugins: [
			{
				name: 'personal',
				source: { source: 'local', path: './personal' },
				policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }
			}
		]
	});
	for (const directory of ['.claude-plugin', '.codex-plugin'])
		json(`${custom}/personal/${directory}/plugin.json`, {
			name: 'personal',
			version: '1.0.0',
			description: 'Synthetic user plugin'
		});
	for (const tool of remotes) {
		run([tool, 'plugin', 'marketplace', 'add', custom]);
		run([tool, 'plugin', tool === 'claude' ? 'install' : 'add', 'personal@upgrade-fixture']);
	}
	if (remotes.includes('claude')) {
	run(['claude', 'plugin', 'disable', 'fhold@fhold-plugins']);
	const settings = read(claudeSettings);
	settings.language = 'English';
	json(claudeSettings, settings);
	}
	if (remotes.includes('codex')) {
	writeFileSync(
		codexConfig,
		readFileSync(codexConfig, 'utf8').replace(
			'[plugins."fhold@fhold-plugins"]\nenabled = true',
			'[plugins."fhold@fhold-plugins"]\nenabled = false'
		) + '\n# operator preference retained across upgrade\n'
	);
	assert.equal(selected('codex', 'fhold@fhold-plugins').enabled, false);
	}
	}
	// Omitted harness account files are operator state and must survive startup too.
	if (!remotes.includes('claude')) json(claudeSettings, { language: 'English', operator: true });
	if (!remotes.includes('codex')) { mkdirSync(`${home}/.codex`, { recursive: true }); writeFileSync(codexConfig, '# operator native settings\n'); }
	json(`${fixture}/preferences.json`, {
		claude: readFileSync(claudeSettings, 'utf8'),
		codex: readFileSync(codexConfig, 'utf8')
	});

	const config = read(configPath);
	config.plugins = { curateLimit: 9, redact: { pii: false } };
	delete config.harnesses;
	config.engines = { opencode: { kind: 'agent', platform: 'opencode-sdk', bin: 'opencode' } };
	config.bundles.external = {
		path: `${fixture}/external`,
		writable: false,
		components: { main: { adapter: 'akm' } }
	};
	config.bundles.linked = {
		path: `${fixture}/linked-bundle`,
		writable: false,
		adapter: 'akm'
	};
	config.scheduler.enabled = [];
	json(configPath, config);
	mkdirSync(`${fixture}/external/tasks`, { recursive: true });
	mkdirSync(`${fixture}/linked-bundle`);
	const legacy =
		'version: 4\nengine: opencode\nrun: node --version\nschedule:\n  - cron: "0 0 1 1 *"\n    enabled: true\n';
	writeFileSync(`${fixture}/external/tasks/readonly.yml`, legacy);
	writeFileSync(
		'/stash/tasks/upgrade-command.yml',
		`version: 4\nengine: opencode\nrun: node ${fixture}/task.mjs\nschedule: "* * * * *"\n`
	);
	writeFileSync(
		`${fixture}/task.mjs`,
		`import { writeFileSync } from 'node:fs'; writeFileSync('${fixture}/task-ran', 'native scheduler');\n`
	);
	run(['akm', 'task', 'enable', 'upgrade-command', '--quiet']);
	json(`${fixture}/before.json`, { readonly: legacy });
	console.log(
		'Populated upgrade fixture prepared: old selected plugins, user plugin/settings, disabled plugins, legacy config/tasks and read-only source.'
	);
} else if (process.argv[2] === 'verify') {
	const expected = read('/opt/fhold/tools/package.json').dependencies['akm-opencode-v2'];
	for (const tool of remotes) {
		assert.equal(selected(tool, 'akm@akm-plugins').version, expected);
		assert.equal(selected(tool, 'fhold@fhold-plugins').enabled, false);
		assert.equal(selected(tool, 'personal@upgrade-fixture').version, '1.0.0');
	}
	const preferences = read(`${fixture}/preferences.json`);
	assert.equal(readFileSync(claudeSettings, 'utf8'), preferences.claude);
	assert.equal(readFileSync(codexConfig, 'utf8'), preferences.codex);
	assert.equal(read(configPath).engines, undefined);
	assert.ok(read(configPath).harnesses.opencode);
	assert.equal(
		readFileSync(`${fixture}/external/tasks/readonly.yml`, 'utf8'),
		read(`${fixture}/before.json`).readonly
	);
	assert.match(readFileSync('/stash/tasks/upgrade-command.yml', 'utf8'), /harness: opencode/);
	assert.doesNotMatch(readFileSync('/stash/tasks/upgrade-command.yml', 'utf8'), /^engine:/m);
	// AKM skips a task in a read-only bundle instead of blocking on it; the
	// source file is left as it was (checked above) and startup is not degraded.
	const migration = JSON.parse(run(['akm', 'migrate', 'status', '--format', 'json'], [0, 1]));
	assert.deepEqual(migration.blockers, []);
	assert.deepEqual(
		migration.taskFilesV5.map(({ filePath, status, reason }) => ({ filePath, status, reason })),
		[{ filePath: `${fixture}/external/tasks/readonly.yml`, status: 'skipped', reason: 'read-only-source' }]
	);
	assert.ok(
		!existsSync(`${process.env.FH_RUNTIME_DIR || '/tmp/fhold-runtime'}/degraded-akm-migration`)
	);
	assert.equal(
		run(['bash', '--login', '-c', 'command -v crontab']).trim(),
		'/usr/local/bin/crontab'
	);
	// Startup installs AKM's one dispatch row, never per-task rows.
	assert.match(run(['crontab', '-l']), /akm task dispatch/);
	assert.doesNotMatch(run(['crontab', '-l']), /# akm:task (?!dispatch )\S+ BEGIN/);
	const deadline = Date.now() + 70000;
	while (!existsSync(`${fixture}/task-ran`) && Date.now() < deadline) await Bun.sleep(250);
	assert.equal(readFileSync(`${fixture}/task-ran`, 'utf8'), 'native scheduler');
	const config = readFileSync(configPath, 'utf8');
	// Startup turns on only the redaction key the home had not set.
	assert.deepEqual(read(configPath).plugins, { curateLimit: 9, redact: { pii: false, highEntropy: true } });
	run(['akm', 'migrate', 'apply', '--format', 'json'], [0, 1]);
	assert.equal(readFileSync(configPath, 'utf8'), config);
	// The scheduled command has been verified. Quiesce this synthetic writer
	// before comparing state bytes across diagnostic reads.
	run(['akm', 'task', 'disable', 'upgrade-command', '--quiet']);
	const staged = '/stash/imported-tasks/upgrade-import.yml';
	mkdirSync('/stash/imported-tasks', { recursive: true });
	const task = 'version: 4\ndescription: Upgrade import fixture\nrun: node --version\nschedule: "0 0 1 1 *"\n';
	writeFileSync(staged, task);
	run(['fhold-task', 'adopt', staged]);
	const imported = JSON.parse(
		run(['akm', 'search', '--type', 'task', 'upgrade-import', '--format', 'json', '--quiet'])
	);
	assert.ok(imported.hits.some((hit) => hit.ref === 'tasks/upgrade-import'));
	assert.doesNotMatch(run(['crontab', '-l']), /upgrade-import/);
	assert.equal(readFileSync(staged, 'utf8'), task);

	mkdirSync('/stash/tasks/.hidden', { recursive: true });
	writeFileSync('/stash/tasks/.hidden/upgrade-hidden.yml', task);
	mkdirSync(`${fixture}/linked-tasks`);
	writeFileSync(`${fixture}/linked-tasks/upgrade-linked.yml`, task);
	symlinkSync(`${fixture}/linked-tasks`, `${fixture}/linked-bundle/tasks`);
	run(['git', 'init', '--quiet', `${fixture}/external`]);
	writeFileSync(`${fixture}/external/.gitignore`, '/tasks/upgrade-ignored.yml\n');
	writeFileSync(`${fixture}/external/tasks/upgrade-ignored.yml`, task);
	for (const [ref, exitCode, code] of [
		['stash//tasks/.hidden/upgrade-hidden', 2, 'INVALID_FLAG_VALUE'],
		['linked//tasks/upgrade-linked', 1, 'ASSET_NOT_FOUND'],
		['external//tasks/upgrade-ignored', 1, 'ASSET_NOT_FOUND']
	]) {
		const result = Bun.spawnSync(
			['akm', 'task', 'explain', ref, '--format', 'json', '--quiet'],
			{ stdout: 'pipe', stderr: 'pipe', timeout: 30000 }
		);
		assert.equal(result.exitCode, exitCode, result.stderr.toString());
		assert.equal(JSON.parse(result.stderr.toString()).code, code);
	}
	verifyReadOnlyDiagnostics();
	await verifyAgentAndProposal();
	console.log(
		'Upgrade passed: selected plugins refreshed, user state/off choices retained, native migrations applied with read-only external task skipped, native scheduled command executed, repeat migration unchanged.'
	);
} else {
	throw Error('Use prepare or verify');
}
