#!/usr/bin/env bun
// Run inside a disposable AIO/Claude image. Native hooks, no vendor account or
// fabricated activity events. The mock implements Anthropic's documented SSE.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = mkdtempSync('/tmp/fhold-claude-activity-');
let worker;
let responseMode = 'complete';
let requests = 0;
const server = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	async fetch(request) {
		if (!new URL(request.url).pathname.endsWith('/v1/messages'))
			return Response.json(
				{ error: { type: 'not_found_error', message: 'Offline fixture' } },
				{ status: 404 }
			);
		requests++;
		const body = await request.json();
		// Allow the test to observe the real prompt hook before completion.
		await Bun.sleep(500);
		if (responseMode === 'failure')
			return Response.json(
				{
					type: 'error',
					error: { type: 'invalid_request_error', message: 'Offline fixture rejection' }
				},
				{ status: 400 }
			);
		const message = {
			id: 'msg_fixture',
			type: 'message',
			role: 'assistant',
			model: body.model,
			content: [{ type: 'text', text: 'FH_CLAUDE_COMPLETE' }],
			stop_reason: 'end_turn',
			stop_sequence: null,
			usage: { input_tokens: 1, output_tokens: 1 }
		};
		if (!body.stream) return Response.json(message);
		const events = [
			{ type: 'message_start', message: { ...message, content: [], stop_reason: null } },
			{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
			{
				type: 'content_block_delta',
				index: 0,
				delta: { type: 'text_delta', text: 'FH_CLAUDE_COMPLETE' }
			},
			{ type: 'content_block_stop', index: 0 },
			{
				type: 'message_delta',
				delta: { stop_reason: 'end_turn', stop_sequence: null },
				usage: { output_tokens: 1 }
			},
			{ type: 'message_stop' }
		];
		return new Response(
			events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
			{ headers: { 'content-type': 'text/event-stream' } }
		);
	}
});
try {
	for (const mode of ['complete', 'failure', 'held-open']) {
		responseMode = mode;
		const home = join(root, mode),
			config = join(home, '.claude'),
			runtime = join(home, 'runtime');
		mkdirSync(config, { recursive: true });
		cpSync('/native-defaults/claude/settings.json', join(config, 'settings.json'));
		cpSync('/native-defaults/claude/plugins', join(config, 'plugins'), { recursive: true });
		const before = requests;
		worker = Bun.spawn(
			mode === 'held-open'
				? [
						'claude',
						'-p',
						'--input-format',
						'stream-json',
						'--output-format',
						'stream-json',
						'--verbose'
					]
				: ['claude', '-p', 'Reply with a short greeting.', '--output-format', 'json'],
			{
				cwd: home,
				env: {
					...process.env,
					HOME: home,
					CLAUDE_CONFIG_DIR: config,
					FH_RUNTIME_DIR: runtime,
					ANTHROPIC_BASE_URL: server.url.origin,
					ANTHROPIC_API_KEY: 'offline-synthetic-key',
					CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
					DISABLE_AUTOUPDATER: '1'
				},
				stdin: mode === 'held-open' ? 'pipe' : 'ignore',
				stdout: 'pipe',
				stderr: 'pipe'
			}
		);
		// Drain both pipes while waiting; do not retain prompts or provider logs.
		let resultReceived = false,
			idleBeforeExit = false;
		const output = (async () => {
			const decoder = new TextDecoder();
			let text = '',
				pending = '';
			for await (const chunk of worker.stdout) {
				const part = decoder.decode(chunk, { stream: true });
				text += part;
				pending += part;
				if (mode === 'held-open') {
					let newline;
					while ((newline = pending.indexOf('\n')) >= 0) {
						const line = pending.slice(0, newline);
						pending = pending.slice(newline + 1);
						if (line.trim() && JSON.parse(line).type === 'result') resultReceived = true;
					}
				}
			}
			return text + decoder.decode();
		})();
		if (mode === 'held-open') {
			worker.stdin.write(
				JSON.stringify({
					type: 'user',
					message: { role: 'user', content: 'Reply with a short greeting.' },
					parent_tool_use_id: null
				}) + '\n'
			);
			worker.stdin.flush();
		}
		const stderr = new Response(worker.stderr).text();
		let exited = false,
			sawBusy = false;
		worker.exited.then(() => {
			exited = true;
		});
		const deadline = Date.now() + 60_000;
		while (!exited && Date.now() < deadline) {
			const files = existsSync(join(runtime, 'activity'))
				? readdirSync(join(runtime, 'activity'))
				: [];
			sawBusy ||= files.some((name) => /^claude-[a-f0-9]{64}-[a-f0-9]{64}$/.test(name));
			if (
				resultReceived &&
				!idleBeforeExit &&
				files.includes('claude.ready') &&
				!files.some((name) => name.startsWith('claude-') || name.startsWith('unknown'))
			) {
				assert.equal(worker.exitCode, null, 'Turn cleanup must precede SessionEnd');
				idleBeforeExit = true;
				worker.stdin.end();
			}
			await Bun.sleep(25);
		}
		assert.ok(exited, 'Native Claude completion exceeded 60 seconds');
		if (mode === 'held-open')
			assert.ok(idleBeforeExit, 'Claude remained active after its result while stdin stayed open');
		const code = await worker.exited;
		const text = await output;
		await stderr;
		assert.ok(requests > before, 'Claude did not reach the offline provider');
		assert.ok(sawBusy, 'Claude prompt was never observed as active');
		if (mode !== 'failure') {
			assert.equal(code, 0, 'Native Claude completion failed');
			assert.ok(text.includes('FH_CLAUDE_COMPLETE'));
		} else assert.notEqual(code, 0, 'Native API failure must fail the request');
		const files = readdirSync(join(runtime, 'activity'));
		assert.ok(
			files.includes('claude.ready'),
			'Image-installed native hook did not establish coverage'
		);
		assert.ok(
			!files.some((name) => name.startsWith('claude-') || name.startsWith('unknown')),
			'Native terminal hooks left stranded observations'
		);
		console.log(
			JSON.stringify({
				harness: 'claude',
				mode,
				nativeBusyObserved: true,
				terminalCleared: true,
				...(mode === 'held-open' ? { idleBeforeExit } : {})
			})
		);
	}
} finally {
	if (worker) {
		worker.kill();
		await worker.exited;
	}
	server.stop(true);
	rmSync(root, { recursive: true, force: true });
}
