// The `stty` this package carries, in a terminal of the host: what it prints and what it makes of the terminal are what
// GNU stty and a terminal of Linux do with the same lines (fixtures/stty.sh).

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const text = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

describe('stty', () => {
  it('answers as GNU stty does in a terminal of Linux', async () => {
    const shell = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))
    let written = ''
    // Its output goes through `cat`, as where it was recorded, so that no line of it is changed by the modes it sets.
    const result = await runProgram(shell, {
      guestSource,
      args: ['sh', '-c', `{ ${text('./fixtures/stty.sh')} } | cat > /out; stty sane; cat /out`],
      env: ['PATH=/usr/bin:/bin'],
      terminal: { columns: 0, rows: 0 },
      stdin: new InputQueue(),
      stdout: (data) => { written += new TextDecoder().decode(data) }
    })
    expect(written.replaceAll('\r\n', '\n')).toBe(text('./fixtures/stty.expected.txt'))
    expect(result.code).toBe(0)
  }, 60_000)
})
