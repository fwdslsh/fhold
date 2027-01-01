# AKM Web access

Assistant includes AKM Web. Selecting Admin's **Knowledge** page opens it automatically inside
Admin without an external browser. By default, this starts a private session
server and stops it when the instance disconnects. Local and SSH access require
a reachable Linux Docker bridge; Docker Desktop is not supported for this mode.

## Keep a URL available

Persistent hosting is optional and off by default. From the instance directory:

```sh
fhold config web --enable --origin http://localhost:3811 --publish
```

This saves the settings and restarts Assistant. The native listener binds to
container port 4097; the published host port defaults to 3811 on `127.0.0.1`.
Use `--port` and `--bind` to select a different host port/address, and make
`--origin` match the URL people will actually visit. It must be an HTTP(S)
origin without a path, query or fragment. Use `--no-apply` to save for later.

For an existing proxy on the container network:

```sh
fhold config web --enable --origin https://knowledge.example.com --no-publish
```

Configure that proxy separately to forward to Assistant port 4097. fhold does
not install a proxy, TLS service or firewall. Use those protections when
exposing the UI beyond the host. Host and Origin validation do not identify
client machines or encrypt HTTP traffic.

`fhold config web` prints non-secret settings. `fhold config web --disable`
removes the listener and its managed port/mount on the next apply, while
retaining the login file for re-enabling.

## Login and Admin

On first enablement, fhold creates a random login secret in
`state/secrets/fhold_akm_web_secret`, readable only by the host owner. Retrieve
it privately on that host and enter it into AKM's login form; do not put it in
a URL, chat, stack settings or logs. AKM owns the login cookie, logout and
session expiration. To rotate it, replace the file with a cryptographically
random secret of at least 32 printable non-space characters, preserve mode
0600, and restart Assistant. Existing browser sessions end on restart.

Admin reads this dedicated file and authenticates its isolated browser view
for the configured origin. It does not send the secret to the Admin renderer.
With persistent hosting, closing Admin leaves the web server running. For SSH
instances, the configured URL must be reachable from the Admin workstation;
Admin does not rewrite its canonical origin or create a persistent-mode tunnel.

Only the web login file is mounted, not the host's secret directory or the
credential delegate's store. The Assistant account can read its own web login
secret; this login is not a credential-custody boundary against the assistant.

## Embed a browser-reachable AKM Web server

Use this option when the browser can reach the AKM Web URL. If only your
backend can reach the Assistant, use [OpenCode RPC](#experimental-embedding-through-opencode-rpc).

AKM owns these settings in `config/akm/config.json`. Merge the following into
the existing configuration, preserving the other settings:

```json
{
  "experimental": {
    "web": {
      "frameParents": ["https://app.example.com", "https://dashboard.example.com"]
    }
  }
}
```

Restart Assistant after editing native settings. Framing is denied by default.
Every ancestor of a nested frame must be allowed. `frameParents` permits display;
it does not grant the parent app cross-origin API access. `allowedHosts` is
AKM's HTTP Host allowlist, not a list of client computers permitted to connect.
fhold supplies the listener host, port, origin and dedicated secret; AKM still
owns framing and host validation.

Cross-site cookie login depends on browser policy. AKM uses secure partitioned
cookies for configured HTTPS framing, but a parent allowlist cannot override
blocked third-party cookies or mixed-content restrictions. Test your actual
browser and deployment. Arbitrary cross-site HTTP embedding is not promised.

## Readiness and activity

The existing health and keep-alive checks consume AKM's authenticated native
`/api/session` readiness/activity result. An idle listener does not keep the
assistant awake; active work or an unknown response prevents an idle decision.
An optional web failure reports degraded health without stopping OpenCode.
AKM drains and stops its writers during shutdown before fhold's final checkpoint.

See the [implementation contract](technical/akm-web-hosting-proposal.md) and
[verification record](technical/akm-web-premerge-review.md) for qualified scope.

## Experimental embedding through OpenCode RPC

The host website serves the full AKM Web application in a same-origin iframe.
Its backend calls the private Assistant through its existing OpenCode client.
The browser needs access only to the website. This mode works independently of
Admin and the persistent AKM Web listener. Leave it disabled for deployments
that only use Admin or a direct AKM Web URL.

### Assistant configuration

- `FH_AKM_WEB_RPC_ENABLED` defaults to `0`. Set it to `1` in the operator-managed
  Assistant environment to request registration in the main workspace (`/work`).
- Provide a random Web secret of 32–4096 printable non-space ASCII characters
  in `FH_AKM_WEB_SECRET_FILE` (default `/run/secrets/akm_web_secret`). Use a
  different value from the OpenCode password. The file is checked at registration
  and again on each call. A missing or invalid secret blocks access.
- If registration fails in the managed OpenCode server, the Assistant health
  log reports degraded RPC. Other OpenCode processes do not register this RPC
  or report its health. Fix the deployment and restart the Assistant. OpenCode
  continues serving chat.
  Keep `FH_AKM_WEB_ENABLED` off unless a separate Web listener is also wanted.

### Host contract

Pin `akm-web@0.10.261210` on the website to match this Assistant.
This version includes hosted Web and per-mount draft isolation. Use a distinct
mount per owner and assistant. Before switching assistants, let submitted
writes finish, cancel outstanding reads and replace the frame. See the
[iframe example](technical/akm-web-embedding-request.md#browser-contract).

The fhold extension registers one native RPC method per entry in
`akm-web/operations` version 1. Bind the server-side OpenCode client to
`fhold.akm.web.v1` with the same method names and an empty events object.
Use `{ location: { directory: '/work' } }` for each call. See the
[working client](../scripts/smoke-akm-web-rpc.mjs) for an authenticated example.
Each method takes `{ credential, params }`, where `credential` is the Web secret
and `params` is the operation's JSON object. Only the parameters and abort signal
reach AKM. Check the returned `ok` field for domain failures, including revision
conflicts. Native errors `denied` and `unavailable` indicate authentication
failure and unavailable operations respectively. If the connection drops during
a save, read the revision before retrying. The write may already have committed.

This grants full AKM Web owner access, including sensitive settings and explicit
reveals. Authorize the current user and assistant for every call. Keep both
credentials on the server, check method names against its own catalog, and
exclude RPC bodies and results from caches, logs and traces. Use a protected
connection. A read can reveal a secret, so never grant access based on the
operation's activity classification. The Web secret is readable by the Assistant account.
It cannot isolate credentials from someone who can run code as that account.

Adding an owner operation requires a matching AKM Web release and pin review.
No fhold method list needs updating. Reads do not keep the Assistant active.
Concurrent writes count as work until they settle. Plugin disposal stops new
calls and waits for admitted writes within the existing process shutdown budget.

### Verify a compatible build

Use a disposable Assistant with synthetic credentials and the feature enabled.
After it is healthy, run the packaged catalog and authentication smoke from the
repository root. This uses the image's installed modules and no host ports.

```sh
docker exec -i -w /opt/fhold/tools "$container" node --input-type=module < scripts/smoke-akm-web-rpc.mjs
```

Before enabling this on a real deployment, verify all screens, revoked access,
draft isolation, payload limits, idle polling and a shutdown during a save
followed by checkpoint restore.
