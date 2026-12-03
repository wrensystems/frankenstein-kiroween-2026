import { useId, useState, type FormEvent } from 'react';
import type { DataClass, Effect, Execution, OrganDescription, ProviderInfo } from '../../shared/contracts';
import { textArgument } from '../api';
import { Sheet } from '../components/Sheet';
import { EXECUTION, hostOf } from '../components/format';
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
  compute: 'Works things out here',
  read: 'Looks things up',
  write: 'Changes something in another app',
  delegate: 'Hands a job to another app',
};

const CONNECTION = {
  ready: { label: 'Ready', glyph: '\u2713', status: 'done' },
  unlinked: { label: 'Not linked', glyph: '\u25cb', status: 'waiting' },
  expired: { label: 'Needs signing in again', glyph: '\u2026', status: 'waiting' },
  unavailable: { label: 'Unavailable', glyph: '\u2715', status: 'failed' },
} as const;

/**
 * How a faculty really runs. A result we have actually seen wins over a guess.
 * Without one: a service address means it talks to that service (live); no
 * address means it works here.
 * shortcut: the organ description carries no execution mode, so "simulated" only
 * shows once a simulated result has been seen. Ask foundation for a field if this should be known up front.
 */
export function howItRuns(o: OrganDescription, observed?: Execution): { mode: Execution; detail: string; seen: boolean } {
  if (observed) {
    const host = hostOf(o.connection.service);
    return { mode: observed, detail: observed === 'live' && host ? host : EXECUTION[observed].plain, seen: true };
  }
  const host = hostOf(o.connection.service) ?? o.connection.service;
  return o.connection.service
    ? { mode: 'live', detail: host ?? 'an outside service', seen: false }
    : { mode: 'local', detail: 'no outside service', seen: false };
}

function faculty(name: string): string {
  const f = name.split('.')[0] ?? name;
  return f.charAt(0).toUpperCase() + f.slice(1);
}

function Capability({
  organ,
  observed,
  busy,
  onTry,
}: {
  organ: OrganDescription;
  observed?: Execution;
  busy: boolean;
  onTry(capability: string, arg: string, text: string): void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const conn = CONNECTION[organ.connection.state];
  const run = howItRuns(organ, organ.connection.state === 'ready' ? observed : undefined);
  const ex = EXECUTION[run.mode];
  const arg = textArgument(organ.argsSchema);
  const canTry = organ.connection.state === 'ready' && !!arg;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (text.trim() && arg) onTry(organ.name, arg, text.trim());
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
            {run.detail}
            {run.seen ? ' (seen in a real result)' : ' (expected)'}
          </span>
        </li>
        <li>{EFFECT[organ.effect]}.</li>
        {organ.dataClasses.length ? <li>Sends out: {organ.dataClasses.map((d) => DATA[d]).join(', ')}.</li> : <li>Sends nothing out.</li>}
        {organ.requiredGrants.length ? <li>Needs your permission: {organ.requiredGrants.join(', ')}.</li> : null}
      </ul>
      {organ.connection.state !== 'ready' && organ.connection.nextStep ? <p className="cap__next">Next step: {organ.connection.nextStep}</p> : null}
      {canTry ? (
        <form className="cap__try" onSubmit={submit}>
          <label htmlFor={`${id}-t`} className="sr-only">
            Try {organ.title}
          </label>
          <input id={`${id}-t`} className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Try ${organ.title.toLowerCase()}\u2026`} maxLength={200} />
          <button type="submit" className="btn" disabled={busy || !text.trim()}>
            Try it
          </button>
        </form>
      ) : null}
    </li>
  );
}

/**
 * "What can we do?": the registered faculties and their honest state, as the
 * server describes them. Nothing here is hard-coded per capability.
 */
export function WhatCanWeDo({
  open,
  onClose,
  organs,
  provider,
  observed,
  busy,
  onTry,
}: {
  open: boolean;
  onClose(): void;
  organs: OrganDescription[];
  provider: ProviderInfo;
  observed: Record<string, Execution>;
  busy: boolean;
  onTry(capability: string, arg: string, text: string): void;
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
      {organs.length === 0 ? <p>No faculties are registered.</p> : null}
      {[...groups.entries()].map(([name, list]) => (
        <section key={name} className="wcwd__group" aria-label={name}>
          <h3 className="wcwd__faculty">{name}</h3>
          <ul className="wcwd__list">
            {list.map((o) => (
              <Capability key={o.name} organ={o} observed={observed[o.name]} busy={busy} onTry={onTry} />
            ))}
          </ul>
        </section>
      ))}
    </Sheet>
  );
}
