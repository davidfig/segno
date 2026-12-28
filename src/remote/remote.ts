/**
 * Remote control: lets an AI coach on another device (Claude Code, the Claude app, anything that speaks MCP) run a
 * practice session on this stand. Turned on in Settings, it opens a WebSocket to segno.band's relay (`worker/index.ts`)
 * under a secret made on this device; the coach connects to `https://segno.band/mcp/<secret>`. The secret is the only
 * key: anyone who has the link can drive the stand while it's on, so New link replaces it.
 *
 * Commands are the fixed set in `tools.ts`. None reads files or runs code; the microphone starts only after a tap.
 */
import type { Coach } from '../guide/coach'
import { addStep, allSteps, checkInsSince, localDate } from '../guide/log'
import { takeContext } from '../guide/guide'
import type { Stand, TakeResult } from '../guide/stand'
import type { BlockId } from '../guide/programme'
import type { FromStand, ToStand } from './tools'

const KEY = 'segno.remote'

interface Saved {
  on: boolean
  secret: string
}

export interface RemoteDeps {
  stand: Stand
  coach: Coach
  plan: () => Promise<unknown>
  runBlock: (id: BlockId) => void
  guideRunning: () => string | null
}

function newSecret(): string {
  // 20 random bytes in base32: 32 letters and digits, 160 bits
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let bits = 0
  let value = 0
  let out = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
    if (s && typeof s.secret === 'string' && /^[a-z2-7]{32}$/.test(s.secret)) return s
  } catch {
    // start again
  }
  return { on: false, secret: newSecret() }
}

const clampWait = (v: unknown) => Math.max(0, Math.min(50, typeof v === 'number' ? v : 45)) * 1000

export function remoteControl(deps: RemoteDeps) {
  const { stand, coach } = deps
  let saved = load()
  let socket: WebSocket | null = null
  let state: 'off' | 'connecting' | 'connected' = 'off'
  let retry = 0
  let retryTimer: number | null = null
  let pingTimer: number | null = null
  const onState = new Set<() => void>()

  const save = () => localStorage.setItem(KEY, JSON.stringify(saved))
  const setState = (s: typeof state) => {
    state = s
    onState.forEach((fn) => fn())
  }

  // in dev, Vite passes /mcp and /remote on to `wrangler dev` (vite.config.ts)
  const mcpUrl = () => `${location.origin}/mcp/${saved.secret}`

  function connect() {
    if (!saved.on) return
    disconnect(false)
    setState('connecting')
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/remote/ws/${saved.secret}`)
    socket = ws
    ws.onopen = () => {
      retry = 0
      setState('connected')
      pingTimer = window.setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ ping: Date.now() } satisfies ToStand)), 25_000)
    }
    ws.onmessage = (e) => {
      let msg: ToStand
      try {
        msg = JSON.parse(String(e.data))
      } catch {
        return
      }
      if ('ping' in msg || !('tool' in msg)) return
      handle(msg.tool, msg.args ?? {})
        .then((result) => send({ id: msg.id, result }))
        .catch((err) => send({ id: msg.id, error: err instanceof Error ? err.message : String(err) }))
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      if (pingTimer) clearInterval(pingTimer)
      if (!saved.on) return setState('off')
      setState('connecting')
      retryTimer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++))
    }
  }

  function send(msg: FromStand) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg))
  }

  function disconnect(report = true) {
    if (retryTimer) clearTimeout(retryTimer)
    if (pingTimer) clearInterval(pingTimer)
    retryTimer = pingTimer = null
    const ws = socket
    socket = null
    ws?.close()
    if (report) setState('off')
  }

  // --- the commands

  const takeView = (t: TakeResult | null) =>
    t && {
      title: t.title,
      section: t.section,
      bars: t.bars ? `${t.bars[0]}-${t.bars[1]}` : undefined,
      seconds: Math.round(t.seconds),
      voiced_seconds: Math.round(t.voicedSeconds),
      tempo_set: t.tempoSet,
      tempo_kept: t.tempoKept ?? null,
      bars_played: t.passes.map((p) => `${p.firstBar}-${p.lastBar}`),
      summary: t.summary,
      bars_to_look_at: t.places,
      notes_too_unclear_to_measure: t.unmeasured,
      ended_by: t.endedBy === 'end' ? 'played to the end' : 'stopped',
    }

  async function handle(tool: string, args: Record<string, unknown>): Promise<unknown> {
    switch (tool) {
      case 'get_state': {
        const s = stand.state()
        return {
          score: s.score && { ...s.score, bars: s.score.bars ? `${s.score.bars[0]}-${s.score.bars[1]}` : undefined },
          tempo: s.tempo,
          printed_tempo: stand.markedTempo(),
          listening: s.listening,
          metronome: s.metronome,
          message_on_screen: coach.text,
          guide_running_block: deps.guideRunning(),
          last_take: takeView(s.lastTake),
          today: await deps.plan(),
        }
      }
      case 'list_scores':
        return stand.pieces(typeof args.query === 'string' ? args.query : undefined)
      case 'open_score': {
        const bars = typeof args.bars === 'string' ? (args.bars.split('-').map(Number) as [number, number]) : undefined
        const opened = await stand.open({ score: String(args.score), section: typeof args.section === 'number' ? args.section : undefined, bars })
        return { opened: opened.title, sections: opened.sections, tempo: stand.tempo(), printed_tempo: stand.markedTempo() }
      }
      case 'add_score': {
        const xml = String(args.musicxml ?? '')
        const name = String(args.file_name ?? 'score.musicxml').replace(/[\\/]/g, '-').slice(0, 200)
        if (xml.length > 900_000) throw new Error('That score is over 900 KB; Segno takes MusicXML up to 900 KB this way.')
        if (!/<score-(partwise|timewise)\b/.test(xml)) throw new Error("That isn't MusicXML: there's no <score-partwise> in it.")
        const added = await stand.addScore(/\.(musicxml|xml)$/i.test(name) ? name : `${name}.musicxml`, xml, args.open === true)
        coach
          .show({ kicker: 'From your coach', title: 'Added to My library', text: added.title, buttons: [{ label: 'OK', value: 'ok', primary: true }] })
          .then((v) => v !== null && coach.hide())
          .catch(console.error)
        return added
      }
      case 'set_tempo':
        stand.setTempo(Number(args.bpm))
        return { tempo: stand.tempo() }
      case 'listen': {
        if (stand.state().listening) return 'Already listening. Call wait_for_take.'
        takeContext.source = 'remote'
        takeContext.block = takeContext.step = undefined
        const countIn = args.count_in !== false
        const s = stand.state()
        const tap = coach.show({
          kicker: 'From your coach',
          title: s.score?.title,
          text: typeof args.message === 'string' ? args.message : 'Ready when you are.',
          detail: `♩ = ${stand.tempo()}${countIn ? ' · a bar counted in' : ''}`,
          buttons: [
            { label: 'Start', value: 'start', primary: true },
            { label: 'Not now', value: 'later' },
          ],
        })
        const answer = await Promise.race([tap, new Promise<'wait'>((r) => setTimeout(() => r('wait'), clampWait(args.wait_seconds)))])
        if (answer === 'wait') {
          // they may still tap: start then
          tap.then((v) => (v === 'start' ? startTake(countIn) : undefined)).catch(console.error)
          return "Waiting for the player to tap Start. Call wait_for_take; it reports 'not started' until they do."
        }
        if (answer !== 'start') return `The player chose not to play now (${answer ?? 'the message was closed or replaced'}).`
        await startTake(countIn)
        return 'Listening. The take ends by itself after the last note; call wait_for_take.'
      }
      case 'wait_for_take': {
        const s = stand.state()
        if (!s.listening && !waitingForStart()) return { take: null, status: 'not listening', last_take: takeView(s.lastTake) }
        const take = await stand.nextTake(clampWait(args.wait_seconds))
        if (!take) return { take: null, status: stand.state().listening ? 'still playing' : 'not started' }
        return { take: takeView(take) }
      }
      case 'stop_listening':
        return { take: takeView(stand.stopListening()) }
      case 'show_message': {
        const buttons = Array.isArray(args.buttons) ? args.buttons.map(String).slice(0, 4) : []
        const shown = coach.show({
          kicker: 'From your coach',
          title: typeof args.title === 'string' ? args.title : undefined,
          text: String(args.text ?? ''),
          buttons: buttons.length ? buttons.map((b, i) => ({ label: b, value: b, primary: i === 0 })) : [{ label: 'OK', value: 'OK', primary: true }],
        })
        shown.then((v) => v !== null && coach.hide()).catch(console.error)
        if (!buttons.length) return 'Shown.'
        const answer = await coach.nextAnswer(clampWait(args.wait_seconds))
        return answer ?? 'no answer yet'
      }
      case 'wait_for_answer':
        return (await coach.nextAnswer(clampWait(args.wait_seconds))) ?? 'no answer yet'
      case 'rest': {
        const seconds = Math.max(5, Math.min(600, Number(args.seconds) || 30))
        coach
          .show({
            kicker: 'From your coach',
            title: 'Rest',
            text: typeof args.message === 'string' ? args.message : 'Horn off the lips.',
            countdown: seconds,
            countdownValue: 'rested',
            buttons: [{ label: 'Skip rest', value: 'rested' }],
          })
          .then((v) => v !== null && coach.hide())
          .catch(console.error)
        return `Resting ${seconds} s. The player can end it early; wait_for_answer returns 'rested' when it ends.`
      }
      case 'metronome':
        if (args.on && !stand.audioReady()) {
          const v = await Promise.race([
            coach.show({ kicker: 'From your coach', title: 'Metronome', text: 'Tap to start the metronome.', buttons: [{ label: 'Start', value: 'start', primary: true }, { label: 'Not now', value: 'later' }] }),
            new Promise<null>((r) => setTimeout(() => r(null), 45_000)),
          ])
          coach.hide()
          if (v !== 'start') return 'The player didn’t start it.'
        }
        await stand.metronome(Boolean(args.on))
        return { metronome: stand.state().metronome, tempo: stand.tempo() }
      case 'get_today':
        return deps.plan()
      case 'start_block': {
        const id = String(args.block) as BlockId
        if (!['A', 'B', 'C'].includes(id)) throw new Error('block is A, B or C')
        deps.runBlock(id)
        return `Started Block ${id} with Segno's guide. It shows each step on the stand; follow along with get_state.`
      }
      case 'get_practice_log': {
        const days = Math.max(1, Math.min(365, Number(args.days) || 14))
        const since = localDate(Date.now() - (days - 1) * 86_400_000)
        const steps = (await allSteps()).filter((s) => s.date >= since)
        return { since, checkins: await checkInsSince(since), steps }
      }
      case 'log_step': {
        const r = await addStep({
          source: 'remote',
          title: String(args.title),
          outcome: (['done', 'skipped', 'tired'] as const).find((o) => o === args.outcome) ?? 'done',
          seconds: typeof args.seconds === 'number' ? args.seconds : undefined,
          note: typeof args.note === 'string' ? args.note : undefined,
        })
        return { logged: r.id }
      }
      default:
        throw new Error(`Segno doesn't know the command ${tool}. Reload segno.band to get the latest version.`)
    }
  }

  let pendingStart = false
  const waitingForStart = () => pendingStart
  async function startTake(countIn: boolean) {
    pendingStart = true
    let closed = false
    try {
      takeContext.source = 'remote'
      coach.show({ kicker: 'From your coach', title: 'Listening', text: 'Play when the count-in ends. It stops by itself after the last note.', buttons: [{ label: 'Stop', value: 'stop', primary: true }], onClose: () => ((closed = true), stand.stopListening('if played')) })
        .then((v) => {
          if (v === 'stop') stand.stopListening()
        })
        .catch(console.error)
      await stand.listen({ countIn })
      stand
        .nextTake(6 * 3600_000)
        .then((t) => {
          if (t && !closed) coach.show({ kicker: 'From your coach', title: t.title, text: `${t.summary}.`, detail: t.places.length ? `Bars to look at: ${t.places.map((p) => p.bar).join(', ')}` : 'Nothing stood out.', buttons: [{ label: 'OK', value: 'ok' }] }).then((v) => v && coach.hide())
        })
        .catch(console.error)
    } finally {
      pendingStart = false
    }
  }

  // --- the settings section

  function settingsSection(): HTMLElement {
    const section = document.createElement('section')
    section.className = 'remote-setting'
    const row = document.createElement('label')
    row.className = 'setting'
    const name = document.createElement('span')
    name.textContent = 'Remote control'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.id = 'remote-toggle'
    row.append(name, toggle)
    const status = document.createElement('p')
    status.className = 'remote-status'
    const how = document.createElement('div')
    how.className = 'remote-how'
    const explain = document.createElement('p')
    explain.textContent = 'Let an AI coach (Claude Code or the Claude app) run your practice here: open studies, set the tempo, ask you to play and read what Segno heard. The microphone only starts when you tap. Add this to the coach:'
    const command = document.createElement('code')
    const buttons = document.createElement('div')
    buttons.className = 'remote-buttons'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.textContent = 'Copy command'
    const copyUrl = document.createElement('button')
    copyUrl.type = 'button'
    copyUrl.textContent = 'Copy link'
    const fresh = document.createElement('button')
    fresh.type = 'button'
    fresh.textContent = 'New link'
    fresh.title = 'Make a new secret link; the old one stops working'
    buttons.append(copy, copyUrl, fresh)
    const warn = document.createElement('p')
    warn.className = 'hint'
    warn.textContent = 'Anyone with the link can control this stand while Remote control is on. Commands pass through segno.band and aren’t stored.'
    how.append(explain, command, buttons, warn)
    section.append(row, status, how)

    const cmd = () => `claude mcp add --scope user --transport http segno ${mcpUrl()}`
    const show = () => {
      toggle.checked = saved.on
      how.hidden = !saved.on
      command.textContent = cmd()
      status.textContent = !saved.on ? '' : state === 'connected' ? 'On: connected, waiting for a coach' : 'On: connecting…'
      status.dataset.state = state
    }
    const flash = (b: HTMLButtonElement, text: string) => {
      const was = b.textContent
      b.textContent = text
      setTimeout(() => (b.textContent = was), 1500)
    }
    toggle.addEventListener('change', () => {
      saved.on = toggle.checked
      save()
      if (saved.on) connect()
      else disconnect()
      show()
    })
    copy.addEventListener('click', () => navigator.clipboard.writeText(cmd()).then(() => flash(copy, 'Copied')).catch(() => flash(copy, 'Select and copy it')))
    copyUrl.addEventListener('click', () => navigator.clipboard.writeText(mcpUrl()).then(() => flash(copyUrl, 'Copied')).catch(() => flash(copyUrl, 'Select and copy it')))
    fresh.addEventListener('click', () => {
      saved.secret = newSecret()
      save()
      connect()
      show()
    })
    onState.add(show)
    show()
    return section
  }

  if (saved.on) connect()
  save()

  return {
    settingsSection,
    get state() {
      return state
    },
    onChange(fn: () => void) {
      onState.add(fn)
    },
  }
}
