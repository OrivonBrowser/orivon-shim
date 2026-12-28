// The page's server of scripts/wasix-tab.mjs, in a Worker of its own as a display is: `echo` sends back what it gets,
// with how long it took in the first eight bytes, and `script` plays the server of the page-sockets fixture.
import type { FromHost, ToHost } from '../../src/shim/wasix/kernel/sockets/page-protocol.js'
import { scripted } from '../../src/shim/wasix/tests/support/page-script.js'

const scope = globalThis as unknown as { onmessage: ((event: MessageEvent<{ kind: string, port: MessagePort }>) => void) | null, postMessage: (message: unknown) => void }
const clock = (): number => (performance.timeOrigin + performance.now()) * 1000

function echo (port: MessagePort): void {
  port.onmessage = ({ data }: MessageEvent<FromHost>) => {
    if (data.type !== 'data') return
    const took = clock() - new DataView(data.bytes.buffer, data.bytes.byteOffset).getFloat64(0, true)
    const bytes = data.bytes.slice()
    new DataView(bytes.buffer).setFloat64(0, took, true)
    const say = (message: ToHost, transfer: Transferable[] = []): void => { port.postMessage(message, transfer) }
    say({ type: 'taken', connection: data.connection, bytes: data.bytes.length })
    say({ type: 'data', connection: data.connection, bytes, files: [] }, [bytes.buffer])
    for (const file of data.files) say({ type: 'release', file: file.file })
  }
}

scope.onmessage = ({ data: { kind, port } }) => {
  if (kind === 'echo') { echo(port); return }
  const { server, seen } = scripted(() => undefined)
  server.socket.port.onmessage = ({ data }) => { port.postMessage(data, data.type === 'data' ? data.files.flatMap((file: { kind: string, port: MessagePort }) => file.kind === 'pipe' ? [file.port] : []) : []) }
  port.onmessage = ({ data }) => { server.socket.port.postMessage(data, data.type === 'data' ? data.files.flatMap((file: { kind: string, port: MessagePort }) => file.kind === 'pipe' ? [file.port] : []) : []) }
  ;(globalThis as { seen?: () => void }).seen = () => { scope.postMessage(seen) }
  setInterval(() => { scope.postMessage(seen) }, 100)
}
