// The test files whose reference is the machine that runs them. The shim presents itself as Node on Linux
// (`process.platform`, dash and GNU tools, Linux error numbers, a case-sensitive disk with hard links and socket files),
// so a test that compares it with the real Node, shell or disk is only right on Linux. A file says so with the line
// below, and vitest.config.ts leaves such files out everywhere else.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const LINUX_REFERENCE = '// Reference: Node on Linux.'

/** Whether a test file's text carries the marker, on a line of its own. */
export const isMarked = (text: string): boolean => text.split(/\r?\n/).includes(LINUX_REFERENCE)

/** The marked test files under `root`'s `src/` and `scripts/`, each as a path from `root` with forward slashes. */
export function linuxReferenceTests (root: string): string[] {
  return ['src', 'scripts'].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.test.ts') && isMarked(readFileSync(join(root, folder, name), 'utf8')))
    .map((name) => `${folder}/${name.replaceAll('\\', '/')}`))
    .sort()
}

/** What a run on `platform` leaves out. */
export const leftOut = (root: string, platform: string): string[] => platform === 'linux' ? [] : linuxReferenceTests(root)
