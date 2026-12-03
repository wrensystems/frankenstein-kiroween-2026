/**
 * Original story frames for story.dilemma. Every sentence here is written for
 * this project; nothing is quoted from a book, film or game. A frame is a
 * three-step dilemma. {s} is the seed (quoted), {who} an invented companion and
 * {place} one of the frame's own settings. All choices are choices in a story.
 */

export const VALUES = ['truth', 'mercy', 'loyalty', 'ambition', 'caution', 'wonder', 'freedom', 'justice'] as const;
export type Value = (typeof VALUES)[number];

export interface Opt {
  value: Value;
  /** What the player may choose, in the player's own voice. */
  label: string;
  /** What happens next. Shown at the top of the following step. */
  outcome: string;
  /** Last step only: the name of the ending this choice leads to. */
  end?: string;
}

export interface Frame {
  title: string;
  places: string[];
  setup: string;
  /** Question put at steps 1, 2 and 3. */
  prompts: [string, string, string];
  first: [Opt, Opt, Opt];
  /** Three options; the step offers the two the player has not just echoed (see index.ts). */
  second: [Opt, Opt, Opt];
  /** Three options; the last step offers two of them, chosen by the first choice (see index.ts). */
  last: [Opt, Opt, Opt];
  /** The question the story leaves open, whatever was chosen. */
  open: string;
}

export const WHO = ['Odile', 'Tamsin', 'Bram', 'Ines', 'Wren', 'Corin', 'Maud', 'Jory', 'Sabine', 'Eamon', 'Linnet', 'Hollis'];

/** One line of meaning per value, used in the ending's look back. */
export const REFLECTION: Record<Value, string> = {
  truth: 'You treat a hard fact as something people are owed, even when it costs you their comfort.',
  mercy: 'You weigh how a thing lands on a person as heavily as whether it is true.',
  loyalty: 'You keep faith with the people beside you before you keep faith with the crowd.',
  ambition: 'You reach for the pen, which means you also carry the blame for what it writes.',
  caution: 'You buy time to be sure, and time has a price of its own.',
  wonder: 'You would rather keep a question alive than close it too soon.',
  freedom: 'You trust other people with the whole picture and let them choose.',
  justice: 'You want what is owed to be paid, whoever is holding the debt.',
};

export const FRAMES: Frame[] = [
  {
    title: 'The Ledger of {s}',
    places: ['the harbour archive', 'the lamp-lit reading room', 'the town hall cellar', 'the river warehouse'],
    setup:
      'You keep the records at {place}. One cold evening {who} brings you a page which says that {s} began in a different way from the story everyone repeats. The page is old, and it is probably genuine.',
    prompts: ['What do you do with the page tonight?', 'The yearly gathering is close, and {who} asks what you decided.', 'Someone asks you to say plainly what {s} should mean to this place now.'],
    first: [
      { value: 'truth', label: 'Copy the page out and post it for everyone', outcome: 'By morning the copies are pinned up. Some people thank you. Others stop meeting your eyes.' },
      { value: 'mercy', label: 'Show it first to the person it would hurt most', outcome: 'The oldest storyteller in town reads it twice and says nothing for a long while. Then they ask you to wait before telling anyone.' },
      { value: 'caution', label: 'Lock it away until you can test it', outcome: 'You write to a distant expert and wait. The page sits in a drawer, and you feel its weight whenever you pass.' },
    ],
    second: [
      { value: 'truth', label: 'Read the page aloud at the gathering', outcome: 'A hush falls, then an argument, then a long and honest conversation.' },
      { value: 'loyalty', label: 'Stand beside {who} whatever the crowd says', outcome: '{who} stops being afraid of what was found. The crowd divides around the two of you.' },
      { value: 'ambition', label: 'Offer to write the town\'s account again yourself', outcome: 'People listen, because you are the one who knows the records. You enjoy being listened to more than you expected.' },
    ],
    last: [
      { value: 'wonder', label: 'Say there were always two stories, and keep both', outcome: 'The old story and the new one are filed side by side, and children ask which they like better.', end: 'Two Stories, Kept' },
      { value: 'mercy', label: 'Say the old story stays for the people it holds up', outcome: 'The page goes into the archive with a note, and the festival goes on as before, a little more quietly.', end: 'The Gentle Archive' },
      { value: 'justice', label: 'Say the town should hear who was left out, and set it right', outcome: 'A small fund is begun for the families the old story forgot, and the gathering ends with their names read aloud.', end: 'The Names Read Aloud' },
    ],
    open: 'What a town owes its own history, and what history owes the town, stays open.',
  },
  {
    title: 'The Unfinished {s}',
    places: ['the north-light studio', 'the old print shop', 'the rented loft above the bakery', 'the chapel the painters borrowed'],
    setup:
      'The late painter left {s} unfinished in {place}. {who}, who owns the studio, asks you to complete it and sign the master\'s name, because buyers are already waiting.',
    prompts: ['What is your answer?', 'A visitor who knew the master says the work looks right and also looks wrong, and wants to know why.', 'The studio can stay open only if one last choice is made about {s}.'],
    first: [
      { value: 'truth', label: 'Finish it, and sign your own name', outcome: '{who} frowns. The price falls, and the label tells the plain truth.' },
      { value: 'ambition', label: 'Finish it, and sign the master\'s name', outcome: 'It sells at once. A small part of you is already listening for a knock at the door.' },
      { value: 'wonder', label: 'Leave it unfinished and hang it as it is', outcome: 'Visitors stand closer to the bare patch than to the painted part, trying to guess what was meant.' },
    ],
    second: [
      { value: 'caution', label: 'Say you are unsure, and invite them to look with you', outcome: 'Together you find the place where one hand ends and another begins. The visitor smiles, and is not sure it is a good thing.' },
      { value: 'loyalty', label: 'Defend {who} and the good name of the studio', outcome: '{who} hears you speak up and relaxes. The visitor leaves with questions that nobody has answered.' },
      { value: 'truth', label: 'Tell them exactly what was done, and by whom', outcome: 'The visitor writes it all down. By the end of the week half the town has heard it from you first.' },
    ],
    last: [
      { value: 'justice', label: 'Share the sale price with the master\'s family', outcome: 'The money goes where the name came from. The studio has less, and fewer ghosts.', end: 'A Fair Division' },
      { value: 'freedom', label: 'Give {s} to a public gallery with the whole story attached', outcome: 'It hangs where anyone can see it, with a card that names every hand that touched it.', end: 'The Open Wall' },
      { value: 'caution', label: 'Keep {s} in the studio, unsold, until its story is settled', outcome: 'It leans against the wall under a cloth. Visitors ask to see it, and you say: not yet.', end: 'Under a Cloth' },
    ],
    open: 'Who a work belongs to, when more than one person made it, stays open.',
  },
  {
    title: 'One Lamp for {s}',
    places: ['the old assembly hall', 'the station waiting room', 'the school gymnasium', 'the hill-top library'],
    setup:
      'A storm has cut the power at {place}, where people came to see {s}. One lamp still burns, and its oil will last until morning. {who} asks you, as the person holding it, where it should go.',
    prompts: ['Where does the lamp go first?', 'Hours pass and the oil sinks lower. {who} says someone in the room is hiding a second lamp.', 'Dawn is near, and the lamp is nearly spent.'],
    first: [
      { value: 'mercy', label: 'To the corner where the youngest and oldest wait', outcome: 'They are warm and quiet and grateful. The far end of the hall goes dark.' },
      { value: 'justice', label: 'To whoever draws the longest straw, in front of everyone', outcome: 'Nobody argues, because everybody saw the draw. Nobody is especially happy either.' },
      { value: 'wonder', label: 'To the middle of the room, so everyone can see {s}', outcome: 'In the shared glow {s} looks different, and people begin talking to strangers.' },
    ],
    second: [
      { value: 'truth', label: 'Ask the room, openly, who has a second lamp', outcome: 'A long pause. Then a coat opens and a small lamp is passed forward with an apology.' },
      { value: 'caution', label: 'Quietly count the bags yourself', outcome: 'You find nothing, and feel foolish, and also a little relieved to know.' },
      { value: 'mercy', label: 'Assume there is a good reason, and say nothing', outcome: 'The rumour fades by itself. {who} thinks you were too soft, and tells you so kindly.' },
    ],
    last: [
      { value: 'freedom', label: 'Let the whole room decide how to use the last of it', outcome: 'It takes a little time, and nobody leaves feeling ignored.', end: 'The Room Decides' },
      { value: 'loyalty', label: 'Give it to {who}, who has helped you all night', outcome: '{who} holds it up and, to your surprise, carries it to someone else.', end: 'Passed Along' },
      { value: 'truth', label: 'Put the lamp out and tell the room how little oil was ever left', outcome: 'In the grey light the room learns how close it was. People are quiet, then oddly relieved.', end: 'The Plain Count' },
    ],
    open: 'Whether fairness means the same share or the same care stays open.',
  },
  {
    title: 'The Door Marked {s}',
    places: ['the east corridor', 'a shuttered hotel', 'the cellar under the market', 'the back stairs of the theatre'],
    setup:
      'In {place} you find a small door marked only with {s}. {who} knows who locked it, and asks you not to open it.',
    prompts: ['What do you do about the door?', 'The room, or the answer, turns out to belong to someone who is not here to speak for themselves.', 'Someone offers to take the key off your hands for good.'],
    first: [
      { value: 'wonder', label: 'Open it gently and look', outcome: 'Inside is a room smaller than the door promised, and fuller. Someone has kept it for a long time.' },
      { value: 'loyalty', label: 'Leave it shut because {who} asked', outcome: '{who} lets out a breath. You wonder what kind of trust you have just bought.' },
      { value: 'truth', label: 'Ask {who} directly why it is locked', outcome: '{who} takes a while to answer, and the answer is not the one you expected.' },
    ],
    second: [
      { value: 'mercy', label: 'Protect their privacy and take nothing', outcome: 'You close everything as you found it. It feels like keeping a promise nobody made to you.' },
      { value: 'justice', label: 'Tell the people who are owed an explanation', outcome: 'Some are grateful and some are angry, and all of them now know something they did not.' },
      { value: 'ambition', label: 'Use what you found to make a name for yourself', outcome: 'The attention arrives quickly. So do the questions about how you came by it.' },
    ],
    last: [
      { value: 'caution', label: 'Hand over the key and walk away', outcome: 'The key changes hands. You sleep well, and sometimes wake up wondering.', end: 'The Closed Door' },
      { value: 'freedom', label: 'Keep the key, and promise to open the door only when asked', outcome: 'You become a keeper rather than an owner, which turns out to be a different job.', end: 'The Keeper' },
      { value: 'mercy', label: 'Give the key to the person the room belonged to', outcome: 'They turn it over in their hand for a long time, then ask you to stay while they open it.', end: 'The Returned Key' },
    ],
    open: 'What a person may keep private, even from a curious friend, stays open.',
  },
  {
    title: 'The Toll Near {s}',
    places: ['the stone bridge at the ford', 'the narrow footbridge by the mill', 'the old timber crossing', 'the bridge at the bend of the river'],
    setup:
      'You run the small toll at {place}. Each year {s} brings a crowd, and each year the toll feeds the repair fund. This year {who} arrives with a cart and no coins, and says the road beyond is closing.',
    prompts: ['What is the toll today?', 'Word spreads about what you did at the gate.', 'At dusk the repair fund has to be spent.'],
    first: [
      { value: 'justice', label: 'The same as for everyone, because the rule is the rule', outcome: '{who} pays with a borrowed coin, and the queue behind you sees that the rule bends for nobody.' },
      { value: 'mercy', label: 'Nothing, this once', outcome: '{who} crosses with a grateful nod. The next person in line looks at you and then at their purse.' },
      { value: 'ambition', label: 'Double it for the crowd, and build a second bridge with the surplus', outcome: 'The coins pile up faster than you thought. Some travellers turn back, and some pay and grumble.' },
    ],
    second: [
      { value: 'loyalty', label: 'Stay at your post and explain it to anyone who asks', outcome: 'You say the same thing a hundred times. By the end of the day it sounds like a decision rather than an excuse.' },
      { value: 'freedom', label: 'Open the gate for the day, toll or no toll', outcome: 'The crowd flows through. The fund stays empty and the mood stays high.' },
      { value: 'caution', label: 'Write the rules on a board, so nobody has to guess next time', outcome: 'The board goes up. Some people read it, and some argue with it, which is also a way of reading.' },
    ],
    last: [
      { value: 'wonder', label: 'Mend the bridge so well that people stop to look at it', outcome: 'The new stonework catches the evening light, and travellers linger on the span.', end: 'A Bridge Worth Stopping For' },
      { value: 'truth', label: 'Publish the accounts so everyone can see where each coin went', outcome: 'The sheet is pinned beside the gate. It is dull, exact and, to your surprise, popular.', end: 'The Open Books' },
      { value: 'loyalty', label: 'Spend it on the road beyond, for the people who were turned back', outcome: 'Carts begin to move again past the ford, and {who} is the first to cross.', end: 'The Road Beyond' },
    ],
    open: 'Whether a shared crossing should be paid for by the crossing or by the crowd stays open.',
  },
];
