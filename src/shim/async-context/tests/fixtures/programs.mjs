// Random programs: flows that nest, call each other, throw, loop, yield and interleave. context-fuzz.test.ts writes each
// into a module, which one side runs as written under Node's AsyncLocalStorage and the other bundles with the shim.

export function program (seed) {
  let x = seed * 2654435761 % 4294967296 || 1; const rnd = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let id = 0; const P = () => `P(${++id});`; const names = []
  const value = (d) => [() => '0', () => 'Promise.resolve(1)', () => 'Promise.reject(2)', () => 'macro()', () => 'T()', () => `als.run('r${++id}',async()=>{${block(d - 1)}})`, () => `als.run('s${++id}',()=>{${P()}return macro()})`, () => call(), () => `Promise.all([${call()},${call()}])`, () => `macro().then(()=>{${P()}return T()})`, () => `Promise.reject(3).catch(()=>{${P()}})`, () => `Promise.resolve().finally(()=>{${P()}return macro()})`, () => `(async()=>T())()`, () => `new Promise((r)=>r(T()))`, () => `als.enterWith('e${++id}')`][rnd(d > 0 ? 15 : 5)]()
  const call = () => names.length === 0 ? 'macro()' : `${names[rnd(names.length)]}()`
  function stmt (d) {
    switch (rnd(d > 0 ? 13 : 4)) {
      case 0: case 1: return `await ${value(d)};${P()}`
      case 2: return P()
      case 3: return `V(await ${value(d)});${P()}`
      case 4: return `try{${block(d - 1)}}catch{${P()}${block(d - 1)}}`
      case 5: return `try{${block(d - 1)}}finally{${P()}${block(d - 1)}}`
      case 6: return `for await(const v of gen${rnd(3)}()){V(v);${P()}${block(d - 1)}${['', 'break;', 'continue;'][rnd(3)]}}${P()}`
      case 7: return `for await(const v of [1,macro(),T()])${P()}${P()}`
      case 8: return `void ${call()}.catch(()=>{${P()}});${P()}`
      case 9: return `if(N++<40)throw ${++id};`
      case 10: return `queueMicrotask(()=>{${P()}});${P()}`
      case 11: { const l = ++id; return `l${l}:for(const a of [1,2]){for await(const v of gen${rnd(3)}()){${P()}continue l${l};}}${P()}` }
      default: return `als.run('q${++id}',()=>{${P()}});${P()}`
    }
  }
  const block = (d) => Array.from({ length: 1 + rnd(3) }, () => stmt(d)).join('')
  const bare = ['yield;', 'V(yield);', 'const y=[yield];', 'if(N>99)return;', 'String(N,yield);']
  const gens = [0, 1, 2].map((i) => `async function*gen${i}(){${P()}try{${bare[rnd(bare.length)]}${P()}yield ${value(0)};${P()}await ${value(0)};${P()}yield 1;${i > 0 ? `yield*gen${i - 1}();${P()}` : 'yield*[T(),2];'}}catch{${P()}}finally{${P()}await macro();${P()}}${i === 1 ? 'return T()' : ''}}`).join('\n')
  let fns = ''
  for (let i = 0; i < 4; i++) { fns += `async function f${i}(){${block(2)}${['', 'return T()', `return ${call()}`][rnd(3)]}}\n`; names.push(`f${i}`) }
  return `${gens}\n${fns}return ()=>Promise.allSettled([als.run('A',f${rnd(4)}),als.run('B',f${rnd(4)}),f3(),als.run('C',async()=>{const g=gen2();await Promise.all([g.next(),g.next(),g.return()]);${P()}})])`
}
