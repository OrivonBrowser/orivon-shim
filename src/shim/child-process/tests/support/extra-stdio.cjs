'use strict'
// Descriptors past stderr, run twice: by a real Node child and by a forked Worker. `mods` gives the side's own modules.

function child (proc, mods) {
  const { fs, net } = mods
  proc.on('message', (message) => {
    if (message === 'write') {
      fs.writeSync(3, 'sync ')
      fs.write(3, 'callback', () => { proc.send({ wrote: true }) })
    } else if (message === 'read-stream') {
      let text = ''
      const input = fs.createReadStream(null, { fd: 3 })
      input.setEncoding('utf8')
      input.on('data', (data) => { text += data })
      input.on('end', () => { proc.send({ read: text }) })
    } else if (message === 'socket') {
      const pipe = new net.Socket({ fd: 4 })
      pipe.setEncoding('utf8')
      pipe.on('data', (data) => pipe.end(`echo ${data}`))
    }
  })
  proc.send('ready')
}

const heard = (emitter, want) => new Promise((resolve) => {
  const listener = (message) => {
    if (!want(message)) return
    emitter.off('message', listener)
    resolve(message)
  }
  emitter.on('message', listener)
})
const collect = (stream) => new Promise((resolve) => {
  let text = ''
  stream.setEncoding('utf8')
  stream.on('data', (data) => { text += data })
  stream.on('end', () => resolve(text))
})

/** The parent's half: each answers what a program observes. */
const scenarios = {
  async written (forked) {
    const wrote = heard(forked, (m) => m.wrote)
    const all = collect(forked.stdio[3])
    forked.send('write')
    await wrote
    forked.disconnect()
    const text = await all
    return { length: forked.stdio.length, none: forked.stdio[4] === null, text }
  },

  async read (forked) {
    const got = heard(forked, (m) => m.read !== undefined)
    forked.send('read-stream')
    forked.stdio[3].write('into ')
    forked.stdio[3].end('the child')
    return { read: (await got).read }
  },

  async socket (forked) {
    const pipe = forked.stdio[4]
    const all = collect(pipe)
    forked.send('socket')
    pipe.write('hello')
    return { text: await all, both: [typeof pipe.write, typeof pipe.on] }
  }
}

module.exports = { child, scenarios, next: heard }

if (require.main === module) child(process, { fs: require('fs'), net: require('net') })
