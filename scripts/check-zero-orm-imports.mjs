import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import ts from "typescript";

const root = join(process.cwd(), "packages");
const failures = [];

function isForbiddenSpecifier(specifier) {
  if (specifier === "@moonwitness/orm") return true;
  if (specifier.startsWith("@moonwitness/orm/") || specifier.startsWith("@moonwitness/orm-")) return true;
  for (const packageName of ["knex", "objection", "pg"]) {
    if (specifier === packageName || specifier.startsWith(`${packageName}/`)) return true;
  }
  return false;
}

function scriptKind(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".tsx": return ts.ScriptKind.TSX;
    case ".jsx": return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs": return ts.ScriptKind.JS;
    default: return ts.ScriptKind.TS;
  }
}

function moduleSpecifiers(sourceFile) {
  const found = [];

  const add = (node, specifier) => {
    if (typeof specifier === "string" && isForbiddenSpecifier(specifier)) {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      found.push({ specifier, line: position.line + 1, column: position.character + 1 });
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      add(node, node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      add(node, node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression;
      if (expression && ts.isStringLiteralLike(expression)) add(node, expression.text);
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)) {
        add(node, argument.literal.text);
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteralLike(argument)) add(node, argument.text);
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteralLike(argument)) add(node, argument.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

async function scan(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await scan(path);
    } else if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name)) {
      const text = await readFile(path, "utf8");
      const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
      const matches = moduleSpecifiers(sourceFile);
      if (matches.length) failures.push({ path, matches });
    }
  }
}

await scan(root);
if (failures.length) {
  console.error(`Forbidden ORM imports found in ${failures.length} file(s):`);
  for (const failure of failures) {
    for (const match of failure.matches) {
      console.error(`${failure.path}:${match.line}:${match.column}: ${match.specifier}`);
    }
  }
  process.exit(1);
}
console.log("Zero ORM imports verified.");
