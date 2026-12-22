/**
 * Fails the build if a global Orivon installs into an app's main world is
 * locked against replacement.
 *
 * Orivon's ADR-0021. A page global standing in for a platform or Node global carries
 * that platform's own descriptor, so an app can replace, wrap or shadow it
 * exactly as it could in a browser. A locked one is not a small divergence:
 * strict mode forbids an own property shadowing a non-writable inherited
 * one, so a bundle using the surrogate-global pattern common to ponyfills
 * dies mid-evaluation with nothing naming the cause. The guard exists
 * because that lock arrived by copy-paste from `window.orivon`'s own,
 * deliberate lock, and the same paste is available to the next global.
 *
 * SCOPE: the directories whose code can reach a page's global object. It
 * reads the descriptors of `Object.defineProperty`, `Reflect.defineProperty`
 * and `Object.defineProperties` and nothing else -- `Object.freeze` is left
 * alone, being a legitimate way to seal a capability object that hangs beneath
 * the allowlisted `orivon`. Regex, not an AST: a guard here imports `node:*`
 * builtins only, and `typescript@7` is the Go port, whose `createSourceFile`
 * does not exist.
 *
 * A call it cannot read -- a computed name, a descriptor map held in a variable,
 * a target that is not a plain identifier -- fails, with one way out: when its
 * target is not a page global (`target`, `window`, `globalThis`, `self`), a
 * `// orivon:locked-global -- <why>` directly above it records the exemption
 * and its reason. A call on a page global that it cannot read always fails.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isInvokedDirectly, trackedFiles } from './cli.mjs'

/** Directories whose code can write to a page's global object. */
export const SCANNED_DIRECTORIES = ['src/shim/', 'src/shim-electron/']

// Other projects' code bundled by a script, which runs in the shell's Worker and installs on no page global. Its minified
// defines name no property the rule can read; a generated `.json` bundle is not read either.
const THIRD_PARTY_BUNDLES = new Set(['src/shim/shell/engine.generated.mjs'])

/**
 * Names Orivon owns outright rather than borrowing from the platform. The
 * rule does not reach them: nothing tries to shadow `orivon`, the platform
 * sets no contract for its shape, and locking it costs an app nothing.
 */
export const ORIVON_OWN_GLOBALS = new Set(['orivon'])

/**
 * Identifiers that name a page's global object at an install site. A
 * descriptor on one of these must set BOTH `writable` and `configurable`
 * true explicitly, because both default to false when omitted -- writing
 * `{ value: f }` locks a global exactly as `{ writable: false }` does, and
 * the guard would be trivially evadable if it only read what was written.
 */
const GLOBAL_TARGETS = new Set(['target', 'window', 'globalThis', 'self'])

/**
 * `// orivon:locked-global -- <why>`. The reason is the whole mechanism,
 * a bare pragma would make the exemption free, and an exemption that costs
 * nothing stops meaning anything.
 */
const PRAGMA = /orivon:locked-global/
const PRAGMA_WITH_REASON = /orivon:locked-global\s*--\s*(\S.*?)\s*$/

const SOURCE_EXTENSION = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/
const DECLARATION_FILE = /\.d\.ts$/

/**
 * The calls it reads. `one` takes `(target, name, descriptor)`, `many` takes
 * `(target, { name: descriptor, ... })`.
 */
const CALLS = [
  { text: 'Object.defineProperty(', many: false },
  { text: 'Reflect.defineProperty(', many: false },
  { text: 'Object.defineProperties(', many: true }
]

/** True once the descriptor says so in as many words. */
const EXPLICIT_FALSE = /\b(writable|configurable)\s*:\s*false\b/
const WRITABLE_TRUE = /\bwritable\s*:\s*true\b/
const CONFIGURABLE_TRUE = /\bconfigurable\s*:\s*true\b/

/**
 * Replaces every comment's CONTENT with spaces, keeping newlines and total
 * length. Parsing then cannot be confused by a commented-out example, while
 * every offset still maps to the line it came from -- which is what lets the
 * pragma below be read off the untouched original.
 */
export function blankComments (text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const two = text.slice(i, i + 2)
    if (two === '//') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++ }
      continue
    }
    if (two === '/*') {
      while (i < text.length && text.slice(i, i + 2) !== '*/') { out += text[i] === '\n' ? '\n' : ' '; i++ }
      out += '  '
      i += 2
      continue
    }
    out += text[i]
    i++
  }
  return out
}

/** The argument text between a call's `(` and its matching `)`, or undefined if unbalanced. */
function argumentsAt (text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') {
      depth--
      if (depth === 0) return text.slice(open + 1, i)
    }
  }
  return undefined
}

/**
 * `text` cut at the commas outside every bracket and string, or undefined when
 * a bracket or a string never closes: a call it cannot cut is one it cannot read.
 */
function splitTopLevel (text) {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quote !== null) {
      if (char === '\\') i++
      else if (char === quote) quote = null
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '(' || char === '[' || char === '{') {
      depth++
    } else if (char === ')' || char === ']' || char === '}') {
      depth--
      if (depth < 0) return undefined
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  if (quote !== null || depth !== 0) return undefined
  parts.push(text.slice(start))
  return parts
}

const ARGUMENTS = /^\s*([A-Za-z_$][\w$]*)\s*,\s*(['"`])([^'"`]*)\2\s*,\s*([\s\S]*)$/

/**
 * `Object.defineProperty(target, Symbol.for('...'), descriptor)` -- a second
 * property-key shape ADR-0021 never reaches: the rule exists so an app can
 * ponyfill a PLATFORM global by its ordinary string name, exactly as it
 * could in a browser (ARGUMENTS above is that shape). A registered symbol is
 * not a name anything in the wild shadows, requires the caller to already
 * hold (or `Symbol.for`) the exact same string to ever reach the property at
 * all, and was never a platform global to begin with -- so locking it costs
 * an app nothing the rule is there to protect. Matched separately from
 * ARGUMENTS, which requires a quoted literal in that position and would
 * otherwise read this call as unparsed (the guard's own fail-closed rule for
 * anything it cannot read).
 */
const SYMBOL_ARGUMENTS = /^\s*([A-Za-z_$][\w$]*)\s*,\s*Symbol\.for\(\s*(['"`])([^'"`]*)\2\s*\)\s*,\s*([\s\S]*)$/

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** One `name: descriptor` of a descriptor map: the name a plain identifier or a quoted literal. */
const MAP_ENTRY = /^\s*(?:([A-Za-z_$][\w$]*)|(['"`])([^'"`]*)\2)\s*:\s*([\s\S]*?)\s*$/

/** An identifier that names a page global and is not a member (`event.target` is a property, not the global). */
const GLOBAL_TARGET_WORD = new RegExp(`(?<![\\w$.])(?:${[...GLOBAL_TARGETS].join('|')})(?![\\w$])`)

/** A short, one-line form of source text, to name what a call could not be read for. */
function shorten (text) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 40 ? `${flat.slice(0, 37)}...` : flat
}

/**
 * What one call holds, read from its argument text: `entries` (each
 * `{ target, property, descriptor }` it defines), `skip` (a shape this rule does
 * not reach), or `unread` with what it could not read and `exemptable`, whether
 * a pragma may clear it. Only a call whose target it could cut out and found not
 * to name a page global is exemptable: whatever it cannot read on a page global
 * stays a failure.
 */
function readCall (args, many) {
  if (args === undefined) return { unread: true, what: '(unbalanced)', exemptable: false }
  const parts = splitTopLevel(args)
  const target = parts?.[0]?.trim() ?? ''
  const unread = {
    unread: true,
    what: shorten(parts?.[1] ?? args),
    exemptable: parts !== undefined && target !== '' && !GLOBAL_TARGET_WORD.test(target)
  }

  if (!many) {
    if (SYMBOL_ARGUMENTS.test(args)) return { skip: true } // see SYMBOL_ARGUMENTS's own doc
    const parsed = ARGUMENTS.exec(args)
    if (parsed === null) return unread
    return { entries: [{ target: parsed[1], property: parsed[3], descriptor: parsed[4] }] }
  }

  const map = (parts?.[1] ?? '').trim()
  if (parts === undefined || !IDENTIFIER.test(target) || !map.startsWith('{') || !map.endsWith('}')) return unread
  if (parts.slice(2).some((rest) => rest.trim() !== '')) return unread
  const items = splitTopLevel(map.slice(1, -1))
  if (items === undefined) return unread
  const entries = []
  for (const item of items) {
    if (item.trim() === '') continue // a trailing comma
    const entry = MAP_ENTRY.exec(item)
    if (entry === null) return unread // a computed name, a shorthand, a spread, a method
    entries.push({ target, property: entry[1] ?? entry[3], descriptor: entry[4] })
  }
  return { entries }
}

/**
 * Whether this call locks a global, given its target, property name and
 * descriptor text. Two independent triggers, because a lock can be written
 * either way round: an explicit `false` anywhere in these directories, or a
 * descriptor on a global target that fails to say `true` for both.
 */
function violation (targetName, propName, descriptor) {
  if (ORIVON_OWN_GLOBALS.has(propName)) return undefined
  if (EXPLICIT_FALSE.test(descriptor)) return 'the descriptor locks it explicitly'
  if (!GLOBAL_TARGETS.has(targetName)) return undefined
  if (WRITABLE_TRUE.test(descriptor) && CONFIGURABLE_TRUE.test(descriptor)) return undefined
  return 'a descriptor on a global must set writable and configurable true explicitly; both default to false'
}

/** The pragma governing the call at `line`, read off the unmodified source: `undefined` (none), `null` (no reason), or the reason. */
function pragmaAbove (lines, line) {
  for (let i = line - 2; i >= 0; i--) {
    const text = lines[i] ?? ''
    if (PRAGMA.test(text)) return PRAGMA_WITH_REASON.exec(text)?.[1] ?? null
    const trimmed = text.trim()
    if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
    return undefined
  }
  return undefined
}

/**
 * @param {string} root Directory to check, typically the repo root.
 * @returns {{ ok: boolean, offenders: Array<{file: string, line: number, property: string, reason: string}>,
 *   unjustified: Array<{file: string, line: number, property: string}>,
 *   exempted: Array<{file: string, line: number, property: string, reason: string}>,
 *   unparsed: Array<{file: string, line: number}>,
 *   unreadable: Array<{file: string, error: string}>, error?: string }}
 *   Every array sorted by path then line. `unparsed` is a call this guard
 *   could not read -- a computed property name, a descriptor map in a variable,
 *   an unbalanced paren -- and it FAILS, because a call it cannot read is one
 *   it cannot clear. The one exception is such a call on something that is not
 *   a page global with a reasoned pragma above it: that is `exempted` (its
 *   `property` is the text it could not read), and a bare pragma is
 *   `unjustified`.
 */
export function checkPageGlobals (root) {
  const offenders = []
  const unjustified = []
  const exempted = []
  const unparsed = []
  const unreadable = []

  let files
  try {
    files = trackedFiles(root)
  } catch (err) {
    return {
      ok: false,
      offenders,
      unjustified,
      exempted,
      unparsed,
      unreadable,
      error: `could not list git-tracked files under ${root}: ${err.message}`
    }
  }

  for (const file of files) {
    if (!SCANNED_DIRECTORIES.some((dir) => file.startsWith(dir))) continue
    if (DECLARATION_FILE.test(file) || !SOURCE_EXTENSION.test(file) || THIRD_PARTY_BUNDLES.has(file)) continue

    let text
    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch (err) {
      // Tracked by git and unreadable -- absent from the filesystem, or the
      // permissions deny it. Either way its install sites are unknown, not
      // absent, so it fails rather than reading as clean: a git-listed file
      // that is not there is not a file that raced out from under a directory
      // walk.
      unreadable.push({ file, error: err.code ?? String(err) })
      continue
    }

    const blanked = blankComments(text)
    const lines = text.split('\n')

    for (const { text: call, many } of CALLS) {
      for (let at = blanked.indexOf(call); at !== -1; at = blanked.indexOf(call, at + 1)) {
        const line = blanked.slice(0, at).split('\n').length
        const read = readCall(argumentsAt(blanked, at + call.length - 1), many)
        if (read.skip === true) continue

        if (read.unread === true) {
          // A call it cannot read is cleared only by a pragma with a reason, and only off a page global.
          const pragma = read.exemptable ? pragmaAbove(lines, line) : undefined
          if (pragma === undefined) unparsed.push({ file, line })
          else if (pragma === null) unjustified.push({ file, line, property: read.what })
          else exempted.push({ file, line, property: read.what, reason: pragma })
          continue
        }

        for (const { target, property, descriptor } of read.entries) {
          const reason = violation(target, property, descriptor)
          if (reason === undefined) continue

          const pragma = pragmaAbove(lines, line)
          if (pragma === undefined) offenders.push({ file, line, property, reason })
          else if (pragma === null) unjustified.push({ file, line, property })
          else exempted.push({ file, line, property, reason: pragma })
        }
      }
    }
  }

  const byPlace = (a, b) => a.file.localeCompare(b.file) || a.line - b.line
  offenders.sort(byPlace)
  unjustified.sort(byPlace)
  exempted.sort(byPlace)
  unparsed.sort(byPlace)
  unreadable.sort((a, b) => a.file.localeCompare(b.file))

  return {
    ok: offenders.length === 0 && unjustified.length === 0 && unparsed.length === 0 && unreadable.length === 0,
    offenders,
    unjustified,
    exempted,
    unparsed,
    unreadable
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const result = checkPageGlobals(process.cwd())

  if (!result.ok) {
    if (result.error !== undefined) {
      console.error(`\n${result.error}\n\nTreating this as a failed scan, not a clean one.\n`)
    }

    if (result.offenders.length > 0) {
      console.error('\nPage globals locked against replacement (Orivon ADR-0021):\n')
      for (const { file, line, property, reason } of result.offenders) {
        console.error(`  ${file}:${line}  ${property} -- ${reason}`)
      }
      console.error(
        '\nAn app must be able to replace, wrap or shadow one of these exactly as it could in a' +
        '\nbrowser. Strict mode forbids shadowing a non-writable inherited property, so a locked' +
        '\none kills any bundle that ponyfills it -- with no error naming the cause. Give it' +
        "\n`writable: true, configurable: true`, or justify it with the pragma below.\n"
      )
    }

    if (result.unjustified.length > 0) {
      console.error('\nA locked global, or a call this guard cannot read, exempted with no reason given:\n')
      for (const { file, line, property } of result.unjustified) {
        console.error(`  ${file}:${line}  ${property}`)
      }
      console.error('\nWrite `// orivon:locked-global -- <why this one cannot carry the platform\'s' +
        "\ndescriptor, or why this object is not a page global>`. A bare pragma would make the" +
        '\nexemption free, and an exemption that costs nothing stops meaning anything.\n')
    }

    if (result.unparsed.length > 0) {
      console.error('\nObject.defineProperty, Reflect.defineProperty and Object.defineProperties calls' +
        '\nthis guard could not read -- a computed property name, a descriptor map held in a variable,' +
        '\na target that is not a plain identifier, an unbalanced paren. A call it cannot read is one' +
        '\nit cannot clear:\n')
      for (const { file, line } of result.unparsed) console.error(`  ${file}:${line}`)
      console.error('\nSpell the property name as a literal. Or, when the target is not a page global, write' +
        "\n`// orivon:locked-global -- <why this object is not a page global>` directly above the call:" +
        '\nthe reason is recorded as an exemption, and a bare pragma fails. A call whose target is a' +
        '\npage global (`target`, `window`, `globalThis`, `self`) is never exempted, with any pragma:' +
        '\nspell its names as literals, or move the call out of these directories' +
        `\n(${SCANNED_DIRECTORIES.join(', ')}).\n`)
    }

    if (result.unreadable.length > 0) {
      console.error('\nFiles this guard could not read -- unknown, not clean, so this fails rather' +
        ' than passing silently:\n')
      for (const { file, error } of result.unreadable) console.error(`  ${file}  (${error})`)
      console.error('')
    }

    process.exit(1)
  }

  const exempt = result.exempted.length
  console.log(`Every page global carries a descriptor an app can replace${exempt > 0 ? ` (${exempt} justified exemption${exempt === 1 ? '' : 's'})` : ''}.`)
}
