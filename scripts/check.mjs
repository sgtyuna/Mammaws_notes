// Quick checks that run anywhere Node runs, with nothing to install
// (CI runs this on every pull request). Run: node scripts/check.mjs
//
//   - README.md and NEXT.md are here.
//   - Every .json file is readable.
//   - Every .js and .mjs file, and every script inside a page, has no syntax errors.
//   - Every page has a title, and every file a page asks for (script, style,
//     picture, sound, link to another page) is really here, spelled the same way.
//
// Folders starting with a dot, and node_modules, are not looked at.
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "check-"));
const problems = [];
const counts = { pages: 0, scripts: 0, data: 0, asked: 0 };
const bad = (file, what) => problems.push(`${file}: ${what}`);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// A file name must match letter for letter, capitals included, so a page
// that works on a Mac also works on the web.
function reallyThere(full) {
  if (!existsSync(full)) return false;
  let at = root;
  for (const part of relative(root, full).split(sep)) {
    if (part === "" || part === ".") continue;
    if (part === "..") return true; // outside this folder; existsSync already said yes
    if (!readdirSync(at).includes(part)) return false;
    at = join(at, part);
  }
  return true;
}

let n = 0;
function syntaxError(code) {
  // Try it as a plain script, then as a module (import / export).
  let first = "";
  for (const ext of [".cjs", ".mjs"]) {
    const f = join(tmp, `s${n++}${ext}`);
    writeFileSync(f, code);
    try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); return ""; }
    catch (e) {
      const lines = String(e.stderr || e.message).split("\n").map((l) => l.trim()).filter(Boolean);
      const msg = lines.find((l) => /Error/.test(l)) || lines[0] || "syntax error";
      if (!first) first = msg;
    }
  }
  return first;
}

for (const name of ["README.md", "NEXT.md"]) {
  if (!existsSync(join(root, name))) bad(name, "this file is missing");
}

for (const full of walk(root).sort()) {
  const file = relative(root, full).split(sep).join("/");
  const lower = file.toLowerCase();
  if (/\.(json|webmanifest)$/.test(lower)) {
    counts.data++;
    try { JSON.parse(readFileSync(full, "utf8")); } catch (e) { bad(file, `not readable as data (${e.message})`); }
  } else if (/\.(js|mjs|cjs)$/.test(lower)) {
    counts.scripts++;
    const err = syntaxError(readFileSync(full, "utf8"));
    if (err) bad(file, `syntax error (${err})`);
  } else if (/\.html?$/.test(lower)) {
    counts.pages++;
    const page = readFileSync(full, "utf8");
    const seen = page.replace(/<!--[\s\S]*?-->/g, "");
    if (!/<title>\s*[^<\s][^<]*<\/title>/i.test(seen)) bad(file, "the page has no title");
    let i = 0;
    for (const m of seen.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      i++;
      const [, attrs, code] = m;
      if (/\bsrc\s*=/.test(attrs) || !code.trim()) continue;
      const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || "";
      if (/json|importmap/i.test(type)) {
        try { JSON.parse(code); } catch (e) { bad(file, `data block ${i} is not readable (${e.message})`); }
      } else if (type === "" || /javascript|module/i.test(type)) {
        counts.scripts++;
        const err = syntaxError(code);
        if (err) bad(file, `script ${i} has a syntax error (${err})`);
      }
    }
    const tags = seen.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (s) => s.slice(0, s.indexOf(">") + 1))
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
    for (const m of tags.matchAll(/<(script|link|img|audio|video|source|iframe|a)\b[^>]*?\b(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const target = (m[3] ?? m[4] ?? "").trim();
      if (!target || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target) || /[${}<>]/.test(target)) continue;
      const path = decodeURIComponent(target.split(/[?#]/)[0]);
      if (!path) continue;
      if (path.startsWith("/")) continue; // points at the website's top folder, which differs by host
      counts.asked++;
      const want = resolve(dirname(full), path);
      const there = reallyThere(want) || (existsSync(want) && statSync(want).isDirectory());
      if (!there) bad(file, `asks for "${target}", which is not here`);
    }
  }
}

if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`All good: ${counts.pages} page(s), ${counts.scripts} script(s), ${counts.data} data file(s), ${counts.asked} file(s) the pages ask for.`);
