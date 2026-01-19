// scripts/build-movement-bundle.mjs
// Node 16+ (лучше 18)
// Собирает "движение игроков" в один читаемый документ bundle/logic_movement_full.js

import fs from "fs";
import path from "path";
import url from "url";

const root = process.cwd();
const srcDir = path.join(root, "src");
const outDir = path.join(root, "bundle");
const outFile = path.join(outDir, "logic_movement_full.js");

// --- Настройка: стартовые файлы (минимально нужные точки входа) ---
const seed = [
  // конфиг
  "src/config/defaults.js",

  // кадр симуляции
  "src/logic/frame/step.js",
  "src/logic/frame/preFrame.js",
  "src/logic/frame/midFrame.js",
  "src/logic/frame/lateFrame.js", // если нет — пропустится

  // стратегия/движение
  "src/logic/strategy/moveFrame.js",
  "src/logic/strategy/movePair.js",
  "src/logic/strategy/elasticPair.js",
  "src/logic/strategy/cover.js",
  "src/logic/strategy/defense.js",
  "src/logic/strategy/tactics.js",
  "src/logic/strategy/roles.js",

  // ощущение/состояние игрока
  "src/ai/conditioning/stamina.js",
  "src/ai/perception/chaseWindow.js",
  "src/ai/perception/splitStep.js",
  "src/ai/perception/netTiming.js",

  // опционально: интеграция мяча (если step тянет физику)
  "src/physics/integrate.js",
];

// Разрешённые папки для автоподтягивания зависимостей
const allowPrefixes = [
  path.join(srcDir, "logic"),
  path.join(srcDir, "ai"),
  path.join(srcDir, "config"),
  path.join(srcDir, "physics"),
  path.join(srcDir, "state"),
];

// Будем ли комментировать import/export (чтобы получился один читаемый документ)
const COMMENT_IMPORT_EXPORT = true;

// --- Утилиты ---

function fileExists(p) {
  try { fs.accessSync(p, fs.constants.F_OK); return true; } catch { return false; }
}

// пробуем разные расширения: .js, .jsx, /index.js
function resolveImport(fromFile, spec) {
  // абсолютные/внешние модули нам не нужны
  if (!spec.startsWith(".") && !spec.startsWith("/")) return null;

  const base = path.dirname(fromFile);
  const raw = path.normalize(path.join(base, spec));

  const tryPaths = [
    raw,
    raw + ".js",
    raw + ".jsx",
    path.join(raw, "index.js"),
  ];
  for (const p of tryPaths) {
    if (fileExists(p)) return p;
  }
  return null;
}

// Очень простой парсер import-ов (подходит для наших локальных файлов)
const importRe =
  /import\\s+(?:[\\s\\S]*?)\\s+from\\s+["']([^"']+)["']\\s*;?|import\\s+["']([^"']+)["']\\s*;?/g;

// Topo-сборка DFS: зависимости идут раньше
function collectGraph(entryFiles) {
  const visited = new Set();
  const ordered = [];

  function visit(filePath) {
    const abs = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
    if (!fileExists(abs)) return; // тихо пропускаем отсутствующие
    if (visited.has(abs)) return;
    visited.add(abs);

    const txt = fs.readFileSync(abs, "utf8");

    // найти локальные импорты и обойти их
    importRe.lastIndex = 0;
    let m;
    while ((m = importRe.exec(txt))) {
      const spec = m[1] || m[2];
      const dep = resolveImport(abs, spec);
      if (dep && allowPrefixes.some((p) => abs.startsWith(srcDir) && dep.startsWith(p))) {
        visit(dep);
      }
    }

    ordered.push(abs);
  }

  for (const f of entryFiles) visit(f);
  return ordered;
}

function banner(p) {
  const rel = path.relative(root, p).replaceAll("\\\\", "/");
  const sep = "/".repeat(80);
  return `\\n${sep}\\n// ${rel}\\n${sep}\\n\\n`;
}

function neutralizeImportsExports(code) {
  if (!COMMENT_IMPORT_EXPORT) return code;
  // Комментируем строки import/export (простая эвристика).
  const lines = code.split("\\n").map((ln) => {
    const t = ln.trimStart();
    if (
      t.startsWith("import ") ||
      t.startsWith("export ") ||
      t === "export;" ||
      t.startsWith("export{") ||
      t.startsWith("export{") ||
      t.startsWith("export{")
    ) {
      return "// " + ln;
    }
    return ln;
  });
  return lines.join("\\n");
}

function main() {
  const ordered = collectGraph(seed);
  if (!ordered.length) {
    console.error("Nothing collected. Check seed paths.");
    process.exit(1);
  }
  if (!fileExists(outDir)) fs.mkdirSync(outDir, { recursive: true });

  let out = "";
  out += `/*\\n  AUTO-GENERATED READABLE BUNDLE\\n  Build time: ${new Date().toISOString()}\\n  Seeds:\\n${seed
    .map((s) => "   - " + s)
    .join("\\n")}\\n*/\\n`;

  for (const f of ordered) {
    const txt = fs.readFileSync(f, "utf8");
    out += banner(f);
    out += neutralizeImportsExports(txt);
    out += "\\n\\n";
  }

  fs.writeFileSync(outFile, out, "utf8");
  console.log(`✔ Bundle written: ${path.relative(root, outFile)} (${ordered.length} files)`);
}

main();