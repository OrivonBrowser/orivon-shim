// A working folder that was removed is none for the children started from it either. The expected text is what the same
// lines print with dash on Linux.

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
const shell = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))

describe('a child of a program whose folder was removed', () => {
  it('has no working folder until it goes to one', async () => {
    const script = 'mkdir /gone /new; cd /gone; rmdir /gone; dash -c "unset PWD; pwd -P" 2>&1; dash -c "cd /new; pwd -P; dash -c \'pwd -P\'" 2>&1'
    const { stdout } = await runProgram(shell, { guestSource, path: '/bin/sh', args: ['sh', '-c', script], env: ['PATH=/bin'] })
    expect(stdout.replaceAll(/^(sh|dash): 0:/gm, 'dash: 0:')).toBe(`dash: 0: getcwd() failed: No such file or directory
dash: 1: pwd: getcwd() failed: No such file or directory

dash: 0: getcwd() failed: No such file or directory
/new
/new
`)
  })
})
