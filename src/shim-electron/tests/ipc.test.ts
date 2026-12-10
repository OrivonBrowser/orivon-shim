// `ipcMain` and `ipcRenderer` of a page that imports `electron` and has no boot, through the runtime `index.ts`
// starts over the real parts: main's side and the page's are code of one realm, the tab's `webContents` is the
// sender, and a task is the realm's own `setImmediate`.

import { describe, expect, it, vi } from 'vitest'
import type { ElectronIpcMain, ElectronIpcRenderer, IpcEvent } from '../ipc.js'
import { ElectronShimError } from '../errors.js'
import { nextTask, realPage } from './support/real-page.js'

/** The two ends of the bus in a fresh page with no boot. */
function createIpc (): { ipcRenderer: ElectronIpcRenderer, ipcMain: ElectronIpcMain } {
  const { ipcRenderer, ipcMain } = realPage().electron
  return { ipcRenderer, ipcMain }
}

describe('ipcMain and ipcRenderer in a page with no boot', () => {
  it('resolves ipcRenderer.invoke with the value ipcMain.handle\'s handler returns', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.handle('ping', async (_event, name: unknown) => `pong ${String(name)}`)
    await expect(ipcRenderer.invoke('ping', 'a')).resolves.toBe('pong a')
  })

  it('rejects ipcRenderer.invoke with Electron\'s message when no handler is registered', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ipcRenderer } = createIpc()
    await expect(ipcRenderer.invoke('missing')).rejects.toThrow("Error invoking remote method 'missing': Error: No handler registered for 'missing'")
    errors.mockRestore()
  })

  it('throws a named error registering a second handler for the same channel', () => {
    const { ipcMain } = createIpc()
    ipcMain.handle('x', () => 1)
    expect(() => { ipcMain.handle('x', () => 2) }).toThrow(ElectronShimError)
  })

  it('lets removeHandler free the channel for a fresh handle', () => {
    const { ipcMain } = createIpc()
    ipcMain.handle('x', () => 1)
    ipcMain.removeHandler('x')
    expect(() => { ipcMain.handle('x', () => 2) }).not.toThrow()
  })

  it('handleOnce answers exactly one invoke, then behaves as unregistered', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.handleOnce('once', () => 'first')
    await expect(ipcRenderer.invoke('once')).resolves.toBe('first')
    await expect(ipcRenderer.invoke('once')).rejects.toThrow(/No handler registered for 'once'/)
    errors.mockRestore()
  })

  it('delivers ipcRenderer.send to every ipcMain.on listener on that channel, in a later task', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const listener = vi.fn()
    ipcMain.on('event', listener)
    ipcRenderer.send('event', 1, 2)
    expect(listener).not.toHaveBeenCalled()
    await nextTask()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]?.slice(1)).toEqual([1, 2])
  })

  it('once() fires a listener exactly one time', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const listener = vi.fn()
    ipcMain.once('event', listener)
    ipcRenderer.send('event')
    ipcRenderer.send('event')
    await nextTask()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('removeListener stops a specific listener without touching others', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const a = vi.fn()
    const b = vi.fn()
    ipcMain.on('event', a)
    ipcMain.on('event', b)
    ipcMain.removeListener('event', a)
    ipcRenderer.send('event')
    await nextTask()
    expect(a).not.toHaveBeenCalled()
    expect(b).toHaveBeenCalledTimes(1)
  })

  it('removeAllListeners clears every listener on a channel', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const listener = vi.fn()
    ipcMain.on('event', listener)
    ipcMain.removeAllListeners('event')
    ipcRenderer.send('event')
    await nextTask()
    expect(listener).not.toHaveBeenCalled()
  })

  it('a page\'s send never reaches its own ipcRenderer; event.reply and event.sender.send do, in later tasks', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const heard: string[] = []
    ipcRenderer.on('event', () => { heard.push('ipcRenderer heard its own send') })
    ipcRenderer.on('answer', (_event: unknown, how: string) => { heard.push(how) })
    ipcMain.on('event', (event: IpcEvent) => {
      event.reply('answer', 'reply')
      ;(event.sender as { send: (channel: string, ...args: unknown[]) => void }).send('answer', 'sender.send')
    })
    ipcRenderer.send('event')
    await nextTask()
    await nextTask()
    expect(heard).toEqual(['reply', 'sender.send'])
  })

  it('the tab\'s webContents is the sender: frame ids 1, and the address a load gave it, none before one', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const heard = new Promise<IpcEvent>((resolve) => { ipcMain.on('who', (event: IpcEvent) => { resolve(event) }) })
    ipcRenderer.send('who')
    const event = await heard
    expect([event.sender.id, event.frameId, event.processId, event.senderFrame.url]).toEqual([1, 1, 1, ''])
    await event.sender.loadURL('app://bundle/index.html')
    expect(event.senderFrame.url).toBe('app://bundle/index.html')
    await expect(event.sender.loadURL('https://elsewhere.example/')).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell' })
  })
})

describe('ipcRenderer.sendSync', () => {
  it('answers with the returnValue a listener set while it ran', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.on('store-get', (event: IpcEvent, key: unknown) => { event.returnValue = { key, value: 7 } })
    expect(ipcRenderer.sendSync('store-get', 'a')).toEqual({ key: 'a', value: 7 })
  })

  it('treats a returnValue explicitly set to undefined as an answer', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.on('nothing', (event: IpcEvent) => { event.returnValue = undefined })
    expect(ipcRenderer.sendSync('nothing')).toBeUndefined()
  })

  it('refuses by name when no listener is registered on the channel', () => {
    const { ipcRenderer } = createIpc()
    expect(() => ipcRenderer.sendSync('missing')).toThrow(ElectronShimError)
    try { ipcRenderer.sendSync('missing') } catch (error) {
      expect((error as ElectronShimError).reason).toBe('invalid-usage')
      expect((error as ElectronShimError).api).toBe("ipcRenderer.sendSync('missing')")
    }
  })

  it('refuses by name when listeners ran and none set returnValue', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const listener = vi.fn()
    ipcMain.on('silent', listener)
    expect(() => ipcRenderer.sendSync('silent')).toThrow(ElectronShimError)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('says an async listener cannot answer when it returns a promise and sets nothing synchronously', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.on('late', (async (event: { returnValue: unknown }) => { await Promise.resolve(); event.returnValue = 1 }) as never)
    expect(() => ipcRenderer.sendSync('late')).toThrow(/async|promise/i)
  })

  it('gives every call a fresh event, so one call\'s returnValue never answers the next', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    let first = true
    ipcMain.on('once-set', (event: IpcEvent) => { if (first) { first = false; event.returnValue = 1 } })
    expect(ipcRenderer.sendSync('once-set')).toBe(1)
    expect(() => ipcRenderer.sendSync('once-set')).toThrow(ElectronShimError)
  })

  it('runs a once() listener a single time', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    ipcMain.once('one', (event: IpcEvent) => { event.returnValue = 'x' })
    expect(ipcRenderer.sendSync('one')).toBe('x')
    expect(() => ipcRenderer.sendSync('one')).toThrow(ElectronShimError)
  })
})

describe('listener registration returns the emitter, as Electron\'s do', () => {
  it('on, once, addListener, off, removeListener and removeAllListeners chain on ipcMain and ipcRenderer', () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const fn = vi.fn()
    for (const bus of [ipcMain, ipcRenderer]) {
      expect(bus.on('c', fn)).toBe(bus)
      expect(bus.once('c', fn)).toBe(bus)
      expect(bus.addListener('c', fn)).toBe(bus)
      expect(bus.off('c', fn)).toBe(bus)
      expect(bus.removeListener('c', fn)).toBe(bus)
      expect(bus.removeAllListeners('c')).toBe(bus)
    }
  })

  it('off removes the listener addListener added', async () => {
    const { ipcRenderer, ipcMain } = createIpc()
    const fn = vi.fn()
    ipcMain.addListener('c', fn).off('c', fn)
    ipcRenderer.send('c')
    await nextTask()
    expect(fn).not.toHaveBeenCalled()
  })
})
