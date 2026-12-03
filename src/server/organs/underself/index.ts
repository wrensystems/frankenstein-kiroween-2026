import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { DISCOVERY_MS } from '../../connectors/mcp';
import { ANALYZE_TARGET_PREFIX, AnalyzeArgs, AnalyzeContent, GetArgs, RECORD_TARGET, analyzeTarget, GetContent, ListArgs, ListContent, PatternsArgs, PatternsContent, RecordArgs, RecordContent, SearchArgs, SearchContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/**
 * UnderSelf capabilities. Organ timeouts must exceed everything one call can spend:
 * connecting and listing tools (DISCOVERY_MS), the remote call, and for a write the
 * read-back. Otherwise the executor gives up first and discards the adapter's own
 * needs_review answer.
 */
const READ_MS = DISCOVERY_MS + 25_000;
const WRITE_MS = DISCOVERY_MS + 30_000 + 25_000;
// A reading can take about two minutes (documented), plus discovery and the read-back.
const ANALYZE_MS = DISCOVERY_MS + 130_000 + 25_000;

const organs: Organ<any, any>[] = [
  {
    name: 'dream.list',
    title: 'List dreams',
    description: "List dreams in the UnderSelf journal, newest first.",
    effect: 'read',
    args: ListArgs,
    result: ListContent,
    allowedTargets: [UNDERSELF_ENDPOINT],
    requiredGrants: ['dreams:read'],
    dataClasses: ['habitat_text'],
    timeoutMs: READ_MS,
    artifactKinds: ['text'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().list(args, ctx),
  },
  {
    name: 'dream.search',
    title: 'Search dreams',
    description: "Find dreams in the UnderSelf journal whose text or summary mention some words.",
    effect: 'read',
    args: SearchArgs,
    result: SearchContent,
    allowedTargets: [UNDERSELF_ENDPOINT],
    requiredGrants: ['dreams:read'],
    dataClasses: ['habitat_text'],
    timeoutMs: READ_MS,
    artifactKinds: ['text'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().search(args, ctx),
  },
  {
    name: 'dream.get',
    title: 'Open a dream',
    description: "Open one UnderSelf dream by ID with its text, summary and latest reading.",
    effect: 'read',
    args: GetArgs,
    result: GetContent,
    allowedTargets: [UNDERSELF_ENDPOINT],
    requiredGrants: ['dreams:read'],
    dataClasses: ['habitat_text'],
    timeoutMs: READ_MS,
    artifactKinds: ['dream'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().get(args, ctx),
  },
  {
    name: 'dream.patterns',
    title: 'Dream patterns',
    description: "Show the themes UnderSelf sees across the dream journal, recent recording activity and the Inner Map.",
    effect: 'read',
    args: PatternsArgs,
    result: PatternsContent,
    allowedTargets: [UNDERSELF_ENDPOINT],
    requiredGrants: ['dreams:read'],
    dataClasses: ['habitat_text'],
    timeoutMs: READ_MS,
    artifactKinds: ['text'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().patterns(args, ctx),
  },
  {
    name: 'dream.record',
    title: 'Save a dream',
    description: "Save a dream to the UnderSelf journal without a reading, then read it back by ID. Needs the person's approval.",
    effect: 'write',
    args: RecordArgs,
    result: RecordContent,
    allowedTargets: [UNDERSELF_ENDPOINT, RECORD_TARGET],
    target: () => RECORD_TARGET,
    requiredGrants: ['dreams:write'],
    dataClasses: ['habitat_text'],
    timeoutMs: WRITE_MS,
    artifactKinds: ['dream'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().record(args, ctx),
  },
  {
    name: 'dream.analyze',
    title: 'Get a dream reading',
    description: "Ask UnderSelf for a symbolic reading of a saved dream, then read it back. Uses a separate monthly allowance. Needs the person's approval.",
    effect: 'write',
    args: AnalyzeArgs,
    result: AnalyzeContent,
    allowedTargets: [UNDERSELF_ENDPOINT, ANALYZE_TARGET_PREFIX],
    target: (a: { dreamId: string }) => analyzeTarget(a.dreamId),
    requiredGrants: ['dreams:write'],
    dataClasses: ['habitat_text'],
    timeoutMs: ANALYZE_MS,
    artifactKinds: ['dream'],
    connection: () => underself().connection(),
    run: (args, ctx) => underself().analyze(args, ctx),
  },
];

export default organs;
