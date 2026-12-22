// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { existsSync, readFileSync as readFileSync3, realpathSync as realpathSync3, statSync } from "node:fs";
import { builtinModules, createRequire as createRequire2 } from "node:module";
import { dirname as dirname4, join, relative as relative3, resolve as resolve2, sep } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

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
import { readFileSync as readFileSync2, realpathSync as realpathSync2 } from "node:fs";
import { basename, dirname as dirname3, relative as relative2, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// runtime-imports.ts
import { createHash } from "node:crypto";
import { dirname as dirname2, relative } from "node:path";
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
    const id = createHash("sha256").update(`${relative(build.initialOptions.absWorkingDir ?? process.cwd(), file)}:${node.start}`).digest("hex").slice(0, 12);
    const code = apply(found.code, imports.map((one) => {
      const start2 = one.start - found.lead;
      OPENING.lastIndex = start2;
      const opening = OPENING.exec(found.code)[0];
      return { start: start2, end: start2 + opening.length, text: `${EVALUATED}["${id}"](` };
    }));
    const written = imports.map((one) => stringValue(one.source)).filter((value) => value !== void 0);
    const seen = [];
    for (const name of /* @__PURE__ */ new Set([...written, ...written.length === imports.length ? [] : passedStrings(node, nodes)])) {
      const resolved = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname2(file), importer: file });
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
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname2(file), importer: file });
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
function registerOptions(build, options, shimTree) {
  const steps = [];
  if (options.dirname !== void 0) steps.push(dirnameStep(build, options.dirname, options.appRoot));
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
  const listed = JSON.parse(readFileSync2(SHARED_NAMES, "utf8"));
  build.onLoad({ filter: /.*/, namespace: NAMES_NAMESPACE }, (args) => ({ contents: namesSource(args.path, listed.read[args.path] ?? [], listed.none[args.path] ?? []), loader: "js" }));
  return (specifier, args) => {
    if (NEVER_SHARED.has(specifier)) return void 0;
    const imported = (args.kind === "import-statement" || args.kind === "dynamic-import") && args.namespace !== NAMES_NAMESPACE;
    const named = Object.hasOwn(listed.read, specifier) || Object.hasOwn(listed.none, specifier);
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
function dirnameStep(build, mode, appRoot) {
  const given = resolve(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync2(given);
  } catch {
  }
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
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve(dirname3(args.importer), args.path) : args.path;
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

// esbuild-plugin.ts
var HERE = fileURLToPath2(new URL(".", import.meta.url));
var SHIM_DIR = fileURLToPath2(new URL("../", import.meta.url));
var PACKAGE_ROOT = fileURLToPath2(new URL("../../../", import.meta.url));
var TABLE = JSON.parse(readFileSync3(`${HERE}alias-table.generated.json`, "utf8"));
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
var PACKAGE_SOURCES = `${join(realpathSync3(PACKAGE_ROOT), "src")}${sep}`;
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire2(join(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join(base, name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync3(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`);
  return dir;
}
function sqliteEngine() {
  return join(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function wrapperName(file) {
  return relative3(PACKAGE_ROOT, file).split(sep).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join(SHIM_DIR, "sqlite", "ready.ts")
};
var PACKAGE_REPLACEMENTS = {
  "better-sqlite3": join(SHIM_DIR, "sqlite", "better-sqlite3.ts")
};
function shimAssets() {
  return [{ name: "sqlite3.wasm", path: join(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm") }];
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
  let dir = dirname4(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync(join(dir, "package.json"))) {
      const json = JSON.parse(readFileSync3(join(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname4(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join(path, "index.js")];
}
var fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve2(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted2) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve2(info.dir, key)).includes(wanted2)) return value === false ? false : resolve2(info.dir, value);
    } else if (key === wanted2) {
      return value === false ? false : value.startsWith(".") ? resolve2(info.dir, value) : value;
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
      visit(Object.keys(JSON.parse(readFileSync3(join(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync3(join(PACKAGE_ROOT, "package.json"), "utf8"));
  visit(root.orivon?.shimPackages ?? [], HERE);
  shimPackageDirs = seen;
  return seen;
}
function isShimTree(file) {
  if (file.startsWith(SHIM_DIR)) return true;
  const dirs = shimPackages();
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep}`))) return false;
  const owner = packageOf(file);
  return owner !== void 0 && dirs.has(owner.dir);
}
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0] ?? specifier;
}
function resolveFile(absolute) {
  return forms(absolute).find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}
function locateInstalled(specifier, importerDir) {
  const dir = installedAt(packageName(specifier), importerDir);
  if (dir === void 0) return void 0;
  const info = packageOf(join(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync3(join(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve2(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve2(dirname4(args.importer), request) : request);
    const wanted2 = isRelative ? resolveFile(resolve2(dirname4(args.importer), request)) : void 0;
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
    const file = resolveFile(resolve2(dirname4(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname4(args.importer));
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
      const optional = registerOptions(build, options, isShimTree);
      registerSourcePass(build, PACKAGE_SOURCES, [...optional.steps, namedFeaturesStep(build, options.modules === "shared", isShimTree)]);
      build.onResolve({ filter: /^orivon-node-shim\// }, (args) => Object.hasOwn(FEATURE_MODULES, args.path) ? { path: join(SHIM_DIR, FEATURE_MODULES[args.path]) } : void 0);
      const packageRows = {};
      build.onResolve({ filter: /^(orivon-node-shim\/sqlite-ready|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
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
          const path = join(SHIM_DIR, entry.implementation.replace(/\.js$/, ".ts"));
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
        if (!realpathSync3(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync3(args.path, "utf8");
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
        resolveDir: SHIM_DIR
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
