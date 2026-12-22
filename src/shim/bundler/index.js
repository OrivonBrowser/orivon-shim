// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { existsSync as existsSync4, readFileSync as readFileSync5, realpathSync as realpathSync6, statSync as statSync4 } from "node:fs";
import { builtinModules as builtinModules2, createRequire as createRequire2 } from "node:module";
import { dirname as dirname7, join as join5, relative as relative4, resolve as resolve5, sep as sep2 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// source-pass.ts
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname } from "node:path";
var SOURCE_LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/;
function afterPrologue(source, code) {
  const prologue = PROLOGUE.exec(source)?.[0] ?? "";
  return `${prologue}${/['"]$/.test(prologue) ? ";" : ""}${code}${source.slice(prologue.length)}`;
}
function loadAcorn() {
  return createRequire(import.meta.url)("acorn");
}
function parseJavaScript(source) {
  const { parse } = loadAcorn();
  for (const sourceType of ["module", "script"]) {
    try {
      return parse(source, { ecmaVersion: "latest", sourceType, allowHashBang: true, allowReturnOutsideFunction: sourceType === "script" });
    } catch {
    }
  }
  return void 0;
}
function* nodesOf(node) {
  const stack = [node];
  for (let next = stack.pop(); next !== void 0; next = stack.pop()) {
    yield next;
    for (const key in next) {
      const value = next[key];
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null && typeof item === "object" && typeof item.type === "string") stack.push(item);
      }
    }
  }
}
async function toJavaScript(build, source, file, loader) {
  const { absWorkingDir, tsconfig, tsconfigRaw, jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects } = build.initialOptions;
  const given = { absWorkingDir, tsconfig, tsconfigRaw, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, jsx: jsx === "preserve" ? "automatic" : jsx };
  const built = await build.esbuild.build({
    ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== void 0)),
    entryPoints: [file],
    outdir: dirname(file),
    bundle: false,
    write: false,
    sourcemap: "inline",
    logLevel: "silent",
    plugins: [{ name: "given-source", setup: (one) => {
      one.onLoad({ filter: /.*/ }, () => ({ contents: source, loader }));
    } }]
  });
  return built.outputFiles[0]?.text ?? source;
}
function registerSourcePass(build, packageSources, steps) {
  if (steps.length === 0) return;
  build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: "file" }, async (args) => {
    const extension = extname(args.path);
    const first = build.initialOptions.loader?.[extension] ?? SOURCE_LOADERS[extension];
    if (first === void 0 || !Object.values(SOURCE_LOADERS).includes(first)) return void 0;
    let loader = first;
    const source = readFileSync(args.path, "utf8");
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

// global-bindings.ts
var NAMES = ["CompressionStream", "DecompressionStream"];
var FROM = "orivon-node-shim/global-compression";
var probeOf = (name) => `__orivon_shim_free_${name}`;
var PROBES = Object.fromEntries(NAMES.map((name) => [name, probeOf(name)]));
var mentioned = (source) => /\bbrotli\b/.test(source) ? NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(source)) : [];
async function read(build, source, loader, candidates) {
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: "silent" });
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: "file" }, metafile: true, write: false, bundle: false, logLevel: "silent" });
    return { free: candidates.filter((name) => code.includes(probeOf(name))), module: Object.values(built.metafile.inputs)[0]?.format === "esm" };
  } catch {
    return void 0;
  }
}
function globalBindingsStep(build, skip) {
  return {
    wants: (source, file) => mentioned(source).length > 0 && !skip(file),
    apply: async (source, _file, loader) => {
      const found = await read(build, source, loader, mentioned(source));
      if (found === void 0 || found.free.length === 0) return void 0;
      const names = found.free.join(", ");
      const added = found.module ? `import { ${names} } from ${JSON.stringify(FROM)};` : `var { ${names} } = require(${JSON.stringify(FROM)});`;
      return afterPrologue(source, added);
    }
  };
}

// child-modules.ts
import { realpathSync as realpathSync2 } from "node:fs";
import { dirname as dirname2, join as join2, relative, resolve } from "node:path";

// program-platform.ts
import { existsSync, readFileSync as readFileSync2, statSync } from "node:fs";
import { join } from "node:path";
var EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.js"];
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
function takesNodeBuilds(builds, role) {
  if (builds !== void 0) return builds === "node";
  return role === "main" || role === "process";
}
function useNodeBuilds(options) {
  if (options.platform === "node" || options.platform === "neutral") return;
  options.platform = "node";
  if (options.format === void 0 && options.bundle === true) options.format = "iife";
}
var NODE_EXPORT_EVERYWHERE = /^unicorn-magic$/;
function nodeExportOf(dir) {
  const { exports } = JSON.parse(readFileSync2(join(dir, "package.json"), "utf8"));
  const node = (exports?.["."] ?? exports)?.node;
  const file = typeof node === "string" ? node : node?.default ?? node?.import;
  return file === void 0 ? void 0 : join(dir, file);
}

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

// child-modules.ts
var CHILD_FOLDER = "orivon-child";
var CALL = /(?<![\w$.]|function\s)fork\s*\(\s*|\b(?:child_process|childProcess|cp)\s*\.\s*fork\s*\(\s*/g;
var LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + "`[^`\\\\$\\n]*`)";
var DIR = String.raw`(?:__dirname|import\.meta\.dirname)`;
var FORMS = [
  // './child.js' and 'child.js': against the working folder, which is the app's root.
  { pattern: new RegExp(`^(${LITERAL})$`), at: ([name], _folder, root) => resolve(root, name) },
  // join(__dirname, 'a', 'b.js'), path.resolve(import.meta.dirname, '../b.js')
  { pattern: new RegExp(`^(?:path\\s*\\.\\s*)?(?:join|resolve)\\s*\\(\\s*${DIR}\\s*,\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*,?\\s*\\)$`), at: ([list], folder) => join2(folder, ...list.split("\0")) },
  // __dirname + '/b.js' and `${__dirname}/b.js`
  { pattern: new RegExp(`^${DIR}\\s*\\+\\s*(${LITERAL})$`), at: ([name], folder) => join2(folder, name) },
  { pattern: new RegExp(`^\`\\$\\{${DIR}\\}([^\`$]*)\`$`), at: ([name], folder) => join2(folder, name) },
  // require.resolve('./b'), new URL('./b.js', import.meta.url), and fileURLToPath of it
  { pattern: new RegExp(`^require\\s*\\.\\s*resolve\\s*\\(\\s*(${LITERAL})\\s*\\)$`), at: ([name], folder) => resolve(folder, name), replaced: true },
  { pattern: new RegExp(`^(?:fileURLToPath\\s*\\(\\s*)?new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*import\\.meta\\.url\\s*\\)\\s*\\)?$`), at: ([name], folder) => resolve(folder, name), replaced: true }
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
  for (const call of mask.matchAll(CALL)) {
    const from = call.index + call[0].length;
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
  const given = resolve(options.appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync2(given);
  } catch {
  }
  const children = /* @__PURE__ */ new Map();
  const listed2 = (options.forks || []).map((name) => resolve(root, name));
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
    const into = resolve(absWorkingDir ?? process.cwd(), folder);
    for (const child of children.values()) {
      const name = outputName(child.path, root);
      const { entryPoints: _entries, stdin: _stdin, outdir: _outdir, outfile: _outfile, inject: _inject, plugins: _plugins, metafile: _metafile, splitting: _splitting, ...shared } = build.initialOptions;
      const { children: _children, forks: _forks, ...each } = options;
      const settings = { ...shared, entryPoints: [child.file], outfile: join2(into, name), bundle: true, format: "esm", plugins: plugin({ ...each, builds: "node" }) };
      const built = await build.esbuild.build(settings);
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
  "orivon-node-shim/event-target-listeners": "polyfills/event-target-listeners.ts",
  "orivon-node-shim/global-ports": "node-globals/ports.ts",
  "orivon-node-shim/global-stream-from": "node-globals/stream-from.ts",
  "orivon-node-shim/global-timer-promises": "node-globals/timer-promises.ts",
  "orivon-node-shim/global-performance": "node-globals/performance.ts",
  "orivon-node-shim/global-console": "node-globals/console.ts",
  "orivon-node-shim/global-compression": "node-globals/compression.ts"
};
var FEATURES = [
  { words: [/\bgetBuiltinModule\b/], modules: ["orivon-node-shim/builtins-all"] },
  { words: [/\bgetBuiltinModule\b/, /\bnode:sqlite\b/], modules: ["orivon-node-shim/builtins-sqlite"] },
  { words: [/\bdlopen\b/], modules: ["orivon-node-shim/addon"] },
  { words: [/\bloadEnvFile\b/], modules: ["orivon-node-shim/fs", "orivon-node-shim/util"] },
  { words: [/\bprocess(?:(?:\?\.|\.)binding\b|(?:\?\.)?\[\s*(['"`])binding\1\s*\])/], modules: ["orivon-node-shim/process-bindings"] },
  { words: [/\bgetEventListeners\b/], modules: ["orivon-node-shim/event-target-listeners"], records: true },
  // Node's globals that a page's lack a member of (node-globals/). A shared runtime carries `perf_hooks` and `console`.
  { words: [/\b(?:MessageChannel|MessagePort|BroadcastChannel)\b/], modules: ["orivon-node-shim/global-ports"], records: true },
  { words: [/\bReadableStream\s*(?:\??\.\s*from\b|\[\s*['"`]from['"`]\s*\])/], modules: ["orivon-node-shim/global-stream-from"], records: true },
  { words: [/\bpromisify\b/, /\bset(?:Timeout|Immediate)\b/], modules: ["orivon-node-shim/global-timer-promises"], records: true },
  { words: [/\bperformance\s*\??\.\s*(?:timerify|eventLoopUtilization|nodeTiming|markResourceTiming)\b/], modules: ["orivon-node-shim/global-performance"] },
  { words: [/\bconsole\s*\??\.\s*Console\b/], modules: ["orivon-node-shim/global-console"] }
];
var wanted = (source, shared) => FEATURES.filter((feature) => (!shared || feature.records === true) && feature.words.every((word) => word.test(source)));
async function isModule(build, source, loader) {
  try {
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: "file" }, metafile: true, write: false, bundle: false, logLevel: "silent" });
    return Object.values(built.metafile.inputs)[0]?.format === "esm";
  } catch {
    return void 0;
  }
}
var FUNCTIONS = /* @__PURE__ */ new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
function declaresRequire(program) {
  const named = (node) => node?.name === "require";
  const top = program.body.some((statement) => {
    const node = statement.declaration ?? statement;
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") return named(node.id);
    return node.type === "VariableDeclaration" && node.declarations.some((one) => named(one.id));
  });
  const stack = [...program.body];
  for (let node = stack.pop(); node !== void 0 && !top; node = stack.pop()) {
    if (FUNCTIONS.has(node.type)) continue;
    if (node.type === "VariableDeclaration" && node.kind === "var" && node.declarations.some((one) => named(one.id))) return true;
    for (const key in node) {
      const value = node[key];
      for (const item of Array.isArray(value) ? value : [value]) if (typeof item?.type === "string") stack.push(item);
    }
  }
  return top;
}
var requires = (statement) => {
  if (FUNCTIONS.has(statement.type)) return false;
  return [...nodesOf(statement)].some((node) => node.type === "CallExpression" && node.callee.name === "require" && node.arguments[0]?.type === "Literal");
};
function loadPoint(source, program, words) {
  let lastRequire;
  let hoisted = false;
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") continue;
    const node = statement.declaration ?? statement;
    const names = words.some((word) => word.test(source.slice(statement.start, statement.end)));
    if (node.type === "FunctionDeclaration") hoisted ||= names;
    else if (names) return hoisted ? lastRequire : statement.start;
    if (requires(statement)) lastRequire = statement.end;
  }
  return lastRequire;
}
var DECLARES_REQUIRE = /\b(?:var|let|const|function|class)\s+require\b/;
function namedFeaturesStep(build, shared, skip) {
  return {
    wants: (source, file) => wanted(source, shared).length > 0 && !skip(file),
    apply: async (source, file, loader) => {
      const features = wanted(source, shared);
      const module = await isModule(build, source, loader);
      if (module === void 0) return void 0;
      let text = source;
      if (loader !== "js") text = await toJavaScript(build, source, file, loader);
      const program = parseJavaScript(text);
      const own = program !== void 0 && DECLARES_REQUIRE.test(text) && declaresRequire(program);
      const load = (name) => `require(${JSON.stringify(name)});`;
      const early = features.filter((feature) => feature.records === true).flatMap((feature) => feature.modules);
      const late = features.filter((feature) => feature.records !== true);
      const modules = late.flatMap((feature) => feature.modules);
      let first = early.map((name) => module ? `import ${JSON.stringify(name)};` : load(name)).join("");
      let contents = text;
      if (own && module) {
        contents = `${contents}
;${modules.map((name) => `import ${JSON.stringify(name)};`).join("")}`;
      } else if (own) {
        const body = afterPrologue(contents, `${modules.map(load).join("")};(function(){`);
        contents = `${body}
}).call(this);`;
      } else if (modules.length > 0) {
        const at = program === void 0 ? void 0 : loadPoint(text, program, late.flatMap((feature) => feature.words));
        if (at === void 0) first += modules.map(load).join("");
        else contents = `${text.slice(0, at)};${modules.map(load).join("")}${text.slice(at)}`;
      }
      if (first !== "") contents = afterPrologue(contents, first);
      return loader === "js" ? contents : { contents, loader: "js" };
    }
  };
}

// plugin-options.ts
import { readFileSync as readFileSync3, realpathSync as realpathSync4 } from "node:fs";
import { basename, dirname as dirname5, relative as relative3, resolve as resolve3 } from "node:path";
import { fileURLToPath } from "node:url";

// program-identity.ts
import { existsSync as existsSync2, realpathSync as realpathSync3, statSync as statSync2 } from "node:fs";
import { builtinModules } from "node:module";
import { dirname as dirname3, extname as extname2, join as join3, resolve as resolve2 } from "node:path";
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
    const base = resolve2(from, name);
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
var SCRIPT = `${ENTRY}script`;
var META = "__orivonImportMeta";
function scriptSource() {
  return `const url = globalThis.document?.currentScript?.src || globalThis[Symbol.for('orivon.shim.served')]?.get(typeof process === 'object' ? process.argv?.[1] : undefined) || globalThis.location?.href
const builtins = ${JSON.stringify(builtinModules)}
export default (filename, dirname, main) => ({
  url, filename, dirname, main,
  resolve (specifier) {
    const name = String(specifier)
    if (name.startsWith('node:')) return name
    if (builtins.includes(name)) return 'node:' + name
    if (/^(?:\\.{0,2}\\/|[a-z][a-z0-9+.-]*:)/i.test(name)) return new URL(name, url).href
    throw Object.assign(new Error("Cannot find package '" + name + "' imported from " + filename), { code: 'ERR_MODULE_NOT_FOUND' })
  }
})
`;
}
function emptiesImportMeta({ format, platform }) {
  return (format ?? (platform === "neutral" ? "esm" : "iife")) !== "esm";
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
function blockEnd(mask, open) {
  let depth = 0;
  for (let at = open; at < mask.length; at++) {
    if (mask[at] === "{") depth++;
    else if (mask[at] === "}" && --depth === 0) return at + 1;
  }
  return mask.length;
}
function parameterBodies(mask, name) {
  const bound = new RegExp(`(?:^|[,{\\[]|\\.\\.\\.)\\s*${escapeName(name)}\\s*(?=$|[,=:?}\\]])`);
  const bodies = [];
  for (const list of matches(mask, /\(([^()]*)\)\s*(?::\s*[\w$<>[\]|&. ]+?)?\s*(=>\s*\{?|\{)/g)) {
    if (!bound.test(list[1]) || /(?<![\w$.])(?:if|while|for|switch|with|catch)\s*$/.test(mask.slice(0, list.index))) continue;
    if (!list[2].endsWith("{")) return void 0;
    const open = list.index + list[0].length - 1;
    bodies.push([open, blockEnd(mask, open)]);
  }
  return bodies;
}
function createdRequires(source, mask) {
  const create = `(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)?(?:${aliases(mask, "createRequire")})\\s*\\(\\s*${META_URL}\\s*\\)`;
  const calls = [];
  let ownRequire = false;
  const literal = (start, end, after) => {
    const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(after));
    if (call !== null) calls.push({ start, end, request: call[2] });
  };
  for (const match of matches(mask, new RegExp(`(?<![\\w$.])${create}\\s*\\(`, "g"))) {
    literal(match.index, match.index + match[0].slice(0, -1).trimEnd().length, match.index + match[0].length);
  }
  for (const declared of matches(mask, new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${create}(?!\\s*\\()`, "g"))) {
    const name = declared[1];
    const word = `(?<![\\w$])${escapeName(name)}(?![\\w$])`;
    const declarations = matches(mask, new RegExp(`(?:\\b(?:const|let|var|function|class)\\s+${word}|${word}\\s*=>|(?:function[^()]*|catch\\s*)\\([^()]*${word}[^()]*\\))`, "g"));
    const shadowed = declarations.length === 1 ? parameterBodies(mask, name) : void 0;
    if (shadowed === void 0) continue;
    for (const call of matches(mask, new RegExp(`(?<![\\w$.])${escapeName(name)}\\s*\\(`, "g"))) {
      if (shadowed.some(([from, to]) => call.index > from && call.index < to)) continue;
      literal(call.index, call.index + name.length, call.index + call[0].length);
    }
    ownRequire ||= name === "require" && !/export\s*\{[^}]*(?<![\w$])require(?![\w$])/.test(mask);
  }
  const renames = (bundled) => {
    if (!ownRequire) return [];
    const out = [];
    for (const use of matches(mask, /(?<![\w$.])require(?![\w$])/g)) {
      const rest = mask.slice(use.index + use[0].length);
      if (bundled.has(use.index) || /^\s*:/.test(rest)) continue;
      const shorthand = /[{,]\s*$/.test(mask.slice(0, use.index)) && /^\s*[,}]/.test(rest);
      out.push({ start: use.index, end: use.index + use[0].length, text: shorthand ? "require: __orivonRequire" : "__orivonRequire" });
    }
    return out;
  };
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
var OWN_MODULE = /\b(?:const|let|var|function|class)\s+module(?![\w$])|[(,]\s*module\s*(?=[,)=])|(?<![\w$.])module\s*=>|\{[^{}]*(?<![\w$.])module(?![\w$])[^{}]*\}\s*(?:=[^=]|of\b)/;
var WANTS = /import\s*\.\s*meta|require\s*\.\s*main|module\s*\.\s*parent|createRequire|Console/;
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
    if (args.path === "script") return { contents: scriptSource(), loader: "js" };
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
      const classic = emptiesImportMeta(build.initialOptions);
      const replace = (start, length, text) => {
        edits.push({ start, end: start + length, text });
      };
      for (const match of matches(mask, /(?<![\w$.])import\s*\.\s*meta\s*\.\s*(dirname|filename|main)(?![\w$])(?!\s*=[^=])/g)) {
        const name = match[1];
        replace(match.index, match[0].length, name === "main" ? String(entry) : `(${name === "dirname" ? place.dirname : place.filename})`);
      }
      for (const match of matches(mask, /\{[^{}]*(?<![\w$])(?:dirname|filename|main)(?![\w$])[^{}]*\}\s*=\s*(import\s*\.\s*meta)(?![\w$])(?!\s*\.)/g)) {
        const meta2 = match[1];
        replace(match.index + match[0].length - meta2.length, meta2.length, `({ url: ${classic ? META : "import.meta"}.url, dirname: ${place.dirname}, filename: ${place.filename}, main: ${String(entry)} })`);
      }
      const compared = /* @__PURE__ */ new Set();
      const esm = isEsm(mask, file);
      const program = entries.size === 1 ? [...entries][0] : void 0;
      if (!esm && program !== void 0) {
        for (const match of matches(mask, /(?<![\w$.])require\s*\.\s*main\s*\.\s*require\s*\(/g)) {
          const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(match.index + match[0].length));
          if (call === null) continue;
          const request = call[2];
          const target = request.startsWith(".") ? resolve2(dirname3(program), request) : request;
          if (!await bundles(build, target, file)) continue;
          const length = match[0].length + call[0].length;
          compared.add(match.index);
          replace(match.index, length, `require(${JSON.stringify(target)}${"\n".repeat(source.slice(match.index, match.index + length).split("\n").length - 1)})`);
        }
      }
      if (!esm && !OWN_MODULE.test(mask)) {
        for (const match of matches(mask, /(?<![\w$.]|delete\s)module\s*\.\s*parent(?![\w$])(?!\s*(?:=[^=]|\|\|=|\?\?=|&&=))/g)) {
          replace(match.index, match[0].length, entry ? "null" : MAIN);
        }
      }
      for (const match of matches(mask, /(?<![\w$.])(?:require\s*\.\s*main\s*([!=])==?\s*module(?![\w$.])|module\s*([!=])==?\s*require\s*\.\s*main(?![\w$.]))/g)) {
        compared.add(match.index + match[0].indexOf("require"));
        replace(match.index, match[0].length, String(entry === ((match[1] ?? match[2]) === "=")));
      }
      for (const match of matches(mask, /(?<![\w$.])require\s*\.\s*main(?![\w$])(?!\s*=[^=])/g)) {
        if (!compared.has(match.index)) replace(match.index, match[0].length, MAIN);
      }
      for (const at of fileUrlReads(source, mask)) replace(at, "import.meta.url".length, `(${place.url})`);
      const { calls, renames } = createdRequires(source, mask);
      const bundled = /* @__PURE__ */ new Set();
      for (const call of calls) {
        if (!await bundles(build, call.request, file)) continue;
        bundled.add(call.start);
        const text = source.slice(call.start, call.end);
        if (text === "require") continue;
        for (let at = edits.length - 1; at >= 0; at--) if (edits[at].start >= call.start && edits[at].end <= call.end) edits.splice(at, 1);
        replace(call.start, call.end - call.start, `require${"\n".repeat(text.split("\n").length - 1)}`);
      }
      edits.push(...renames(bundled).filter((rename) => !edits.some((edit) => rename.start < edit.end && edit.start < rename.end)));
      let usesMeta = classic && edits.some((edit) => edit.text.includes(META));
      if (classic) {
        const defined = Object.keys(build.initialOptions.define ?? {}).filter((key) => key.startsWith("import.meta"));
        for (const match of matches(mask, /(?<![\w$.])import\s*\.\s*meta(?![\w$])/g)) {
          const end = match.index + match[0].length;
          const member = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(mask.slice(end))?.[1];
          const reached = member === void 0 ? "import.meta" : `import.meta.${member}`;
          if (defined.some((key) => key === reached || key.startsWith(`${reached}.`))) continue;
          if (edits.some((edit) => match.index < edit.end && edit.start < end)) continue;
          replace(match.index, match[0].length, META);
          usesMeta = true;
        }
      }
      let contents = source;
      for (const edit of edits.sort((a, b) => b.start - a.start)) contents = contents.slice(0, edit.start) + edit.text + contents.slice(edit.end);
      const usesConsoleClass = matches(source, CONSOLE_CLASS).some((match) => mask[match.index] !== " ");
      const first = [...entry && !injected ? [`${ENTRY}${file}`] : [], ...usesConsoleClass ? ["console"] : []].map((name) => esm ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`).join("");
      const meta = usesMeta ? `import __orivonMetaOf from ${JSON.stringify(SCRIPT)};var ${META} = __orivonMetaOf(${place.filename}, ${place.dirname}, ${String(entry)});` : "";
      if (first + meta !== "") contents = afterPrologue(contents, first + meta);
      return contents === source ? void 0 : contents;
    }
  };
}

// runtime-imports.ts
import { createHash } from "node:crypto";
import { dirname as dirname4, relative as relative2 } from "node:path";
var RELATIVE = /^\.\.?\//;
var isString = (node) => node.type === "Literal" && typeof node.value === "string";
var isPlainTemplate = (node) => node.type === "TemplateLiteral" && node.expressions.length === 0;
function esbuildBundles(argument2) {
  if (isString(argument2) || isPlainTemplate(argument2)) return true;
  if (argument2.type === "ConditionalExpression") return isString(argument2.consequent) && isString(argument2.alternate);
  if (argument2.type === "TemplateLiteral") return RELATIVE.test(argument2.quasis[0].value.raw);
  let left = argument2;
  while (left.type === "BinaryExpression" && left.operator === "+") left = left.left;
  return left !== argument2 && isString(left) && RELATIVE.test(left.value);
}
var LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"json"}}):t==="css"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"css"}}):import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a)},s,o))';
var OPEN = `Reflect.apply(${LOADER},void 0,[`;
var CLOSE = "])";
var OPENING = /import(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(/y;
var EVALUATED = 'globalThis[Symbol.for("orivon.module.evalImports")]';
var stringValue = (node) => isString(node) ? node.value : isPlainTemplate(node) ? node.quasis[0].value.cooked : void 0;
function compiledCode(node, bound) {
  if (node.type !== "CallExpression" && node.type !== "NewExpression") return void 0;
  const callee = node.callee;
  const target = callee.type === "SequenceExpression" ? callee.expressions.at(-1) : callee;
  if (target.type !== "Identifier" || target.name !== "Function" && target.name !== "eval" || bound.has(target.name)) return void 0;
  if (target.name === "eval" && node.type === "NewExpression") return void 0;
  const given = node.arguments;
  const texts = (target.name === "eval" ? given.slice(0, 1) : given).map(stringValue);
  const code = texts.at(-1);
  if (code === void 0 || texts.includes(void 0) || !/\bimport\b/.test(code)) return void 0;
  const head = target.name === "eval" ? "" : `(function (${texts.slice(0, -1).join(",")}
) {
`;
  const program = parseJavaScript(target.name === "eval" ? code : `${head}${code}
})`);
  if (program === void 0) return void 0;
  return { literal: given[target.name === "eval" ? 0 : given.length - 1], code, program, lead: head.length };
}
function declaredNames(nodes) {
  const names = /* @__PURE__ */ new Set();
  const add = (node) => {
    if (node?.type === "Identifier") names.add(node.name);
  };
  for (const node of nodes) {
    if (node.type === "VariableDeclarator" || node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") add(node.id);
    if (node.type === "ImportSpecifier" || node.type === "ImportDefaultSpecifier") add(node.local);
    if (/Function/.test(node.type)) for (const parameter of node.params) add(parameter);
  }
  return names;
}
function passedStrings(made, nodes) {
  const calls = (test) => nodes.filter((node) => node.type === "CallExpression" && test(node.callee));
  const nameOf = (node) => node?.type === "MemberExpression" && node.computed !== true ? node.property.name : node?.name;
  const holds = (value) => value === made || value?.type === "CallExpression" && value.callee === made;
  const kept = nodes.flatMap((node) => node.type === "VariableDeclarator" && holds(node.init) ? [nameOf(node.id)] : node.type === "AssignmentExpression" && holds(node.right) ? [nameOf(node.left)] : []);
  const found = calls((callee) => callee === made || callee.type === "CallExpression" && callee.callee === made || kept.includes(nameOf(callee)));
  return found.flatMap((call) => call.arguments.map(stringValue)).filter((value) => value !== void 0);
}
async function compiledChanges(build, source, nodes, file) {
  const bound = declaredNames(nodes);
  const changes = [];
  for (const node of nodes) {
    const found = compiledCode(node, bound);
    if (found === void 0) continue;
    const imports = [...nodesOf(found.program)].filter((one) => one.type === "ImportExpression");
    if (imports.length === 0) continue;
    const id = createHash("sha256").update(`${relative2(build.initialOptions.absWorkingDir ?? process.cwd(), file)}:${node.start}`).digest("hex").slice(0, 12);
    const code = apply(found.code, imports.map((one) => {
      const start2 = one.start - found.lead;
      OPENING.lastIndex = start2;
      const opening = OPENING.exec(found.code)[0];
      return { start: start2, end: start2 + opening.length, text: `${EVALUATED}["${id}"](` };
    }));
    const written = imports.map((one) => stringValue(one.source)).filter((value) => value !== void 0);
    const seen = [];
    for (const name of /* @__PURE__ */ new Set([...written, ...written.length === imports.length ? [] : passedStrings(node, nodes)])) {
      const resolved = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname4(file), importer: file });
      if (resolved.errors.length === 0 && !resolved.external) seen.push(name);
    }
    const literals = seen.map((name) => `s===${JSON.stringify(name)}?import(${JSON.stringify(name)}):`).join("");
    const { start, end } = found.literal;
    const lines = source.slice(start, end).replace(/[^\n]/g, "");
    changes.push({ start, end, text: `((${EVALUATED}??={})["${id}"]??=(s,o)=>${literals}(${LOADER})(s,o),${JSON.stringify(code)})${lines}` });
  }
  return changes;
}
function importChanges(source, nodes) {
  return nodes.filter((node) => node.type === "ImportExpression" && !esbuildBundles(node.source)).flatMap((node) => {
    OPENING.lastIndex = node.start;
    const opening = OPENING.exec(source)[0];
    return [{ start: node.start, end: node.start + opening.length, text: `${OPEN}${opening.replace(/[^\n]/g, "")}` }, { start: node.end - 1, end: node.end, text: CLOSE }];
  });
}
async function registerChanges(build, source, nodes, file) {
  if (!nodes.some((node) => isString(node) && /^(?:node:)?module$/.test(node.value))) return [];
  const changes = [];
  for (const node of nodes) {
    if (node.type !== "CallExpression") continue;
    const callee = node.callee;
    const called = callee.type === "MemberExpression" && callee.computed !== true ? callee.property : callee;
    const literal = node.arguments[0];
    if (called.name !== "register" || literal === void 0 || !(isString(literal) || isPlainTemplate(literal))) continue;
    const text = source.slice(literal.start, literal.end);
    const name = text.slice(1, -1);
    if (text.includes("\\") || name.startsWith("data:")) continue;
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname4(file), importer: file });
    if (found.errors.length > 0 || found.external) continue;
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${text},()=>import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ${text})),${text})` });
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
var NON_LITERAL_IMPORT = /(?<![#$\w])import\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*\((?!\s*(?:'[^'\\\n]*'|"[^"\\\n]*")\s*[,)])/;
var REGISTERS = /\bregister\s*\(\s*['"`]/;
var compiles = (source) => /\bimport\s*\(/.test(source) && /\b(?:Function|eval)\b/.test(source);
function runtimeImportStep(build, skips) {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source) || compiles(source)) && !skips(file),
    apply: async (source, file, loader) => {
      let text = source;
      let compiled;
      if (loader !== "js") {
        try {
          text = await toJavaScript(build, source, file, loader);
        } catch {
          return void 0;
        }
        compiled = "js";
      }
      const program = parseJavaScript(text);
      if (program === void 0) return void 0;
      const nodes = [...nodesOf(program)];
      const changes = [...importChanges(text, nodes), ...await compiledChanges(build, text, nodes, file), ...await registerChanges(build, text, nodes, file)];
      if (changes.length === 0) return void 0;
      const contents = apply(text, changes);
      if (parseJavaScript(contents) === void 0) return void 0;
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
function namesSource(specifier, read2, none) {
  const from = JSON.stringify(specifier);
  return [
    `export * from ${from}`,
    `export default require(${from})`,
    ...read2.length > 0 ? [`export const { ${read2.join(", ")} } = require(${from}) ?? {}`] : [],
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
var PROBES2 = { __dirname: "__orivon_shim_free_dirname", __filename: "__orivon_shim_free_filename" };
async function freeNames(build, source, loader) {
  const mentioned2 = SCOPED.filter((name) => source.includes(name));
  if (mentioned2.length === 0) return mentioned2;
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES2, logLevel: "silent" });
    return mentioned2.filter((name) => code.includes(PROBES2[name]));
  } catch {
    return mentioned2.filter((name) => !new RegExp(`\\b(?:const|let|var|class|function|import)\\b[^;\\n]*\\b${name}\\b`).test(source));
  }
}
function mirrored(appRoot, file) {
  return relative3(appRoot, file).split(/[\\/]/).filter((part) => part !== "..").join("/");
}
function rootOf(build, appRoot) {
  const given = resolve3(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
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
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve3(dirname5(args.importer), args.path) : args.path;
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
import { dirname as dirname6, extname as extname3, join as join4, resolve as resolve4, sep } from "node:path";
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
    "Utf8Stream",
    // `node:wasi`'s `start` reads and writes files synchronously on a page.
    "WASI"
  ]
};
var ALWAYS_PACKAGES = ["better-sqlite3"];
var ALWAYS = new RegExp(`\\b(?:${SYNC_NAMES.always.join("|")})\\b|['"](?:${ALWAYS_PACKAGES.join("|")})['"]`);
var CHILD = /\b(?:spawnSync|execSync|execFileSync)\b/;
var LARGE = new RegExp(`\\b(?:${SYNC_NAMES.large.join("|")})\\b`);
var WAITS = /\bAtomics\s*\.\s*wait\b/;
var THREADS = /* @__PURE__ */ new Set(["worker_threads", "node:worker_threads"]);
var SHIM_DIR = fileURLToPath2(new URL("../", import.meta.url));
var AGENT_NAME = "orivon-shim-sync-agent.js";
var RUN_NAME = "orivon-shim-sync-run.js";
var RUN_ENTRY = join4(SHIM_DIR, "child-process", "sync-run.ts");
var SCRIPT2 = /\.(?:[cm]?[jt]s|[jt]sx)$/;
var LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var ENTRY_SUFFIX = "?orivon-sync";
var HELD = "orivon-shim-held:";
var BEGIN = "orivon-shim-sync-begin:";
var BEGIN_NAMESPACE = "orivon-shim-sync-begin";
var MODULES = {
  "orivon-node-shim/sync-slot": join4("fs", "sync-agent.ts"),
  "orivon-node-shim/spare-slot": join4("worker", "spare-slot.ts"),
  "orivon-node-shim/sync-hold": join4("fs", "sync-hold.ts")
};
function entryFile(build, path) {
  const base = resolve4(build.initialOptions.absWorkingDir ?? process.cwd(), path);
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
    return { child: false, need: void 0, waits: false, imports: [], exportsDefault: false };
  }
  let code = source;
  try {
    const loader = build.initialOptions.loader?.[extname3(file)] ?? LOADERS[extname3(file)] ?? "js";
    code = (await build.esbuild.transform(source, { loader, minifyWhitespace: true, legalComments: "none", logLevel: "silent" })).code;
  } catch {
  }
  const imports = [...code.matchAll(IMPORTS)].map((match) => [match[2], match[0].startsWith("require") ? "require-call" : "import-statement"]);
  return { child: CHILD.test(code), need: ALWAYS.test(code) ? "always" : LARGE.test(code) ? "large" : void 0, waits: WAITS.test(code), imports, exportsDefault: /\bexport\s*default\b|\bas default\b/.test(code) };
}
async function needOfEntry(build, entry, isShimTree2, sources) {
  const read2 = (file) => {
    let source = sources.get(file);
    if (source === void 0) sources.set(file, source = readSource(build, file));
    return source;
  };
  const seen = /* @__PURE__ */ new Set([entry]);
  let need;
  let runsChild = false;
  let waits = false;
  let threads = false;
  let level = [entry];
  while (level.length > 0 && !(need === "always" && waits && threads && runsChild)) {
    const next = [];
    await Promise.all(level.map(async (file) => {
      const source = await read2(file);
      runsChild ||= source.child;
      if (source.need === "always" || need === void 0) need = source.need ?? need;
      waits ||= source.waits;
      threads ||= source.imports.some(([specifier]) => THREADS.has(specifier));
      await Promise.all(source.imports.map(async ([specifier, kind]) => {
        const found = await build.resolve(specifier, { kind, resolveDir: dirname6(file), importer: file, namespace: "file" });
        const path = found.path;
        if (found.errors.length > 0 || found.external || found.namespace !== "file" || seen.has(path) || !SCRIPT2.test(path) || !existsSync3(path) || isShimTree2(path)) return;
        seen.add(path);
        next.push(path);
      }));
    }));
    level = next;
  }
  const spare = waits && threads;
  return need === void 0 && !spare ? void 0 : { need, spare, runsChild, exportsDefault: (await read2(entry)).exportsDefault };
}
var slotsOf = (entry) => [...entry.need === void 0 ? [] : ["orivon-node-shim/sync-slot"], ...entry.spare ? ["orivon-node-shim/spare-slot"] : []];
function heldEntry(file, entry, format, shared) {
  const held = JSON.stringify(HELD + file);
  const slots = shared ? [] : slotsOf(entry);
  if (format === "esm") {
    return [
      `import { end } from ${JSON.stringify(BEGIN + (entry.need ?? "none") + (entry.spare ? "+spare" : ""))}`,
      `import ${held}`,
      `export * from ${held}`,
      ...entry.exportsDefault ? [`export { default } from ${held}`] : [],
      "end()",
      ""
    ].join("\n");
  }
  return [
    ...slots.map((slot) => `require(${JSON.stringify(slot)})`),
    `module.exports = require('orivon-node-shim/sync-hold').hold(function () { return require(${held}) }, ${JSON.stringify(entry.need ?? "none")}, ${String(entry.spare)})`,
    ""
  ].join("\n");
}
function listed(outDir, name) {
  for (const dir of [outDir, dirname6(outDir), dirname6(dirname6(outDir))]) {
    const manifest = join4(dir, ".well-known", "orivon.json");
    if (!existsSync3(manifest)) continue;
    try {
      const { assets } = JSON.parse(readFileSync4(manifest, "utf8"));
      return Array.isArray(assets) && assets.some((asset) => typeof asset === "string" && asset.split("/").pop() === name);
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
    if (file === void 0 || !SCRIPT2.test(file) || file.startsWith(`${SHIM_DIR}${sep}`) || options.isShimTree(file)) return void 0;
    const entry = await needOfEntry(build, file, options.isShimTree, sources);
    if (entry === void 0) return void 0;
    held.set(file, entry);
    return { path: file, suffix: ENTRY_SUFFIX };
  });
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }));
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }));
  build.onResolve({ filter: /^orivon-node-shim\/(?:sync-(?:slot|hold)|spare-slot)$/ }, (args) => ({ path: join4(SHIM_DIR, MODULES[args.path]), sideEffects: true }));
  build.onLoad({ filter: /.*/, namespace: BEGIN_NAMESPACE }, (args) => {
    const [need, spare] = args.path.split("+");
    const slots = options.shared ? [] : slotsOf({ need: need === "none" ? void 0 : need, spare: spare !== void 0 });
    return {
      contents: [
        // Where the helper is looked for: a module script has no `document.currentScript` to say where it is.
        "globalThis[Symbol.for('orivon.shim.sync-script')] = import.meta.url",
        ...slots.map((slot) => `import ${JSON.stringify(slot)}`),
        "import { begin } from 'orivon-node-shim/sync-hold'",
        `const held = begin(${JSON.stringify(need)}, ${String(spare !== void 0)})`,
        "export const end = typeof held === 'function' ? held : await held",
        ""
      ].join("\n"),
      loader: "js",
      resolveDir: SHIM_DIR
    };
  });
  build.onLoad({ filter: SCRIPT2, namespace: "file" }, (args) => {
    const entry = args.suffix === ENTRY_SUFFIX ? held.get(args.path) : void 0;
    if (entry === void 0) return void 0;
    const format = build.initialOptions.format ?? (build.initialOptions.platform === "node" ? "cjs" : "iife");
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: "js", resolveDir: dirname6(args.path), watchFiles: [args.path] };
  });
  build.onEnd(async (result) => {
    if (![...held.values()].some((entry) => entry.need !== void 0)) return;
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions;
    const target = outdir ?? (outfile === void 0 ? void 0 : dirname6(outfile));
    if (target === void 0) return;
    const outDir = resolve4(absWorkingDir ?? process.cwd(), target);
    const runs = [...held.values()].some((entry) => entry.runsChild);
    if (write !== false) {
      mkdirSync(outDir, { recursive: true });
      copyFileSync(join4(SHIM_DIR, "fs", "sync-agent-worker.js"), join4(outDir, AGENT_NAME));
      if (runs && result.errors.length === 0) {
        await build.esbuild.build({
          entryPoints: [RUN_ENTRY],
          outfile: join4(outDir, RUN_NAME),
          bundle: true,
          format: "esm",
          platform: "browser",
          minify: true,
          legalComments: "eof",
          logLevel: "silent",
          plugins: [options.plugin()]
        });
      }
    }
    for (const name of runs ? [AGENT_NAME, RUN_NAME] : [AGENT_NAME]) {
      if (listed(outDir, name)) continue;
      result.warnings.push({
        id: "orivon-shim-sync-agent",
        pluginName: "orivon-shim",
        location: null,
        notes: [],
        detail: void 0,
        text: `This program makes synchronous calls that need ${name}: add "${name}" to "assets" in the app's .well-known/orivon.json, and serve it beside the bundle.`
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
var NODE_BUILTINS = new Set(builtinModules2);
var EMPTY_MODULE = `${HERE}empty.cjs`;
var REMOTE_MAIN = "@electron/remote/main";
var REMOTE_MAIN_MODULE = `${HERE}remote-main.cjs`;
var PACKAGE_RESOLVE_MARK = "orivon-shim-package-resolve";
var REQUIRE_NAMESPACE = "orivon-shim-require";
var PACKAGE_SOURCES = `${join5(realpathSync6(PACKAGE_ROOT), "src")}${sep2}`;
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire2(join5(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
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
  return relative4(PACKAGE_ROOT, file).split(sep2).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var ATOMICS_WAIT = join5(SHIM_DIR2, "polyfills", "atomics-wait.ts");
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
    { name: "orivon-shim-sync-agent.js", path: join5(SHIM_DIR2, "fs", "sync-agent-worker.js") },
    // What `node -e` and a script of the site's folder run in (child-process/node-program.ts).
    { name: "orivon-node.js", path: join5(SHIM_DIR2, "child-process", "node-runner.js") }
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
    known = resolveFile(resolve5(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted2) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve5(info.dir, key)).includes(wanted2)) return value === false ? false : resolve5(info.dir, value);
    } else if (key === wanted2) {
      return value === false ? false : value.startsWith(".") ? resolve5(info.dir, value) : value;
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
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep2}`))) return false;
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
  return { info, file: resolveFile(resolve5(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve5(dirname7(args.importer), request) : request);
    const wanted2 = isRelative ? resolveFile(resolve5(dirname7(args.importer), request)) : void 0;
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
    const file = resolveFile(resolve5(dirname7(args.importer), request));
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
      if (takesNodeBuilds(options.builds, options.role)) useNodeBuilds(build.initialOptions);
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
        isShimTree,
        // The module the helper loads to run a synchronous child is built with the same plugin.
        plugin: () => orivonShimPlugin()
      });
      const forked = options.dirname === void 0 ? [registerChildModules(build, options, TABLE.virtualRoot, (each) => [orivonShimPlugin(each)]).step] : [];
      registerSourcePass(build, PACKAGE_SOURCES, [...optional.steps, ...forked, namedFeaturesStep(build, options.modules === "shared", isShimTree), globalBindingsStep(build, isShimTree)]);
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join5(SHIM_DIR2, FEATURE_MODULES[args.path]) } : void 0);
      const packageRows = {};
      build.initialOptions.inject = [...build.initialOptions.inject ?? [], ATOMICS_WAIT];
      build.onResolve({ filter: /[\\/]polyfills[\\/]atomics-wait\.ts$/ }, (args) => args.path === ATOMICS_WAIT ? { path: ATOMICS_WAIT, sideEffects: false } : void 0);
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
