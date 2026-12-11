// The address a utility process has of itself (../utility-address.ts), over a scope that stands in for a Worker's:
// the members a Worker's global scope has that take an address, each recording what it was given.

import { describe, expect, it } from 'vitest'
import { takeSiteAddress } from '../utility-address.js'

const SCRIPT = 'https://utility-unit.test/orivon-electron/process-runtime.1a2b3c4d.js'
const BLOB = 'blob:https://utility-unit.test/0b9d6c0e-5a57-4a4b-9c0f-3d1c7a1f2e11'

interface Scope {
  [name: string]: unknown
  location: { href: string, origin: string, protocol: string, host: string, hostname: string, port: string, pathname: string, search: string, hash: string }
  fetch: (input: unknown, init?: unknown) => unknown
  importScripts: (...urls: unknown[]) => void
  Request: typeof Request
  XMLHttpRequest: new () => { open: (method: string, url: unknown, async?: boolean) => void }
  Worker: new (url: unknown, options?: unknown) => object
  WebSocket: (new (url: unknown, protocols?: unknown) => object) & { OPEN: number }
  EventSource: new (url: unknown) => object
}

/** The scope of a Worker at `address`, and every call its address-taking members got, in order. */
function scopeAt (address: string): { scope: Scope, calls: unknown[][] } {
  const calls: unknown[][] = []
  const recording = (name: string) => class { constructor (...args: unknown[]) { calls.push([name, ...args]) } }
  const scope: Scope = {
    location: new URL(address),
    fetch: (...args) => { calls.push(['fetch', ...args]); return 'the answer of fetch' },
    importScripts: (...urls) => { calls.push(['importScripts', ...urls]) },
    Request,
    XMLHttpRequest: class { open (...args: unknown[]): void { calls.push(['open', this instanceof scope.XMLHttpRequest, ...args]) } },
    Worker: recording('Worker'),
    WebSocket: Object.assign(recording('WebSocket'), { OPEN: 1 }),
    EventSource: recording('EventSource')
  }
  return { scope, calls }
}

describe('the address a utility process has of itself, in a Worker that started from a blob', () => {
  it('answers location as a Worker started from the site\'s script has it', () => {
    const { scope } = scopeAt(BLOB)
    takeSiteAddress(scope, SCRIPT)

    expect({ ...scope.location, text: String(scope.location) }).toEqual({
      href: SCRIPT,
      origin: 'https://utility-unit.test',
      protocol: 'https:',
      host: 'utility-unit.test',
      hostname: 'utility-unit.test',
      port: '',
      pathname: '/orivon-electron/process-runtime.1a2b3c4d.js',
      search: '',
      hash: '',
      text: SCRIPT
    })
    expect(new URL('data.json', String(scope.location)).href).toBe('https://utility-unit.test/orivon-electron/data.json')
    // As a platform global is: an app may put its own in its place.
    expect(Object.getOwnPropertyDescriptor(scope, 'location')).toMatchObject({ writable: true, configurable: true, enumerable: true })
  })

  it('resolves a relative address against the site\'s script, wherever the scope takes one, and passes every other argument as it came', () => {
    const { scope, calls } = scopeAt(BLOB)
    takeSiteAddress(scope, SCRIPT)
    const init = { method: 'POST' }

    expect(scope.fetch('sqlite3.wasm', init)).toBe('the answer of fetch')
    scope.fetch('/data/list.json')
    scope.importScripts('helper.js', '../vendor/tool.js')
    new scope.XMLHttpRequest().open('GET', './probe.txt', true)
    const worker = new scope.Worker('thread.js', { type: 'module' })
    const socket = new scope.WebSocket('/feed', ['v1'])
    const source = new scope.EventSource('events?since=4')

    expect(calls).toEqual([
      ['fetch', 'https://utility-unit.test/orivon-electron/sqlite3.wasm', init],
      ['fetch', 'https://utility-unit.test/data/list.json'],
      ['importScripts', 'https://utility-unit.test/orivon-electron/helper.js', 'https://utility-unit.test/vendor/tool.js'],
      ['open', true, 'GET', 'https://utility-unit.test/orivon-electron/probe.txt', true],
      ['Worker', 'https://utility-unit.test/orivon-electron/thread.js', { type: 'module' }],
      ['WebSocket', 'https://utility-unit.test/feed', ['v1']],
      ['EventSource', 'https://utility-unit.test/orivon-electron/events?since=4']
    ])
    expect(calls[0]![2]).toBe(init)
    // Each is still the class it was: what it made is an instance of it, and it keeps its own members.
    expect(worker).toBeInstanceOf(scope.Worker)
    expect(socket).toBeInstanceOf(scope.WebSocket)
    expect(source).toBeInstanceOf(scope.EventSource)
    expect(scope.WebSocket.OPEN).toBe(1)
  })

  it('makes a Request of a relative address, which is one of the platform\'s own', () => {
    const { scope } = scopeAt(BLOB)
    expect(() => new scope.Request('probe.txt')).toThrow(TypeError)
    takeSiteAddress(scope, SCRIPT)

    const request = new scope.Request('probe.txt', { method: 'POST' })
    expect(request.url).toBe('https://utility-unit.test/orivon-electron/probe.txt')
    expect(request.method).toBe('POST')
    expect(request).toBeInstanceOf(Request)
    expect(request.clone()).toBeInstanceOf(scope.Request)
  })

  it('leaves an address that is whole, or that is no text, exactly as it was given', () => {
    const { scope, calls } = scopeAt(BLOB)
    takeSiteAddress(scope, SCRIPT)
    const url = new URL('https://other.test/a')
    const request = new Request('https://other.test/b')

    scope.fetch('HTTPS://Other.test/Path?q=1#top')
    scope.fetch('data:text/plain,hello')
    scope.fetch(BLOB)
    scope.fetch(url)
    scope.fetch(request)
    scope.fetch(undefined)
    // No base makes this one an address: the function it was given to refuses it in its own words.
    scope.fetch('https://[not-a-host')

    expect(calls.map(([, address]) => address)).toEqual(['HTTPS://Other.test/Path?q=1#top', 'data:text/plain,hello', BLOB, url, request, undefined, 'https://[not-a-host'])
  })

  it('keeps importScripts throwing what it throws: in a module Worker, that a module has none', () => {
    const { scope } = scopeAt(BLOB)
    scope.importScripts = () => { throw new TypeError("Module scripts don't support importScripts().") }
    takeSiteAddress(scope, SCRIPT)
    expect(() => { scope.importScripts('helper.js') }).toThrow("Module scripts don't support importScripts().")
  })

  it('takes a scope that lacks a member as it is', () => {
    const scope: Record<string, unknown> = {}
    takeSiteAddress(scope, SCRIPT)
    expect((scope.location as { href: string }).href).toBe(SCRIPT)
    expect(Object.keys(scope)).toEqual(['location'])
  })

  it('changes nothing in a Worker that started from the site\'s script itself', () => {
    const { scope } = scopeAt(SCRIPT)
    const before = { ...scope }
    const open = scope.XMLHttpRequest.prototype.open
    takeSiteAddress(scope, SCRIPT)
    expect({ ...scope }).toEqual(before)
    expect(scope.location).toBe(before.location)
    expect(scope.fetch).toBe(before.fetch)
    expect(scope.XMLHttpRequest.prototype.open).toBe(open)
  })
})
