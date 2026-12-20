// The event classes of http.WebSocket: the realm's own when it has them (Node's are its globals, so are a page's),
// and a stand-in with the same fields when it has not. Each stand-in case loads the module again with the global
// taken away.

import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function loadWithout (...names: string[]): Promise<typeof import('../websocket-events.js')> {
  vi.resetModules()
  for (const name of names) vi.stubGlobal(name, undefined)
  return await import('../websocket-events.js')
}

describe('with the realm\'s own classes', () => {
  it('are the globals, so an event of this package is an instance of the class an app tests against', async () => {
    const events = await import('../websocket-events.js')
    expect(events.CloseEvent).toBe(globalThis.CloseEvent)
    expect(events.MessageEvent).toBe(globalThis.MessageEvent)
    expect(new events.CloseEvent('close', { code: 1000 })).toBeInstanceOf(globalThis.CloseEvent)
  })
})

describe('the stand-ins of a realm that has none', () => {
  it('CloseEvent: an Event with wasClean, code and reason, which default to false, 0 and ""', async () => {
    const { CloseEvent } = await loadWithout('CloseEvent')
    expect(CloseEvent).not.toBe(globalThis.CloseEvent)
    const event = new CloseEvent('close', { wasClean: true, code: 1001, reason: 'bye', bubbles: true })
    expect(event).toBeInstanceOf(Event)
    expect(event).toMatchObject({ type: 'close', wasClean: true, code: 1001, reason: 'bye', bubbles: true, cancelable: false })
    expect(new CloseEvent('close')).toMatchObject({ wasClean: false, code: 0, reason: '' })
    expect(new CloseEvent('close', { code: 65537 }).code).toBe(1)
  })

  it('MessageEvent: an Event with data, origin, lastEventId, source and a frozen list of ports, which default to null, "", "", null and []', async () => {
    const { MessageEvent } = await loadWithout('MessageEvent')
    const event = new MessageEvent('message', { data: { a: 1 }, origin: 'ws://x', lastEventId: '7' })
    expect(event).toBeInstanceOf(Event)
    expect(event).toMatchObject({ type: 'message', data: { a: 1 }, origin: 'ws://x', lastEventId: '7', source: null, ports: [] })
    expect(Object.isFrozen(event.ports)).toBe(true)
    expect(new MessageEvent('message')).toMatchObject({ data: null, origin: '', lastEventId: '', source: null, ports: [] })
    expect(new MessageEvent('message', { data: 0 }).data).toBe(0)
  })

  it('ErrorEvent: an Event with message, filename, lineno, colno and error', async () => {
    const { ErrorEvent } = await loadWithout('ErrorEvent')
    const cause = new TypeError('x')
    expect(new ErrorEvent('error', { error: cause, message: 'm', lineno: 3 })).toMatchObject({ type: 'error', error: cause, message: 'm', filename: '', lineno: 3, colno: 0 })
    expect(new ErrorEvent('error')).toMatchObject({ message: '', error: null })
  })

  it('a WebSocket over them still ends a failed connection with `error` and `close`, as instances of those classes', async () => {
    const { CloseEvent, ErrorEvent } = await loadWithout('CloseEvent', 'ErrorEvent', 'MessageEvent')
    const { createWebSocket } = await import('../websocket.js')
    const Class = createWebSocket({ http: () => { throw new TypeError('no request') }, https: () => { throw new TypeError('no request') } })
    const ws = new Class('ws://127.0.0.1:1/')
    const seen: Event[] = []
    ws.addEventListener('error', (event) => seen.push(event))
    ws.addEventListener('close', (event) => seen.push(event))
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    expect(seen[0]).toBeInstanceOf(ErrorEvent)
    expect(seen[1]).toBeInstanceOf(CloseEvent)
    expect(seen[1]).toMatchObject({ code: 1006, wasClean: false })
  })
})
