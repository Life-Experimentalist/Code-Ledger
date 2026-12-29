#!/usr/bin/env node
/**
 * Repair GeeksForGeeks solve dates in a ledger's index.json.
 *
 *   node dev/repair-gfg-dates.js path/to/index.json              # dry run (default)
 *   node dev/repair-gfg-dates.js path/to/index.json --dates d.json   # use real dates {slug: epochMs}
 *   node dev/repair-gfg-dates.js path/to/index.json --apply      # write the file
 *
 * Dry run prints every record that would change and writes nothing. --apply
 * edits the file in place; commit the result as a normal new commit — never
 * rewrite the ledger's history. Records with no known real date are set to
 * `timestamp: null, _solveDateUnknown: true`, never to "now".
 */
import { readFileSync, writeFileSync } from "node:fs";
import { planGfgDateRepair, applyGfgDateChange } from "../src/core/gfg-date-repair.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const di = args.indexOf("--dates");
if (!file) {
  console.error("usage: repair-gfg-dates.js <index.json> [--dates file.json] [--apply]");
  process.exit(2);
}

const index = JSON.parse(readFileSync(file, "utf8"));
const list = Array.isArray(index.problems) ? index.problems : Object.values(index.problems || {});
const realDates = di > -1 ? JSON.parse(readFileSync(args[di + 1], "utf8")) : {};

const { changes, clusters } = planGfgDateRepair(list, realDates);
const iso = (ms) => (ms ? new Date(ms).toISOString() : "null");

for (const c of clusters) console.log(`import cluster: ${c.size} records at ${iso(c.at)}`);
for (const c of changes)
  console.log(`${c.id.padEnd(60)} ${iso(c.from)} -> ${c.to ? iso(c.to) : "unknown (null)"}`);
const dated = changes.filter((c) => c.to).length;
console.log(
  `\n${changes.length} of ${list.filter((p) => p.platform === "geeksforgeeks").length} GFG records affected; ${dated} get a real date, ${changes.length - dated} become unknown.`,
);

if (!apply) {
  console.log("Dry run: nothing written. Re-run with --apply to write.");
  process.exit(0);
}
const byId = new Map(changes.map((c) => [c.id, c]));
const fixed = list.map((p) => (byId.has(p.id) ? applyGfgDateChange(p, byId.get(p.id)) : p));
index.problems = Array.isArray(index.problems)
  ? fixed
  : Object.fromEntries(fixed.map((p) => [p.id, p]));
writeFileSync(file, JSON.stringify(index, null, 2) + "\n");
console.log(`Wrote ${file}`);
