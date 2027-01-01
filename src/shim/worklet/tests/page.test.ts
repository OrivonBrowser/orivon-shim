// The page's side of an audio worklet made from text, over a realm of the test's own: whose `blob:` is taken, and what the worklet
// is given. What a browser does with it is `scripts/tests/worklet-text-browser.test.ts`.
import { describe, expect, it } from 'vitest'
import { installWorkletText, type WorkletRealm } from '../page.js'
import { PROCESSOR, type TextAnswer, type TextOptions } from '../protocol.js'

interface Made { readonly added: string[], readonly nodes: TextOptions[], readonly revoked: string[], answer: TextAnswer }

/** A realm whose `addModule` notes its address and whose nodes answer `answer`. */
function realmOf (): { realm: WorkletRealm, made: Made, context: (state?: string) => BaseAudioContext } {
  const made: Made = { added: [], nodes: [], revoked: [], answer: { ran: true } }
  let count = 0
  class PageURL extends URL {
    static override createObjectURL (_source: unknown): string { count += 1; return `blob:page/${String(count)}` }
    static override revokeObjectURL (address: string): void { made.revoked.push(address) }
  }
  class FakeWorklet { async addModule (address: unknown): Promise<void> { made.added.push(String(address)) } }
  class FakeContext {
    readonly #worklet = new FakeWorklet()
    readonly state: string
    constructor (state: string) { this.state = state }
    get audioWorklet (): FakeWorklet { return this.#worklet }
  }
  class FakeNode {
    readonly port = { onmessage: undefined as ((event: { data: TextAnswer }) => void) | undefined, close: () => {} }
    constructor (_context: unknown, name: string, options: { processorOptions: TextOptions }) {
      expect(name).toBe(PROCESSOR)
      made.nodes.push(options.processorOptions)
      queueMicrotask(() => { this.port.onmessage?.({ data: made.answer }) })
    }
  }
  const realm = { URL: PageURL, Blob, DOMException, SyntaxError, BaseAudioContext: FakeContext, AudioWorkletNode: FakeNode, Worklet: FakeWorklet } as unknown as WorkletRealm
  return { realm, made, context: (state = 'running') => new FakeContext(state) as unknown as BaseAudioContext }
}
const FILE = 'https://site.example/orivon-worklet/run.js'

describe('addModule of a blob: the page made', () => {
  it('gives the worklet the file of the site, and the file the text', async () => {
    const { realm, made, context } = realmOf()
    installWorkletText(realm, FILE)
    const address = realm.URL.createObjectURL(new Blob(['registerProcessor()']))
    await context().audioWorklet.addModule(address)
    expect(made.added).toEqual([FILE])
    expect(made.nodes).toEqual([{ text: 'registerProcessor()', address }])
  })

  it('runs an address once in a worklet, and again in another', async () => {
    const { realm, made, context } = realmOf()
    installWorkletText(realm, FILE)
    const address = realm.URL.createObjectURL(new Blob(['x']))
    const one = context().audioWorklet
    await Promise.all([one.addModule(address), one.addModule(address)])
    await one.addModule(address)
    expect(made.nodes).toHaveLength(1)
    await context().audioWorklet.addModule(address)
    expect(made.nodes).toHaveLength(2)
  })

  it('rejects with the error of a text that is no script, and as a module that does not load for the rest', async () => {
    const { realm, made, context } = realmOf()
    installWorkletText(realm, FILE)
    made.answer = { ran: false, name: 'SyntaxError', message: 'Unexpected identifier' }
    await expect(context().audioWorklet.addModule(realm.URL.createObjectURL(new Blob(['a b'])))).rejects.toThrow(new SyntaxError('Unexpected identifier'))
    made.answer = { ran: false, name: 'EvalError', message: 'refused by the policy' }
    const error = await context().audioWorklet.addModule(realm.URL.createObjectURL(new Blob(['c']))).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(DOMException)
    expect(error).toMatchObject({ name: 'AbortError', message: 'The worklet module made from text did not run: EvalError: refused by the policy' })
  })
})

describe('left to the browser, which refuses a blob: by the policy', () => {
  it('is an address no createObjectURL of this page answered: one an extension made, or wrote into the document', async () => {
    const { realm, made, context } = realmOf()
    installWorkletText(realm, FILE)
    await context().audioWorklet.addModule('blob:page/99')
    expect(made.added).toEqual(['blob:page/99'])
    expect(made.nodes).toEqual([])
  })

  it('is one the page took back, one made before, a file of the site, and a closed context', async () => {
    const { realm, made, context } = realmOf()
    const before = realm.URL.createObjectURL(new Blob(['x']))
    installWorkletText(realm, FILE)
    const back = realm.URL.createObjectURL(new Blob(['x']))
    realm.URL.revokeObjectURL(back)
    const closed = realm.URL.createObjectURL(new Blob(['x']))
    for (const address of [before, back, 'worklet.js']) await context().audioWorklet.addModule(address)
    await context('closed').audioWorklet.addModule(closed)
    expect(made.added).toEqual([before, back, 'worklet.js', closed])
    expect(made.nodes).toEqual([])
    expect(made.revoked).toEqual([back])
  })
})

describe('installing', () => {
  it('happens once, and not in a page with no audio worklet', () => {
    const { realm } = realmOf()
    installWorkletText(realm, FILE)
    const { createObjectURL } = realm.URL
    installWorkletText(realm, FILE)
    expect(realm.URL.createObjectURL).toBe(createObjectURL)
    const bare = { URL: class extends URL {}, Blob, DOMException, SyntaxError }
    const before = bare.URL.createObjectURL
    installWorkletText(bare, FILE)
    expect(bare.URL.createObjectURL).toBe(before)
  })

  it('leaves each method under its own name, free to be replaced', () => {
    const { realm } = realmOf()
    installWorkletText(realm, FILE)
    for (const [holder, name, length] of [[realm.URL, 'createObjectURL', 1], [realm.URL, 'revokeObjectURL', 1], [realm.Worklet?.prototype, 'addModule', 1]] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(holder, name)
      expect(descriptor).toMatchObject({ configurable: true, writable: true })
      expect([(descriptor?.value as { name: string }).name, (descriptor?.value as { length: number }).length]).toEqual([name, length])
    }
  })
})
