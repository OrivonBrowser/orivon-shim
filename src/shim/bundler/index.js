// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { existsSync as existsSync4, readFileSync as readFileSync5, realpathSync as realpathSync6, statSync as statSync4 } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname as dirname7, join as join5, relative as relative3, resolve as resolve6, sep as sep3 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// child-modules.ts
import { realpathSync as realpathSync2 } from "node:fs";
import { dirname as dirname2, join as join2, relative, resolve as resolve2 } from "node:path";

// program-platform.ts
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

// source-mask.ts
var BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%>~^]|(?<![\w$.])(?:return|typeof|case|delete|void|throw|new|in|of|do|else|yield|await))\s*$/;
function closing(source, from, quote) {
  let inClass = false;
  for (let at = from; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") at++;
    else if (char === "\n") return -1;
    else if (quote === "/" && char === "[") inClass = true;
    else if (quote === "/" && char === "]") inClass = false;
    else if (char === quote && !inClass) return at;
  }
  return -1;
}
function maskSource(source) {
  const out = source.split("");
  const blank = (from, to) => {
    for (let at2 = from; at2 < to; at2++) if (out[at2] !== "\n") out[at2] = " ";
  };
  const substitutions = [];
  const template = (from) => {
    for (let at2 = from; at2 < source.length; at2++) {
      if (source[at2] === "\\") {
        at2++;
      } else if (source[at2] === "`") {
        blank(from, at2);
        return at2 + 1;
      } else if (source[at2] === "$" && source[at2 + 1] === "{") {
        blank(from, at2);
        substitutions.push(0);
        return at2 + 2;
      }
    }
    blank(from, source.length);
    return source.length;
  };
  let at = 0;
  while (at < source.length) {
    const char = source[at];
    const next = source[at + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", at);
      blank(at, end === -1 ? source.length : end);
      at = end === -1 ? source.length : end;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", at + 2);
      blank(at, end === -1 ? source.length : end + 2);
      at = end === -1 ? source.length : end + 2;
    } else if (char === '"' || char === "'" || char === "/" && BEFORE_REGEX.test(out.slice(Math.max(0, at - 40), at).join(""))) {
      const end = closing(source, at + 1, char);
      if (end !== -1) blank(at + 1, end);
      at = end === -1 ? at + 1 : end + 1;
    } else if (char === "`") {
      at = template(at + 1);
    } else {
      const depth = substitutions.length - 1;
      if (depth >= 0 && char === "{") substitutions[depth] = substitutions[depth] + 1;
      else if (depth >= 0 && char === "}") {
        if (substitutions[depth] === 0) {
          substitutions.pop();
          at = template(at + 1);
          continue;
        }
        substitutions[depth] = substitutions[depth] - 1;
      }
      at++;
    }
  }
  return out.join("");
}

// program-platform.ts
var PROGRAM_ONLY = /^(?:node:)?(?:child_process|cluster|dgram)$/;
var AGENT_PACKAGE = /^(?:agentkeepalive|tunnel|(?:@[\w.-]+\/)?(?:[\w.-]*-)?agent)$/;
var NETWORK = /^(?:node:)?(?:https?|http2|net|tls)$|^ws$/;
var AGENT_USE = /\.Agent\b|\bglobalAgent\b|\bagent\s*:|[{,]\s*agent\s*[,}]/;
var SERVES = /\bcreate(?:Secure)?Server\b|\bWebSocketServer\b/;
var SPECIFIER = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*(['"])/g;
var EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.js"];
var FILES_READ = 3e3;
function specifiersOf(source, mask) {
  const found = [];
  for (const match of mask.matchAll(SPECIFIER)) {
    const start = match.index + match[0].length;
    const end = source.indexOf(match[1], start);
    if (end > start) found.push(source.slice(start, end));
  }
  return found;
}
function fileAt(path) {
  const bases = /\.[cm]?js$/.test(path) ? [path, path.replace(/js$/, "ts")] : [path];
  for (const base of bases) {
    for (const extension of EXTENSIONS) {
      const candidate = `${base}${extension}`;
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return void 0;
}
function doesNodeWork(source) {
  if (/^#!.*\bnode\b/.test(source)) return true;
  const mask = maskSource(source);
  const specifiers = specifiersOf(source, mask);
  if (specifiers.some((specifier) => PROGRAM_ONLY.test(specifier) || AGENT_PACKAGE.test(specifier))) return true;
  if (/\bhttps?Agent\b/.test(mask)) return true;
  return specifiers.some((specifier) => NETWORK.test(specifier)) && (AGENT_USE.test(mask) || SERVES.test(mask));
}
function entriesOf(options, root) {
  const listed2 = options.entryPoints;
  const names = listed2 === void 0 ? [] : Array.isArray(listed2) ? listed2.map((entry) => typeof entry === "string" ? entry : entry.in) : Object.values(listed2);
  const entries = [];
  for (const name of names) {
    const file = fileAt(resolve(root, name));
    if (file !== void 0) entries.push({ source: readFileSync(file, "utf8"), folder: dirname(file) });
  }
  const stdin = options.stdin;
  if (stdin !== void 0) entries.push({ source: String(stdin.contents), folder: resolve(root, stdin.resolveDir ?? ".") });
  return entries;
}
function isNodeProgram(options, skip) {
  const root = resolve(options.absWorkingDir ?? process.cwd());
  const pending = entriesOf(options, root).filter((entry) => !`${entry.folder}${sep}`.startsWith(skip));
  const seen = /* @__PURE__ */ new Set();
  while (pending.length > 0 && seen.size < FILES_READ) {
    const { source, folder } = pending.pop();
    if (doesNodeWork(source)) return true;
    for (const specifier of specifiersOf(source, maskSource(source))) {
      if (!specifier.startsWith(".") && !specifier.startsWith("/")) continue;
      const file = fileAt(resolve(folder, specifier));
      if (file === void 0 || seen.has(file) || file.startsWith(skip) || /[\\/]node_modules[\\/]/.test(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
      seen.add(file);
      pending.push({ source: readFileSync(file, "utf8"), folder: dirname(file) });
    }
  }
  return false;
}
function takesNodeBuilds(options, program, role, skip) {
  if (program !== void 0) return program === "node";
  if (role !== void 0) return role === "main" || role === "process";
  return isNodeProgram(options, skip);
}
function useNodeBuilds(options) {
  if (options.platform === "node" || options.platform === "neutral") return;
  options.platform = "node";
  if (options.format === void 0 && options.bundle === true) options.format = "iife";
}
var NODE_EXPORT_EVERYWHERE = /^unicorn-magic$/;
function nodeExportOf(dir) {
  const { exports } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const node = (exports?.["."] ?? exports)?.node;
  const file = typeof node === "string" ? node : node?.default ?? node?.import;
  return file === void 0 ? void 0 : join(dir, file);
}

// source-pass.ts
import { readFileSync as readFileSync2, realpathSync } from "node:fs";
import { extname } from "node:path";
var SOURCE_LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/;
function afterPrologue(source, code) {
  const prologue = PROLOGUE.exec(source)?.[0] ?? "";
  return `${prologue}${/['"]$/.test(prologue) ? ";" : ""}${code}${source.slice(prologue.length)}`;
}
function registerSourcePass(build, packageSources, steps) {
  if (steps.length === 0) return;
  build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: "file" }, async (args) => {
    const extension = extname(args.path);
    const first = build.initialOptions.loader?.[extension] ?? SOURCE_LOADERS[extension];
    if (first === void 0 || !Object.values(SOURCE_LOADERS).includes(first)) return void 0;
    let loader = first;
    const source = readFileSync2(args.path, "utf8");
    let contents = source;
    let own;
    for (const step of steps) {
      if (!step.wants(contents, args.path)) continue;
      own ??= realpathSync(args.path).startsWith(packageSources);
      if (own) return void 0;
      const changed = await step.apply(contents, args.path, loader);
      if (typeof changed === "string") contents = changed;
      else if (changed !== void 0) ({ contents, loader } = changed);
    }
    return contents === source && loader === first ? void 0 : { contents, loader, watchFiles: [args.path] };
  });
}

// child-modules.ts
var CHILD_FOLDER = "orivon-child";
var CALL = /(?<![\w$.]|function\s)fork\s*\(\s*|\b(?:child_process|childProcess|cp)\s*\.\s*fork\s*\(\s*/g;
var LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + "`[^`\\\\$\\n]*`)";
var DIR = String.raw`(?:__dirname|import\.meta\.dirname)`;
var FORMS = [
  // './child.js' and 'child.js': against the working folder, which is the app's root.
  { pattern: new RegExp(`^(${LITERAL})$`), at: ([name], _folder, root) => resolve2(root, name) },
  // join(__dirname, 'a', 'b.js'), path.resolve(import.meta.dirname, '../b.js')
  { pattern: new RegExp(`^(?:path\\s*\\.\\s*)?(?:join|resolve)\\s*\\(\\s*${DIR}\\s*,\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*,?\\s*\\)$`), at: ([list], folder) => join2(folder, ...list.split("\0")) },
  // __dirname + '/b.js' and `${__dirname}/b.js`
  { pattern: new RegExp(`^${DIR}\\s*\\+\\s*(${LITERAL})$`), at: ([name], folder) => join2(folder, name) },
  { pattern: new RegExp(`^\`\\$\\{${DIR}\\}([^\`$]*)\`$`), at: ([name], folder) => join2(folder, name) },
  // require.resolve('./b'), new URL('./b.js', import.meta.url), and fileURLToPath of it
  { pattern: new RegExp(`^require\\s*\\.\\s*resolve\\s*\\(\\s*(${LITERAL})\\s*\\)$`), at: ([name], folder) => resolve2(folder, name), replaced: true },
  { pattern: new RegExp(`^(?:fileURLToPath\\s*\\(\\s*)?new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*import\\.meta\\.url\\s*\\)\\s*\\)?$`), at: ([name], folder) => resolve2(folder, name), replaced: true }
];
function argument(source, mask, from) {
  let depth = 0;
  for (let at = from; at < mask.length; at++) {
    const char = mask[at];
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (depth === 0) return source.slice(from, at).trim();
      depth--;
    } else if (char === "," && depth === 0) return source.slice(from, at).trim();
  }
  return "";
}
function constant(source, mask, name) {
  const found = new RegExp(`\\bconst\\s+${name.replace(/\$/g, "\\$")}\\s*(?::[^=\\n]*)?=\\s*`).exec(mask);
  if (found === null) return void 0;
  const from = found.index + found[0].length;
  const end = source.indexOf("\n", from);
  return source.slice(from, end === -1 ? void 0 : end).replace(/;\s*$/, "").trim();
}
function forkTargets(source, folder, root) {
  const mask = maskSource(source);
  if (!/\bchild_process\b/.test(source)) return [];
  const found = [];
  for (const call2 of mask.matchAll(CALL)) {
    const from = call2.index + call2[0].length;
    const written = argument(source, mask, from);
    let text = written;
    if (/^[\w$]+$/.test(text)) text = constant(source, mask, text) ?? text;
    for (const form of FORMS) {
      const match = form.pattern.exec(text);
      if (match === null) continue;
      const list = [...match[1].matchAll(new RegExp(LITERAL, "g"))].map((part) => part[0].slice(1, -1));
      const path = form.at(list.length === 0 ? [match[1]] : [list.join("\0")], folder, root);
      const at = source.indexOf(written, from);
      found.push(form.replaced === true ? { path, span: [at, at + written.length] } : { path });
      break;
    }
  }
  return found;
}
function outputName(path, root) {
  return `${CHILD_FOLDER}/${relative(root, path).replaceAll("\\", "/").replace(/(?:^|\/)\.\.(?=\/)/g, "/up").replace(/^\//, "").replace(/\.[cm]?[jt]sx?$/, "")}.mjs`;
}
function registerChildModules(build, options, virtualRoot2, plugin) {
  const given = resolve2(options.appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync2(given);
  } catch {
  }
  const children = /* @__PURE__ */ new Map();
  const listed2 = (options.forks || []).map((name) => resolve2(root, name));
  const add = (path) => {
    const file = fileAt(path);
    if (file === void 0 || !/\.[cm]?[jt]sx?$/.test(file)) return void 0;
    const child = { path, file };
    children.set(path, child);
    return child;
  };
  const served = (path) => JSON.stringify(`${virtualRoot2}/${relative(root, path).replaceAll("\\", "/")}`);
  const esm = build.initialOptions.format === "esm";
  const base = esm ? "import.meta.url" : "(globalThis.document?.currentScript?.src||globalThis.location?.href)";
  const entries = (paths) => paths.map((path) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${served(path)},new URL(${JSON.stringify(`./${outputName(path, root)}`)},${base}).href);`).join("");
  build.onStart(() => {
    children.clear();
    for (const path of listed2) add(path);
  });
  build.onEnd(async (result) => {
    if (result.errors.length > 0) return;
    const { outdir, outfile, absWorkingDir } = build.initialOptions;
    const folder = outdir ?? (outfile === void 0 ? void 0 : dirname2(outfile));
    if (folder === void 0) return;
    const into = resolve2(absWorkingDir ?? process.cwd(), folder);
    for (const child of children.values()) {
      const name = outputName(child.path, root);
      const { entryPoints: _entries, stdin: _stdin, outdir: _outdir, outfile: _outfile, inject: _inject, plugins: _plugins, metafile: _metafile, splitting: _splitting, ...shared } = build.initialOptions;
      const built = await build.esbuild.build({
        ...shared,
        entryPoints: [child.file],
        outfile: join2(into, name),
        bundle: true,
        format: "esm",
        plugins: plugin({ ...options, forks: [], children: void 0 })
      });
      result.warnings.push(...built.warnings);
      if (built.outputFiles !== void 0) result.outputFiles?.push(...built.outputFiles);
      options.children?.push({ name, path: join2(into, name) });
    }
  });
  const skips = options.forks === false;
  return {
    step: {
      wants: (source) => !skips && /\bfork\s*\(/.test(source),
      apply: async (source, file) => {
        const found = forkTargets(source, dirname2(file), root).filter(({ path }) => add(path) !== void 0);
        const all = [.../* @__PURE__ */ new Set([...found.map(({ path }) => path), ...listed2])];
        if (all.length === 0) return void 0;
        let text = source;
        for (const { path, span } of [...found].reverse()) {
          if (span !== void 0) text = `${text.slice(0, span[0])}${served(path)}${text.slice(span[1])}`;
        }
        return afterPrologue(text, entries(all));
      }
    }
  };
}

// named-features.ts
var FEATURE_MODULES = {
  "orivon-node-shim/builtins-all": "polyfills/cjs-builtins-all.ts",
  "orivon-node-shim/builtins-sqlite": "polyfills/cjs-builtins-sqlite.ts",
  "orivon-node-shim/addon": "addon/index.ts",
  "orivon-node-shim/fs": "fs/fs.ts",
  "orivon-node-shim/util": "polyfills/util.ts",
  "orivon-node-shim/process-bindings": "polyfills/process-bindings.ts",
  "orivon-node-shim/event-target-listeners": "polyfills/event-target-listeners.ts"
};
var FEATURES = [
  { words: [/\bgetBuiltinModule\b/], modules: ["orivon-node-shim/builtins-all"] },
  { words: [/\bgetBuiltinModule\b/, /\bnode:sqlite\b/], modules: ["orivon-node-shim/builtins-sqlite"] },
  { words: [/\bdlopen\b/], modules: ["orivon-node-shim/addon"] },
  { words: [/\bloadEnvFile\b/], modules: ["orivon-node-shim/fs", "orivon-node-shim/util"] },
  { words: [/\bprocess(?:(?:\?\.|\.)binding\b|(?:\?\.)?\[\s*(['"`])binding\1\s*\])/], modules: ["orivon-node-shim/process-bindings"] },
  { words: [/\bgetEventListeners\b/], modules: ["orivon-node-shim/event-target-listeners"], inShared: true }
];
var wanted = (source, shared) => FEATURES.filter((feature) => (!shared || feature.inShared === true) && feature.words.every((word) => word.test(source))).flatMap((feature) => feature.modules);
async function isModule(build, source, loader) {
  try {
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: "file" }, metafile: true, write: false, bundle: false, logLevel: "silent" });
    return Object.values(built.metafile.inputs)[0]?.format === "esm";
  } catch {
    return void 0;
  }
}
function namedFeaturesStep(build, shared, skip) {
  return {
    wants: (source, file) => wanted(source, shared).length > 0 && !skip(file),
    apply: async (source, _file, loader) => {
      const module = await isModule(build, source, loader);
      if (module === void 0) return void 0;
      const added = wanted(source, shared).map((name) => module ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`);
      return afterPrologue(source, added.join(""));
    }
  };
}

// plugin-options.ts
import { readFileSync as readFileSync3, realpathSync as realpathSync4 } from "node:fs";
import { basename, dirname as dirname5, relative as relative2, resolve as resolve4 } from "node:path";
import { fileURLToPath } from "node:url";

// program-identity.ts
import { existsSync as existsSync2, realpathSync as realpathSync3, statSync as statSync2 } from "node:fs";
import { dirname as dirname3, extname as extname2, join as join3, resolve as resolve3 } from "node:path";
var ENTRY = "orivon-shim-entry:";
var ONLY_ENTRY = `${ENTRY}only`;
var ENTRY_NAMESPACE = "orivon-shim-entry";
var MAIN = 'globalThis[Symbol.for("orivon.shim.main")]';
function entryFiles(build, packageSources) {
  const given = build.initialOptions.entryPoints ?? [];
  const names = Array.isArray(given) ? given.map((entry) => typeof entry === "string" ? entry : entry.in) : Object.values(given);
  const from = build.initialOptions.absWorkingDir ?? process.cwd();
  const extensions = build.initialOptions.resolveExtensions ?? [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts"];
  const files = /* @__PURE__ */ new Set();
  for (const name of names) {
    const base = resolve3(from, name);
    const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join3(base, `index${ext}`))].find((candidate) => existsSync2(candidate) && statSync2(candidate).isFile());
    const file = found === void 0 ? void 0 : realpathSync3(found);
    if (file !== void 0 && !file.startsWith(packageSources)) files.add(file);
  }
  return files;
}
function preludeSource(place, format) {
  const own = format === "esm" ? "import.meta.url" : "(globalThis.document?.currentScript?.src || globalThis.location?.href)";
  return `const path = ${place.filename}
if (!${MAIN}) {
  ${MAIN} = { id: '.', filename: path, path: ${place.dirname}, exports: {}, loaded: false, children: [], paths: [] }
  const argv = typeof process === 'object' ? process.argv : undefined
  if (argv) {
    let served
    try { served = argv.length > 1 ? new URL(argv[1], globalThis.location?.origin).href : ${own} } catch {}
    if (argv.length > 1) argv[1] = path
    else argv.splice(0, argv.length, process.execPath || '/usr/local/bin/node', path)
    if (served && /^https?:/.test(served)) (globalThis[Symbol.for('orivon.shim.served')] ||= new Map()).set(path, served)
  }
}
`;
}
function matches(text, pattern) {
  return [...text.matchAll(pattern)];
}
var escapeName = (name) => name.replace(/\$/g, "\\$");
function aliases(mask, name) {
  const given = matches(mask, new RegExp(`(?<![\\w$])${name}\\s*(?:\\bas\\b|:)\\s*([A-Za-z_$][\\w$]*)`, "g")).map((match) => match[1]);
  return [name, ...given].map(escapeName).join("|");
}
var META_URL = "import\\.meta\\.url(?![\\w$])";
var RUN_AS = "(?:pathToFileURL|process\\s*\\.\\s*argv)";
function fileUrlReads(source, mask) {
  const found = /* @__PURE__ */ new Set();
  const add = (pattern) => {
    for (const match of matches(mask, pattern)) found.add(match.index + match[0].indexOf("import.meta.url"));
  };
  const toPath = `(?:${aliases(mask, "fileURLToPath")}|${aliases(mask, "fileURLToPathBuffer")})`;
  const create = `(?:${aliases(mask, "createRequire")})`;
  add(new RegExp(`(?<![\\w$])(?:${toPath}|${create})\\s*\\(\\s*${META_URL}`, "g"));
  add(new RegExp(`${META_URL}\\s*[!=]==?\\s*[^;&|?]{0,80}?${RUN_AS}`, "g"));
  add(new RegExp(`${RUN_AS}[^;&|?]{0,80}?[!=]==?\\s*${META_URL}`, "g"));
  add(new RegExp(`${META_URL}\\s*\\.\\s*(?:endsWith|includes)\\s*\\([^;]{0,80}?process\\s*\\.\\s*argv`, "g"));
  const folder = new RegExp(`(?<![\\w$])${toPath}\\s*\\(\\s*new\\s+URL\\s*\\(\\s*(['"])(?:\\.\\.?\\/?|(?:\\.\\.\\/)+)\\1\\s*,\\s*${META_URL}`, "g");
  for (const match of matches(source, folder)) {
    const at = match.index + match[0].length - "import.meta.url".length;
    if (mask.startsWith("import.meta.url", at)) found.add(at);
  }
  return [...found];
}
function createdRequires(source, mask) {
  const create = `(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)?(?:${aliases(mask, "createRequire")})\\s*\\(\\s*${META_URL}\\s*\\)`;
  const calls = [];
  const renames = [];
  const literal = (start, end, after) => {
    const call2 = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(after));
    if (call2 !== null) calls.push({ start, end, request: call2[2] });
  };
  for (const match of matches(mask, new RegExp(`(?<![\\w$.])${create}\\s*\\(`, "g"))) {
    literal(match.index, match.index + match[0].slice(0, -1).trimEnd().length, match.index + match[0].length);
  }
  for (const declared of matches(mask, new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${create}(?!\\s*\\()`, "g"))) {
    const name = declared[1];
    const word = `(?<![\\w$])${escapeName(name)}(?![\\w$])`;
    const declarations = matches(mask, new RegExp(`(?:\\b(?:const|let|var|function|class)\\s+${word}|${word}\\s*=>|(?:function[^()]*|catch\\s*)\\([^()]*${word}[^()]*\\))`, "g"));
    if (declarations.length !== 1) continue;
    for (const call2 of matches(mask, new RegExp(`(?<![\\w$.])${escapeName(name)}\\s*\\(`, "g"))) {
      literal(call2.index, call2.index + name.length, call2.index + call2[0].length);
    }
    if (name !== "require" || /export\s*\{[^}]*(?<![\w$])require(?![\w$])/.test(mask)) continue;
    const literals = new Set(calls.map((call2) => call2.start));
    for (const use of matches(mask, /(?<![\w$.])require(?![\w$])/g)) {
      const rest = mask.slice(use.index + use[0].length);
      if (literals.has(use.index) || /^\s*:/.test(rest)) continue;
      const shorthand = /[{,]\s*$/.test(mask.slice(0, use.index)) && /^\s*[,}]/.test(rest);
      renames.push({ start: use.index, end: use.index + use[0].length, text: shorthand ? "require: __orivonRequire" : "__orivonRequire" });
    }
  }
  return { calls, renames };
}
async function bundles(build, request, file) {
  if (request.endsWith(".node")) return false;
  const found = await build.resolve(request, { kind: "require-call", resolveDir: dirname3(file), importer: file, namespace: "file" });
  return found.errors.length === 0 && !found.external;
}
function isEsm(mask, file) {
  const extension = extname2(file);
  if (extension === ".mjs" || extension === ".mts") return true;
  if (extension === ".cjs" || extension === ".cts") return false;
  return /(?:^|[;}\n])\s*(?:import\s*[\w$*{'"]|export\s*[\w$*{])|\bimport\s*\.\s*meta\b/.test(mask);
}
var CONSOLE_CLASS = /(?<![\w$.])console\s*(?:\.\s*Console(?![\w$])|\[\s*['"]Console['"]\s*\])|\{[^{}]*(?<![\w$])Console(?![\w$])[^{}]*\}\s*=\s*console(?![\w$.])/g;
var WANTS = /import\s*\.\s*meta|require\s*\.\s*main|createRequire|Console/;
function identityStep(build, placeOf, packageSources) {
  let entries = entryFiles(build, packageSources);
  const injected = build.initialOptions.bundle === true && entries.size === 1;
  if (injected) {
    const inject = build.initialOptions.inject ?? [];
    if (!inject.includes(ONLY_ENTRY)) build.initialOptions.inject = [...inject, ONLY_ENTRY];
  }
  build.onStart(() => {
    entries = entryFiles(build, packageSources);
  });
  build.onResolve({ filter: new RegExp(`^${ENTRY}`) }, (args) => ({ path: args.path.slice(ENTRY.length), namespace: ENTRY_NAMESPACE }));
  build.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, (args) => {
    const file = args.path === "only" ? entries.size === 1 ? [...entries][0] : void 0 : args.path;
    return { contents: file === void 0 ? "" : preludeSource(placeOf(file), build.initialOptions.format), loader: "js" };
  });
  const isEntry = (file) => entries.size > 0 && (entries.has(file) || entries.has(realpathSync3(file)));
  return {
    wants: (source, file) => build.initialOptions.bundle === true && (WANTS.test(source) || !injected && isEntry(file)),
    apply: async (source, file) => {
      const mask = maskSource(source);
      const place = placeOf(file);
      const entry = isEntry(file);
      const edits = [];
      const replace = (start, length, text) => {
        edits.push({ start, end: start + length, text });
      };
      for (const match of matches(mask, /(?<![\w$.])import\s*\.\s*meta\s*\.\s*(dirname|filename|main)(?![\w$])(?!\s*=[^=])/g)) {
        const name = match[1];
        replace(match.index, match[0].length, name === "main" ? String(entry) : `(${name === "dirname" ? place.dirname : place.filename})`);
      }
      for (const match of matches(mask, /\{[^{}]*(?<![\w$])(?:dirname|filename|main)(?![\w$])[^{}]*\}\s*=\s*(import\s*\.\s*meta)(?![\w$])(?!\s*\.)/g)) {
        const meta = match[1];
        replace(match.index + match[0].length - meta.length, meta.length, `({ url: import.meta.url, dirname: ${place.dirname}, filename: ${place.filename}, main: ${String(entry)} })`);
      }
      const compared = /* @__PURE__ */ new Set();
      for (const match of matches(mask, /(?<![\w$.])(?:require\s*\.\s*main\s*([!=])==?\s*module(?![\w$.])|module\s*([!=])==?\s*require\s*\.\s*main(?![\w$.]))/g)) {
        compared.add(match.index + match[0].indexOf("require"));
        replace(match.index, match[0].length, String(entry === ((match[1] ?? match[2]) === "=")));
      }
      for (const match of matches(mask, /(?<![\w$.])require\s*\.\s*main(?![\w$])(?!\s*=[^=])/g)) {
        if (!compared.has(match.index)) replace(match.index, match[0].length, MAIN);
      }
      for (const at of fileUrlReads(source, mask)) replace(at, "import.meta.url".length, `(${place.url})`);
      const { calls, renames } = createdRequires(source, mask);
      for (const call2 of calls) {
        const text = source.slice(call2.start, call2.end);
        if (text === "require" || !await bundles(build, call2.request, file)) continue;
        for (let at = edits.length - 1; at >= 0; at--) if (edits[at].start >= call2.start && edits[at].end <= call2.end) edits.splice(at, 1);
        replace(call2.start, call2.end - call2.start, `require${"\n".repeat(text.split("\n").length - 1)}`);
      }
      edits.push(...renames.filter((rename) => !edits.some((edit) => rename.start < edit.end && edit.start < rename.end)));
      let contents = source;
      for (const edit of edits.sort((a, b) => b.start - a.start)) contents = contents.slice(0, edit.start) + edit.text + contents.slice(edit.end);
      const usesConsoleClass = matches(source, CONSOLE_CLASS).some((match) => mask[match.index] !== " ");
      const first = [...entry && !injected ? [`${ENTRY}${file}`] : [], ...usesConsoleClass ? ["console"] : []].map((name) => isEsm(mask, file) ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`).join("");
      if (first !== "") contents = afterPrologue(contents, first);
      return contents === source ? void 0 : contents;
    }
  };
}

// runtime-imports.ts
import { dirname as dirname4 } from "node:path";
var BEFORE_EXPRESSION = /* @__PURE__ */ new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
var PUNCT = /\?\.|\.\.\.|=>|\+\+|--|\?\?|[{}()[\].,;:?+\-*/%=<>!&|^~@#]/y;
var NAME = /[\p{ID_Start}$_\\][\p{ID_Continue}$\u200c\u200d\\]*/uy;
var NUMBER = /\.?\d[\w.]*/y;
function stringEnd(source, at) {
  const quote = source[at];
  for (let i = at + 1; i < source.length; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (source[i] === quote) return i + 1;
    else if (source[i] === "\n") return i;
  }
  return source.length;
}
function regexEnd(source, at) {
  let inClass = false;
  for (let i = at + 1; i < source.length && source[i] !== "\n"; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (inClass) inClass = source[i] !== "]";
    else if (source[i] === "[") inClass = true;
    else if (source[i] === "/") return i + 1;
  }
  return void 0;
}
function tokenize(source) {
  const tokens = [];
  const braces = [];
  let at = source.startsWith("#!") ? source.indexOf("\n") + 1 || source.length : 0;
  const push = (type, end) => {
    tokens.push({ type, text: source.slice(at, end), start: at, end });
    at = end;
  };
  const template = (from, opening) => {
    for (let i = from; i < source.length; i += 1) {
      if (source[i] === "\\") {
        i += 1;
      } else if (source[i] === "`") {
        push(opening ? "string" : "tail", i + 1);
        return;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        braces.push(true);
        push(opening ? "head" : "middle", i + 2);
        return;
      }
    }
    push("other", source.length);
  };
  const match = (pattern) => {
    pattern.lastIndex = at;
    return pattern.test(source) ? pattern.lastIndex : void 0;
  };
  while (at < source.length) {
    const char = source[at];
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === "/" && source[at + 1] === "/") {
      const line = source.indexOf("\n", at);
      at = line === -1 ? source.length : line;
    } else if (char === "/" && source[at + 1] === "*") {
      const close = source.indexOf("*/", at + 2);
      at = close === -1 ? source.length : close + 2;
    } else if (char === '"' || char === "'") {
      push("string", stringEnd(source, at));
    } else if (char === "`") {
      template(at + 1, true);
    } else if (char === "}" && braces.at(-1) === true) {
      braces.pop();
      template(at + 1, false);
    } else if (char === "/") {
      const last = tokens.at(-1);
      const divides = last !== void 0 && (last.type === "string" || last.type === "tail" || last.type === "other" || last.type === "name" && !BEFORE_EXPRESSION.has(last.text) || last.text === ")" || last.text === "]" || last.text === "++" || last.text === "--");
      const end = divides ? void 0 : regexEnd(source, at);
      push(end === void 0 ? "punct" : "other", end ?? at + 1);
    } else {
      const number = match(NUMBER);
      const name = number === void 0 ? match(NAME) : void 0;
      if (number !== void 0) push("other", number);
      else if (name !== void 0) push("name", name);
      else {
        const punct = match(PUNCT);
        if (punct === void 0) {
          push("other", at + 1);
        } else {
          if (source[at] === "{") braces.push(false);
          else if (source[at] === "}") braces.pop();
          push("punct", punct);
        }
      }
    }
  }
  return tokens;
}
function call(tokens, open) {
  let depth = 0;
  let firstEnd;
  let questions = 0;
  let annotated = false;
  for (let i = open; i < tokens.length; i += 1) {
    const { type, text } = tokens[i];
    if (type === "head") depth += 1;
    else if (type === "tail") depth -= 1;
    else if (type !== "punct") continue;
    if (text === "(" || text === "[" || text === "{") depth += 1;
    else if (text === ")" || text === "]" || text === "}") depth -= 1;
    else if (depth === 1 && text === ",") firstEnd ??= i;
    else if (depth === 1 && text === "?") questions += 1;
    else if (depth === 1 && text === ":") {
      if (questions === 0) annotated = true;
      else questions -= 1;
    }
    if (depth === 0) return { close: i, first: tokens.slice(open + 1, firstEnd ?? i), annotated };
  }
  return void 0;
}
var RELATIVE = /^['"`]\.\.?\//;
function esbuildBundles(first) {
  const [head, second] = first;
  if (head === void 0) return true;
  if (first.length === 1 && head.type === "string") return true;
  if (RELATIVE.test(head.text) && (head.type === "head" || head.type === "string" && second?.text === "+")) return true;
  const question = first.findIndex((token) => token.text === "?");
  return question !== -1 && first.length === question + 4 && first[question + 1]?.type === "string" && first[question + 2]?.text === ":" && first[question + 3]?.type === "string";
}
var LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(a,{with:{type:"json"}}):t==="css"?import(a,{with:{type:"css"}}):import(a)},s,o))';
var OPEN = `Reflect.apply(${LOADER},void 0,[`;
var CLOSE = "])";
function importChanges(source, tokens) {
  const changes = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.text !== "import" || tokens[i + 1]?.text !== "(") continue;
    const before = tokens[i - 1]?.text;
    if (before === "." || before === "?.") continue;
    const found = call(tokens, i + 1);
    if (found === void 0 || found.annotated || tokens[found.close + 1]?.text === "{") continue;
    if (esbuildBundles(found.first)) continue;
    const open = tokens[i + 1];
    const close = tokens[found.close];
    const gap = source.slice(token.start, open.end).replace(/[^\n]/g, "");
    changes.push({ start: token.start, end: open.end, text: `${OPEN}${gap}` }, { start: close.start, end: close.end, text: CLOSE });
  }
  return changes;
}
async function registerChanges(build, tokens, file) {
  if (!tokens.some((token) => token.type === "string" && /^['"](?:node:)?module['"]$/.test(token.text))) return [];
  const changes = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i]?.text !== "register" || tokens[i + 1]?.text !== "(") continue;
    const literal = tokens[i + 2];
    const after = tokens[i + 3]?.text;
    if (literal?.type !== "string" || after !== "," && after !== ")" || literal.text.includes("\\")) continue;
    const name = literal.text.slice(1, -1);
    if (name.startsWith("data:")) continue;
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname4(file), importer: file });
    if (found.errors.length > 0 || found.external) continue;
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${literal.text},()=>import(${literal.text})),${literal.text})` });
  }
  return changes;
}
function apply(source, changes) {
  let out = "";
  let at = 0;
  for (const change of changes.sort((a, b) => a.start - b.start)) {
    out += source.slice(at, change.start) + change.text;
    at = change.end;
  }
  return out + source.slice(at);
}
var NON_LITERAL_IMPORT = /\bimport\s*(?:\/\*[\s\S]*?\*\/\s*)*\(/;
var REGISTERS = /\bregister\s*\(\s*['"]/;
function runtimeImportStep(build, skips) {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source)) && !skips(file),
    apply: async (source, file, loader) => {
      let text = source;
      let compiled;
      if (loader === "jsx" || loader === "tsx") {
        if (!/\bimport\s*\(\s*(?!['"\s])/.test(source)) return void 0;
        const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev } = build.initialOptions;
        const settings = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev }).filter(([, value]) => value !== void 0));
        text = (await build.esbuild.transform(source, { ...settings, loader, sourcefile: file, sourcemap: "inline", ...jsx === "preserve" ? { jsx: "automatic" } : {} })).code;
        compiled = "js";
      }
      const tokens = tokenize(text);
      const changes = [...importChanges(text, tokens), ...await registerChanges(build, tokens, file)];
      if (changes.length === 0) return void 0;
      const contents = apply(text, changes);
      return compiled === void 0 ? contents : { contents, loader: compiled };
    }
  };
}

// plugin-options.ts
var RUNTIME_GLOBAL = "globalThis.__orivonElectron";
var SHARED_NAMESPACE = "orivon-shim-shared";
var NAMES_NAMESPACE = "orivon-shim-shared-names";
var FREE_NAMESPACE = "orivon-shim-free";
var FREE_PROCESS = "orivon-shim-free-process";
var STAND_IN_NAMESPACE = "orivon-shim-stand-in";
var NEVER_SHARED = /* @__PURE__ */ new Set(["node:sqlite"]);
function registerOptions(build, options, shimTree, packageSources, virtualRoot2) {
  const steps = [];
  if (options.dirname !== void 0) steps.push(dirnameStep(build, options.dirname, options.appRoot));
  if (options.role !== "preload") steps.push(identityStep(build, placeIn(build, options.dirname, options.appRoot, virtualRoot2), packageSources));
  steps.push(runtimeImportStep(build, shimTree));
  return {
    steps,
    shared: options.modules === "shared" ? registerShared(build, options.role ?? "page") : void 0,
    standIn: options.standIns === void 0 ? void 0 : registerStandIns(build, options.standIns)
  };
}
function stubSource(specifier) {
  return specifier === "process" ? "module.exports = process\n" : `module.exports = ${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})
`;
}
var SHARED_NAMES = fileURLToPath(new URL("./shared-names.generated.json", import.meta.url));
function namesSource(specifier, read, none) {
  const from = JSON.stringify(specifier);
  return [
    `export * from ${from}`,
    `export default require(${from})`,
    ...read.length > 0 ? [`export const { ${read.join(", ")} } = require(${from}) ?? {}`] : [],
    ...none.length > 0 ? [`export const ${none.map((name) => `${name} = void 0`).join(", ")}`] : [],
    ""
  ].join("\n");
}
function registerShared(build, role) {
  const inject = build.initialOptions.inject ?? [];
  if (!inject.includes(FREE_PROCESS)) build.initialOptions.inject = [...inject, FREE_PROCESS];
  build.onResolve({ filter: new RegExp(`(?:^|[\\\\/])${FREE_PROCESS}$`) }, () => ({ path: "process", namespace: FREE_NAMESPACE, sideEffects: false }));
  build.onLoad({ filter: /.*/, namespace: FREE_NAMESPACE }, () => ({ contents: `export const process = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.process(${JSON.stringify(role)})
`, loader: "js" }));
  build.onLoad({ filter: /.*/, namespace: SHARED_NAMESPACE }, (args) => ({ contents: stubSource(args.path), loader: "js" }));
  const listed2 = JSON.parse(readFileSync3(SHARED_NAMES, "utf8"));
  build.onLoad({ filter: /.*/, namespace: NAMES_NAMESPACE }, (args) => ({ contents: namesSource(args.path, listed2.read[args.path] ?? [], listed2.none[args.path] ?? []), loader: "js" }));
  return (specifier, args) => {
    if (NEVER_SHARED.has(specifier)) return void 0;
    const imported = (args.kind === "import-statement" || args.kind === "dynamic-import") && args.namespace !== NAMES_NAMESPACE;
    const named = Object.hasOwn(listed2.read, specifier) || Object.hasOwn(listed2.none, specifier);
    return { path: specifier, namespace: imported && named ? NAMES_NAMESPACE : SHARED_NAMESPACE };
  };
}
var SCOPED = ["__dirname", "__filename"];
var PROBES = { __dirname: "__orivon_shim_free_dirname", __filename: "__orivon_shim_free_filename" };
async function freeNames(build, source, loader) {
  const mentioned = SCOPED.filter((name) => source.includes(name));
  if (mentioned.length === 0) return mentioned;
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: "silent" });
    return mentioned.filter((name) => code.includes(PROBES[name]));
  } catch {
    return mentioned.filter((name) => !new RegExp(`\\b(?:const|let|var|class|function|import)\\b[^;\\n]*\\b${name}\\b`).test(source));
  }
}
function mirrored(appRoot, file) {
  return relative2(appRoot, file).split(/[\\/]/).filter((part) => part !== "..").join("/");
}
function rootOf(build, appRoot) {
  const given = resolve4(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync4(given);
  } catch {
  }
  return root;
}
var URL_ESCAPED = /[\t\n\r #%?[\\\]^|~]/g;
function placeIn(build, mode, appRoot, virtualRoot2) {
  const root = rootOf(build, appRoot);
  const config = `${RUNTIME_GLOBAL}.env.config`;
  return (file) => {
    const path = mirrored(root, file);
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (mode === void 0) {
      const filename2 = `${virtualRoot2}/${path}`;
      const url = new URL(`file://${filename2.replace(URL_ESCAPED, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)}`);
      return { filename: JSON.stringify(filename2), dirname: JSON.stringify(folder === "" ? virtualRoot2 : `${virtualRoot2}/${folder}`), url: JSON.stringify(url.href) };
    }
    const main = mode === "main-folder";
    const base = main ? `${config}.mainDirname` : `${config}.appPath`;
    const below = (part) => part === "" ? base : `${base} + ${JSON.stringify(`/${part}`)}`;
    const filename = below(main ? basename(file) : path);
    return { filename, dirname: below(main ? "" : folder), url: `new URL("file://" + encodeURI(${filename})).href` };
  };
}
function dirnameStep(build, mode, appRoot) {
  const root = rootOf(build, appRoot);
  const config = `${RUNTIME_GLOBAL}.env.config`;
  const values = (file) => {
    if (mode === "main-folder") return { __dirname: `${config}.mainDirname`, __filename: `${config}.mainDirname + ${JSON.stringify(`/${basename(file)}`)}` };
    const path = mirrored(root, file);
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return { __dirname: folder === "" ? `${config}.appPath` : `${config}.appPath + ${JSON.stringify(`/${folder}`)}`, __filename: `${config}.appPath + ${JSON.stringify(`/${path}`)}` };
  };
  return {
    // Most files name neither and are left to the build.
    wants: (source) => SCOPED.some((name) => source.includes(name)),
    apply: async (source, file, loader) => {
      const free = await freeNames(build, source, loader);
      if (free.length === 0) return void 0;
      const scope = values(file);
      return afterPrologue(source, `var ${free.map((name) => `${name} = ${scope[name]}`).join(", ")};`);
    }
  };
}
function insidePackage(file) {
  return /[\\/]node_modules[\\/]/.test(file);
}
function lineOf(file, specifier) {
  let text;
  try {
    text = readFileSync3(file, "utf8");
  } catch {
    return 0;
  }
  const at = text.search(new RegExp(`(['"\`])${specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\1`));
  return at === -1 ? 0 : text.slice(0, at).split("\n").length;
}
function registerStandIns(build, list) {
  const seen = /* @__PURE__ */ new Set();
  const standIn = (kind, what, args) => {
    const id = `${kind}\0${args.path}\0${args.importer}`;
    if (!seen.has(id)) {
      seen.add(id);
      list.push({ kind, name: args.path, file: args.importer, line: lineOf(args.importer, args.path) });
    }
    return { path: what, namespace: STAND_IN_NAMESPACE, pluginData: kind };
  };
  build.onStart(() => {
    seen.clear();
    list.length = 0;
  });
  build.onEnd(() => {
    list.sort((a, b) => a.file === b.file ? a.line - b.line || a.name.localeCompare(b.name) : a.file < b.file ? -1 : 1);
  });
  build.onResolve({ filter: /\.node$/ }, (args) => {
    if (args.namespace !== "file" || !insidePackage(args.importer)) return void 0;
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve4(dirname5(args.importer), args.path) : args.path;
    const parts = file.split(/[\\/]/);
    return standIn("addon", parts.slice(parts.lastIndexOf("node_modules") + 1).join("/"), args);
  });
  build.onLoad({ filter: /.*/, namespace: STAND_IN_NAMESPACE }, (args) => {
    const message = args.pluginData === "addon" ? `'${args.path}' is a native addon, which a bundle does not hold` : `'${args.path}' is a Node builtin the Orivon shim has no module for`;
    return { contents: `throw Object.assign(new Error(${JSON.stringify(message)}), { code: 'MODULE_NOT_FOUND' })
`, loader: "js" };
  });
  return (args) => insidePackage(args.importer) ? standIn("builtin", args.path, args) : void 0;
}

// sync-agent.ts
import { copyFileSync, existsSync as existsSync3, mkdirSync, readFileSync as readFileSync4, realpathSync as realpathSync5, statSync as statSync3 } from "node:fs";
import { dirname as dirname6, extname as extname3, join as join4, resolve as resolve5, sep as sep2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var SYNC_NAMES = {
  always: ["spawnSync", "execSync", "execFileSync", "DatabaseSync"],
  large: [
    "readFileSync",
    "copyFileSync",
    "cpSync",
    "truncateSync",
    "rmSync",
    "openSync",
    "readSync",
    "writeSync",
    "readvSync",
    "writevSync",
    "appendFileSync",
    "ftruncateSync",
    "fsyncSync",
    "fdatasyncSync",
    // `node:wasi`'s `start` reads and writes files synchronously on a page.
    "WASI"
  ]
};
var ALWAYS_PACKAGES = ["better-sqlite3"];
var ALWAYS = new RegExp(`\\b(?:${SYNC_NAMES.always.join("|")})\\b|['"](?:${ALWAYS_PACKAGES.join("|")})['"]`);
var LARGE = new RegExp(`\\b(?:${SYNC_NAMES.large.join("|")})\\b`);
var SHIM_DIR = fileURLToPath2(new URL("../", import.meta.url));
var AGENT_NAME = "orivon-shim-sync-agent.js";
var SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
var LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var ENTRY_SUFFIX = "?orivon-sync";
var HELD = "orivon-shim-held:";
var BEGIN = "orivon-shim-sync-begin:";
var BEGIN_NAMESPACE = "orivon-shim-sync-begin";
var MODULES = {
  "orivon-node-shim/sync-slot": join4("fs", "sync-agent.ts"),
  "orivon-node-shim/sync-hold": join4("fs", "sync-hold.ts")
};
function entryFile(build, path) {
  const base = resolve5(build.initialOptions.absWorkingDir ?? process.cwd(), path);
  const extensions = build.initialOptions.resolveExtensions ?? [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts"];
  const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join4(base, `index${ext}`))].find((candidate) => existsSync3(candidate) && statSync3(candidate).isFile());
  return found === void 0 ? void 0 : realpathSync5(found);
}
var IMPORTS = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'])((?:(?!\1)[^\n\\])+)\1/g;
async function readSource(build, file) {
  let source;
  try {
    source = readFileSync4(file, "utf8");
  } catch {
    return { need: void 0, imports: [], exportsDefault: false };
  }
  let code = source;
  try {
    const loader = build.initialOptions.loader?.[extname3(file)] ?? LOADERS[extname3(file)] ?? "js";
    code = (await build.esbuild.transform(source, { loader, minifyWhitespace: true, legalComments: "none", logLevel: "silent" })).code;
  } catch {
  }
  const imports = [...code.matchAll(IMPORTS)].map((match) => [match[2], match[0].startsWith("require") ? "require-call" : "import-statement"]);
  return { need: ALWAYS.test(code) ? "always" : LARGE.test(code) ? "large" : void 0, imports, exportsDefault: /\bexport\s*default\b|\bas default\b/.test(code) };
}
async function needOfEntry(build, entry, isShimTree2, sources) {
  const read = (file) => {
    let source = sources.get(file);
    if (source === void 0) sources.set(file, source = readSource(build, file));
    return source;
  };
  const seen = /* @__PURE__ */ new Set([entry]);
  let need;
  let level = [entry];
  while (level.length > 0 && need !== "always") {
    const next = [];
    await Promise.all(level.map(async (file) => {
      const source = await read(file);
      if (source.need === "always" || need === void 0) need = source.need ?? need;
      await Promise.all(source.imports.map(async ([specifier, kind]) => {
        const found = await build.resolve(specifier, { kind, resolveDir: dirname6(file), importer: file, namespace: "file" });
        const path = found.path;
        if (found.errors.length > 0 || found.external || found.namespace !== "file" || seen.has(path) || !SCRIPT.test(path) || !existsSync3(path) || isShimTree2(path)) return;
        seen.add(path);
        next.push(path);
      }));
    }));
    level = next;
  }
  return need === void 0 ? void 0 : { need, exportsDefault: (await read(entry)).exportsDefault };
}
function heldEntry(file, entry, format, shared) {
  const held = JSON.stringify(HELD + file);
  const slot = shared ? "" : "orivon-node-shim/sync-slot";
  if (format === "esm") {
    return [
      `import { end } from ${JSON.stringify(BEGIN + entry.need)}`,
      `import ${held}`,
      `export * from ${held}`,
      ...entry.exportsDefault ? [`export { default } from ${held}`] : [],
      "end()",
      ""
    ].join("\n");
  }
  return [
    ...slot === "" ? [] : [`require(${JSON.stringify(slot)})`],
    `module.exports = require('orivon-node-shim/sync-hold').hold(function () { return require(${held}) }, ${JSON.stringify(entry.need)})`,
    ""
  ].join("\n");
}
function listed(outDir) {
  for (const dir of [outDir, dirname6(outDir), dirname6(dirname6(outDir))]) {
    const manifest = join4(dir, ".well-known", "orivon.json");
    if (!existsSync3(manifest)) continue;
    try {
      const { assets } = JSON.parse(readFileSync4(manifest, "utf8"));
      return Array.isArray(assets) && assets.some((asset) => typeof asset === "string" && asset.split("/").pop() === AGENT_NAME);
    } catch {
      return false;
    }
  }
  return false;
}
function registerSyncHold(build, options) {
  if (options.skip || build.initialOptions.bundle !== true) return;
  const sources = /* @__PURE__ */ new Map();
  const held = /* @__PURE__ */ new Map();
  build.onStart(() => {
    sources.clear();
    held.clear();
  });
  build.onResolve({ filter: /.*/ }, async (args) => {
    if (args.kind !== "entry-point") return void 0;
    const file = entryFile(build, args.path);
    if (file === void 0 || !SCRIPT.test(file) || file.startsWith(`${SHIM_DIR}${sep2}`) || options.isShimTree(file)) return void 0;
    const entry = await needOfEntry(build, file, options.isShimTree, sources);
    if (entry === void 0) return void 0;
    held.set(file, entry);
    return { path: file, suffix: ENTRY_SUFFIX };
  });
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }));
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }));
  build.onResolve({ filter: /^orivon-node-shim\/sync-(?:slot|hold)$/ }, (args) => ({ path: join4(SHIM_DIR, MODULES[args.path]), sideEffects: true }));
  build.onLoad({ filter: /.*/, namespace: BEGIN_NAMESPACE }, (args) => ({
    contents: [
      ...options.shared ? [] : ["import 'orivon-node-shim/sync-slot'"],
      "import { begin } from 'orivon-node-shim/sync-hold'",
      `const held = begin(${JSON.stringify(args.path)})`,
      "export const end = typeof held === 'function' ? held : await held",
      ""
    ].join("\n"),
    loader: "js",
    resolveDir: SHIM_DIR
  }));
  build.onLoad({ filter: SCRIPT, namespace: "file" }, (args) => {
    const entry = args.suffix === ENTRY_SUFFIX ? held.get(args.path) : void 0;
    if (entry === void 0) return void 0;
    const format = build.initialOptions.format ?? (build.initialOptions.platform === "node" ? "cjs" : "iife");
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: "js", resolveDir: dirname6(args.path), watchFiles: [args.path] };
  });
  build.onEnd((result) => {
    if (held.size === 0) return;
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions;
    const target = outdir ?? (outfile === void 0 ? void 0 : dirname6(outfile));
    if (target === void 0) return;
    const outDir = resolve5(absWorkingDir ?? process.cwd(), target);
    if (write !== false) {
      mkdirSync(outDir, { recursive: true });
      copyFileSync(join4(SHIM_DIR, "fs", "sync-agent-worker.js"), join4(outDir, AGENT_NAME));
    }
    if (!listed(outDir)) {
      result.warnings.push({
        id: "orivon-shim-sync-agent",
        pluginName: "orivon-shim",
        location: null,
        notes: [],
        detail: void 0,
        text: `This program makes synchronous calls that need ${AGENT_NAME}: add "${AGENT_NAME}" to "assets" in the app's .well-known/orivon.json, and serve it beside the bundle.`
      });
    }
  });
}

// esbuild-plugin.ts
var HERE = fileURLToPath3(new URL(".", import.meta.url));
var SHIM_DIR2 = fileURLToPath3(new URL("../", import.meta.url));
var PACKAGE_ROOT = fileURLToPath3(new URL("../../../", import.meta.url));
var TABLE = JSON.parse(readFileSync5(`${HERE}alias-table.generated.json`, "utf8"));
var virtualRoot = TABLE.virtualRoot;
var shimTsconfigRaw = {
  compilerOptions: { strict: true, target: "ES2023", verbatimModuleSyntax: true }
};
var NOTICE = "/*! @orivon/shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */";
function withNotice(contents) {
  return `${contents}
${NOTICE}
`;
}
var NODE_BUILTINS = new Set(builtinModules);
var EMPTY_MODULE = `${HERE}empty.cjs`;
var REMOTE_MAIN = "@electron/remote/main";
var REMOTE_MAIN_MODULE = `${HERE}remote-main.cjs`;
var PACKAGE_RESOLVE_MARK = "orivon-shim-package-resolve";
var REQUIRE_NAMESPACE = "orivon-shim-require";
var PACKAGE_SOURCES = `${join5(realpathSync6(PACKAGE_ROOT), "src")}${sep3}`;
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire(join5(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join5(base, name);
    if (existsSync4(join5(candidate, "package.json"))) return realpathSync6(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`);
  return dir;
}
function sqliteEngine() {
  return join5(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function wrapperName(file) {
  return relative3(PACKAGE_ROOT, file).split(sep3).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join5(SHIM_DIR2, "sqlite", "ready.ts"),
  "orivon-node-shim/sync-ready": join5(SHIM_DIR2, "fs", "sync-ready.ts")
};
var PACKAGE_REPLACEMENTS = {
  "better-sqlite3": join5(SHIM_DIR2, "sqlite", "better-sqlite3.ts")
};
function shimAssets() {
  return [
    { name: "sqlite3.wasm", path: join5(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm") },
    // What `node -e` and a script of the site's folder run in (child-process/node-program.ts).
    { name: "orivon-node.js", path: join5(SHIM_DIR2, "child-process", "node-runner.js") },
    { name: "orivon-shim-sync-agent.js", path: join5(SHIM_DIR2, "fs", "sync-agent-worker.js") }
  ];
}
var OWN_TREE_ROWS = {
  "process/": "process",
  "string_decoder/": "string_decoder",
  "readable-stream": "stream"
};
function packageRequest(name) {
  return NODE_BUILTINS.has(name) ? `${name}/` : name;
}
var packages = /* @__PURE__ */ new Map();
function packageOf(file) {
  let dir = dirname7(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync4(join5(dir, "package.json"))) {
      const json = JSON.parse(readFileSync5(join5(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname7(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join5(path, "index.js")];
}
var fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve6(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted2) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve6(info.dir, key)).includes(wanted2)) return value === false ? false : resolve6(info.dir, value);
    } else if (key === wanted2) {
      return value === false ? false : value.startsWith(".") ? resolve6(info.dir, value) : value;
    }
  }
  return void 0;
}
var shimPackageDirs;
function shimPackages() {
  if (shimPackageDirs !== void 0) return shimPackageDirs;
  const seen = /* @__PURE__ */ new Set();
  const visit = (names, dir) => {
    for (const name of names) {
      const found = installedAt(name, dir);
      if (found === void 0 || seen.has(found)) continue;
      seen.add(found);
      visit(Object.keys(JSON.parse(readFileSync5(join5(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync5(join5(PACKAGE_ROOT, "package.json"), "utf8"));
  visit(root.orivon?.shimPackages ?? [], HERE);
  shimPackageDirs = seen;
  return seen;
}
function isShimTree(file) {
  if (file.startsWith(SHIM_DIR2)) return true;
  const dirs = shimPackages();
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep3}`))) return false;
  const owner = packageOf(file);
  return owner !== void 0 && dirs.has(owner.dir);
}
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0] ?? specifier;
}
function resolveFile(absolute) {
  return forms(absolute).find((candidate) => existsSync4(candidate) && statSync4(candidate).isFile());
}
function locateInstalled(specifier, importerDir) {
  const dir = installedAt(packageName(specifier), importerDir);
  if (dir === void 0) return void 0;
  const info = packageOf(join5(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync5(join5(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve6(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve6(dirname7(args.importer), request) : request);
    const wanted2 = isRelative ? resolveFile(resolve6(dirname7(args.importer), request)) : void 0;
    const byFile = wanted2 === void 0 ? void 0 : browserRule(from, wanted2);
    const found = rule2 ?? byFile;
    if (found === false) return { path: EMPTY_MODULE };
    if (found !== void 0) request = found;
  }
  if (request !== args.path) {
    const mapped2 = isAbsolutePath(request) ? resolveFile(request) : void 0;
    if (mapped2 !== void 0) return { path: mapped2 };
    return await nestedResolve(build, request, args);
  }
  if (request.startsWith("node:") || NODE_BUILTINS.has(request)) return void 0;
  let target;
  if (isRelative) {
    const file = resolveFile(resolve6(dirname7(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname7(args.importer));
    if (target !== void 0 && target.file === void 0 && target.info.browser.length > 0) return await viaEsbuild(build, args);
  }
  if (target?.file === void 0) return void 0;
  const rule = browserRule(target.info, target.file);
  if (rule === void 0) return void 0;
  if (rule === false) return { path: EMPTY_MODULE };
  const mapped = resolveFile(rule);
  return mapped === void 0 ? void 0 : { path: mapped };
}
function isAbsolutePath(path) {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}
async function nestedResolve(build, request, args) {
  const options = { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: PACKAGE_RESOLVE_MARK };
  const found = await build.resolve(request, options);
  if (found.errors.length > 0) return { errors: found.errors };
  if (found.external || !isShimTree(found.path)) return { path: found.path };
  const owner = packageOf(found.path);
  const rule = owner === void 0 ? void 0 : browserRule(owner, found.path);
  if (rule === false) return { path: EMPTY_MODULE };
  if (typeof rule === "string") {
    const mapped = resolveFile(rule);
    if (mapped !== void 0) return { path: mapped };
  }
  return { path: found.path };
}
async function viaEsbuild(build, args) {
  return await nestedResolve(build, args.path, args);
}
function orivonShimPlugin(options = {}) {
  return {
    name: "orivon-shim",
    setup(build) {
      if (takesNodeBuilds(build.initialOptions, options.program, options.role, PACKAGE_SOURCES)) useNodeBuilds(build.initialOptions);
      build.onResolve({ filter: NODE_EXPORT_EVERYWHERE }, (args) => {
        const dir = installedAt(args.path, args.resolveDir);
        const file = dir === void 0 ? void 0 : nodeExportOf(dir);
        return file === void 0 ? void 0 : { path: file };
      });
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier));
      const optional = registerOptions(build, options, isShimTree, PACKAGE_SOURCES, TABLE.virtualRoot);
      registerSyncHold(build, {
        shared: options.modules === "shared",
        skip: options.role === "preload" || options.role === "process",
        isShimTree
      });
      const forked = options.dirname === void 0 ? [registerChildModules(build, options, TABLE.virtualRoot, (each) => [orivonShimPlugin(each)]).step] : [];
      registerSourcePass(build, PACKAGE_SOURCES, [...optional.steps, ...forked, namedFeaturesStep(build, options.modules === "shared", isShimTree)]);
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join5(SHIM_DIR2, FEATURE_MODULES[args.path]) } : void 0);
      const packageRows = {};
      build.onResolve({ filter: /^(orivon-node-shim\/(?:sqlite|sync)-ready|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
        const shimPath = SHIM_SUBPATHS[args.path];
        return { path: shimPath ?? sqliteEngine() };
      });
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) => {
        const path = PACKAGE_REPLACEMENTS[args.path];
        return args.kind === "require-call" ? requireWrapper(path) : { path };
      });
      build.onResolve({ filter: /^@electron\/remote\/main$/ }, (args) => optional.shared?.(REMOTE_MAIN, args) ?? { path: REMOTE_MAIN_MODULE });
      const answerRow = async (entry, args) => {
        const stub = optional.shared?.(entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier, args);
        if (stub !== void 0) return stub;
        if (entry.kind === "local") {
          const path = join5(SHIM_DIR2, entry.implementation.replace(/\.js$/, ".ts"));
          return args.kind === "require-call" ? requireWrapper(path) : { path };
        }
        packageRows[entry.specifier] ??= build.resolve(packageRequest(entry.implementation), { kind: args.kind, resolveDir: shimPackageDir(entry.implementation), pluginData: PACKAGE_RESOLVE_MARK });
        const resolved = await packageRows[entry.specifier];
        return resolved.errors.length > 0 ? { errors: resolved.errors } : { path: resolved.path };
      };
      for (const [name, specifier] of Object.entries(OWN_TREE_ROWS)) {
        const entry = TABLE.entries.find((candidate) => candidate.specifier === specifier);
        if (entry === void 0) continue;
        build.onResolve({ filter: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return void 0;
          return await answerRow(entry, args);
        });
      }
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return void 0;
        return await resolveBrowserField(build, args);
      });
      for (const entry of TABLE.entries) {
        const escaped = entry.specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
        build.onResolve({ filter: new RegExp(entry.prefixOnly === true ? `^node:${escaped}$` : `^(?:node:)?${escaped}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
          return await answerRow(entry, args);
        });
      }
      const sourcemap = build.initialOptions.sourcemap === void 0 || build.initialOptions.sourcemap === false ? false : "inline";
      build.onLoad({ filter: /\.[cm]?ts$/, namespace: "file" }, async (args) => {
        if (!realpathSync6(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync5(args.path, "utf8");
        try {
          const { code } = await build.esbuild.transform(source, { loader: "ts", tsconfigRaw: shimTsconfigRaw, sourcefile: args.path, sourcemap });
          return { contents: withNotice(code), loader: "js" };
        } catch (failure) {
          const errors = failure.errors;
          if (errors === void 0) throw failure;
          return { errors };
        }
      });
      build.onLoad({ filter: /.*/, namespace: REQUIRE_NAMESPACE }, (args) => ({
        contents: `import * as namespace from ${JSON.stringify(args.pluginData)}
const shaped = namespace.default
module.exports = (typeof shaped === 'function' || (typeof shaped === 'object' && shaped !== null)) ? shaped : Object.assign({ __esModule: true }, namespace)
`,
        loader: "js",
        resolveDir: SHIM_DIR2
      }));
      build.onResolve({ filter: /^(?:node:|[a-z_])/ }, (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
        const bare = args.path.replace(/^node:/, "");
        if (specifiers.has(bare) || !(args.path.startsWith("node:") || NODE_BUILTINS.has(args.path))) return void 0;
        return optional.standIn?.(args) ?? {
          errors: [{
            text: `'${args.path}' is a Node builtin the Orivon shim has no module for (imported from ${args.importer === "" ? "the entry point" : args.importer}); see src/shim/module-map.ts`
          }]
        };
      });
    }
  };
}
export {
  browserRule,
  orivonShimPlugin,
  packageOf,
  shimAssets,
  shimTsconfigRaw,
  virtualRoot
};
