// What the bundle's script was loaded from, for worker/launch-file.ts: a classic script names itself only while it
// is first evaluated, which an injected file is. A Worker has no `document`, and its `location` is the script's.
export const __orivonBundleUrl = (globalThis as { document?: { currentScript?: { src?: string } } }).document?.currentScript?.src || globalThis.location?.href
