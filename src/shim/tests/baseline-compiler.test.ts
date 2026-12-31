// The tests run without V8's baseline compiler (`execArgv` in vitest.config.ts): in Node 24 before 24.22 its frame prologue saves a
// register that nothing filled, and the garbage collector takes what is there for a pointer, which ends a worker of the tests now
// and then.

import { runInThisContext } from 'node:vm'
import { setFlagsFromString } from 'node:v8'
import { expect, it } from 'vitest'

it('no function of a test reaches the baseline compiler, however warm it is', () => {
  setFlagsFromString('--allow-natives-syntax')
  try {
    // 300 functions, called until each has been in every tier: a compiler that is on takes all of them.
    const reached = runInThisContext(`(() => {
      const functions = Array.from({ length: 300 }, (_, i) => (0, eval)('(function (o) { let s = ' + i + '; for (let k = 0; k < 30; k++) { s += o.a; s ^= k } return s })'))
      const seen = new Set()
      for (let round = 0; round < 400; round++) for (const f of functions) { f({ a: round }); if (%ActiveTierIsSparkplug(f)) seen.add(f) }
      return seen.size
    })()`) as number
    expect(reached).toBe(0)
  } finally {
    setFlagsFromString('--no-allow-natives-syntax')
  }
})
