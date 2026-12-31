/**
 * Sending a score to the stand as a file, through the real relay: starts `wrangler dev` on a spare port, connects a
 * stand-in for the stand (it answers add_score and keeps what it was sent), and uploads to it as a coach would.
 *
 *   pnpm remote:check
 *
 * Exits non-zero when anything is taken that shouldn't be, or refused that should be taken. About half a minute.
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { findUpload, live, MAX_BYTES, musicXmlText, newToken, openUpload, Refused, UPLOAD_MINUTES } from '../worker/uploads'

let failures = 0
const check = (ok: boolean, what: string, got?: unknown) => {
  if (ok) return console.log('ok  ', what)
  failures++
  console.log('FAIL', what, got === undefined ? '' : JSON.stringify(got))
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SCORE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<!-- <html> in a comment is not the root -->
<score-partwise version="4.0"><work><work-title>Étude ♭</work-title></work><part-list/></score-partwise>`
const utf8 = (s: string) => new TextEncoder().encode(s)
const sized = (bytes: number) => SCORE + ' '.repeat(bytes - utf8(SCORE).length)

// --- the rules on their own

const t0 = 1_000_000
const one = openUpload([], 'a', 'x', false, t0)
check(live(one, t0 + UPLOAD_MINUTES * 60_000 - 1).length === 1, 'an address is open until its time is up')
check(live(one, t0 + UPLOAD_MINUTES * 60_000).length === 0, 'and closed after it')
check(!!findUpload(one, 'a', t0) && !findUpload(one, 'b', t0) && !findUpload(one, 'a', t0 + UPLOAD_MINUTES * 60_000), 'an address past its time is not found')
let many = one
for (let i = 0; i < 30; i++) many = openUpload(many, `t${i}`, '楽'.repeat(500), false, t0)
check(many.at(-1)!.token === 't29' && utf8(JSON.stringify(many)).length < 16_000, 'many open addresses stay under the attachment limit')
check(/^[a-z2-7]{32}$/.test(newToken()) && newToken() !== newToken(), 'tokens are random')

const refuses = (bytes: Uint8Array) => {
  try {
    musicXmlText(bytes)
    return false
  } catch (err) {
    return err instanceof Refused
  }
}
const utf16 = (big: boolean) => {
  const b = Buffer.from('\ufeff' + SCORE, 'utf16le')
  return new Uint8Array(big ? b.swap16() : b)
}
check(musicXmlText(utf8('\ufeff' + SCORE)).includes('Étude ♭'), 'UTF-8 with a byte-order mark')
check(musicXmlText(utf16(false)).includes('Étude ♭') && musicXmlText(utf16(true)).includes('Étude ♭'), 'UTF-16, either way round')
check(musicXmlText(utf8('<!DOCTYPE score-partwise [ <!ENTITY a "b"> ]><score-partwise/>')).length > 0, 'a doctype with declarations in it')
check(refuses(utf8('<html><body>&lt;score-partwise> <score-partwise></body></html>')), 'a web page that mentions score-partwise is refused')
check(refuses(utf8('<!-- <score-partwise> -->')), 'a comment alone is refused')
check(refuses(utf8('<score-timewise version="4.0"/>')), 'timewise is refused')
check(refuses(utf8('<score-partwise-not/>')), 'a longer element name is refused')
check(refuses(new Uint8Array([0x3c, 0xe9, 0x20])), 'text in another encoding is refused')
check(refuses(new Uint8Array([0x50, 0x4b, 3, 4])) && refuses(new Uint8Array()), 'a compressed or empty file is refused')

// --- through the relay

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const relay = spawn('node_modules/.bin/wrangler', ['dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', String(await freePort())], {
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
  env: { ...process.env, CI: '1' },
})
let log = ''
relay.stdout.on('data', (d) => (log += d))
relay.stderr.on('data', (d) => (log += d))
const stop = () => {
  try {
    process.kill(-relay.pid!, 'SIGTERM')
  } catch {
    // already gone
  }
}
process.on('exit', stop)
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => process.exit(1))

const secret = newToken()

interface Received {
  tool: string
  args: Record<string, unknown>
}

/** Stands in for the page: keeps what it is sent, and answers. */
async function connect(key = secret) {
  const got: Received[] = []
  const ws = new WebSocket(`${base.replace('http', 'ws')}/remote/ws/${key}`)
  const stand = { ws, got, fail: '' }
  await new Promise<void>((resolve, reject) => {
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data))
      if (msg.hello) return resolve()
      if (!msg.tool) return
      got.push(msg)
      ws.send(JSON.stringify(stand.fail ? { id: msg.id, error: stand.fail } : { id: msg.id, result: { title: 'Étude ♭' } }))
    }
    ws.onerror = () => reject(new Error('no WebSocket'))
  })
  return stand
}

async function tool(name: string, args: object, key = secret) {
  const res = await fetch(`${base}/mcp/${key}`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const { result } = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
  return { text: result.content[0].text, isError: result.isError === true }
}

/** A new address, on this relay's own port (wrangler dev names it after the site's domain). */
async function address(args: object = {}, key = secret) {
  const { text } = await tool('upload_score', { file_name: 'Étude.musicxml', ...args }, key)
  const given = JSON.parse(text) as { upload_to: string; command: string }
  if (!given.command.includes(given.upload_to)) throw new Error('the command lacks the address')
  return base + new URL(given.upload_to).pathname
}

const send = async (to: string, body: BodyInit | undefined, method = 'POST') => {
  const res = await fetch(to, { method, body, duplex: 'half' } as RequestInit)
  return { status: res.status, text: await res.text() }
}

/** An upload that stops halfway until told to finish. */
function sendSlowly(to: string) {
  let finish = () => {}
  const wait = new Promise<void>((r) => (finish = r))
  const bytes = utf8(SCORE)
  let part = 0
  const body = new ReadableStream({
    async pull(c) {
      if (part++ === 0) return c.enqueue(bytes.slice(0, 200))
      await wait
      c.enqueue(bytes.slice(200))
      c.close()
    },
  })
  return { finish, done: send(to, body) }
}

try {
  for (let i = 0; ; i++) {
    if (relay.exitCode !== null || i > 240) throw new Error('wrangler dev did not start')
    if (await fetch(`${base}/mcp/${secret}`).then((r) => r.status === 405, () => false)) break
    await sleep(500)
  }

  const none = await tool('upload_score', { file_name: 'x.musicxml' })
  check(none.isError && none.text.includes("isn't connected"), 'no address without a stand', none)

  let stand = await connect()
  check((await tool('upload_score', {})).isError, 'no address without a file name')

  const first = await address({ open: true })
  check(!first.includes(secret), "the address doesn't give the secret away")
  const other = await address()

  check((await send(first, undefined, 'GET')).status === 405, 'opening the address in a browser does nothing')
  check((await send(first, '<html></html>')).status === 422, 'a file that is not MusicXML is refused')
  const big = await send(first, sized(MAX_BYTES + 1))
  check(big.status === 413 && big.text.includes('900 KB'), 'one byte over the limit is refused, and says so', big)
  const bigger = await send(first, sized(5_000_000))
  check(bigger.status === 413 && bigger.text.includes('900 KB'), 'so is 5 MB', bigger)
  let left = 300 // 30 MB, in pieces with no length given; finite, as Node goes on making it after the relay hangs up
  const long = new ReadableStream({
    pull(c) {
      if (left-- > 0) c.enqueue(utf8(' '.repeat(100_000)))
      else c.close()
    },
  })
  const refused = await send(first, long).then((r) => r.status, () => 413) // the relay may just hang up
  check(refused === 413, 'a very long body with no length is cut off', refused)
  check(stand.got.length === 0, 'none of those reached the stand')

  const ok = await send(first, SCORE)
  check(ok.status === 200 && ok.text.includes('Étude ♭'), 'then the right file is taken', ok)
  const call = stand.got[0]
  check(
    call?.tool === 'add_score' && call.args.musicxml === SCORE && call.args.file_name === 'Étude.musicxml' && call.args.open === true,
    'and reaches the stand as add_score, unchanged, with its name and open',
  )
  check((await send(first, sized(700_000))).status === 404 && stand.got.length === 1, 'the same address is closed after it, and says so to a big file too')
  check((await send(other, sized(MAX_BYTES), 'PUT')).status === 200 && stand.got[1]?.args.open === false, 'another address still works, up to the full 900 KB')

  const raced = await address()
  const race = await Promise.all(Array.from({ length: 6 }, () => send(raced, SCORE)))
  check(race.filter((r) => r.status === 200).length === 1 && stand.got.length === 3, 'six uploads at once: one is taken', race.map((r) => r.status))

  // the same, with every upload already past the first look before any of them ends
  const held = await address()
  const slow = Array.from({ length: 3 }, () => sendSlowly(held))
  await sleep(500)
  slow.forEach((s) => s.finish())
  const slowRace = await Promise.all(slow.map((s) => s.done))
  check(slowRace.filter((r) => r.status === 200).length === 1 && stand.got.length === 4, 'three uploads that overlap: one is taken', slowRace)

  const mine = await address()
  check((await send(mine.slice(0, -32) + newToken(), SCORE)).status === 404, 'a guessed token is refused')
  check((await send(`${base}/remote/upload/${'0'.repeat(64)}/${newToken()}`, SCORE)).status === 404, 'so is a guessed stand')
  const secret2 = newToken()
  const stand2 = await connect(secret2)
  const theirs = await address({}, secret2)
  check((await send(theirs.slice(0, -32) + mine.slice(-32), SCORE)).status === 404 && stand2.got.length === 0, "one stand's token doesn't open another's")

  await sleep(15_000) // long enough for the Durable Object to go to sleep between messages
  check((await send(mine, SCORE)).status === 200, 'an address still works after the relay has been idle')

  const bad = await address()
  stand.fail = 'not a readable XML file'
  const said = await send(bad, SCORE)
  check(said.status === 422 && said.text.includes('not a readable XML file'), "the stand's own refusal comes back to the coach", said)
  stand.fail = ''
  check((await send(bad, SCORE)).status === 200 && (await send(bad, SCORE)).status === 404, 'and the address takes a better file, once')

  const before = await address()
  const across = sendSlowly(before)
  await sleep(500)
  const again = await connect()
  across.finish()
  check((await across.done).status === 404 && again.got.length === 0, 'an upload under way when the stand reconnects is refused')
  check((await send(before, SCORE)).status === 404 && again.got.length === 0, 'an address closes when the stand reconnects')
  const gone = await address()
  again.ws.close()
  await sleep(500)
  check((await send(gone, SCORE)).status === 404, 'and when it disconnects')

  stand = await connect()
  const typed = await tool('add_score', { file_name: 'a.musicxml', musicxml: SCORE })
  check(!typed.isError && stand.got[0]?.args.musicxml === SCORE, 'add_score with the text in the call works as before')
  stand.ws.close()
  stand2.ws.close()
} catch (err) {
  failures++
  console.log('FAIL', err, log.slice(-3000))
}

console.log(failures ? `${failures} failed` : 'All passed')
process.exit(failures ? 1 : 0)
