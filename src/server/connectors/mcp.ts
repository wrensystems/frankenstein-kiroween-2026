import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { OrganFailure, type Connection } from '../../shared/contracts';
import { compareSchema, type SchemaExpectation } from './schema-compat';

/**
 * One MCP client per remote service, over a pluggable transport.
 *
 * Flow: connect (initialize), list the tools, compare each listed schema with the
 * adapter allowlist, then call only mapped operations. An operation whose tool is
 * absent or whose schema no longer fits is disabled; the others keep working.
 */

export interface OperationSpec {
  /** Application capability, e.g. dream.record. */
  capability: string;
  /** Upstream MCP tool name, e.g. record_dream. */
  tool: string;
  /** What the adapter relies on in the tool's input schema. */
  expected: SchemaExpectation;
  /** What to tell the person when the connection lacks this tool. */
  missingNextStep: string;
}

export type OperationStatus =
  | { status: 'enabled' }
  | { status: 'disabled'; problems: string[] }
  | { status: 'missing' };

export type ConnectorErrorKind = 'unlinked' | 'expired' | 'forbidden' | 'rate_limited' | 'unavailable' | 'timeout' | 'dropped' | 'invalid_result';

/**
 * A transport-level failure. `sent` says whether the request may have reached the
 * service. A write that fails with sent=true has an unknown outcome.
 */
export class ConnectorError extends Error {
  constructor(
    readonly kind: ConnectorErrorKind,
    message: string,
    readonly sent: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ConnectorError';
  }
}

export interface CallResult {
  /** The tool reported failure with isError (HTTP 200, one sentence). */
  isError: boolean;
  /** structuredContent, or the JSON text item parsed. Undefined on failure. */
  structured: unknown;
  /** First text item; the failure sentence when isError. */
  text: string;
}

export interface ConnectorConfig {
  /** Short service name for messages, e.g. UnderSelf. */
  label: string;
  /** Shown as Connection.service. */
  serviceLabel: string;
  operations: OperationSpec[];
  /** Build a fresh transport. Throws ConnectorError('unlinked') when no credential exists. */
  transport(): Transport;
  /** False when no credential is available. */
  linked(): boolean;
  linkStep: string;
  reconnectStep: string;
  now(): Date;
  /** How long a transport failure keeps the connection unavailable. */
  cooldownMs?: number;
}

const COOLDOWN_MS = 15_000;
const CLIENT_INFO = { name: 'frankenstein', version: '0.1.0' };

export class McpConnector {
  private client: Client | undefined;
  private statuses: Map<string, OperationStatus> | undefined;
  private state: 'ready' | 'expired' | 'unavailable' = 'ready';
  private unavailableUntil = 0;

  constructor(private readonly cfg: ConnectorConfig) {}

  get label(): string {
    return this.cfg.label;
  }

  /** Readiness with the next useful step. Cheap: does not touch the network. */
  connection(): Connection {
    const checkedAt = this.cfg.now().toISOString();
    const service = this.cfg.serviceLabel;
    if (!this.cfg.linked()) return { state: 'unlinked', nextStep: this.cfg.linkStep, service, checkedAt };
    if (this.state === 'expired') return { state: 'expired', nextStep: this.cfg.reconnectStep, service, checkedAt };
    if (this.state === 'unavailable' && this.cfg.now().getTime() < this.unavailableUntil) {
      return { state: 'unavailable', nextStep: `${this.cfg.label} did not answer. Try again in a moment.`, service, checkedAt };
    }
    return { state: 'ready', service, checkedAt };
  }

  /** The service said the grant is no longer valid (also reported inside a tool result). */
  markExpired(): void {
    this.state = 'expired';
  }

  /** Forget a failure and the discovered tool list, e.g. after the person reconnects. */
  async reset(): Promise<void> {
    this.state = 'ready';
    this.unavailableUntil = 0;
    await this.dispose();
  }

  /** Close the client. The next call connects and discovers again. */
  async dispose(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.statuses = undefined;
    await client?.close().catch(() => undefined);
  }

  /** Initialize, list tools and compare schemas (once per connection). */
  async discover(signal?: AbortSignal): Promise<ReadonlyMap<string, OperationStatus>> {
    if (this.statuses) return this.statuses;
    const client = await this.connect(signal);
    let tools: { name: string; inputSchema: unknown }[];
    try {
      tools = (await client.listTools(undefined, { signal })).tools;
    } catch (err) {
      throw this.failed(err, false);
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    const statuses = new Map<string, OperationStatus>();
    for (const op of this.cfg.operations) {
      const tool = byName.get(op.tool);
      if (!tool) {
        statuses.set(op.capability, { status: 'missing' });
        continue;
      }
      const problems = compareSchema(op.expected, tool.inputSchema);
      statuses.set(op.capability, problems.length > 0 ? { status: 'disabled', problems } : { status: 'enabled' });
    }
    this.statuses = statuses;
    return statuses;
  }

  /**
   * Discover, then make sure this capability may be called. Throws the actionable
   * failure when its tool is missing from the connection or its schema changed.
   */
  async require(capability: string, signal?: AbortSignal): Promise<void> {
    const statuses = await this.discover(signal);
    const s = statuses.get(capability);
    const op = this.cfg.operations.find((o) => o.capability === capability);
    if (!s || !op) throw new Error(`${capability} is not in the ${this.cfg.label} allowlist`);
    if (s.status === 'missing') {
      throw new OrganFailure({
        state: 'permission_missing',
        message: `${this.cfg.label} does not offer ${op.tool} on this connection.`,
        nextStep: op.missingNextStep,
      });
    }
    if (s.status === 'disabled') {
      throw new OrganFailure({
        state: 'disabled',
        message: `${this.cfg.label} changed the ${op.tool} tool schema, so ${capability} is switched off: ${s.problems.join('; ')}.`,
        nextStep: `Ask the Frankenstein owner to review the ${this.cfg.label} adapter against its current tool schema.`,
      });
    }
  }

  /** Call one mapped tool. Throws ConnectorError for transport and protocol failures. */
  async call(capability: string, args: Record<string, unknown>, opts: { signal?: AbortSignal; timeoutMs: number }): Promise<CallResult> {
    const op = this.cfg.operations.find((o) => o.capability === capability);
    if (!op) throw new Error(`${capability} is not in the ${this.cfg.label} allowlist`);
    await this.require(capability, opts.signal);
    const client = await this.connect(opts.signal);
    let res;
    try {
      res = await client.callTool({ name: op.tool, arguments: args }, undefined, { signal: opts.signal, timeout: opts.timeoutMs });
    } catch (err) {
      throw this.failed(err, true);
    }
    this.state = 'ready';
    const content = Array.isArray(res.content) ? (res.content as { type: string; text?: string }[]) : [];
    const texts = content.filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text as string);
    if (res.isError) return { isError: true, structured: undefined, text: texts[0] ?? '' };
    let structured: unknown = res.structuredContent;
    if (structured === undefined) {
      // Older clients and servers carry the JSON as a text item only. Find it by content, not by index.
      for (const t of texts) {
        try {
          structured = JSON.parse(t);
          break;
        } catch {
          /* a human summary, not JSON */
        }
      }
    }
    return { isError: false, structured, text: texts[0] ?? '' };
  }

  private async connect(signal?: AbortSignal): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    client.onclose = () => {
      if (this.client === client) {
        this.client = undefined;
        this.statuses = undefined;
      }
    };
    try {
      await client.connect(this.cfg.transport(), { signal });
    } catch (err) {
      throw this.failed(err, false);
    }
    this.client = client;
    return client;
  }

  /** Classify a failure, record connection state, and drop a broken client. */
  private failed(err: unknown, sent: boolean): ConnectorError {
    if (err instanceof ConnectorError) return err;
    const label = this.cfg.label;
    let out: ConnectorError;
    if (err instanceof UnauthorizedError || (err instanceof StreamableHTTPError && err.code === 401)) {
      this.state = 'expired';
      out = new ConnectorError('expired', `${label} rejected the connection as unauthorized.`, false);
    } else if (err instanceof StreamableHTTPError && err.code === 403) {
      out = new ConnectorError('forbidden', `${label} refused this connection access to that.`, false);
    } else if (err instanceof StreamableHTTPError && err.code === 429) {
      out = new ConnectorError('rate_limited', `${label} is rate limiting requests.`, false, 60_000);
    } else if (err instanceof McpError && err.code === ErrorCode.InvalidParams) {
      out = new ConnectorError('invalid_result', `${label} returned a result that does not match its own tool schema.`, sent);
    } else if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
      out = new ConnectorError('timeout', `${label} did not answer in time.`, sent);
    } else if (err instanceof McpError && err.code === ErrorCode.ConnectionClosed) {
      out = new ConnectorError('dropped', `The connection to ${label} closed before an answer arrived.`, sent);
    } else if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      out = new ConnectorError('timeout', `${label} did not answer in time.`, sent);
    } else if (err instanceof StreamableHTTPError) {
      out = new ConnectorError('unavailable', `${label} answered HTTP ${err.code ?? 'error'}.`, sent);
    } else {
      out = new ConnectorError('dropped', `The connection to ${label} failed: ${(err as Error)?.message ?? String(err)}`, sent);
    }
    if (out.kind !== 'expired' && out.kind !== 'forbidden' && out.kind !== 'rate_limited' && out.kind !== 'invalid_result') {
      this.state = 'unavailable';
      this.unavailableUntil = this.cfg.now().getTime() + (this.cfg.cooldownMs ?? COOLDOWN_MS);
    }
    void this.dispose();
    return out;
  }
}
