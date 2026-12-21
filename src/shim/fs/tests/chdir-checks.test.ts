// `process.chdir` asks the synchronous fs whether the folder is there, as Node's does: the error is Node's ENOENT or ENOTDIR,
// worded with the old and the new directory. Where the realm has no synchronous channel (or no `fs` loaded), the folder is taken
// as given, which the working-directory tests rely on. Held beside Node's own `process.chdir` over a real folder.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { loadShim, unloadShim } from './support/shim-on-disk.js'
import { asLinuxErrno, linuxErrno } from '../../tests/support/linux-errno.js'

afterEach(unloadShim)

function pageProcess (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

/** What `chdir(directory)` raised, as name, code, errno, syscall, and the message with the starting directory taken out. */
function raised (proc: Pick<ShimProcess, 'chdir' | 'cwd'>, directory: string): string {
  const start = proc.cwd()
  try {
    proc.chdir(directory)
  } catch (error) {
    const { name, code, errno, syscall, message } = error as Error & { code?: string, errno?: number, syscall?: string }
    return [name, code, errno, syscall, message.replace(start, '<start>')].join(' | ')
  }
  return 'did not throw'
}

/**
 * What a Node child answered for `chdir`, as Node on Linux would. Node on Windows numbers ENOENT -4058, cannot tell a file
 * from a missing folder (it answers ENOENT for `file.txt`, where Linux says ENOTDIR) and writes the directory with backslashes.
 * The errno is the number Node on Linux gives that code; the file's answer is the one Linux gives, which the other hosts
 * (macOS answers it too) hold to Node's own, live. A Windows directory has its separators put back to '/'.
 */
const LINUX_FILE_ANSWER = `Error | ENOTDIR | ${String(linuxErrno('ENOTDIR'))} | chdir | ENOTDIR: not a directory, chdir '<start>' -> 'file.txt'`

function asLinuxAnswers (answers: string[]): string[] {
  if (process.platform === 'win32') {
    return answers.map((answer, at) => {
      if (at === 1) return LINUX_FILE_ANSWER
      if (answer.startsWith('ok ')) return answer.replace(/\\/g, '/')
      return answer.replace(/^(\w+) \| (\w+) \| (-\d+) /, (whole, name: string, code: string, errno: string) => `${name} | ${code} | ${String(asLinuxErrno(code, Number(errno)))} `)
    })
  }
  expect(answers[1], 'a file is ENOTDIR for Node on Linux and macOS').toBe(LINUX_FILE_ANSWER)
  return answers
}

describe('process.chdir over the synchronous fs', () => {
  it('moves to a folder that is there, refuses a missing one and a file as Node does, and keeps its directory when it refuses', async () => {
    const { disk } = await loadShim('worker')
    mkdirSync(join(disk.root, 'sub', 'deeper'), { recursive: true })
    writeFileSync(join(disk.root, 'file.txt'), 'x')
    const proc = pageProcess()

    const real = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-chdir-')))
    try {
      mkdirSync(join(real, 'sub'))
      writeFileSync(join(real, 'file.txt'), 'x')
      // The folder comes in as an argument of the script (the first after the script text), never as a part of it.
      const script = `const real = process.argv[1]; process.chdir(real); const out = []
        for (const directory of ['nothing', 'file.txt', 'sub/missing', 'sub', '..']) {
          try { out.push(process.chdir(directory) === undefined ? 'ok ' + process.cwd().replace(real, '<root>') : 'returned') } catch (error) { out.push([error.name, error.code, error.errno, error.syscall, error.message.replace(real, '<start>')].join(' | ')) }
        }
        console.log(JSON.stringify(out))`
      const node = asLinuxAnswers(JSON.parse(spawnSync(process.execPath, ['-e', script, real], { encoding: 'utf8' }).stdout) as string[])
      const here: string[] = []
      for (const directory of ['nothing', 'file.txt', 'sub/missing', 'sub', '..']) {
        const failure = raised(proc, directory)
        here.push(failure === 'did not throw' ? `ok ${proc.cwd().replace(VIRTUAL_ROOT, '<root>')}` : failure)
      }
      expect(here).toEqual(node)
    } finally {
      rmSync(real, { recursive: true, force: true })
    }
  })

  it('takes a folder as given where the realm has no synchronous fs to ask', async () => {
    await loadShim()
    const proc = pageProcess()
    proc.chdir('anywhere/below')
    expect(proc.cwd()).toBe(`${VIRTUAL_ROOT}/anywhere/below`)
  })
})
