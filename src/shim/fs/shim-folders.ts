// The folders the shim keeps at the site's root for itself. No listing, walk or watch of the root shows one, so this list is
// the one place a new one is named. A leaf.

export const ROOT_INDEX_DIR = '.orivon-shim-root'

export const SHIM_FOLDERS: ReadonlySet<string> = new Set([ROOT_INDEX_DIR, '.orivon-shim-links', '.orivon-shim-sync'])
