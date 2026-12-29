// The shell, utilities and font the package carries (../wasix/programs/), for a build to lay beside a site's pages. A
// WASIX program that asks for one the site does not ship fetches it from `/orivon-programs/`, only then, so a site that
// never does downloads nothing. Their licences go with them, as distributing them asks.

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROGRAMS_FOLDER = 'orivon-programs'

const SOURCE = fileURLToPath(new URL('../wasix/programs/', import.meta.url))

/**
 * A compressed file is served as `.gzip`: the page inflates it itself, and a site's build takes a `.gz` for a copy of a plain
 * file beside it, which a gateway hands back as it is.
 */
export const servedName = (file: string): string => file.replace(/\.gz$/, '.gzip')

/** Each file to serve, by its path below the site's root and where it is here. */
export function listPackaged (): readonly { readonly name: string, readonly path: string }[] {
  if (!existsSync(SOURCE)) return []
  return readdirSync(SOURCE).filter((file) => file.endsWith('.gz') || file.startsWith('LICENSE.'))
    .map((file) => ({ name: `${PROGRAMS_FOLDER}/${servedName(file)}`, path: join(SOURCE, file) }))
}

/** True for a module that gives a site `child_process`, or `startProgram` alone, in the sources and in dist/: a site that holds it can start a program. */
export const holdsChildProcess = (file: string): boolean => /[\\/](?:dist[\\/](?:node|cjs)[\\/](?:child_process|programs)\.[cm]?js|shim[\\/]child-process[\\/](?:spawn|page-program)\.ts)$/.test(file)
