/**
 * segno.band's only server code: the remote-control relay. Everything else is static files (`assets` in
 * wrangler.jsonc), and nothing that reads or judges music runs here.
 *
 * - `/remote/ws/<secret>`: a Segno page with Remote control on keeps a WebSocket open here.
 * - `/mcp/<secret>`: an AI coach's MCP client (streamable HTTP, JSON responses) lists the stand's tools and calls
 *   them; each call goes down the page's socket and its answer comes back up.
 * - `/remote/upload/<room>/<token>`: a one-time address `upload_score` gave the coach, to send a score as a file
 *   (`uploads.ts`). It names the room by its Durable Object id, which doesn't give the secret away.
 *
 * One Durable Object per secret joins the two. It stores nothing: no music, no takes, no log. The secret (160 random
 * bits made on the device) is the only key.
 */
import { DurableObject } from 'cloudflare:workers'
import { INSTRUCTIONS, TOOLS, type FromStand, type ToStand } from '../src/remote/tools'
import { drain, findUpload, musicXmlText, newToken, openUpload, readLimited, Refused, UPLOAD_MINUTES, type Upload } from './uploads'

interface Env {
  ROOMS: DurableObjectNamespace<Room>
}

const SECRET = /^[a-z2-7]{32}$/
const NOT_CONNECTED =
  "Segno isn't connected. On the practice device, open segno.band, then Settings → Remote control (on). The link must match the one this coach was given."
const NO_ANSWER = 'Segno didn’t answer in time. Check the stand is open and awake, then try again.'
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const upload = /^\/remote\/upload\/([0-9a-f]{64})\/[a-z2-7]{32}$/.exec(url.pathname)
    if (upload) {
      let id: DurableObjectId
      try {
        id = env.ROOMS.idFromString(upload[1])
      } catch {
        return new Response('Not found', { status: 404 })
      }
      return env.ROOMS.get(id).fetch(request)
    }
    const m = /^\/(mcp|remote\/ws)\/([^/]+)\/?$/.exec(url.pathname)
    if (!m || !SECRET.test(m[2])) return new Response('Not found', { status: 404 })
    const room = env.ROOMS.get(env.ROOMS.idFromName(m[2]))
    return room.fetch(request)
  },
} satisfies ExportedHandler<Env>

interface Rpc {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export class Room extends DurableObject<Env> {
  private pending = new Map<string, (msg: FromStand) => void>()
  private counter = 0

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/remote/ws/')) return this.connectStand(request)
    if (url.pathname.startsWith('/remote/upload/')) return this.upload(request, url.pathname.split('/')[4])
    return this.mcp(request)
  }

  // --- the stand's socket

  private connectStand(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
    // one stand per secret: the newest replaces any other
    for (const old of this.ctx.getWebSockets()) old.close(4000, 'Another stand connected with this link')
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    pair[1].send(JSON.stringify({ hello: 'segno relay' }))
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    let msg: FromStand | ToStand
    try {
      msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message))
    } catch {
      return
    }
    if ('ping' in msg) return ws.send(JSON.stringify({ pong: msg.ping } satisfies FromStand))
    if ('id' in msg && !('tool' in msg)) this.pending.get(msg.id)?.(msg)
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'closed')
    } catch {
      // already closed
    }
  }

  private stand(): WebSocket | null {
    return this.ctx.getWebSockets().find((ws) => ws.readyState === WebSocket.OPEN) ?? null
  }

  /** Pass a tool call to the stand and wait for its answer. */
  private call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<FromStand> {
    const ws = this.stand()
    if (!ws) {
      return Promise.resolve({
        id: '',
        error: NOT_CONNECTED,
      })
    }
    const id = String(++this.counter)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ id, error: NO_ANSWER })
      }, timeoutMs)
      this.pending.set(id, (msg) => {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(msg)
      })
      ws.send(JSON.stringify({ id, tool, args } satisfies ToStand))
    })
  }

  // --- a score sent as a file

  private uploads(ws: WebSocket): Upload[] {
    return (ws.deserializeAttachment() as { uploads?: Upload[] } | null)?.uploads ?? []
  }

  /** Open a one-time address for a score, or null with no stand connected. */
  private uploadAddress(origin: string, name: string, open: boolean): string | null {
    const ws = this.stand()
    if (!ws) return null
    const token = newToken()
    ws.serializeAttachment({ uploads: openUpload(this.uploads(ws), token, name, open, Date.now()) })
    return `${origin}/remote/upload/${this.ctx.id.toString()}/${token}`
  }

  private async upload(request: Request, token: string): Promise<Response> {
    if (request.method !== 'POST' && request.method !== 'PUT') return new Response('Send the file with POST', { status: 405, headers: { Allow: 'POST, PUT' } })
    const find = () => {
      const ws = this.stand()
      const upload = ws && findUpload(this.uploads(ws), token, Date.now())
      if (!upload) throw new Refused(404, 'This upload address is closed: it was used, it expired, or the stand reconnected. Get another with upload_score.')
      return { ws, upload }
    }
    try {
      find() // before reading anything
      const musicxml = musicXmlText(await readLimited(request.body))
      // Looked up again, as another upload may have used it meanwhile. Nothing may wait between here and closing it.
      const { ws, upload } = find()
      ws.serializeAttachment({ uploads: this.uploads(ws).filter((u) => u.token !== token) })
      const msg = await this.call('add_score', { file_name: upload.name, musicxml, open: upload.open }, 30_000)
      if ('error' in msg && msg.error === NO_ANSWER) {
        throw new Refused(503, `${NO_ANSWER} The score may have been added all the same: look with list_scores. This upload address is used up; get another with upload_score.`)
      }
      if ('error' in msg && msg.error) {
        // the stand read the file and won't have it: the address opens again for a better one
        if (ws === this.stand()) ws.serializeAttachment({ uploads: [...this.uploads(ws), upload] })
        throw new Refused(422, msg.error)
      }
      return json({ added: 'result' in msg ? msg.result : null })
    } catch (err) {
      if (err instanceof Refused) {
        if (!request.bodyUsed) await drain(request.body)
        return json({ error: err.message }, err.status)
      }
      throw err
    }
  }

  // --- MCP over streamable HTTP, answering every request with plain JSON

  private async mcp(request: Request): Promise<Response> {
    if (request.method === 'GET') return new Response('This MCP endpoint answers POST requests with JSON; it has no event stream.', { status: 405, headers: { Allow: 'POST' } })
    if (request.method === 'DELETE') return new Response(null, { status: 204 })
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } })
    let body: Rpc | Rpc[]
    try {
      body = await request.json()
    } catch {
      return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
    }
    const batch = Array.isArray(body)
    const requests: Rpc[] = Array.isArray(body) ? body : [body]
    const answers = (await Promise.all(requests.map((r) => this.answer(r, new URL(request.url).origin)))).filter((a) => a !== null)
    if (!answers.length) return new Response(null, { status: 202 })
    return json(batch ? answers : answers[0])
  }

  private async answer(r: Rpc, origin: string): Promise<object | null> {
    const reply = (result: object) => ({ jsonrpc: '2.0', id: r.id ?? null, result })
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: r.id ?? null, error: { code, message } })
    if (r.id === undefined) return null // a notification
    switch (r.method) {
      case 'initialize': {
        const asked = typeof r.params?.protocolVersion === 'string' ? r.params.protocolVersion : ''
        return reply({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'segno', title: 'Segno music stand', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
      case 'tools/call': {
        const name = String(r.params?.name ?? '')
        const tool = TOOLS.find((t) => t.name === name)
        if (!tool) return fail(-32602, `Unknown tool: ${name}`)
        const args = (r.params?.arguments ?? {}) as Record<string, unknown>
        if (name === 'upload_score') {
          const file = typeof args.file_name === 'string' ? args.file_name.trim() : ''
          if (!file) return reply({ content: [{ type: 'text', text: 'upload_score needs a file_name.' }], isError: true })
          const address = this.uploadAddress(origin, file, args.open === true)
          if (!address) return reply({ content: [{ type: 'text', text: NOT_CONNECTED }], isError: true })
          const result = {
            upload_to: address,
            command: `curl -sS --fail-with-body --data-binary @'PATH/TO/FILE.musicxml' '${address}'`,
            expires_in_minutes: UPLOAD_MINUTES,
          }
          return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
        }
        const wait = tool.waits ? Math.min(50, Math.max(0, typeof args.wait_seconds === 'number' ? args.wait_seconds : 45)) : 0
        const msg = await this.call(name, args, (wait + 15) * 1000)
        if ('error' in msg && msg.error) return reply({ content: [{ type: 'text', text: msg.error }], isError: true })
        const result = 'result' in msg ? msg.result : null
        return reply({ content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }] })
      }
      default:
        return fail(-32601, `Method not found: ${r.method}`)
    }
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
