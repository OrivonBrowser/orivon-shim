// `contentTracing` of the real Electron: what it refuses and in which words, what it answers, and the shape of the
// events a trace reader looks for. Times, ids and process numbers differ by run and are left out.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const attempt = async (run) => {
  try {
    const value = await run()
    return value === undefined ? 'resolves' : value
  } catch (error) {
    return [error.constructor.name, error.message]
  }
}

module.exports = async ({ app, contentTracing, BrowserWindow }) => {
  const server = http.createServer((request, response) => {
    const script = request.url === '/s.js'
    response.setHeader('content-type', script ? 'text/javascript' : 'text/html')
    response.end(script ? '1' : '<script src=/s.js></script><p>x')
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const temporary = (file) => file.replace(app.getPath('temp'), '<temp>').replace(/(Chromium\.)[^/]{6}$/, '$1XXXXXX')
  const value = { options: {} }
  value.stopWithoutStart = await attempt(() => contentTracing.stopRecording())
  value.usageIdle = await contentTracing.getTraceBufferUsage()
  for (const [name, options] of [['nothing', undefined], ['string', 'x'], ['array', ['blink']]]) value.options[name] = await attempt(() => contentTracing.startRecording(options))
  await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'blink.user_timing', 'loading'] })
  value.startTwice = await attempt(() => contentTracing.startRecording({ included_categories: ['*'] }))
  const window = new BrowserWindow({ show: false })
  await window.loadURL(`http://127.0.0.1:${server.address().port}/`)
  await window.webContents.executeJavaScript("performance.mark('mk'); performance.mark('a'); performance.measure('meas', 'a'); console.timeStamp('ts'); new Promise((resolve) => setTimeout(resolve, 200))")
  value.usageValue = (await contentTracing.getTraceBufferUsage()).value
  const target = path.join(app.getPath('temp'), 'trace.json')
  value.stopWithPath = temporary(await contentTracing.stopRecording(target))
  value.stopTwice = await attempt(() => contentTracing.stopRecording(target))
  const file = JSON.parse(fs.readFileSync(target, 'utf8'))
  value.top = Object.keys(file)
  value.traceConfig = 'trace-config' in file.metadata
  value.captureTime = String(file.metadata['trace-capture-datetime']).replace(/\d+/g, 'N')
  value.events = {}
  for (const name of ['mk', 'meas', 'TimeStamp', 'MarkDOMContent', 'MarkLoad', 'navigationStart', 'ResourceSendRequest', 'ResourceReceiveResponse', 'ResourceFinish']) {
    value.events[name] = file.traceEvents.filter((each) => each.name === name && (name !== 'navigationStart' || each.args.data?.documentLoaderURL)).reduce((seen, each) => {
      seen[each.ph] ??= { cat: each.cat, scope: each.s ?? null, id2: each.id2 !== undefined, args: Object.keys(each.args).sort(), data: Object.keys(each.args.data ?? {}).sort() }
      return seen
    }, {})
  }
  await contentTracing.startRecording({})
  value.stopWithoutPath = temporary(await contentTracing.stopRecording())
  await contentTracing.startRecording({})
  value.stopWhereNothingCanBeWritten = await attempt(() => contentTracing.stopRecording('/nonexistent/dir/trace.json'))
  server.close()
  return value
}
