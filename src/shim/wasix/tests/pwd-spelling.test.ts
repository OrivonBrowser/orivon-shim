// `/` and `/orivon/app` are one folder with two names: the one a program went to is the one its children say they are in.

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { withOwnPwd } from '../kernel/pwd.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
const shell = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))
const run = async (script: string, cwd: string): Promise<string> =>
  (await runProgram(shell, { guestSource, path: '/bin/sh', args: ['sh', '-c', script], env: ['PATH=/bin', 'PWD=/orivon/app'], cwd })).stdout

describe('the working folder of a child, with the page\'s $PWD', () => {
  it('is the one its parent went to, by the name it went by', async () => {
    // The $PWD a shell exports is its own; one that is handed on as it was is what a program written in C does.
    const child = 'PWD=/orivon/app /bin/sh -c pwd'
    const script = `mkdir -p sub; /bin/sh -c pwd; cd /; ${child}; /bin/pwd; readlink /proc/self/cwd; cd /orivon/app; PWD=/ /bin/sh -c pwd; cd /sub; PWD=/orivon/app/sub /bin/sh -c pwd; cd /orivon/app/sub; /bin/pwd; cd ..; /bin/pwd`
    expect(await run(script, '/orivon/app')).toBe('/orivon/app\n/\n/\n/\n/orivon/app\n/sub\n/orivon/app/sub\n/orivon/app\n')
    expect(await run('pwd; /bin/pwd', '/')).toBe('/\n/\n')
  })
})

describe('$PWD of a program that starts', () => {
  it('changes only where it names the working folder by its other name', () => {
    expect(withOwnPwd(['A=1', 'PWD=/orivon/app/x', 'B=2'], '/x')).toEqual(['A=1', 'PWD=/x', 'B=2'])
    for (const [pwd, cwd] of [['/orivon/app', '/tmp'], ['/link', '/real'], ['/orivon/apple', '/le'], ['relative', '/']]) {
      const env = [`PWD=${pwd!}`]
      expect(withOwnPwd(env, cwd!)).toBe(env)
    }
    const none = ['OLDPWD=/orivon/app']
    expect(withOwnPwd(none, '/')).toBe(none)
  })
})
