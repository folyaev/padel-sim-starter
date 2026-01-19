// tools/findOrphans.mjs
import { promises as fs } from "fs";
import path from "path";
import { glob } from "glob";

const root = path.resolve("src");

// находим все js/jsx файлы
const files = await glob("**/*.{js,jsx}", { cwd: root, absolute: true });
const allFiles = new Set(files.map(f => path.resolve(f)));

// собираем все импорты
let imported = new Set();
for (const file of allFiles) {
  const content = await fs.readFile(file, "utf8");
  const matches = content.matchAll(/from\s+['"]([^'"]+)['"]/g);
  for (const m of matches) {
    const raw = m[1];
    if (!raw.startsWith(".")) continue; // внешние пакеты пропускаем
    const abs = path.resolve(path.dirname(file), raw);
    const variants = [
      abs,
      abs + ".js",
      abs + ".jsx",
      path.join(abs, "index.js"),
      path.join(abs, "index.jsx"),
    ];
    for (const v of variants) {
      if (allFiles.has(v)) imported.add(v);
    }
  }
}

// сироты = файлы, которые никто не импортирует
const orphans = [...allFiles].filter(f => !imported.has(f));
console.log("Orphan files:\n" + orphans.join("\n"));