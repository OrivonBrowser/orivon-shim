// The inspector module and its promise form against Node's: what exists, what each does with no inspector open, and
// what the console and the Network functions deliver to a connected session.

import nodeInspector from 'node:inspector'
import nodePromises from 'node:inspector/promises'
import { afterEach, describe, expect, it } from 'vitest'
import inspector, * as inspectorNamespace from '../index.js'
import promises, * as promisesNamespace from '../promises.js'
import { OrivonShimError } from '../../errors.js'

type Notification = { method: string, params: Record<string, unknown> }
type Connected = { connect (): void, disconnect (): void, post (...args: unknown[]): unknown, on (name: string, listener: (message: Notification) => void): unknown }

const open: Connected[] = []
afterEach(() => { for (const session of open.splice(0)) session.disconnect() })

function listen (Kind: new () => Connected, domains: string[]): { heard: Notification[], session: Connected } {
  const session = new Kind()
  session.connect()
  open.push(session)
  for (const domain of domains) session.post(`${domain}.enable`)
  const heard: Notification[] = []
  // Only what this file sent: Node tells the session about every console call of the process.
  session.on('inspectorNotification', (message) => {
    const first = (message.params.args as Array<{ value?: unknown }> | undefined)?.[0]?.value
    if (!message.method.startsWith('Runtime.consoleAPICalled') || (typeof first === 'string' && first.startsWith('sx:'))) heard.push(message)
  })
  return { heard, session }
}

const caught = (run: () => unknown): unknown => { try { return run() } catch (error) { const e = error as Error & { code?: string }; return { name: e.name, code: e.code, message: e.message } } }

describe('inspector', () => {
  it('has the eight members Node has, with the types Node gives them', () => {
    expect(Object.keys(inspector)).toEqual(Object.keys(nodeInspector))
    for (const name of Object.keys(nodeInspector)) expect(typeof (inspector as Record<string, unknown>)[name]).toBe(typeof (nodeInspector as Record<string, unknown>)[name])
    expect(Object.keys(inspector.Network)).toEqual(Object.keys(nodeInspector.Network))
    expect(Object.keys(inspector.NetworkResources)).toEqual(Object.keys(nodeInspector.NetworkResources))
    expect(Object.keys(inspector.console)).toEqual(Object.keys(nodeInspector.console))
  })

  it('has no members a named import would miss, and is not a Proxy of refusals for an unknown name', () => {
    expect(Object.keys(inspectorNamespace).filter((name) => name !== 'default' && name !== 'DATA_GAPS').sort()).toEqual(Object.keys(nodeInspector).sort())
  })

  it('url() is undefined, close() does nothing, waitForDebugger() says the inspector is not active, as Node with none open', () => {
    expect(inspector.url()).toBe(nodeInspector.url())
    expect(inspector.close()).toBe(nodeInspector.close())
    expect(caught(() => inspector.waitForDebugger())).toEqual(caught(() => nodeInspector.waitForDebugger()))
    expect(caught(() => inspector.waitForDebugger())).toMatchObject({ code: 'ERR_INSPECTOR_NOT_ACTIVE', message: 'Inspector is not active' })
  })

  it('open() checks the port as Node does, then refuses by name and never opens anything', () => {
    expect(caught(() => inspector.open(70000))).toEqual(caught(() => nodeInspector.open(70000)))
    expect(caught(() => inspector.open(-1 >>> 0))).toEqual(caught(() => nodeInspector.open(-1 >>> 0)))
    for (const args of [[], [9229], [0, '127.0.0.1', true], ['x']] as unknown[][]) {
      let thrown: unknown
      try { (inspector.open as (...a: unknown[]) => unknown)(...args) } catch (error) { thrown = error }
      expect(thrown).toBeInstanceOf(OrivonShimError)
      expect(thrown).toMatchObject({ api: 'inspector.open', reason: 'excluded' })
    }
    expect(inspector.url()).toBeUndefined()
  })
})

describe('inspector.console and the Network functions', () => {
  it('deliver Runtime.consoleAPICalled only to a session that enabled Runtime, with the types Node uses', () => {
    const results = [[inspector, inspectorNamespace.Session], [nodeInspector, nodeInspector.Session]].map(([module, Kind]) => {
      const quiet = new (Kind as new () => Connected)()
      quiet.connect()
      open.push(quiet)
      const unheard: string[] = []
      quiet.on('inspectorNotification', (message) => { unheard.push(message.method) })
      const { heard } = listen(Kind as new () => Connected, ['Runtime'])
      heard.length = 0
      const calls: Array<[string, unknown[]]> = [['log', ['sx:a', 1, true, null, undefined]], ['warn', ['sx:w']], ['error', ['sx:e']], ['info', ['sx:i']], ['debug', ['sx:d']], ['group', ['sx:g']], ['groupEnd', []], ['count', ['sx']], ['dir', ['sx:dir']]]
      for (const [name, args] of calls) ((module as typeof inspector).console as unknown as Record<string, (...a: unknown[]) => void>)[name]!(...args)
      expect(unheard).toEqual([])
      return heard.map((message) => ({ method: message.method, type: message.params.type, args: (message.params.args as Array<Record<string, unknown>>).filter((arg) => arg.type !== 'string' || String(arg.value).startsWith('sx:')) }))
    })
    // `groupEnd` carries no text of this file's and is not heard by the filter above; its shape is held below.
    expect(results[0]!.map((entry) => entry.type)).toEqual(['log', 'warning', 'error', 'info', 'debug', 'startGroup', 'count', 'dir'])
    expect(results[0]).toEqual(results[1])
  })

  it('does not deliver to a session before Runtime.enable, or after Runtime.disable', () => {
    const Shim = inspectorNamespace.Session as unknown as new () => Connected
    const session = new Shim()
    session.connect()
    open.push(session)
    const seen: string[] = []
    session.on('Runtime.consoleAPICalled', () => { seen.push('called') })
    inspector.console.log('sx:before')
    session.post('Runtime.enable')
    inspector.console.log('sx:during')
    session.post('Runtime.disable')
    inspector.console.log('sx:after')
    expect(seen).toEqual(['called'])
  })

  it('delivers Network.* with the params as sent, only to a session that enabled Network, and checks the params like Node', () => {
    const Shim = inspectorNamespace.Session as unknown as new () => Connected
    const { heard, session } = listen(Shim, [])
    inspector.Network.requestWillBeSent({ requestId: 'a' })
    expect(heard).toEqual([])
    session.post('Network.enable')
    inspector.Network.requestWillBeSent({ requestId: 'a' })
    inspector.Network.dataReceived({ requestId: 'a', dataLength: 2 })
    expect(heard.map((message) => message.method)).toEqual(['Network.requestWillBeSent', 'Network.dataReceived'])
    expect(heard[1]!.params).toEqual({ requestId: 'a', dataLength: 2 })
    for (const bad of [1, 'x', null, []]) {
      expect(caught(() => inspector.Network.requestWillBeSent(bad as never))).toEqual(caught(() => nodeInspector.Network.requestWillBeSent(bad as never)))
    }
    // No params at all is an empty object, which an enabled session hears.
    expect(caught(() => inspector.Network.requestWillBeSent())).toEqual(caught(() => (nodeInspector.Network as unknown as Record<string, () => void>).requestWillBeSent!()))
    expect(heard).toHaveLength(3)
    session.post('Network.disable')
    inspector.Network.requestWillBeSent({ requestId: 'b' })
    expect(heard).toHaveLength(3)
  })

  it('NetworkResources.put warns as Node does without its flag, and does nothing else', async () => {
    const warn = async (put: () => void): Promise<string[]> => {
      const messages: string[] = []
      const listener = (warning: Error): void => { messages.push(warning.message) }
      process.on('warning', listener)
      put()
      await new Promise((resolve) => setTimeout(resolve, 10))
      process.off('warning', listener)
      return messages
    }
    const shim = await warn(() => { inspector.NetworkResources.put('http://x/', 'data') })
    expect(shim).toEqual(await warn(() => { nodeInspector.NetworkResources.put('http://x/', 'data') }))
    expect(shim).toHaveLength(1)
  })
})

describe('inspector/promises', () => {
  it('is inspector with a Session whose post returns a promise, as Node\'s', async () => {
    expect(Object.keys(promises)).toEqual(Object.keys(nodePromises))
    expect(Object.keys(promisesNamespace).filter((name) => name !== 'default' && name !== 'DATA_GAPS').sort()).toEqual(Object.keys(nodePromises).sort())
    for (const name of ['open', 'close', 'url', 'waitForDebugger', 'console', 'Network', 'NetworkResources']) {
      expect((promises as Record<string, unknown>)[name]).toBe((inspector as Record<string, unknown>)[name])
    }
    expect(Object.getPrototypeOf(promises.Session)).toBe(inspector.Session)
    expect(Object.getOwnPropertyNames(promises.Session.prototype)).toEqual(Object.getOwnPropertyNames(nodePromises.Session.prototype))
    expect(promises.Session.prototype.post.length).toBe(nodePromises.Session.prototype.post.length)
    expect(promises.Session.prototype.post.name).toBe(nodePromises.Session.prototype.post.name)
  })

  it('post resolves with the result and rejects with the error a callback would get, also for a bad argument', async () => {
    for (const Kind of [promises.Session, nodePromises.Session] as unknown as Array<new () => Connected>) {
      const session = new Kind()
      session.connect()
      open.push(session)
      const pending = session.post('Runtime.evaluate', { expression: '2+2' })
      expect(pending).toBeInstanceOf(Promise)
      expect(await pending).toMatchObject({ result: { type: 'number', value: 4 } })
      await expect(session.post('Made.up')).rejects.toMatchObject({ code: 'ERR_INSPECTOR_COMMAND', message: "Inspector error -32601: 'Made.up' wasn't found" })
      await expect(session.post(1)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    }
  })
})
