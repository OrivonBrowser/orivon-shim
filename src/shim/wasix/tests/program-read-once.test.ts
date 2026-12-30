// A program that is started again and again is read and hashed once: the file of a large one takes a second of each start,
// and each process that runs it would hold its bytes.

import { readFileSync, utimesSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { countFs } from './support/count-fs.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
const shell = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))

let disk: RealDiskFs | undefined
afterEach(async () => { await disk?.cleanup() })

describe('a program in a file', () => {
  it('is read once however often it is started, and again once it was written', async () => {
    disk = await createRealDiskFs()
    const file = join(disk.root, 'prog')
    await writeFile(file, shell)
    utimesSync(file, new Date(), new Date(Date.now() - 60_000))
    const calls = countFs()
    const script = `/prog -c 'echo 1'; /prog -c 'echo 2'; /prog -c 'echo 3' & wait; echo "opened $$"; printf '#!/bin/sh\\necho script\\n' > /prog; /prog; printf '#!/bin/sh\\necho second\\n' > /prog; /prog`
    let opened = -1
    let text = ''
    const result = await runProgram(shell, {
      guestSource,
      dir: disk.root,
      path: '/bin/sh',
      over: calls.over,
      args: ['sh', '-c', script],
      env: ['PATH=/bin'],
      stdout: (data) => {
        text += new TextDecoder().decode(data)
        if (opened === -1 && text.includes('opened')) opened = calls.paths.filter((each) => /^(open|readFile) prog\b/.test(each)).length
      }
    })
    expect(result.code).toBe(0)
    expect(text.replace(/opened \d+/, 'opened')).toBe('1\n2\n3\nopened\nscript\nsecond\n')
    expect(opened).toBe(1)
  })
})
