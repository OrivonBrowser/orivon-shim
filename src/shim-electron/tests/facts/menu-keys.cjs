// How a key reaches the application menu in Electron on Linux: after `before-input-event` and the page's own listeners,
// what a text field or a `contenteditable` keeps for itself, what a role's accelerator does there, and what
// `isMenuBarVisible` answers after each thing an app asks of the bar.
module.exports = async ({ app, Menu, BrowserWindow }, { page, wait }) => {
  const out = {}
  const ran = []
  const item = (label, accelerator, more = {}) => ({ label, accelerator, click: () => ran.push(label), ...more })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '&File', submenu: [item('Ctrl+K', 'Ctrl+K'), item('Enter', 'Enter'), item('Tab', 'Tab'), item('A', 'A'), item('Ctrl+Y', 'Ctrl+Y'),
      item('Ctrl+V', 'Ctrl+V'), item('Ctrl+Z', 'Ctrl+Z'), item('Shift+Tab', 'Shift+Tab'), item('Shift+Left', 'Shift+Left'),
      item('Ctrl+Delete', 'Ctrl+Delete'), item('PageDown', 'PageDown'), item('Shift+Insert', 'Shift+Insert'), item('F10', 'F9'),
      { role: 'delete', accelerator: 'F2' }, { role: 'selectAll', accelerator: 'F3' }, { role: 'undo', accelerator: 'F4' }] }
  ]))
  const html = '<!doctype html><title>keys</title><body><input id=i><textarea id=t></textarea><div id=e contenteditable>hello</div><p id=p tabindex=0>plain text</p>' +
    '<script>window.seen=[];window.stop="";addEventListener("keydown",(e)=>{seen.push("page "+e.key);if(stop==="prevent")e.preventDefault();if(stop==="propagation")e.stopPropagation()})</script>'
  const window = await page(html)
  window.focus()
  await wait(300)
  const contents = window.webContents
  const run = (code) => contents.executeJavaScript(code, true)
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    ran.push('before-input-event')
    if (out.block) event.preventDefault()
  })
  const send = async (combo) => {
    const parts = combo.split('+')
    const keyCode = parts.pop()
    const modifiers = parts.map((m) => m.toLowerCase() === 'ctrl' ? 'control' : m.toLowerCase())
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    const typed = { Enter: '\r', Tab: '\t' }[keyCode] ?? (keyCode.length === 1 ? keyCode.toLowerCase() : undefined)
    if (typed !== undefined && !modifiers.includes('control') && !modifiers.includes('alt')) contents.sendInputEvent({ type: 'char', keyCode: typed, modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    await wait(150)
  }
  const focus = (id, from = 2) => run(`(() => { const e = document.getElementById('${id}'); e.focus(); if ('value' in e) { e.value = ''; document.execCommand('insertText', false, 'hello'); e.setSelectionRange(${from}, 2) } else if (e.isContentEditable) { e.textContent = ''; document.execCommand('insertText', false, 'hello'); getSelection().collapse(e.firstChild, 2) } seen.length = 0 })()`)
  const state = (id) => run(`(() => { const e = document.getElementById('${id}'); const kept = document.activeElement === e ? '' : ' focus moved'; return JSON.stringify('value' in e ? e.value : e.textContent) + kept + ' sel ' + ('value' in e ? e.selectionEnd - e.selectionStart : getSelection().toString().length) })()`)
  const press = async (id, combo) => {
    await focus(id)
    ran.length = 0
    await send(combo)
    return `${ran.filter((name) => name !== 'before-input-event').join(',') || '-'}   ${await state(id)}`
  }

  await focus('p')
  ran.length = 0
  await send('Ctrl+K')
  out.order = [...ran.slice(0, 1), ...(await run('seen')).filter((s) => !s.endsWith('Control')), ...ran.slice(1)]
  await run('stop = "prevent"')
  out.pagePrevented = await press('p', 'Ctrl+K')
  await run('stop = "propagation"')
  out.pageStopped = await press('p', 'Ctrl+K')
  await run('stop = ""')
  out.block = true
  out.beforeInputPrevented = await press('p', 'Ctrl+K')
  out.block = false

  out.editable = {}
  for (const combo of ['Delete', 'Backspace', 'A', 'Left', 'Ctrl+A', 'Ctrl+K', 'Enter', 'Tab']) out.editable[combo] = await press('e', combo)
  out.field = {}
  for (const id of ['i', 't']) {
    for (const combo of ['Enter', 'Tab', 'Shift+Tab', 'Shift+Left', 'Ctrl+Delete', 'PageDown', 'Ctrl+Y', 'Ctrl+V', 'Shift+Insert', 'F2', 'F3', 'F4', 'F9']) {
      out.field[`${id} ${combo}`] = await press(id, combo)
    }
  }
  // A page where nothing was typed has nothing to undo.
  await contents.loadURL(contents.getURL())
  await wait(300)
  out.plain = {}
  for (const combo of ['Ctrl+Z', 'Ctrl+Y', 'Ctrl+V', 'Shift+Tab', 'Shift+Left', 'PageDown', 'Shift+Insert', 'F2', 'F3', 'Enter']) {
    await run('document.getElementById("p").focus()')
    ran.length = 0
    await send(combo)
    out.plain[combo] = ran.filter((name) => name !== 'before-input-event').join(',') || '-'
  }

  const visible = {}
  const look = async (name, one) => { await wait(200); visible[name] = [one.isMenuBarVisible(), one.isMenuBarAutoHide()] }
  const hiding = new BrowserWindow({ autoHideMenuBar: true })
  await look('autoHideAtCreation', hiding)
  hiding.setMenuBarVisibility(true)
  await look('autoHideThenShown', hiding)
  hiding.setMenuBarVisibility(false)
  await look('autoHideThenHidden', hiding)
  hiding.setAutoHideMenuBar(false)
  await look('hiddenThenAutoHideOff', hiding)
  const other = new BrowserWindow({ autoHideMenuBar: true })
  other.setAutoHideMenuBar(false)
  await look('autoHideOff', other)
  other.setAutoHideMenuBar(true)
  await look('autoHideOnWhileShown', other)
  other.setMenu(null)
  await look('setMenuNull', other)
  Menu.setApplicationMenu(null)
  const bare = new BrowserWindow()
  await look('noApplicationMenu', bare)
  out.visible = visible
  delete out.block
  return out
}
