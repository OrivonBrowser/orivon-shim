// The programs and the font this package carries for a site that ships none: a shell at /bin/sh, the utilities of
// toybox in /bin and /usr/bin, and DejaVu Sans. The build of a site lays the files beside its pages (../../programs/,
// bundler/packaged-programs.ts); each is fetched only when a program first asks for it, and a site's own file at the
// same path, or a program of the same name at its root, always comes first.

import commands from '../../programs/commands.json'
import type { KernelOptions } from '../types.js'

export const PROGRAM_FOLDERS: readonly string[] = ['/bin', '/usr/bin']

const PROGRAMS: ReadonlyMap<string, string> = new Map(Object.entries(commands).flatMap(([file, names]) => names.map((name) => [name, file] as const)))

/** The name of the program that stands at `path`, where one of these does. */
export function packagedName (path: string): string | undefined {
  const at = path.lastIndexOf('/')
  const name = path.slice(at + 1)
  return PROGRAM_FOLDERS.includes(path.slice(0, at)) && PROGRAMS.has(name) ? name : undefined
}

/** What a listing of `folder` holds of these. */
export function packagedNames (folder: string): readonly string[] {
  return PROGRAM_FOLDERS.includes(folder) ? [...PROGRAMS.keys()] : []
}

/** The file that holds the program `name`. */
export const packagedProgramFile = (name: string): string => PROGRAMS.get(name)!

const reading = new WeakMap<KernelOptions, Map<string, Promise<Uint8Array | undefined>>>()

async function unpacked (bytes: Uint8Array): Promise<Uint8Array> {
  // A server may have undone the compression already, as `Content-Encoding` asks of it.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** The bytes of one of the carried files, or undefined where the site does not serve it: said once, with what to add. */
export async function packagedBytes (options: KernelOptions, file: string): Promise<Uint8Array | undefined> {
  let files = reading.get(options)
  if (files === undefined) reading.set(options, files = new Map())
  let found = files.get(file)
  if (found === undefined) {
    found = (async () => {
      const bytes = await options.packagedFile?.(file)
      if (bytes !== undefined) {
        const plain = await unpacked(bytes).catch(() => undefined)
        // A server that answers every path with its front page serves no file here.
        if (plain !== undefined && plain[0] !== 0x3c) return plain
      }
      console.warn(`orivon WASIX host: a program asked for ${file}, which this site does not serve. Add @orivon/shim/vite, @orivon/shim/webpack or the esbuild plugin of @orivon/shim to the site's build, or copy node_modules/@orivon/shim/src/shim/wasix/programs/ to the site's /orivon-programs/, or name the folder with the programs option of spawn.`)
      return undefined
    })()
    files.set(file, found)
  }
  return await found
}
