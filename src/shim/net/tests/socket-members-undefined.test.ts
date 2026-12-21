// The `net.connect` row of support.json says which members of a `net.Socket` read `undefined`. A shim `Socket` is held to
// Node's own here: every public member a Node `Socket` has with a value, it has with a value of the same kind, but
// `destroySoon` and `server` (a client socket's is `null` there). The stream members Node 24 added (`map`, `toArray`,
// `closed`, `writableEnded`) are on it, which socket-stream-members.test.ts proves, so the row does not name them.

import { readFileSync } from 'node:fs'
import { Socket as RealSocket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { Socket } from '../net.js'

interface Table { modules: Array<{ name: string, rows: Array<{ members: string[], note: string }> }> }

/** Every name `target` has or inherits but Object's own, leaving out the ones that start with an underscore and the symbols. */
function publicNames (target: object): string[] {
  const names = new Set<string>()
  for (let proto: object | null = target; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const key of Reflect.ownKeys(proto)) if (typeof key === 'string' && !key.startsWith('_') && key !== 'constructor') names.add(key)
  }
  return [...names].sort()
}

describe('a net.Socket\'s members that read undefined', () => {
  const shim = new Socket() as unknown as Record<string, unknown>
  const real = new RealSocket() as unknown as Record<string, unknown>

  afterAll(() => {
    // A socket that never connected holds nothing open, and is destroyed so that no handle is left.
    ;(shim as unknown as Socket).destroy()
    ;(real as unknown as RealSocket).destroy()
  })

  it('are those Node\'s socket has with a value, besides `bufferSize`, which Node\'s reads only once connected', () => {
    const lacking = publicNames(real).filter((name) => real[name] !== undefined && typeof shim[name] !== typeof real[name])
    expect(lacking).toEqual(['destroySoon', 'server'])
  })

  it('are the ones the net.connect row of support.json names, and no stream member', () => {
    const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as Table
    const row = table.modules.find((module) => module.name === 'net')?.rows.find((candidate) => candidate.members.includes('connect'))
    expect(row?.note).toContain('`bufferSize`, `destroySoon` and `server` read `undefined`')
    for (const name of ['map', 'toArray', 'closed', 'writableEnded']) expect(row?.note).not.toMatch(new RegExp(`\`${name}\`[^.]*\`undefined\``))
  })
})
