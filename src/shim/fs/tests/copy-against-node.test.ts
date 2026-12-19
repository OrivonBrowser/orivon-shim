// `fs.cp`, `fs.cpSync` and `fs.copyFile`, each scenario of support/copy-scenarios.ts run by Node's own `fs` in a folder of
// its own and by the shim over a real folder, and the two held to the same answer: how the call ended (the error's code,
// errno, syscall, paths and words) and what the folder held afterwards (every file, folder and link, with its text and
// target). A scenario the shim answers differently is named in DIFFERENT with what it answers instead. The shim answers as
// Node on Linux, and Node on another host answers as its system does (its paths, errno numbers, clone modes and links), so
// the comparison runs on a Linux host.

import { describe, expect, it, vi } from 'vitest'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { COPY_FILE_CASES, outcomeOf, SCENARIOS, type Outcome } from './support/copy-scenarios.js'
import { createNodeRealm } from './support/copy-node-realm.js'
import { createShimRealm } from './support/copy-shim-realm.js'

/** A time within ten minutes of now is written `now`: a file that was just made has the time of the moment it was made. */
const masked = (line: string): string => line.replace(/mtime=(\d+)/, (found, seconds: string) => Math.abs(Number(seconds) - Date.now() / 1000) < 600 ? 'mtime=now' : found)

const flat = (outcome: Outcome): string[] => [`ended: ${outcome.ended}`, ...outcome.asked.map((line) => `asked: ${line}`), ...outcome.tree.map((line) => `tree: ${line}`)].map(masked)

/** What differs between two outcomes, as the lines only one of them has: Node's `node:` and the shim's `shim:`. */
function delta (node: Outcome, shim: Outcome): string[] {
  const [expected, actual] = [flat(node), flat(shim)]
  return [...expected.filter((line) => !actual.includes(line)).map((line) => `node: ${line}`), ...actual.filter((line) => !expected.includes(line)).map((line) => `shim: ${line}`)]
}

/** Scenarios whose answer differs from Node's, keyed `name [how]`, with the lines that differ. */
const DIFFERENT: Record<string, string[]> = {
  // Node 24.11.1's `cpSync` reads a link with `dereference` as a folder (it refuses a link to a file, "Recursive option not enabled")
  // and copies the links of a folder as links; the shim's `cpSync` follows links as `cp` does.
  'a link to a file, dereferenced [sync]': [
    'node: ended: code=ERR_FS_EISDIR | Recursive option not enabled, cannot copy a directory: <root>/w/links/rel.lnk/',
    'shim: ended: ok',
    'shim: tree: w/out.lnk file "the target"'
  ],
  'a link with an absolute target, dereferenced [sync]': [
    'node: ended: code=ERR_FS_EISDIR | Recursive option not enabled, cannot copy a directory: <root>/w/links/abs.lnk/',
    'shim: ended: ok',
    'shim: tree: w/out.lnk file "the target"'
  ],
  'a dangling link, dereferenced [sync]': [
    'node: ended: code=ERR_FS_EISDIR | Recursive option not enabled, cannot copy a directory: <root>/w/links/dangling.lnk/',
    'shim: ended: code=ENOENT errno=-2 syscall=stat path=<root>/w/links/dangling.lnk | ENOENT: no such file or directory, stat \'<root>/w/links/dangling.lnk\''
  ],
  'a folder of links, recursive and dereferenced [sync]': [
    'node: tree: w/out/abs.lnk link -> <root>/w/links/real.txt',
    'node: tree: w/out/dir.lnk link -> <root>/w/links/realdir',
    'node: tree: w/out/rel.lnk link -> <root>/w/links/real.txt',
    'shim: tree: w/out/abs.lnk file "the target"',
    'shim: tree: w/out/dir.lnk dir',
    'shim: tree: w/out/dir.lnk/in.txt file "inside"',
    'shim: tree: w/out/rel.lnk file "the target"'
  ],
  // Node's `cpSync` of a folder sets the times of a file it keeps (`force: false`); the shim leaves a kept file as it was.
  'a folder over a folder with its times, force false [sync]': [
    'node: tree: w/dst/top.txt file "kept" mtime=1500000000',
    'shim: tree: w/dst/top.txt file "kept" mtime=now'
  ]
}

async function both (scenario: Parameters<typeof outcomeOf>[1], run: (realm: Awaited<ReturnType<typeof createNodeRealm>>, asked: string[]) => Promise<void>, runShim: (realm: Awaited<ReturnType<typeof createShimRealm>>, asked: string[]) => Promise<void>): Promise<{ node: Outcome, shim: Outcome }> {
  vi.resetModules()
  const node = await createNodeRealm()
  const shim = await createShimRealm()
  try {
    return {
      node: await outcomeOf(node, scenario, async (asked) => { await run(node, asked) }),
      shim: await outcomeOf(shim, scenario, async (asked) => { await runShim(shim, asked) })
    }
  } finally {
    await node.cleanup()
    await shim.cleanup()
  }
}

describe.skipIf(!HOST_IS_LINUX)('fs.cp and fs.cpSync answer as Node does', () => {
  for (const scenario of SCENARIOS) {
    for (const how of ['promise', 'sync'] as const) {
      const key = `${scenario.name} [${how}]`
      it(key, async () => {
        const { node, shim } = await both(scenario, async (realm, asked) => { await scenario.run(realm, how, asked) }, async (realm, asked) => { await scenario.run(realm, how, asked) })
        expect(delta(node, shim)).toEqual(DIFFERENT[key] ?? [])
      })
    }
  }
})

describe.skipIf(!HOST_IS_LINUX)('fs.copyFile and fs.copyFileSync answer as Node does', () => {
  for (const scenario of COPY_FILE_CASES) {
    for (const how of ['promise', 'sync'] as const) {
      const key = `${scenario.name} [${how}]`
      it(key, async () => {
        const { node, shim } = await both(scenario, async (realm) => { await scenario.run(realm, how) }, async (realm) => { await scenario.run(realm, how) })
        expect(delta(node, shim)).toEqual(DIFFERENT[key] ?? [])
      })
    }
  }
})
