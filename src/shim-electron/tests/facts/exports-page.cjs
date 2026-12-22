// What a page's own `webContents` does when main finds, types and sends input, and what `webUtils` answers for a file.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HTML = `<!doctype html><title>find</title><p id=p>banana bandana</p><p style="display:none">banana</p><input id=i><input type=file id=f><button id=b>go</button>
<textarea id=t>abc</textarea><div style="height:4000px"></div><p>banana</p>
<script>
window.seen = []
for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'mousedown', 'mouseup', 'click', 'contextmenu', 'wheel', 'mousemove', 'dblclick']) {
  addEventListener(type, (e) => { window.seen.push([type, e.isTrusted, e.key, e.code, e.inputType, e.data, e.button, e.detail, e.shiftKey, e.ctrlKey, e.deltaY, e.clientX, e.clientY, e.target && e.target.id].map((v) => v === undefined ? null : v)) }, true)
}
</script>`

module.exports = async (electron, { page, wait }) => {
  const window = await page(HTML, { nodeIntegration: true, contextIsolation: false })
  window.setContentSize(600, 400)
  const contents = window.webContents
  const run = (code) => contents.executeJavaScript(code).catch((error) => { process.stderr.write('FAILED ' + code.slice(0, 200) + '\n'); throw error })
  contents.on('console-message', (e) => process.stderr.write('CONSOLE ' + e.message + '\n'))
  contents.focus()
  await wait(200)
  const value = {}

  const found = []
  contents.on('found-in-page', (event, result) => { found.push({ ...result, selectionArea: result.selectionArea ? 'rect' : null }) })
  const find = async (text, options) => {
    found.length = 0
    const id = contents.findInPage(text, options)
    await wait(1500)
    return { id, got: [...found] }
  }
  value.find = [
    await find('an', { findNext: true }),
    await find('an', { findNext: false }),
    await find('an', { findNext: false }),
    await find('an', { findNext: false, forward: false }),
    await find('BAN', { findNext: true }),
    await find('BAN', { findNext: true, matchCase: true }),
    await find('zzz', { findNext: true }),
    await find('banana')
  ]
  value.findEmpty = await (async () => { try { contents.findInPage(''); return 'ok' } catch (error) { return `${error.name}: ${error.message}` } })()
  contents.stopFindInPage('clearSelection')

  const events = async () => { const seen = await run('window.seen.splice(0)'); await wait(0); return seen }
  await run("document.getElementById('t').focus(); document.getElementById('t').setSelectionRange(1, 1); window.seen.length = 0")
  const inserted = contents.insertText('XY')
  value.insert = { promise: inserted instanceof Promise, answered: await inserted ?? null }
  value.insert.value = await run("document.getElementById('t').value")
  value.insert.events = await events()

  const send = async (focus, list) => {
    await run(`${focus}; window.seen.length = 0`)
    for (const event of list) contents.sendInputEvent(event)
    await wait(300)
    return await events()
  }
  const input = "{ const i = document.getElementById('i'); i.value = ''; i.focus() }"
  value.keys = await send(input, [{ type: 'keyDown', keyCode: 'a' }, { type: 'char', keyCode: 'a' }, { type: 'keyUp', keyCode: 'a' }])
  value.keyDownOnly = await send(input, [{ type: 'keyDown', keyCode: 'b' }])
  value.keyDownValue = await run("document.getElementById('i').value")
  value.shifted = await send(input, [{ type: 'keyDown', keyCode: 'A', modifiers: ['shift'] }, { type: 'char', keyCode: 'A', modifiers: ['shift'] }])
  value.enter = await send("document.getElementById('b').focus()", [{ type: 'keyDown', keyCode: 'Enter' }, { type: 'char', keyCode: 'Enter' }, { type: 'keyUp', keyCode: 'Enter' }])
  value.named = await send(input, ['Up', 'Escape', 'Backspace', 'Delete', 'Tab', 'F5', 'Space', 'PageDown', 'Return', 'Plus', '1'].map((keyCode) => ({ type: 'keyDown', keyCode })))
  await run('scrollTo(0, 0); document.activeElement.blur()')
  await wait(200)
  const at = await run("(() => { const r = document.getElementById('b').getBoundingClientRect(); return { x: Math.round(r.x + 3), y: Math.round(r.y + 3) } })()")
  value.button = at
  value.click = await send('void 0', [{ type: 'mouseDown', ...at, button: 'left', clickCount: 1 }, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 }])
  value.rightClick = await send('void 0', [{ type: 'mouseDown', ...at, button: 'right', clickCount: 1 }, { type: 'mouseUp', ...at, button: 'right', clickCount: 1 }])
  value.doubleClick = await send('void 0', [{ type: 'mouseDown', ...at, button: 'left', clickCount: 2 }, { type: 'mouseUp', ...at, button: 'left', clickCount: 2 }])
  value.wheel = await send('void 0', [{ type: 'mouseWheel', x: 50, y: 50, deltaX: 0, deltaY: -120 }])
  value.wheelScrolled = await run('scrollY > 0')
  value.move = await send('void 0', [{ type: 'mouseMove', x: 30, y: 30 }])

  await run('scrollTo(0, 0)')
  contents.scrollToBottom()
  await wait(400)
  value.bottom = await run('Math.abs(scrollY - (document.documentElement.scrollHeight - innerHeight)) < 2')
  contents.scrollToTop()
  await wait(400)
  value.top = await run('scrollY')

  const file = path.join(os.tmpdir(), `electron-facts-file-${process.pid}.txt`)
  fs.writeFileSync(file, 'hello')
  contents.debugger.attach()
  const { root } = await contents.debugger.sendCommand('DOM.getDocument')
  const { nodeId } = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#f' })
  await contents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] })
  contents.debugger.detach()
  value.webUtils = await run(`(() => {
    const { webUtils } = require('electron')
    const at = (value) => { try { return { value: webUtils.getPathForFile(value) } } catch (error) { return { threw: error.name + ': ' + error.message } } }
    const picked = document.getElementById('f').files[0]
    return {
      picked: at(picked).value === ${JSON.stringify(file)},
      sliced: at(picked.slice(0, 1)),
      constructed: at(new File(['a'], 'a.txt')),
      blob: at(new Blob(['a'])),
      string: at('a'),
      nothing: at(undefined)
    }
  })()`)
  fs.rmSync(file, { force: true })

  value.zoomMode = contents.getZoomMode?.() ?? null
  value.printers = (await contents.getPrintersAsync()).length
  return value
}
