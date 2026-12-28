// A new file at the root of the app's files, written with a synchronous call under any spelling of the root's folder:
// the root is always there, and a browser that will not stat it is not asked.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAP, openPage, type Page } from './support/page-sync-agent.js'

let root: string
let page: Page | undefined

beforeAll(async () => { await import('../fs.js'); vi.resetModules() }, 240_000)

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-root-sync-'))
  vi.resetModules()
})

afterEach(async () => {
  await page?.close()
  page = undefined
  node.rmSync(root, { recursive: true, force: true })
})

async function load (): Promise<typeof import('../fs.js')> {
  page = openPage(root, { refusesRoot: true })
  return await import('../fs.js')
}

describe('a new file in the root, in a browser that will not stat the root', () => {
  it.each(['plain', './dot', 'folder/../up'])('is made by openSync, writeFileSync and appendFileSync as %s', async (path) => {
    const fs = await load()
    fs.closeSync(fs.openSync(path, 'w'))
    fs.appendFileSync(`${path}.log`, 'line')
    fs.writeFileSync(`${path}.txt`, 'text')
    expect(node.readFileSync(join(root, `${path}.log`.replace('folder/../', '')), 'utf8')).toBe('line')
  })

  it('takes a file over 2 MiB, written through the page', async () => {
    const fs = await load()
    fs.writeFileSync('./big', Buffer.alloc(CAP + 1, 1))
    expect(node.statSync(join(root, 'big')).size).toBe(CAP + 1)
  })

  it('still needs a folder that is not the root to be there', async () => {
    const fs = await load()
    expect(() => fs.openSync('./missing/file', 'w')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  })
})
