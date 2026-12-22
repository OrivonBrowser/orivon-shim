// `access` with R_OK, W_OK and X_OK against the mode kept for a file, beside Node running the same lines.

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
let disk: RealDiskFs | undefined
let beside: string | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  if (beside !== undefined) node.rmSync(beside, { recursive: true, force: true })
  beside = undefined
})

const MODES = [0o644, 0o755, 0o700, 0o400, 0o200, 0o055]
const ASKED = [0, 1, 2, 4, 6, 7]

async function answers (fs: typeof node.promises, at: (name: string) => string): Promise<string[]> {
  const out: string[] = []
  const say = async (label: string, run: () => Promise<void>): Promise<void> => {
    out.push(`${label} ${await run().then(() => 'ok', (error: { code: string }) => error.code)}`)
  }
  await fs.mkdir(at('folder'))
  await fs.writeFile(at('file'), 'x')
  for (const asked of ASKED) await say(`folder ${String(asked)}`, async () => { await fs.access(at('folder'), asked) })
  for (const mode of MODES) {
    await fs.chmod(at('file'), mode)
    for (const asked of ASKED) await say(`${mode.toString(8)} ${String(asked)}`, async () => { await fs.access(at('file'), asked) })
  }
  await say('missing', async () => { await fs.access(at('none'), 1) })
  return out
}

describe('access, by the kept mode', () => {
  // Node's own answers differ for root, who is allowed every read and write, and on Windows, which keeps no mode but read-only.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('answers as Node does for the owner of the file', async () => {
    disk = await createRealDiskFs()
    ;(globalThis as GlobalWithOrivon).orivon = disk.orivon as unknown as Orivon
    const fs = (await import('../fs.js')).promises as unknown as typeof node.promises
    beside = node.mkdtempSync(join(tmpdir(), 'orivon-access-node-'))
    const folder = beside
    expect(await answers(fs, (name) => name)).toEqual(await answers(node.promises, (name) => join(folder, name)))
  })
})
