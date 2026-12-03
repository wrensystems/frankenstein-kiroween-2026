import { moonLine } from './moon';
import type { History } from './types';

/**
 * Tomas Vell, an invented retired ferry mechanic in Halifax (America/Halifax: UTC-3 until 11-01, UTC-4 after).
 * Everything here is fictional. His life leans toward the harbour, moths, painting and quiet evenings,
 * so the same opening question brings up different things than it does for Ida Marrow.
 */
export const tomasVell: History = {
  habitatId: 'hab_tidewater',
  entries: [
    // Old ambition and a journal line.
    { key: 'ambition-paint', domain: 'ambitions', cls: 'user_report', text: 'Forty years of engines and I still want to paint the water instead of fixing what floats on it.', span: ['1985-06-01T00:00:00-03:00', null] },
    { key: 'journal-fog', domain: 'journal', cls: 'user_report', text: 'Fog came in so thick the ferry horn sounded like it was inside the kitchen.', at: '2026-10-28T18:30:00-03:00' },

    // User correction (supersede): watercolour -> gouache.
    { key: 'paint-watercolour', domain: 'interests', cls: 'user_report', text: 'I paint the harbour in watercolour on cold-press paper.', span: ['2026-09-15T00:00:00-03:00', null] },
    { key: 'paint-gouache', domain: 'interests', cls: 'user_report', text: 'Correction: I switched to gouache. Watercolour ran on the damp paper and I lost the fog.', span: ['2026-11-09T00:00:00-04:00', null], replaces: 'paint-watercolour' },

    // Changed interest and a withdrawn fact: trains withdrawn, moths now.
    { key: 'interest-trains', domain: 'interests', cls: 'user_report', text: 'I am building a model railway in the spare room.', at: '2026-11-03T19:00:00-04:00', withdrawn: 'Forget what I said about model trains. I sold the set.' },
    { key: 'interest-moths', domain: 'interests', cls: 'user_report', text: 'It is moths now. I keep a record sheet and leave a lamp on the porch to see who comes.', span: ['2026-11-21T00:00:00-04:00', null] },

    // Dreams with recurring imagery: moth, engine, moon, bell.
    { key: 'dream-moths-engine', domain: 'dreams', cls: 'user_report', text: 'Dream: the engine room was full of pale moths, and every gauge needle pointed at the moon.', at: '2026-11-15T05:50:00-04:00' },
    { key: 'dream-moths-lamp', domain: 'dreams', cls: 'user_report', text: 'Dream: moths circling the harbour lamp. The lamp was the moon.', at: '2026-11-19T05:40:00-04:00' },
    { key: 'dream-bell-water', domain: 'dreams', cls: 'user_report', text: 'Dream: the harbour bell ringing under the water, slow, like a ferry horn heard through a wall.', at: '2026-11-25T05:55:00-04:00' },
    { key: 'interp-moon', domain: 'dreams', cls: 'user_report', text: 'The needles on the moon: I think I am still checking gauges that nobody asks me to check.', at: '2026-11-15T06:20:00-04:00' },
    { key: 'infer-work', domain: 'dreams', cls: 'model_inference', by: 'creature', text: 'Engine rooms and moths recur in his dreams; his old work and his new interest may be blending. A guess, not something he said.', uncertainty: 'medium', at: '2026-11-25T07:00:00-04:00' },
    { key: 'moon-moth-dream', domain: 'sky', cls: 'computed', by: 'service', text: moonLine('on the night of the moths-in-the-engine-room dream', '2026-11-15T05:50:00-04:00'), at: '2026-11-15T05:50:00-04:00' },
    { key: 'tarot-eight-cups', domain: 'dreams', cls: 'symbolic', by: 'creature', text: 'Tarot draw on 11-22: the Eight of Cups, read as walking away from a finished trade. A symbolic reading to think with, not a fact about Tomas.', at: '2026-11-22T20:30:00-04:00', uncertainty: 'high' },

    // Significant event, and a contradiction about the water.
    { key: 'event-last-crossing', domain: 'events', cls: 'user_report', text: 'On 11-11 I rode the last crossing of the ferry Nimbus Lass (invented vessel) as a passenger. I kept the engine log page.', at: '2026-11-11T16:00:00-04:00' },
    { key: 'never-water', domain: 'events', cls: 'user_report', text: 'I never go out on the water any more, not even as a passenger.', at: '2026-11-01T18:00:00-04:00' },

    // Preference, with an older model guess it overrides.
    { key: 'infer-crowds', domain: 'interests', cls: 'model_inference', by: 'creature', text: 'Tomas probably enjoys busy waterfront festivals and crowded evenings out.', uncertainty: 'medium', at: '2026-11-02T21:00:00-04:00' },
    { key: 'pref-quiet', domain: 'interests', cls: 'user_report', text: 'I prefer quiet evenings with the radio. Crowds tire me.', at: '2026-11-06T20:00:00-04:00' },

    // Sleep intervals (night sleeper), imported, with a computed average.
    { key: 'sleep-1', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 22:40 on 10-30 to 05:30 on 10-31 (6 h 50 min).', span: ['2026-10-30T22:40:00-03:00', '2026-10-31T05:30:00-03:00'], sensitivity: 'sensitive' },
    { key: 'sleep-2', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 23:10 on 11-05 to 04:50 on 11-06 (5 h 40 min).', span: ['2026-11-05T23:10:00-04:00', '2026-11-06T04:50:00-04:00'], sensitivity: 'sensitive' },
    { key: 'sleep-3', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 22:30 on 11-14 to 05:10 on 11-15 (6 h 40 min).', span: ['2026-11-14T22:30:00-04:00', '2026-11-15T05:10:00-04:00'], sensitivity: 'sensitive' },
    { key: 'sleep-avg', domain: 'sleep', cls: 'computed', by: 'service', text: 'Average of the three recorded sleeps: 6 h 23 min (19 h 10 min in total over 3 nights).', at: '2026-11-16T00:00:00-04:00', sensitivity: 'sensitive' },

    // Meal with units.
    { key: 'meal-chowder', domain: 'food', cls: 'user_report', text: 'Lunch on 11-17: fish chowder 350 ml, 2 oatcakes (about 40 g) and 300 ml of black tea.', at: '2026-11-17T12:30:00-04:00', consent: false },

    // Book, listening and play.
    { key: 'book-moby', domain: 'books', cls: 'external_fact', by: 'service', origin: 'public', text: 'Moby-Dick; or, The Whale by Herman Melville, first published 1851 (public domain).', note: 'Title, author and year are public record. No catalogue ID or edition is recorded in this synthetic history, so it is labelled simulated.' },
    { key: 'reading-moby', domain: 'books', cls: 'user_report', text: 'Reading Moby-Dick one chapter an evening, slowly. I skip the long chapters about whale anatomy.', span: ['2026-11-02T00:00:00-04:00', null] },
    { key: 'listen-shanty', domain: 'music', cls: 'imported_measurement', by: 'import', text: 'Played the shanty record "Forebitter Sundays" (invented) 12 times and "Harbour Bell" (invented) 7 times between 10-26 and 11-30.', span: ['2026-10-26T00:00:00-03:00', '2026-11-30T23:59:00-04:00'] },
    { key: 'recall-fiddle', domain: 'music', cls: 'user_report', text: 'Played the old shanty records, then a harbour bell recording my daughter sent. I might be mixing up which record had the fiddle.', at: '2026-11-02T20:10:00-04:00', uncertainty: 'high', note: 'Said as "might be mixing up".' },
    { key: 'game-fog', domain: 'games', cls: 'observation', by: 'service', text: 'In the app\'s dilemma game on 11-26 Tomas chose to anchor in the fog rather than sail on blind. This is a game choice, not a statement about his life.', at: '2026-11-26T20:15:00-04:00' },
    { key: 'cribbage', domain: 'games', cls: 'user_report', text: 'Cribbage by phone with Lorne on Thursdays. I have won four of the last six games.', span: ['2026-10-29T00:00:00-03:00', null] },

    // Relationships and an unfinished promise.
    { key: 'rel-ines', domain: 'relationships', cls: 'user_report', text: 'My daughter Ines lives in Dartmouth. She sent me the harbour bell recording.', at: '2026-11-02T20:00:00-04:00' },
    { key: 'rel-lorne', domain: 'relationships', cls: 'user_report', text: 'Lorne Pike was my shipmate for twenty years. He calls on Thursdays.', at: '2026-11-05T20:00:00-04:00' },
    { key: 'promise-painting', domain: 'promises', cls: 'user_report', text: 'I promised Ines the finished harbour painting for her birthday on 12-20. It is not finished yet.', span: ['2026-11-24T10:00:00-04:00', '2026-12-20T23:59:00-04:00'] },
  ],
  links: [
    ['paint-gouache', 'ambition-paint', 'supports'],
    ['journal-fog', 'ambition-paint', 'supports'],
    ['interest-moths', 'dream-moths-engine', 'inspired'],
    ['interp-moon', 'dream-moths-engine', 'supports'],
    ['dream-moths-engine', 'infer-work', 'supports'],
    ['dream-bell-water', 'infer-work', 'supports'],
    ['moon-moth-dream', 'dream-moths-engine', 'supports'],
    ['tarot-eight-cups', 'ambition-paint', 'inspired'],
    ['event-last-crossing', 'never-water', 'contradicts'],
    ['event-last-crossing', 'dream-bell-water', 'inspired'],
    ['pref-quiet', 'infer-crowds', 'contradicts'],
    ['pref-quiet', 'listen-shanty', 'supports'],
    ['sleep-1', 'sleep-avg', 'supports'],
    ['sleep-2', 'sleep-avg', 'supports'],
    ['sleep-3', 'sleep-avg', 'supports'],
    ['reading-moby', 'book-moby', 'supports'],
    ['reading-moby', 'journal-fog', 'inspired'],
    ['recall-fiddle', 'listen-shanty', 'supports'],
    ['recall-fiddle', 'rel-ines', 'supports'],
    ['game-fog', 'journal-fog', 'supports'],
    ['cribbage', 'rel-lorne', 'supports'],
    ['promise-painting', 'rel-ines', 'supports'],
    ['promise-painting', 'paint-gouache', 'supports'],
  ],
};
