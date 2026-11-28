// Inlines the whole game into one self-contained HTML file (dist/opticon.html)
// for a playtest link. No dependencies: each ES module becomes a function in a
// tiny registry. Supports the import/export forms this codebase uses.
// Usage: node tools/bundle.mjs [out]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ARTIFACT = process.argv.includes('--artifact');
const outArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const OUT = resolve(outArg || join(ROOT, 'dist', ARTIFACT ? 'opticon-artifact.html' : 'opticon.html'));

const modules = new Map(); // id -> code
function idOf(file) { return relative(ROOT, file).split('\\').join('/'); }
function resolveSpec(fromId, spec) {
  if (!spec.startsWith('.')) throw new Error(`bare import "${spec}" in ${fromId}`);
  return posix.normalize(posix.join(posix.dirname(fromId), spec));
}

function transform(id, src) {
  const deps = [];
  const exportsList = [];
  // Drop whole-line and leading block comments so examples in comments are not parsed as imports.
  let code = src.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
  const named = (spec) => spec.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(\w+)(?:\s+as\s+(\w+))?$/);
    if (!m) throw new Error(`cannot parse import spec "${s}" in ${id}`);
    return [m[1], m[2] || m[1]];
  });
  let n = 0;
  // import ... from '...'
  code = code.replace(/import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?/g, (all, what, spec) => {
    const dep = resolveSpec(id, spec); deps.push(dep);
    const tmp = `__m${n++}`;
    const parts = [];
    parts.push(`const ${tmp} = __req(${JSON.stringify(dep)});`);
    let w = what.trim();
    const ns = w.match(/^\*\s+as\s+(\w+)$/);
    if (ns) return `const ${ns[1]} = __req(${JSON.stringify(dep)});`;
    const def = w.match(/^(\w+)\s*(?:,\s*([\s\S]*))?$/);
    if (def && !w.startsWith('{')) { parts.push(`const ${def[1]} = ${tmp}.default;`); w = (def[2] || '').trim(); }
    if (w.startsWith('{')) {
      const inner = w.replace(/^\{|\}$/g, '');
      for (const [orig, local] of named(inner)) parts.push(`const ${local} = ${tmp}.${orig};`);
    }
    return parts.join(' ');
  });
  // side-effect imports
  code = code.replace(/^import\s+['"]([^'"]+)['"];?/gm, (all, spec) => { const dep = resolveSpec(id, spec); deps.push(dep); return `__req(${JSON.stringify(dep)});`; });
  // dynamic import of a relative path
  code = code.replace(/import\(\s*['"]([^'"]+)['"]\s*\)/g, (all, spec) => { const dep = resolveSpec(id, spec); deps.push(dep); return `Promise.resolve(__req(${JSON.stringify(dep)}))`; });
  // export { a, b as c } from '...'
  code = code.replace(/export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?/g, (all, inner, spec) => {
    const dep = resolveSpec(id, spec); deps.push(dep);
    return named(inner).map(([orig, as]) => { exportsList.push([as, `__req(${JSON.stringify(dep)}).${orig}`]); return ''; }).join('');
  });
  // export { a, b as c }
  code = code.replace(/export\s*\{([^}]*)\};?/g, (all, inner) => { for (const [orig, as] of named(inner)) exportsList.push([as, orig]); return ''; });
  // export default
  code = code.replace(/export\s+default\s+/g, () => { exportsList.push(['default', '__default']); return 'const __default = '; });
  // export function/class/const/let
  code = code.replace(/export\s+(async\s+function\*?|function\*?|class|const|let|var)\s+(\w+)/g, (all, kw, name) => { exportsList.push([name, name]); return `${kw} ${name}`; });
  if (/\bexport\s/.test(code.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '').replace(/(['"`])(?:\\.|(?!\1)[\s\S])*\1/g, ''))) throw new Error(`unhandled export form in ${id}`);
  code = code.replace(/\bimport\.meta\.url\b/g, JSON.stringify(`bundle:///${id}`));
  const getters = exportsList.map(([as, expr]) => `${JSON.stringify(as)}: { get: () => ${expr}, enumerable: true }`).join(',\n');
  return { deps, code: `function (__exports, __req) {\n${code}\nObject.defineProperties(__exports, {\n${getters}\n});\n}` };
}

function collect(id) {
  if (modules.has(id)) return;
  const file = join(ROOT, id);
  if (!existsSync(file)) throw new Error(`missing module ${id}`);
  const t = transform(id, readFileSync(file, 'utf8'));
  modules.set(id, t.code);
  for (const d of t.deps) collect(d);
}
collect('src/main.js');

const css = readFileSync(join(ROOT, 'src/ui/style.css'), 'utf8');
let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const registry = [...modules].map(([id, code]) => `${JSON.stringify(id)}: ${code}`).join(',\n');
const loader = `(function(){\n"use strict";\nconst __defs = {\n${registry}\n};\nconst __cache = {};\nfunction __req(id){ if (__cache[id]) return __cache[id]; const ex = {}; __cache[id] = ex; __defs[id](ex, __req); return ex; }\n__req("src/main.js");\n})();`;
html = html.replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${css}\n</style>`);
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '');
html = html.replace(/<script type="module" src="src\/main.js"><\/script>/, () => `<script>\n${loader.replace(/<\/script/gi, '<\\/script')}\n</script>`);
if (ARTIFACT) {
  // Hosted pages get their own document skeleton: ship only title, style and body content.
  const title = html.match(/<title>[\s\S]*?<\/title>/)[0];
  const style = html.match(/<style>[\s\S]*?<\/style>/)[0];
  const body = html.match(/<body>([\s\S]*)<\/body>/)[1];
  html = `${title}\n<meta name="claude:viewport-fit-sides" content="cover">\n${style}\n${body}`;
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, html);
console.log(`wrote ${relative(process.cwd(), OUT)} (${(html.length / 1024).toFixed(0)} KB, ${modules.size} modules)`);
