import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(process.cwd(), "packages");
const forbidden = /(?:@moonwitness\/orm|\b(?:knex|objection|pg)\b)/;
const failures = [];

async function scan(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await scan(path);
    else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      const text = await readFile(path, "utf8");
      if (forbidden.test(text)) failures.push(path);
    }
  }
}

await scan(root);
if (failures.length) {
  console.error(`Forbidden ORM imports found in ${failures.length} file(s):`);
  for (const file of failures) console.error(file);
  process.exit(1);
}
console.log("Zero ORM imports verified.");
