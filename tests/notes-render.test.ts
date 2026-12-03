import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ArtifactOf, Provenance } from '../src/shared/contracts';
import { ArtifactView } from '../src/client/artifacts/registry';

const prov = (note: string): Provenance => ({
  source: { name: 'Notes workspace' },
  retrievedAt: '2026-12-03T12:00:00.000Z',
  rights: { status: 'owner', credit: 'Written by the person' },
  sensitivity: 'personal',
  dataOrigin: 'owner',
  execution: 'local',
  note,
});
const note = (n: string, body = '# December\n\n- one\n- **two**\n\n<script>alert(1)</script> [link](http://x.test)'): ArtifactOf<'note'> => ({
  id: 'n',
  kind: 'note',
  title: 'journal/2026-12.md',
  provenance: prov(n),
  payload: { format: 'markdown', body, path: 'journal/2026-12.md', root: 'Notes workspace', sources: [] },
});
const html = (artifact: ArtifactOf<'note'>) => renderToStaticMarkup(createElement(ArtifactView, { stored: { artifact, habitatId: 'h', turnId: null, createdAt: '2026-12-03T12:00:00.000Z' } }));

describe('note renderer', () => {
  it('shows the path, the read-back state and plain Markdown, and escapes everything else', () => {
    const out = html(note('Verified: written to journal/2026-12.md, then read back and matched byte for byte.'));
    expect(out).toContain('journal/2026-12.md');
    expect(out).toContain('Notes workspace / journal/2026-12.md');
    expect(out).toContain('Saved, then read back and matched');
    expect(out).toContain('<h4>December</h4>');
    expect(out).toContain('<strong>two</strong>');
    expect(out).not.toContain('<script>'); // escaped by React, not run
    expect(out).toContain('&lt;script&gt;');
    expect(out).not.toContain('<a href="http://x.test"'); // no links in a note
    expect(out).toContain('tabindex="0"');
  });

  it('shows needs_review clearly, with the reason and what the note holds now', () => {
    const out = html(note('Needs review: this write was approved and done earlier, but a.md no longer holds that text. Nothing was written again.', 'B\n'));
    expect(out).toContain('Needs review');
    expect(out).toContain('role="alert"');
    expect(out).toContain('no longer holds that text');
    expect(out).toContain('What the note holds now');
    expect(out).not.toContain('Saved, then read back');
  });

  it('a note that was only read is not called verified', () => {
    const out = html(note('Read: from journal/2026-12.md in the notes workspace on this machine.'));
    expect(out).toContain('Read as it is');
    expect(out).not.toContain('read back and matched');
  });
});
