/**
 * What a remote coach (an AI assistant connected over MCP, see `worker/index.ts`) can ask the stand to do. The relay
 * lists these to the assistant and passes each call to the open Segno page, which carries it out (`remote.ts`). DOM-free,
 * so the Worker imports it too.
 *
 * Nothing here reads files or runs code on the device: the stand opens scores in the library or the public library,
 * adds MusicXML the coach sends to the library (as a dropped file would be), sets the tempo, shows a message, and reports what it heard. The microphone only starts after the player taps.
 */

export interface ToolDef {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
  /** How long the relay waits for the stand's answer, seconds; a tool that waits for the player says so in its input. */
  waits?: boolean
}

const WAIT = {
  type: 'integer',
  minimum: 0,
  maximum: 50,
  description: 'Seconds to wait for the player before answering anyway (0–50, default 45). Call again to keep waiting.',
}

export const TOOLS: ToolDef[] = [
  {
    name: 'get_state',
    description:
      "What the stand shows now: the score and section, the tempo, whether it is listening, the last take's review, the message on screen, and today's practice plan with what is done.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_scores',
    description:
      "Scores in the player's library (My library), and with a query, matching scores in Segno's public library too. Each has an id for open_score; public ones start with 'v-'. Scores split into sections (a book of studies) list them.",
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words from a title or composer; searches the public library as well.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'open_score',
    description:
      'Put a score on the stand: by id from list_scores, or by title. Optionally only one section (a study in a book of studies, numbered from 1) or a range of bars within it. Opening a public-library score shows it without adding it to the library.',
    inputSchema: {
      type: 'object',
      properties: {
        score: { type: 'string', description: 'An id from list_scores, or words from the title.' },
        section: { type: 'integer', minimum: 1, description: 'Only this section (study or movement), counted from 1.' },
        bars: { type: 'string', pattern: '^\\d+-\\d+$', description: "Only these bars, as numbered in the score (within the section if one is given), e.g. '5-8'." },
      },
      required: ['score'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_tempo',
    description: 'Set the metronome tempo, in beats per minute (quarter notes in 4/4). The follower and review then expect this tempo.',
    inputSchema: {
      type: 'object',
      properties: { bpm: { type: 'integer', minimum: 30, maximum: 240 } },
      required: ['bpm'],
      additionalProperties: false,
    },
  },
  {
    name: 'listen',
    description:
      'Ask the player to play what is on the stand. Shows a Start button; the microphone starts when the player taps it (never before), with a bar counted in by default. Answers when they tap or after wait_seconds. The take ends on its own a moment after the last note, or when the player taps Stop; then call wait_for_take.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'What to show with the Start button, e.g. what to think about.' },
        count_in: { type: 'boolean', description: 'Count in a bar with the metronome first (default true).' },
        wait_seconds: WAIT,
      },
      additionalProperties: false,
    },
    waits: true,
  },
  {
    name: 'wait_for_take',
    description:
      "Wait for the take being played to end, then return its review: how long, the tempo kept, what was heard, and the bars to look at. Returns 'still playing' if it hasn't ended within wait_seconds.",
    inputSchema: { type: 'object', properties: { wait_seconds: WAIT }, additionalProperties: false },
    waits: true,
  },
  {
    name: 'stop_listening',
    description: 'End the take now and return its review.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'show_message',
    description:
      "Show a message on the stand, with optional buttons for the player to answer. With buttons, waits up to wait_seconds for a tap and returns the label tapped, or 'no answer yet' (then call wait_for_answer). Without buttons it shows the message with an OK and returns at once. The player can also close it: the answer is then 'closed'.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string' },
        buttons: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'Up to four short answers.' },
        wait_seconds: WAIT,
      },
      required: ['text'],
      additionalProperties: false,
    },
    waits: true,
  },
  {
    name: 'wait_for_answer',
    description: "Wait for the player to tap a button on the message shown. Returns the label, 'closed' if they closed it, or 'no answer yet'.",
    inputSchema: { type: 'object', properties: { wait_seconds: WAIT }, additionalProperties: false },
    waits: true,
  },
  {
    name: 'rest',
    description:
      'Show a rest timer: horn off the lips for this many seconds. Returns at once; the player can end it early. Brass rule of thumb: rest as long as you just played.',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'integer', minimum: 5, maximum: 600 }, message: { type: 'string' } },
      required: ['seconds'],
      additionalProperties: false,
    },
  },
  {
    name: 'metronome',
    description: 'Start or stop the metronome on its own (without listening). Starting may need a tap on the stand the first time.',
    inputSchema: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'], additionalProperties: false },
  },
  {
    name: 'add_score',
    description:
      "Add a score to the player's library (My library) on the practice device, as if they had dropped the file on Segno: MusicXML text (.musicxml or uncompressed .xml), up to 900 KB. A file with the same name and title as one already there replaces it (a new version of the same score); anything else is added beside it. Optionally put it on the stand. The stand shows a note saying what was added. If the score is a file and you can run curl, use upload_score instead of writing it all out here.",
    inputSchema: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: "The file's name, e.g. 'Comeback Warm-up (personal copy).musicxml'." },
        musicxml: { type: 'string', description: 'The whole MusicXML document.' },
        open: { type: 'boolean', description: 'Put it on the stand after adding (default false).' },
      },
      required: ['file_name', 'musicxml'],
      additionalProperties: false,
    },
  },
  {
    // answered by the relay (worker/index.ts), which passes the file on to the stand as add_score
    name: 'upload_score',
    description:
      "Add a score to My library from a file, without writing it into the call: returns a one-time web address and the curl command that sends the file there. The address takes one file within 10 minutes, and closes if the stand reconnects. The same rules as add_score: MusicXML text (.musicxml or uncompressed .xml), up to 900 KB; the same file name and title replaces the score there, anything else is added beside it. The answer to the upload says what was added. Needs a way to send a file to segno.band; if you have none, use add_score.",
    inputSchema: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: "The name to keep it under in the library, e.g. 'Comeback Warm-up (personal copy).musicxml'." },
        open: { type: 'boolean', description: 'Put it on the stand after adding (default false).' },
      },
      required: ['file_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_today',
    description:
      "Today's plan from the practice programme: the week, the blocks (A warm-up, B rhythm and reading, C technique and music), each step with what it opens, the tempo to use if the music prints none (otherwise use the printed one) and whether it is done today, and the morning lip check-in.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'start_block',
    description:
      "Run one block of today's plan with Segno's own step-by-step guide (it opens each step, listens, shows the review, times the rest). Returns at once; follow it with get_state.",
    inputSchema: {
      type: 'object',
      properties: { block: { type: 'string', enum: ['A', 'B', 'C'] } },
      required: ['block'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_practice_log',
    description:
      'The practice log kept on this device: each step played or skipped (date, block, what, tempo set and kept, seconds, the review summary) and the morning lip check-ins.',
    inputSchema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 1, maximum: 365, description: 'How many days back (default 14).' } },
      additionalProperties: false,
    },
  },
  {
    name: 'log_step',
    description: "Add a step to the practice log that the stand didn't hear, such as off-horn breathing or a piece played without listening.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        outcome: { type: 'string', enum: ['done', 'skipped', 'tired'] },
        seconds: { type: 'integer', minimum: 0 },
        note: { type: 'string' },
      },
      required: ['title', 'outcome'],
      additionalProperties: false,
    },
  },
]

/** How the relay and the stand talk over the WebSocket. */
export type ToStand = { id: string; tool: string; args: Record<string, unknown> } | { ping: number }
export type FromStand = { id: string; result?: unknown; error?: string } | { pong: number } | { hello: string }

/** Guidance the relay gives the assistant when it connects. */
export const INSTRUCTIONS = `This connects you to Segno, a music stand app open on the player's device (segno.band). You can coach a practice session: open studies, set tempos, ask the player to play, read what Segno heard, show messages and time rests.

How to coach with it:
- Start with get_state and get_today. If the lip check-in isn't done, ask it with show_message (Fresh / A bit tired / Sore).
- For each step: open_score (with section or bars), set_tempo (its printed_tempo, unless you have a reason for another), then listen with a short message saying what to think about. Then wait_for_take, and keep calling it while it says still playing.
- Segno describes, it doesn't grade: say what happened ("through without stopping at about 58", "bar 7 came in late") and offer the next step. Never score the player.
- Brass players need rest: after each take, rest about as long as they played (the take's seconds), with rest.
- If the player taps I'm tired, or the review shows the tone getting unsteady, end the block.
- Log steps the stand didn't hear with log_step. Takes are logged automatically.
- The player may be holding an instrument: keep messages short, one idea at a time, and use buttons for answers.`
