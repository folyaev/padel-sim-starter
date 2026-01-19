// scripts/build-ball-bundle.mjs
// Node 16+ (лучше 18)
// Собирает "логику мяча" в один читаемый документ bundle/ball_physics_full.js

import fs from "fs";
import path from "path";

const root   = process.cwd();
const srcDir = path.join(root, "src");
const outDir = path.join(root, "bundle");
const outFile = path.join(outDir, "ball_physics_full.js");

// --- Стартовые точки (можешь расширять при желании) ---
const seed = [
  // Конфиг (коэфициенты отскоков, демпферы и т.п.)
  "src/config/defaults.js",

  // Физика мяча
  "src/physics/integrate.js",
  "src/physics/collisions.js",
  "src/physics/floor.js",
  "src/physics/walls.js",
  "src/physics/magnus.js",
];

// Разрешённые папки для автоподтягивания зависимостей
const allowPrefixes = [
  path.join(srcDir, "physics"),
  path.join(srcDir, "config"),
];

// Комментировать ли import/export в итоговом документе (чтобы не конфликтовали)?
const COMMENT_IMPORT_EXPORT = true;

// ---------- Утилиты ----------
function fileExists(p) {
  try { fs.accessSync(p, fs.constants.F_OK); return true; } catch { return false; }
}

// Разрешаем относительные импорты: .js, .jsx, /index.js
function resolveImport(fromFile, spec) {
  if (!spec.startsWith(".") && !spec.startsWith("/")) return null;
  const base = path.dirname(fromFile);
  const raw  = path.normalize(path.join(base, spec));
  const tryPaths = [raw, raw + ".js", raw + ".jsx", path.join(raw, "index.js")];
  for (const p of tryPaths) if (fileExists(p)) return p;
  return null;
}

// Простой импорт-парсер (хватает для локальных путей)
const importRe =
  /import\s+(?:[\s\S]*?)\s+from\s+["']([^"']+)["']\s*;?|import\s+["']([^"']+)["']\s*;?/g;

// DFS: зависимости раньше родителей
function collectGraph(entryFiles) {
  const visited = new Set();
  const ordered = [];

  function visit(filePath) {
    const abs = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
    if (!fileExists(abs) || visited.has(abs)) return;
    visited.add(abs);

    const txt = fs.readFileSync(abs, "utf8");

    importRe.lastIndex = 0;
    let m;
    while ((m = importRe.exec(txt))) {
      const spec = m[1] || m[2];
      const dep = resolveImport(abs, spec);
      if (!dep) continue;

      const ok = allowPrefixes.some(p =>
        abs.startsWith(srcDir) && dep.startsWith(p)
      );
      if (ok) visit(dep);
    }

    ordered.push(abs);
  }

  entryFiles.forEach(visit);
  return ordered;
}

function banner(p) {
  const rel = path.relative(root, p).replaceAll("\\", "/");
  const sep = "/".repeat(80);
  return `\n${sep}\n// ${rel}\n${sep}\n\n`;
}

function neutralizeImportsExports(code) {
  if (!COMMENT_IMPORT_EXPORT) return code;
  return code.split("\n").map(ln => {
    const t = ln.trimStart();
    if (
      t.startsWith("import ") ||
      t.startsWith("export ") ||
      t === "export;" ||
      t.startsWith("export{")
    ) return "// " + ln;
    return ln;
  }).join("\n");
}

// ---------- main ----------
function main() {
  const ordered = collectGraph(seed);
  if (!ordered.length) {
    console.error("Nothing collected. Check seed paths.");
    process.exit(1);
  }
  if (!fileExists(outDir)) fs.mkdirSync(outDir, { recursive: true });

  let out = "";
  out += `/*\n  AUTO-GENERATED READABLE BUNDLE (ball physics)\n  Build time: ${new Date().toISOString()}\n  Seeds:\n${seed.map(s => "   - " + s).join("\n")}\n*/\n`;

  for (const f of ordered) {
    const txt = fs.readFileSync(f, "utf8");
    out += banner(f);
    out += neutralizeImportsExports(txt);
    out += "\n\n";
  }

  fs.writeFileSync(outFile, out, "utf8");
  console.log(`✔ Bundle written: ${path.relative(root, outFile)} (${ordered.length} files)`);
}

main();