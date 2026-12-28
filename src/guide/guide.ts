/**
 * Guided practice: the Practice panel (today's blocks, the lip check-in, the days played) and the step runner, which
 * takes a block one step at a time on the coach card: open the step on the stand at its tempo, listen, say what the
 * review heard, time the rest, and log it. Every step has Skip and I'm tired, and closing its card (×) stops the block,
 * to be continued from the panel; the player can open anything else at any
 * time. Feedback describes, never grades (Segno's rule).
 */
import { makeDialog } from '../ui/dialog'
import type { Coach, CoachButton, CoachCard } from './coach'
import { addStep, checkIn, daysBetween, exportLog, localDate, allSteps, onLogChange, setCheckIn, type Lips, type Outcome, type StepRecord } from './log'
import { TRUMPET_COMEBACK, type Block, type BlockId, type DayContext, type Programme, type Step } from './programme'
import type { Stand, TakeResult } from './stand'

/** Who the next take belongs to, for the log. The guide and remote control set it; otherwise the player's own. */
export const takeContext: { source: StepRecord['source']; block?: string; step?: string } = { source: 'own' }

/** Every take that ends goes in the log, with whoever it belongs to. */
export async function logTake(take: TakeResult, outcome: Outcome = 'done'): Promise<void> {
  await addStep({
    source: takeContext.source,
    block: takeContext.block,
    step: takeContext.step,
    title: take.title,
    pieceId: take.pieceId,
    section: take.section,
    bars: take.bars,
    outcome,
    tempoSet: take.tempoSet,
    tempoKept: take.tempoKept,
    seconds: Math.round(take.seconds),
    voicedSeconds: Math.round(take.voicedSeconds),
    summary: take.summary,
    places: take.places.map((p) => p.bar),
    unmeasured: take.unmeasured,
    at: take.at,
  })
}

export interface Today {
  programme: Programme
  ctx: DayContext
  blocks: Block[]
  /** `${block}:${step}` done or skipped today through the guide. */
  done: Set<string>
  lips: Lips | null
  /** Dates with any practice, for the strip. */
  days: Set<string>
}

export async function today(programme: Programme = TRUMPET_COMEBACK): Promise<Today> {
  const steps = await allSteps()
  const date = localDate()
  const days = new Set(steps.map((s) => s.date))
  const first = [...days].sort()[0] ?? date
  const before = [...days].filter((d) => d < date).length
  const played = new Set<string>()
  for (const s of steps) if (s.pieceId && s.outcome === 'done') played.add(s.pieceId)
  const ctx: DayContext = { week: Math.floor(daysBetween(first, date) / 7) + 1, day: before + 1, played }
  const done = new Set(steps.filter((s) => s.date === date && s.source === 'guide' && s.block && s.step && s.outcome !== 'tired').map((s) => `${s.block}:${s.step}`))
  return { programme, ctx, blocks: programme.blocks(ctx), done, lips: (await checkIn(date))?.lips ?? null, days }
}

const LIPS: { value: Lips; label: string }[] = [
  { value: 'fresh', label: 'Fresh' },
  { value: 'tired', label: 'A bit tired' },
  { value: 'sore', label: 'Sore' },
]
const LIPS_ADVICE: Record<Lips, string> = {
  fresh: '',
  tired: 'A bit tired: keep it soft and short today, and stop at the first thin tone.',
  sore: 'Sore: take today off, or play only the warm-up, very softly.',
}

export function guideView(stand: Stand, coach: Coach, openSettings: () => void) {
  const button = document.getElementById('practice-button') as HTMLButtonElement
  const panel = document.createElement('aside')
  panel.id = 'practice'
  panel.setAttribute('aria-label', 'Practice')
  const dialog = makeDialog(panel, { title: 'Practice', onClose: () => setOpen(false), column: 0 })
  let running: BlockId | null = null
  /** Which run of a block is the current one: another block starting, or the player closing the card, ends the last. */
  let currentRun = 0
  /** While the current run's microphone is starting (the browser may be asking): gives that up. */
  let cancelStart: (() => void) | null = null
  const ownTakes = () => {
    takeContext.source = 'own'
    takeContext.block = takeContext.step = undefined
  }
  // closing the card stops the block, also while a score is opening or the browser asks for the microphone
  coach.onDismiss = () => {
    if (!running) return
    currentRun++
    cancelStart?.()
    cancelStart = null
    running = null
    ownTakes()
  }

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text) e.textContent = text
    return e
  }

  async function render() {
    const t = await today()
    const where = el('p', 'where', `${t.programme.title} · week ${t.ctx.week} · day ${t.ctx.day}`)

    // the last fortnight: a square per day, filled where something was played
    const strip = el('div', 'strip')
    strip.setAttribute('aria-label', 'Days played in the last two weeks')
    const date = localDate()
    for (let i = 13; i >= 0; i--) {
      const d = localDate(Date.now() - i * 86_400_000)
      const day = el('span', [t.days.has(d) ? 'played' : '', d === date ? 'today' : ''].filter(Boolean).join(' '))
      day.title = `${new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}${t.days.has(d) ? ': played' : ''}`
      strip.append(day)
    }

    const lips = el('div', 'lips')
    if (t.lips) {
      lips.append(el('span', '', `Lips today: ${LIPS.find((l) => l.value === t.lips)?.label.toLowerCase()}`))
      const change = el('button', 'link', 'Change')
      change.type = 'button'
      change.addEventListener('click', () => askLips(true))
      lips.append(change)
      if (LIPS_ADVICE[t.lips]) panel.dataset.advice = LIPS_ADVICE[t.lips]
    } else {
      lips.append(el('span', '', 'How do your lips feel?'))
      for (const l of LIPS) {
        const b = el('button', 'choice', l.label)
        b.type = 'button'
        b.addEventListener('click', () => setCheckIn(l.value).catch(console.error))
        lips.append(b)
      }
    }
    const advice = t.lips && LIPS_ADVICE[t.lips] ? el('p', 'advice', LIPS_ADVICE[t.lips]) : null

    const next = t.blocks.find((b) => b.steps.some((s) => !t.done.has(`${b.id}:${s.id}`)))
    const blocks = el('ol', 'blocks')
    for (const b of t.blocks) {
      const li = el('li')
      if (b === next) li.classList.add('next')
      const top = el('div', 'block-head')
      top.append(el('span', 'block-title', `${b.id} · ${b.title}`), el('span', 'block-minutes', `${b.minutes} min`))
      const steps = el('ul')
      let left = 0
      for (const s of b.steps) {
        const done = t.done.has(`${b.id}:${s.id}`)
        if (!done) left++
        const row = el('li', done ? 'done' : '', s.title)
        steps.append(row)
      }
      const start = el('button', b === next ? 'primary' : '', running === b.id ? 'Running' : left === 0 ? 'Again' : left < b.steps.length ? 'Continue' : 'Start')
      start.type = 'button'
      start.disabled = running === b.id
      start.addEventListener('click', () => runBlock(b.id, left === 0).catch(console.error))
      li.append(top, steps, start)
      blocks.append(li)
    }

    const foot = el('footer')
    const exp = el('button', '', 'Export log')
    exp.type = 'button'
    exp.title = 'Save the practice log as a JSON file'
    exp.addEventListener('click', () => download().catch(console.error))
    const remote = el('button', '', 'Remote control…')
    remote.type = 'button'
    remote.title = 'Let an AI coach on another device run the session'
    remote.addEventListener('click', () => {
      setOpen(false)
      openSettings()
    })
    foot.append(exp, remote)

    dialog.body.replaceChildren(...[where, strip, lips, advice, blocks, foot].filter((x): x is HTMLElement => !!x))
  }

  async function download() {
    const blob = await exportLog()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `segno-practice-log-${localDate()}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }

  let wanted = false
  function setOpen(open: boolean) {
    wanted = open
    button.setAttribute('aria-expanded', String(open))
    if (!open) return dialog.hide()
    // filled in first, so the music makes room for it once
    render()
      .catch(console.error)
      .finally(() => wanted && dialog.open())
  }
  button.addEventListener('click', () => {
    button.blur()
    setOpen(!wanted)
  })
  onLogChange(() => {
    if (dialog.isOpen) render().catch(console.error)
  })

  async function askLips(force = false): Promise<Lips | null> {
    if (!force) {
      const have = await checkIn()
      if (have) return have.lips
    }
    const v = await coach.show({
      kicker: 'Before you start',
      title: 'How do your lips feel?',
      buttons: LIPS.map((l, i) => ({ label: l.label, value: l.value, primary: i === 0 })),
    })
    if (!v) return null
    await setCheckIn(v as Lips)
    coach.hide()
    return v as Lips
  }

  // --- running a block

  async function runBlock(id: BlockId, again = false) {
    const run = ++currentRun
    const stopped = () => run !== currentRun
    /** The run's own cards: none once it has been stopped. */
    const ask: Coach['show'] = (card) => (stopped() ? Promise.resolve(null) : coach.show(card))
    if (running) {
      cancelStart?.()
      coach.hide()
      await new Promise((r) => setTimeout(r, 50))
      if (stopped()) return
    }
    running = id
    let goOn: BlockId | null = null
    setOpen(false)
    try {
      const lips = await askLips()
      if (!lips || stopped()) return
      if (lips === 'sore' && id !== 'A') {
        const go = await ask({ kicker: `Block ${id}`, title: 'Sore lips', text: LIPS_ADVICE.sore, buttons: [{ label: 'Play anyway', value: 'go' }, { label: 'Not today', value: 'no', primary: true }] })
        if (go === null) return
        if (go !== 'go') return coach.hide()
      }
      const t = await today()
      const block = t.blocks.find((b) => b.id === id)!
      const steps = again ? block.steps : block.steps.filter((s) => !t.done.has(`${id}:${s.id}`))
      let ended: 'done' | 'tired' | 'stopped' = 'done'
      for (const [i, step] of steps.entries()) {
        if (stopped()) return
        const kicker = `Block ${id} · ${block.title} · ${block.steps.indexOf(step) + 1} of ${block.steps.length}`
        const outcome = await runStep(id, step, kicker, ask, stopped)
        if (outcome === 'closed') return // its card was closed, or replaced: nothing more to say
        if (outcome === 'stopped') {
          ended = 'stopped'
          break
        }
        if (outcome === 'tired') {
          ended = 'tired'
          break
        }
        if (i === steps.length - 1) break
      }
      if (stopped()) return
      const nextBlock = t.blocks[t.blocks.findIndex((b) => b.id === id) + 1]
      const later = new Date(Date.now() + 60 * 60_000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      const over = await ask({
        kicker: `Block ${id} · ${block.title}`,
        title: ended === 'tired' ? 'Stopped: tired' : ended === 'stopped' ? 'Stopped' : 'Block done',
        text:
          ended === 'tired'
            ? 'Good call. Take the horn away and let the lips flap. Tomorrow will tell how today went.'
            : nextBlock
              ? `Next: Block ${nextBlock.id}, ${nextBlock.title.toLowerCase()}${ended === 'done' ? `. Go on now, or come back after ${later} with rested lips.` : `, any time after ${later}.`}`
              : 'That was the last block today. Lips flap, horn away.',
        buttons:
          nextBlock && ended === 'done'
            ? [{ label: `Continue on to ${nextBlock.id}`, value: 'next', primary: true }, { label: 'Close', value: 'close' }]
            : [{ label: 'Close', value: 'close', primary: true }],
        toggle: reviewSwitch,
      })
      if (over === 'next' && nextBlock) goOn = nextBlock.id
      else if (over !== null) coach.hide()
    } finally {
      if (!stopped()) {
        ownTakes()
        running = null
      }
      if (dialog.isOpen) render().catch(console.error)
    }
    if (!goOn || stopped()) return
    // one already played today is played again
    const t = await today()
    const next = t.blocks.find((b) => b.id === goOn)!
    if (!stopped()) await runBlock(goOn, next.steps.every((s) => t.done.has(`${goOn}:${s.id}`)))
  }

  async function logStep(block: BlockId, step: Step, outcome: Outcome, seconds?: number) {
    await addStep({ source: 'guide', block, step: step.id, title: step.title, outcome, seconds })
  }

  const TIRED: CoachButton = { label: "I'm tired", value: 'tired' }
  const SKIP: CoachButton = { label: 'Skip', value: 'skip' }
  const STOP: CoachButton = { label: 'Stop the block', value: 'stop' }

  /** Whether the metronome clicks on through a take, after the count-in: the card's switch, off until turned on. */
  let clicks = false
  const metronomeSwitch: CoachCard['toggle'] = {
    label: (on) => `Metronome ${on ? 'on' : 'off'}`,
    on: () => clicks,
    set: (on) => {
      clicks = on
      stand.takeClicks(on).catch(console.error)
    },
  }

  /** Opens the Review panel for the take just played; it doesn't open by itself during practice. */
  const reviewSwitch: CoachCard['toggle'] = {
    label: (on) => (on ? 'Hide review' : 'Show review'),
    on: () => stand.reviewState() === 'open',
    hidden: () => stand.reviewState() === 'none',
    set: (on) => stand.showReview(on),
  }

  /** When the lips have rested from a take (Date.now): as long as it sounded, 10 s to 2 minutes, after its last note.
   *  0 if nothing was played. */
  const restedAt = (take: TakeResult) =>
    take.voicedSeconds && take.playedUntil + Math.max(10, Math.min(120, take.voicedSeconds)) * 1000

  async function runStep(block: BlockId, step: Step, kicker: string, ask: Coach['show'], stopped: () => boolean): Promise<Outcome | 'stopped' | 'closed'> {
    const started = performance.now()
    const elapsed = () => Math.round((performance.now() - started) / 1000)

    if (step.mode !== 'play' || !step.target) {
      const v = await ask({
        kicker,
        title: step.title,
        text: step.how,
        countdown: step.mode === 'timer' ? (step.minutes ?? 1) * 60 : undefined,
        countdownValue: 'done',
        buttons: [{ label: 'Done', value: 'done', primary: true }, SKIP, TIRED],
      })
      if (v === null) return 'closed'
      const outcome: Outcome = v === 'skip' ? 'skipped' : v === 'tired' ? 'tired' : 'done'
      await logStep(block, step, outcome, elapsed())
      return outcome
    }

    // a step to play: put it on the stand
    let tempo = step.tempo ?? stand.tempo()
    for (;;) {
      try {
        await stand.open(step.target)
        break
      } catch (err) {
        const v = await ask({
          kicker,
          title: step.title,
          text: err instanceof Error ? err.message : String(err),
          buttons: [{ label: 'Try again', value: 'again' }, { ...SKIP, primary: true }, STOP],
        })
        if (v === null) return 'closed'
        if (v === 'again') continue
        if (v === 'skip') {
          await logStep(block, step, 'skipped')
          return 'skipped'
        }
        return 'stopped'
      }
    }
    if (stopped()) return 'closed'
    // the music's own tempo; the programme's only where none is printed
    stand.setTempo(stand.markedTempo() ?? tempo)
    tempo = stand.tempo()
    const slower = () => Math.min(tempo, Math.max(40, tempo - 6))
    /** The tempo, and the one printed on the music when that is another (after Slower). */
    const tempoLine = () => {
      const printed = stand.markedTempo()
      if (printed === null || printed === tempo) return `♩ = ${tempo}`
      return `♩ = ${tempo}, ${printed > tempo ? 'slower' : 'faster'} than the ${printed} on the music`
    }

    for (;;) {
      const v = await ask({
        kicker,
        title: step.title,
        text: step.how,
        detail: `${tempoLine()} · a bar counted in`,
        buttons: [{ label: 'Start', value: 'start', primary: true }, SKIP, TIRED],
        toggle: metronomeSwitch,
      })
      if (v === null) return 'closed'
      if (v === 'skip' || v === 'tired') {
        const outcome: Outcome = v === 'skip' ? 'skipped' : 'tired'
        await logStep(block, step, outcome)
        return outcome
      }

      // listen until the take ends on its own, or the player stops it
      if (stopped()) return 'closed'
      takeContext.source = 'guide'
      takeContext.block = block
      takeContext.step = step.id
      const cancel = (cancelStart = () => stand.stopListening(false))
      try {
        await stand.listen({ countIn: true, clicks })
      } catch (err) {
        const again = await ask({ kicker, title: "Couldn't listen", text: err instanceof Error ? err.message : String(err), buttons: [{ label: 'Try again', value: 'again', primary: true }, SKIP, STOP] })
        if (again === null) return 'closed'
        if (again === 'again') continue
        if (again === 'skip') {
          await logStep(block, step, 'skipped')
          return 'skipped'
        }
        return 'stopped'
      } finally {
        if (cancelStart === cancel) cancelStart = null
      }
      if (stopped()) return 'closed' // while the microphone was starting; the start was given up then
      await stand.takeClicks(clicks) // the switch may have been tapped while it was starting
      const takeEnded = stand.nextTake(6 * 3600_000)
      const answer = ask({
        kicker,
        title: step.title,
        text: 'Listening. Play when the count-in ends; it stops by itself after the last note.',
        detail: tempoLine(),
        buttons: [{ label: 'Stop', value: 'stop', primary: true }, TIRED],
        toggle: metronomeSwitch,
      })
      const first = await Promise.race([takeEnded.then((t) => ({ t, a: null as string | null })), answer.then((a) => ({ t: null as TakeResult | null, a }))])
      let take = first.t
      if (!take) {
        if (first.a === null) {
          // the card was closed mid-take: keep the take as the player's own, so the step isn't ticked off
          ownTakes()
          stand.stopListening('if played')
          return 'closed'
        }
        take = stand.stopListening() ?? (await Promise.race([takeEnded, new Promise<null>((r) => setTimeout(() => r(null), 500))]))
        if (first.a === 'tired') {
          ownTakes()
          return 'tired'
        }
      }
      ownTakes() // one the player starts with Listen before the next step is theirs
      if (!take) continue

      const places = take.places.length
        ? `${take.places.length} ${take.places.length === 1 ? 'bar' : 'bars'} to look at: ${take.places.map((p) => p.bar).join(', ')}.`
        : 'Nothing stood out.'
      const kept = take.tempoKept ? `♩ ≈ ${take.tempoKept} (set ${take.tempoSet})` : `set ♩ = ${take.tempoSet}`
      const after = await ask({
        kicker,
        title: step.title,
        text: `${take.summary}. ${places}${take.unmeasured ? ` Pitch not measured on ${take.unmeasured} ${take.unmeasured === 1 ? 'note' : 'notes'} (too short or unclear).` : ''}`,
        detail: `${kept} · ${Math.round(take.seconds)} s${take.voicedSeconds ? ' · rest is counting' : ''}`,
        buttons: [
          { label: 'Next', value: 'next', primary: true },
          { label: 'Again', value: 'again' },
          { label: `Slower (♩ ${slower()})`, value: 'slower' },
          TIRED,
        ],
        toggle: reviewSwitch,
      })
      if (after === null) return 'closed'
      if (after === 'tired') return 'tired'
      if (after === 'again') continue
      if (after === 'slower') {
        tempo = slower()
        stand.setTempo(tempo)
        continue
      }
      // rest about as long as the sound lasted, counted from the last note: lips recover while the horn is down, so the
      // time spent on the review is rest too. A take of the player's own since then needs its rest as well
      stand.stopListening('if played') // one still going when Next was tapped ends here
      const last = stand.state().lastTake ?? take
      const rest = Math.round((Math.max(restedAt(take), restedAt(last)) - Date.now()) / 1000)
      if (rest < 1) return 'done'
      const r = await ask({
        kicker,
        title: 'Rest',
        text: 'Horn off the lips, as long as you played. Counted from your last note.',
        countdown: rest,
        countdownValue: 'done',
        buttons: [{ label: 'Skip rest', value: 'done' }],
        toggle: reviewSwitch,
      })
      if (r === null) return 'closed'
      return 'done'
    }
  }

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    runBlock: (id: BlockId) => runBlock(id),
    get running() {
      return running
    },
    /** The player started or stopped the clicks from the Metronome panel during a take: the card's switch follows. */
    clicksSwitched(on: boolean) {
      clicks = on
      coach.redraw()
    },
    /** The panel's buttons and the plan, for get_today. */
    async plan() {
      const t = await today()
      return {
        programme: t.programme.title,
        week: t.ctx.week,
        day: t.ctx.day,
        lips: t.lips,
        running,
        blocks: t.blocks.map((b) => ({
          id: b.id,
          title: b.title,
          minutes: b.minutes,
          steps: b.steps.map((s) => ({
            id: s.id,
            title: s.title,
            how: s.how,
            mode: s.mode,
            score: s.target?.score,
            section: s.target?.section,
            bars: s.target?.bars ? `${s.target.bars[0]}-${s.target.bars[1]}` : undefined,
            tempo_if_none_printed: s.tempo,
            minutes: s.minutes,
            done: t.done.has(`${b.id}:${s.id}`),
          })),
        })),
      }
    },
  }
}
