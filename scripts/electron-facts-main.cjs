// The main process of one recording (record-electron-facts.ts), given the case file and the file to write. A case is a
// module whose export is `async (electron, tools) => value`; `tools.page(html)` serves the HTML from a local server and
// answers a window that has loaded it, and `tools.wait(ms)` waits. The value is written out as JSON.
const electron = require('electron')
const http = require('node:http')
const fs = require('node:fs')

const [casePath, out] = process.argv.slice(-2)
const { app, BrowserWindow } = electron

const tools = {
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms) }),
  async page (html = '<!doctype html><title>fact</title>', webPreferences = {}) {
    const server = http.createServer((request, response) => {
      response.setHeader('content-type', 'text/html; charset=utf-8')
      response.end(html)
    })
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const window = new BrowserWindow({ webPreferences })
    await window.loadURL(`http://127.0.0.1:${server.address().port}/`)
    return window
  }
}

app.on('window-all-closed', () => {})
// A case that needs schemes with privileges names them: Electron takes them only before `ready`.
const { privileged } = require(casePath)
if (privileged !== undefined) electron.protocol.registerSchemesAsPrivileged(privileged)
app.whenReady().then(async () => {
  const value = await require(casePath)(electron, tools)
  fs.writeFileSync(out, JSON.stringify({ electron: process.versions.electron, platform: process.platform, value }))
  app.exit(0)
}).catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`)
  app.exit(1)
})
