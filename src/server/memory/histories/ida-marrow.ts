import { moonLine } from './moon';
import type { History } from './types';

/**
 * Ida Marrow, an invented night baker in Chicago (America/Chicago, UTC-6 in November 2026).
 * Everything here is fictional. She is torn between a head-baker job and the stage-set work
 * she never tried, so her recall leans toward doors, owls, lanterns and a decision due 12-15.
 */
export const idaMarrow: History = {
  habitatId: 'hab_marrow_lane',
  entries: [
    // Old ambition and what she still does about it.
    { key: 'ambition-sets', domain: 'ambitions', cls: 'user_report', text: 'At twenty I wanted to design stage sets. I studied it for one year, then took a bakery job to pay rent.', span: ['2008-09-01T00:00:00-05:00', '2009-06-01T00:00:00-05:00'] },
    { key: 'journal-bridge', domain: 'journal', cls: 'user_report', text: 'Walked home along the river at dawn. The bridge lamps looked like paper lanterns. I still sketch doorways on flour sacks.', at: '2026-11-04T07:40:00-06:00' },
    { key: 'sketch-doorways', domain: 'interests', cls: 'user_report', text: 'I sketch doorways on flour sacks between batches.', span: ['2026-11-04T00:00:00-06:00', null] },

    // Interest that changed by explicit correction: stars -> owls.
    { key: 'interest-stars', domain: 'interests', cls: 'user_report', text: 'I am into stargazing; I take the cold-weather walks to see the winter sky.', span: ['2025-12-01T00:00:00-06:00', null] },
    { key: 'interest-owls', domain: 'interests', cls: 'user_report', text: 'Not stargazing any more. These days it is owls: one sits on the bakery roof most nights.', span: ['2026-11-18T00:00:00-06:00', null], replaces: 'interest-stars' },

    // Dreams with recurring imagery: lantern, blue door, bread, owl.
    { key: 'dream-lantern-shop', domain: 'dreams', cls: 'user_report', text: 'Dream: a shop full of lanterns, each lit by a different colour of bread crust. A blue door at the back would not open.', at: '2026-11-09T06:15:00-06:00' },
    { key: 'dream-door-ajar', domain: 'dreams', cls: 'user_report', text: 'Dream: the blue door again, this time ajar. Behind it, a painted sky on stitched canvas and a smell of rye.', at: '2026-11-14T06:30:00-06:00' },
    { key: 'dream-owl-oven', domain: 'dreams', cls: 'user_report', text: 'Dream: an owl on the oven rack carrying a lit lantern. The bread would not rise.', at: '2026-11-23T06:05:00-06:00' },
    { key: 'dream-river-lanterns', domain: 'dreams', cls: 'user_report', text: 'Dream: lanterns floating down the river, and the blue door standing in the water.', at: '2026-11-27T06:20:00-06:00' },
    { key: 'interp-door', domain: 'dreams', cls: 'user_report', text: 'I think the blue door is the stage-set work I never tried.', at: '2026-11-09T06:40:00-06:00' },
    { key: 'infer-thresholds', domain: 'dreams', cls: 'model_inference', by: 'creature', text: 'Doors and lanterns recur in three of four dreams; Ida may be weighing a change of work. A guess, not something she said.', uncertainty: 'medium', at: '2026-11-27T07:00:00-06:00' },
    { key: 'moon-lantern-dream', domain: 'sky', cls: 'computed', by: 'service', text: moonLine('on the night of the lantern-shop dream', '2026-11-09T06:15:00-06:00'), at: '2026-11-09T06:15:00-06:00', origin: 'fictional' },
    { key: 'tarot-moon', domain: 'dreams', cls: 'symbolic', by: 'creature', text: 'Tarot draw on 11-16: The Moon, read as uncertain light on a path. A symbolic reading to think with, not a fact about Ida.', at: '2026-11-16T21:00:00-06:00', uncertainty: 'high' },

    // Significant event and the decision it creates.
    { key: 'event-offer', domain: 'events', cls: 'user_report', text: 'On 11-15 Dot, who owns the bakery, offered me the head baker job from January. I said I would answer by 12-15.', at: '2026-11-15T05:30:00-06:00' },

    // Withdrawn fact.
    { key: 'workshop-saturday', domain: 'ambitions', cls: 'user_report', text: 'I am signing up for the Saturday stage-design workshop downtown.', at: '2026-11-08T20:00:00-06:00', withdrawn: 'I cannot make Saturdays after all.' },

    // Sleep intervals (imported from her watch export, with a gap) and a computed average.
    { key: 'sleep-1', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 08:50 to 15:20 on 11-10 (6 h 30 min), woke once.', span: ['2026-11-10T08:50:00-06:00', '2026-11-10T15:20:00-06:00'], sensitivity: 'sensitive' },
    { key: 'sleep-2', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 09:10 to 15:00 on 11-12 (5 h 50 min).', span: ['2026-11-12T09:10:00-06:00', '2026-11-12T15:00:00-06:00'], sensitivity: 'sensitive' },
    { key: 'sleep-gap', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'No sleep data from 11-15 to 11-17: the watch was not worn.', span: ['2026-11-15T00:00:00-06:00', '2026-11-17T23:59:00-06:00'], sensitivity: 'sensitive' },
    { key: 'sleep-3', domain: 'sleep', cls: 'imported_measurement', by: 'import', text: 'Slept 08:40 to 15:20 on 11-20 (6 h 40 min).', span: ['2026-11-20T08:40:00-06:00', '2026-11-20T15:20:00-06:00'], sensitivity: 'sensitive' },
    { key: 'sleep-avg', domain: 'sleep', cls: 'computed', by: 'service', text: 'Average of the three recorded sleeps: 6 h 20 min (19 h in total over 3 nights; the 11-15 to 11-17 gap is not counted).', at: '2026-11-21T00:00:00-06:00', sensitivity: 'sensitive' },
    { key: 'felt-tired', domain: 'sleep', cls: 'user_report', text: 'After the short sleep on 11-12 I felt foggy all shift. That is how I felt, not a measurement.', at: '2026-11-12T22:00:00-06:00', consent: false },

    // Meals with units, and a contradiction about what she likes.
    { key: 'pref-rye', domain: 'food', cls: 'user_report', text: 'I like plain rye best; sweet buns are not for me.', at: '2026-11-05T08:00:00-06:00' },
    { key: 'meal-breakfast', domain: 'food', cls: 'user_report', text: 'Breakfast after the shift on 11-12: 2 slices of rye (about 80 g), 1 boiled egg (about 50 g) and 250 ml of black tea.', at: '2026-11-12T08:20:00-06:00' },
    { key: 'meal-bun', domain: 'food', cls: 'user_report', text: 'Ate the cinnamon bun Dot saved for me, about 110 g, with 200 ml of milk. Honestly my favourite thing in the bakery.', at: '2026-11-22T08:10:00-06:00' },

    // Book, listening and play.
    { key: 'book-willows', domain: 'books', cls: 'external_fact', by: 'service', origin: 'public', text: 'The Wind in the Willows by Kenneth Grahame, first published 1908 (public domain).', uncertainty: 'low', note: 'Title, author and year are public record. No catalogue ID or edition is recorded in this synthetic history, so it is labelled simulated.' },
    { key: 'reading-willows', domain: 'books', cls: 'user_report', text: 'Reading The Wind in the Willows on the train, about halfway. I liked the chapter where Mole finds his own front door again.', span: ['2026-11-06T00:00:00-06:00', null] },
    { key: 'listen-radio', domain: 'music', cls: 'imported_measurement', by: 'import', text: 'Halsted Radio Hour (invented station): 9 plays of "Night Bakers\' Waltz" by the Lena Orr Quartet between 11-02 and 11-28.', span: ['2026-11-02T00:00:00-06:00', '2026-11-28T23:59:00-06:00'] },
    { key: 'game-door', domain: 'games', cls: 'observation', by: 'service', text: 'In the app\'s dilemma game on 11-24 Ida chose to open the door rather than keep the lantern lit. This is a game choice, not a statement about her life.', at: '2026-11-24T22:30:00-06:00' },

    // Relationships and an unfinished promise.
    { key: 'rel-theo', domain: 'relationships', cls: 'user_report', text: 'Theo is my neighbour across the landing; he is eighty-one and lent me his ladder when the roof owl first showed up.', at: '2026-11-05T19:00:00-06:00' },
    { key: 'rel-dot', domain: 'relationships', cls: 'user_report', text: 'Dot owns the bakery and has trusted me with the keys for six years.', at: '2026-11-05T19:05:00-06:00' },
    { key: 'promise-clock', domain: 'promises', cls: 'user_report', text: 'I promised Theo I would take his mantel clock to the repair shop on Halsted before 12-12. Not done yet.', span: ['2026-11-20T08:00:00-06:00', '2026-12-12T23:59:00-06:00'] },

    // Uncertain recollection.
    { key: 'recall-owl-week', domain: 'interests', cls: 'user_report', text: 'I think the owl first came the week the bridge lamps were changed, maybe the first week of November. I am not sure.', at: '2026-11-18T21:10:00-06:00', uncertainty: 'high', note: 'Said with "I think" and "maybe".' },
  ],
  links: [
    ['sketch-doorways', 'ambition-sets', 'supports'],
    ['interp-door', 'ambition-sets', 'supports'],
    ['interp-door', 'dream-lantern-shop', 'supports'],
    ['dream-lantern-shop', 'infer-thresholds', 'supports'],
    ['dream-door-ajar', 'infer-thresholds', 'supports'],
    ['dream-river-lanterns', 'infer-thresholds', 'supports'],
    ['moon-lantern-dream', 'dream-lantern-shop', 'supports'],
    ['tarot-moon', 'dream-door-ajar', 'inspired'],
    ['journal-bridge', 'dream-lantern-shop', 'inspired'],
    ['dream-owl-oven', 'interest-owls', 'supports'],
    ['recall-owl-week', 'interest-owls', 'supports'],
    ['workshop-saturday', 'ambition-sets', 'supports'],
    ['sleep-1', 'sleep-avg', 'supports'],
    ['sleep-2', 'sleep-avg', 'supports'],
    ['sleep-3', 'sleep-avg', 'supports'],
    ['felt-tired', 'sleep-2', 'supports'],
    ['pref-rye', 'meal-bun', 'contradicts'],
    ['meal-breakfast', 'pref-rye', 'supports'],
    ['reading-willows', 'book-willows', 'supports'],
    ['reading-willows', 'dream-door-ajar', 'inspired'],
    ['game-door', 'dream-river-lanterns', 'supports'],
    ['promise-clock', 'rel-theo', 'supports'],
    ['rel-theo', 'interest-owls', 'supports'],
    ['rel-dot', 'event-offer', 'supports'],
    ['event-offer', 'infer-thresholds', 'supports'],
  ],
};
