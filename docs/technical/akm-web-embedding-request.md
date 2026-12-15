# AKM Web proposal — embed the full application in a host website

**Request to the AKM Web team**

Ship the hosted page, browser catalog and in-process operations together in `akm-web`. Keep the existing standalone server and login flow. The candidates in [#1977](https://github.com/itlackey/akm/pull/1977) and [#1978](https://github.com/itlackey/akm/pull/1978) provide the basis for this contract.

## Where the code runs

The browser can reach the host website. Only the host backend can reach the private assistant. The website serves the complete AKM Web UI in a same-origin iframe. Its backend authorizes each call for the current user and assistant, then invokes a named operation over the existing OpenCode connection. fhold registers those operations and runs them where the AKM workspace lives.

This keeps one private port. No proxy, extra process, browser login or infrastructure change is needed. AKM Web stays independent of OpenCode and the hosting platform.

## What to publish

| Package entry | Contract |
| --- | --- |
| `hosted.html` and `build/client/_app/` | The same application and assets used for standalone Web. Include Home, Library, Projects, Review, Activity, Settings and their nested views. |
| `akm-web/catalog` | Browser-safe `apiVersion`, `catalog` and `resolveOperation(path, { method, body })`. Resolve a known request to `{ name, params }`. Reject unknown requests. Path identifiers take precedence over body or query fields. |
| `akm-web/operations` | Server-only `apiVersion` and `operations`. Importable in Bun and Node without launching a listener, mutating the workspace or requiring Electron. |

Generate the catalog and operations from one route table. Adding an operation should require one declaration in AKM Web. Hosts should never need a second list of routes.

## Browser contract

The host sets `akmRequest` on the iframe element before assigning its URL. The callback receives an application-relative API path, method, optional JSON body and cancellation signal. It returns a standard response. The browser never receives the assistant credentials.

```js
import { apiVersion, resolveOperation } from "akm-web/catalog";

if (apiVersion !== 1) throw new Error("Unsupported AKM Web API");
const frame = document.createElement("iframe");
frame.title = "AKM";
frame.akmRequest = async (path, init) => {
  const { name, params } = resolveOperation(path, init);
  const result = await host.call(name, params, { signal: init.signal });
  return Response.json(result, {
    status: result.ok ? 200 : result.status,
    headers: { "Cache-Control": "no-store" }
  });
};
frame.src = "/knowledge/opaque-assistant-scope/";
container.append(frame);
```

Here `host.call` uses the website's authenticated backend. The backend must verify the selected workspace and owner access on every call, including sensitive reveals and host management. Validate the name against the server's own catalog before dispatch. Keep responses out of caches and logs. The URL grants no authority. Only mutually trusted applications should share an origin.

- Load all data through the supplied function. Stop if it is missing. Preserve cancellation, access denials, conflicts and offline errors without falling back to direct HTTP or retrying writes.
- Serve the shell for nested navigations under the mount. Keep static assets relative to the mount and return 404 for missing assets.
- Use a distinct, stable mount for each user, organization and assistant. Scope drafts to that base. Keep sign-in, session expiry and logout with the host.
- When the user switches assistants, let submitted writes finish first. Cancel outstanding reads and replace the frame. Discard late responses for the previous assistant. If a save loses its response, check the revision before retrying.

## Server contract

```ts
export const apiVersion = 1;
export const operations: Record<string, {
  kind: "read" | "write";
  method: "GET" | "POST";
  path: string;
  run(params: Record<string, unknown>, context: { signal: AbortSignal }): Promise<
    | { ok: true; data: unknown }
    | { ok: false; code: string; error: string; status: number }
  >;
}>;
```

Keep stable lower camel case names such as `getDesktopFile` and `postDesktopFileSave`. Reserve `events`, `then` and Object prototype names. Include only authenticated Web owner operations. Keep login, link issuance, cookies, logout and framing checks in the standalone HTTP layer.

Use the same validation, size limits, path checks, revision checks, redaction, usage accounting and post-write cleanup as standalone Web. Return safe errors and preserve status codes. Keep literal results for explicit reveals private. Version incompatible changes separately.

Classify mutations and work that must finish before idle shutdown as `write`. Mark ordinary reads, background polling and validation as `read`. Await required work before resolving a write. Cancellation can race a committed save, so a caller that lost the response must reload the revision before deciding what to do.

## Acceptance before release

- Test all six sections in the packaged iframe and standalone Web. Exercise editing, review decisions, project and preference changes, deep reloads, access revocation, offline drafts and switching between two assistants with matching filenames.
- Verify the browser contacts only the website. Test malformed inputs, path identifiers, sensitive data, cancellation, stale revisions, payload limits and a write interrupted by shutdown.
- Verify the public catalog matches the server exports in the published tarball. Ship a matched frontend and server version and document the embedding entry points.

**Joint test evidence.** A local candidate registered 77 methods through fhold on OpenCode 2.2.6. Chromium exercised all six sections, a saved edit, draft restoration, project creation, a review decision and a theme change. The server rejected stale revisions and oversized requests. Production deployment and recovery qualification remain separate.
