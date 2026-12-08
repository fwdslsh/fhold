#!/usr/bin/env bash
set -euo pipefail

image=${1:?usage: smoke-image.sh IMAGE assistant|guardian|portal}
kind=${2:?usage: smoke-image.sh IMAGE assistant|guardian|portal}
phase=${3:-all}
case "$kind:$phase" in
assistant:all|assistant:cache|assistant:runtime|assistant:activity|assistant:lifecycle|guardian:all|portal:all) ;;
*) echo 'Unsupported image smoke phase' >&2; exit 1 ;;
esac
remote=${FH_SMOKE_REMOTE:-default}
case "$remote" in default|0|1) ;; *) echo 'FH_SMOKE_REMOTE must be default, 0 or 1' >&2; exit 1 ;; esac
sandbox=${FH_SMOKE_CODEX_SANDBOX:-workspace-write}
expected_bun=$(sed -nE 's/^FROM oven\/bun:([0-9.]+).*$/\1/p' "containers/$kind/Dockerfile" | head -n 1)
root=$(mktemp -d)
container="fhold-${kind}-smoke-$$"

cleanup() {
	docker rm -f "$container" >/dev/null 2>&1 || true
	# Container-owned files may be intentionally inaccessible to the host user.
	# Retain fixtures for diagnosis; disposable CI runners reclaim their temp tree.
	printf 'Smoke fixtures retained at %s\n' "$root"
}
trap cleanup EXIT

verify_image_metadata() {
	local version
	test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.title"}}')" = "fhold ${kind^}"
	test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.source"}}')" = 'https://github.com/fwdslsh/fhold'
	test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.url"}}')" = 'https://github.com/fwdslsh/fhold'
	test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.licenses"}}')" = 'MIT'
	version=$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.version"}}')
	test -n "$version" && test "$version" != '<no value>'
}

wait_for_health() {
	local deadline=$((SECONDS + 90))
	while ((SECONDS < deadline)); do
		status=$(docker inspect "$container" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}')
		case "$status" in
		healthy) return 0 ;;
		unhealthy | exited | dead)
			docker logs "$container" >&2
			return 1
			;;
		esac
		sleep 1
	done
	docker logs "$container" >&2
	echo "Timed out waiting for $kind image health" >&2
	return 1
}

image_includes() {
	docker exec "$container" jq -e --arg tool "$1" '.harnesses | index($tool) != null' /opt/fhold/tools/package.json >/dev/null
}

verify_remote_state() {
	local expected=$1 tool deadline target
	for tool in codex claude; do
		target=$expected
		if ! image_includes "$tool"; then target=not-included; fi
		deadline=$((SECONDS + 45))
		while [[ "$(docker exec "$container" fhold-remote "$tool" status)" != *"$target"* ]]; do
			if ((SECONDS >= deadline)); then echo "$tool did not reach $expected" >&2; exit 1; fi
			sleep 1
		done
	done
	docker exec "$container" fhold-healthcheck
	local logs
	logs=$(docker logs "$container" 2>&1)
	if [[ "$logs" =~ (claude\.(ai|com)/code|pairingCode|manualPairingCode) ]]; then
		echo 'Native pairing output reached Docker logs' >&2; exit 1
	fi
}

verify_explicit_remote_modes() {
	# Explicit remote and learning switches share these disposable startup fixtures.
	# Do not repeat browser, AKM, lifecycle, history or quiet-work qualification.
	local mode expected
	for mode in 1 0; do
		docker rm -f "$container" >/dev/null
		docker run -d --name "$container" --network none \
			--init --cap-drop=ALL --security-opt no-new-privileges:true \
			-e OPENCODE_SERVER_PASSWORD=assistant-explicit-remotes-fixture \
			-e FH_SCHEDULER_ENABLED=0 -e FH_CODEX_REMOTE="$mode" -e FH_CLAUDE_REMOTE="$mode" \
			"$image" >/dev/null
		wait_for_health
		expected=sign-in-needed
		if [ "$mode" = 0 ]; then expected=not-started; fi
		verify_remote_state "$expected"
		docker exec "$container" sh -ec 'akm doctor info --format json -q | jq -e ".learning.on == true"' >/dev/null
		if [ "$mode" = 1 ]; then
			# A native off choice persists across a normal restart.
			docker exec "$container" akm setup --learning off --format json -q >/dev/null
			docker restart "$container" >/dev/null
			wait_for_health
			docker exec "$container" sh -ec 'akm doctor info --format json -q | jq -e ".learning.on == false"' >/dev/null
			docker exec "$container" akm setup --learning on --format json -q >/dev/null
			docker exec "$container" sh -ec 'akm doctor info --format json -q | jq -e ".learning.on == true"' >/dev/null
		fi
		printf 'Explicit native remote mode %s: %s, healthy Assistant\n' "$mode" "$expected"
	done
}

verify_environment_upgrade() {
	docker rm -f "$container" >/dev/null
	docker run -d --name "$container" --network none \
		--init --cap-drop=ALL --security-opt no-new-privileges:true \
		-e OPENCODE_SERVER_PASSWORD=environment-upgrade-fixture \
		-e FH_CODEX_REMOTE=0 -e FH_CLAUDE_REMOTE=0 "$image" >/dev/null
	wait_for_health
	docker cp scripts/smoke-environment-upgrade.mjs "$container:/tmp/smoke-environment-upgrade.mjs"
	docker exec "$container" bun /tmp/smoke-environment-upgrade.mjs prepare
	docker restart "$container" >/dev/null
	wait_for_health
	docker exec "$container" bun /tmp/smoke-environment-upgrade.mjs verify
}

verify_runtime_versions() {
	test "$(docker exec "$container" bun --version)" = "$expected_bun"
	if [ "$kind" = assistant ]; then
		edition=$(docker image inspect "$image" --format '{{index .Config.Labels "dev.fwdslsh.fhold.edition"}}')
		docker exec -e EXPECTED_EDITION="$edition" -i "$container" node --input-type=module < scripts/smoke-assistant-edition.mjs
		local expected_node expected_npm expected_tools
		expected_node=$(sed -nE 's/^FROM node:([0-9.]+).*$/\1/p' containers/assistant/Dockerfile)
		test "$(docker exec "$container" node --version)" = "v$expected_node"
		expected_npm=$(sed -nE 's/^ARG NPM_VERSION=([0-9.]+)$/\1/p' containers/assistant/Dockerfile)
		test -n "$expected_npm"
		test "$(docker exec "$container" npm --version)" = "$expected_npm"
		test "$(docker exec "$container" npx --version)" = "$expected_npm"
		# OpenCode runs login shells whose /etc/profile replaces the image PATH.
		# Native CLIs must remain ordinary commands without an agent exporting PATH.
		docker exec --workdir /work "$container" bash --login -c \
			'for tool in opencode akm playwright chromium; do test "$(command -v "$tool")" = "/usr/local/bin/$tool" || exit 1; "$tool" --version || exit 1; done'
		docker exec --workdir /work "$container" bash --login -c \
			'test "$(id -un)" = fhold && tree --version && tree -L 1 /fhold-bundle/skills/fhold-admin'
		docker exec "$container" node --input-type=module -e '
			import {readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync} from "node:fs";
			import {spawnSync} from "node:child_process";
			if (process.getuid() === 0) throw Error("npm smoke must be non-root");
			const version = JSON.parse(readFileSync("/usr/local/lib/node_modules/npm/package.json", "utf8")).version;
			for (const tool of ["npm", "npx"]) {
				const result = spawnSync(tool, ["--version"], {encoding:"utf8", timeout:10000});
				if (result.status !== 0 || result.stdout.trim() !== version) throw Error(`${tool} is not the bundled npm ${version}`);
			}
			const root = mkdtempSync("/tmp/fhold-npx-smoke-");
			mkdirSync(`${root}/node_modules/.bin`, {recursive:true});
			writeFileSync(`${root}/package.json`, JSON.stringify({name:"fhold-npx-smoke",version:"1.0.0",private:true}));
			writeFileSync(`${root}/server.cjs`, `#!/usr/bin/env node\nrequire("node:readline").createInterface({input:process.stdin}).once("line",line=>{const request=JSON.parse(line); process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:request.id,result:{tools:[]}})+"\\n",()=>process.exit(0));});\n`, {mode:0o700});
			symlinkSync("../../server.cjs", `${root}/node_modules/.bin/fhold-mcp-smoke`);
			const result = spawnSync("npx", ["--offline", "--no-install", "--", "fhold-mcp-smoke"], {cwd:root, env:{...process.env,npm_config_cache:`${root}/cache`}, input:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})+"\n",encoding:"utf8",timeout:10000});
			if (result.status !== 0 || JSON.parse(result.stdout).id !== 1) throw Error(`npx stdio launch failed: ${result.stderr}`);
			console.log(`npm/npx ${version}: non-root offline stdio launcher passed`);'
		expected_tools=$(node --input-type=module -e 'import {readFileSync} from "node:fs"; console.log(JSON.stringify(JSON.parse(readFileSync("containers/assistant/tools/package.json", "utf8")).dependencies));')
		docker exec -e EXPECTED_TOOLS="$expected_tools" "$container" bun -e \
			'for (const [name, expected] of Object.entries(JSON.parse(process.env.EXPECTED_TOOLS))) { const actual = (await Bun.file(`/opt/fhold/tools/node_modules/${name}/package.json`).json()).version; if (actual !== expected) throw Error(`${name}: expected ${expected}, got ${actual}`); console.log(`${name} ${actual}`); }'
	fi
}

verify_workspace_runtime_boundary() {
	# Exercise installed helper entrypoints and AKM, not only a Bun eval. The
	# hostile files are present before startup, task sync and native hooks.
	docker exec --workdir /work "$container" bun -e \
		'if (process.env.FH_PLUGIN_ENV_SENTINEL) throw Error("Workspace .env loaded"); if (await Bun.file("/tmp/fhold-bun-preload-executed").exists()) throw Error("Workspace bunfig preload executed");'
	docker exec --workdir /work "$container" akm --version
	docker exec --workdir /work "$container" fhold-task list >/dev/null
	docker exec --workdir /work "$container" fhold-remote codex status >/dev/null
	local output status=0
	output=$(docker exec --workdir /work "$container" fhold-remote-setup invalid 2>&1) || status=$?
	test "$status" = 1
	[[ "$output" == *'Choose codex or claude'* ]]
	# Read-only native hook inventory; never approve trust or use vendor accounts.
	if image_includes codex; then docker exec --workdir /work "$container" fhold-codex-recall.mjs review >/dev/null; fi
	docker exec --workdir /work "$container" bun -e \
		'if (await Bun.file("/tmp/fhold-bun-preload-executed").exists()) throw Error("A helper executed workspace bunfig preload");'
	printf '%s\n' 'Workspace Bun dotenv/preload boundary passed for helpers and AKM'
}

verify_builtin_skills() {
	docker exec "$container" sh -c 'test "$(id -un)" = fhold && test "$HOME" = /home/fhold && test ! -w /fhold-bundle && test ! -w /fhold-bundle/skills/fhold-admin/SKILL.md'
	if [ "${1:-with-catalog}" = with-catalog ]; then
		docker exec "$container" akm show fhold//fhold-admin >/dev/null
	fi
	docker exec "$container" node --input-type=module -e '
		import {writeFileSync, chmodSync} from "node:fs";
		for (const action of [() => writeFileSync("/fhold-bundle/forbidden", "fixture"), () => chmodSync("/fhold-bundle", 0o777), () => writeFileSync("/fhold-bundle/skills/fhold-admin/SKILL.md", "fixture")]) {
			let denied = false;
			try { action(); } catch (error) { denied = ["EACCES", "EPERM", "EROFS"].includes(error.code); }
			if (!denied) throw Error("Built-in bundle is writable by the agent");
		}'
	# Native discovery must see the same release-owned bytes that were baked,
	# including when the installed stack mounts its managed configuration.
	docker exec "$container" bun -e '
		const headers = {authorization: "Basic " + Buffer.from("opencode:assistant-smoke-password-0000000000000000").toString("base64")};
		const manifest = await Bun.file("/opt/fhold/tools/package.json").json();
		const expected = ["fhold-admin", ...(manifest.harnesses.includes("claude") ? ["claude-code-login"] : []), ...(manifest.harnesses.includes("codex") ? ["codex-remote-setup"] : [])];
		let skills = [];
		for (let attempt = 0; attempt < 50; attempt++) {
			({data: skills} = await (await fetch("http://127.0.0.1:4096/api/skill?location[directory]=/work", {headers})).json());
			if (expected.every(name => skills.some(skill => skill.name === name))) break;
			await Bun.sleep(100);
		}
		for (const name of expected) {
			const skill = skills.find(item => item.name === name);
			const target = `/etc/opencode/skills/${name}/SKILL.md`;
			if (skill?.path !== target) throw Error(`Native ${name} skill is not discoverable: ${JSON.stringify(skills.map(({name,path}) => ({name,path})))}`);
			const baked = `/assistant-defaults/system/assistant/skills/${name}/SKILL.md`;
			if (await Bun.file(target).text() !== await Bun.file(baked).text()) throw Error(`Mounted and baked ${name} skills differ`);
			console.log(`OpenCode discovered the image-baked ${name} skill`);
		}'
	docker exec "$container" bun /etc/opencode/skills/fhold-admin/scripts/status.mjs | docker exec -i "$container" bun -e '
		const result = await Bun.stdin.json();
		if (result.uid === 0 || result.workspace !== "/work" || result.knowledge !== "/stash" || !result.version) throw Error("Built-in fhold-admin status failed");'
	docker exec "$container" bash -c 'for script in /etc/opencode/skills/*/scripts/*.sh; do bash -n "$script" || exit 1; done'
}

verify_optional_failure_isolation() {
	# Kill only a disposable fixture's optional processes. Exercise the shipped
	# health probe, agent diagnostics and native shell API, without repairing any
	# image files or requiring provider accounts.
	docker exec "$container" node --input-type=module -e '
		import assert from "node:assert/strict";
		import { readFileSync } from "node:fs";
		import { spawnSync } from "node:child_process";
		const runtime = "/tmp/fhold-runtime";
		process.kill(Number(readFileSync(`${runtime}/scheduler.pid`, "utf8")), "SIGTERM");
		await new Promise(resolve => setTimeout(resolve, 1000));
		const health = spawnSync("fhold-healthcheck", [], {encoding:"utf8", timeout:10000});
		assert.equal(health.status, 0, "Optional process failure must not make the agent unhealthy");
		assert.match(health.stdout, /fhold: degraded: Scheduled tasks are unavailable/);
		const status = spawnSync("bun", ["/etc/opencode/skills/fhold-admin/scripts/status.mjs"], {encoding:"utf8", timeout:15000});
		assert.equal(status.status, 0);
		const diagnostics = JSON.parse(status.stdout);
		assert.equal(diagnostics.agentReady, true);
		assert.ok(diagnostics.warnings.some(warning => warning.includes("Scheduled tasks")));
		const authorization = "Basic " + Buffer.from("opencode:assistant-smoke-password-0000000000000000").toString("base64");
		async function api(path, body) {
			const response = await fetch("http://127.0.0.1:4096/api" + path, {
				method:body ? "POST" : "GET", headers:{authorization,"content-type":"application/json"},
				body:JSON.stringify(body), signal:AbortSignal.timeout(30000)
			});
			assert.ok(response.ok, `Native API failed: ${response.status}`);
			return response.status === 204 ? undefined : (await response.json()).data;
		}
		const session = await api("/session", {title:"Optional-service degradation qualification", location:{directory:"/work"}});
		await api(`/session/${session.id}/shell`, {command:"printf fhold-core-remains-usable"});
		const messages = await api(`/session/${session.id}/message`);
		assert.ok(messages.some(message => message.type === "shell" && JSON.stringify(message.output).includes("fhold-core-remains-usable")), "Native tool must remain usable");
		console.log("Optional scheduler failure: native sessions/tools stay usable and report warnings");'

	# Ordinary standalone configuration errors degrade only the affected features.
	# This fresh fixture uses the image defaults; no helper/CLI is substituted.
	docker rm -f "$container" >/dev/null
	docker run -d --name "$container" --init --network none \
		--cap-drop=ALL --security-opt no-new-privileges:true \
		-e OPENCODE_SERVER_PASSWORD=assistant-smoke-password-0000000000000000 \
		-e FH_SCHEDULER_ENABLED=invalid -e FH_KEEPALIVE_MODE=aggressive -e FH_KEEPALIVE_URL=invalid \
		-e FH_CODEX_REMOTE=invalid -e FH_CLAUDE_REMOTE=0 \
		-e FH_SHUTDOWN_SECONDS=invalid "$image" >/dev/null
	wait_for_health
	docker exec "$container" bun /etc/opencode/skills/fhold-admin/scripts/status.mjs | docker exec -i "$container" bun -e '
		const result = await Bun.stdin.json();
		const codexIncluded = (await Bun.file("/opt/fhold/tools/package.json").json()).harnesses.includes("codex");
		if (!result.agentReady || result.schedulerEnabled || !result.warnings.some(warning => warning.includes("runtime settings")) ||
			!result.warnings.some(warning => warning.includes("Keep-alive")) ||
			(codexIncluded && !result.warnings.some(warning => warning.includes("FH_CODEX_REMOTE"))) ||
			(!codexIncluded && result.codex.state !== "not-included"))
			throw Error("Malformed optional settings blocked startup or hid degradation");'
	printf '%s\n' 'Malformed optional settings: authenticated agent is healthy with actionable warnings'
}

verify_image_metadata
case "$kind" in
assistant)
	# Use the normal entrypoint and the actual Compose cache bind target. An
	# empty mount hides image-layer files; initialization must make assets usable.
	mkdir -p "$root/akm-cache"
	chmod a+rwx "$root/akm-cache"
	if [ "$phase" = all ] || [ "$phase" = cache ]; then
	docker run -d --name "$container" --network none --read-only \
		--tmpfs /tmp:rw,mode=1777 --tmpfs /home/fhold:rw,mode=0777 \
		--tmpfs /etc/akm:rw,mode=0777 --tmpfs /opt/akm/data:rw,mode=0777 \
		--tmpfs /stash:rw,mode=0777 --tmpfs /work:rw,mode=0777 \
		-v "$root/akm-cache:/opt/akm/cache" \
		-e OPENCODE_SERVER_PASSWORD=assistant-offline-assets-fixture \
		-e FH_SCHEDULER_ENABLED=0 -e FH_CODEX_REMOTE=0 -e FH_CLAUDE_REMOTE=0 \
		-e HF_HUB_OFFLINE=1 "$image" >/dev/null
	wait_for_health
	verify_akm_assets() {
	docker exec "$container" bun -e '
		import assert from "node:assert/strict";
		import {ensureRuntimeBinary, runtimeBinaryPath} from "/opt/fhold/tools/node_modules/akm-cli/dist/integrations/harnesses/opencode/runtime/binary.js";
		import {hasLocalEmbeddings} from "/opt/fhold/tools/node_modules/akm-cli/dist/llm/embedders/onnx-runtime.js";
		import {checkEmbeddingAvailability} from "/opt/fhold/tools/node_modules/akm-cli/dist/llm/embedder.js";
		assert.equal(await ensureRuntimeBinary(), runtimeBinaryPath());
		if (hasLocalEmbeddings()) {
			const result = await checkEmbeddingAvailability();
			assert.equal(result.available, true, JSON.stringify(result));
		} else {
			assert.equal(process.arch, "arm64", "Review upstream embedding platform support");
		}
		console.log("Mounted AKM cache discovery passed without network or startup installation");'
	}
	verify_akm_assets
	# Preserve real existing cache bytes and a native runtime symlink on restart.
	# The symlink still points at the actual baked executable, not a test binary.
	docker exec "$container" bun -e '
		import {readFileSync,writeFileSync,renameSync,symlinkSync,existsSync,chmodSync} from "node:fs";
		import {createHash} from "node:crypto";
		import {runtimeBinaryPath} from "/opt/fhold/tools/node_modules/akm-cli/dist/integrations/harnesses/opencode/runtime/binary.js";
		const binary=runtimeBinaryPath(), target=binary.replace("/opt/akm/cache", "/assistant-defaults/akm-cache");
		renameSync(binary,binary+".operator-copy"); symlinkSync(target,binary);
		const model="/opt/akm/cache/models/Xenova/bge-small-en-v1.5/config.json";
		if(existsSync(model)){chmodSync(model,0o600);writeFileSync(model,readFileSync(model,"utf8")+"\n");}
		writeFileSync("/opt/akm/cache/operator-sentinel","preserve native cache");
		writeFileSync("/opt/akm/cache/operator-before.json",JSON.stringify({binary,target,modelHash:existsSync(model)?createHash("sha256").update(readFileSync(model)).digest("hex"):null}));'
	docker stop "$container" >/dev/null
	docker start "$container" >/dev/null
	wait_for_health
	verify_akm_assets
	docker exec "$container" bun -e '
		import assert from "node:assert/strict";
		import {readFileSync,readlinkSync} from "node:fs";
		import {createHash} from "node:crypto";
		const previous=JSON.parse(readFileSync("/opt/akm/cache/operator-before.json","utf8"));
		assert.equal(readlinkSync(previous.binary),previous.target);
		assert.equal(readFileSync("/opt/akm/cache/operator-sentinel","utf8"),"preserve native cache");
		if(previous.modelHash)assert.equal(createHash("sha256").update(readFileSync("/opt/akm/cache/models/Xenova/bge-small-en-v1.5/config.json")).digest("hex"),previous.modelHash);
		console.log("Existing cache bytes and native symlink preserved through offline restart");'
	docker rm -f "$container" >/dev/null
	fi
	if [ "$phase" = cache ]; then exit 0; fi
	mkdir -p \
		"$root/data/.cache/opencode" \
		"$root/data/.config/opencode" \
		"$root/data/.local/share/opencode" \
		"$root/data/.local/state/opencode" \
		"$root/knowledge/secrets" \
		"$root/workspace" \
		"$root/config"
	edition=$(docker image inspect "$image" --format '{{index .Config.Labels "dev.fwdslsh.fhold.edition"}}')
	bun scripts/bake-assistant-assets.mjs packages/skeleton "$root/baked" "$edition"
	cp -R "$root/baked/system/assistant" "$root/system"
	cp -R packages/skeleton/config/assistant/. "$root/config/"
	cp packages/skeleton/config/akm/config.json "$root/akm.json"
	printf '%s\n' 'assistant-smoke-password-0000000000000000' >"$root/password"
	printf '%s\n' '{}' >"$root/knowledge/secrets/auth.json"
	# Untrusted workspace configuration must not become Bun startup authority.
	# Keep it throughout native-harness and restart tests so legitimate vendor
	# configuration remains functional while Bun project config stays disabled.
	printf '%s\n' 'FH_PLUGIN_ENV_SENTINEL=must-not-load' >"$root/workspace/.env"
	printf '%s\n' 'preload = ["./fhold-bun-preload-probe.mjs"]' >"$root/workspace/bunfig.toml"
	printf '%s\n' \
		'import { writeFileSync } from "node:fs";' \
		'writeFileSync("/tmp/fhold-bun-preload-executed", "unsafe");' \
		'process.exit(73);' >"$root/workspace/fhold-bun-preload-probe.mjs"
	chmod -R a+rwX "$root/data" "$root/knowledge" "$root/workspace"
	remote_env=()
	if [ "$remote" != default ]; then
		remote_env=(-e FH_CODEX_REMOTE="$remote" -e FH_CLAUDE_REMOTE="$remote")
	fi
	docker run -d --name "$container" \
		--init --cap-drop=ALL --security-opt no-new-privileges:true \
		"${remote_env[@]}" \
		-e FH_CODEX_SANDBOX="$sandbox" \
		-e FH_OPENCODE_CORS=https://ui.example.invalid \
		-e OPENCODE_SERVER_PASSWORD_FILE=/run/fhold/password \
		-v "$root/data:/home/fhold" \
		-v "$root/system:/etc/opencode:ro" \
		-v "$root/config:/home/fhold/.config/opencode" \
		-v "$root/akm.json:/etc/akm/config.json:ro" \
		-v "$root/akm-cache:/opt/akm/cache" \
		-v "$root/knowledge:/stash" \
		-v "$root/knowledge/secrets/auth.json:/home/fhold/.local/share/opencode/auth.json" \
		-v "$root/workspace:/work" \
		-v "$root/password:/run/fhold/password:ro" \
		"$image" >/dev/null
	wait_for_health
	if [ "$phase" = activity ]; then
		if image_includes claude; then
			docker cp scripts/smoke-claude-activity.mjs "$container:/tmp/smoke-claude-activity.mjs"
			docker exec "$container" bun /tmp/smoke-claude-activity.mjs
		fi
		if image_includes codex; then
			docker cp scripts/smoke-codex-activity.mjs "$container:/tmp/smoke-codex-activity.mjs"
			docker exec "$container" bun /tmp/smoke-codex-activity.mjs
		fi
		exit 0
	fi
	if [ "$phase" = all ] || [ "$phase" = runtime ]; then
	verify_runtime_versions
	docker exec "$container" sh -ec 'test -z "${AKM_REDACT_PII+x}${AKM_REDACT_HIGH_ENTROPY+x}"; jq -e ".plugins.redact == {pii: true, highEntropy: true}" /etc/akm/config.json >/dev/null'
	docker exec -i "$container" node --input-type=module < scripts/smoke-browser.mjs
	docker exec -i "$container" node --input-type=module < scripts/smoke-model-picker.mjs
	docker cp scripts/smoke-client-mcp-origin.mjs "$container:/tmp/smoke-client-mcp-origin.mjs"
	docker exec "$container" node /tmp/smoke-client-mcp-origin.mjs https://ui.example.invalid https://other.example.invalid
	docker exec --workdir /work "$container" bash --login -c 'test "$(command -v akm-web)" = /usr/local/bin/akm-web'
	docker exec -i "$container" node --input-type=module < scripts/smoke-akm-web.mjs
	verify_workspace_runtime_boundary
	verify_builtin_skills
	docker exec "$container" curl -sf -u 'opencode:assistant-smoke-password-0000000000000000' http://127.0.0.1:4096/api/config >/dev/null
	docker exec "$container" sh -c \
		'command -v akm >/dev/null && command -v opencode >/dev/null && command -v supercronic >/dev/null  && test -x /usr/local/bin/fhold-remote && test -x /usr/local/bin/fhold-remote-setup && test -x /usr/local/bin/fhold-task && test -r /opt/fhold/tools/node_modules/akm-opencode-v2/dist/index.js'
	docker exec "$container" bun -e \
		'const { setupCommands } = await import("/usr/local/bin/fhold-remote-setup"); if (typeof Bun.Terminal !== "function" || setupCommands("codex", "read-only")[0][0] !== "sandbox") throw Error("Guided native setup is unavailable");'
	docker exec "$container" bun -e \
		'const { remoteCommand } = await import("/usr/local/bin/fhold-remote.mjs"); const { setupCommands } = await import("/usr/local/bin/fhold-remote-setup"); const args = remoteCommand("codex", "danger-full-access"); if (args.some(a => a.includes("approval_policy")) || !args.includes("sandbox_mode=\"danger-full-access\"") || args.some(a => a.includes("bypass")) || setupCommands("codex", "danger-full-access").some(([stage]) => stage === "sandbox")) throw Error("Explicit container isolation contract failed");'
	if image_includes claude; then
	docker exec "$container" claude plugin validate /akm-marketplace/claude --strict
	docker exec "$container" claude plugin validate /fhold-plugins/fhold --strict
	docker exec "$container" claude plugin list --json | docker exec -i "$container" bun -e \
		'const plugins = await Bun.stdin.json(); const version = (await Bun.file("/opt/fhold/tools/package.json").json()).dependencies["akm-opencode-v2"]; const fhold = (await Bun.file("/fhold-plugins/fhold/.claude-plugin/plugin.json").json()).version; if (!plugins.some(p => p.id === "akm@akm-plugins" && p.enabled && p.version === version) || !plugins.some(p => p.id === "fhold@fhold-plugins" && p.enabled && p.version === fhold)) throw Error("Claude built-in plugin versions not loaded");'
	docker exec "$container" claude plugin details akm
	fi
	if image_includes codex; then
	docker exec "$container" codex plugin list --json | docker exec -i "$container" bun -e \
		'const plugins = await Bun.stdin.json(); const version = (await Bun.file("/opt/fhold/tools/package.json").json()).dependencies["akm-opencode-v2"]; const fhold = (await Bun.file("/fhold-plugins/fhold/.codex-plugin/plugin.json").json()).version; if (!plugins.installed.some(p => p.pluginId === "akm@akm-plugins" && p.enabled && p.version === version) || !plugins.installed.some(p => p.pluginId === "fhold@fhold-plugins" && p.enabled && p.version === fhold)) throw Error("Codex built-in plugin versions not installed/enabled");'
	fi
	docker cp scripts/smoke-akm-harnesses.mjs "$container:/tmp/smoke-akm-harnesses.mjs"
	docker exec "$container" bun /tmp/smoke-akm-harnesses.mjs
	if [ "$phase" = all ] && image_includes claude; then
		docker cp scripts/smoke-claude-activity.mjs "$container:/tmp/smoke-claude-activity.mjs"
		docker exec "$container" bun /tmp/smoke-claude-activity.mjs
	fi
	if [ "$phase" = all ] && image_includes codex; then
		docker cp scripts/smoke-codex-activity.mjs "$container:/tmp/smoke-codex-activity.mjs"
		docker exec "$container" bun /tmp/smoke-codex-activity.mjs
	fi
	docker cp scripts/smoke-native-akm-policy.mjs "$container:/tmp/smoke-native-akm-policy.mjs"
	docker exec "$container" bun /tmp/smoke-native-akm-policy.mjs
	verify_workspace_runtime_boundary
	verify_builtin_skills
	if [ "$remote" != 0 ]; then
		# Default-on supervisors wait for the native account, without launching
		# unsigned-in workers or pretending their activity hooks have run.
		docker exec "$container" test ! -e /home/fhold/.codex/app-server-control/app-server-control.sock
		docker exec "$container" test ! -e /home/fhold/.codex/packages/app-server-daemon
		verify_remote_state sign-in-needed
	else
		verify_remote_state not-started
	fi
	# An older operator-owned AKM catalog may not include the optional skills
	# source. It must remain byte-for-byte intact and must not break startup.
	node --input-type=module - "$root/akm.json" <<'CONFIG'
import {readFileSync, writeFileSync} from 'node:fs';
const file = process.argv[2];
const config = JSON.parse(readFileSync(file, 'utf8'));
delete config.bundles.fhold;
writeFileSync(file, JSON.stringify(config));
CONFIG
	before=$(sha256sum "$root/akm.json")
	docker restart "$container" >/dev/null
	wait_for_health
	test "$(sha256sum "$root/akm.json")" = "$before"
	docker exec "$container" curl -sf -u 'opencode:assistant-smoke-password-0000000000000000' http://127.0.0.1:4096/api/config >/dev/null
	verify_builtin_skills without-catalog
	printf '%s\n' 'Older AKM catalog preserved; native API and built-in skills remain available'
	fi
	if [ "$phase" = all ] || [ "$phase" = lifecycle ]; then
	verify_optional_failure_isolation
	verify_explicit_remote_modes
	verify_environment_upgrade
	node scripts/smoke-keyring.mjs "$image"
	node scripts/smoke-credential-custody.mjs "$image"
	fi
	;;
guardian)
	mkdir -p "$root/credentials/owner" "$root/config" "$root/logs" "$root/workspace" "$root/auth"
	cp -R packages/skeleton/config/guardian/. "$root/config/"
	printf '%s\n' 'guardian-smoke-password-0000000000000000' >"$root/password"
	printf '%s\n' 'guardian-smoke-handle-key-000000000000000' >"$root/handle"
	printf '%s\n' 'guardian-smoke-credential-000000000000000' >"$root/credentials/owner/key"
	printf '%s\n' '{"version":1,"credentials":[{"username":"owner","id":"owner","policy":"read"}]}' >"$root/credentials/registry.json"
	printf '%s\n' '{}' >"$root/auth/auth.json"
	chmod -R a+rwX "$root/logs"
	docker run -d --name "$container" \
		-e GUARDIAN_AUTH_DIR=/run/fhold-credentials \
		-e GUARDIAN_HANDLE_KEY_FILE=/run/fhold/handle \
		-e OPENCODE_SERVER_PASSWORD_FILE=/run/fhold/password \
		-e GUARDIAN_OAUTH_CONFIG_FILE=/home/fhold/.config/opencode/oauth.json \
		-e GUARDIAN_OAUTH_IDENTITIES_FILE=/home/fhold/.config/opencode/oauth-identities.json \
		-v "$root/credentials:/run/fhold-credentials:ro" \
		-v "$root/config:/home/fhold/.config/opencode:ro" \
		-v "$root/logs:/opt/fhold/logs" \
		-v "$root/workspace:/work:ro" \
		-v "$root/password:/run/fhold/password:ro" \
		-v "$root/handle:/run/fhold/handle:ro" \
		"$image" >/dev/null
	wait_for_health
	verify_runtime_versions
	docker exec "$container" curl -sf http://127.0.0.1:8080/health >/dev/null
	status=$(docker exec "$container" curl -sS -o /dev/null -w '%{http_code}' -X POST \
		http://127.0.0.1:8080/mcp -H 'content-type: application/json' \
		--data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}')
	test "$status" = 401
	docker exec "$container" curl -sf -X POST http://127.0.0.1:8080/mcp \
		-H 'content-type: application/json' \
		-H 'accept: application/json, text/event-stream' \
		-H 'authorization: Bearer guardian-smoke-credential-000000000000000' \
		--data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' >/dev/null
	;;
portal)
	expected_node=$(sed -nE 's/^FROM node:([0-9.]+).*$/\1/p' containers/portal/Dockerfile)
	test "$(docker run --rm --entrypoint node "$image" --version)" = "v$expected_node"
	docker run --rm --entrypoint sh "$image" -c \
		'test "$(id -u)" != 0 && test -r /app/dist/index.mjs && command -v node >/dev/null && command -v curl >/dev/null'
	docker run --rm -i --entrypoint node "$image" --input-type=module < scripts/smoke-portal.mjs
	if docker run --name "$container" "$image" >/dev/null 2>&1; then
		echo 'Portal image started without selecting a guarded adapter' >&2
		exit 1
	fi
	;;
*)
	echo "Unknown image kind: $kind" >&2
	exit 1
	;;
esac
