// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { existsSync as existsSync3, readFileSync as readFileSync4, realpathSync as realpathSync5, statSync as statSync3 } from "node:fs";
import { builtinModules, createRequire as createRequire2 } from "node:module";
import { dirname as dirname6, join as join3, relative as relative2, resolve as resolve4, sep as sep2 } from "node:path";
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
  { words: [/\bgetEventListeners\b/], modules: ["orivon-node-shim/event-target-listeners"], records: true }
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
import { readFileSync as readFileSync2, realpathSync as realpathSync3 } from "node:fs";
import { basename, dirname as dirname4, relative, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";

// program-identity.ts
import { existsSync, realpathSync as realpathSync2, statSync } from "node:fs";
import { dirname as dirname2, extname as extname2, join, resolve } from "node:path";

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

// program-identity.ts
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
    const base = resolve(from, name);
    const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join(base, `index${ext}`))].find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    const file = found === void 0 ? void 0 : realpathSync2(found);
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
    if (declarations.length !== 1) continue;
    for (const call of matches(mask, new RegExp(`(?<![\\w$.])${escapeName(name)}\\s*\\(`, "g"))) {
      literal(call.index, call.index + name.length, call.index + call[0].length);
    }
    if (name !== "require" || /export\s*\{[^}]*(?<![\w$])require(?![\w$])/.test(mask)) continue;
    const literals = new Set(calls.map((call) => call.start));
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
  const found = await build.resolve(request, { kind: "require-call", resolveDir: dirname2(file), importer: file, namespace: "file" });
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
  const isEntry = (file) => entries.size > 0 && (entries.has(file) || entries.has(realpathSync2(file)));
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
      for (const call of calls) {
        const text = source.slice(call.start, call.end);
        if (text === "require" || !await bundles(build, call.request, file)) continue;
        for (let at = edits.length - 1; at >= 0; at--) if (edits[at].start >= call.start && edits[at].end <= call.end) edits.splice(at, 1);
        replace(call.start, call.end - call.start, `require${"\n".repeat(text.split("\n").length - 1)}`);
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
import { dirname as dirname3 } from "node:path";
var RELATIVE = /^\.\.?\//;
var isString = (node) => node.type === "Literal" && typeof node.value === "string";
var isPlainTemplate = (node) => node.type === "TemplateLiteral" && node.expressions.length === 0;
function esbuildBundles(argument) {
  if (isString(argument) || isPlainTemplate(argument)) return true;
  if (argument.type === "ConditionalExpression") return isString(argument.consequent) && isString(argument.alternate);
  if (argument.type === "TemplateLiteral") return RELATIVE.test(argument.quasis[0].value.raw);
  let left = argument;
  while (left.type === "BinaryExpression" && left.operator === "+") left = left.left;
  return left !== argument && isString(left) && RELATIVE.test(left.value);
}
var LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(a,{with:{type:"json"}}):t==="css"?import(a,{with:{type:"css"}}):import(a)},s,o))';
var OPEN = `Reflect.apply(${LOADER},void 0,[`;
var CLOSE = "])";
var OPENING = /import(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(/y;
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
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname3(file), importer: file });
    if (found.errors.length > 0 || found.external) continue;
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${text},()=>import(${text})),${text})` });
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
function runtimeImportStep(build, skips) {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source)) && !skips(file),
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
      const changes = [...importChanges(text, nodes), ...await registerChanges(build, text, nodes, file)];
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
  const listed2 = JSON.parse(readFileSync2(SHARED_NAMES, "utf8"));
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
  return relative(appRoot, file).split(/[\\/]/).filter((part) => part !== "..").join("/");
}
function rootOf(build, appRoot) {
  const given = resolve2(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync3(given);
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
    text = readFileSync2(file, "utf8");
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
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve2(dirname4(args.importer), args.path) : args.path;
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
import { copyFileSync, existsSync as existsSync2, mkdirSync, readFileSync as readFileSync3, realpathSync as realpathSync4, statSync as statSync2 } from "node:fs";
import { dirname as dirname5, extname as extname3, join as join2, resolve as resolve3, sep } from "node:path";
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
  "orivon-node-shim/sync-slot": join2("fs", "sync-agent.ts"),
  "orivon-node-shim/sync-hold": join2("fs", "sync-hold.ts")
};
function entryFile(build, path) {
  const base = resolve3(build.initialOptions.absWorkingDir ?? process.cwd(), path);
  const extensions = build.initialOptions.resolveExtensions ?? [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts"];
  const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join2(base, `index${ext}`))].find((candidate) => existsSync2(candidate) && statSync2(candidate).isFile());
  return found === void 0 ? void 0 : realpathSync4(found);
}
var IMPORTS = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'])((?:(?!\1)[^\n\\])+)\1/g;
async function readSource(build, file) {
  let source;
  try {
    source = readFileSync3(file, "utf8");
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
        const found = await build.resolve(specifier, { kind, resolveDir: dirname5(file), importer: file, namespace: "file" });
        const path = found.path;
        if (found.errors.length > 0 || found.external || found.namespace !== "file" || seen.has(path) || !SCRIPT.test(path) || !existsSync2(path) || isShimTree2(path)) return;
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
  for (const dir of [outDir, dirname5(outDir), dirname5(dirname5(outDir))]) {
    const manifest = join2(dir, ".well-known", "orivon.json");
    if (!existsSync2(manifest)) continue;
    try {
      const { assets } = JSON.parse(readFileSync3(manifest, "utf8"));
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
    if (file === void 0 || !SCRIPT.test(file) || file.startsWith(`${SHIM_DIR}${sep}`) || options.isShimTree(file)) return void 0;
    const entry = await needOfEntry(build, file, options.isShimTree, sources);
    if (entry === void 0) return void 0;
    held.set(file, entry);
    return { path: file, suffix: ENTRY_SUFFIX };
  });
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }));
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }));
  build.onResolve({ filter: /^orivon-node-shim\/sync-(?:slot|hold)$/ }, (args) => ({ path: join2(SHIM_DIR, MODULES[args.path]), sideEffects: true }));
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
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: "js", resolveDir: dirname5(args.path), watchFiles: [args.path] };
  });
  build.onEnd((result) => {
    if (held.size === 0) return;
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions;
    const target = outdir ?? (outfile === void 0 ? void 0 : dirname5(outfile));
    if (target === void 0) return;
    const outDir = resolve3(absWorkingDir ?? process.cwd(), target);
    if (write !== false) {
      mkdirSync(outDir, { recursive: true });
      copyFileSync(join2(SHIM_DIR, "fs", "sync-agent-worker.js"), join2(outDir, AGENT_NAME));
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
var TABLE = JSON.parse(readFileSync4(`${HERE}alias-table.generated.json`, "utf8"));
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
var PACKAGE_SOURCES = `${join3(realpathSync5(PACKAGE_ROOT), "src")}${sep2}`;
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire2(join3(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join3(base, name);
    if (existsSync3(join3(candidate, "package.json"))) return realpathSync5(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`);
  return dir;
}
function sqliteEngine() {
  return join3(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function wrapperName(file) {
  return relative2(PACKAGE_ROOT, file).split(sep2).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join3(SHIM_DIR2, "sqlite", "ready.ts"),
  "orivon-node-shim/sync-ready": join3(SHIM_DIR2, "fs", "sync-ready.ts")
};
var PACKAGE_REPLACEMENTS = {
  "better-sqlite3": join3(SHIM_DIR2, "sqlite", "better-sqlite3.ts")
};
function shimAssets() {
  return [
    { name: "sqlite3.wasm", path: join3(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm") },
    { name: "orivon-shim-sync-agent.js", path: join3(SHIM_DIR2, "fs", "sync-agent-worker.js") },
    // What `node -e` and a script of the site's folder run in (child-process/node-program.ts).
    { name: "orivon-node.js", path: join3(SHIM_DIR2, "child-process", "node-runner.js") }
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
  let dir = dirname6(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync3(join3(dir, "package.json"))) {
      const json = JSON.parse(readFileSync4(join3(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname6(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join3(path, "index.js")];
}
var fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve4(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted2) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve4(info.dir, key)).includes(wanted2)) return value === false ? false : resolve4(info.dir, value);
    } else if (key === wanted2) {
      return value === false ? false : value.startsWith(".") ? resolve4(info.dir, value) : value;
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
      visit(Object.keys(JSON.parse(readFileSync4(join3(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync4(join3(PACKAGE_ROOT, "package.json"), "utf8"));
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
  return forms(absolute).find((candidate) => existsSync3(candidate) && statSync3(candidate).isFile());
}
function locateInstalled(specifier, importerDir) {
  const dir = installedAt(packageName(specifier), importerDir);
  if (dir === void 0) return void 0;
  const info = packageOf(join3(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync4(join3(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve4(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve4(dirname6(args.importer), request) : request);
    const wanted2 = isRelative ? resolveFile(resolve4(dirname6(args.importer), request)) : void 0;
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
    const file = resolveFile(resolve4(dirname6(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname6(args.importer));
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
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier));
      const optional = registerOptions(build, options, isShimTree, PACKAGE_SOURCES, TABLE.virtualRoot);
      registerSyncHold(build, {
        shared: options.modules === "shared",
        skip: options.role === "preload" || options.role === "process",
        isShimTree
      });
      registerSourcePass(build, PACKAGE_SOURCES, [...optional.steps, namedFeaturesStep(build, options.modules === "shared", isShimTree)]);
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join3(SHIM_DIR2, FEATURE_MODULES[args.path]) } : void 0);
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
          const path = join3(SHIM_DIR2, entry.implementation.replace(/\.js$/, ".ts"));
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
        if (!realpathSync5(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync4(args.path, "utf8");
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
