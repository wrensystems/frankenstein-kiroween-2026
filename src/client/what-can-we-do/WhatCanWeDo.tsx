import { useId, useState, type FormEvent } from 'react';
import type { DataClass, Effect, Execution, OrganDescription, ProviderInfo } from '../../shared/contracts';
import { Sheet } from '../components/Sheet';
import { EXECUTION, declaresSimulated, hostsOf } from '../components/format';
import { needsApproval } from '../encounter/approvals';
import { freeTextArg } from '../encounter/tools';
import { ArgsForm, formable, type FormContext, type Schema } from './ArgsForm';
import './what-can-we-do.css';

const DATA: Record<DataClass, string> = {
  public_query: 'your search words',
  habitat_text: 'your own words and records',
  owner_media: 'your pictures or sound',
  location_coarse: 'a rough location',
  health: 'health information',
  identity: 'names or accounts',
};

const EFFECT: Record<Effect, string> = {
  compute: 'Works things out here.',
  read: 'Looks things up.',
  write: 'Changes something in another app. Asks you first, showing exactly what it would send.',
  delegate: 'Hands a job to another app. Asks you first, showing exactly what it would send.',
};

const CONNECTION = {
  ready: { label: 'Ready', status: 'done' },
  unlinked: { label: 'Not linked', status: 'waiting' },
  expired: { label: 'Needs signing in again', status: 'waiting' },
  unavailable: { label: 'Unavailable', status: 'failed' },
} as const;

type Basis = 'seen' | 'declared' | 'expected';

/**
 * How a faculty really runs. A result we have actually seen wins. Next comes what
 * the faculty declares about itself (a service text that says "simulated"). Last
 * is an expectation: a service address means it talks to that service, no
 * address means it works here.
 * shortcut: the organ description has no execution-mode field, so the declared
 * case reads the service text. A field would replace the text match.
 */
export function howItRuns(o: OrganDescription, observed?: Execution): { mode: Execution; detail: string; basis: Basis } {
  const hosts = hostsOf(o.connection.service);
  if (observed) {
    return { mode: observed, detail: observed === 'live' && hosts ? hosts : EXECUTION[observed].plain, basis: 'seen' };
  }
  if (declaresSimulated(o.connection.service)) {
    return { mode: 'simulated', detail: `${hosts ?? 'the service'} is not contacted; answers come from fixtures`, basis: 'declared' };
  }
  // A service text with no web address (a local browser, say) names nothing outside this machine.
  return hosts ? { mode: 'live', detail: hosts, basis: 'expected' } : { mode: 'local', detail: 'no outside service', basis: 'expected' };
}

const BASIS: Record<Basis, string> = {
  seen: 'seen in a real result',
  declared: 'declared by the faculty',
  expected: 'expected',
};

function faculty(name: string): string {
  const f = name.split('.')[0] ?? name;
  return f.charAt(0).toUpperCase() + f.slice(1);
}

function Capability({
  organ,
  observed,
  busy,
  ctx,
  onRun,
}: {
  organ: OrganDescription;
  observed?: Execution;
  busy: boolean;
  ctx: FormContext;
  onRun(capability: string, args: unknown, text: string): void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const conn = CONNECTION[organ.connection.state];
  const ready = organ.connection.state === 'ready';
  const run = howItRuns(organ, ready ? observed : undefined);
  const ex = EXECUTION[run.mode];
  const arg = freeTextArg(organ);
  const schema = organ.argsSchema as Schema;
  const argMin = arg ? schema.properties?.[arg]?.minLength : undefined;
  const argMax = arg ? schema.properties?.[arg]?.maxLength : undefined;
  const form = ready && !arg && formable(schema);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (text.trim() && arg) onRun(organ.name, { [arg]: text.trim() }, text.trim());
  }

  return (
    <li className="cap">
      <h4 className="cap__title">{organ.title}</h4>
      <p className="cap__what">{organ.description}</p>
      <ul className="cap__facts" aria-label={`About ${organ.title}`}>
        <li>
          <span className="chip" data-status={conn.status}>
            {conn.label}
          </span>
        </li>
        <li>
          <span className="tag" data-exec={run.mode}>
            <span aria-hidden="true">{ex.glyph}</span> {ex.label}
          </span>{' '}
          <span className="cap__detail">
            {run.detail} ({BASIS[run.basis]})
          </span>
        </li>
        <li>{EFFECT[organ.effect]}</li>
        {run.mode === 'simulated' ? (
          <li>Sends nothing out: the service is not contacted.</li>
        ) : organ.dataClasses.length ? (
          <li>Sends out: {organ.dataClasses.map((d) => (organ.effect === 'read' && d === 'habitat_text' ? 'only the words or ID you ask about' : DATA[d])).join(', ')}.</li>
        ) : (
          <li>Sends nothing out.</li>
        )}
        {organ.requiredGrants.length ? <li>Needs your permission: {organ.requiredGrants.join(', ')}.</li> : null}
      </ul>
      {!ready && organ.connection.nextStep ? <p className="cap__next">Next step: {organ.connection.nextStep}</p> : null}
      {ready && arg ? (
        <form className="cap__try" onSubmit={submit}>
          <label htmlFor={`${id}-t`} className="sr-only">
            Try {organ.title}
          </label>
          <input
            id={`${id}-t`}
            className="field"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Try ${organ.title.toLowerCase()}\u2026`}
            required
            minLength={argMin}
            maxLength={Math.min(argMax ?? 4000, 4000)}
            aria-describedby={argMin && argMin > 1 ? `${id}-min` : undefined}
          />
          <button type="submit" className="btn" disabled={busy || !text.trim()}>
            {needsApproval(organ) ? 'Preview it' : 'Try it'}
          </button>
        </form>
      ) : null}
      {ready && arg && argMin && argMin > 1 ? (
        <p id={`${id}-min`} className="cap__note">
          Needs at least {argMin} characters.
        </p>
      ) : null}
      {form ? (
        <details className="cap__details">
          <summary>Set the details</summary>
          <ArgsForm schema={schema} ctx={ctx} busy={busy} submitLabel={needsApproval(organ) ? 'Preview it' : 'Try it'} onSubmit={(args) => onRun(organ.name, args, organ.title)} />
        </details>
      ) : null}
      {ready && !arg && !form ? <p className="cap__note">It needs an ID from an earlier result, so there is nothing to type here. It runs when something I found points to it.</p> : null}
    </li>
  );
}

/**
 * "What can we do?": every registered faculty and its honest state, as the
 * server describes it. Nothing here is hard-coded per capability.
 */
export function WhatCanWeDo({
  open,
  onClose,
  organs,
  provider,
  observed,
  busy,
  ctx,
  onRun,
}: {
  open: boolean;
  onClose(): void;
  organs: OrganDescription[];
  provider: ProviderInfo;
  observed: Record<string, Execution>;
  busy: boolean;
  ctx: FormContext;
  onRun(capability: string, args: unknown, text: string): void;
}) {
  const groups = new Map<string, OrganDescription[]>();
  for (const o of organs) groups.set(faculty(o.name), [...(groups.get(faculty(o.name)) ?? []), o]);

  return (
    <Sheet open={open} onClose={onClose} title="What can we do?">
      <p className="wcwd__voice">
        <span className="tag" data-exec={provider.kind === 'live' ? 'live' : 'simulated'}>
          <span aria-hidden="true">{provider.kind === 'live' ? '\u25cf' : '\u25a8'}</span> {provider.kind === 'live' ? 'Live model' : 'Fixture'}
        </span>{' '}
        {provider.label}.{' '}
        {provider.kind === 'fixture' ? 'No language model is connected in this build, so I cannot choose a faculty from your words. Choose one below and I will run it.' : null}
      </p>
      <p className="wcwd__count">
        {organs.length} {organs.length === 1 ? 'thing' : 'things'} I can do, in {groups.size} {groups.size === 1 ? 'faculty' : 'faculties'}.
      </p>
      {organs.length === 0 ? <p>No faculties are registered.</p> : null}
      {[...groups.entries()].map(([name, list]) => (
        <section key={name} className="wcwd__group" aria-label={name}>
          <h3 className="wcwd__faculty">{name}</h3>
          <ul className="wcwd__list">
            {list.map((o) => (
              <Capability key={o.name} organ={o} observed={observed[o.name]} busy={busy} ctx={ctx} onRun={onRun} />
            ))}
          </ul>
        </section>
      ))}
    </Sheet>
  );
}
