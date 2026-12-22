// A `Worker` at an address of the app's scheme. The worker here is the browser's as far as its boot reads one: a scope of
// its own that hears what is posted once its script has run. The same in a browser, under a site's policy, is measured there.

import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { openToSchemes, type SchemeRealm } from '../scheme-fetch.js'
import { schemeWorker, type SchemeWorkerDeps, type WorkerScript } from '../scheme-worker.js'

const blobs = new Map<string, Blob>()
const URLS = { createObjectURL: (blob: Blob): string => { const url = `blob:${String(blobs.size)}`; blobs.set(url, blob); return url } } as unknown as typeof URL
const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

/** A worker's scope that logs what its scripts do, started from the address the page's class was given. */
class FakeWorker extends EventTarget {
  static readonly started: FakeWorker[] = []
  readonly said: string[] = []
  readonly scope = new EventTarget()
  ended = false
  private readonly running: Promise<void>

  constructor (readonly address: string | URL, readonly options?: WorkerOptions) {
    super()
    FakeWorker.started.push(this)
    this.running = (async () => {
      const source = await blobs.get(String(address))?.text()
      if (source === undefined) return
      const { scope } = this
      runInNewContext(source, {
        eval: (text: string) => { runInNewContext(text, { say: (line: string) => { this.said.push(line) }, onmessage: (listener: (event: MessageEvent) => void) => { scope.addEventListener('message', listener as EventListener) } }) },
        importScripts: (path: string) => { this.said.push(`importScripts ${path}`) },
        addEventListener: scope.addEventListener.bind(scope),
        removeEventListener: scope.removeEventListener.bind(scope),
        dispatchEvent: scope.dispatchEvent.bind(scope),
        reportError: (error: Error) => { this.said.push(`threw ${error.message}`) },
        MessageEvent
      })
    })()
  }

  postMessage (data: unknown): void {
    void this.running.then(() => { if (!this.ended) this.scope.dispatchEvent(new MessageEvent('message', { data: structuredClone(data) })) })
  }

  terminate (): void { this.ended = true }
}

function classOf (find: (url: URL) => Promise<WorkerScript | undefined>, takes: SchemeWorkerDeps['takes'] = (url) => url.protocol === 'app:'): typeof Worker {
  return schemeWorker(FakeWorker as unknown as typeof Worker, {
    resolve: (address) => new URL(String(address), 'https://site.test/'), takes, find, realm: { Blob, URL: URLS, Event }
  })
}
const last = (): FakeWorker => FakeWorker.started.at(-1) as FakeWorker

describe('a worker of the app\'s scheme', () => {
  it('runs the script the handler answers, and hears what was posted before it came, in order', async () => {
    let give = (_: WorkerScript): void => {}
    const Class = classOf(async () => await new Promise((resolve) => { give = resolve }))
    const worker = new Class('app://-/worker.js')
    expect(worker).toBeInstanceOf(FakeWorker)
    worker.postMessage('one')
    worker.postMessage('two')
    await turn()
    expect(last().said).toEqual([])
    give({ text: 'say("ran"); onmessage((event) => { say("heard " + event.data) })' })
    await turn()
    worker.postMessage('three')
    await turn()
    expect(last().said).toEqual(['ran', 'heard one', 'heard two', 'heard three'])
  })

  it('is loaded from the site where the script is a file of it', async () => {
    new (classOf(async () => ({ path: 'https://site.test/worker.js' })))('app://-/worker.js')
    await turn()
    expect(last().said).toEqual(['importScripts https://site.test/worker.js'])
  })

  it('says a script that throws, and goes on hearing', async () => {
    const worker = new (classOf(async () => ({ text: 'onmessage((event) => { say(event.data) }); throw new Error("broken")' })))('app://-/worker.js')
    worker.postMessage('after')
    await turn()
    expect(last().said).toEqual(['threw broken', 'after'])
  })

  it('has an `error` event where the handler has no such script', async () => {
    const worker = new (classOf(async () => undefined))('app://-/missing.js')
    const failed = await new Promise<Event>((resolve) => { worker.addEventListener('error', resolve) })
    expect([failed.type, last().ended]).toEqual(['error', true])
  })

  it('is the browser\'s own for any other address, its options kept', () => {
    new (classOf(async () => undefined))('/worker.js', { name: 'mine' })
    expect([last().address, last().options]).toEqual(['/worker.js', { name: 'mine' }])
  })
  it('is asked of the handler by a page whose schemes are served, and never where the address is another site\'s that a handler answers for', async () => {
    const realm = { fetch: async () => new Response(), Worker: FakeWorker, Blob, URL: Object.assign((address: string) => new URL(address), URLS), Event, location: { href: 'https://site.test/' } } as unknown as SchemeRealm
    openToSchemes(realm, { handles: () => true, serve: async (request) => new Response(`say(${JSON.stringify(request.url)})`), onFirst: () => {} })
    const Class = realm.Worker as typeof Worker
    new Class('app://-/worker.js')
    await turn()
    expect(last().said).toEqual(['app://-/worker.js'])
    new Class('https://other.test/worker.js')
    expect(last().address).toBe('https://other.test/worker.js')
  })
})
