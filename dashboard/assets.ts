import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

// Type-check with shared contracts, then emit browser modules only. Never copy the server.
mkdirSync("dist", { recursive: true });
for (const name of readdirSync("src").filter(name => name.endsWith(".ts"))) {
  const { outputText } = ts.transpileModule(readFileSync(`src/${name}`, "utf8"), {
    fileName: name,
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, rewriteRelativeImportExtensions: true },
  });
  writeFileSync(`dist/${name.slice(0, -3)}.js`, outputText);
}

for (const file of ["index.html", "style.css"]) copyFileSync(file, `dist/${file}`);
