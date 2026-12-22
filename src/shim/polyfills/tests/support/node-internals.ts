// Asks Node's own internals a question: a child `node --expose-internals` runs `body` with `input` (JSON) as `input` and
// prints what `body` returns as JSON. The internals are what the shim's ports are held to where Node's public API does
// not reach them (`internal/readline/utils`, `internal/util/inspect`'s `getStringWidth`).

import { execFileSync } from 'node:child_process'

/** True where the machine's Node is the one the ports were measured against and lets a child read its internals. */
export const NODE_INTERNALS_AVAILABLE = process.versions.node === '24.11.1'

export function askNodeInternals<T> (body: string, input: unknown): T {
  const script = `
    const input = JSON.parse(require('fs').readFileSync(0, 'utf8'))
    const answer = (() => { ${body} })()
    process.stdout.write(JSON.stringify(answer))
  `
  const output = execFileSync(process.execPath, ['--expose-internals', '--no-warnings', '-e', script], {
    input: JSON.stringify(input),
    maxBuffer: 256 * 1024 * 1024
  })
  return JSON.parse(output.toString('utf8')) as T
}
