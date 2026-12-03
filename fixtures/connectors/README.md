# Connector protocol fixtures: UnderSelf and Todoist

Everything here is simulated. No credential was used or requested, and no call was made to either service's MCP endpoint. Each file records what the vendors document, with invented data, so an adapter can be written and tested against a local fake transport. At qualification only the transport and credentials change.

Retrieved 2026-12-02 from:

- UnderSelf: [connect any MCP client](https://underself.io/docs/connectors/any-mcp-client/) and [tool reference](https://underself.io/docs/connectors/tools/).
- Todoist: [todoist/todoist-mcp](https://github.com/todoist/todoist-mcp) (source read at commit `8ec5cedbe59162a009f1a19513263e07d2ee5a6c`, dated 2026-12-02T20:24:33Z) and the [Todoist API v1 reference](https://developer.todoist.com/api/v1/).

## Rules every fixture follows

- `fixture.data_origin` is `fictional` and `fixture.execution` is `simulated`. Keep both labels in receipts, exports and captions. An invented upstream ID stays labeled simulated.
- People, dreams and tasks are invented. UnderSelf dream IDs are `00000000-0000-4000-8000-00000000d00N`. Todoist IDs start with `FIXTURE` (`FIXTUREproj00001`, `FIXTUREtask00001`).
- The `Authorization` header is the label `Bearer <SYNTHETIC-ACCESS-TOKEN-NOT-A-CREDENTIAL>`. It is not a token and no real token may be added to these files.
- `provenance` carries the source URLs, retrieval date, transport, MCP protocol version, `documented_fields` and `illustrative_fields`. Paths are relative to `exchanges[*]` unless they say otherwise. "Documented" means the field name, type and meaning appear in vendor material. Every value is invented.
- `exchanges` holds ordered HTTP request/response pairs. A response of `null` with `transport_outcome` means the request was sent and nothing came back.
- A tool failure is HTTP 200 with `isError: true` and one sentence. An adapter must read `isError`, not only the status code.

## Capability to upstream mapping

| Capability | Service | Upstream tool | Effect | Scope or grant | Fixtures |
| --- | --- | --- | --- | --- | --- |
| `dream.list` | UnderSelf | `list_dreams` | read | `dreams:read` | `underself/list_dreams.normal.json` |
| `dream.search` | UnderSelf | `search_dreams` | read | `dreams:read` | `underself/search_dreams.normal.json` |
| `dream.get` | UnderSelf | `get_dream` | read | `dreams:read` | `underself/get_dream.normal.json`, `get_dream.no-reading.json` |
| `dream.patterns` | UnderSelf | `get_patterns` | read | `dreams:read` | `underself/get_patterns.normal.json` |
| `dream.record` | UnderSelf | `record_dream` with `analyze:false` | write | `dreams:write` | `underself/record_dream.analyze-false.json`, `record_dream.duplicate.json`, `ambiguous-write.*` |
| `dream.analyze` | UnderSelf | `analyze_dream` | write, separate reading allowance | `dreams:write` | `underself/analyze_dream.normal.json`, `error.reading-limit.json` |
| `task.create` | Todoist | MCP `add-tasks` (REST alternative `POST /api/v1/tasks`) | write | OAuth `data:read_write` for the MCP; REST can use `task:add` | `todoist/add-tasks.normal.json`, `rest-create-task.normal.json`, `error.*`, `ambiguous-write.*` |
| `task.get` | Todoist | MCP `fetch-object` with `type: "task"` (REST alternative `GET /api/v1/tasks/{id}`) | read | `data:read` or above | `todoist/fetch-object.task.normal.json`, `rest-get-task.normal.json` |

Discovery and failure fixtures per service:

| Scenario | UnderSelf | Todoist |
| --- | --- | --- |
| initialize, then tools/list | `initialize.json`, `tools-list.json`, `tools-list.read-only-scope.json` | `initialize.json`, `tools-list.json` (mapped subset only) |
| Expired authorization | `error.expired-authorization.http-401.json`, `error.expired-authorization.tool-error.json` | `error.expired-authorization.http-401.json` |
| One meaningful upstream error | `error.reading-limit.json` | `error.project-not-found.json` |
| Ambiguous write (sent, outcome unknown) | `ambiguous-write.record-dream.json`, `ambiguous-write.incomplete-save.json` | `ambiguous-write.no-response.json`, `ambiguous-write.unreported.json` |

Not mapped, so not fixtured: UnderSelf has no edit or delete tool (documented). Todoist `find-tasks` (added 2026-12-03 from [Doist/todoist-ai `find-tasks.ts`](https://github.com/Doist/todoist-ai/blob/main/src/tools/find-tasks.ts)) is used only to reconcile an ambiguous create, because there is no task ID to fetch: `todoist/find-tasks.normal.json` and the `find-tasks` entry in `tools-list.json`. It lists active tasks only, so an empty answer is not proof that a create did not happen.

## Auth model each service documents

**UnderSelf** (Streamable HTTP at `https://api.underself.io/mcp`; stateless, JSON responses, `POST` only, no SSE, no `Mcp-Session-Id`):

- OAuth 2.1 authorization code with S256 PKCE. Discovery by RFC 9728 protected-resource metadata and RFC 8414 server metadata. Dynamic client registration (RFC 7591). Token endpoint auth `none`, `client_secret_post` or `client_secret_basic`. `resource=https://api.underself.io/mcp` goes on the authorize request.
- Scopes `dreams:read` and `dreams:write`. Asking for none grants both. Consent is described as all or nothing.
- Access token: a JWT, 15 minutes. Refresh token: rotated on every use (store the new one), lapses after 30 days without use and after 90 days at most.
- Alternative: a personal connection key `us_mcp_…`, shown once, sent as the same bearer header, scope chosen at creation (read only, or read and record), 90 days, up to five active, a revoked key stops within 5 minutes.
- After a remote disconnect, refresh stops at once and the last access token works for up to 15 minutes. The habitat must stop dispatching immediately on its own disconnect.
- `tools/list` shows only tools the token's scopes allow.
- Limits: about 60 requests per minute per account; plan limits on dreams, readings and messages. Same text within 10 minutes returns the earlier dream with `duplicate: true`.

**Todoist** (hosted Streamable HTTP at `https://ai.todoist.net/mcp`):

- Sign in with a Todoist account over OAuth. The API docs describe the authorization server: authorization code with PKCE, dynamic client registration or a Client ID Metadata Document, `Authorization: Bearer`.
- Scopes: `task:add` (add only), `data:read`, `data:read_write` (includes `task:add` and `data:read`), `data:delete`, `project:delete`, `backups:read`. The consent screen can start on read-only (`access_level=read_only`) for DCR and CIMD clients. Read the `scope` field of the token response for what was granted.
- Access token `expires_in` is 3600 with a `refresh_token` for newer apps. Legacy apps get a 10-year token and no refresh token.
- REST alternative uses the same bearer token. A personal API token also works for REST and for the local `@todoist/mcp` server (`TODOIST_API_KEY`); this is not the hosted path and is not fixtured.
- The MCP grant is broad. Nothing documents restricting it to one project, so the dedicated-project limit has to be enforced by the host (allowlisted `projectId`, then read-back).

## What is unknown

Documentation gaps found while building the fixtures. Each is a place where a fixture value is illustrative.

UnderSelf:

1. `initialize` result, `serverInfo`, and the `protocolVersion` string are not documented. The pages never name an MCP revision or SDK. The fixtures use `2025-03-26` and label it illustrative.
2. `tools/list` output is not shown. Input schemas were derived from the input tables (names, types, required, ranges). `outputSchema`, annotations and descriptions are not documented, so the fixtures omit or invent them.
3. The tool pages use placeholder IDs and shorten text with `...`. Whether list and search return `summary: null` for a dream with no reading is not stated. `reading_count` for an unread dream is not shown (fixture uses 0).
4. An expired token: the error table says "The connection to UnderSelf has expired" is returned for an expired or revoked token, while the flow section says a call without a token gets HTTP 401 with `WWW-Authenticate`. Which surface an expired token uses is not stated, so both are fixtured. The HTTP 401 body is undocumented.
5. The rate-limit error has a sentence only. No HTTP status or retry hint is documented.
6. The connector page says consent is all or nothing. The tool page says the consent page lists the scopes the assistant asked for. These disagree.
7. Unverified: whether `date` may be in the future, and whether the 20 to 20,000 character limit counts characters or bytes.
8. `needs_more_info` and "reading is still running" results are described but their exact shape is not fixtured.
9. Not fixtured: unauthenticated discovery metadata (field lists are not documented) and the OAuth token and refresh exchanges.

Todoist:

1. The hosted server's `initialize` result, protocol version, session behavior and `tools/list` output are not documented. The README only says "see the src/tools directory". Tool names and schemas come from the repository source at the cited commit, converted by hand from zod. The hosted server may run another version.
2. How the hosted MCP signals an expired token (HTTP 401 body, `WWW-Authenticate`, resource metadata) is not documented. The 401 fixture body is invented.
3. Priority direction conflicts. The REST reference says priority 1 is highest. The MCP source says the API uses the inverse mapping (`p1` is 4). The REST fixtures use `1` and label it illustrative. Test with a real task before any adapter maps priority.
4. There is no idempotency key. The docs say the API ignores `X-Request-Id` and returns no request ID. Only the Sync API has a command UUID. `add-tasks` declares `idempotentHint: false`. A blind retry after an ambiguous create can duplicate the task.
5. `failures[].code` values and error wording for `add-tasks` are not documented. The upstream Sync API documents `error_tag`, `error_extra.project_id` and `retry_after`, but the MCP mapping is not.
6. Whether `fetch-object` can read a completed task is not stated. The REST `GET /tasks/{id}` returns active (non-completed) tasks only.
7. The REST error response bodies for 400, 401 and 404 are not shown, only the status codes.
8. Rate limits for task create and get are not stated in the retrieved pages. Only registration is described as rate limited and `retry_after` as a possible field.
9. The documented text and structured forms differ slightly from source: the docs say content holds the stringified JSON first and a human summary last. The fixtures follow the docs. Read `structuredContent` first and find the JSON text item by content, not by index.
