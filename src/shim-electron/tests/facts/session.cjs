// What `will-download`, `fromPath`, `setProxy` and `clearStorageData` do, which the type file does not say.
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

module.exports = async ({ session, app }, { page, wait }) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-facts-download-'))
  const run = async (name, start, prepare) => {
    const events = []
    const seen = await new Promise((resolve) => {
      const out = { events }
      const timer = setTimeout(() => resolve({ ...out, timedOut: true }), 8000)
      session.defaultSession.once('will-download', (event, item, contents) => {
        const read = () => ({
          state: item.getState(), filename: item.getFilename(), mime: item.getMimeType(), total: item.getTotalBytes(),
          received: item.getReceivedBytes(), disposition: item.getContentDisposition(), savePath: path.basename(item.getSavePath()),
          gesture: item.hasUserGesture(), url: item.getURL().slice(0, 5), chain: item.getURLChain().length,
          paused: item.isPaused(), canResume: item.canResume(), percent: item.getPercentComplete()
        })
        out.contents = contents === null ? 'null' : contents === undefined ? 'undefined' : 'webContents'
        out.first = read()
        item.setSavePath(path.join(folder, name))
        item.on('updated', (_e, state) => { if (events.at(-1) !== `updated:${state}`) events.push(`updated:${state}`) })
        item.once('done', (_e, state) => { clearTimeout(timer); resolve({ ...out, done: state, last: read() }) })
        prepare?.(event, item)
        if (event.defaultPrevented) setTimeout(() => { clearTimeout(timer); resolve({ ...out, prevented: true, after: item.isDestroyed?.() ?? null }) }, 500)
      })
      start()
    })
    return seen
  }
  const window = await page('<!doctype html><title>d</title><body>')
  const js = (code) => window.webContents.executeJavaScript(code)
  const click = (attrs) => js(`(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['hello'], { type: 'text/plain' })); a.download = ${JSON.stringify(attrs)}; document.body.appendChild(a); a.click(); URL.revokeObjectURL(a.href) })()`)
  // Each step says where it is, and none waits for ever.
  const answers = {}
  const bounded = (name, promise) => { process.stderr.write(`step ${name}\n`); return Promise.race([promise, wait(8000).then(() => 'timed out')]) }
  await js("sessionStorage.setItem('s', '1'); localStorage.setItem('l', '1'); 1")
  await session.defaultSession.clearStorageData()
  answers.afterClear = await js('({ session: sessionStorage.getItem("s"), local: localStorage.getItem("l") })')
  answers.blob = await bounded('blob', run('one.txt', () => { click('note.txt') }))
  answers.fromContents = await bounded('fromContents', run('two.txt', () => { window.webContents.downloadURL('data:text/plain,hi') }))
  answers.fromSession = await bounded('fromSession', run('three.txt', () => { session.defaultSession.downloadURL('data:text/plain,hi') }))
  answers.prevented = await bounded('prevented', run('four.txt', () => { click('no.txt') }, (event) => event.preventDefault()))
  answers.cancelled = await bounded('cancelled', run('five.txt', () => { click('c.txt') }, (_event, item) => item.cancel()))
  const failure = (fn) => { try { const s = fn(); return { persistent: s.isPersistent(), storagePath: s.storagePath === null ? null : 'path' } } catch (error) { return { error: error.message } } }
  answers.fromPath = {
    empty: failure(() => session.fromPath('')),
    relative: failure(() => session.fromPath('a/b')),
    absolute: failure(() => session.fromPath(path.join(folder, 'profile'))),
    same: session.fromPath(path.join(folder, 'profile')) === session.fromPath(path.join(folder, 'profile') + '/'),
    memory: session.fromPartition('m').storagePath
  }
  const proxy = async (config) => { try { return { value: String(await session.fromPartition('proxy').setProxy(config)) } } catch (error) { return { error: error.message } } }
  answers.setProxy = { empty: await proxy({}), direct: await proxy({ mode: 'direct' }), system: await proxy({ mode: 'system' }) }
  await wait(100)
  fs.rmSync(folder, { recursive: true, force: true })
  return answers
}
