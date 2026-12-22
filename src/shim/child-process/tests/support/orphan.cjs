'use strict'
// A child that starts a detached child of its own, `unref`s it and ends: the second goes on. `mark` is how a side says it did.

function program (proc, mods) {
  const { fork, mark, file } = mods
  if (proc.argv[2] === 'grandchild') {
    setTimeout(() => mark(proc.argv[3]), 400)
    return
  }
  const grandchild = fork(file, ['grandchild', proc.argv[3] ?? ''], { detached: true, stdio: 'ignore' })
  grandchild.unref()
  grandchild.channel?.unref()
  proc.send?.({ pid: grandchild.pid > 0 })
}

module.exports = { program }

if (require.main === module) program(process, { fork: require('child_process').fork, mark: (path) => require('fs').writeFileSync(path, 'ran'), file: __filename })
