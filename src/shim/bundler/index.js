// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { createHash as createHash4 } from "node:crypto";
import { copyFileSync as copyFileSync2, existsSync as existsSync12, mkdirSync as mkdirSync3, readFileSync as readFileSync17, realpathSync as realpathSync12, statSync as statSync9 } from "node:fs";
import { builtinModules as builtinModules8, createRequire as createRequire9 } from "node:module";
import { basename as basename3, dirname as dirname18, join as join17, relative as relative7, resolve as resolve14, sep as sep5 } from "node:path";
import { fileURLToPath as fileURLToPath7 } from "node:url";

// source-pass.ts
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname } from "node:path";
var SOURCE_LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*(?:(['"])use strict\1;?)?/;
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
function globalBindingsStep(build, skip2) {
  return {
    wants: (source, file) => mentioned(source).length > 0 && !skip2(file),
    apply: async (source, _file, loader) => {
      const found = await read(build, source, loader, mentioned(source));
      if (found === void 0 || found.free.length === 0) return void 0;
      const names = found.free.join(", ");
      const added = found.module ? `import { ${names} } from ${JSON.stringify(FROM)};` : `var { ${names} } = require(${JSON.stringify(FROM)});`;
      return afterPrologue(source, added);
    }
  };
}

// bare-globals-step.ts
var BARE_GLOBALS = "orivon-node-shim/bare-globals";
var BARE_PROCESS_LITE = "orivon-node-shim/bare-process-lite";
var BARE_BUFFER = "orivon-node-shim/bare-buffer";
var INSTALLERS = /bare-(?:globals|process-lite|buffer)\.ts$/;
var LITE_MODULES = [
  "arg-errors",
  "uncaught",
  "polyfills/path-node",
  "polyfills/buffer",
  "polyfills/buffer-call",
  "polyfills/url-legacy",
  "polyfills/async-resource",
  "polyfills/deep-equal",
  "polyfills/events-emitter",
  "polyfills/timers-promises",
  "polyfills/util-callbackify",
  "polyfills/util-debuglog",
  "polyfills/util-deprecate",
  "polyfills/util-inspect",
  "polyfills/util-parse-args",
  "polyfills/util-style",
  "polyfills/assert/assertion-error",
  "polyfills/assert/call-tracker",
  "polyfills/assert/equality"
].map((name) => `/src/shim/${name}.ts`).concat(["/minimatch/dist/esm/index.js", "/available-typed-arrays/index.js", "/which-typed-array/index.js", "/util/util.js"]);
var APP_LITE = /^\??\.(?:(?:env|platform|arch|cwd|nextTick|version|argv|execArgv)\b|versions\??\.node\b)/;
var NEEDS_NO_BUFFER = "/src/shim/polyfills/deep-equal.ts";
var NAMES2 = ["global", "process", "Buffer", "setImmediate", "clearImmediate"];
var MENTIONED = new RegExp(`\\b(?:${NAMES2.join("|")})\\b`);
var PROBES2 = Object.fromEntries(NAMES2.map((name) => [name, `__orivon_shim_bare_${name}`]));
var WRITTEN_OUT = /\b(?:globalThis|self)\??\.(process|Buffer|setImmediate)\b/g;
var APP_WRITTEN_OUT = new RegExp(`\\b(?:globalThis|self)\\??\\.(${NAMES2.join("|")})\\b`, "g");
var PROBE_USE = new RegExp(`\\b__orivon_shim_bare_(${NAMES2.join("|")})\\b`, "g");
var answers = /* @__PURE__ */ new Map();
function shimWants(file) {
  const lite = LITE_MODULES.some((end) => file.endsWith(end));
  const noBuffer = file.endsWith(NEEDS_NO_BUFFER);
  return {
    kind: `shim ${String(lite)} ${String(noBuffer)}`,
    choose: (code) => {
      const read3 = new Set(NAMES2.filter((name) => code.includes(PROBES2[name])));
      for (const [, name] of code.matchAll(WRITTEN_OUT)) read3.add(name);
      const buffer = read3.delete("Buffer") && !noBuffer;
      return [...read3.size === 0 ? [] : [lite ? BARE_PROCESS_LITE : BARE_GLOBALS], ...buffer ? [BARE_BUFFER] : []];
    }
  };
}
var APP_WANTS = {
  kind: "app",
  choose: (code) => {
    let lite = false;
    let whole = false;
    let buffer = false;
    const probed = code.replace(APP_WRITTEN_OUT, (_, name) => PROBES2[name]);
    for (const use of probed.matchAll(PROBE_USE)) {
      const name = use[1];
      const after = probed.slice(use.index + use[0].length, use.index + use[0].length + 32);
      if (!/^\s*(?:[.[(]|\?\.)/.test(after) && /typeof\s*\(?\s*$/.test(probed.slice(Math.max(0, use.index - 12), use.index))) continue;
      if (name === "Buffer") buffer = true;
      else if (name === "process" && APP_LITE.test(after)) lite = true;
      else whole = true;
    }
    return [...whole ? [BARE_GLOBALS] : lite ? [BARE_PROCESS_LITE] : [], ...buffer ? [BARE_BUFFER] : []];
  }
};
async function withBareGlobals(build, source, loader, file, module, app) {
  if (!MENTIONED.test(source)) return void 0;
  const wants = app === true ? APP_WANTS : shimWants(file.replaceAll("\\", "/"));
  const key = `${loader}\0${wants.kind}\0${source}`;
  let answer = answers.get(key);
  if (answer === void 0) {
    answer = readAnswer(build, source, loader, wants.choose, module);
    answers.set(key, answer);
  }
  try {
    return await answer;
  } catch {
    answers.delete(key);
    return void 0;
  }
}
async function readAnswer(build, source, loader, choose, known) {
  const { code } = await build.esbuild.transform(source, { loader, define: PROBES2, logLevel: "silent" });
  const wanted2 = choose(code);
  if (wanted2.length === 0) return void 0;
  const module = known ?? await isModule(build, source, loader);
  return afterPrologue(source, wanted2.map((name) => module ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`).join(""));
}
async function isModule(build, source, loader) {
  const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: "file" }, metafile: true, write: false, bundle: false, logLevel: "silent" });
  return Object.values(built.metafile.inputs)[0]?.format === "esm";
}
function bareGlobalsStep(build, isShimTree2, app) {
  return {
    wants: (source, file) => MENTIONED.test(source) && (app || isShimTree2(file)),
    apply: async (source, file, loader) => await withBareGlobals(build, source, loader, file, void 0, isShimTree2(file) ? void 0 : true)
  };
}

// named-features.ts
var FEATURE_MODULES = {
  "orivon-node-shim/builtins-all": "polyfills/cjs-builtins-all.ts",
  "orivon-node-shim/builtins-sqlite": "polyfills/cjs-builtins-sqlite.ts",
  "orivon-node-shim/addon": "addon/index.ts",
  "orivon-node-shim/bundle-require": "polyfills/bundle-require.ts",
  "orivon-node-shim/fs": "fs/fs.ts",
  "orivon-node-shim/util": "polyfills/util.ts",
  "orivon-node-shim/process-bindings": "polyfills/process-bindings.ts",
  "orivon-node-shim/os-interfaces": "polyfills/os-interfaces.ts",
  "orivon-node-shim/bare-globals": "bare-globals.ts",
  "orivon-node-shim/bare-process-lite": "bare-process-lite.ts",
  "orivon-node-shim/bare-buffer": "bare-buffer.ts",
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
  // Asked as the program starts, so under a shared runtime too, which cannot know which app names it.
  { words: [/\bnetworkInterfaces\b/, /(['"`])(?:node:)?os\1/], modules: ["orivon-node-shim/os-interfaces"], records: true },
  { words: [/\bgetEventListeners\b/], modules: ["orivon-node-shim/event-target-listeners"], records: true },
  // Node's globals that a page's lack a member of (node-globals/). A shared runtime carries `perf_hooks` and `console`.
  { words: [/\b(?:MessageChannel|MessagePort|BroadcastChannel)\b/], modules: ["orivon-node-shim/global-ports"], records: true },
  { words: [/\bReadableStream\s*(?:\??\.\s*from\b|\[\s*['"`]from['"`]\s*\])/], modules: ["orivon-node-shim/global-stream-from"], records: true },
  { words: [/\bpromisify\b/, /\bset(?:Timeout|Immediate)\b/], modules: ["orivon-node-shim/global-timer-promises"], records: true },
  { words: [/\bperformance\s*\??\.\s*(?:timerify|eventLoopUtilization|nodeTiming|markResourceTiming)\b/], modules: ["orivon-node-shim/global-performance"] },
  { words: [/\bconsole\s*\??\.\s*Console\b/], modules: ["orivon-node-shim/global-console"] }
];
var wanted = (source, shared) => FEATURES.filter((feature) => (!shared || feature.records === true) && feature.words.every((word) => word.test(source)));
async function isModule2(build, source, loader) {
  try {
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: "file" }, metafile: true, write: false, bundle: false, logLevel: "silent" });
    return Object.values(built.metafile.inputs)[0]?.format === "esm";
  } catch {
    return void 0;
  }
}
var FUNCTIONS = /* @__PURE__ */ new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
function declaresRequire(program) {
  const named3 = (node) => node?.name === "require";
  const top = program.body.some((statement) => {
    const node = statement.declaration ?? statement;
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") return named3(node.id);
    return node.type === "VariableDeclaration" && node.declarations.some((one) => named3(one.id));
  });
  const stack = [...program.body];
  for (let node = stack.pop(); node !== void 0 && !top; node = stack.pop()) {
    if (FUNCTIONS.has(node.type)) continue;
    if (node.type === "VariableDeclaration" && node.kind === "var" && node.declarations.some((one) => named3(one.id))) return true;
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
function namedFeaturesStep(build, shared, skip2) {
  return {
    wants: (source, file) => wanted(source, shared).length > 0 && !skip2(file),
    apply: async (source, file, loader) => {
      const features = wanted(source, shared);
      const module = await isModule2(build, source, loader);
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

// context-transform.ts
var AWAIT_USING = "holds an `await using`";
var CLASHING = "declares a function whose name something else in it has too";
var IN_WITH = "holds a `with` statement, or is in one";
function mayCarry(code) {
  return /\b(?:async|await)\b|\bnew Promise\b/.test(code);
}
function skip(code, i) {
  for (; ; ) {
    const ch = code[i];
    if (ch !== void 0 && /\s/.test(ch)) i++;
    else if (ch === "/" && code[i + 1] === "*") i = code.indexOf("*/", i + 2) + 2;
    else if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && !/[\n\r\u2028\u2029]/.test(code[i])) i++;
    } else return i;
  }
}
function closers(code, i, stop, keep = 0) {
  let last = i;
  const ends = [];
  while ((i = skip(code, i)) < stop && code[i] === ")") ends.push(++i);
  if (ends.length > keep) last = ends[ends.length - 1 - keep];
  return last;
}
var isFunction = (node) => node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
var childrenOf = (node) => {
  const out = [];
  for (const key in node) {
    if (key === "type" || key === "start" || key === "end") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item?.type === "string") out.push(item);
    } else if (typeof value?.type === "string") out.push(value);
  }
  return out;
};
function scan(node, found) {
  if (isFunction(node)) return found;
  if (node.type === "AwaitExpression" || node.type === "YieldExpression" || node.type === "ForOfStatement" && node.await === true) found.waits = true;
  if (node.type === "VariableDeclaration" && node.kind === "await using") found.waits = found.using = true;
  if (node.type === "ReturnStatement" && node.argument !== null) found.answers = true;
  if (node.type === "WithStatement") found.with = true;
  if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "eval") found.evals = true;
  for (const child of childrenOf(node)) scan(child, found);
  return found;
}
function waitsIn(node, fn) {
  const found = scan(node, {});
  return found.waits === true || fn.generator === true && found.answers === true;
}
function patternNames(pattern, into) {
  if (pattern === null) return;
  if (pattern.type === "Identifier") into.push(pattern.name);
  else if (pattern.type === "RestElement") patternNames(pattern.argument, into);
  else if (pattern.type === "AssignmentPattern") patternNames(pattern.left, into);
  else if (pattern.type === "ArrayPattern") for (const element of pattern.elements) patternNames(element, into);
  else if (pattern.type === "ObjectPattern") for (const property of pattern.properties) patternNames(property.type === "RestElement" ? property : property.value, into);
}
function declaredBelow(node, vars, inBlocks) {
  if (node.type === "FunctionDeclaration") inBlocks.push(node.id.name);
  if (isFunction(node)) return;
  if (node.type === "VariableDeclaration" && node.kind === "var") for (const declaration of node.declarations) patternNames(declaration.id, vars);
  for (const child of childrenOf(node)) declaredBelow(child, vars, inBlocks);
}
function declaredBy(statement) {
  while (statement.type === "LabeledStatement") statement = statement.body;
  return statement.type === "FunctionDeclaration" ? statement.id.name : void 0;
}
function clashes(node, strict, evals) {
  const functions = node.body.body.map(declaredBy).filter((name) => name !== void 0);
  if (functions.length === 0) return false;
  const vars = [];
  const inBlocks = [];
  for (const statement of node.body.body) if (declaredBy(statement) === void 0) declaredBelow(statement, vars, inBlocks);
  if (new Set(functions).size !== functions.length || functions.some((name) => vars.includes(name))) return true;
  if (strict) return false;
  const parameters = [];
  for (const parameter of node.params) patternNames(parameter, parameters);
  return evals || functions.some((name) => inBlocks.includes(name) || parameters.includes(name));
}
var PLAIN = /* @__PURE__ */ new Set(["Literal", "TemplateLiteral", "ArrayExpression", "UnaryExpression", "BinaryExpression", "UpdateExpression", "ArrowFunctionExpression", "AwaitExpression"]);
var STILL = /* @__PURE__ */ new Set(["Literal", "Identifier", "ThisExpression", "MetaProperty"]);
var directivesEnd = (body, from) => {
  let end = from;
  for (const statement of body) {
    if (statement.type === "ExpressionStatement" && statement.directive !== void 0) end = statement.end;
    else break;
  }
  return end;
};
var isStrict = (body) => body.some((statement) => statement.type === "ExpressionStatement" && statement.directive === "use strict");
var takesName = (node) => node.type === "ArrowFunctionExpression" || (node.type === "FunctionExpression" || node.type === "ClassExpression") && node.id === null;
function transform(code, parse, notes) {
  if (!mayCarry(code) || code.includes("$os$")) return void 0;
  const options = { ecmaVersion: "latest", allowHashBang: true, allowReturnOutsideFunction: true };
  let ast;
  try {
    ast = parse(code, { ...options, sourceType: "module" });
  } catch {
    ast = parse(code, { ...options, sourceType: "script" });
  }
  const at = [];
  const open = (pos, text) => {
    at.push({ pos, text, side: 1, order: at.length });
  };
  const close = (pos, text) => {
    at.push({ pos, text, side: 0, order: -at.length });
  };
  const ended = (node) => {
    if (code[node.end - 1] !== ";") at.push({ pos: node.end, text: ";", side: 0, order: -at.length, end: true });
  };
  const loops = /* @__PURE__ */ new Set();
  const heads = /* @__PURE__ */ new Set();
  let strict = isStrict(ast.body) || ast.body.some((statement) => /^(?:Import|Export)/.test(statement.type));
  let withs = 0;
  let unwinds = 0;
  let disposers = 0;
  const walkChildren = (node, fn) => {
    for (const child of childrenOf(node)) walk(child, fn);
  };
  function walkFunction(node) {
    const outer = { strict, unwinds };
    const block = node.body.type === "BlockStatement";
    strict ||= block && isStrict(node.body.body);
    unwinds = 0;
    if (node.async === true) walkAsync(node, block);
    else walkChildren(node, { state: false });
    ({ strict, unwinds } = outer);
  }
  function walkAsync(node, block) {
    const found = scan(node.body, {});
    const waits2 = found.waits === true || node.generator === true;
    const empty = block && node.body.body.every((statement) => statement.directive !== void 0);
    const unsafe = found.using === true ? AWAIT_USING : found.with === true || withs > 0 ? IN_WITH : block && clashes(node, strict, found.evals === true) ? CLASHING : void 0;
    if (unsafe !== void 0 && waits2 && !empty) notes?.left.push({ position: node.start, why: unsafe });
    const state = waits2 && unsafe === void 0 && !empty;
    const inner = { state, async: true, generator: node.generator === true, returns: unsafe === void 0 };
    for (const param of node.params) walk(param, { state: false });
    if (block) {
      if (state) {
        const from = directivesEnd(node.body.body, node.body.start + 1);
        open(from, (from > node.body.start + 1 ? ";" : "") + "const $os$=$oc$.n();try{");
        close(node.body.end - 1, "}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}");
      }
      walk(node.body, inner);
      return;
    }
    let arrow = node.params.length > 0 ? node.params[node.params.length - 1].end : node.start;
    for (arrow = code.indexOf("=>", arrow); ; arrow = code.indexOf("=>", arrow + 2)) {
      if (arrow === -1) throw new Error("no arrow");
      let i = skip(code, arrow + 2);
      while (i < node.body.start && code[i] === "(") i = skip(code, i + 1);
      if (i === node.body.start) break;
    }
    const before = PLAIN.has(node.body.type) ? "(" : "$oc$.t(";
    if (state) {
      open(arrow + 2, `{const $os$=$oc$.n();try{return ${before}`);
      close(node.end, ")}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}");
    } else if (before !== "(" && inner.returns === true) {
      open(arrow + 2, before);
      close(node.end, ")");
    }
    walk(node.body, inner);
  }
  function resumeIn(pattern) {
    const resuming = (node) => {
      open(node.start, "($oc$.c($os$),");
      close(node.end, ")");
    };
    if (pattern === null) return;
    if (pattern.type === "AssignmentPattern") {
      if (!takesName(pattern.right)) resuming(pattern.right);
      else if (pattern.right.type === "ClassExpression") {
        const { superClass, body } = pattern.right;
        if (superClass !== null) resuming(superClass);
        for (const member of body.body) if (member.computed === true) resuming(member.key);
        if (body.body.some((member) => member.type === "StaticBlock" || member.static === true)) open(body.start + 1, "static{$oc$.c($os$)}");
      }
      resumeIn(pattern.left);
    } else if (pattern.type === "RestElement") resumeIn(pattern.argument);
    else if (pattern.type === "ArrayPattern") for (const element of pattern.elements) resumeIn(element);
    else if (pattern.type === "ObjectPattern") {
      for (const property of pattern.properties) {
        if (property.computed === true) resuming(property.key);
        resumeIn(property.type === "RestElement" ? property : property.value);
      }
    } else if (pattern.type === "MemberExpression") {
      if (pattern.object.type !== "Super") resuming(pattern.object);
      else if (pattern.computed === true) resuming(pattern.property);
    }
  }
  function around(node, before, after) {
    const many = node.type === "SequenceExpression";
    open(node.start, before + (many ? "(" : ""));
    close(node.end, (many ? ")" : "") + after);
  }
  function suspendIn(node) {
    if (STILL.has(node.type)) return false;
    if (node.type === "TemplateLiteral") return node.expressions.toReversed().some(suspendIn);
    if (node.type === "BinaryExpression" && node.operator === "+") return suspendIn(node.right) || suspendIn(node.left);
    if (node.type === "ConditionalExpression") {
      const [one, other] = [suspendIn(node.consequent), suspendIn(node.alternate)];
      if (one === other) return one || suspendIn(node.test);
      around(node.test, "$oc$.s(", ",$os$)");
      return true;
    }
    around(node, "$oc$.s(", ",$os$)");
    return true;
  }
  function walk(node, fn) {
    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        walkFunction(node);
        return;
      case "ClassDeclaration":
      case "ClassExpression": {
        const outer = strict;
        strict = true;
        walkChildren(node, fn);
        strict = outer;
        return;
      }
      case "WithStatement":
        walk(node.object, fn);
        withs++;
        walk(node.body, fn);
        withs--;
        return;
      case "PropertyDefinition":
      case "StaticBlock": {
        if (node.computed === true) walk(node.key, fn);
        const inner = { state: false };
        if (node.type === "StaticBlock") walkChildren(node, inner);
        else if (node.value !== null) {
          ended(node);
          walk(node.value, inner);
        }
        return;
      }
      case "ExpressionStatement":
      case "ThrowStatement":
      case "ExportDefaultDeclaration":
        ended(node);
        break;
      case "VariableDeclaration":
        if (heads.has(node)) break;
        if (node.kind === "using" && fn.state) {
          close(node.end, `${code[node.end - 1] === ";" ? "" : ";"}using $ou${disposers++}$=$oc$.u($os$);`);
        } else ended(node);
        break;
      case "ForStatement":
        heads.add(node.init);
        break;
      case "ForInStatement":
        heads.add(node.left);
        break;
      case "AwaitExpression":
        if (fn.state && node.argument.type === "ImportExpression") {
          const { source, options: given } = node.argument;
          const inside = given !== null && given !== void 0 && (given.type !== "ObjectExpression" || waitsIn(given, fn)) ? (around(given, "$oc$.s(", ",$os$)"), true) : suspendIn(source);
          open(node.start, inside ? "$oc$.r(" : "$oc$[($oc$.a(0,$os$),'r')](");
          close(node.end, ",$os$)");
        } else if (fn.state) {
          open(node.start, "$oc$.r(");
          open(node.start + 5, " $oc$.a(");
          close(node.end, ",$os$),$os$)");
        }
        break;
      case "YieldExpression":
        if (fn.state) {
          const delegate = node.delegate === true;
          const after = delegate ? skip(code, node.start + 5) + 1 : node.start + 5;
          open(node.start, delegate ? "$oc$.r(" : "$oc$.y(");
          if (node.argument === null) close(after, " $oc$.a(void 0,$os$,1),$os$)");
          else {
            open(after, delegate ? " $oc$.f(" : " $oc$.a(");
            close(node.end, ",$os$,1),$os$)");
          }
        }
        break;
      case "ReturnStatement":
        ended(node);
        if (node.argument !== null && fn.async === true && fn.returns === true && (fn.generator === true ? fn.state : !PLAIN.has(node.argument.type))) {
          const end = closers(code, node.argument.end, node.end);
          const many = node.argument.type === "SequenceExpression";
          open(node.start + 6, (fn.generator === true ? " $oc$.a(" : " $oc$.t(") + (many ? "(" : ""));
          close(end, (many ? ")" : "") + (fn.generator === true ? ",$os$)" : unwinds > 0 ? ",1)" : ")"));
        }
        break;
      case "NewExpression":
        if (withs === 0 && node.callee.type === "Identifier" && node.callee.name === "Promise" && node.arguments.length === 1 && node.arguments[0].type !== "SpreadElement") {
          around(node.arguments[0], "$oc$.x(", ",Promise)");
        }
        break;
      case "CatchClause":
        if (fn.state) resumeIn(node.param);
        break;
      case "TryStatement":
        if (fn.state) {
          if (node.handler !== null) open(node.handler.body.start + 1, "$oc$.c($os$);");
          if (node.finalizer !== null) open(node.finalizer.start + 1, "$oc$.c($os$);");
        }
        if (node.finalizer !== null) {
          unwinds++;
          walk(node.block, fn);
          if (node.handler !== null) walk(node.handler, fn);
          unwinds--;
          walk(node.finalizer, fn);
          return;
        }
        break;
      case "BlockStatement":
        if (node.body.some((statement) => statement.type === "VariableDeclaration" && statement.kind === "using")) {
          unwinds++;
          walkChildren(node, fn);
          unwinds--;
          return;
        }
        break;
      case "LabeledStatement":
      case "ForOfStatement": {
        let loop = node;
        while (loop.type === "LabeledStatement") loop = loop.body;
        if (loop.type === "ForOfStatement") {
          heads.add(loop.left);
          if (fn.state && !loops.has(loop)) {
            loops.add(loop);
            if (loop.await === true) walkForAwait(node, loop);
            else if (waitsIn(loop.body, fn)) {
              const braced = loop.body.type === "BlockStatement";
              open(braced ? loop.body.start + 1 : loop.body.start, braced ? "try{" : "{try{");
              close(braced ? loop.body.end - 1 : loop.body.end, `}finally{$oc$.c($os$)}${braced ? "" : "}"}`);
            }
          }
        }
        if (node.type === "ForOfStatement") {
          unwinds++;
          walkChildren(node, fn);
          unwinds--;
          return;
        }
        break;
      }
    }
    walkChildren(node, fn);
  }
  function walkForAwait(node, loop) {
    open(node.start, "try{");
    close(node.end, "}finally{$oc$.c($os$)}");
    const of = skip(code, closers(code, loop.left.end, loop.right.start));
    open(of + 2, " $oc$.f(");
    close(closers(code, loop.right.end, loop.body.start, 1), ",$os$)");
    resumeIn(loop.left.type === "VariableDeclaration" ? loop.left.declarations[0].id : loop.left);
    if (loop.body.type === "BlockStatement") open(loop.body.start + 1, "$oc$.c($os$);");
    else {
      open(loop.body.start, "{$oc$.c($os$);");
      close(loop.body.end, "}");
    }
  }
  const top = {};
  for (const statement of ast.body) scan(statement, top);
  const waits = ast.sourceType === "module" && top.waits === true;
  if (waits && top.using === true) notes?.left.push({ position: ast.body[0].start, why: AWAIT_USING });
  const module = waits && top.using !== true;
  if (module) {
    open(directivesEnd(ast.body, ast.body[0].start), ";const $os$=$oc$.n();");
    close(ast.body[ast.body.length - 1].end, ";$oc$.e($os$);");
  }
  for (const statement of ast.body) walk(statement, { state: module });
  at.sort((a, b) => a.pos - b.pos || a.side - b.side || a.order - b.order);
  const kept = at.filter(({ pos, end }, i) => end !== true || at[i - 1]?.pos === pos && at[i - 1].side === 0);
  if (kept.length === 0) return void 0;
  const insertions = kept.map(({ pos, text }) => [pos, text]);
  return { code: insert(code, insertions), insertions };
}
function insert(text, insertions) {
  const parts = [];
  let from = 0;
  for (const [pos, added] of insertions) {
    parts.push(text.slice(from, pos), added);
    from = pos;
  }
  parts.push(text.slice(from));
  return parts.join("");
}
var BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function encode(value) {
  let rest = value < 0 ? -value << 1 | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += BASE64[digit];
  } while (rest > 0);
  return out;
}
function column(segment) {
  let i = 0;
  let shift = 0;
  let value = 0;
  let digit;
  do {
    digit = BASE64.indexOf(segment[i++]);
    value |= (digit & 31) << shift;
    shift += 5;
  } while ((digit & 32) !== 0);
  return [(value & 1) !== 0 ? -(value >>> 1) : value >>> 1, segment.slice(i)];
}
function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}
function byLine(text, insertions) {
  const starts = lineStarts(text);
  const lines = starts.map(() => []);
  let line = 0;
  for (const [pos, added] of insertions) {
    while (line + 1 < starts.length && starts[line + 1] <= pos) line++;
    lines[line].push([pos - starts[line], added.length]);
  }
  return lines;
}
function shiftMappings(mappings, text, insertions) {
  const lines = byLine(text, insertions);
  return mappings.split(";").map((line, n) => {
    const here2 = lines[n] ?? [];
    if (here2.length === 0 || line === "") return line;
    let old = 0;
    let made = 0;
    let j = 0;
    let moved = 0;
    return line.split(",").map((segment) => {
      const [delta, rest] = column(segment);
      old += delta;
      while (j < here2.length && here2[j][0] <= old) moved += here2[j++][1];
      const out = encode(old + moved - made) + rest;
      made = old + moved;
      return out;
    }).join(",");
  }).join(";");
}
function ownMappings(text, insertions) {
  const lines = byLine(text, insertions);
  const sources = text.split("\n");
  let sourceLine = 0;
  let sourceColumn = 0;
  return lines.map((here2, n) => {
    let generated = 0;
    let added = 0;
    let next = 0;
    const out = [];
    for (const token of sources[n].matchAll(/[\p{ID_Continue}$]+|\S/gu)) {
      const at = token.index;
      while (next < here2.length && here2[next][0] <= at) added += here2[next++][1];
      const mapped = at + added;
      out.push(`${encode(mapped - generated)}A${encode(n - sourceLine)}${encode(at - sourceColumn)}`);
      generated = mapped;
      sourceLine = n;
      sourceColumn = at;
    }
    return out.join(",");
  }).join(";");
}

// carry-mapped.ts
function headOf(source) {
  const acorn = loadAcorn();
  let program;
  let module = false;
  try {
    program = acorn.parse(source, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true, allowReturnOutsideFunction: true });
  } catch {
    program = acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true });
    module = true;
  }
  let at = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
  if (!module) {
    for (const statement of program.body) {
      if (statement.type !== "ExpressionStatement" || statement.directive === void 0) break;
      at = statement.end;
    }
  }
  return { at, module };
}
function carryMapped(source, options) {
  if (!mayCarry(source)) return void 0;
  const notes = { left: [] };
  const done = transform(source, loadAcorn().parse, notes);
  for (const { position, why } of notes.left) options.left?.(`line ${source.slice(0, position).split("\n").length} ${why}`);
  if (done === void 0) return void 0;
  const head = headOf(source);
  const request = JSON.stringify(options.carrier);
  const load = head.module || options.scripts === void 0 ? [head.at, `import ${request};`] : [head.at, head.at === 0 || source.startsWith("#!") ? `require(${request});` : `;require(${request});`];
  const after = done.insertions.findIndex(([pos]) => pos >= head.at);
  const insertions = after === -1 ? [...done.insertions, load] : [...done.insertions.slice(0, after), load, ...done.insertions.slice(after)];
  const mappings = options.mappings === void 0 ? ownMappings(source, insertions) : shiftMappings(options.mappings, source, insertions);
  return { code: insert(source, insertions), mappings };
}

// context-step.ts
import { readFileSync as readFileSync2, realpathSync as realpathSync2 } from "node:fs";
import { builtinModules, createRequire as createRequire2 } from "node:module";
import { dirname as dirname2, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
var INJECTED = "orivon-shim-context";
var EMPTY_NAMESPACE = "orivon-shim-no-context";
var CARRIER = fileURLToPath(new URL("../async-context/carrier.ts", import.meta.url));
var CARRIER_FOLDER = `${dirname2(CARRIER)}${sep}`;
var CONTEXT_MODULE = /^(?:node:)?(?:async_hooks|domain|test)$/;
var CONTEXT_WORDS = /\b(?:promiseHooks|EventEmitterAsyncResource)\b/;
var PLUGIN_ONLY = /^(?:electron|better-sqlite3|@electron\/remote\/main|@sqlite\.org\/sqlite-wasm|orivon-node-shim\/.*)$/;
var BUILTINS = new Set(builtinModules);
var loadAmaro = () => createRequire2(import.meta.url)("amaro");
var MAP_COMMENT = /\/\/[#@] sourceMappingURL=([^\s'"]+)[ \t]*(?=\r?\n?\s*$)/;
function mapOf(text, file) {
  const url = MAP_COMMENT.exec(text)?.[1];
  if (url === void 0) return void 0;
  try {
    const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/.exec(url);
    const json = inline === null ? readFileSync2(resolve(dirname2(file), decodeURIComponent(url)), "utf8") : inline[1] === void 0 ? decodeURIComponent(inline[2]) : Buffer.from(inline[2], "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return void 0;
  }
}
function withMap(read3, made, insertions, file, source) {
  const own = mapOf(read3, file);
  const map = own === void 0 ? { version: 3, sources: [file.split(sep).join("/")], sourcesContent: [source], names: [], mappings: ownMappings(read3, insertions) } : { ...own, mappings: shiftMappings(own.mappings, read3, insertions) };
  const comment = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
  return MAP_COMMENT.test(made) ? made.replace(MAP_COMMENT, () => comment) : `${made}
${comment}
`;
}
function carried(code, file, maps, notes, source = code) {
  const done = transform(code, loadAcorn().parse, notes);
  if (done === void 0) return void 0;
  return maps ? withMap(code, done.code, done.insertions, file, source) : done.code;
}
var blanked = (source) => loadAmaro().transformSync(source, { mode: "strip-only" }).code;
var places = (source, left) => left.map(({ position, why }) => `line ${source.slice(0, position).split("\n").length} ${why}`);
var handedOver = /* @__PURE__ */ new Map();
var realPath = (file) => {
  try {
    return realpathSync2(file);
  } catch {
    return file;
  }
};
function loadedAsIs(file) {
  handedOver.set(realPath(file), []);
}
function carryContext(source, file) {
  const real = realPath(file);
  handedOver.set(real, []);
  if (!mayCarry(source)) return source;
  const notes = { left: [] };
  try {
    const made = carried(/\.[cm]?ts$/.test(file) ? blanked(source) : source, file, false, notes);
    handedOver.set(real, places(source, notes.left));
    return made ?? source;
  } catch {
    handedOver.delete(real);
    return source;
  }
}
var NAMES_ATOMICS_WAIT = /\bAtomics\s*(?:\??\.\s*wait\b|\[\s*["'`]wait["'`])/;
function registerContext(build, asked, packageSources, shimNames, isShimPlugin, replaced, apart) {
  let scanned;
  const look = async () => await (scanned ??= scan2(build, shimNames, isShimPlugin, replaced, apart));
  const waits = async () => (await look()).waits;
  build.onStart(() => {
    scanned = void 0;
  });
  if (asked === false || build.initialOptions.bundle !== true) {
    if (asked !== false) {
      build.onStart(async () => {
        if (asked === true || (await look()).context) await tell(build, [{ text: "AsyncLocalStorage does not follow an await in what this build writes: only a bundle (`bundle: true`) can hold what carries it." }]);
      });
    }
    return { step: void 0, shimFile: async (code) => code, waits };
  }
  const maps = () => build.initialOptions.sourcemap !== void 0 && build.initialOptions.sourcemap !== false;
  let needed;
  const isNeeded = async () => await (needed ??= asked === true ? Promise.resolve(true) : look().then((found) => found.context));
  const seen = /* @__PURE__ */ new Set();
  const unread = /* @__PURE__ */ new Set();
  const left = /* @__PURE__ */ new Map();
  build.onStart(() => {
    needed = void 0;
    seen.clear();
    unread.clear();
    left.clear();
  });
  build.initialOptions.inject = [...build.initialOptions.inject ?? [], INJECTED];
  build.onResolve({ filter: new RegExp(`^${INJECTED}$`) }, async () => await isNeeded() ? { path: CARRIER } : { path: INJECTED, namespace: EMPTY_NAMESPACE, sideEffects: false });
  build.onLoad({ filter: /.*/, namespace: EMPTY_NAMESPACE }, () => ({ contents: "", loader: "js" }));
  build.initialOptions.metafile = true;
  build.onEnd(async (result) => {
    if (result.metafile === void 0 || needed === void 0 || !await needed) return void 0;
    const root = build.initialOptions.absWorkingDir ?? process.cwd();
    const missed = [];
    const functions = [];
    for (const input of Object.keys(result.metafile.inputs)) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(input)) continue;
      const file = join(root, input);
      let real;
      let source;
      try {
        real = realpathSync2(file);
        source = readFileSync2(real, "utf8");
      } catch {
        continue;
      }
      if (real.startsWith(packageSources) || !/\bawait\b/.test(source) || source.includes("$os$")) continue;
      if (!seen.has(real) && !handedOver.has(real) || unread.has(real)) missed.push(input);
      const places2 = left.get(real) ?? handedOver.get(real) ?? [];
      if (places2.length > 0) functions.push(`${input} (${places2.join("; ")})`);
    }
    const warnings = [];
    if (missed.length > 0) warnings.push({ text: `AsyncLocalStorage does not follow an await in these files, which another plugin loaded or the shim could not parse (hand them to carryContext from orivon-shim/plugin): ${missed.sort().join(", ")}` });
    if (functions.length > 0) warnings.push({ text: `AsyncLocalStorage does not follow an await in these functions, which are left as they were written since carrying it would change what they do: ${functions.sort().join(", ")}` });
    if (warnings.length === 0) return void 0;
    await tell(build, warnings);
    return { warnings };
  });
  const step = {
    wants: mayCarry,
    async apply(source, file, loader) {
      const real = realPath(file);
      seen.add(real);
      if (!await isNeeded()) return void 0;
      const notes = { left: [] };
      let made;
      let read3 = false;
      if (loader === "js" || loader === "ts") {
        try {
          made = carried(loader === "ts" ? blanked(source) : source, file, maps(), notes, source);
          read3 = true;
        } catch {
        }
        if (read3 && !notes.left.some(({ why }) => why === AWAIT_USING)) {
          left.set(real, places(source, notes.left));
          return made;
        }
      }
      const compiled2 = { left: [] };
      try {
        const code = await compile(build, source, file, loader, maps());
        const done = carried(code, file, maps(), compiled2);
        left.set(real, compiled2.left.map(({ why }) => `a function ${why}`));
        return done === void 0 ? void 0 : { contents: done, loader: loader === "ts" || loader === "tsx" ? "ts" : "js" };
      } catch {
        if (read3) left.set(real, places(source, notes.left));
        else unread.add(real);
        return made;
      }
    }
  };
  return {
    waits,
    step,
    async shimFile(code, file) {
      if (file.startsWith(CARRIER_FOLDER) || !mayCarry(code) || !await isNeeded()) return code;
      return carried(code, file, maps()) ?? code;
    }
  };
}
async function tell(build, warnings) {
  if (["silent", "error"].includes(build.initialOptions.logLevel ?? "warning")) return;
  for (const text of await build.esbuild.formatMessages(warnings, { kind: "warning", color: process.stderr.isTTY })) console.warn(text.trimEnd());
}
async function compile(build, source, file, loader, maps) {
  const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, keepNames, absWorkingDir } = build.initialOptions;
  const given = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, keepNames, absWorkingDir }).filter(([, value]) => value !== void 0));
  const one = await build.esbuild.build({
    ...given,
    supported: { ...build.initialOptions.supported, decorators: false, using: false },
    charset: "utf8",
    entryPoints: [file],
    bundle: false,
    write: false,
    sourcemap: maps ? "inline" : false,
    logLevel: "silent",
    plugins: [{ name: "orivon-shim-compile", setup(b) {
      b.onLoad({ filter: /.*/ }, () => ({ contents: source, loader }));
    } }]
  });
  return one.outputFiles[0].text;
}
async function scan2(build, shimNames, isShimPlugin, replaced, apart) {
  const { inject: _inject, plugins = [], ...options } = build.initialOptions;
  let needed = false;
  let waits = false;
  const quiet = () => {
  };
  const others = plugins.filter((plugin) => !isShimPlugin(plugin)).map((plugin) => ({
    name: plugin.name,
    setup: (b) => plugin.setup(new Proxy(b, { get: (target, key) => key === "onEnd" || key === "onStart" || key === "onDispose" ? quiet : target[key] }))
  }));
  const look = {
    name: "orivon-shim-scan",
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, ({ path, resolveDir, importer }) => {
        const file = replaced.answer(path, resolveDir, importer);
        if (file !== void 0) return { path: file };
        if (CONTEXT_MODULE.test(path) && (path.startsWith("node:") || path !== "test")) needed = true;
        return path.startsWith("node:") || BUILTINS.has(path) || shimNames.has(path) || PLUGIN_ONLY.test(path) ? { path, external: true } : void 0;
      });
      b.onLoad({ filter: /\.node$/ }, () => ({ contents: "" }));
      b.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: "file" }, ({ path }) => {
        if (apart(path)) return { contents: "" };
        const source = readFileSync2(path, "utf8");
        if (NAMES_ATOMICS_WAIT.test(source)) waits = true;
        if (CONTEXT_WORDS.test(source) || source.includes("getBuiltinModule") && source.includes("async_hooks")) needed = true;
        return void 0;
      });
    }
  };
  try {
    await build.esbuild.build({ ...options, plugins: [look, ...others], bundle: true, write: false, sourcemap: false, minify: false, metafile: false, treeShaking: false, splitting: false, logLevel: "silent", ...options.outfile === void 0 && options.outdir === void 0 ? { outdir: "orivon-shim-scan" } : {} });
  } catch {
    return { context: true, waits: true };
  }
  return { context: needed, waits };
}

// main-console.ts
var CONSOLE_SETTER = "__orivonConsole";
var MAY_ASSIGN = /(?<![.\w$])console\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])/;
var REFUSED = `Cannot assign to "console" because it's an import`;
async function assignments(build, source, loader) {
  const probe = "orivon-console-probe";
  try {
    await build.esbuild.build({
      stdin: { contents: source, loader, sourcefile: "file" },
      bundle: true,
      write: false,
      logLevel: "silent",
      logLimit: 0,
      inject: [probe],
      plugins: [{
        name: probe,
        setup: (one) => {
          one.onResolve({ filter: /.*/ }, (args) => args.path === probe ? { path: probe, namespace: probe } : { external: true });
          one.onLoad({ filter: /.*/, namespace: probe }, () => ({ contents: "export const console = 0\n" }));
        }
      }]
    });
    return [];
  } catch (error) {
    const { errors = [] } = error;
    return errors.flatMap(({ text, location }) => text.startsWith(REFUSED) && location !== null ? [location] : []);
  }
}
function mainConsoleStep(build, skip2) {
  return {
    wants: (source, file) => MAY_ASSIGN.test(source) && !skip2(file),
    apply: async (source, _file, loader) => {
      const found = await assignments(build, source, loader);
      if (found.length === 0) return void 0;
      const lines = source.split("\n").map((line) => Buffer.from(line));
      for (const { line, column: column2 } of found.sort((a, b) => b.line - a.line || b.column - a.column)) {
        const text = lines[line - 1];
        lines[line - 1] = Buffer.concat([text.subarray(0, column2), Buffer.from(`${CONSOLE_SETTER}.`), text.subarray(column2)]);
      }
      return lines.map(String).join("\n");
    }
  };
}

// plugin-options.ts
import { readFileSync as readFileSync4 } from "node:fs";
import { basename, dirname as dirname6, resolve as resolve4 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// places.ts
import { createHash } from "node:crypto";
import { existsSync, readFileSync as readFileSync3, realpathSync as realpathSync3, writeFileSync } from "node:fs";
import { dirname as dirname3, isAbsolute, join as join2, relative, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var PACKAGE_ROOT = fileURLToPath2(new URL("../../..", import.meta.url));
var posixed = (path) => path.replace(/\\/g, "/");
var leaves = (path) => path === ".." || path.startsWith("../") || isAbsolute(path);
function rootOf(build, appRoot) {
  const given = resolve2(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  try {
    return realpathSync3(given);
  } catch {
    return given;
  }
}
function ancestors(folder) {
  const up = dirname3(folder);
  return up === folder ? [folder] : [folder, ...ancestors(up)];
}
function shadowed(root, name, file) {
  const found = ancestors(root).map((folder) => join2(folder, name)).find((candidate) => existsSync(candidate));
  return found !== void 0 && realpathSync3(found) !== file;
}
function named(folder) {
  try {
    return typeof JSON.parse(readFileSync3(join2(folder, "package.json"), "utf8")).name === "string";
  } catch {
    return false;
  }
}
function outside(root, file) {
  const base = ancestors(dirname3(file)).find(named) ?? dirname3(file);
  const id = createHash("sha256").update(posixed(relative(root, base))).digest("hex").slice(0, 8);
  return `outside/${id}/${posixed(relative(base, file))}`;
}
function placeName(root, file) {
  const inside = posixed(relative(root, file));
  if (!leaves(inside)) return inside;
  const parts = file.split(/[\\/]/);
  const modules = parts.indexOf("node_modules");
  if (modules !== -1) {
    const name = parts.slice(modules).join("/");
    return shadowed(root, name, file) ? outside(root, file) : name;
  }
  const own = posixed(relative(PACKAGE_ROOT, file));
  return leaves(own) ? outside(root, file) : `node_modules/orivon-shim/${own}`;
}
function literal(text) {
  try {
    return JSON.parse(text.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1"));
  } catch {
    return void 0;
  }
}
function renamed(text, names) {
  return text.replace(/^([ \t]*(?:\/\/|\/\*) )(.+?)((?: \*\/)?)$/gm, (line, open, name, close) => names.has(name) ? `${open}${names.get(name)}${close}` : line).replace(/^([ \t]*)("(?:[^"\\\n]|\\.)*")(?=\([\w, ]*\) \{$)/gm, (line, indent, key) => {
    const name = names.get(literal(key) ?? "");
    return name === void 0 ? line : `${indent}${JSON.stringify(name)}`;
  });
}
function renameModules(build, appRoot) {
  if (build.initialOptions.bundle !== true) return;
  build.initialOptions.metafile = true;
  build.onEnd((result) => {
    if (result.metafile === void 0) return;
    const working = build.initialOptions.absWorkingDir ?? process.cwd();
    let from = working;
    try {
      from = realpathSync3(working);
    } catch {
    }
    const root = rootOf(build, appRoot);
    const names = /* @__PURE__ */ new Map();
    for (const input of Object.keys(result.metafile.inputs)) {
      if (/^[\w-]{2,}:/.test(input)) continue;
      const name = placeName(root, resolve2(from, input.replace(/\?.*$/, ""))) + (/\?.*$/.exec(input)?.[0] ?? "");
      if (name !== input) names.set(input, name);
    }
    if (names.size === 0) return;
    if (result.outputFiles !== void 0) {
      for (const output of result.outputFiles) {
        if (!/\.(?:[cm]?js|css)$/.test(output.path)) continue;
        const text = output.text;
        const next = renamed(text, names);
        if (next !== text) Object.defineProperties(output, { contents: { value: new TextEncoder().encode(next), configurable: true, enumerable: true }, text: { value: next, configurable: true, enumerable: true } });
      }
      return;
    }
    for (const path of Object.keys(result.metafile.outputs)) {
      if (!/\.(?:[cm]?js|css)$/.test(path)) continue;
      const file = resolve2(from, path);
      if (!existsSync(file)) continue;
      const text = readFileSync3(file, "utf8");
      const next = renamed(text, names);
      if (next !== text) writeFileSync(file, next);
    }
  });
}

// program-identity.ts
import { existsSync as existsSync2, realpathSync as realpathSync4, statSync } from "node:fs";
import { builtinModules as builtinModules2 } from "node:module";
import { dirname as dirname4, extname as extname2, join as join3, resolve as resolve3 } from "node:path";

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
function maskSource(source, keep = false) {
  const out = source.split("");
  const blank2 = (from, to) => {
    for (let at2 = from; at2 < to; at2++) if (out[at2] !== "\n") out[at2] = " ";
  };
  const blankText = (from, to) => {
    if (!keep) blank2(from, to);
  };
  const substitutions = [];
  const template = (from) => {
    for (let at2 = from; at2 < source.length; at2++) {
      if (source[at2] === "\\") {
        at2++;
      } else if (source[at2] === "`") {
        blankText(from, at2);
        return at2 + 1;
      } else if (source[at2] === "$" && source[at2 + 1] === "{") {
        blankText(from, at2);
        substitutions.push(0);
        return at2 + 2;
      }
    }
    blankText(from, source.length);
    return source.length;
  };
  let at = 0;
  while (at < source.length) {
    const char = source[at];
    const next = source[at + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", at);
      blank2(at, end === -1 ? source.length : end);
      at = end === -1 ? source.length : end;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", at + 2);
      blank2(at, end === -1 ? source.length : end + 2);
      at = end === -1 ? source.length : end + 2;
    } else if (char === '"' || char === "'" || char === "/" && BEFORE_REGEX.test(out.slice(Math.max(0, at - 40), at).join(""))) {
      const end = closing(source, at + 1, char);
      if (end !== -1) blankText(at + 1, end);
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
    const base = resolve3(from, name);
    const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join3(base, `index${ext}`))].find((candidate) => existsSync2(candidate) && statSync(candidate).isFile());
    const file = found === void 0 ? void 0 : realpathSync4(found);
    if (file !== void 0 && !file.startsWith(packageSources)) files.add(file);
  }
  return files;
}
var CURRENT_SCRIPT = "(s => s?.tagName?.toUpperCase?.() === 'SCRIPT' ? s.src : undefined)(globalThis.document?.currentScript)";
var SCRIPTS = "orivon.shim.scripts";
function scriptKey(build, entries) {
  return entries.size === 1 ? placeName(rootOf(build, void 0), [...entries][0]) : void 0;
}
function preludeSource(place, format, key) {
  const own = format === "esm" ? "import.meta.url" : `(${CURRENT_SCRIPT} || globalThis.location?.href)`;
  const record = format === "esm" || key === void 0 ? "" : `const running = ${CURRENT_SCRIPT}
if (running) (globalThis[Symbol.for('${SCRIPTS}')] ||= new Map()).set(${JSON.stringify(key)}, running)
`;
  return `${record}const path = ${place.filename}
if (!${MAIN}) {
  ${MAIN} = { id: '.', filename: path, path: ${place.dirname}, exports: {}, loaded: false, children: [], paths: [] }
  const argv = typeof process === 'object' ? process.argv : undefined
  if (argv) {
    let served
    try { served = argv.length > 1 ? new URL(argv[1], globalThis.location?.origin).href : ${own} } catch {}
    // A fork has set argv[1] to what it was asked to run (worker/runtime-fork.ts), which stays, as in Node.
    if (argv.length <= 1) argv.splice(0, argv.length, process.execPath || '/usr/local/bin/node', path)
    else if (!globalThis[Symbol.for('orivon.shim.forked')]) argv[1] = path
    if (served && /^https?:/.test(served)) {
      const known = (globalThis[Symbol.for('orivon.shim.served')] ||= new Map())
      known.set(path, served).set(argv[1], served)
    }
  }
}
`;
}
var SCRIPT = `${ENTRY}script`;
var META = "__orivonImportMeta";
function scriptSource() {
  return `const url = ${CURRENT_SCRIPT} || globalThis[Symbol.for('orivon.shim.served')]?.get(typeof process === 'object' ? process.argv?.[1] : undefined) || globalThis.location?.href
const builtins = ${JSON.stringify(builtinModules2)}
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
var escapeName = (name) => name.replace(/[\\$]/g, "\\$&");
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
function here(text, at, pattern) {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}
function bodyAfter(mask, at) {
  let next = at + here(mask, at, /\s*/y).length;
  if (mask[next] === ":") {
    const type = here(mask, next + 1, /[\w$<>[\]|&.\s]+/y);
    if (type === void 0 || /[^\S ]/.test(type.trim())) return void 0;
    next += 1 + type.length;
  }
  const found = here(mask, next, /=>\s*\{?|\{/y);
  if (found === void 0) return void 0;
  return found.endsWith("{") ? next + found.length - 1 : "expression";
}
function parameterBodies(mask, name) {
  const bound = new RegExp(`(?:^|[,{\\[]|\\.\\.\\.)\\s*${escapeName(name)}\\s*(?=$|[,=:?}\\]])`);
  const bodies = [];
  for (const list of matches(mask, /\(([^()]*)\)/g)) {
    const opened = bodyAfter(mask, list.index + list[0].length);
    if (opened === void 0) continue;
    if (!bound.test(list[1]) || /(?<![\w$.])(?:if|while|for|switch|with|catch)\s*$/.test(mask.slice(0, list.index))) continue;
    if (opened === "expression") return void 0;
    bodies.push([opened, blockEnd(mask, opened)]);
  }
  return bodies;
}
function namesMethod(mask, start, end) {
  const open = /^\s*\(/.exec(mask.slice(end));
  if (open === null || /\bfunction\s*\*?\s*$/.test(mask.slice(0, start))) return false;
  let depth = 0;
  let at = end + open[0].length - 1;
  for (; at < mask.length; at++) {
    if (mask[at] === "(") depth++;
    else if (mask[at] === ")" && --depth === 0) break;
  }
  const after = mask.slice(at + 1);
  return /^[ \t]*\{/.test(after) || /^[ \t]*:[^{};=\n]*\{/.test(after) && /(?:[{};,]|\b(?:static|async|public|private|protected))\s*$/.test(mask.slice(0, start));
}
function createdRequires(source, mask) {
  const create = `(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)?(?:${aliases(mask, "createRequire")})\\s*\\(\\s*${META_URL}\\s*\\)`;
  const calls = [];
  let ownRequire = false;
  const literal2 = (start, end, after) => {
    const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(after));
    if (call !== null) calls.push({ start, end, request: call[2] });
  };
  for (const match of matches(mask, new RegExp(`(?<![\\w$.])${create}\\s*\\(`, "g"))) {
    literal2(match.index, match.index + match[0].slice(0, -1).trimEnd().length, match.index + match[0].length);
  }
  for (const declared of matches(mask, new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${create}(?!\\s*\\()`, "g"))) {
    const name = declared[1];
    const word = `(?<![\\w$])${escapeName(name)}(?![\\w$])`;
    const declarations = matches(mask, new RegExp(`(?:\\b(?:const|let|var|function|class)\\s+${word}|${word}\\s*=>|(?:function[^()]*|catch\\s*)\\([^()]*${word}[^()]*\\))`, "g"));
    const shadowed2 = declarations.length === 1 ? parameterBodies(mask, name) : void 0;
    if (shadowed2 === void 0) continue;
    for (const call of matches(mask, new RegExp(`(?<![\\w$.])${escapeName(name)}\\s*\\(`, "g"))) {
      if (shadowed2.some(([from, to]) => call.index > from && call.index < to)) continue;
      literal2(call.index, call.index + name.length, call.index + call[0].length);
    }
    ownRequire ||= name === "require" && !/export\s*\{[^}]*(?<![\w$])require(?![\w$])/.test(mask);
  }
  const renames = (bundled) => {
    if (!ownRequire) return [];
    const out = [];
    const theirs = matches(mask, /(?<![\w$.])(?:import\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{[^{}]*\}|export\s*\{[^{}]*\}\s*from)(?![\w$])/g).map((clause) => [clause.index, clause.index + clause[0].length]);
    for (const use of matches(mask, /(?<![\w$.])require(?![\w$])/g)) {
      const end = use.index + use[0].length;
      const rest = mask.slice(end);
      if (bundled.has(use.index) || /^\s*:/.test(rest) && /[{,;]\s*$/.test(mask.slice(0, use.index)) || namesMethod(mask, use.index, end) || theirs.some(([from, to]) => use.index > from && use.index < to)) continue;
      const shorthand = /[{,]\s*$/.test(mask.slice(0, use.index)) && /^\s*[,}]/.test(rest);
      out.push({ start: use.index, end: use.index + use[0].length, text: shorthand ? "require: __orivonRequire" : "__orivonRequire" });
    }
    const exported3 = /(?<![\w$.])export\s+(?=(?:const|let|var)\s+require(?![\w$]))/.exec(mask);
    if (exported3 !== null) {
      out.push({ start: exported3.index, end: exported3.index + exported3[0].length, text: "" });
      out.push({ start: source.length, end: source.length, text: "\n;export { __orivonRequire as require }\n" });
    }
    return out;
  };
  return { calls, renames };
}
async function bundles(build, request, file) {
  if (request.endsWith(".node")) return false;
  const found = await build.resolve(request, { kind: "require-call", resolveDir: dirname4(file), importer: file, namespace: "file" });
  return found.errors.length === 0 && !found.external;
}
function startsStatement(mask, at) {
  let before = at - 1;
  while (before >= 0 && mask[before] !== "\n" && /\s/.test(mask[before])) before--;
  return before < 0 || ";}\n".includes(mask[before]);
}
function isEsm(mask, file) {
  const extension = extname2(file);
  if (extension === ".mjs" || extension === ".mts") return true;
  if (extension === ".cjs" || extension === ".cts") return false;
  if (/\bimport\s*\.\s*meta\b/.test(mask)) return true;
  return matches(mask, /\b(?:import\b(?:\s+[\w$*{'"]|\s*[*{'"])|export(?:\s+[\w$*{]|\s*[*{]))/g).some(({ index }) => startsStatement(mask, index));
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
  build.onResolve({ filter: new RegExp(`^${ENTRY}`) }, (args) => {
    const named3 = args.path.slice(ENTRY.length);
    return { path: named3 === "only" || named3 === "script" ? named3 : placeName(rootOf(build, void 0), named3), namespace: ENTRY_NAMESPACE, pluginData: named3 };
  });
  build.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, (args) => {
    const named3 = args.pluginData;
    if (named3 === "script") return { contents: scriptSource(), loader: "js" };
    const file = named3 === "only" ? entries.size === 1 ? [...entries][0] : void 0 : named3;
    return { contents: file === void 0 ? "" : preludeSource(placeOf(file), build.initialOptions.format, scriptKey(build, entries)), loader: "js" };
  });
  const isEntry = (file) => entries.size > 0 && (entries.has(file) || entries.has(realpathSync4(file)));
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
          const target = request.startsWith(".") ? resolve3(dirname4(program), request) : request;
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
import { createHash as createHash2 } from "node:crypto";
import { dirname as dirname5, relative as relative2 } from "node:path";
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
var IMPORT = "import";
var LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"json"}}):t==="css"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"css"}}):import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a)},s,o))';
var OPEN = `Reflect.apply(${LOADER},void 0,[`;
var CLOSE = "])";
var OPENING = /import\b(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*\n)*\(/y;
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
    const id = createHash2("sha256").update(`${relative2(build.initialOptions.absWorkingDir ?? process.cwd(), file)}:${node.start}`).digest("hex").slice(0, 12);
    const code = apply(found.code, imports.map((one) => {
      const start2 = one.start - found.lead;
      OPENING.lastIndex = start2;
      const opening = OPENING.exec(found.code)[0];
      return { start: start2, end: start2 + opening.length, text: `${EVALUATED}["${id}"](` };
    }));
    const written = imports.map((one) => stringValue(one.source)).filter((value) => value !== void 0);
    const seen = [];
    for (const name of /* @__PURE__ */ new Set([...written, ...written.length === imports.length ? [] : passedStrings(node, nodes)])) {
      const resolved = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname5(file), importer: file });
      if (resolved.errors.length === 0 && !resolved.external) seen.push(name);
    }
    const literals = seen.map((name) => `s===${JSON.stringify(name)}?${IMPORT}(${JSON.stringify(name)}):`).join("");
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
    const literal2 = node.arguments[0];
    if (called.name !== "register" || literal2 === void 0 || !(isString(literal2) || isPlainTemplate(literal2))) continue;
    const text = source.slice(literal2.start, literal2.end);
    const name = text.slice(1, -1);
    if (text.includes("\\") || name.startsWith("data:")) continue;
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname5(file), importer: file });
    if (found.errors.length > 0 || found.external) continue;
    changes.push({ start: literal2.start, end: literal2.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${text},()=>import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ${text})),${text})` });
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
      let compiled2;
      if (loader !== "js") {
        try {
          text = await toJavaScript(build, source, file, loader);
        } catch {
          return void 0;
        }
        compiled2 = "js";
      }
      const program = parseJavaScript(text);
      if (program === void 0) return void 0;
      const nodes = [...nodesOf(program)];
      const changes = [...importChanges(text, nodes), ...await compiledChanges(build, text, nodes, file), ...await registerChanges(build, text, nodes, file)];
      if (changes.length === 0) return void 0;
      const contents = apply(text, changes);
      if (parseJavaScript(contents) === void 0) return void 0;
      return compiled2 === void 0 ? contents : { contents, loader: compiled2 };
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
  const placeOf = placeIn(build, options.dirname, options.appRoot, virtualRoot2);
  if (options.role !== "preload") steps.push(identityStep(build, placeOf, packageSources));
  steps.push(runtimeImportStep(build, shimTree));
  if (options.modules === "shared" && options.role === "main") steps.push(mainConsoleStep(build, shimTree));
  return {
    steps,
    placeOf,
    shared: options.modules === "shared" ? registerShared(build, options.role ?? "page") : void 0,
    standIn: options.standIns === void 0 ? void 0 : registerStandIns(build, options.standIns)
  };
}
var PAGE_ONLY = ["contextBridge", "ipcRenderer", "webFrame", "webUtils"];
var MAIN_NAMES = ["electron", "electron/main", "electron/common", "@electron/remote"];
function mainOnly(all) {
  return [
    `const page = new Set(${JSON.stringify(PAGE_ONLY)})`,
    `module.exports = globalThis[Symbol.for('orivon.shim.main-electron')] ??= new Proxy(${all}, {`,
    "  get: (all, name) => page.has(name) ? undefined : all[name],",
    "  has: (all, name) => !page.has(name) && name in all,",
    "  ownKeys: (all) => Reflect.ownKeys(all).filter((name) => !page.has(name)),",
    "  getOwnPropertyDescriptor: (all, name) => page.has(name) ? undefined : Reflect.getOwnPropertyDescriptor(all, name)",
    "})",
    ""
  ].join("\n");
}
function stubSource(specifier, role) {
  if (role === "main" && MAIN_NAMES.includes(specifier)) return mainOnly(`${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})`);
  return specifier === "process" || specifier === "console" && role === "main" ? `module.exports = ${specifier}
` : `module.exports = ${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})
`;
}
var SHARED_NAMES = fileURLToPath3(new URL("./shared-names.generated.json", import.meta.url));
function namesSource(specifier, read3, none) {
  const from = JSON.stringify(specifier);
  return [
    `export * from ${from}`,
    `export default require(${from})`,
    ...read3.length > 0 ? [`export const { ${read3.join(", ")} } = require(${from}) ?? {}`] : [],
    ...none.length > 0 ? [`export const ${none.map((name) => `${name} = void 0`).join(", ")}`] : [],
    ""
  ].join("\n");
}
var MAIN_CONSOLE = `export let console = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.console("main")
export const ${CONSOLE_SETTER} = /* @__PURE__ */ { get console () { return console }, set console (value) { console = value } }
`;
function registerShared(build, role) {
  const inject = build.initialOptions.inject ?? [];
  if (!inject.includes(FREE_PROCESS)) build.initialOptions.inject = [...inject, FREE_PROCESS];
  build.onResolve({ filter: new RegExp(`(?:^|[\\\\/])${FREE_PROCESS}$`) }, () => ({ path: "process", namespace: FREE_NAMESPACE, sideEffects: false }));
  build.onLoad({ filter: /.*/, namespace: FREE_NAMESPACE }, () => ({
    contents: `export const process = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.process(${JSON.stringify(role)})
` + (role === "main" ? MAIN_CONSOLE : ""),
    loader: "js"
  }));
  build.onLoad({ filter: /.*/, namespace: SHARED_NAMESPACE }, (args) => ({ contents: stubSource(args.path, role), loader: "js" }));
  const listed2 = JSON.parse(readFileSync4(SHARED_NAMES, "utf8"));
  build.onLoad({ filter: /.*/, namespace: NAMES_NAMESPACE }, (args) => ({ contents: namesSource(args.path, listed2.read[args.path] ?? [], listed2.none[args.path] ?? []), loader: "js" }));
  return (specifier, args) => {
    if (NEVER_SHARED.has(specifier)) return void 0;
    const imported = (args.kind === "import-statement" || args.kind === "dynamic-import") && args.namespace !== NAMES_NAMESPACE;
    const named3 = Object.hasOwn(listed2.read, specifier) || Object.hasOwn(listed2.none, specifier);
    return { path: specifier, namespace: imported && named3 ? NAMES_NAMESPACE : SHARED_NAMESPACE };
  };
}
var SCOPED = ["__dirname", "__filename"];
var PROBES3 = { __dirname: "__orivon_shim_free_dirname", __filename: "__orivon_shim_free_filename" };
async function freeNames(build, source, loader) {
  const mentioned2 = SCOPED.filter((name) => source.includes(name));
  if (mentioned2.length === 0) return mentioned2;
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES3, logLevel: "silent" });
    return mentioned2.filter((name) => code.includes(PROBES3[name]));
  } catch {
    return mentioned2.filter((name) => !new RegExp(`\\b(?:const|let|var|class|function|import)\\b[^;\\n]*\\b${name}\\b`).test(source));
  }
}
var URL_ESCAPED = /[\t\n\r #%?[\\\]^|~]/g;
function placeIn(build, mode, appRoot, virtualRoot2) {
  const root = rootOf(build, appRoot);
  const config = `${RUNTIME_GLOBAL}.env.config`;
  return (file) => {
    const path = placeName(root, file);
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (mode === void 0) {
      const filename2 = `${virtualRoot2}/${path}`;
      const url = new URL(`file://${filename2.replace(URL_ESCAPED, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)}`);
      return { filename: JSON.stringify(filename2), dirname: JSON.stringify(folder === "" ? virtualRoot2 : `${virtualRoot2}/${folder}`), url: JSON.stringify(url.href), id: JSON.stringify(filename2) };
    }
    const main = mode === "main-folder";
    const base = main ? `${config}.mainDirname` : `${config}.appPath`;
    const below = (part) => part === "" ? base : `${base} + ${JSON.stringify(`/${part}`)}`;
    const filename = below(main ? basename(file) : path);
    return { filename, dirname: below(main ? "" : folder), url: `new URL("file://" + encodeURI(${filename})).href`, id: main ? `${config}.appPath + ${JSON.stringify(`/${path}`)}` : filename };
  };
}
function dirnameStep(build, mode, appRoot) {
  const root = rootOf(build, appRoot);
  const config = `${RUNTIME_GLOBAL}.env.config`;
  const values = (file) => {
    if (mode === "main-folder") return { __dirname: `${config}.mainDirname`, __filename: `${config}.mainDirname + ${JSON.stringify(`/${basename(file)}`)}` };
    const path = placeName(root, file);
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
function virtualDirnameStep(build, appRoot, virtualRoot2) {
  const place = placeIn(build, void 0, appRoot, virtualRoot2);
  const { format, platform } = build.initialOptions;
  const nodeRuns = format === "cjs" || platform === "node" && format !== "esm";
  return {
    wants: (source, file) => !nodeRuns && build.initialOptions.bundle === true && !/\.m[jt]s$/.test(file) && SCOPED.some((name) => source.includes(name)),
    apply: async (source, file, loader) => {
      const free = await freeNames(build, source, loader);
      if (free.length === 0) return void 0;
      const at = place(file);
      return afterPrologue(source, `var ${free.map((name) => `${name} = ${name === "__dirname" ? at.dirname : at.filename}`).join(", ")};`);
    }
  };
}
function insidePackage(file) {
  return /[\\/]node_modules[\\/]/.test(file);
}
function lineOf(file, specifier) {
  let text;
  try {
    text = readFileSync4(file, "utf8");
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
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve4(dirname6(args.importer), args.path) : args.path;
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

// browser-builds.ts
import { readFileSync as readFileSync5 } from "node:fs";
import { join as join4, posix } from "node:path";
var SYSTEM = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"](?:node:)?(?:fs|fs\/promises|readline|readline\/promises|child_process|cluster|worker_threads|net|tls|dgram|dns|http2|repl|tty|os)['"]/;
function packageOf(file) {
  const found = /^(.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+))[\\/](.*)$/.exec(file);
  if (found === null) return void 0;
  return { dir: found[1], name: found[2].replaceAll("\\", "/"), path: found[3].replaceAll("\\", "/") };
}
var bare = (path) => posix.normalize(path).replace(/\.[cm]?js$/, "");
function exported(tree, browser, found) {
  if (typeof tree === "string") (browser ? found.browser : found.other).add(bare(tree));
  else if (Array.isArray(tree)) for (const branch of tree) exported(branch, browser, found);
  else if (typeof tree === "object" && tree !== null) {
    for (const [key, branch] of Object.entries(tree)) {
      if (key !== "types") exported(branch, browser || key === "browser", found);
    }
  }
}
function isBrowserBuild(dir, path) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync5(join4(dir, "package.json"), "utf8"));
  } catch {
    return false;
  }
  const file = bare(path);
  const { browser } = manifest;
  if (typeof browser === "string") {
    const main = bare(typeof manifest.main === "string" ? manifest.main : "index.js");
    if (bare(browser) === file && file !== main) return true;
  } else if (typeof browser === "object" && browser !== null) {
    if (Object.values(browser).some((target) => typeof target === "string" && bare(target) === file)) return true;
  }
  const found = { browser: /* @__PURE__ */ new Set(), other: /* @__PURE__ */ new Set() };
  exported(manifest.exports, false, found);
  return found.browser.has(file) && !found.other.has(file);
}
function registerBrowserBuildsWarning(build, shimTree, taken) {
  const loaded = /* @__PURE__ */ new Set();
  let system = false;
  build.onStart(() => {
    loaded.clear();
    system = false;
  });
  build.onEnd(() => {
    if (!system) return;
    const names = /* @__PURE__ */ new Set();
    for (const file of loaded) {
      const found = packageOf(file);
      if (found !== void 0 && taken?.test(found.name) !== true && isBrowserBuild(found.dir, found.path)) names.add(found.name);
    }
    if (names.size === 0) return;
    const list = [...names].sort().join(", ");
    return { warnings: [{ text: `${list}: ${names.size === 1 ? "its browser build is" : "their browser builds are"} in this bundle; pass builds: 'node' to orivonShimPlugin to take the Node ones` }] };
  });
  return {
    wants: (source, file) => {
      if (packageOf(file) !== void 0) {
        if (!shimTree(file)) loaded.add(file);
      } else system ||= SYSTEM.test(source);
      return false;
    },
    apply: async () => void 0
  };
}

// child-modules.ts
import { readFileSync as readFileSync7, statSync as statSync3 } from "node:fs";
import { createRequire as createRequire4 } from "node:module";
import { dirname as dirname8, join as join6, posix as posix2, resolve as resolve6 } from "node:path";

// constant-value.ts
var FUNCTIONS2 = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
var BLOCKS = /^(?:BlockStatement|ForStatement|ForInStatement|ForOfStatement|SwitchStatement|CatchClause|StaticBlock|ClassExpression)$/;
function namesOf(pattern) {
  if (pattern === null || pattern === void 0) return [];
  if (pattern.type === "Identifier") return [pattern.name];
  if (pattern.type === "ObjectPattern") return pattern.properties.flatMap((one) => namesOf(one.type === "RestElement" ? one.argument : one.value));
  if (pattern.type === "ArrayPattern") return pattern.elements.flatMap(namesOf);
  if (pattern.type === "RestElement") return namesOf(pattern.argument);
  return pattern.type === "AssignmentPattern" ? namesOf(pattern.left) : [];
}
function collect(program) {
  const bindings = [];
  const assignments2 = [];
  const stack = [{ node: program, block: program, body: program }];
  for (let next = stack.pop(); next !== void 0; next = stack.pop()) {
    const { node } = next;
    let { block, body } = next;
    const bind = (pattern, scope, fixed = false, init) => {
      for (const name of namesOf(pattern)) bindings.push({ name, scope, fixed, ...init === void 0 || pattern?.type !== "Identifier" ? {} : { init } });
    };
    if (node.type === "VariableDeclaration") {
      for (const one of node.declarations) bind(one.id, node.kind === "var" ? body : block, node.kind === "const", one.init ?? void 0);
    } else if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") bind(node.id, block);
    else if (node.type === "ImportDeclaration") for (const one of node.specifiers) bind(one.local, program);
    else if (node.type === "AssignmentExpression") {
      for (const name of namesOf(node.left)) assignments2.push({ name, at: node.start, ...node.operator === "=" && node.left.type === "Identifier" ? { value: node.right } : {} });
    } else if (node.type === "UpdateExpression") for (const name of namesOf(node.argument)) assignments2.push({ name, at: node.start });
    else if (node.type === "ForInStatement" || node.type === "ForOfStatement") for (const name of namesOf(node.left)) assignments2.push({ name, at: node.start });
    if (FUNCTIONS2.test(node.type)) {
      block = body = node;
      for (const param of node.params) bind(param, node);
      if (node.type === "FunctionExpression") bind(node.id, node);
    } else if (BLOCKS.test(node.type)) {
      block = node;
      if (node.type === "CatchClause") bind(node.param, node);
      if (node.type === "ClassExpression") bind(node.id, node);
      if (node.type === "StaticBlock") body = node;
    }
    for (const key in node) {
      const value = node[key];
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null && typeof item === "object" && typeof item.type === "string") stack.push({ node: item, block, body });
      }
    }
  }
  return { bindings, assignments: assignments2 };
}
function fromTree({ bindings, assignments: assignments2 }, source, name, at) {
  const around = (binding, place) => binding.scope.start <= place && binding.scope.end >= place;
  const seen = (place) => {
    const all = bindings.filter((one2) => one2.name === name && around(one2, place));
    const size = Math.min(...all.map((one2) => one2.scope.end - one2.scope.start));
    return all.filter((one2) => one2.scope.end - one2.scope.start === size);
  };
  const found = seen(at);
  if (found.length === 0) return { others: [] };
  const given = assignments2.filter((one2) => one2.name === name && seen(one2.at)[0] === found[0]);
  const values = [...found.map((one2) => one2.init), ...given.map((one2) => one2.value)].flatMap((node) => node === void 0 ? [] : [source.slice(node.start, node.end)]);
  const one = found.length === 1 && found[0].init !== void 0 && (found[0].fixed || given.length === 0);
  return one ? { value: values[0], others: [] } : { others: values };
}
function fromText(source, mask, name) {
  const word = `(?<![\\w$.])${name.replace(/[\\$]/g, "\\$&")}(?![\\w$])`;
  const values = [...mask.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${word}\\s*(?::[^=\\n]*)?=\\s*`, "g"))].map((found) => {
    const from = found.index + found[0].length;
    const end = source.indexOf("\n", from);
    return source.slice(from, end === -1 ? void 0 : end).replace(/;\s*$/, "").trim();
  });
  const assigned = [...mask.matchAll(new RegExp(`${word}\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])`, "g"))].filter((found) => !/\b(?:const|let|var)\s+$/.test(mask.slice(0, found.index)));
  const elsewhere = new RegExp(`\\b(?:const|let|var)\\s*[{[][^=;]*${word}|\\b(?:function|class)\\s+${word}|${word}\\s*=>`);
  const one = values.length === 1 && assigned.length === 0 && !elsewhere.test(mask) && parameterBodies(mask, name)?.length === 0;
  return one ? { value: values[0], others: [] } : { others: values };
}
function namesIn(source, mask) {
  let tree;
  return (name, at) => {
    if (tree === void 0) {
      const program = parseJavaScript(source);
      tree = program === void 0 ? null : collect(program);
    }
    return tree === null ? fromText(source, mask, name) : fromTree(tree, source, name, at);
  };
}

// program-platform.ts
import { existsSync as existsSync3, readFileSync as readFileSync6, statSync as statSync2 } from "node:fs";
import { createRequire as createRequire3 } from "node:module";
import { dirname as dirname7, join as join5, resolve as resolve5 } from "node:path";

// resolve-filters.ts
var escapeFilter = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
var exactly = (names) => new RegExp(`^(?:${[...names].map(escapeFilter).join("|")})$`);
function registerBareHooks(build, hooks) {
  build.onResolve({ filter: /^[^.]/ }, async (args) => {
    for (const hook of hooks) {
      const answer = await hook(args);
      if (answer !== void 0) return answer;
    }
    return void 0;
  });
}
var WRITTEN = /(?<![\w$.])(?:(require)\s*\(\s*|(import)\s*\(\s*|(?:import|from)\s*)(['"])/g;
function literalSpecifiers(source) {
  const found = [];
  for (const match of maskSource(source).matchAll(WRITTEN)) {
    const start = match.index + match[0].length;
    const end = source.indexOf(match[3], start);
    if (end === -1) continue;
    const text = source.slice(start, end);
    if (text.includes("\n") || text.includes("\\")) continue;
    found.push({ text, end, kind: match[1] !== void 0 ? "require-call" : match[2] !== void 0 ? "dynamic-import" : "import-statement" });
  }
  return found;
}
function marked(source, specifiers, mark) {
  let text = source;
  for (const { end } of [...specifiers].sort((a, b) => b.end - a.end)) text = `${text.slice(0, end)}${mark}${text.slice(end)}`;
  return text;
}

// program-platform.ts
var EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.js"];
function fileAt(path) {
  const bases = /\.[cm]?js$/.test(path) ? [path, path.replace(/js$/, "ts")] : [path];
  for (const base of bases) {
    for (const extension of EXTENSIONS) {
      const candidate = `${base}${extension}`;
      if (existsSync3(candidate) && statSync2(candidate).isFile()) return candidate;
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
  const { exports } = JSON.parse(readFileSync6(join5(dir, "package.json"), "utf8"));
  const node = (exports?.["."] ?? exports)?.node;
  const file = typeof node === "string" ? node : node?.default ?? node?.import;
  return file === void 0 ? void 0 : join5(dir, file);
}
var THREAD_POOLS = /^(?:workerpool|threads)(?:\/|$)/;
var IN_THREAD_POOL = /[\\/]node_modules[\\/](?:workerpool|threads)[\\/]/;
function browserKeys(file) {
  const dir = /^.*[\\/]node_modules[\\/](?:workerpool|threads)(?=[\\/])/.exec(file)?.[0];
  if (dir === void 0) return /* @__PURE__ */ new Set();
  const { browser } = JSON.parse(readFileSync6(join5(dir, "package.json"), "utf8"));
  return new Set(typeof browser === "object" && browser !== null ? Object.keys(browser) : []);
}
function asNode(request, folder) {
  try {
    return createRequire3(join5(folder, "orivon-lookup.js")).resolve(request);
  } catch {
    return void 0;
  }
}
var POOL_MARK = "?orivon-pool";
function inPool(request, file) {
  const relative8 = /^\.\.?(?:\/|$)/.test(request);
  if (!relative8 && !browserKeys(file).has(request)) return void 0;
  const path = relative8 ? fileAt(resolve5(dirname7(file), request)) : asNode(request, dirname7(file));
  return path === void 0 || !/[\\/]/.test(path) ? void 0 : path;
}
function registerThreadPools(build) {
  build.onResolve({ filter: THREAD_POOLS }, (args) => {
    const path = asNode(args.path, args.resolveDir);
    return path === void 0 ? void 0 : { path };
  });
  build.onResolve({ filter: /\?orivon-pool$/ }, (args) => {
    const path = inPool(args.path.slice(0, -POOL_MARK.length), args.importer);
    return path === void 0 ? void 0 : { path };
  });
  return {
    wants: (_source, file) => IN_THREAD_POOL.test(file),
    apply: async (source, file) => {
      const wanted2 = literalSpecifiers(source).filter((each) => inPool(each.text, file) !== void 0);
      return wanted2.length === 0 ? void 0 : marked(source, wanted2, POOL_MARK);
    }
  };
}
var ABSENT_NAMESPACE = "orivon-shim-absent";
var PACKAGE_REQUEST = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/|$)/;
function optionalFor(importer, name) {
  for (let dir = dirname7(importer); dir !== dirname7(dir); dir = dirname7(dir)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync6(join5(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof manifest.name !== "string") continue;
    return Object.hasOwn(manifest.optionalDependencies ?? {}, name) || manifest.peerDependenciesMeta?.[name]?.optional === true;
  }
  return false;
}
function registerAbsentOptional(build, installed) {
  build.onLoad({ filter: /.*/, namespace: ABSENT_NAMESPACE }, (args) => ({
    contents: `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${args.path}'`)}), { code: 'MODULE_NOT_FOUND' })
`,
    loader: "js"
  }));
  return (args) => {
    if (args.kind !== "require-call" && args.kind !== "dynamic-import") return void 0;
    if (!PACKAGE_REQUEST.test(args.path) || !/[\\/]node_modules[\\/]/.test(args.importer)) return void 0;
    const name = args.path.split("/").slice(0, args.path.startsWith("@") ? 2 : 1).join("/");
    return installed(name, dirname7(args.importer)) === void 0 && optionalFor(args.importer, name) ? { path: args.path, namespace: ABSENT_NAMESPACE } : void 0;
  };
}

// child-modules.ts
var CHILD_FOLDER = "orivon-child";
var CALL = /(?<![\w$.]|function\s)fork\s*\(\s*|\b(?:child_process|childProcess|cp)\s*\.\s*fork\s*\(\s*/g;
var WORKER_CALL = /\bnew\s+(?:[A-Za-z_$][\w$]*\s*\.\s*)?Worker\s*\(\s*/g;
var FROM_THREADS = /\}\s*(?:from|=\s*(?:await\s+import|require)\s*\()\s*['"](?:node:)?worker_threads['"]/g;
var WORKER_AS = /^\s*Worker\s*(?:\bas\b|:)\s*([A-Za-z_$][\w$]*)/;
var NODE_CALL = /(?<![\w$]|function\s)(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*(?:(?:[A-Za-z_$][\w$]*\s*\.\s*)*execPath|'node'|"node")\s*,\s*\[\s*/g;
var LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + "`[^`\\\\$\\n]*`)";
var RELATIVE_LITERAL = String.raw`(?:'\.\.?\/[^'\\\n]*'|"\.\.?\/[^"\\\n]*")`;
var JOIN = String.raw`(?:\(\s*0\s*,\s*[\w$]+\s*\.\s*(?:join|resolve)\s*\)|(?<![\w$.])(?:[\w$]+\s*\.\s*)?(?:join|resolve))`;
var META_URL2 = String.raw`(?:(?:import\s*\.\s*meta|__orivonImportMeta)\s*\.\s*url|\(\s*"file:\/\/\/[^"\n]*"\s*\)|"file:\/\/\/[^"\n]*")`;
function dirOf(folder) {
  const written = folder === void 0 ? "" : `|\\(\\s*"${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*\\)`;
  return String.raw`(?:__dirname|import\.meta\.dirname${written}|(?:path\s*\.\s*)?dirname\s*\(\s*fileURLToPath\s*\(\s*${META_URL2}\s*\)\s*\))`;
}
var anywhere = (DIR) => [
  // join(__dirname, 'a', 'b.js'), path.resolve(import.meta.dirname, '../b.js')
  { pattern: `${JOIN}\\s*\\(\\s*${DIR}\\s*,\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*(?:,\\s*)?\\)`, at: (parts, { folder }) => join6(folder, ...parts) },
  // __dirname + '/b.js' and `${__dirname}/b.js`
  { pattern: `${DIR}\\s*\\+\\s*(${LITERAL})`, at: ([name], { folder }) => join6(folder, name) },
  { pattern: `\`\\$\\{${DIR}\\}([^\`$]*)\``, bare: true, at: ([name], { folder }) => join6(folder, name) },
  // require.resolve('./b'), new URL('./b.js', import.meta.url), and fileURLToPath of it
  { pattern: `require\\s*\\.\\s*resolve\\s*\\(\\s*(${RELATIVE_LITERAL})\\s*\\)`, at: ([name], { folder }) => resolve6(folder, name), replaced: "path", lookup: true },
  { pattern: `new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*${META_URL2}\\s*\\)`, at: ([name], { folder }) => resolve6(folder, name), replaced: "url" },
  // fileURLToPath(import.meta.url + '/../b.js')
  { pattern: `fileURLToPath\\s*\\(\\s*${META_URL2}\\s*\\+\\s*(${LITERAL})\\s*\\)`, at: ([name], { file }) => join6(file, name), replaced: "path" }
];
var asArgument = (forms2) => [
  ...forms2.slice(0, 3),
  // './child.js' and 'child.js': against the working folder, which is the app's root.
  { pattern: `(${LITERAL})`, at: ([name], { root }) => resolve6(root, name) },
  { pattern: `(?:path\\s*\\.\\s*)?resolve\\s*\\(\\s*(${LITERAL})\\s*\\)`, at: ([name], { root }) => resolve6(root, name), replaced: "path" },
  { pattern: "__filename", at: (_parts, { file }) => file },
  { pattern: `require\\s*\\.\\s*resolve\\s*\\(\\s*(${LITERAL})\\s*\\)`, at: ([name], { folder }) => resolve6(folder, name), replaced: "path" },
  { pattern: `(?:fileURLToPath\\s*\\(\\s*)?new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*${META_URL2}\\s*\\)\\s*\\)?`, at: ([name], { folder }) => resolve6(folder, name), replaced: "path" }
];
var THREADED = /worker|thread|child_process|piscina|tinypool|synckit/i;
var NODE_RUN = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*(?:\(\s*)?)(['"])(?:node:)?(?:worker_threads|child_process|cluster|piscina|tinypool|synckit|threads|workerpool|thread-stream|pino)(?:\/[\w./-]*)?\1/g;
var POOL_PACKAGE = /[\\/]node_modules[\\/](?:piscina|tinypool|synckit|threads|workerpool|thread-stream|pino)[\\/]/;
var PAGE_LOADS = /(?:\bnew\s+SharedWorker|\.\s*register)\s*\(\s*$/;
var PAGE_WORKER = /\bnew\s+Worker\s*\(\s*$/;
var AS_PATH = /fileURLToPath\w*\s*\(\s*$/;
var PINO = /['"]pino['"]/;
var TARGET_KEY = /(?<![\w$.])(['"]?)target\1\s*:\s*/g;
var TARGET_SHORTHAND = /(?<![\w$.'"`])target(?=\s*[,}])/g;
var VALUE = /^(?:'[^'\n]*'|"[^"\n]*"|`[^`$\\\n]*`|[A-Za-z_$][\w$]*(?=\s*[,})]))/;
var BRANCH = /^(?:'[^'\n]*'|"[^"\n]*"|`[^`$\\\n]*`|undefined|null)/;
var CONDITION = /^[^,{}?\n]+\?\s*/;
function inObjectValue(mask, at) {
  const closing2 = (from, step, open2, close) => {
    let depth = 0;
    for (let next = from; next >= 0 && next < mask.length; next += step) {
      const char = mask[next];
      if (open2.includes(char)) depth++;
      else if (close.includes(char)) {
        if (depth === 0) return next;
        depth--;
      }
    }
    return -1;
  };
  const open = closing2(at - 1, -1, ")]}", "([{");
  const end = closing2(at, 1, "([{", ")]}");
  if (mask[open] !== "{" || mask[end] !== "}") return false;
  if (!/(?:[(:[=,?]|\breturn)\s*$/.test(mask.slice(0, open))) return false;
  const after = mask.slice(end + 1);
  if (/^\s*(?:=(?!=)|:)/.test(after) && !/(?:\?)\s*$/.test(mask.slice(0, open))) return false;
  const outer = closing2(end + 1, 1, "([{", ")]}");
  return !(mask[outer] === ")" && /^\s*(?:=>|\{|:)/.test(mask.slice(outer + 1)));
}
function transportTargets(source, mask) {
  const found = [];
  const isCode = (at) => mask[at] === source[at];
  for (const match of source.matchAll(TARGET_KEY)) {
    if (!isCode(match.index)) continue;
    let at = match.index + match[0].length;
    const condition = CONDITION.exec(mask.slice(at));
    if (condition === null) {
      const text = VALUE.exec(source.slice(at))?.[0];
      if (text !== void 0) found.push({ text, at });
      continue;
    }
    at += condition[0].length;
    const first = BRANCH.exec(source.slice(at))?.[0];
    if (first === void 0) continue;
    found.push({ text: first, at });
    const colon = /^\s*:\s*/.exec(mask.slice(at + first.length));
    if (colon === null) continue;
    at += first.length + colon[0].length;
    const second = BRANCH.exec(source.slice(at))?.[0];
    if (second !== void 0) found.push({ text: second, at });
  }
  for (const match of mask.matchAll(TARGET_SHORTHAND)) {
    if (inObjectValue(mask, match.index)) found.push({ text: "target", at: match.index, prefix: "target: " });
  }
  return found.filter(({ text }) => text !== "undefined" && text !== "null");
}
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
function workerName(source) {
  for (const { index } of source.matchAll(FROM_THREADS)) {
    let open = index - 1;
    while (open >= 0 && source[open] !== "{" && source[open] !== "}") open--;
    if (source[open] !== "{") continue;
    for (const taken of source.slice(open + 1, index).split(",")) {
      const name = WORKER_AS.exec(taken)?.[1];
      if (name !== void 0) return name;
    }
  }
  return void 0;
}
function isEsmFile(file) {
  try {
    return isEsm(maskSource(readFileSync7(file, "utf8")), file);
  } catch {
    return false;
  }
}
function read2(form, match, place) {
  const captured = match[1];
  const list = form.bare === true ? captured === void 0 || captured === "" ? [] : [captured] : [...(captured ?? "").matchAll(new RegExp(LITERAL, "g"))].map((part) => part[0].slice(1, -1));
  return captured !== void 0 && list.length === 0 ? void 0 : form.at(list, place);
}
function forkTargets(source, file, root, virtualRoot2) {
  const mask = maskSource(source);
  const place = { folder: dirname8(file), root, file };
  const isCode = (at) => mask[at] === source[at];
  const below = posix2.dirname(placeName(root, file));
  const ANYWHERE = anywhere(dirOf(virtualRoot2 === void 0 ? void 0 : below === "." ? virtualRoot2 : `${virtualRoot2}/${below}`));
  const AS_ARGUMENT = asArgument(ANYWHERE);
  const held = namesIn(source, mask);
  const runsNode = POOL_PACKAGE.test(file) || [...source.matchAll(NODE_RUN)].some((found2) => isCode(found2.index));
  const forks = /\bchild_process\b/.test(source);
  const threads = /['"](?:node:)?worker_threads['"]/.test(source);
  const fromFolder = /['"]threads(?:\/[\w./-]+)?['"]/.test(source);
  const found = [];
  const esm = isEsm(mask, file);
  const taken = [];
  const spawned = [...source.matchAll(NODE_CALL)].filter((call) => isCode(call.index));
  const as = workerName(source);
  const workers = as !== void 0 ? [...mask.matchAll(new RegExp(`\\bnew\\s+${as.replaceAll("$", "\\$")}\\s*\\(\\s*`, "g"))] : threads || fromFolder ? [...mask.matchAll(WORKER_CALL)] : [];
  for (const call of [...forks ? mask.matchAll(CALL) : [], ...workers, ...spawned]) {
    const from = call.index + call[0].length;
    const written = argument(source, mask, from);
    let text = written;
    if (/^[A-Za-z_$][\w$]*$/.test(text) && text !== "__filename") {
      const { value, others } = held(text, from);
      text = value ?? text;
      for (const other of others) {
        for (const form of AS_ARGUMENT) {
          const match = new RegExp(`^(?:${form.pattern})$`).exec(other);
          const path = match === null ? void 0 : read2(form, match, place);
          if (path === void 0) continue;
          found.push({ path, guessed: true });
          break;
        }
      }
    }
    for (const form of AS_ARGUMENT) {
      const match = new RegExp(`^(?:${form.pattern})$`).exec(text);
      if (match === null) continue;
      const relative8 = fromFolder && /^['"`]\./.test(text);
      const path = relative8 ? resolve6(place.folder, text.slice(1, -1)) : read2(form, match, place);
      if (path === void 0) break;
      const at = source.indexOf(written, from);
      const replaced = relative8 ? "path" : form.replaced;
      taken.push([at, at + written.length]);
      found.push(replaced === void 0 ? { path } : { path, span: [at, at + written.length], as: replaced });
      break;
    }
  }
  const logs = PINO.test(source) || /[\\/]node_modules[\\/]pino[\\/]/.test(file);
  if (logs) {
    for (const { text: written, at, prefix } of transportTargets(source, mask)) {
      const quoted = /^['"`]/.test(written);
      const text = quoted ? written : held(written, at).value;
      const name = text === void 0 ? void 0 : /^(['"`])((?:@[\w.-]+\/)?[\w.-]+(?:\/[\w./-]+)?)\1$/.exec(text)?.[2];
      if (name === void 0) continue;
      let path;
      try {
        path = createRequire4(file).resolve(name);
      } catch {
        continue;
      }
      found.push(name.startsWith("pino/") ? { path, guessed: true, held: true } : { path, span: [at, at + written.length], as: "path", ...prefix === void 0 ? {} : { prefix }, guessed: true, held: true });
    }
  }
  if (!logs && !THREADED.test(source)) return found;
  for (const form of ANYWHERE) {
    for (const match of source.matchAll(new RegExp(form.pattern, "g"))) {
      const start = match.index;
      const end = start + match[0].length;
      if (!isCode(start)) continue;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      const path = read2(form, match, place);
      if (path === void 0) continue;
      taken.push([start, end]);
      const before = mask.slice(0, start);
      const kept = form.replaced === "url" && (PAGE_LOADS.test(before) || (!threads && !fromFolder || as !== void 0) && PAGE_WORKER.test(before) || !(runsNode || AS_PATH.test(before)));
      const inThread = logs ? { held: true } : {};
      const target = form.lookup === true ? fileAt(path) : void 0;
      const stays = target !== void 0 && !esm && !isEsmFile(target);
      const link = kept && !PAGE_LOADS.test(before) && !PAGE_WORKER.test(before) ? { link: match[1].slice(1, -1) } : {};
      found.push(form.replaced === void 0 || kept || stays ? { path, guessed: true, ...inThread, ...link } : { path: target ?? path, span: [start, end], as: form.replaced, guessed: true, ...inThread });
    }
  }
  return found;
}
function withServed(source, found, servedPath) {
  let text = source;
  for (const { path, span, as, prefix } of [...found].sort((a, b) => (b.span?.[0] ?? 0) - (a.span?.[0] ?? 0))) {
    if (span === void 0) continue;
    const written = as === "url" ? `new URL(${JSON.stringify(`file://${encodeURI(servedPath(path))}`)})` : JSON.stringify(servedPath(path));
    text = `${text.slice(0, span[0])}${prefix ?? ""}${written}${text.slice(span[1])}`;
  }
  return text;
}
function listedFile(name, root) {
  const path = resolve6(root, name);
  if (fileAt(path) !== void 0 || /^\.{0,2}\//.test(name)) return path;
  try {
    return createRequire4(join6(root, "package.json")).resolve(name);
  } catch {
    return path;
  }
}
var BASE = "orivon-output-address";
var SCRIPT_EXTENSIONS = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];
var SCRIPT_EXTENSION = new RegExp(`\\.(?:${SCRIPT_EXTENSIONS.join("|")})$`);
function isFile(path) {
  try {
    return statSync3(path).isFile();
  } catch {
    return false;
  }
}
function outputName(path, root) {
  const file = fileAt(path) ?? path;
  const stem = file.replace(SCRIPT_EXTENSION, "");
  const shared = SCRIPT_EXTENSIONS.filter((extension) => isFile(`${stem}.${extension}`)).length > 1;
  return `${CHILD_FOLDER}/${placeName(root, shared ? file : stem)}.mjs`;
}
var DATA = "orivon-child-data";
function registerChildModules(build, options, virtualRoot2, signals, plugin, apart) {
  const root = rootOf(build, options.appRoot);
  const shared = options.shared;
  const children = shared?.found ?? /* @__PURE__ */ new Map();
  const from = shared?.from ?? "";
  const listed2 = (options.forks || []).map((name) => listedFile(name, root));
  const add = (path, guessed = false, held = false) => {
    const file = fileAt(path);
    if (file === void 0 || !/\.[cm]?[jt]sx?$/.test(file) || apart(file)) return void 0;
    const known = children.get(path);
    const child = known ?? { path, file, guessed };
    if (!guessed) child.guessed = false;
    if (held) child.held = true;
    children.set(path, child);
    return child;
  };
  const servedPath = (path) => `${virtualRoot2}/${placeName(root, path)}`;
  const served = (path) => JSON.stringify(servedPath(path));
  const esm = build.initialOptions.format === "esm";
  const recorded = () => {
    const key = scriptKey(build, entryFiles(build, "\0"));
    return key === void 0 ? "" : `||globalThis[Symbol.for("${SCRIPTS}")]?.get(${JSON.stringify(key)})`;
  };
  const base = () => esm ? `require("${BASE}").address` : `(${CURRENT_SCRIPT}${recorded()}||globalThis.location?.href)`;
  const address = (path) => {
    const name = posix2.relative(posix2.dirname(from), outputName(path, root));
    return `new URL(${JSON.stringify(name.startsWith(".") ? name : `./${name}`)},${base()}).href`;
  };
  const namesOf2 = (path) => [.../* @__PURE__ */ new Set([served(path), served(fileAt(path) ?? path)])];
  const entries = (paths) => paths.flatMap((path) => namesOf2(path).map((name) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${name},${address(path)});`)).join("");
  const linked = (literal2, path) => `((k,v)=>{const m=(globalThis[Symbol.for("orivon.shim.served")]??=new Map());m.set(k,m.has(k)&&m.get(k)!==v?k:v)})(new URL(${JSON.stringify(literal2)},${base()}).href,${address(path)});`;
  const data = (own) => ({
    name: DATA,
    setup(child) {
      child.onResolve({ filter: new RegExp(`^${DATA}$`) }, () => ({ path: DATA, namespace: DATA }));
      child.onLoad({ filter: /.*/, namespace: DATA }, () => {
        const others = [...children.values()].filter((one) => one.path !== own && (!one.guessed || one.held === true || !/[\\/]node_modules[\\/]/.test(one.path)));
        const lines = others.flatMap((one) => namesOf2(one.path).map((name) => `hold(${name}, () => require(${JSON.stringify(one.file)}))`));
        const contents = lines.length === 0 ? "" : [
          // `require()` of the path answers it (polyfills/bundle-require.ts), and `import()` of it reads the map.
          "import { bundleRequire } from 'orivon-node-shim/bundle-require'",
          'const held = (globalThis[Symbol.for("orivon.module.bundled")] ??= new Map())',
          `const { known } = bundleRequire(${JSON.stringify(`${virtualRoot2}/index.js`)})`,
          "const hold = (path, take) => { held.set(path, take); known(path, take) }",
          ...lines
        ].join("\n");
        return { contents, loader: "js", resolveDir: root };
      });
    }
  });
  build.onResolve({ filter: new RegExp(`^${BASE}$`) }, () => ({ path: BASE, namespace: BASE }));
  build.onLoad({ filter: /.*/, namespace: BASE }, () => ({ contents: "export const address = import.meta.url\n", loader: "js" }));
  build.onStart(() => {
    if (shared === void 0) children.clear();
    for (const path of listed2) add(path);
  });
  build.onEnd(async (result) => {
    if (result.errors.length > 0 || shared !== void 0) return;
    const { outdir, outfile, absWorkingDir } = build.initialOptions;
    const folder = outdir ?? (outfile === void 0 ? void 0 : dirname8(outfile));
    if (folder === void 0) return;
    const into = resolve6(absWorkingDir ?? process.cwd(), folder);
    const written = /* @__PURE__ */ new Set();
    for (const child of children.values()) {
      const name = outputName(child.path, root);
      if (written.has(name)) continue;
      const { entryPoints: _entries, stdin: _stdin, outdir: _outdir, outfile: _outfile, inject: _inject, plugins: _plugins, metafile: _metafile, splitting: _splitting, entryNames: _entryNames, ...inherited } = build.initialOptions;
      const { children: _children, forks: _forks, ...each } = options;
      const settings = { ...inherited, entryPoints: [child.file], outfile: join6(into, name), bundle: true, format: "esm", inject: [signals, DATA], loader: { ...inherited.loader, ".node": "empty" }, plugins: [data(child.path), ...plugin({ ...each, builds: "node", standIns: [], shared: { found: children, from: name } }) ?? []], ...child.guessed ? { logLevel: "silent" } : {} };
      let built;
      try {
        built = await build.esbuild.build(settings);
      } catch (failure) {
        if (!child.guessed) throw failure;
        result.warnings.push({ id: "", pluginName: "orivon-shim", text: `${child.file} may be run by a thread or a child, and does not bundle: ${String(failure.message)}`, location: null, notes: [], detail: void 0 });
        continue;
      }
      written.add(name);
      result.warnings.push(...built.warnings);
      if (built.outputFiles !== void 0) result.outputFiles?.push(...built.outputFiles);
      options.children?.push({ name, path: join6(into, name) });
    }
  });
  const skips = options.forks === false;
  return {
    step: {
      wants: (source) => !skips && (THREADED.test(source) || PINO.test(source) || /\b(?:spawn|execFile)(?:Sync)?\s*\(|\bfork\s*\(/.test(source)),
      apply: async (source, file) => {
        const found = forkTargets(source, file, root, virtualRoot2).filter(({ path, guessed, held }) => add(path, guessed, held) !== void 0);
        const all = [.../* @__PURE__ */ new Set([...found.map(({ path }) => path), ...listed2])];
        if (all.length === 0) return void 0;
        const text = withServed(source, found, servedPath);
        return afterPrologue(text, entries(all) + found.map(({ path, link }) => link === void 0 ? "" : linked(link, path)).join(""));
      }
    }
  };
}

// require-members.ts
import { readFileSync as readFileSync8, statSync as statSync4 } from "node:fs";
import { builtinModules as builtinModules3, createRequire as createRequire5 } from "node:module";
import { dirname as dirname9, extname as extname3, resolve as resolve7 } from "node:path";
var HELPER = "__orivonRequireOf";
var RUNTIME = "orivon-node-shim/bundle-require";
var BUILTINS2 = new Set(builtinModules3);
var WANTS2 = /(?<![\w$.])require\s*(?:\(\s*(?!(?:'[^'\n]*'|"[^"\n]*")\s*\))|\.\s*(?:resolve|cache|extensions)(?![\w$])|\[\s*['"](?:resolve|cache|extensions)['"])/;
var EVAL_REQUIRE = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])require(?![\w$])/;
var EVAL_MAIN = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])require\s*\.\s*main(?![\w$])/;
var EVAL_FILE = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])__(?:dirname|filename)(?![\w$])/;
var NAMES_FILE = /(?<![\w$.])__(?:dirname|filename)(?![\w$])/;
var MODULE_FIELDS = /(?<![\w$.])module\s*\.\s*(?:paths|filename|id|path|loaded|children|require)(?![\w$])|\{[^{}]*\}\s*=\s*module(?![\w$.])/g;
var META_RESOLVE = /(?:import\s*\.\s*meta|__orivonImportMeta)\s*\.\s*resolve\s*\(/;
var READS_CACHE = /(?<![\w$.])require\s*(?:\.\s*cache(?![\w$])|\[\s*['"]cache['"]\s*\])/g;
var REQUESTS = /(?:(?<![\w$.])(?:require(?:\s*\.\s*resolve)?|import)\s*\(\s*|(?<![\w$.])(?:from|import)\s+)(['"])([^'"\\\n]+)\1/g;
var CREATED_RESOLVE = /createRequire[\s\S]*?\.\s*resolve\s*\(/;
var REQUEST_NAME = /^(?:\.{1,2}\/|@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*(?:\/[\w.~-]+)*$/i;
var LOADABLE = /* @__PURE__ */ new Set([".js", ".cjs", ".json", ".ts", ".cts", ".jsx", ".tsx"]);
var isFile2 = (path) => {
  try {
    return statSync4(path).isFile();
  } catch {
    return false;
  }
};
function nodeResolve(request, file) {
  if (request.startsWith(".")) {
    const base = resolve7(dirname9(file), request);
    const tried = ["", ".js", ".ts", ".mjs", ".cjs", ".jsx", ".tsx", ".json", "/index.js", "/index.ts"].map((extension) => base + extension);
    return tried.find(isFile2);
  }
  try {
    const found = createRequire5(file).resolve(request);
    return isFile2(found) ? found : void 0;
  } catch {
    return void 0;
  }
}
function programReadsCache(entries, shimTree, apart) {
  const seen = new Set(entries);
  for (const file of seen) {
    let source;
    try {
      source = readFileSync8(file, "utf8");
    } catch {
      continue;
    }
    const reads = [...source.matchAll(READS_CACHE)];
    if (reads.length > 0) {
      const mask = maskSource(source);
      if (reads.some((read3) => mask[read3.index] !== " ")) return true;
    }
    for (const match of source.matchAll(REQUESTS)) {
      const found = BUILTINS2.has(match[2]) || match[2].startsWith("node:") ? void 0 : nodeResolve(match[2], file);
      if (found !== void 0 && /\.[cm]?[jt]sx?$/.test(found) && !shimTree(found) && !apart(found)) seen.add(found);
    }
  }
  return false;
}
var stringOf = (node) => node?.type === "Literal" && typeof node.value === "string" ? node.value : node?.type === "TemplateLiteral" && node.expressions.length === 0 ? node.quasis[0].value.cooked : void 0;
var namesModuleFields = (source, mask) => [...source.matchAll(MODULE_FIELDS)].some((match) => mask[match.index] !== " ");
var evalOfRequire = (node) => node.callee.type === "Identifier" && node.callee.name === "eval" && node.arguments.length === 1 && stringOf(node.arguments[0]) === "require";
function declaresRequire2(nodes) {
  const names = (node) => node !== null && node !== void 0 && (node.type === "Identifier" && node.name === "require" || node.type === "AssignmentPattern" && names(node.left) || node.type === "RestElement" && names(node.argument));
  return nodes.some((node) => (node.type === "VariableDeclarator" || node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && names(node.id) || /Function/.test(node.type) && node.params.some(names) || node.type === "CatchClause" && names(node.param) || (node.type === "ImportSpecifier" || node.type === "ImportDefaultSpecifier") && names(node.local));
}
function requireMembersStep(build, placeOf, packageSources, shimTree, replaced, apart) {
  const own = (file) => shimTree(file) || replaced.holds(file);
  let cached = false;
  let entries = entryFiles(build, packageSources);
  build.onStart(() => {
    entries = entryFiles(build, packageSources);
    cached = build.initialOptions.bundle === true && programReadsCache(entries, shimTree, apart);
  });
  const idOf = (file) => entries.has(file) ? placeOf(file).filename : placeOf(file).id;
  const bundledFile = async (request, file, kind) => {
    if (BUILTINS2.has(request) || request.startsWith("node:") || request.endsWith(".node")) return void 0;
    const found = await build.resolve(request, { kind, resolveDir: dirname9(file), importer: file, namespace: "file" });
    return found.errors.length === 0 && !found.external && found.namespace === "file" && isFile2(found.path) ? found.path : void 0;
  };
  const namedFile = (target, request, file) => own(target) && !own(file) ? nodeResolve(request, file) : target;
  const metaChanges = async (source, mask, file) => {
    const changes = [];
    for (const match of mask.matchAll(new RegExp(`(?<![\\w$.])${META_RESOLVE.source}`, "g"))) {
      const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(match.index + match[0].length));
      const request = call?.[2];
      if (call === null || request === void 0 || /^(?:\.{0,2}\/|[a-z][a-z0-9+.-]+:)/i.test(request)) continue;
      const builtin = BUILTINS2.has(request);
      const held = builtin ? void 0 : await bundledFile(request, file, "require-resolve");
      const target = held === void 0 ? void 0 : namedFile(held, request, file);
      if (!builtin && target === void 0) continue;
      const end = match.index + match[0].length + call[0].length;
      const lines = source.slice(match.index, end).replace(/[^\n]/g, "");
      changes.push({ start: match.index, end, text: `(${builtin ? JSON.stringify(`node:${request}`) : placeOf(target).url}${lines})` });
    }
    return changes;
  };
  const resolvedChanges = async (call, request, source, file) => {
    const target = await bundledFile(request, file, "require-resolve");
    const named3 = target === void 0 ? void 0 : namedFile(target, request, file);
    if (target === void 0 || named3 === void 0) return [];
    const path = idOf(named3);
    const given = call.arguments[1];
    const lines = (from, to) => source.slice(from, to).replace(/[^\n]/g, "");
    const answer = LOADABLE.has(extname3(target)) && !apart(target) ? `${HELPER}.known(${path}, () => require(${JSON.stringify(request)})${lines(call.start, given?.start ?? call.end)})` : `${apart(target) ? "String" : ""}(${path}${lines(call.start, given?.start ?? call.end)})`;
    if (given === void 0) return [{ start: call.start, end: call.end, text: answer }];
    return [
      { start: call.start, end: given.start, text: `${HELPER}.within(${answer}, ${JSON.stringify(request)}, ` },
      { start: given.end, end: call.end, text: `${lines(given.end, call.end)})` }
    ];
  };
  const requestsNamed = async (nodes, file) => {
    const members = /* @__PURE__ */ new Map();
    for (const node of nodes) {
      const request = node.type === "CallExpression" ? stringOf(node.arguments[0]) : void 0;
      if (request === void 0 || members.has(request) || !REQUEST_NAME.test(request)) continue;
      const target = await bundledFile(request, file, "require-resolve");
      const named3 = target === void 0 ? void 0 : namedFile(target, request, file);
      if (named3 !== void 0) members.set(request, idOf(named3));
    }
    return [...members].map(([request, path]) => `${JSON.stringify(request)}: ${path}`).join(", ");
  };
  const listedModules = async (nodes, source, file) => {
    const given = new Set(nodes.flatMap((node) => node.type === "CallExpression" || node.type === "NewExpression" ? node.arguments : []));
    const listed2 = /* @__PURE__ */ new Map();
    for (const node of nodes) {
      const request = given.has(node) ? void 0 : stringOf(node);
      if (request === void 0 || !/^\.{1,2}\//.test(request)) continue;
      const target = await bundledFile(request, file, "require-call");
      if (target === void 0 || target === file || !LOADABLE.has(extname3(target)) || own(target) || apart(target)) continue;
      listed2.set(placeOf(target).filename, request);
    }
    return [...listed2].map(([path, request]) => `${HELPER}.known(${path}, () => require(${JSON.stringify(request)}));`).join("");
  };
  const createdChanges = async (source, file) => {
    const program = parseJavaScript(source);
    if (program === void 0) return [];
    const nodes = [...nodesOf(program)];
    const made = new Set(nodes.filter((node) => node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.id.name !== "require" && node.init?.type === "CallExpression" && /createRequire/.test(source.slice(node.init.callee.start, node.init.callee.end))).map((node) => node.id.name));
    const changes = [];
    for (const node of nodes) {
      const callee = node.type === "CallExpression" ? node.callee : void 0;
      const request = stringOf(node.arguments?.[0]);
      if (callee?.type !== "MemberExpression" || callee.computed === true || callee.property.name !== "resolve" || !made.has(callee.object.name) || request === void 0 || node.arguments.length > 2) continue;
      changes.push(...await resolvedChanges(node, request, source, file));
    }
    return changes;
  };
  const requireChanges = async (source, file, wrap, ownModule) => {
    const program = parseJavaScript(source);
    if (program === void 0) return void 0;
    const nodes = [...nodesOf(program)];
    if (declaresRequire2(nodes)) return void 0;
    const changes = [];
    const handled = /* @__PURE__ */ new Set();
    let computed = false;
    const isRequire = (node) => node.type === "Identifier" && node.name === "require";
    const member = (node) => node.type === "MemberExpression" && isRequire(node.object) ? node.computed === true ? stringOf(node.property) : node.property.name : void 0;
    const replace = (node, text) => {
      changes.push({ start: node.start, end: node.end, text });
    };
    const insert2 = (at, text) => {
      changes.push({ start: at, end: at, text });
    };
    const child = async (call, request) => {
      if (!wrap) return;
      const target = await bundledFile(request, file, "require-call");
      if (target === void 0 || extname3(target) === ".json" || shimTree(target)) return;
      insert2(call.start, `${HELPER}.use(`);
      insert2(call.end, `, ${idOf(target)}, module)`);
    };
    for (const node of nodes.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (node.type === "CallExpression") {
        const callee = node.callee;
        const argument2 = node.arguments[0];
        const request = stringOf(argument2);
        if (callee.type === "CallExpression" && request !== void 0 && evalOfRequire(callee)) {
          replace(callee, "require");
          handled.add(callee);
          await child(node, request);
          continue;
        }
        if (handled.has(node)) continue;
        const ofModule = !ownModule && callee.type === "MemberExpression" && callee.computed !== true && callee.object.name === "module" && callee.property.name === "require";
        if ((isRequire(callee) || ofModule) && argument2 !== void 0) {
          if (request === void 0) {
            if (ofModule || !esbuildBundles(argument2)) {
              computed = true;
              replace(callee, `${HELPER}.require`);
            }
          } else {
            if (ofModule) replace(callee, "require");
            await child(node, request);
          }
        } else if (callee.type === "Identifier" && callee.name === "eval" && node.arguments.length === 1 && request !== void 0 && /(?<![\w$.])require(?![\w$])/.test(request) && !/(?<![\w$.])var\s/.test(request)) {
          insert2(node.start, `${HELPER}.seen((require) => `);
          insert2(node.end, ")");
        } else if (callee.type === "Identifier" && callee.name === "eval" && node.arguments.length === 1 && request !== void 0 && NAMES_FILE.test(request) && !/(?<![\w$.])var\s/.test(request)) {
          const own2 = placeOf(file);
          insert2(node.start, "((__dirname, __filename) => ");
          insert2(node.end, `)(${own2.dirname}, ${own2.filename})`);
        } else if (member(callee) === "resolve" && request !== void 0 && node.arguments.length <= 2) {
          const found = await resolvedChanges(node, request, source, file);
          if (found.length === 0) continue;
          handled.add(callee);
          changes.push(...found);
        }
      } else if (!handled.has(node) && ["resolve", "cache", "extensions"].includes(member(node) ?? "")) {
        const requests = member(node) === "resolve" ? await requestsNamed(nodes, file) : "";
        replace(node.object, requests === "" ? `${HELPER}.require` : `${HELPER}.naming({ ${requests} })`);
      }
    }
    return { changes, head: computed ? await listedModules(nodes, source, file) : "" };
  };
  return {
    wants: (source) => build.initialOptions.bundle === true && (cached || WANTS2.test(source) || EVAL_REQUIRE.test(source) || EVAL_FILE.test(source) || source.search(MODULE_FIELDS) !== -1 || META_RESOLVE.test(source) || CREATED_RESOLVE.test(source)),
    apply: async (source, file, loader) => {
      if (shimTree(file) || extname3(file) === ".json") return void 0;
      const compiled2 = loader === "js" ? source : await toJavaScript(build, source, file, loader);
      const mask = maskSource(compiled2);
      const esm = isEsm(mask, file);
      const ownModule = OWN_MODULE.test(mask);
      const wrap = !esm && (cached || namesModuleFields(compiled2, mask) || EVAL_MAIN.test(compiled2)) && !ownModule && !/\b(?:const|let|class)\s+exports(?![\w$])/.test(mask);
      const changes = await metaChanges(compiled2, mask, file);
      const own2 = !esm && (wrap || WANTS2.test(compiled2) || EVAL_REQUIRE.test(compiled2) || EVAL_FILE.test(compiled2)) ? await requireChanges(compiled2, file, wrap, ownModule) : void 0;
      changes.push(...own2?.changes ?? []);
      if (CREATED_RESOLVE.test(compiled2)) changes.push(...await createdChanges(compiled2, file));
      const usesHelper = changes.some((change) => change.text.includes(HELPER));
      const wraps = wrap && parseJavaScript(compiled2) !== void 0;
      if (changes.length === 0 && !wraps) return void 0;
      let contents = compiled2;
      for (const change of changes.sort((a, b) => b.start - a.start || b.end - a.end)) contents = contents.slice(0, change.start) + change.text + contents.slice(change.end);
      const head = `var ${HELPER} = require(${JSON.stringify(RUNTIME)}).bundleRequire(${placeOf(file).filename});${own2?.head ?? ""}`;
      if (wraps) contents = `${head}module.exports = ${HELPER}.define(${idOf(file)}, module, function (exports, module) {${contents.replace(/^#!/, "//")}
})`;
      else if (usesHelper) contents = afterPrologue(contents, head);
      return { contents, loader: "js" };
    }
  };
}

// resolve-cache.ts
import { builtinModules as builtinModules4 } from "node:module";

// package-look.ts
import { readdirSync, readFileSync as readFileSync9, realpathSync as realpathSync6, statSync as statSync5 } from "node:fs";
import { createRequire as createRequire6 } from "node:module";
import { basename as basename2, dirname as dirname10, join as join7, resolve as resolve8 } from "node:path";
var EXTENSIONS2 = [".tsx", ".ts", ".jsx", ".js", ".css", ".json"];
var ENTRY_FIELDS = ["main", "module", "browser", "jsnext:main"];
var NOWHERE = { patterns: [], bases: [], unknown: false };
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var leaves2 = (value) => typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(leaves2) : isObject(value) ? Object.values(value).flatMap(leaves2) : [];
function exported2(exports, subpath) {
  const wanted2 = subpath === "" ? "." : `./${subpath}`;
  if (!isObject(exports) || !Object.keys(exports).some((key) => key.startsWith("."))) return subpath === "" ? leaves2(exports) : [];
  return Object.entries(exports).flatMap(([key, value]) => {
    if (key === wanted2) return leaves2(value);
    const star = key.indexOf("*");
    const before = star === -1 ? key : key.slice(0, star);
    const after = star === -1 ? "" : key.slice(star + 1);
    if (star === -1 && !key.endsWith("/") || !wanted2.startsWith(before) || !wanted2.endsWith(after)) return [];
    const middle = wanted2.slice(before.length, wanted2.length - after.length);
    return leaves2(value).map((target) => star === -1 ? `${target}${middle}` : target.replaceAll("*", middle));
  });
}
function parseLoose(text) {
  const outsideStrings = (source, pattern) => source.replace(new RegExp(`("(?:\\\\.|[^"\\\\])*")|${pattern}`, "g"), (_, string) => string ?? " ");
  return JSON.parse(outsideStrings(outsideStrings(text.replace(/^\uFEFF/, ""), "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/"), ",(?=\\s*[}\\]])"));
}
function packageLook(options) {
  const extensions = options.resolveExtensions ?? EXTENSIONS2;
  const fields = [.../* @__PURE__ */ new Set([...ENTRY_FIELDS, ...options.mainFields ?? []])];
  const working = options.absWorkingDir ?? process.cwd();
  const memo = (read3) => {
    const known = /* @__PURE__ */ new Map();
    return (key) => {
      let value = known.get(key);
      if (value === void 0 && !known.has(key)) known.set(key, value = read3(key));
      return value;
    };
  };
  const kind = memo((path) => {
    try {
      return statSync5(path).isDirectory() ? "folder" : "file";
    } catch {
      return void 0;
    }
  });
  const names = memo((folder) => {
    try {
      return new Set(readdirSync(folder));
    } catch {
      return /* @__PURE__ */ new Set();
    }
  });
  const real = memo((path) => options.preserveSymlinks === true ? path : realpathSync6(path));
  const manifest = memo((folder) => {
    const path = join7(folder, "package.json");
    if (kind(path) !== "file") return void 0;
    try {
      const parsed = JSON.parse(readFileSync9(path, "utf8"));
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  });
  const redirectsOf = (file, seen) => {
    const unknown = { ...NOWHERE, unknown: true };
    if (seen.has(file)) return NOWHERE;
    seen.add(file);
    let parsed;
    try {
      parsed = parseLoose(readFileSync9(file, "utf8"));
    } catch {
      return unknown;
    }
    if (!isObject(parsed)) return unknown;
    const inherited = leaves2(parsed["extends"]).map((named3) => {
      const found = extendedFiles(named3, dirname10(file));
      return found.length === 0 ? unknown : joined(found.map((each) => redirectsOf(each, seen)));
    });
    return joined([compilerRedirects(parsed["compilerOptions"], dirname10(file)), ...inherited]);
  };
  const compilerRedirects = (given2, folder) => {
    if (!isObject(given2)) return NOWHERE;
    const { paths, baseUrl } = given2;
    const patterns = isObject(paths) ? Object.entries(paths).map(([key, value]) => {
      const star = key.indexOf("*");
      const [before, after] = star === -1 ? [key, ""] : [key.slice(0, star), key.slice(star + 1)];
      return { before, after, star: star !== -1, folder, targets: leaves2(value) };
    }) : [];
    const base = typeof baseUrl === "string" ? baseUrl : void 0;
    return { patterns, bases: base === void 0 || base.includes("$") ? [] : [resolve8(folder, base)], unknown: base?.includes("$") === true };
  };
  const joined = (parts) => ({ patterns: parts.flatMap((part) => part.patterns), bases: parts.flatMap((part) => part.bases), unknown: parts.some((part) => part.unknown) });
  const extendedFiles = (named3, folder) => {
    const forms2 = (path) => [path, `${path}.json`, join7(path, "tsconfig.json")].find((each) => kind(each) === "file");
    if (/^(?:\.|\/|[A-Za-z]:)/.test(named3)) return leaves2(forms2(resolve8(folder, named3)));
    const found = /* @__PURE__ */ new Set();
    for (let dir = folder; found.size === 0; dir = dirname10(dir)) {
      const direct = forms2(join7(dir, "node_modules", named3));
      if (direct !== void 0) found.add(direct);
      if (dirname10(dir) === dir) break;
    }
    try {
      found.add(createRequire6(join7(folder, "tsconfig.json")).resolve(named3));
    } catch {
    }
    return [...found].filter((file) => file.endsWith(".json"));
  };
  const given = () => {
    let raw = options.tsconfigRaw;
    try {
      if (typeof raw === "string") raw = parseLoose(raw);
    } catch {
      return { ...NOWHERE, unknown: true };
    }
    return joined([
      isObject(raw) ? compilerRedirects(raw["compilerOptions"], working) : NOWHERE,
      options.tsconfig === void 0 ? NOWHERE : redirectsOf(resolve8(working, options.tsconfig), /* @__PURE__ */ new Set())
    ]);
  };
  const above = memo((dir) => {
    const parent = dirname10(dir) === dir ? { redirects: given(), own: /* @__PURE__ */ new Set(), mapped: /* @__PURE__ */ new Set(), pnp: false } : above(dirname10(dir));
    const here2 = ["tsconfig.json", "jsconfig.json"].map((name2) => join7(dir, name2)).filter((file) => kind(file) === "file");
    const json = manifest(dir);
    const browser = json?.["browser"];
    const name = json?.["name"];
    return {
      redirects: here2.length === 0 ? parent.redirects : joined([parent.redirects, ...here2.map((file) => redirectsOf(file, /* @__PURE__ */ new Set()))]),
      own: typeof name === "string" ? /* @__PURE__ */ new Set([...parent.own, name]) : parent.own,
      mapped: isObject(browser) ? /* @__PURE__ */ new Set([...parent.mapped, ...Object.keys(browser).map((key) => key.replace(/^\.\//, ""))]) : parent.mapped,
      pnp: parent.pnp || json === null || [".pnp.cjs", ".pnp.js", ".pnp.data.json"].some((file) => kind(join7(dir, file)) === "file")
    };
  });
  const split = (request) => {
    const parts = request.split("/");
    const taken = request.startsWith("@") ? 2 : 1;
    return { name: parts.slice(0, taken).join("/"), subpath: parts.slice(taken).join("/") };
  };
  const sentBy = ({ before, after, star, folder, targets }, request, bases) => {
    if (star ? request.length < before.length + after.length || !request.startsWith(before) || !request.endsWith(after) : request !== before) return false;
    const middle = request.slice(before.length, request.length - after.length);
    return targets.some((target) => target.includes("$") || [folder, ...bases].some((base) => {
      const path = resolve8(base, star ? target.replaceAll("*", () => middle) : target);
      const stem = basename2(path).replace(/\.[cm]?jsx?$/, "");
      return [...names(dirname10(path))].some((entry) => entry === stem || entry.startsWith(`${stem}.`));
    }));
  };
  const elsewhere = (request, name, dir) => {
    if (request.startsWith("#") || name === "") return true;
    if (Object.keys(options.alias ?? {}).some((key) => request === key || request.startsWith(`${key}/`))) return true;
    const { redirects, own, mapped, pnp } = above(dir);
    const first = request.split("/")[0];
    return pnp || redirects.unknown || own.has(name) || [...mapped].some((key) => {
      const bare2 = key.replace(/\.[cm]?js$/, "");
      return request === bare2 || request === key || request.startsWith(`${bare2}/`);
    }) || redirects.patterns.some((pattern) => sentBy(pattern, request, redirects.bases)) || redirects.bases.some((base) => [first, ...extensions.map((extension) => `${first}${extension}`)].some((entry) => names(base).has(entry)));
  };
  const packagesFor = (request, resolveDir) => {
    const { name } = split(request);
    if (elsewhere(request, name, resolveDir)) return void 0;
    const modules = [];
    for (let dir = resolveDir; ; dir = dirname10(dir)) {
      if (basename2(dir) !== "node_modules") modules.push(join7(dir, "node_modules"));
      if (dirname10(dir) === dir) break;
    }
    const found = [];
    for (const folder of [...modules, ...(options.nodePaths ?? []).map((path) => resolve8(working, path))]) {
      const parent = join7(folder, dirname10(name));
      const entries = names(parent);
      if ([...extensions, ".mjs", ".cjs"].some((extension) => entries.has(`${basename2(name)}${extension}`))) return void 0;
      if (entries.has(basename2(name)) && kind(join7(folder, name)) === "folder") found.push(real(join7(folder, name)));
    }
    return found.length === 0 ? void 0 : found;
  };
  const filesAt = (path, into, depth) => {
    const what = kind(path);
    if (what === "file") into.add(real(path));
    for (const extension of extensions) if (kind(`${path}${extension}`) === "file") into.add(real(`${path}${extension}`));
    if (what !== "folder" || depth > 2) return;
    for (const extension of extensions) if (kind(join7(path, `index${extension}`)) === "file") into.add(real(join7(path, `index${extension}`)));
    const json = manifest(path);
    for (const field of fields) {
      const entry = json?.[field];
      if (typeof entry === "string" && resolve8(path, entry) !== path) filesAt(resolve8(path, entry), into, depth + 1);
    }
  };
  const filesOf = memo((key) => {
    const [dir, subpath] = key.split("\0");
    const json = manifest(dir);
    if (json === null) return void 0;
    const files = /* @__PURE__ */ new Set();
    const browser = json?.["browser"];
    for (const value of isObject(browser) ? Object.values(browser) : []) {
      if (typeof value !== "string") continue;
      const before = files.size;
      filesAt(resolve8(dir, value), files, 0);
      if (files.size === before && kind(resolve8(dir, value)) === void 0) return void 0;
    }
    if (json?.["exports"] !== void 0) {
      for (const target of exported2(json["exports"], subpath)) filesAt(resolve8(dir, target), files, 0);
    } else if (subpath === "") filesAt(dir, files, 0);
    else filesAt(join7(dir, subpath), files, 0);
    return [...files];
  });
  const mayReach = (request, resolveDir, test) => {
    const packages2 = packagesFor(request, resolveDir);
    if (packages2 === void 0) return true;
    const { subpath } = split(request);
    let seen = 0;
    for (const dir of packages2) {
      const files = filesOf(`${dir}\0${subpath}`);
      if (files === void 0 || files.some(test)) return true;
      seen += files.length;
    }
    return seen === 0;
  };
  return { packagesFor, mayReach };
}

// resolve-cache.ts
var BUILTINS3 = new Set(builtinModules4);
var URL_OR_QUERY = /^[a-z][a-z0-9+.-]+:|\?/i;
var ASKED_WITH = /* @__PURE__ */ new Set(["kind", "resolveDir", "importer", "namespace", "pluginData"]);
function askLess(build, ownName, replaces, shimTree) {
  const plugins = build.initialOptions.plugins ?? [];
  const followed = plugins.findLastIndex((plugin) => plugin.name === "orivon-shim") !== plugins.length - 1 || plugins.length === 0;
  let look = packageLook(build.initialOptions);
  const answers2 = /* @__PURE__ */ new Map();
  build.onStart(() => {
    answers2.clear();
    look = packageLook(build.initialOptions);
  });
  const personal = (request, importer) => followed || replaces(request) || URL_OR_QUERY.test(request) || BUILTINS3.has(request) || request.endsWith(".node") || request === "require-addon" || shimTree(importer);
  const dependsOn = (request, options) => {
    const importer = options.importer ?? "";
    const dir = options.resolveDir ?? "";
    const namespace = options.namespace ?? "";
    if (personal(request, importer) || dir === "" || options.kind === "entry-point") return `file\0${namespace}\0${dir}\0${importer}`;
    if (/^(?:\.|\/|[A-Za-z]:)/.test(request)) return `folder\0${namespace}\0${dir}`;
    if (ownName(request)) return `own\0${namespace}`;
    const packages2 = look.packagesFor(request, dir);
    return packages2 === void 0 ? `folder\0${namespace}\0${dir}` : `packages\0${namespace}\0${packages2.join("\0")}`;
  };
  const resolve15 = async (request, options) => {
    const mark = options?.pluginData;
    if (options === void 0 || mark !== void 0 && typeof mark !== "string" || Object.keys(options).some((name) => !ASKED_WITH.has(name))) return await build.resolve(request, options);
    const key = `${options.kind}\0${mark ?? ""}\0${request}\0${dependsOn(request, options)}`;
    let answer = answers2.get(key);
    if (answer === void 0) answers2.set(key, answer = build.resolve(request, options));
    return await answer;
  };
  const mayReach = (request, importer, resolveDir, test) => personal(request, importer) || resolveDir === "" || ownName(request) || look.mayReach(request, resolveDir, test);
  return { build: { ...build, resolve: resolve15 }, mayReach };
}

// require-esm.ts
import { existsSync as existsSync4, readFileSync as readFileSync10 } from "node:fs";
import { builtinModules as builtinModules5 } from "node:module";
import { dirname as dirname11, join as join8, resolve as resolve9 } from "node:path";
var NAMESPACE = "orivon-require-esm";
var MARK = "orivon-require-esm";
var WRITTEN_MARK = "?orivon-require-esm";
var BUILTINS4 = new Set(builtinModules5);
function isEsm2(file) {
  if (file.endsWith(".mjs")) return true;
  if (!file.endsWith(".js")) return false;
  for (let dir = dirname11(file); ; dir = dirname11(dir)) {
    const manifest = join8(dir, "package.json");
    if (existsSync4(manifest)) return JSON.parse(readFileSync10(manifest, "utf8")).type === "module";
    if (dirname11(dir) === dir) return false;
  }
}
async function moduleExportsOf(build, file, seen) {
  seen.add(file);
  const source = readFileSync10(file, "utf8");
  const mask = maskSource(source);
  for (const match of source.matchAll(/\bas\s+(['"])module\.exports\1/g)) {
    if (mask.startsWith("as", match.index)) return { own: file };
  }
  const found = [];
  for (const match of mask.matchAll(/\bexport\s*\*\s*from\s*(['"])/g)) {
    const start = match.index + match[0].length;
    const specifier = source.slice(start, source.indexOf(match[1], start));
    const { path, errors, external, namespace } = await build.resolve(specifier, { kind: "import-statement", resolveDir: dirname11(file), importer: file, pluginData: MARK });
    if (errors.length > 0 || external || namespace !== "file" || seen.has(path)) continue;
    if (isEsm2(path)) {
      const nested = await moduleExportsOf(build, path, seen);
      if (nested !== void 0) found.push(nested);
    } else if (/\.c?js$/.test(path)) found.push({ commonjs: path });
  }
  return found.length === 1 ? found[0] : void 0;
}
async function wrapperFor(build, request, args) {
  const resolved = await build.resolve(request, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK });
  if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== "file" || !isEsm2(resolved.path)) return void 0;
  const found = await moduleExportsOf(build, resolved.path, /* @__PURE__ */ new Set());
  return found === void 0 ? void 0 : { path: `${placeName(rootOf(build, void 0), resolved.path)}?require.cjs`, namespace: NAMESPACE, pluginData: { ...found, file: resolved.path } };
}
function registerRequireEsm(build, shimTree, mayReach = () => true) {
  const answers2 = /* @__PURE__ */ new Map();
  build.onStart(() => {
    answers2.clear();
  });
  const bare2 = async (args) => {
    if (args.path.startsWith(".") || args.kind !== "require-call" || args.pluginData === MARK || args.namespace === NAMESPACE || args.path.startsWith("node:") || BUILTINS4.has(args.path) || shimTree(args.importer)) return void 0;
    if (!mayReach(args.path, args.importer, args.resolveDir, isEsm2)) return void 0;
    const key = `${args.namespace}\0${args.resolveDir}\0${args.path}`;
    let answer = answers2.get(key);
    if (answer === void 0) answers2.set(key, answer = wrapperFor(build, args.path, args));
    return await answer;
  };
  build.onResolve({ filter: /\?orivon-require-esm$/ }, async (args) => {
    const request = args.path.slice(0, -WRITTEN_MARK.length);
    return await wrapperFor(build, request, args) ?? await build.resolve(request, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK });
  });
  build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
    const found = args.pluginData;
    const real = JSON.stringify(found.file);
    const contents = "own" in found ? `module.exports = require(${real})['module.exports']
` : `require(${real})
module.exports = require(${JSON.stringify(found.commonjs)})
`;
    return { contents, loader: "js", resolveDir: dirname11(found.file) };
  });
  const step = {
    wants: (source) => source.includes("require"),
    apply: async (source, file) => {
      const wanted2 = [];
      for (const each of literalSpecifiers(source)) {
        if (each.kind !== "require-call" || !/^\.\.?(?:\/|$)/.test(each.text) || each.text.includes("?")) continue;
        const path = fileAt(resolve9(dirname11(file), each.text));
        const target = path ?? (existsSync4(resolve9(dirname11(file), each.text)) ? (await build.resolve(each.text, { kind: "require-call", resolveDir: dirname11(file), importer: file, namespace: "file", pluginData: MARK })).path : void 0);
        if (target !== void 0 && target !== "" && isEsm2(target) && await moduleExportsOf(build, target, /* @__PURE__ */ new Set()) !== void 0) wanted2.push(each);
      }
      return wanted2.length === 0 ? void 0 : marked(source, wanted2, WRITTEN_MARK);
    }
  };
  return { step, bare: bare2 };
}

// node-default-export.ts
import { existsSync as existsSync5, readFileSync as readFileSync11 } from "node:fs";
import { builtinModules as builtinModules6, createRequire as createRequire7 } from "node:module";
import { dirname as dirname12, join as join9 } from "node:path";
var NAMESPACE2 = "orivon-node-default";
var MARK2 = "orivon-node-default";
var REAL = "./orivon-default-real";
var BUILTINS5 = new Set(builtinModules6);
function manifestAbove(file) {
  for (let dir = dirname12(file); ; dir = dirname12(dir)) {
    const manifest = join9(dir, "package.json");
    if (existsSync5(manifest)) return JSON.parse(readFileSync11(manifest, "utf8"));
    if (dirname12(dir) === dir) return void 0;
  }
}
function hasNodeCondition(file) {
  for (let dir = dirname12(file); ; dir = dirname12(dir)) {
    const manifest = join9(dir, "package.json");
    if (existsSync5(manifest)) {
      const { exports } = JSON.parse(readFileSync11(manifest, "utf8"));
      if (exports !== void 0) return JSON.stringify(exports).includes('"node"');
    }
    if (dirname12(dir) === dir || /[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+$/.test(dir)) return false;
  }
}
function isEsm3(file) {
  return file.endsWith(".mjs") || file.endsWith(".js") && manifestAbove(file)?.type === "module";
}
function isEsmWithoutDefault(file) {
  const mask = maskSource(readFileSync11(file, "utf8"));
  return /^\s*export\b/m.test(mask) && !/\bexport\s+default\b|\bas\s+default\b|\bexport\s*\{[^}]*\bdefault\b(?!\s+as\b)/.test(mask);
}
function commonjsInNode(specifier, importer) {
  try {
    const file = createRequire7(importer).resolve(specifier);
    return /\.c?js$/.test(file) && !isEsm3(file);
  } catch {
    return false;
  }
}
function isOwnQuestion(pluginData) {
  return typeof pluginData === "string" && pluginData.startsWith("orivon-");
}
function registerNodeDefaultExport(build, mayReach = () => true) {
  const bare2 = async (args) => {
    if (/^[./]/.test(args.path) || args.kind !== "import-statement" && args.kind !== "dynamic-import" || isOwnQuestion(args.pluginData) || args.importer === "" || args.path.startsWith("node:") || BUILTINS5.has(args.path)) return void 0;
    if (!mayReach(args.path, args.importer, args.resolveDir, (file) => /\.m?js$/.test(file) && hasNodeCondition(file))) return void 0;
    const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK2 });
    if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== "file" || !/\.m?js$/.test(resolved.path)) return void 0;
    if (!hasNodeCondition(resolved.path) || !isEsmWithoutDefault(resolved.path) || !commonjsInNode(args.path, args.importer)) return void 0;
    const named3 = placeName(rootOf(build, void 0), resolved.path);
    return { path: `${named3}?default.mjs`, namespace: NAMESPACE2, pluginData: resolved.path, sideEffects: resolved.sideEffects };
  };
  build.onResolve({ filter: /^\.\/orivon-default-real$/, namespace: NAMESPACE2 }, (args) => ({ path: args.pluginData, namespace: "file" }));
  build.onLoad({ filter: /.*/, namespace: NAMESPACE2 }, (args) => {
    const file = args.pluginData;
    const real = JSON.stringify(REAL);
    return { contents: `import * as namespace from ${real}
export * from ${real}
export default namespace
`, loader: "js", resolveDir: dirname12(file), pluginData: file };
  });
  return bare2;
}

// precompiled.ts
import { createHash as createHash3 } from "node:crypto";
import { readFileSync as readFileSync12 } from "node:fs";
import { join as join10, relative as relative5, sep as sep2 } from "node:path";
var COMPILED_FOLDER = "plugin";
var COMPILED_TABLE = "sources.json";
var COMPILED_SUFFIX = ".compiled";
var sourceHash = (source) => createHash3("sha256").update(source).digest("base64");
function compiledAhead(sources, dist) {
  let table;
  const read3 = (path) => {
    try {
      return readFileSync12(path, "utf8");
    } catch {
      return void 0;
    }
  };
  return (path, source) => {
    table ??= JSON.parse(read3(join10(dist, COMPILED_FOLDER, COMPILED_TABLE)) ?? "{}");
    const name = relative5(sources, path).split(sep2).join("/");
    if (!Object.hasOwn(table, name) || table[name] !== sourceHash(source)) return void 0;
    return read3(join10(dist, COMPILED_FOLDER, `${name}${COMPILED_SUFFIX}`));
  };
}

// sync-agent.ts
import { copyFileSync, existsSync as existsSync6, mkdirSync, readFileSync as readFileSync13, realpathSync as realpathSync8, statSync as statSync6 } from "node:fs";
import { builtinModules as builtinModules7 } from "node:module";
import { dirname as dirname13, extname as extname4, join as join11, resolve as resolve10, sep as sep3 } from "node:path";
import { fileURLToPath as fileURLToPath4 } from "node:url";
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
var LOOK_NAMES = ["statSync", "lstatSync", "existsSync", "accessSync", "readdirSync", "opendirSync"];
var ALWAYS_PACKAGES = ["better-sqlite3"];
var DATABASE = new RegExp(`\\bDatabaseSync\\b|['"](?:${ALWAYS_PACKAGES.join("|")})['"]`);
var ALWAYS = new RegExp(`\\b(?:${SYNC_NAMES.always.join("|")})\\b|['"](?:${ALWAYS_PACKAGES.join("|")})['"]`);
var CHILD = /\b(?:spawnSync|execSync|execFileSync)\b/;
var LARGE = new RegExp(`\\b(?:${SYNC_NAMES.large.join("|")})\\b`);
var LOOKS = new RegExp(`\\b(?:${LOOK_NAMES.join("|")})\\b`);
var WAITS = /\bAtomics\s*\.\s*wait\b/;
var THREADS = /* @__PURE__ */ new Set(["worker_threads", "node:worker_threads"]);
var SHIM_DIR = fileURLToPath4(new URL("../", import.meta.url));
var AGENT_NAME = "orivon-shim-sync-agent.js";
var RUN_NAME = "orivon-shim-sync-run.js";
var RUN_ENTRY = join11(SHIM_DIR, "child-process", "sync-run.ts");
var SCRIPT2 = /\.(?:[cm]?[jt]s|[jt]sx)$/;
var BUILTINS6 = new Set(builtinModules7);
var LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var ENTRY_SUFFIX = "?orivon-sync";
var HELD = "orivon-shim-held:";
var BEGIN = "orivon-shim-sync-begin:";
var BEGIN_NAMESPACE = "orivon-shim-sync-begin";
var MODULES = {
  "orivon-node-shim/sync-slot": join11("fs", "sync-agent.ts"),
  "orivon-node-shim/spare-slot": join11("worker", "spare-slot.ts"),
  "orivon-node-shim/sync-hold": join11("fs", "sync-hold.ts"),
  "orivon-node-shim/sync-looks": join11("fs", "sync-looks.ts"),
  "orivon-node-shim/sqlite-held": join11("sqlite", "held.ts"),
  "orivon-node-shim/sqlite-held-esm": join11("sqlite", "held-esm.ts")
};
function entryFile(build, path) {
  const base = resolve10(build.initialOptions.absWorkingDir ?? process.cwd(), path);
  const extensions = build.initialOptions.resolveExtensions ?? [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts"];
  const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join11(base, `index${ext}`))].find((candidate) => existsSync6(candidate) && statSync6(candidate).isFile());
  return found === void 0 ? void 0 : realpathSync8(found);
}
var IMPORTS = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'])((?:(?!\1)[^\n\\])+)\1/g;
async function readSource(build, file) {
  let source;
  try {
    source = readFileSync13(file, "utf8");
  } catch {
    return NOTHING;
  }
  const loader = build.initialOptions.loader?.[extname4(file)] ?? LOADERS[extname4(file)] ?? "js";
  if (loader === "js" && ![ALWAYS, LARGE, WAITS, LOOKS, DATABASE, CHILD].some((name) => name.test(source))) {
    const code2 = maskSource(source);
    const imports = literalSpecifiers(source).map(({ text, kind }) => [text, kind === "require-call" ? "require-call" : "import-statement"]);
    return { child: false, need: void 0, waits: false, database: false, looks: false, imports, ...exportsOf(code2) };
  }
  let code = source;
  try {
    code = (await build.esbuild.transform(source, { loader, minifyWhitespace: true, legalComments: "none", logLevel: "silent" })).code;
  } catch {
  }
  return sourceOf(code);
}
var NOTHING = { child: false, need: void 0, waits: false, database: false, looks: false, imports: [], exportsAnything: false, exportsDefault: false };
function sourceOf(code) {
  const imports = [...code.matchAll(IMPORTS)].map((match) => [match[2], match[0].startsWith("require") ? "require-call" : "import-statement"]);
  return { child: CHILD.test(code), need: ALWAYS.test(code) ? "always" : LARGE.test(code) ? "large" : void 0, waits: WAITS.test(code), database: DATABASE.test(code), looks: LOOKS.test(code), imports, ...exportsOf(maskSource(code)) };
}
function exportsOf(mask) {
  return { exportsAnything: /\bexports?\b/.test(mask), exportsDefault: /\bexport\s*default\b|\bas default\b/.test(mask) };
}
async function needOfEntry(build, entry, isShimTree2, sources, apart) {
  return await needOf(entry, (file) => {
    let source = sources.get(file);
    if (source === void 0) sources.set(file, source = readSource(build, file));
    return source;
  }, async (specifier, file, kind) => {
    const found = await build.resolve(specifier, { kind, resolveDir: dirname13(file), importer: file, namespace: "file" });
    const path = found.path;
    return found.errors.length > 0 || found.external || found.namespace !== "file" || !existsSync6(path) || isShimTree2(path) || apart(path) ? void 0 : path;
  });
}
async function needOf(entry, read3, follow) {
  const seen = /* @__PURE__ */ new Set([entry]);
  let need;
  let runsChild = false;
  let waits = false;
  let threads = false;
  let looks = false;
  let database = false;
  let level = [entry];
  while (level.length > 0 && !(need === "always" && waits && threads && database && runsChild)) {
    const next = [];
    await Promise.all(level.map(async (file) => {
      const source = await read3(file);
      runsChild ||= source.child;
      if (source.need === "always" || need === void 0) need = source.need ?? need;
      waits ||= source.waits;
      looks ||= source.looks;
      threads ||= source.imports.some(([specifier]) => THREADS.has(specifier));
      database ||= source.database;
      await Promise.all(source.imports.map(async ([specifier, kind]) => {
        if (specifier.startsWith("node:") || BUILTINS6.has(specifier)) return;
        const path = await follow(specifier, file, kind);
        if (path === void 0 || seen.has(path) || !SCRIPT2.test(path)) return;
        seen.add(path);
        next.push(path);
      }));
    }));
    level = next;
  }
  const spare = waits && threads;
  if (need === void 0 && !spare && !looks) return void 0;
  const { exportsAnything, exportsDefault } = await read3(entry);
  return { need, spare, database, looks: need === void 0 && looks, runsChild, exportsAnything, exportsDefault };
}
async function needsOf(entry, follow, given) {
  const found = await needOf(entry, async (file) => {
    let text = given(file);
    try {
      text ??= readFileSync13(file, "utf8");
    } catch {
      return NOTHING;
    }
    return sourceOf(maskSource(text, true));
  }, follow);
  return found === void 0 ? void 0 : { need: found.need ?? "none", spare: found.spare, database: found.database, looks: found.looks, runsChild: found.runsChild };
}
var slotsOf = (entry) => [...entry.need === void 0 ? [] : ["orivon-node-shim/sync-slot"], ...entry.spare ? ["orivon-node-shim/spare-slot"] : []];
function heldEntry(file, entry, format, shared) {
  const held = JSON.stringify(HELD + file);
  const slots = shared ? [] : slotsOf(entry);
  const look = entry.looks ? "orivon-node-shim/sync-looks" : void 0;
  if (entry.need === void 0 && !entry.spare) {
    return format === "esm" ? [`import ${JSON.stringify(look)}`, `import ${held}`, `export * from ${held}`, ...entry.exportsDefault ? [`export { default } from ${held}`] : [], ""].join("\n") : [`require(${JSON.stringify(look)})`, `module.exports = require(${held})`, ""].join("\n");
  }
  if (format === "esm") {
    return [
      ...look === void 0 ? [] : [`import ${JSON.stringify(look)}`],
      `import { end } from ${JSON.stringify(BEGIN + (entry.need ?? "none") + (entry.spare ? "+spare" : ""))}`,
      ...entry.database ? ["import 'orivon-node-shim/sqlite-held-esm'"] : [],
      `import ${held}`,
      `export * from ${held}`,
      ...entry.exportsDefault ? [`export { default } from ${held}`] : [],
      "end()",
      ""
    ].join("\n");
  }
  const engine = entry.database ? ", function () { return require('orivon-node-shim/sqlite-held').engine() }" : "";
  return [
    ...look === void 0 ? [] : [`require(${JSON.stringify(look)})`],
    ...slots.map((slot) => `require(${JSON.stringify(slot)})`),
    // A Worker has no `module`: only a program that exports something passes it on.
    `${entry.exportsAnything ? "module.exports = " : ""}require('orivon-node-shim/sync-hold').hold(function () { return require(${held}) }, ${JSON.stringify(entry.need ?? "none")}, ${String(entry.spare)}${engine})`,
    ""
  ].join("\n");
}
function listed(outDir, name) {
  for (const dir of [outDir, dirname13(outDir), dirname13(dirname13(outDir))]) {
    const manifest = join11(dir, ".well-known", "orivon.json");
    if (!existsSync6(manifest)) continue;
    try {
      const { assets } = JSON.parse(readFileSync13(manifest, "utf8"));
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
  const given = build.initialOptions.entryPoints ?? [];
  const written = [
    ...Array.isArray(given) ? given.map((each) => typeof each === "string" ? each : each.in) : Object.values(given),
    ...build.initialOptions.inject ?? []
  ];
  const files = written.flatMap((path) => entryFile(build, path) ?? []);
  if (files.length === 0) return;
  const asked = exactly(written.map((path) => path.replace(/^\.[\\/]/, "")));
  build.onResolve({ filter: new RegExp(`^(?:\\.[\\\\/])?${asked.source.slice(1)}`) }, async (args) => {
    if (args.kind !== "entry-point") return void 0;
    const file = entryFile(build, args.path);
    if (file === void 0 || !SCRIPT2.test(file) || file.startsWith(`${SHIM_DIR}${sep3}`) || options.isShimTree(file)) return void 0;
    const entry = await needOfEntry(build, file, options.isShimTree, sources, options.apart);
    if (entry === void 0) return void 0;
    held.set(file, entry);
    return { path: file, suffix: ENTRY_SUFFIX };
  });
  build.onResolve({ filter: new RegExp(`^${HELD}`) }, (args) => ({ path: args.path.slice(HELD.length), sideEffects: true }));
  build.onResolve({ filter: new RegExp(`^${BEGIN}`) }, (args) => ({ path: args.path.slice(BEGIN.length), namespace: BEGIN_NAMESPACE }));
  build.onResolve({ filter: /^orivon-node-shim\/(?:sync-(?:slot|hold|looks)|spare-slot|sqlite-held(?:-esm)?)$/ }, (args) => ({ path: join11(SHIM_DIR, MODULES[args.path]), sideEffects: true }));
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
  build.onLoad({ filter: exactly(files), namespace: "file" }, (args) => {
    const entry = args.suffix === ENTRY_SUFFIX ? held.get(args.path) : void 0;
    if (entry === void 0) return void 0;
    const format = build.initialOptions.format ?? (build.initialOptions.platform === "node" ? "cjs" : "iife");
    return { contents: heldEntry(args.path, entry, format, options.shared), loader: "js", resolveDir: dirname13(args.path), watchFiles: [args.path] };
  });
  if (options.child) return;
  build.onEnd(async (result) => {
    if (![...held.values()].some((entry) => entry.need !== void 0)) return;
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions;
    const target = outdir ?? (outfile === void 0 ? void 0 : dirname13(outfile));
    if (target === void 0) return;
    const outDir = resolve10(absWorkingDir ?? process.cwd(), target);
    const runs = [...held.values()].some((entry) => entry.runsChild);
    if (write !== false) {
      mkdirSync(outDir, { recursive: true });
      copyFileSync(join11(SHIM_DIR, "fs", "sync-agent-worker.js"), join11(outDir, AGENT_NAME));
      if (runs && result.errors.length === 0) {
        await build.esbuild.build({
          entryPoints: [RUN_ENTRY],
          outfile: join11(outDir, RUN_NAME),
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
      const unlisted = !listed(outDir, name);
      if (!unlisted && write !== false) continue;
      const add = `add "${name}" to "assets" in the app's .well-known/orivon.json`;
      const todo = write !== false ? `${add}, and serve it beside the bundle` : `this build wrote nothing, so place the file at ${join11(outDir, name)}${unlisted ? ` and ${add}` : ""}`;
      result.warnings.push({
        id: "orivon-shim-sync-agent",
        pluginName: "orivon-shim",
        location: null,
        notes: [],
        detail: void 0,
        text: `This program makes synchronous calls that need ${name}: ${todo}.`
      });
    }
  });
}

// other-builds.ts
import { existsSync as existsSync7 } from "node:fs";
import { createRequire as createRequire8 } from "node:module";
import { dirname as dirname14, join as join12, posix as posix3 } from "node:path";
var RUNNER_NAME = "orivon-node.js";
var NAMED = /__dirname|__filename|import\.meta\.(?:url|dirname|filename)/;
var STARTS = /worker|thread|child_process|\bfork\s*\(|\b(?:spawn|execFile)(?:Sync)?\s*\(/i;
function helperFiles(packageRoot, project) {
  const shim = join12(packageRoot, "src", "shim");
  let run = join12(packageRoot, "dist", RUN_NAME);
  if (!existsSync7(run)) {
    try {
      run = join12(dirname14(createRequire8(join12(project, "package.json")).resolve("orivon-shim/aliases")), RUN_NAME);
    } catch {
    }
  }
  return [
    { name: AGENT_NAME, path: join12(shim, "fs", "sync-agent-worker.js") },
    { name: RUNNER_NAME, path: join12(shim, "child-process", "node-runner.js") },
    ...existsSync7(run) ? [{ name: RUN_NAME, path: run }] : []
  ];
}
function binds(mask, name) {
  return new RegExp(`(?:\\b(?:var|let|const|import)\\s|,)[\\s{]*${name}\\s*(?:=(?!=)|[,;}]|$)|\\([^()]*\\b${name}\\b[^()]*\\)\\s*(?:=>|\\{)`, "m").test(mask);
}
function named2(source, place, virtualRoot2) {
  if (!NAMED.test(source)) return source;
  const mask = maskSource(source);
  const filename = `${virtualRoot2}/${place}`;
  const folder = posix3.dirname(filename);
  const edits = [
    ...fileUrlReads(source, mask).map((at) => ({ at, length: "import.meta.url".length, text: `file://${encodeURI(filename)}` })),
    ...[...mask.matchAll(/(?<![\w$.])import\.meta\.(dirname|filename)(?![\w$])/g)].map((match) => ({ at: match.index, length: match[0].length, text: match[1] === "dirname" ? folder : filename }))
  ].sort((a, b) => b.at - a.at);
  let code = source;
  for (const { at, length, text } of edits) code = `${code.slice(0, at)}(${JSON.stringify(text)})${code.slice(at + length)}`;
  const free = ["__dirname", "__filename"].filter((name) => new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(mask) && !binds(mask, name));
  return free.length === 0 ? code : afterPrologue(code, `var ${free.map((name) => `${name} = ${JSON.stringify(name === "__dirname" ? folder : filename)}`).join(", ")};`);
}
function withEnvironment(source) {
  if (!source.includes("process.env")) return source;
  const mask = maskSource(source);
  if (binds(mask, "process")) return source;
  let code = source;
  for (const { index, 0: text } of [...mask.matchAll(/(?<![\w$.])process\.env(?![\w$])(?!\s*\.\s*NODE_ENV\b)(?!\s*=(?!=))/g)].reverse()) code = `${code.slice(0, index)}(Reflect.get(globalThis,"process")?.env??{})${code.slice(index + text.length)}`;
  return code;
}
function adapted(source, file, root, virtualRoot2, address) {
  const code = named2(source, placeName(root, file), virtualRoot2);
  if (!STARTS.test(source)) return code === source ? void 0 : code;
  const servedPath = (path) => `${virtualRoot2}/${placeName(root, path)}`;
  const entries = /* @__PURE__ */ new Map();
  const found = forkTargets(code, file, root, virtualRoot2).filter(({ path, guessed }) => {
    const real = fileAt(path);
    if (real === void 0 || !/\.[cm]?[jt]sx?$/.test(real) || guessed === true && /[\\/]node_modules[\\/]/.test(real)) return false;
    const served = [.../* @__PURE__ */ new Set([servedPath(path), servedPath(real)])];
    const at = address({ file: real, output: outputName(path, root), served });
    if (at !== void 0) for (const name of served) entries.set(name, at);
    return true;
  });
  const text = withServed(code, found, servedPath);
  const table = [...entries].map(([name, at]) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${JSON.stringify(name)},${at});`).join("");
  return table === "" && text === source ? void 0 : afterPrologue(text, table);
}

// napi-runtime.ts
import { existsSync as existsSync8, readdirSync as readdirSync2, readFileSync as readFileSync14, realpathSync as realpathSync9 } from "node:fs";
import { dirname as dirname15, join as join13 } from "node:path";
var RUNTIME2 = /[\\/]node_modules[\\/]@emnapi[\\/]runtime[\\/]/;
var NODE_QUESTION = /\b(const|var|let) ENVIRONMENT_IS_NODE = typeof process\b[^;]*;/g;
var OF_EMNAPI = /emnapi/;
var COPY_OF_RUNTIME = /\bemnapi_create_memory_view\b/;
var ASKS_BUFFER = /\btypeof Buffer\b/;
var ES_MODULE = /^\s*(?:export\b|import\s*['"{*]|import\s+[\w$])/m;
var SCRIPT3 = /\.[cm]?js$/;
var OF_A_PACKAGE = /[\\/]node_modules[\\/]/;
function napiRuntimeFile(file) {
  return SCRIPT3.test(file) && OF_A_PACKAGE.test(file);
}
function napiRuntimeSource(source, file) {
  if (!napiRuntimeFile(file) || !OF_EMNAPI.test(source)) return void 0;
  let changed = source.replace(NODE_QUESTION, (whole, kind) => `${kind} ENVIRONMENT_IS_NODE = false;${"\n".repeat(whole.split("\n").length - 1)}`);
  if (ASKS_BUFFER.test(changed) && (RUNTIME2.test(file) || COPY_OF_RUNTIME.test(changed))) {
    changed = afterPrologue(changed, ES_MODULE.test(changed) ? 'import { Buffer } from "buffer";' : 'var Buffer = require("buffer").Buffer;');
  }
  return changed === source ? void 0 : changed;
}
var NAPI_SHARED = /^@emnapi\/(?:core|runtime)(?:\/|$)/;
function inHalf(file) {
  const [holder, scope, name] = file.split(/[\\/]/).slice(-4);
  return name !== void 0 && name.includes("-wasm32-wasi") && (scope === "node_modules" || scope?.startsWith("@") === true && holder === "node_modules");
}
function napiResolveFrom(request, importer) {
  if (!NAPI_SHARED.test(request) || !inHalf(importer)) return void 0;
  for (let folder = dirname15(importer); ; folder = dirname15(folder)) {
    const found = join13(folder, "node_modules", "@napi-rs", "wasm-runtime");
    if (existsSync8(join13(found, "package.json"))) return realpathSync9(found);
    if (dirname15(folder) === folder) return void 0;
  }
}
var NAPI_PACKAGE_NAME = /^(?:@[^\/.][^\/]*\/)?[^\/.@:][^\/:]*$/;
function installedFrom(name, from) {
  for (let folder = from; ; folder = dirname15(folder)) {
    const found = join13(folder, "node_modules", name);
    if (existsSync8(join13(found, "package.json"))) return realpathSync9(found);
    if (dirname15(folder) === folder) return void 0;
  }
}
var halves = /* @__PURE__ */ new Map();
function napiHalfFor(request, folder) {
  if (!NAPI_PACKAGE_NAME.test(request)) return void 0;
  const key = `${folder}\0${request}`;
  let found = halves.get(key);
  if (found === void 0) {
    found = null;
    const dir = installedFrom(request, folder);
    if (dir !== void 0) {
      const { napi, browser, exports } = JSON.parse(readFileSync14(join13(dir, "package.json"), "utf8"));
      if (typeof napi === "object" && napi !== null && browser === void 0 && exports === void 0) {
        const name = `${napi.packageName ?? request}-wasm32-wasi`;
        if (installedFrom(name, dir) !== void 0) found = { name, from: dir };
      }
    }
    halves.set(key, found);
  }
  return found ?? void 0;
}
var HALF_NAME = /-wasm32-wasi$/;
function napiParents(folder) {
  const found = /* @__PURE__ */ new Set();
  const listed2 = (dir) => {
    try {
      return readdirSync2(dir);
    } catch {
      return [];
    }
  };
  for (let from = folder; ; from = dirname15(from)) {
    const modules = join13(from, "node_modules");
    for (const entry of listed2(modules)) {
      for (const name of entry.startsWith("@") ? listed2(join13(modules, entry)).map((one) => `${entry}/${one}`) : [entry]) {
        if (HALF_NAME.test(name)) found.add(name.replace(HALF_NAME, ""));
      }
    }
    if (dirname15(from) === from) return [...found];
  }
}

// worker-runtime-file.ts
import { mkdirSync as mkdirSync2, readFileSync as readFileSync15, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname16, join as join14, posix as posix4, resolve as resolve11 } from "node:path";
import { fileURLToPath as fileURLToPath5 } from "node:url";
import { inflateRawSync } from "node:zlib";
var WORKER_FILES = [
  { name: "orivon-shim-worker.js", from: ["runtime.generated.json"] },
  { name: "orivon-shim-worker-wasix.js", from: ["runtime-wasix.generated.json"] },
  // The window part before the kernel's script, for a program started with sockets, input devices or files fetched when opened.
  { name: "orivon-shim-worker-wasix-window.js", from: ["runtime-wasix-window.generated.json", "runtime-wasix.generated.json"] }
];
var HERE = fileURLToPath5(new URL(".", import.meta.url));
var WORKER_DIR = fileURLToPath5(new URL("../worker/", import.meta.url));
var LAUNCH_FILE = join14(WORKER_DIR, "launch-file.ts");
var LAUNCHERS = ["launch.js", "launch-wasix.js"].map((name) => join14(WORKER_DIR, name));
var NAMES3 = "orivon-shim-worker-files";
function registerWorkerRuntimeFile(build, from, used) {
  const esm = (build.initialOptions.format ?? (build.initialOptions.platform === "node" ? "cjs" : "iife")) === "esm";
  build.initialOptions.inject = [...build.initialOptions.inject ?? [], join14(HERE, esm ? "bundle-url-module.ts" : "bundle-url-classic.ts")];
  build.onResolve({ filter: /(^|\/)(worker\/)?launch(-wasix)?\.js$/ }, (args) => LAUNCHERS.includes(resolve11(args.resolveDir, args.path)) ? { path: LAUNCH_FILE } : void 0);
  build.onResolve({ filter: new RegExp(`^${NAMES3}$`) }, () => ({ path: NAMES3, namespace: NAMES3 }));
  build.onLoad({ filter: /.*/, namespace: NAMES3 }, () => {
    used.found = true;
    const address = (name) => {
      const path = posix4.relative(posix4.dirname(from === "" ? "bundle" : from), name);
      return JSON.stringify(path.startsWith(".") ? path : `./${path}`);
    };
    const [full, wasix, windowed] = WORKER_FILES;
    return { contents: `export const RUNTIME_FILE = ${address(full.name)}
export const WASIX_RUNTIME_FILE = ${address(wasix.name)}
export const WASIX_WINDOW_RUNTIME_FILE = ${address(windowed.name)}
`, loader: "js" };
  });
  if (from !== "") return;
  build.onEnd((result) => {
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions;
    const target = outdir ?? (outfile === void 0 ? void 0 : dirname16(outfile));
    if (!used.found || target === void 0 || result.errors.length > 0) return;
    const root = absWorkingDir ?? process.cwd();
    const folders = new Set(Object.entries(result.metafile?.outputs ?? {}).filter(([, output]) => Object.keys(output.inputs).some((input) => resolve11(root, input) === LAUNCH_FILE)).map(([path]) => dirname16(resolve11(root, path))));
    if (folders.size === 0) folders.add(resolve11(root, target));
    for (const folder of folders) {
      for (const { name, from: source } of WORKER_FILES) {
        const path = join14(folder, name);
        if (write !== false) {
          mkdirSync2(folder, { recursive: true });
          writeFileSync2(path, Buffer.concat(source.map((file) => {
            const { packed } = JSON.parse(readFileSync15(join14(WORKER_DIR, file), "utf8"));
            return inflateRawSync(Buffer.from(packed, "base64"));
          })));
        }
        const unlisted = !listed(folder, name);
        if (!unlisted && write !== false) continue;
        const add = `add "${name}" to "assets" in the app's .well-known/orivon.json`;
        const todo = write !== false ? `${add}, and serve it beside the bundle` : `this build wrote nothing, so place the file at ${path}${unlisted ? ` and ${add}` : ""}`;
        result.warnings.push({ id: "orivon-shim-worker-runtime", pluginName: "orivon-shim", location: null, notes: [], detail: void 0, text: `This program may start a child, whose Worker loads ${name}: ${todo}.` });
      }
    }
  });
}

// page-scripts.ts
var TEXT_ONLY = /* @__PURE__ */ new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);
var blank = (char) => char === " " || char === "\n" || char === "	" || char === "\r" || char === "\f";
function commentEnd(html, at) {
  const empty = /^<!---?>/.exec(html.slice(at, at + 6));
  if (empty !== null) return at + empty[0].length;
  const close = /--!?>/g;
  close.lastIndex = at + 4;
  return close.exec(html) === null ? html.length : close.lastIndex;
}
function attributesAt(html, from) {
  const attributes = /* @__PURE__ */ new Map();
  let at = from;
  while (at < html.length && html[at] !== ">") {
    if (blank(html[at]) || html[at] === "/") {
      at++;
      continue;
    }
    const start = at++;
    while (at < html.length && !blank(html[at]) && !"/>=".includes(html[at])) at++;
    const name = html.slice(start, at).toLowerCase();
    let value = "";
    let next = at;
    while (blank(html[next])) next++;
    if (html[next] === "=") {
      next++;
      while (blank(html[next])) next++;
      const quote = html[next];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, next + 1);
        at = close === -1 ? html.length : close + 1;
        value = html.slice(next + 1, close === -1 ? html.length : close);
      } else {
        at = next;
        while (at < html.length && !blank(html[at]) && html[at] !== ">") at++;
        value = html.slice(next, at);
      }
    } else at = next;
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return { attributes, end: at + 1 };
}
var isTag = (html, at, name) => html.slice(at, at + name.length).toLowerCase() === name && (blank(html[at + name.length]) || html[at + name.length] === "/" || html[at + name.length] === ">");
function scriptEnd(html, from) {
  let commented = false;
  let nested = false;
  let tag = html.indexOf("<", from);
  let arrow = html.indexOf("-->", from);
  while (tag !== -1) {
    if (arrow !== -1 && arrow < tag) {
      commented = nested = false;
      arrow = html.indexOf("-->", arrow + 3);
      continue;
    }
    if (html.startsWith("!--", tag + 1)) {
      commented = true;
      if (arrow !== -1 && arrow < tag + 2) arrow = html.indexOf("-->", tag + 2);
    } else if (isTag(html, tag + 1, "script")) nested = commented;
    else if (isTag(html, tag + 1, "/script")) {
      if (!nested) return tag;
      nested = false;
    }
    tag = html.indexOf("<", tag + 1);
  }
  return html.length;
}
function textEnd(html, from, name) {
  if (name === "script") return scriptEnd(html, from);
  for (let tag = html.indexOf("</", from); tag !== -1; tag = html.indexOf("</", tag + 2)) if (isTag(html, tag + 2, name)) return tag;
  return html.length;
}
function pageScripts(html, built) {
  const scripts = /* @__PURE__ */ new Map();
  let index = -1;
  let at = html.indexOf("<");
  while (at !== -1) {
    if (html.startsWith("<!--", at)) {
      at = html.indexOf("<", commentEnd(html, at));
      continue;
    }
    const tag = /^<(\/?)([a-z][^\s/>]*)/i.exec(html.slice(at, at + 64));
    if (tag === null) {
      const close = /^<(?:[!?]|\/.)/.test(html.slice(at, at + 3)) ? html.indexOf(">", at) : at;
      at = close === -1 ? -1 : html.indexOf("<", close + 1);
      continue;
    }
    const name = tag[2].toLowerCase();
    const { attributes, end } = attributesAt(html, at + tag[0].length);
    if (end > html.length) break;
    at = end;
    if (tag[1] === "") {
      const text = TEXT_ONLY.has(name) ? html.slice(end, at = textEnd(html, end, name)) : "";
      const own = name === "script" && attributes.get("type") === "module" && !attributes.has("vite-ignore") && (built || !attributes.has("src") && text !== "");
      if (own) scripts.set(++index, text);
      if (/url\(|image-set\(/.test(attributes.get("style") ?? "")) index++;
      if (built && name === "style" && text !== "") index++;
    }
    at = html.indexOf("<", at);
  }
  return scripts;
}

// packaged-programs.ts
import { existsSync as existsSync9, readdirSync as readdirSync3 } from "node:fs";
import { join as join15 } from "node:path";
import { fileURLToPath as fileURLToPath6 } from "node:url";
var PROGRAMS_FOLDER = "orivon-programs";
var SOURCE = fileURLToPath6(new URL("../wasix/programs/", import.meta.url));
var servedName = (file) => file.replace(/\.gz$/, ".gzip");
function listPackaged() {
  if (!existsSync9(SOURCE)) return [];
  return readdirSync3(SOURCE).filter((file) => file.endsWith(".gz") || file.startsWith("LICENSE.")).map((file) => ({ name: `${PROGRAMS_FOLDER}/${servedName(file)}`, path: join15(SOURCE, file) }));
}
var holdsChildProcess = (file) => /[\\/](?:dist[\\/](?:node|cjs)[\\/](?:child_process|programs)\.[cm]?js|shim[\\/]child-process[\\/](?:spawn|page-program)\.ts)$/.test(file);

// replace.ts
import { existsSync as existsSync10, readFileSync as readFileSync16, realpathSync as realpathSync10, statSync as statSync7 } from "node:fs";
import { dirname as dirname17, join as join16, relative as relative6, resolve as resolve12, sep as sep4 } from "node:path";
var PACKAGE_NAME = /^(?:@[^./\\:]+[^/\\:]*\/)?[^./\\@:][^\\:]*$/;
var rootOf2 = (name) => name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/");
function installedVersion(name, folder) {
  for (let dir = folder; ; dir = dirname17(dir)) {
    const manifest = join16(dir, "node_modules", name, "package.json");
    if (existsSync10(manifest)) return JSON.parse(readFileSync16(manifest, "utf8")).version;
    if (dirname17(dir) === dir) return void 0;
  }
}
function replacedPackages(replace, host) {
  const rows = /* @__PURE__ */ new Map();
  const taken = /* @__PURE__ */ new Map();
  const app = host.packageOf(join16(host.workingDir, "package.json"))?.dir;
  const wrapperOf = (file) => {
    const owner = host.packageOf(file);
    const path = relative6(owner?.dir ?? realpathSync10(host.workingDir), file).split(sep4).join("/");
    const name = (owner === void 0 ? path : `${owner.name}/${path}`).replace(/\.m([jt]s)$/, ".$1");
    let free = name;
    for (let count = 2; taken.has(free) && taken.get(free) !== file; count++) free = `${name}~${count}`;
    taken.set(free, file);
    return free;
  };
  for (const name of Object.keys(replace ?? {}).sort()) {
    const given = replace[name];
    const { file, since } = typeof given === "string" ? { file: given, since: void 0 } : given;
    if (host.reserved(name)) throw new Error(`replace: '${name}' is answered by the Orivon shim itself and cannot be replaced`);
    if (!PACKAGE_NAME.test(name)) throw new Error(`replace: '${name}' is not the name of an npm package`);
    if (since !== void 0 && !Number.isInteger(since)) throw new Error(`replace: '${name}': since must be a major version, a whole number`);
    const path = resolve12(host.workingDir, file);
    if (!existsSync10(path) || !statSync7(path).isFile()) throw new Error(`replace: '${name}': no file ${file}`);
    const real = realpathSync10(path);
    rows.set(name, { file: real, since, wrapper: wrapperOf(real) });
  }
  const files = new Map([...rows.values()].map((row) => [row.file, row.wrapper]));
  const own = (file, importer) => {
    if (importer === file) return true;
    const owner = host.packageOf(file)?.dir;
    return owner !== void 0 && owner !== app && host.packageOf(importer)?.dir === owner;
  };
  return {
    names: [...rows.keys()],
    answer: (name, resolveDir, importer) => {
      const row = rows.get(name);
      if (row === void 0 || host.shimTree(importer) || own(row.file, importer)) return void 0;
      if (row.since !== void 0 && !(Number.parseInt(installedVersion(rootOf2(name), resolveDir) ?? "", 10) >= row.since)) return void 0;
      return row.file;
    },
    holds: (file) => files.has(file),
    nameOf: (file) => files.get(file)
  };
}

// apart.ts
import { existsSync as existsSync11, realpathSync as realpathSync11, statSync as statSync8 } from "node:fs";
import { resolve as resolve13 } from "node:path";
var realPath2 = (file) => {
  try {
    return realpathSync11(file);
  } catch {
    return file;
  }
};
function apartFiles(apart, workingDir) {
  const files = new Set((apart ?? []).map((given) => {
    const path = resolve13(workingDir, given);
    if (!existsSync11(path) || !statSync8(path).isFile()) throw new Error(`apart: no file ${given}`);
    return realpathSync11(path);
  }));
  return files.size === 0 ? () => false : (file) => files.has(realPath2(file));
}

// esbuild-plugin.ts
var HERE2 = fileURLToPath7(new URL(".", import.meta.url));
var SHIM_DIR2 = fileURLToPath7(new URL("../", import.meta.url));
var SHIM_ELECTRON_DIR = fileURLToPath7(new URL("../../shim-electron/", import.meta.url));
var PACKAGE_ROOT2 = fileURLToPath7(new URL("../../../", import.meta.url));
var TABLE = JSON.parse(readFileSync17(`${HERE2}alias-table.generated.json`, "utf8"));
function napiRuntimeFile2(file) {
  return napiRuntimeFile(file);
}
function napiRuntimeSource2(source, file) {
  return napiRuntimeSource(source, file);
}
function napiResolveFrom2(request, importer) {
  return napiResolveFrom(request, importer);
}
function napiHalfFor2(request, folder) {
  return napiHalfFor(request, folder);
}
var virtualRoot = TABLE.virtualRoot;
var shimTsconfigRaw = {
  compilerOptions: { strict: true, target: "ES2023", verbatimModuleSyntax: true }
};
var NOTICE = "/*! orivon-shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */";
var OWN_LEGAL_COMMENT = /^\s*(?:\/\*!|\/\/!)|@license\b|@preserve\b/m;
function withNotice(contents) {
  return OWN_LEGAL_COMMENT.test(contents) ? contents : `${contents}
${NOTICE}
`;
}
var NODE_BUILTINS = new Set(builtinModules8);
var EMPTY_MODULE = `${HERE2}empty.cjs`;
var REMOTE_MAIN = "@electron/remote/main";
var REMOTE_MAIN_MODULE = `${HERE2}remote-main.cjs`;
var ELECTRON_ROW = "../shim-electron/index.js";
var PAGE_ELECTRON_MODULE = `${HERE2}page-electron.ts`;
var PACKAGE_RESOLVE_MARK = "orivon-shim-package-resolve";
var REQUIRE_NAMESPACE = "orivon-shim-require";
var PACKAGE_SOURCES = `${join17(realpathSync12(PACKAGE_ROOT2), "src")}${sep5}`;
var compiled = compiledAhead(PACKAGE_SOURCES, join17(PACKAGE_ROOT2, "dist"));
var OWN_TYPESCRIPT = new RegExp(`^(?:${[.../* @__PURE__ */ new Set([PACKAGE_SOURCES, `${join17(PACKAGE_ROOT2, "src")}${sep5}`])].map(escapeFilter).join("|")}).*\\.[cm]?ts$`);
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire9(join17(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join17(base, name);
    if (existsSync12(join17(candidate, "package.json"))) return realpathSync12(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE2);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE2}`);
  return dir;
}
function sqliteEngine() {
  return join17(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function sqliteWasm() {
  return join17(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm");
}
function engineAtRoot(source) {
  const own = 'new URL("sqlite3.wasm", import.meta.url)';
  if (!source.includes(own)) throw new Error("@sqlite.org/sqlite-wasm no longer reads sqlite3.wasm beside its module: see engineAtRoot");
  return source.replace(own, `new URL("sqlite3.wasm", import.meta.url.replace(/\\/${CHILD_FOLDER}\\/.*$/, "/"))`);
}
function classicEngine(source) {
  const url = "const __orivonEngineUrl = globalThis[Symbol.for('orivon.shim.script-url')] || " + CURRENT_SCRIPT + " || globalThis.location?.href\n";
  return url + source.replaceAll("import.meta.url", "__orivonEngineUrl");
}
function wrapperName(file) {
  return relative7(PACKAGE_ROOT2, file).split(sep5).join("/");
}
function requireWrapper(file, name = wrapperName(file)) {
  return { path: name, namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var NO_WAIT = "orivon-shim-no-atomics-wait";
var ATOMICS_WAIT = join17(SHIM_DIR2, "polyfills", "atomics-wait.ts");
var SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join17(SHIM_DIR2, "sqlite", "ready.ts"),
  "orivon-node-shim/sync-ready": join17(SHIM_DIR2, "fs", "sync-ready.ts"),
  "orivon-node-shim/programs": join17(SHIM_DIR2, "programs.ts")
};
var BETTER_SQLITE3 = join17(SHIM_DIR2, "sqlite", "better-sqlite3.ts");
var ADDON_NAMESPACE = "orivon-shim-addon";
var sqliteIdentity;
function sqliteEngineIdentity() {
  sqliteIdentity ??= {
    version: JSON.parse(readFileSync17(join17(shimPackageDir("@sqlite.org/sqlite-wasm"), "package.json"), "utf8")).version,
    hash: createHash4("sha256").update(readFileSync17(sqliteWasm())).digest("hex")
  };
  return sqliteIdentity;
}
function sqliteLibraryDeclaration(module = "sqlite3.wasm") {
  const { version, hash } = sqliteEngineIdentity();
  return { type: "library", id: "sqlite3", name: "SQLite (sqlite3.wasm)", library: `lib.sqlite3@${version}`, module, hash };
}
function shimAssets() {
  return [
    { name: "sqlite3.wasm", path: sqliteWasm(), library: sqliteLibraryDeclaration("sqlite3.wasm") },
    // What `node -e` and a script of the site's folder run in (child-process/node-program.ts).
    { name: "orivon-node.js", path: join17(SHIM_DIR2, "child-process", "node-runner.js") },
    { name: "orivon-shim-sync-agent.js", path: join17(SHIM_DIR2, "fs", "sync-agent-worker.js") }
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
function packageOf2(file) {
  let dir = dirname18(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync12(join17(dir, "package.json"))) {
      const json = JSON.parse(readFileSync17(join17(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, name: json.name, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname18(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join17(path, "index.js")];
}
var fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve14(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted2) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve14(info.dir, key)).includes(wanted2)) return value === false ? false : resolve14(info.dir, value);
    } else if (key === wanted2) {
      return value === false ? false : value.startsWith(".") ? resolve14(info.dir, value) : value;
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
      visit(Object.keys(JSON.parse(readFileSync17(join17(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync17(join17(PACKAGE_ROOT2, "package.json"), "utf8"));
  visit(root.orivon?.shimPackages ?? [], HERE2);
  shimPackageDirs = seen;
  return seen;
}
function isShimScript(entries) {
  const files = Array.isArray(entries) ? entries.map((entry) => typeof entry === "string" ? entry : entry.in) : Object.values(entries ?? {});
  return files.length > 0 && files.every((file) => [SHIM_DIR2, SHIM_ELECTRON_DIR].some((dir) => resolve14(file).startsWith(dir)));
}
function isShimTree(file) {
  if (file.startsWith(SHIM_DIR2)) return true;
  const dirs = shimPackages();
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep5}`))) return false;
  const owner = packageOf2(file);
  return owner !== void 0 && dirs.has(owner.dir);
}
function browserFieldRequests() {
  const names = /* @__PURE__ */ new Set();
  for (const dir of [PACKAGE_ROOT2, ...shimPackages()]) {
    const info = packageOf2(join17(dir, "package.json"));
    for (const [key] of info?.browser ?? []) {
      if (info === void 0 || !isFileKey(info, key)) continue;
      const file = resolve14(info.dir, key);
      const name = basename3(file).replace(/\.(?:js|json)$/, "");
      names.add(name);
      if (name === "index") names.add(basename3(dirname18(file)));
    }
  }
  const listed2 = names.size === 0 ? "" : `|(?:^|[\\\\/])(?:${[...names].map(escapeFilter).join("|")})(?:\\.js|\\.json)?[\\\\/]?$`;
  return new RegExp(`^[^./]|(?:^|[\\\\/])\\.\\.?[\\\\/]?$${listed2}`);
}
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0] ?? specifier;
}
function resolveFile(absolute) {
  return forms(absolute).find((candidate) => existsSync12(candidate) && statSync9(candidate).isFile());
}
function locateInstalled(specifier, importerDir) {
  const dir = installedAt(packageName(specifier), importerDir);
  if (dir === void 0) return void 0;
  const info = packageOf2(join17(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync17(join17(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve14(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf2(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve14(dirname18(args.importer), request) : request);
    const wanted2 = isRelative ? resolveFile(resolve14(dirname18(args.importer), request)) : void 0;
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
    const file = resolveFile(resolve14(dirname18(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname18(args.importer));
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
  const owner = packageOf2(found.path);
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
function carryContext2(source, file) {
  return carryContext(source, file);
}
function packagedPrograms() {
  return listPackaged();
}
function startsPrograms(file) {
  return holdsChildProcess(file);
}
function siteHelpers(project) {
  return helperFiles(PACKAGE_ROOT2, project);
}
function pageScripts2(html, built) {
  return pageScripts(html, built);
}
async function siteNeeds(entry, follow, given = () => void 0) {
  return await needsOf(entry, async (specifier, file) => {
    const path = await follow(specifier, file);
    return path === void 0 || !existsSync12(path) || isOwnFile(realpathSync12(path)) ? void 0 : path;
  }, given);
}
function isOwnFile(file) {
  return /[\\/]node_modules[\\/]orivon-shim[\\/]/.test(file) || isShimTree(file);
}
function adaptSource(source, file, root, address) {
  return isOwnFile(file) ? void 0 : adapted(source, file, root, TABLE.virtualRoot, address);
}
function liveEnvironment(source) {
  return withEnvironment(source);
}
function carryMapped2(source, options) {
  return carryMapped(source, options);
}
function answeredByName(name) {
  return name === "better-sqlite3" || name === REMOTE_MAIN || name === "@sqlite.org/sqlite-wasm" || name.startsWith("orivon-node-shim/") || TABLE.entries.some((entry) => entry.specifier === name);
}
function orivonShimPlugin(options = {}) {
  return {
    name: "orivon-shim",
    setup(given) {
      if (takesNodeBuilds(options.builds, options.role)) useNodeBuilds(given.initialOptions);
      const { build, mayReach } = askLess(given, answeredByName, (request) => Object.hasOwn(options.replace ?? {}, request), isShimTree);
      build.onResolve({ filter: NODE_EXPORT_EVERYWHERE }, (args) => {
        const dir = installedAt(args.path, args.resolveDir);
        const file = dir === void 0 ? void 0 : nodeExportOf(dir);
        return file === void 0 ? void 0 : { path: file };
      });
      const replaced = replacedPackages(options.replace, {
        workingDir: build.initialOptions.absWorkingDir ?? process.cwd(),
        reserved: (name) => name.startsWith("node:") || NODE_BUILTINS.has(name) || TABLE.entries.some((entry) => entry.specifier === name) || name === "better-sqlite3" || name === REMOTE_MAIN || name === "@sqlite.org/sqlite-wasm" || name.startsWith("orivon-node-shim/"),
        packageOf: packageOf2,
        shimTree: isShimTree
      });
      const apart = apartFiles(options.apart, build.initialOptions.absWorkingDir ?? process.cwd());
      if (replaced.names.length > 0) {
        build.onResolve({ filter: exactly(replaced.names) }, (args) => {
          if (args.kind === "entry-point") return void 0;
          const file = replaced.answer(args.path, args.resolveDir, args.importer);
          if (file === void 0) return void 0;
          return args.kind === "require-call" ? requireWrapper(file, replaced.nameOf(file)) : { path: file };
        });
      }
      const pooled = options.builds === void 0 && options.dirname === void 0 && options.forks !== false && !takesNodeBuilds(options.builds, options.role) && build.initialOptions.platform !== "node";
      const pools = pooled ? [registerThreadPools(build)] : [];
      build.onResolve({ filter: NAPI_SHARED }, async (args) => {
        const from = napiResolveFrom(args.path, args.importer);
        if (from === void 0) return void 0;
        const found = await build.resolve(args.path, { kind: args.kind, resolveDir: from });
        return found.errors.length > 0 ? void 0 : { path: found.path };
      });
      const parents = build.initialOptions.platform === "node" ? [] : napiParents(build.initialOptions.absWorkingDir ?? process.cwd());
      if (parents.length > 0) {
        build.onResolve({ filter: exactly(parents) }, async (args) => {
          const half = args.resolveDir === "" ? void 0 : napiHalfFor(args.path, args.resolveDir);
          if (half === void 0) return void 0;
          const found = await build.resolve(half.name, { kind: args.kind, resolveDir: half.from });
          return found.errors.length > 0 ? void 0 : { path: found.path };
        });
      }
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join17(SHIM_DIR2, FEATURE_MODULES[args.path]) } : void 0);
      const absent = registerAbsentOptional(build, installedAt);
      renameModules(build, options.appRoot);
      const requireEsm = registerRequireEsm(build, isShimTree, mayReach);
      registerBareHooks(build, [absent, requireEsm.bare, registerNodeDefaultExport(build, mayReach)]);
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier));
      const context = registerContext(build, options.asyncContext ?? (options.modules === "shared" ? true : "auto"), PACKAGE_SOURCES, specifiers, (plugin) => plugin.name === "orivon-shim", replaced, apart);
      const optional = registerOptions(build, options, isShimTree, PACKAGE_SOURCES, TABLE.virtualRoot);
      registerSyncHold(build, {
        shared: options.modules === "shared",
        skip: options.role === "preload" || options.role === "process",
        child: options.shared !== void 0,
        isShimTree,
        apart,
        // The module the helper loads to run a synchronous child is built with the same plugin.
        plugin: () => orivonShimPlugin()
      });
      const format = build.initialOptions.format ?? (build.initialOptions.platform === "node" ? "cjs" : "iife");
      if (build.initialOptions.bundle === true) {
        build.onLoad({ filter: /[\\/]@sqlite\.org[\\/]sqlite-wasm[\\/]dist[\\/]index\.mjs$/, namespace: "file" }, (args) => {
          loadedAsIs(args.path);
          const source = engineAtRoot(readFileSync17(args.path, "utf8"));
          return { contents: format === "esm" ? source : classicEngine(source), loader: "js", resolveDir: dirname18(args.path) };
        });
      }
      const bare2 = build.initialOptions.platform !== "node" && options.modules !== "shared" && !isShimScript(build.initialOptions.entryPoints);
      const sourcemap = build.initialOptions.sourcemap === void 0 || build.initialOptions.sourcemap === false ? false : "inline";
      build.onLoad({ filter: OWN_TYPESCRIPT, namespace: "file" }, async (args) => {
        if (!realpathSync12(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync17(args.path, "utf8");
        try {
          const code = (sourcemap === false ? compiled(realpathSync12(args.path), source) : void 0) ?? (await build.esbuild.transform(source, { loader: "ts", tsconfigRaw: shimTsconfigRaw, sourcefile: args.path, sourcemap })).code;
          const given2 = bare2 && !INSTALLERS.test(args.path) ? await withBareGlobals(build, code, "js", args.path, true) ?? code : code;
          return { contents: withNotice(await context.shimFile(given2, args.path)), loader: "js" };
        } catch (failure) {
          const errors = failure.errors;
          if (errors === void 0) throw failure;
          return { errors };
        }
      });
      const workerRuntimeUse = options.workerRuntimeUse ?? { found: false };
      const forked = options.dirname === void 0 ? [registerChildModules(build, { ...options, workerRuntimeUse }, TABLE.virtualRoot, join17(SHIM_DIR2, "child-signals-install.ts"), (each) => [orivonShimPlugin(each)], apart).step] : [];
      const warned = options.builds === void 0 && !takesNodeBuilds(options.builds, options.role) ? [registerBrowserBuildsWarning(build, isShimTree, pooled ? THREAD_POOLS : void 0)] : [];
      const napi = build.initialOptions.platform === "node" ? [] : [{ wants: (source, file) => napiRuntimeFile(file) && source.includes("emnapi"), apply: async (source, file) => napiRuntimeSource(source, file) }];
      registerSourcePass(build, PACKAGE_SOURCES, [...napi, ...warned, ...optional.steps, ...forked, ...options.dirname === void 0 && options.role !== "preload" ? [virtualDirnameStep(build, options.appRoot, TABLE.virtualRoot)] : [], namedFeaturesStep(build, options.modules === "shared", isShimTree), globalBindingsStep(build, isShimTree), ...bare2 ? [bareGlobalsStep(build, isShimTree, options.shared === void 0)] : [], requireMembersStep(build, optional.placeOf, PACKAGE_SOURCES, isShimTree, replaced, apart), ...context.step === void 0 ? [] : [context.step], ...pools, requireEsm.step]);
      if (options.workerRuntime === "file" && options.modules !== "shared") {
        build.initialOptions.metafile = true;
        registerWorkerRuntimeFile(build, options.shared?.from ?? "", workerRuntimeUse);
      }
      const packageRows = {};
      build.initialOptions.inject = [...build.initialOptions.inject ?? [], ATOMICS_WAIT];
      build.onResolve({ filter: /[\\/]polyfills[\\/]atomics-wait\.ts$/ }, async (args) => {
        if (args.path !== ATOMICS_WAIT) return void 0;
        const named3 = build.initialOptions.bundle !== true || await context.waits();
        return named3 ? { path: ATOMICS_WAIT, sideEffects: false } : { path: "orivon-shim-wait", namespace: NO_WAIT, sideEffects: false };
      });
      build.onLoad({ filter: /.*/, namespace: NO_WAIT }, () => ({ contents: "", loader: "js" }));
      build.onResolve({ filter: /^(orivon-node-shim\/(?:(?:sqlite|sync)-ready|programs)|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
        const shimPath = SHIM_SUBPATHS[args.path];
        return { path: shimPath ?? sqliteEngine() };
      });
      build.onResolve({ filter: /^vm$/ }, (args) => /[\\/]node_modules[\\/]asn1\.js[\\/]/.test(args.importer) ? { path: "vm", namespace: "orivon-unanswered" } : void 0);
      build.onLoad({ filter: /^vm$/, namespace: "orivon-unanswered" }, () => ({ contents: "", loader: "js" }));
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) => {
        return args.kind === "require-call" ? requireWrapper(BETTER_SQLITE3) : { path: BETTER_SQLITE3 };
      });
      const deferred = new Set(options.deferAddons);
      if (deferred.size > 0) {
        build.onResolve({ filter: /^require-addon$/ }, (args) => {
          const name = packageOf2(args.importer)?.name;
          return name !== void 0 && deferred.has(name) ? { path: name, namespace: ADDON_NAMESPACE } : void 0;
        });
        build.onLoad({ filter: /.*/, namespace: ADDON_NAMESPACE }, (args) => ({
          contents: `import { deferredAddon } from ${JSON.stringify(join17(SHIM_DIR2, "addon", "deferred.ts"))}
module.exports = () => deferredAddon(${JSON.stringify(args.path)})
`,
          loader: "js",
          resolveDir: SHIM_DIR2
        }));
      }
      build.onResolve({ filter: /^@electron\/remote\/main$/ }, (args) => optional.shared?.(REMOTE_MAIN, args) ?? { path: REMOTE_MAIN_MODULE });
      let startsChildren = false;
      build.onStart(() => {
        startsChildren = false;
      });
      build.onEnd((result) => {
        const { outdir, outfile, write } = build.initialOptions;
        const folder = outdir ?? (outfile === void 0 ? void 0 : dirname18(outfile));
        if (!startsChildren || folder === void 0 || write === false || result.errors.length > 0) return;
        for (const file of listPackaged()) {
          const to = resolve14(build.initialOptions.absWorkingDir ?? process.cwd(), folder, file.name);
          mkdirSync3(dirname18(to), { recursive: true });
          copyFileSync2(file.path, to);
        }
      });
      const answerRow = async (entry, args) => {
        if (entry.specifier === "child_process" && !isShimTree(args.importer)) startsChildren = true;
        const stub = optional.shared?.(entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier, args);
        if (stub !== void 0) return stub;
        if (entry.kind === "local") {
          const path = entry.implementation === ELECTRON_ROW ? PAGE_ELECTRON_MODULE : join17(SHIM_DIR2, entry.implementation.replace(/\.js$/, ".ts"));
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
      build.onResolve({ filter: browserFieldRequests() }, async (args) => {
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
      build.onLoad({ filter: /.*/, namespace: REQUIRE_NAMESPACE }, (args) => ({
        contents: `import * as namespace from ${JSON.stringify(args.pluginData)}
const shaped = namespace.default
module.exports = (typeof shaped === 'function' || (typeof shaped === 'object' && shaped !== null)) ? shaped : Object.assign({ __esModule: true }, namespace)
`,
        loader: "js",
        resolveDir: SHIM_DIR2
      }));
      build.onResolve({ filter: new RegExp(`^node:|${exactly([...NODE_BUILTINS].filter((name) => !specifiers.has(name))).source}`) }, (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
        const bare3 = args.path.replace(/^node:/, "");
        if (specifiers.has(bare3) || !(args.path.startsWith("node:") || NODE_BUILTINS.has(args.path))) return void 0;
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
  adaptSource,
  browserRule,
  carryContext2 as carryContext,
  carryMapped2 as carryMapped,
  liveEnvironment,
  napiHalfFor2 as napiHalfFor,
  napiResolveFrom2 as napiResolveFrom,
  napiRuntimeFile2 as napiRuntimeFile,
  napiRuntimeSource2 as napiRuntimeSource,
  orivonShimPlugin,
  packageOf2 as packageOf,
  packagedPrograms,
  pageScripts2 as pageScripts,
  shimAssets,
  shimTsconfigRaw,
  siteHelpers,
  siteNeeds,
  sqliteLibraryDeclaration,
  startsPrograms,
  virtualRoot
};
