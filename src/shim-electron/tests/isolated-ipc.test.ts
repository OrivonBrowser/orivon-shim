// `ipcRenderer` in a `data:` page (`isolated-ipc.ts`): what a window that gives its page Node hands the page over the
// frame's port, and what no page has. That the document reaches nothing of the tab's is the browser's, measured in one.

import { MessagePort as NodePort } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HELLO } from '../isolated-channel.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames, type IsolatedFrames } from './support/isolated-frame.js'

const opened: HeldPage[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const each of opened.splice(0)) await each.close() })

const NODE = { nodeIntegration: true, contextIsolation: false }
const page = (script: string): string => `data:text/html,${encodeURIComponent(`<title>bar</title><p id="text"></p><script>${script}</script>`)}`

type Electron = ReturnType<typeof electronOf>
interface Opened { readonly electron: Electron, readonly tab: HeldPage, readonly log: string[], readonly frames: IsolatedFrames }

/** An app whose main runs `main`, with `electron`'s parts in scope. */
async function start (main: string): Promise<Opened> {
  const code = `(() => { const { app, BrowserWindow, ipcMain } = ${RUNTIME_GLOBAL}.runtime.require('electron'); app.whenReady().then(async () => { const first = new BrowserWindow(); ${main}; log('ready') }) })()`
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': code }, log: [], pages: opened }
  let frames: IsolatedFrames | undefined
  const tab = await openTab(site, '<!doctype html><html><head></head><body></body></html>', (held) => { frames = openIsolatedFrames(held, opened) })
  await until('main', () => site.log.includes('ready'))
  return { electron: electronOf(tab), tab, log: site.log, frames: frames as IsolatedFrames }
}
const text = ({ frames }: Opened, at = 0): string => frames.opened[at]?.document.querySelector('#text')?.textContent ?? ''
const run = async ({ electron }: Opened, id: number, code: string): Promise<unknown> => await electron.BrowserWindow.fromId(id)?.webContents.executeJavaScript(code)

describe('a data: page of a window that gives its page Node', () => {
  const DRAWS = `
    const { ipcRenderer } = require('electron')
    ipcRenderer.on('SET', (event, value, bytes) => {
      document.querySelector('#text').textContent = [value.detail, bytes.length, event.sender === ipcRenderer, event.ports.length].join(' ')
      ipcRenderer.send('drawn', { detail: value.detail }, new Map([['a', 1]]))
    })
    ipcRenderer.on('thanks', (_event, name) => { ipcRenderer.invoke('ask', name).then((answer) => ipcRenderer.send('answered', answer)) })
    ipcRenderer.invoke('nobody').catch((error) => ipcRenderer.send('refused', error.message))`

  it('draws from what main sends, answers it, and invokes main as any page does', async () => {
    const it = await start(`
      const bar = window.bar = new BrowserWindow({ webPreferences: ${JSON.stringify(NODE)} })
      ipcMain.on('drawn', (event, value, map) => { log(['drawn', value.detail, map.get('a'), event.sender === bar.webContents, event.senderFrame.url.slice(0, 5)].join(' ')); event.reply('thanks', 'bar') })
      ipcMain.handle('ask', async (event, name) => ({ name, from: event.sender.id }))
      ipcMain.on('answered', (_event, answer) => log('answered ' + JSON.stringify(answer)))
      ipcMain.on('refused', (_event, message) => log('refused ' + message))
      bar.webContents.on('ipc-message', (_event, channel) => log('heard ' + channel))
      const loading = bar.loadURL(${JSON.stringify(page(DRAWS))})
      bar.webContents.send('SET', { detail: 'Copying' }, new Uint8Array(3))
      await loading`)
    await until('the answer', () => it.log.some((line) => line.startsWith('answered')) && it.log.some((line) => line.startsWith('refused')))
    expect(text(it)).toBe('Copying 3 true 0')
    expect(it.log).toEqual(expect.arrayContaining(['drawn Copying 1 true data:', 'heard drawn', 'answered {"name":"bar","from":2}',
      "refused Error invoking remote method 'nobody': Error: No handler registered for 'nobody'"]))
    expect(it.frames.errors).toEqual([])
  })

  it('has ipcRenderer alone: every other module and member refuses by name, and so do sendSync and a value Electron does not carry', async () => {
    const it = await start(`await new BrowserWindow({ webPreferences: ${JSON.stringify(NODE)} }).loadURL(${JSON.stringify(page(''))})`)
    const said = async (code: string): Promise<unknown> => await run(it, 2, `(() => { try { return String(${code}) } catch (error) { return error.api ?? error.message } })()`)
    expect(await said('window.require === require && Object.keys(require("electron/renderer")).includes("ipcRenderer")')).toBe('true')
    expect([
      await said('require("fs")'), await said('require("node:child_process")'), await said('require("electron").shell.openExternal("http://other.test")'),
      await said('require("electron").webFrame.setZoomFactor(2)'), await said('require("electron").ipcRenderer.sendSync("now")'),
      await said('require("electron").ipcRenderer.send("now", () => {})'), await said('require("electron").remote')
    ]).toEqual(["require('fs')", "require('node:child_process')", 'shell.openExternal', 'webFrame.setZoomFactor', "ipcRenderer.sendSync('now')", 'An object could not be cloned.', 'undefined'])
    expect(await said('[typeof orivon, typeof process, typeof module]')).toBe('undefined,undefined,undefined')
  })

  it('moves the ports of a message, each way', async () => {
    const it = await start(`
      const { MessageChannelMain } = ${RUNTIME_GLOBAL}.runtime.require('electron')
      const bar = new BrowserWindow({ webPreferences: ${JSON.stringify(NODE)} })
      await bar.loadURL(${JSON.stringify(page("require('electron').ipcRenderer.on('port', (event, word) => { event.ports[0].postMessage(word + ' back') })"))})
      const { port1, port2 } = new MessageChannelMain()
      port1.on('message', ({ data }) => { log('port ' + data); port1.close() })
      port1.start()
      bar.webContents.postMessage('port', 'there and', [port2])`)
    await until('the port', () => it.log.includes('port there and back'))
  })
})

describe('what no page has', () => {
  it.each([
    ['no Node integration', {}],
    ['the preload\'s isolation kept', { nodeIntegration: true }],
    ['a sandbox', { ...NODE, sandbox: true }]
  ])('a window with %s: no require, and what its page writes on its port reaches nobody', async (_name, preferences) => {
    const ports = new Set<NodePort>()
    const { postMessage } = NodePort.prototype
    vi.spyOn(NodePort.prototype, 'postMessage').mockImplementation(function (this: NodePort, value: { say?: string }, ...rest) {
      if (value.say === 'dom') ports.add(this)
      postMessage.call(this, value, ...rest)
    })
    const it = await start(`
      ipcMain.on('forged', () => log('forged'))
      ipcMain.handle('forged', () => log('forged'))
      await new BrowserWindow({ webPreferences: ${JSON.stringify(preferences)} }).loadURL(${JSON.stringify(page(''))})`)
    expect(await run(it, 2, 'typeof require')).toBe('undefined')
    expect(ports.size).toBe(1)
    for (const port of ports) {
      port.postMessage({ say: 'send', channel: 'forged', args: [] })
      port.postMessage({ say: 'invoke', id: 99, channel: 'forged', args: [] })
    }
    expect(await run(it, 2, '1 + 1')).toBe(2)
    expect(it.log).not.toContain('forged')
  })

  it('hears its own window alone, and a document that greets the tab without the agent\'s key is given nothing', async () => {
    const hears = page("require('electron').ipcRenderer.on('word', (_event, word) => { document.querySelector('#text').textContent += word })")
    const it = await start(`
      for (const word of ['two', 'three']) await new BrowserWindow({ webPreferences: ${JSON.stringify(NODE)} }).loadURL(${JSON.stringify(hears)})`)
    const { fromId } = it.electron.BrowserWindow
    fromId(3)?.webContents.send('word', 'three')
    await until('the word', () => text(it, 1) === 'three')
    expect(text(it, 0)).toBe('')
    const forged: unknown[] = []
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => { forged.push(data) }
    const element = [...it.tab.document.querySelectorAll('iframe[sandbox]')].at(-1) as HTMLIFrameElement
    for (const word of [true, '', undefined]) it.tab.view.dispatchEvent(Object.assign(new it.tab.view.Event('message'), { data: { [HELLO]: word }, source: element.contentWindow, ports: [port2] }))
    fromId(3)?.webContents.send('word', ' again')
    await until('the second word', () => text(it, 1) === 'three again')
    expect(forged).toEqual([])
    port1.close()
  })

  it('a page that has gone hears nothing: the one loaded in its place does', async () => {
    const hears = page("require('electron').ipcRenderer.on('word', (_event, word) => { document.querySelector('#text').textContent += word })")
    const it = await start(`
      const bar = new BrowserWindow({ webPreferences: ${JSON.stringify(NODE)} })
      for (const word of ['one', 'two']) { await bar.loadURL(${JSON.stringify(hears)}); bar.webContents.send('word', word); await new Promise((resolve) => setTimeout(resolve, 50)) }`)
    expect([text(it, 0), text(it, 1)]).toEqual(['one', 'two'])
  })
})
