import type { InferenceInput, InferenceProvider, InferenceStep } from '../../shared/contracts';

/**
 * FIXTURE inference provider. It calls no model. It only honours explicit
 * controls the person pressed and says plainly that it is a fixture. It never
 * looks at the words of the turn to pick a tool.
 */
export const fixtureProvider: InferenceProvider = {
  info: { id: 'fixture', label: 'Fixture inference (no model)', kind: 'fixture', modalities: ['text'], toolCalling: true, egress: false },
  async *propose(input: InferenceInput): AsyncIterable<InferenceStep> {
    if (input.round > 0) return;
    if (input.invoke) {
      const tool = input.tools.find((t) => t.name === input.invoke!.capability);
      yield { type: 'text', text: `[fixture] Running ${tool?.title ?? input.invoke.capability} as you asked.` };
      yield { type: 'tool_call', capability: input.invoke.capability, args: input.invoke.args };
      return;
    }
    yield {
      type: 'text',
      text: '[fixture] No model is connected, so I cannot read free text yet. Pick one of the tools beside the message box.',
    };
  },
};
