// A program that is started again and again is read and digested once, and what is at its path now is always what runs.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, expect, it } from 'vitest'
import { countFs } from './support/count-fs.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const dash = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))

it('a program is read once for as long as one of its processes runs, and again once it was written', async () => {
  const counted = countFs()
  // A program that runs is not written over, as on Linux: another file takes its name.
  // The first waits while the others start, so that one of the family holds the program. A file written within the last seconds is read each time.
  const script = `sleep 3
./again -c 'while [ ! -e done ]; do sleep 0.1; done' &
sleep 0.5; echo reads-from-here
./again -c 'echo one'; ./again -c 'echo two'; ./again -c 'echo three'
echo reads-to-here
cat other > again; rm again; cat other > again; chmod +x again; ./again x
cat dash > again; ./again -c 'echo dash again'
echo > done; wait`
  const marks: number[] = []
  let said = ''
  let refused = ''
  await runProgram(dash, {
    guestSource,
    args: ['sh', '-c', script],
    files: { again: dash, dash, other: fixture('linux-exe-link') },
    over: counted.over,
    stderr: (data) => { refused += new TextDecoder().decode(data) },
    stdout: (data) => {
      const text = new TextDecoder().decode(data)
      said += text
      if (text.includes('reads-')) marks.push(counted.paths.filter((each) => /^open\S* again( |$)/.test(each)).length)
    }
  })
  expect(said).toBe('reads-from-here\none\ntwo\nthree\nreads-to-here\nexe: file\nname: file\ndash again\n')
  expect(refused).toContain('again')
  expect(marks).toEqual([1, 1])
}, 60_000)
