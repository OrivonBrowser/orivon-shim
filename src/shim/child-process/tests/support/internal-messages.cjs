'use strict'
// One exchange, two runs: Node forks this file as a real child, and the test runs `child` in a forked Worker and
// `parent` in the page. Each side records what it heard on `message` and on `internalMessage`.

const SENT = [{ cmd: 'NODE_A', n: 1 }, { cmd: 'NODE_' }, { cmd: 'plain' }, { cmd: 'NODE_B' }, { cmd: 1 }, 'text', { cmd: 'NODE_C', handle: undefined }]

/** The child's half: sends the messages, and reports what it heard once the parent says it is done. */
function child (proc) {
  const seen = []
  proc.on('message', (message) => {
    if (message !== null && typeof message === 'object' && message.done === true) { proc.send({ seen }); return }
    seen.push(['message', message])
  })
  proc.on('internalMessage', (message) => { seen.push(['internalMessage', message]) })
  for (const message of SENT) proc.send(message)
}

/** The parent's half: sends the same messages, then asks the child what it heard; `done` takes both lists. */
function parent (forked, done) {
  const heard = []
  forked.on('internalMessage', (message) => { heard.push(['internalMessage', message]) })
  forked.on('message', (message) => {
    if (message !== null && typeof message === 'object' && message.seen !== undefined) { done({ heard, childSaw: message.seen }); return }
    heard.push(['message', message])
  })
  for (const message of SENT) forked.send(message)
  forked.send({ done: true })
}

module.exports = { child, parent }

if (require.main === module) child(process)
