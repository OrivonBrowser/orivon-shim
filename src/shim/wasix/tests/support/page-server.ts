// The page's side of a socket path (../../kernel/sockets/page-protocol.ts), for tests: what arrives is recorded, and a test
// answers it.

import type { FromHost, MemoryView, PassedFile, SentFile, ToHost } from '../../kernel/sockets/page-protocol.js'

export interface Data { readonly connection: number, readonly text: string, readonly files: readonly PassedFile[] }

const encoder = new TextEncoder()

export function pageServer (onData: (data: Data, server: TestServer) => void, path = '/run/user/1000/wayland-0'): TestServer {
  const { port1, port2 } = new MessageChannel()
  const server = new TestServer(port1)
  port1.onmessage = ({ data }: MessageEvent<FromHost>) => {
    server.heard.push(data)
    if (data.type === 'mapped') server.views.set(data.file, data.views)
    if (data.type === 'bytes') server.asked.shift()?.(data.bytes)
    if (data.type === 'resized') server.sizes.set(data.file, data.size)
    if (data.type === 'data') for (const file of data.files) if (file.kind === 'memory') { server.views.set(file.file, file.views); server.sizes.set(file.file, file.size) }
    if (data.type === 'data') onData({ connection: data.connection, text: new TextDecoder().decode(data.bytes), files: data.files }, server)
  }
  server.socket = { path, port: port2 }
  return server
}

export class TestServer {
  readonly heard: FromHost[] = []
  readonly views = new Map<number, readonly MemoryView[]>()
  readonly sizes = new Map<number, number>()
  socket!: { path: string, port: MessagePort }
  readonly asked: Array<(bytes: Uint8Array) => void> = []

  constructor (readonly port: MessagePort) {}

  send (connection: number, text: string, files: SentFile[] = []): void {
    const bytes = encoder.encode(text)
    this.post({ type: 'data', connection, bytes, files }, files.flatMap((file) => file.kind === 'pipe' ? [file.port] : []))
  }

  /** The bytes of a file that may have no view, as the kernel answers them. */
  async ask (file: number, offset: number, length: number): Promise<Uint8Array> {
    this.post({ type: 'read', file, offset, length })
    return await new Promise((resolve) => { this.asked.push(resolve) })
  }

  post (message: ToHost, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer)
  }

  /** The bytes of `file` at `offset`, read from the program's memory as a display does. */
  read (file: number, offset: number, length: number): string {
    const view = (this.views.get(file) ?? []).find((one) => offset >= one.offset && offset + length <= one.offset + one.length)
    if (view === undefined) return ''
    view.memory.grow(0)
    return new TextDecoder().decode(new Uint8Array(view.memory.buffer, view.address + offset - view.offset, length).slice())
  }

  close (): void { this.port.close() }
}

/** Everything a pipe's port says until its end. */
export async function drain (port: MessagePort): Promise<string> {
  let out = ''
  const decoder = new TextDecoder()
  return await new Promise((resolve) => {
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === null) { port.close(); resolve(out); return }
      if (!(data instanceof Uint8Array)) return
      out += decoder.decode(data, { stream: true })
      port.postMessage(data.length)
    }
  })
}
