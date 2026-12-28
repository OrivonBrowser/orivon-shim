// The address of the script that is running, for page code of the shim that loads a file beside it. Only a script
// element is believed: any element with `name="currentScript"` answers `document.currentScript` in its place. No
// imports, on purpose: an injected file reads this while the bundle's script is first evaluated. The bundler writes
// the same rule into what it generates (bundler/program-identity.ts).

export function currentScriptSrc (): string | undefined {
  const script = (globalThis as { document?: { currentScript?: { tagName?: unknown, src?: string } | null } }).document?.currentScript
  return typeof script?.tagName === 'string' && script.tagName.toUpperCase() === 'SCRIPT' ? script.src : undefined
}
