// Restore a Lambda export into the Render Postgres database.
//
//   node scripts/restore-render.mjs <dir-with-*.jsonl.gz>
//
// The directory holds the files the export action uploaded to S3
// (_migration/<table>.jsonl.gz), fetched with their presigned URLs. The target
// database comes from DATABASE_URL (or the PG* variables), exactly like the
// server reads them — pass RENDER's External Database URL. Schema is applied
// from aws/schema.sql first, so a fresh Render database needs no boot first.
//
// Rows are inserted in batches with ON CONFLICT DO NOTHING, so re-running the
// script after a partial failure is safe and cheap.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Client } = require("../aws/lambda/node_modules/pg");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) {
  console.error("usage: node scripts/restore-render.mjs <dir-with-*.jsonl.gz>");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to Render's External Database URL first (never commit it).");
  process.exit(1);
}

const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl.gz")).sort();
if (!files.length) { console.error(`No .jsonl.gz files in ${dir}`); process.exit(1); }

const client = new Client({
  connectionString: url,
  ssl: url.includes("sslmode=disable") ? false : { rejectUnauthorized: false },
});
await client.connect();

// Same SQL the server runs on boot (MIGRATE_ON_BOOT=1), so the restore can run
// against a database the service has not started against yet.
const schema = fs.readFileSync(path.join(ROOT, "aws", "schema.sql"), "utf8");
await client.query(schema);
console.log("schema: applied");

// Restore in foreign-key order (resumes before resume_matches, and so on), read
// from the schema we just applied. A file whose table is absent from the graph
// (no FKs either way) sorts among the rest harmlessly.
const edges = (await client.query(
  `SELECT conrelid::regclass::text AS dependent, confrelid::regclass::text AS referenced
   FROM pg_constraint WHERE contype = 'f'`
)).rows.map((r) => [r.dependent.replace(/"/g, ""), r.referenced.replace(/"/g, "")]);
const present = new Set(files.map((f) => f.replace(/\.jsonl\.gz$/, "")));
const ordered = [];
const done = new Set();
let remaining = [...present];
while (remaining.length) {
  const ready = remaining.filter((t) =>
    edges.every(([dep, ref]) => dep !== t || !present.has(ref) || done.has(ref)));
  if (!ready.length) throw new Error(`Circular foreign keys between: ${remaining.join(", ")}`);
  for (const t of ready) { done.add(t); ordered.push(t); }
  remaining = remaining.filter((t) => !done.has(t));
}

let total = 0;
for (const table of ordered) {
  const file = `${table}.jsonl.gz`;
  const rows = zlib.gunzipSync(fs.readFileSync(path.join(dir, file)))
    .toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (!rows.length) { console.log(`${table}: 0 rows, skipped`); continue; }

  const columns = Object.keys(rows[0]);
  const colSql = columns.map((c) => `"${c}"`).join(", ");
  const BATCH = 200;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const values = [];
    const params = [];
    batch.forEach((row, r) => {
      const marks = columns.map((c, cIdx) => {
        params.push(row[c] === undefined ? null : row[c]);
        return `$${params.length}`;
      });
      values.push(`(${marks.join(", ")})`);
    });
    const res = await client.query(
      `INSERT INTO "${table}" (${colSql}) VALUES ${values.join(", ")} ON CONFLICT DO NOTHING`,
      params
    );
    inserted += res.rowCount;
  }
  total += inserted;
  console.log(`${table}: ${rows.length} rows read, ${inserted} inserted`);
  if (inserted !== rows.length) console.log(`  (${rows.length - inserted} already present — fine on a re-run)`);
}

console.log(`done: ${total} rows into ${new URL(url).host}`);
await client.end();
