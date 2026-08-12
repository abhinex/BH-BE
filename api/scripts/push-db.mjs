import "dotenv/config";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectDatabase, getDatabaseUrl } from "./db-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function baselineExistingSchema(client, files) {
  const initial = files[0];
  if (!initial || !initial.includes("initial_schema")) return;

  const { rows } = await client.query(
    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'site_settings' LIMIT 1",
  );
  if (!rows.length) return;

  const { rows: tracked } = await client.query(
    "SELECT 1 FROM public.schema_migrations WHERE filename = $1",
    [initial],
  );
  if (tracked.length) return;

  await client.query(
    "INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)",
    [initial, "baseline-existing"],
  );
  console.log(`Marked ${initial} as applied (existing database)`);
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

async function main() {
  const migrationsDir = join(__dirname, "../../supabase/migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  let host = "database";
  try {
    host = new URL(getDatabaseUrl().replace(/^postgresql:/i, "http:")).hostname;
  } catch { /* ignore */ }

  console.log(`Connecting to ${host}…`);
  const client = await connectDatabase();
  console.log("Connected.");

  try {
    await ensureMigrationsTable(client);
    await baselineExistingSchema(client, files);

    const { rows: applied } = await client.query(
      "SELECT filename FROM public.schema_migrations",
    );
    const done = new Set(applied.map((r) => r.filename));

    let ran = 0;
    for (const file of files) {
      if (done.has(file)) {
        console.log(`Skipping ${file} (already applied)`);
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      console.log(`Applying ${file}…`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)",
          [file, checksum],
        );
        await client.query("COMMIT");
        ran += 1;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    if (ran === 0) {
      console.log("✓ Database is up to date.");
    } else {
      console.log(`✓ Applied ${ran} migration(s).`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
