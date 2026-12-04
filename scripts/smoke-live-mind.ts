/**
 * ONE capped live exchange with the OpenAI Responses API, for the owner to run
 * by hand. Not part of `pnpm test` (CI never calls the paid API).
 *
 * It offers one local tool (sound.motif) on a fictional seed, lets the model
 * call it, feeds the result back and prints the model, tokens and cost of
 * each call. Spend is reserved and settled in the app's own database, so it
 * counts against the same global US$10.00 budget row and a fresh per-habitat
 * grant capped at US$0.25. At most 3 model calls.
 *
 * Usage (see README "Live model"):
 *   pnpm exec tsx scripts/smoke-live-mind.ts
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InferenceItem, InferenceStep } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { INSTRUCTIONS, readOpenAIKey } from '../src/server/inference';
import { openAIResponsesProvider, usageAfterFailure } from '../src/server/inference/openai-responses';
import { DEFAULT_MODEL } from '../src/server/inference/pricing';
import motif from '../src/server/organs/sound/index';
import type { Registry } from '../src/server/registry';
import { openSpendLedger } from '../src/server/spend-ledger';
import { openStore } from '../src/server/store';

const GRANT_USD = 0.25;
const MAX_CALLS = 3;

// Same location rules as src/server/boot.ts (not imported: it pulls in Vite-only module discovery).
// The spend ledger is the one machine-wide file, so this exchange counts against the shared US$10.00.
const userData = process.env.LOCALAPPDATA ?? process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
const ledgerFile = join(userData, 'frankenstein', 'provider-budget.sqlite');
const dataDir = process.env.FRANKENSTEIN_DATA_DIR ?? join(userData, 'frankenstein');
const dbFile = resolve(process.env.FRANKENSTEIN_DB ?? join(dataDir, 'frankenstein.db'));

let apiKey: string;
try {
  apiKey = readOpenAIKey();
} catch (err) {
  console.error(`${(err as Error).message} See the README section "Live model".`);
  process.exit(1);
}
const model = process.env.FRANKENSTEIN_OPENAI_MODEL?.trim() || DEFAULT_MODEL;
const spend = openSpendLedger(ledgerFile);
const store = openStore(dbFile, undefined, { spend });
const habitat = store.listHabitats()[0];
if (!habitat) {
  console.error(`No habitat in ${dbFile}. Start the app once (pnpm start) so the synthetic habitats are seeded.`);
  process.exit(1);
}

const provider = openAIResponsesProvider({ apiKey, model, instructions: INSTRUCTIONS });
const grant = store.createInferenceGrant({ habitatId: habitat.id, actorId: 'smoke-live-mind', providerId: provider.info.id, maxCostUsd: GRANT_USD, hours: 1 });
const registry = { get: (name: string) => (name === motif.name ? motif : undefined) } as unknown as Registry;
const tools = [{ name: motif.name, title: motif.title, description: motif.description, effect: motif.effect, argsSchema: { type: 'object', properties: { seed: { type: 'string' }, seedOrigin: { type: 'string', enum: ['fictional', 'owner', 'public'] } }, required: ['seed'] }, ready: true }];
const text = 'Here is a fictional detail from a synthetic habitat: "a blue door with a brass lantern". Use the motif tool on it with seedOrigin fictional, then tell me one thing about the motif.';
const items: InferenceItem[] = [{ type: 'message', role: 'person', text }];
const report: Record<string, unknown>[] = [];

// The smoke's own grant pays for the smoke only, and is revoked when it ends (also on failure).
try {
for (let round = 0; round < MAX_CALLS; round++) {
  const input = { text, items: [...items], evidence: [], tools, round };
  const bound = provider.maxCost!(input);
  if (!bound.ok) throw new Error(bound.reason);
  const egress = store.reserveInference(habitat.id, provider.info.id, 'openai', bound.maxUsd, null, grant.id);
  if (egress && egress.grantId !== grant.id) {
    // Only this smoke's grant may pay; give the hold on another grant straight back.
    store.settleInference(habitat.id, egress.usageId, { inputTokens: 0, outputTokens: 0, costUsd: 0 });
    console.error("The smoke's grant has no room for this call. Nothing was sent.");
    break;
  }
  if (!egress) {
    console.error('The grant or the global budget has no room for this call. Nothing was sent.');
    break;
  }
  let usage: Extract<InferenceStep, { type: 'usage' }> | undefined;
  let answer = '';
  let called = false;
  const startedAt = new Date().toISOString();
  try {
    for await (const step of provider.propose({ ...input, egress }, AbortSignal.timeout(90_000))) {
      if (step.type === 'usage') usage = step;
      else if (step.type === 'text') answer += step.text;
      else {
        called = true;
        const callId = `call_smoke_${round}`;
        items.push({ type: 'tool_call', callId, capability: step.capability, args: step.args, providerState: step.providerState });
        const outcome = await execute({ registry, store }, { capability: step.capability, args: step.args }, { habitatId: habitat.id, actor: { kind: 'job', id: 'smoke-live-mind' }, deadline: new Date(Date.now() + 10_000).toISOString(), budget: {} });
        items.push({ type: 'tool_result', callId, capability: step.capability, ok: outcome.ok, output: outcome.ok ? { content: outcome.result.content, provenance: outcome.result.provenance } : outcome.failure });
        report.push({ round, toolCall: step.capability, args: step.args, ok: outcome.ok });
      }
    }
  } catch (err) {
    // A refusal before any model work (bad key, unknown model) cost nothing: settle it at zero.
    usage = usage ?? (usageAfterFailure(err) as typeof usage);
    throw err;
  } finally {
    store.settleInference(habitat.id, egress.usageId, usage ?? {});
  }
  report.push({ round, startedAt, model, reservedUsd: bound.maxUsd, inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens, costUsd: usage?.costUsd ?? 'not reported (kept reserved)', answer: answer || undefined });
  if (answer) items.push({ type: 'message', role: 'creature', text: answer });
  if (!called) break;
}
} finally {
  store.revokeInferenceGrant(habitat.id, grant.id);
}

const budget = store.providerBudget('openai');
const spent = store.listInferenceGrants(habitat.id).find((g) => g.id === grant.id);
console.log(JSON.stringify({ provider: provider.info.label, model, habitat: habitat.id, calls: report, grant: spent, globalBudget: budget }, null, 2));
store.close();
spend.close();
