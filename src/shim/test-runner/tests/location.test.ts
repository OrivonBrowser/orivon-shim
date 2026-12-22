import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportedFile } from '../utils.js'
import { rebuild } from './support/rebuild-events.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Where a test says it was declared. Node's tests are in files, so a location is a path, printed relative to the working
 * directory. In a page the location is the script that declared the test, a URL, and `path/posix.relative` turns
 * `https://host/app.js` into `https:/host/app.js` (one slash lost): a location that is not a path is printed as it is.
 */

const URL_OF_SCRIPT = 'https://probe.example/assets/tests.js'

describe('reportedFile', () => {
  it('is relative to the working directory for a path', () => {
    expect(reportedFile('/fx', '/fx/a/b.js')).toBe('a/b.js')
    expect(reportedFile('/fx', '/elsewhere/c.js')).toBe('../elsewhere/c.js')
  })

  it('leaves a URL as it is, with both slashes after the scheme', () => {
    expect(reportedFile('/fx', URL_OF_SCRIPT)).toBe(URL_OF_SCRIPT)
    expect(reportedFile('/orivon/app', 'blob:https://probe.example/3f1c')).toBe('blob:https://probe.example/3f1c')
  })
})

describe('a failing test declared by a script of a page', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.doUnmock('../caller-location.js'); vi.resetModules() })

  it('is listed by the spec reporter under its script\'s URL', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/fx')
    vi.resetModules()
    const reporters = await import('../reporters/index.js')
    const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'reporters', 'events.fx.json')
    const list = (rebuild(JSON.parse(readFileSync(fixture, 'utf8'))) as Array<{ data: { file?: string } }>).map((event) => {
      if (typeof event.data.file === 'string') event.data.file = event.data.file.replace('/fx/', 'https://probe.example/assets/')
      return event
    })
    const reporter = reporters.spec()
    let out = ''
    reporter.on('data', (chunk: string) => { out += chunk })
    const ended = new Promise<void>((resolve) => { reporter.on('end', resolve) })
    for (const event of list) reporter.write(event)
    reporter.end()
    await ended
    const places = out.split('\n').filter((line) => line.startsWith('test at '))
    expect(places.length).toBeGreaterThan(0)
    for (const place of places) expect(place).toMatch(/^test at https:\/\/probe\.example\/assets\/\S+:\d+:\d+$/)
    expect(out).not.toContain('https:/probe')
  })

  it('is named by the runner\'s diagnostic with the same URL when an error comes after the test ended', async () => {
    vi.resetModules()
    vi.doMock('../caller-location.js', () => ({ getCallerLocation: () => [3, 5, URL_OF_SCRIPT] }))
    const { runSuite, eventsOf } = await import('./support/run-suite.js')
    const { fakePage } = await import('./support/fake-page.js')
    const { AsyncResource } = await import('../../polyfills/async-hooks.js')
    const page = fakePage()
    let timer: InstanceType<typeof AsyncResource> | undefined
    const pause = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 5)) }
    const outcome = await runSuite((h) => {
      void h.test('A', () => { timer = new AsyncResource('Timeout') })
      void h.test('B', async () => {
        await pause()
        const error = new Error('late')
        try { (timer as InstanceType<typeof AsyncResource>).runInAsyncScope(() => { throw error }) } catch { /* the page reports it next */ }
        page.dispatch('error', { error })
        await pause()
      })
    }, { pageEvents: page })
    const [message] = eventsOf(outcome, 'test:diagnostic').map((event) => event.data.message as string).filter((text) => text.includes('asynchronous activity'))
    expect(message).toContain(`Test "A" at ${URL_OF_SCRIPT}:3:5 generated asynchronous activity after the test ended.`)
  })
})
