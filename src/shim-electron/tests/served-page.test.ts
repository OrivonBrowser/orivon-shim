// The document a `protocol` handler serves: what loading it answers, beside what Electron 44 answered when recorded
// (`facts/served-documents.cjs`). Putting it in a frame needs a browser's navigation and policy, and is measured in one.

import { describe, expect, it } from 'vitest'
import { createProtocol, schemeTable } from '../protocol.js'
import { Window } from 'happy-dom'
import { createServedPages, type PostedForm } from '../served-page.js'
import { createContentsEvents } from '../web-contents-events.js'
import { EventEmitter } from '../emitter.js'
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

describe('a navigation of the served page', () => {
  it.each([['before the page was shown', true], ['once it had been', false]])('stays where will-navigate, listened to %s, prevents it', async (_name, first) => {
    const later = { ...env, task: (run: () => void) => { setTimeout(run) } }
    const page = await createServedPages(later, () => {}).load('app://-/', table(() => new Response('', { headers: { 'content-type': 'text/html' } })))
    const navigation = new EventTarget()
    const contents = new EventEmitter()
    const events = createContentsEvents({
      contents, seat: { realm: () => ({ navigation, document: {} }) }, url: () => '', frame: () => ({ processId: 1, routingId: 1 }), starting: () => false, quiet: () => false, audible: () => false, report: () => {}
    } as unknown as Parameters<typeof createContentsEvents>[0])
    const gone: string[] = []
    const listen = (): void => { contents.on('will-navigate', (event: unknown) => { (event as Event).preventDefault() }); events.sync() }
    if (first) listen()
    page.watch({ contentWindow: { navigation } } as unknown as HTMLIFrameElement, (address) => { gone.push(address) })
    if (!first) listen()
    navigation.dispatchEvent(Object.assign(new Event('navigate', { cancelable: true }), {
      destination: { url: 'https://site.test/next', sameDocument: false }, hashChange: false, downloadRequest: null, navigationType: 'push'
    }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(gone).toEqual([])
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

/** The text the tab writes into the frame for the document `handler` serves at `app://-/`. */
async function written (handler: (request: Request) => Response): Promise<string> {
  const page = await createServedPages(env, () => {}).load('app://-/', table(handler))
  let text = ''
  const view = { document: { open: () => {}, write: (given: string) => { text += given }, close: () => {} }, history: { replaceState: () => {} }, addEventListener: () => {} }
  await page.write({ contentWindow: view } as unknown as HTMLIFrameElement)
  return text
}

describe('a style sheet a served page links', () => {
  it('stays in its `<style>`, whatever its text says', async () => {
    const css = 'a { content: "</style><p id=out></p>" } /* </STYLE > */'
    const text = await written((request) => request.url.endsWith('.css')
      ? new Response(css, { headers: { 'content-type': 'text/css' } })
      : new Response('<link rel="stylesheet" href="theme.css">', { headers: { 'content-type': 'text/html' } }))
    const parsed = new (new Window().DOMParser)().parseFromString(text, 'text/html')
    expect([parsed.getElementById('out'), text.match(/<\/style/gi)?.length]).toEqual([null, 1])
    expect(parsed.querySelector('style')!.textContent).toBe(css.replaceAll(/<\/(style)/gi, '<\\/$1'))
  })
})

describe('the policy a handler\'s answer comes with', () => {
  const answered = (policy: string) => (): Response => new Response('<p>x</p>', { headers: { 'content-type': 'text/html', 'content-security-policy': policy } })

  it('keeps a document apart where it sandboxes without `allow-same-origin`, and goes with it there', async () => {
    const page = await createServedPages(env, () => {}).load('app://-/', table(answered('sandbox allow-scripts')))
    expect(page.apart).toMatchObject({ policy: 'sandbox allow-scripts', scripts: true })
    expect((await createServedPages(env, () => {}).load('app://-/', table(answered('sandbox')))).apart).toMatchObject({ scripts: false })
    expect((await createServedPages(env, () => {}).load('app://-/', table(answered('default-src \'self\'; sandbox allow-same-origin')))).apart).toBeUndefined()
  })
})
