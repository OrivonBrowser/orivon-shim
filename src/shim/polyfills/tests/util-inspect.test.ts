// `util.inspect` against Node 24.11.1: every value of the corpus, asked with every option set, must print exactly as
// `node:util` prints it. What differs is what a script cannot ask the engine (a Promise's state, a Proxy, the entries of an
// iterator or a weak collection), held apart in the last section.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util-inspect.js'
import { ALL, OPTIONS, type Case } from './util-inspect-cases.js'
import { asLinuxHost } from '../../tests/support/linux-host.js'

/** What an engine answers for a value: its text, or the name and message of what it threw. */
function answer (run: () => string): string {
  try { return run() } catch (error) { return `threw ${String((error as Error).name)}: ${String((error as Error).message)}` }
}

/** The cases whose text differs, with both texts, so a failure shows what to fix. */
function differences (cases: readonly Case[], options: nodeUtil.InspectOptions): string[] {
  const found: string[] = []
  for (const { name, make } of cases) {
    const value = make()
    const mine = answer(() => inspect(value, options))
    const theirs = answer(() => nodeUtil.inspect(value, options))
    if (mine !== theirs) found.push(`${name}\n  shim: ${JSON.stringify(mine)}\n  node: ${JSON.stringify(theirs)}`)
  }
  return found
}

describe('inspect prints the corpus as Node does', () => {
  it.each(OPTIONS)('with %s', (_name, options) => {
    expect(asLinuxHost(() => differences(ALL, options))).toEqual([])
  })
})
