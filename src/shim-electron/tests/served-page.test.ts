// The document a `protocol` handler serves: what loading it answers, beside what Electron 44 answered when recorded
// (`facts/served-documents.cjs`). Putting it in a frame needs a browser's navigation and policy, and is measured in one.

import { describe, expect, it } from 'vitest'
import { createProtocol, schemeTable } from '../protocol.js'
import { createServedPages } from '../served-page.js'
import type { RuntimeEnv } from '../seams.js'
import FACTS from '../../../scripts/data/electron-facts.json' with { type: 'json' }

const recorded = FACTS.facts['served-documents']

/** A tab of `site.test`, which has no DOM parser of its own: the test's is used. */
const env = {
  global: { location: { href: 'https://site.test/shell.html' }, DOMParser: globalThis.DOMParser ?? class { parseFromString (): never { throw new Error('unparsed') } } },
  config: null,
  orivon: {},
  task: (run: () => void) => { run() },
  report: () => {}
} as unknown as RuntimeEnv

function table (handler: (request: Request) => Response): NonNullable<ReturnType<typeof schemeTable>> {
  const protocol = createProtocol()
  protocol.handle('app', handler)
  return schemeTable(protocol) as NonNullable<ReturnType<typeof schemeTable>>
}

const failure = async (handler: (request: Request) => Response): Promise<{ message: string, errno: number }> => {
  try {
    await createServedPages(env, () => {}).load('app://-/throws', table(handler))
  } catch (error) {
    const { message, errno } = error as { message: string, errno: number }
    return { message, errno }
  }
  throw new Error('loaded')
}

describe('a document a handler serves', () => {
  it('fails as Electron\'s loadURL does when the handler throws, or answers an error', async () => {
    expect(await failure(() => { throw new Error('nothing here') })).toEqual({ message: recorded.throws.rejected, errno: -9 })
    expect((await failure(() => Response.error())).errno).toBe(-2)
  })
})
