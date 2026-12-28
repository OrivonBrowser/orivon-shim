// Plays the server of fixtures/page-sockets.c, in a test and in a real tab (scripts/wasix-tab). `seen` is what it found.

import { type Data, drain, pageServer, type TestServer } from './page-server.js'

const STEP = 65_536

/** Plays the server of the whole fixture; what it saw is checked by the test. */
export function scripted (rewritten: () => boolean | undefined): { server: TestServer, seen: string[] } {
  const seen: string[] = []
  let pool = 0
  let ones = 0
  let gone = 0
  const took = (data: Data, server: TestServer): void => { server.post({ type: 'taken', connection: data.connection, bytes: data.text.length }) }
  let fromProgram: Promise<string> | undefined
  const answer = (data: Data, server: TestServer): void => {
    const { connection, text, files } = data
    const [file] = files
    switch (text) {
      case 'passed unmapped':
        if (file?.kind !== 'memory') break
        pool = file.file
        seen.push(`unmapped: size ${file.size}, views ${file.views.length}`)
        break
      case 'mapped':
        seen.push(`mapped: ${server.read(pool, 0, 14)}, rewritten ${String(rewritten() ?? 'unknown')}`)
        break
      case 'grown':
        seen.push(`grown: size ${String(server.sizes.get(pool))}, ${server.read(pool, 3 * STEP, 10)}, views ${String(server.views.get(pool)?.length)}`)
        break
      case 'unmapped':
        seen.push(`unmapped: ${server.read(pool, 0, 14)}`)
        server.post({ type: 'release', file: pool })
        break
      case 'read this':
        if (file?.kind === 'pipe') fromProgram = drain(file.port)
        return
      case 'write here':
        if (file?.kind !== 'pipe') break
        file.port.postMessage(new TextEncoder().encode('from the server'))
        file.port.postMessage(null)
        void fromProgram?.then((said) => {
          seen.push(`pipe out: ${said}`)
          server.send(connection, 'piped')
        })
        return
      case 'send me files': {
        const out = new MessageChannel()
        const back = new MessageChannel()
        out.port1.postMessage(new TextEncoder().encode('a pipe of the server'))
        out.port1.postMessage(null)
        void drain(back.port1).then((said) => {
          seen.push(`server read: ${said}`)
          server.send(connection, 'done')
        })
        server.send(connection, 'files', [
          { kind: 'memory', bytes: new TextEncoder().encode('a keymap') },
          { kind: 'pipe', end: 'read', port: out.port2 },
          { kind: 'pipe', end: 'write', port: back.port2 }
        ])
        return
      }
      case 'drawn':
        if (file?.kind !== 'memory') break
        gone = file.file
        seen.push(`drawn: ${server.read(gone, 0, 14)}`)
        took(data, server)
        break
      case 'look again':
        seen.push(`kept: ${server.read(gone, 0, 14)}`)
        took(data, server)
        break
      case 'after the child':
        seen.push(`from the child: ${server.read(gone, 0, 16)}`)
        took(data, server)
        break
      case 'let go':
        server.post({ type: 'release', file: gone })
        took(data, server)
        break
      case 'written only': {
        if (file?.kind !== 'memory') break
        const number = file.file
        seen.push(`written only: size ${file.size}, views ${file.views.length}`)
        void server.ask(number, 70_000, 4096).then((bytes) => {
          seen.push(`asked: ${new TextDecoder().decode(bytes)}`)
          server.post({ type: 'release', file: number })
          return server.ask(number, 0, 16)
        }).then((bytes) => {
          seen.push(`after release: ${bytes.length} bytes`)
          took(data, server)
          server.send(connection, 'seen')
        })
        return
      }
      case 'ask too much':
        if (file?.kind === 'memory') server.post({ type: 'read', file: file.file, offset: 0, length: 2 ** 30 })
        return
      case 'keep':
        took(data, server)
        return
      case 'one':
        if (file?.kind === 'memory' && file.size === 4) ones++
        took(data, server)
        server.post({ type: 'release', file: file?.file ?? 0 })
        return
      case 'counted?':
        took(data, server)
        server.send(connection, String(ones))
        return
      default:
        // The blocks of a server that takes nothing.
        return
    }
    server.send(connection, 'seen')
  }
  return { server: pageServer(answer), seen }
}
