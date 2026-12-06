/**
 * Just enough of ZIP to read a compressed MusicXML file (.mxl): the central directory, and entries stored or
 * deflated (the only two methods MusicXML allows), inflated with the browser's own DecompressionStream.
 */

export interface ZipEntry {
  name: string
  read(): Promise<Uint8Array>
}

const END_OF_DIRECTORY = 0x06054b50
const DIRECTORY_ENTRY = 0x02014b50
const LOCAL_HEADER = 0x04034b50

export function readZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // the end-of-directory record is in the last 64 KiB + 22 bytes (it may be followed by a comment)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === END_OF_DIRECTORY) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('not a ZIP file')
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const entries: ZipEntry[] = []
  const decoder = new TextDecoder()
  for (let k = 0; k < count; k++) {
    if (view.getUint32(at, true) !== DIRECTORY_ENTRY) throw new Error('damaged ZIP directory')
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    entries.push({
      name,
      read: async () => {
        if (view.getUint32(local, true) !== LOCAL_HEADER) throw new Error(`damaged ZIP entry ${name}`)
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
        const data = bytes.subarray(start, start + size)
        if (method === 0) return data
        if (method === 8) return inflate(data)
        throw new Error(`${name} is compressed in a way Segno can't read (method ${method})`)
      },
    })
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
