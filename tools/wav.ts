/**
 * Audio files for the Node tools: read any recording into mono samples at a given rate, and write a WAV.
 * WAV is read directly (PCM 8/16/24/32-bit or 32/64-bit float, any channels); anything else (m4a from a phone, mp3,
 * aiff, caf) goes through macOS's afconvert, or ffmpeg where there is one, into a temporary WAV first.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

/** A recording as mono samples at `rate`. */
export function readAudio(path: string, rate: number): Float32Array {
  if (extname(path).toLowerCase() === '.wav') {
    try {
      return toRate(readWav(readFileSync(path)), rate)
    } catch (e) {
      if (!(e instanceof UnsupportedWav)) throw e // a WAV this reader doesn't know: let the converter try
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'segno-'))
  const wav = join(dir, 'take.wav')
  try {
    convert(path, wav, rate)
    return toRate(readWav(readFileSync(wav)), rate)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Mono 32-bit float WAV. */
export function writeWav(path: string, samples: Float32Array, rate: number) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(3, 20) // IEEE float
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(32, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([header, data]))
}

class UnsupportedWav extends Error {}

function convert(from: string, to: string, rate: number) {
  const tools: [string, string[]][] = [
    ['afconvert', ['-f', 'WAVE', '-d', `LEF32@${rate}`, '-c', '1', from, to]],
    ['ffmpeg', ['-loglevel', 'error', '-y', '-i', from, '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_f32le', to]],
  ]
  for (const [tool, args] of tools) {
    try {
      execFileSync(tool, args, { stdio: ['ignore', 'ignore', 'pipe'] })
      return
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue // not installed: try the next
      throw new Error(`${tool} could not read ${from}: ${String((e as { stderr?: Buffer }).stderr ?? e).trim()}`)
    }
  }
  throw new Error(`can't read ${from}: save it as WAV, or install ffmpeg (afconvert is only on macOS)`)
}

function readWav(buf: Buffer): { samples: Float32Array; rate: number } {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new UnsupportedWav('not a RIFF WAVE file')
  }
  let format = 0
  let channels = 0
  let rate = 0
  let bits = 0
  let data: Buffer | null = null
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('ascii', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    const body = buf.subarray(at + 8, Math.min(buf.length, at + 8 + size))
    if (id === 'fmt ') {
      format = body.readUInt16LE(0)
      channels = body.readUInt16LE(2)
      rate = body.readUInt32LE(4)
      bits = body.readUInt16LE(14)
      if (format === 0xfffe && body.length >= 26) format = body.readUInt16LE(24) // extensible: the subformat's tag
    } else if (id === 'data') data = body
    at += 8 + size + (size % 2)
  }
  if (!data || !channels || !rate) throw new UnsupportedWav('no fmt or data chunk')
  const bytes = bits / 8
  const read: ((o: number) => number) | null =
    format === 1 && bits === 8 ? (o) => (data!.readUInt8(o) - 128) / 128
    : format === 1 && bits === 16 ? (o) => data!.readInt16LE(o) / 32768
    : format === 1 && bits === 24 ? (o) => data!.readIntLE(o, 3) / 8388608
    : format === 1 && bits === 32 ? (o) => data!.readInt32LE(o) / 2147483648
    : format === 3 && bits === 32 ? (o) => data!.readFloatLE(o)
    : format === 3 && bits === 64 ? (o) => data!.readDoubleLE(o)
    : null
  if (!read) throw new UnsupportedWav(`format ${format}, ${bits}-bit`)
  const frames = Math.floor(data.length / (bytes * channels))
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) sum += read((i * channels + c) * bytes)
    samples[i] = sum / channels
  }
  return { samples, rate }
}

/** Linear-interpolation resampling, with a moving average first when going down so it doesn't alias much. */
function toRate({ samples, rate }: { samples: Float32Array; rate: number }, to: number): Float32Array {
  if (rate === to) return samples
  let src = samples
  const ratio = rate / to
  if (ratio > 1) {
    const w = Math.max(1, Math.round(ratio))
    src = new Float32Array(samples.length)
    let sum = 0
    for (let i = 0; i < samples.length; i++) {
      sum += samples[i] - (i >= w ? samples[i - w] : 0)
      src[i] = sum / Math.min(i + 1, w)
    }
  }
  const out = new Float32Array(Math.floor(src.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio
    const k = Math.floor(x)
    const f = x - k
    out[i] = src[k] * (1 - f) + (src[Math.min(k + 1, src.length - 1)] ?? 0) * f
  }
  return out
}
