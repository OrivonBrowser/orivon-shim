// Random programs that look at names while they make, move and take away others beside them are told what Linux tells them (fixtures/names-model.c).
//   NAMES_MODEL=<the fixture built by Linux's own compiler> [NAMES_SEEDS=1,2,3 or 1-400] [NAMES_SLOW=<ms>] [NAMES_TICK=<ms>] npx vitest run <this file>
// compares any seeds with this computer's Linux, and prints the sums to be kept below. With ORIVON_WRITE_NAMES_LINES=1 it writes fixtures/names-model.lines.json too.

import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildGuest } from './support/guest-bundle.mjs'
import { difference, here, lineSums, type Model, onLinux, unlike } from './support/names-model.js'

const TURNS = 60
/** SHA-256 of the two logs one after the other, by seed, as Linux writes them: of a program and its child, and of two programs. */
const LINUX: Readonly<Record<string, readonly [string, string]>> = {
  2: ['e449104d2b8603649a2d2cdac6f91447ab7eb90e4d86775cb5ad526f13bda8ca', '03a76291490de2ba4ba85726be1278a93b37feaf31fca7d07bdefbc4384b05ae'],
  9: ['10afd5702309c4012911ada1bf3270d14ea554d03136b6425651de002b93c2d3', '5df6eb84fa5a82cea929673e74d48b65f22a6eabbc3e225d3cce4100c6116a84'],
  27: ['15887fc8dadfdc2fc2bdbb7ad39d8283697f45a5f9ff852dfe545256b8d93727', '73446822cc50f57e039ef9b209ebacf2916a3ec267140085629a639d406e03bc'],
  159: ['cdb3c017633dd7e77bb25f7e2ffce84b4c24c7940b84f975c2de7acd210426c5', '7440d4aa1aabfe6d4efbd65647f32e76f7b7fc86b58fa0fe2a44b5eefb0f7807']
}
const seeds = process.env['NAMES_SEEDS']?.split(',').flatMap((each) => { const [from, to = from] = each.split('-'); return Array.from({ length: Number(to) - Number(from) + 1 }, (_, n) => String(Number(from) + n)) }) ?? Object.keys(LINUX)
const native = process.env['NAMES_MODEL']
/** A byte for each line of the same logs (`lineSums`): where the sums differ on a computer that has no Linux beside it, the first line that does is found by them. */
const LINES_FILE = new URL('./fixtures/names-model.lines.json', import.meta.url)
const lines = JSON.parse(readFileSync(LINES_FILE, 'utf8')) as Record<string, [string, string]>
const digest = (text: string): string => createHash('sha256').update(text, 'latin1').digest('hex')

describe('a program that looks at names while it makes, moves and takes away others beside them', () => {
  let guestSource = ''
  beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)
  afterEach(() => { vi.unstubAllGlobals() })

  const compare = async (model: Model, lie: 'one by one' | 'in shared memory'): Promise<void> => {
    const linux = native === undefined ? undefined : await onLinux(native, model)
    const { log, results, asked, looks } = await here(model, { lie, guestSource })
    for (const result of results) expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' })
    if (linux !== undefined) {
      const { here: ours, linux: theirs } = difference(log, linux)
      expect(ours).toEqual(theirs)
      if (process.env['NAMES_LOG'] !== undefined) appendFileSync(process.env['NAMES_LOG'], `    ${model.seed}: '${digest(linux)}', // ${lie}: ${String(asked)} of ${String(looks)} looks asked the kernel\n`)
    }
    const which = model.ways === undefined ? 0 : 1
    if (linux !== undefined && model.seed in LINUX && process.env['ORIVON_WRITE_NAMES_LINES'] !== undefined) {
      (lines[model.seed] ??= ['', ''])[which] = lineSums(linux)
      writeFileSync(LINES_FILE, `${JSON.stringify(lines, undefined, 1)}\n`)
    }
    if (digest(log) !== LINUX[model.seed]?.[which] && lines[model.seed] !== undefined) expect(unlike(log, (lines[model.seed] as [string, string])[which])).toEqual([])
    expect(digest(log)).toBe(LINUX[model.seed]?.[which] ?? digest(linux ?? ''))
    // Else no thread answered anything by itself, and the run says nothing of it.
    if (lie === 'in shared memory') expect(asked).toBeLessThan(looks * 0.95)
  }

  it.each(seeds.flatMap((seed) => [[seed, 'one by one'], [seed, 'in shared memory']] as const))('is told what Linux tells it: seed %s, the files %s', async (seed, lie) => {
    await compare({ seed, turns: TURNS }, lie)
  }, 60_000)

  // Two programs of the site, each with a kernel of its own, that know of each other by files alone.
  describe.each([['at once', 0], ['late', 40], ['never', Infinity]] as const)('and another program does the same, whose changes are told %s', (_when, late) => {
    it.each(seeds)('seed %s', async (seed) => {
      const Channel = globalThis.BroadcastChannel
      if (late !== 0) {
        vi.stubGlobal('BroadcastChannel', class extends Channel {
          override set onmessage (listener: typeof Channel.prototype.onmessage) { super.onmessage = (event: MessageEvent) => { if (late !== Infinity) setTimeout(() => { listener?.call(this, event) }, late) } }
        })
      }
      // Who takes a lock is told of nothing by it where nobody was heard of: the last ways are by locks.
      await compare({ seed, turns: TURNS, ways: late === Infinity ? 8 : 12 }, 'in shared memory')
    }, 120_000)
  })
})
