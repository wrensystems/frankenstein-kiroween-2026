import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { FixtureTransport, type FixtureScript } from './fixture-transport';
import { ConnectorError, McpConnector, type OperationSpec } from './mcp';
import type { ConnectorEnv, ConnectorMode } from './provenance';
import { TodoistAdapter, TODOIST_ENDPOINT, TODOIST_OPERATIONS } from './todoist';
import { UnderSelfAdapter, UNDERSELF_ENDPOINT, UNDERSELF_OPERATIONS } from './underself';

/**
 * Connector wiring. The transport is chosen by configuration:
 *
 *   FRANKENSTEIN_CONNECTORS=fixture  (default) documented examples, simulated, fictional
 *   FRANKENSTEIN_CONNECTORS=http     real Streamable HTTP; needs a credential per service
 *
 * Only the fixture transport is exercised at this checkpoint. No credential exists.
 * The http path reads a token from the environment and does no OAuth of its own.
 */

export interface ConnectorOptions {
  mode?: ConnectorMode;
  now?: () => Date;
  /** Fixture mode: replay recorded scenarios or mutate the tool list (tests, demos). */
  scripts?: { underself?: FixtureScript; todoist?: FixtureScript };
  /** Http mode: access token or connection key per service. Defaults to the environment. */
  tokens?: { underself?: string; todoist?: string };
  /** The one Todoist project tasks may be created in. Defaults to the fixture project. */
  todoistProjectId?: string;
  cooldownMs?: number;
}

export type { ConnectorEnv, ConnectorMode } from './provenance';

const FIXTURE_PROJECT = 'FIXTUREproj00001';

let options: ConnectorOptions = {};
let instances: { underself?: UnderSelfAdapter; todoist?: TodoistAdapter } = {};

/** Replace the configuration and drop connections. Tests and the dev server call this. */
export async function configureConnectors(next: ConnectorOptions = {}): Promise<void> {
  const old = instances;
  options = next;
  instances = {};
  await Promise.all([old.underself?.connector.dispose(), old.todoist?.connector.dispose()]);
}

function mode(): ConnectorMode {
  const m = options.mode ?? process.env.FRANKENSTEIN_CONNECTORS ?? 'fixture';
  if (m !== 'fixture' && m !== 'http') throw new Error(`FRANKENSTEIN_CONNECTORS must be "fixture" or "http", got "${m}"`);
  return m;
}

function build(
  service: 'underself' | 'todoist',
  label: string,
  endpoint: string,
  operations: OperationSpec[],
  linkStep: string,
  reconnectStep: string,
  token: () => string | undefined,
): { connector: McpConnector; env: ConnectorEnv } {
  const now = options.now ?? (() => new Date());
  const m = mode();
  const env: ConnectorEnv = { mode: m, now };
  const transport = (): Transport => {
    if (m === 'fixture') return new FixtureTransport(service, options.scripts?.[service], now);
    const t = token();
    if (!t) throw new ConnectorError('unlinked', `${label} is not linked.`, false);
    return new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { authorization: `Bearer ${t}` } } });
  };
  const connector = new McpConnector({
    label,
    serviceLabel: m === 'fixture' ? `${endpoint} (simulated by fixtures)` : endpoint,
    operations,
    transport,
    linked: () => m === 'fixture' || Boolean(token()),
    linkStep,
    reconnectStep,
    now,
    cooldownMs: options.cooldownMs,
  });
  return { connector, env };
}

export function underself(): UnderSelfAdapter {
  return (instances.underself ??= (() => {
    const { connector, env } = build(
      'underself',
      'UnderSelf',
      UNDERSELF_ENDPOINT,
      UNDERSELF_OPERATIONS,
      'Set FRANKENSTEIN_UNDERSELF_KEY to a read-and-record connection key and restart (see "Live services" in the README).',
      'Reconnect UnderSelf and approve access again.',
      () => options.tokens?.underself ?? process.env.FRANKENSTEIN_UNDERSELF_KEY,
    );
    return new UnderSelfAdapter(connector, env);
  })());
}

export function todoist(): TodoistAdapter {
  return (instances.todoist ??= (() => {
    const { connector, env } = build(
      'todoist',
      'Todoist',
      TODOIST_ENDPOINT,
      TODOIST_OPERATIONS,
      'Set FRANKENSTEIN_TODOIST_TOKEN and FRANKENSTEIN_TODOIST_PROJECT and restart (see "Live services" in the README).',
      'Reconnect Todoist and approve access again.',
      () => options.tokens?.todoist ?? process.env.FRANKENSTEIN_TODOIST_TOKEN,
    );
    const m = env.mode;
    const project = () => options.todoistProjectId ?? process.env.FRANKENSTEIN_TODOIST_PROJECT ?? (m === 'fixture' ? FIXTURE_PROJECT : undefined);
    return new TodoistAdapter(connector, env, project);
  })());
}
