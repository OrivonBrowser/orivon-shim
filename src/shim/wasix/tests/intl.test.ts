// The engine's Intl as a program reaches it (guest/local/intl.ts), run by a real program (fixtures/intl.c). What Intl
// itself answers is asked of this process's own, which is the same engine; which operations there are, how a text and an
// error come back, and what a bad handle or pointer gets are the host's.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

async function lines (part: string): Promise<string> {
  const { stdout, stderr, code } = await runProgram(fixture('intl'), { guestSource, args: ['intl.wasm', part] })
  expect({ stderr, code }).toEqual({ stderr: '', code: 0 })
  return stdout
}

function thrown (fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return JSON.stringify([(error as Error).name, (error as Error).message])
  }
  throw new Error('it did not throw')
}

describe("the engine's Intl, asked by a program", () => {
  // 1 of the 63 is `intl` (kernel/calls/linux-own.ts).
  it('says that it is there, opens a Collator, compares and closes', async () => {
    const resolved = JSON.stringify(new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).resolvedOptions())
    expect(await lines('services')).toBe(`functions: 255
handles: 1 2
a B: 0, 10 9: 0, a A: 0, A a: 2
numeric 10 9: 2, a A: 1, empty: 1
resolved: ${resolved}
supported: ["de-AT"]
canonical: en-Latn-US
close: 0, again: 1
closed: 1, taken again: 1
`)
  })

  it("gives the engine's own words for an error, and an errno for what is not there", async () => {
    expect(await lines('errors')).toBe(`tag: EINVAL ${thrown(() => Intl.getCanonicalLocales('a_b'))}
option: 1 ${thrown(() => new Intl.Collator([], { usage: 'x' as 'sort' }))}
not JSON: 1
kinds: 1 1 1
operations: ENOSYS ENOSYS ENOSYS 
handles: EBADF EBADF EBADF 
odd address: 1
outside: 1 1
answer outside: 1
`)
  })

  it('takes half of a surrogate pair, a long text, and memory that has grown', async () => {
    const order = (a: string, b: string): number => Math.sign(new Intl.Collator().compare(a, b)) + 1
    // The two long texts differ in their last character alone.
    const last = String.fromCharCode('a'.charCodeAt(0) + 99_999 % 26)
    expect(await lines('texts')).toBe(`halves: 1 ${order('\ud83d', '\ud83e')}
too long: 10 10 dT
long: 1 ${order(last, '{')}
grown: 0
`)
  })

  it('keeps what a thread opened to that thread', async () => {
    expect(await lines('threads')).toBe(`main: 1, 0
thread, before: 1
thread: 1, 2
main, after: 0
`)
  })

  it('uses the handle of a closed object again', async () => {
    expect(await lines('many')).toBe('highest: 1\n')
  })
})
