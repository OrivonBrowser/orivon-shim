// The document a `protocol` handler serves: what loading it answers, beside what Electron 44 answered when recorded
// (`facts/served-documents.cjs`). Putting it in a frame needs a browser's navigation and policy, and is measured in one.

import { describe, expect, it } from 'vitest'
import { createProtocol, schemeTable } from '../protocol.js'
import { Window } from 'happy-dom'
import { createServedPages, type PostedForm } from '../served-page.js'
import type { RuntimeEnv } from '../seams.js'
import FACTS from '../../../scripts/data/electron-facts.json' with { type: 'json' }

const recorded = FACTS.facts['served-documents']

/** A tab of `site.test`. */
const env = {
  global: { location: { href: 'https://site.test/shell.html' }, DOMParser: new Window().DOMParser },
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

describe('a form the served page posts', () => {
  const HTML = { headers: { 'content-type': 'text/html' } }

  /** What the page asks for when `source` sends `fields` to `/posted`, and whether its frame was kept from doing it. */
  async function submit (fields: FormData | null, source: object | undefined): Promise<{ address: string, posted: PostedForm | undefined, kept: boolean }> {
    const page = await createServedPages(env, () => {}).load('app://-/form', table(() => new Response('<form></form>', HTML)))
    const navigation = new EventTarget()
    const gone = new Promise<{ address: string, posted: PostedForm | undefined }>((resolve) => {
      page.watch({ contentWindow: { navigation } } as unknown as HTMLIFrameElement, (address, posted) => { resolve({ address, posted }) })
    })
    const event = Object.assign(new Event('navigate', { cancelable: true }), {
      destination: { url: 'https://site.test/posted?a=1', sameDocument: false }, hashChange: false, downloadRequest: null, formData: fields, sourceElement: source
    })
    navigation.dispatchEvent(event)
    return { ...await gone, kept: event.defaultPrevented }
  }

  /** What the handler of the scheme is asked with when the tab loads what `submit` answered. */
  async function handled (address: string, posted: PostedForm | undefined): Promise<{ method: string, url: string, type: string, body: string }> {
    let said: { method: string, url: string, type: string, body: string } | undefined
    const protocol = createProtocol()
    protocol.handle('app', async (request: Request) => {
      said = { method: request.method, url: request.url, type: request.headers.get('content-type') ?? '', body: await request.text() }
      return new Response('done', HTML)
    })
    await createServedPages(env, () => {}).load(address, schemeTable(protocol) as NonNullable<ReturnType<typeof schemeTable>>, posted)
    return said as NonNullable<typeof said>
  }

  const fields = (): FormData => {
    const data = new FormData()
    data.append('one', '1 & 2')
    data.append('file', new File(['bytes'], 'a.txt'))
    return data
  }

  it.each([
    ['its own encoding', { enctype: 'application/x-www-form-urlencoded' }, /^application\/x-www-form-urlencoded/, /^one=1\+%26\+2&file=a\.txt$/],
    ['multipart, with the file\'s bytes', { enctype: 'multipart/form-data' }, /^multipart\/form-data; boundary=/, /name="one"\r\n\r\n1 & 2\r\n[^]*filename="a\.txt"[^]*bytes/],
    ['plain text', { enctype: 'text/plain' }, /^text\/plain/, /^one=1 & 2\r\nfile=a\.txt\r\n$/],
    ['the encoding of the button pressed', { formEnctype: 'multipart/form-data', form: { enctype: 'text/plain' } }, /^multipart/, /bytes/],
    ['the form\'s, of a button that names none', { formEnctype: '', form: { enctype: 'text/plain' } }, /^text\/plain/, /^one=/],
    ['the default, where the browser does not say what sent it', undefined, /^application\/x-www-form-urlencoded/, /^one=/]
  ])('reaches the handler with its fields: %s', async (_name, source, type, body) => {
    const { address, posted, kept } = await submit(fields(), source)
    expect(kept).toBe(true)
    expect(await handled(address, posted)).toEqual({ method: 'POST', url: 'app://-/posted?a=1', type: expect.stringMatching(type), body: expect.stringMatching(body) })
  })

  it('is a GET where nothing is posted', async () => {
    const { address, posted } = await submit(null, undefined)
    expect(await handled(address, posted)).toEqual({ method: 'GET', url: 'app://-/posted?a=1', type: '', body: '' })
  })
})
