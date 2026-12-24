// The folders, and the one file, the shim keeps at the site's root for itself. No listing, walk or watch of the root shows
// one, so this list is the one place a new one is named. A leaf.

export const ROOT_INDEX_DIR = '.orivon-shim-root'

/** The WASIX host's `/etc/machine-id`, which a program may read there and nowhere else. */
export const MACHINE_ID_FILE = '.orivon-shim-machine-id'

export const SHIM_FOLDERS: ReadonlySet<string> = new Set([ROOT_INDEX_DIR, '.orivon-shim-links', '.orivon-shim-sync', MACHINE_ID_FILE])

/** Whether `path`, from the site's root, is one of them or inside one, in whatever case it is written: a disk may not tell cases apart. */
export function isShimFolder (path: string): boolean {
  return SHIM_FOLDERS.has((path.split('/', 1)[0] as string).toLowerCase())
}
