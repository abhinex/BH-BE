import dns from "node:dns";
import pg from "pg";

dns.setDefaultResultOrder("ipv4first");

const POOLER_REGIONS = [
  "ap-southeast-1", "ap-south-1", "ap-south-2", "ap-southeast-2",
  "ap-northeast-1", "ap-northeast-2", "ap-east-1",
  "eu-west-1", "eu-west-2", "eu-west-3", "eu-central-1", "eu-central-2", "eu-north-1",
  "us-east-1", "us-east-2", "us-west-1", "us-west-2",
  "ca-central-1", "sa-east-1",
];

export function getProjectRef() {
  const url = process.env.SUPABASE_URL?.trim() || "";
  const match = url.match(/https:\/\/([^.]+)\.supabase\.co/);
  if (!match) throw new Error("SUPABASE_URL is invalid in BE/api/.env");
  return match[1];
}

export function getDatabasePassword() {
  const fromEnv = process.env.SUPABASE_DB_PASSWORD?.trim();
  if (fromEnv) return fromEnv;

  const direct = process.env.DATABASE_URL?.trim();
  if (!direct) return null;

  const match = direct.match(/postgres(?:ql)?:\/\/postgres(?::[^@]*)?@/i);
  if (!match) return null;

  try {
    const normalized = direct.replace(/^postgresql:/i, "http:");
    const u = new URL(normalized);
    return decodeURIComponent(u.password || "");
  } catch {
    return null;
  }
}

export function buildPoolerUrl(ref, password, region, prefix = "aws-1") {
  const encoded = encodeURIComponent(password);
  return `postgresql://postgres.${ref}:${encoded}@${prefix}-${region}.pooler.supabase.com:5432/postgres`;
}

/** @returns {Promise<boolean>} */
export async function hostHasIpv4(hostname) {
  try {
    const records = await dns.promises.resolve4(hostname);
    return records.length > 0;
  } catch {
    return false;
  }
}

/**
 * Build Postgres URL. Prefers Supavisor session pooler on IPv4-only networks.
 * Set SUPABASE_DB_REGION (+ optional SUPABASE_DB_POOLER_PREFIX) in .env.
 */
export function getDatabaseUrl() {
  if (process.env.SUPABASE_DB_POOLER_URL?.trim()) {
    return process.env.SUPABASE_DB_POOLER_URL.trim();
  }

  const ref = getProjectRef();
  const password = getDatabasePassword();
  const region = process.env.SUPABASE_DB_REGION?.trim();
  const prefix = process.env.SUPABASE_DB_POOLER_PREFIX?.trim() || "aws-1";

  if (region && password) {
    return buildPoolerUrl(ref, password, region, prefix);
  }

  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }

  if (!password) {
    throw new Error(
      "\n❌ Database credentials missing in BE/api/.env.\n" +
        "   Add SUPABASE_DB_PASSWORD=... or DATABASE_URL=...\n" +
        "   For IPv4 networks also set:\n" +
        "   SUPABASE_DB_REGION=ap-southeast-1  (from Supabase → Database → Connection pooling)\n",
    );
  }

  const encoded = encodeURIComponent(password);
  return `postgresql://postgres:${encoded}@db.${ref}.supabase.co:5432/postgres`;
}

/** @returns {import("pg").Client} */
export function createDbClient(connectionString) {
  return new pg.Client({
    connectionString,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20_000,
    family: 4,
  });
}

/**
 * Connect to Postgres, auto-discovering Supavisor pooler when direct IPv6 fails.
 * @returns {Promise<import("pg").Client>}
 */
export async function connectDatabase() {
  const ref = getProjectRef();
  const password = getDatabasePassword();
  if (!password) {
    throw new Error("Missing database password (SUPABASE_DB_PASSWORD or DATABASE_URL)");
  }

  const primary = getDatabaseUrl();
  const host = new URL(primary.replace(/^postgresql:/i, "http:")).hostname;

  // Warn when using IPv6-only direct host without pooler config.
  if (host.startsWith("db.") && host.endsWith(".supabase.co") && !process.env.SUPABASE_DB_REGION) {
    const hasV4 = await hostHasIpv4(host);
    if (!hasV4) {
      console.log("Direct DB host is IPv6-only — trying Supavisor pooler…");
      return discoverAndConnect(ref, password);
    }
  }

  const client = createDbClient(primary);
  try {
    await client.connect();
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    const code = err?.code || "";
    const msg = err?.message || "";
    if (code === "ENETUNREACH" || code === "ENOTFOUND" || msg.includes("ENETUNREACH")) {
      console.log("Direct connection failed — trying Supavisor pooler…");
      return discoverAndConnect(ref, password);
    }
    throw err;
  }
}

async function discoverAndConnect(ref, password) {
  const prefixes = [
    process.env.SUPABASE_DB_POOLER_PREFIX?.trim(),
    "aws-1",
    "aws-0",
  ].filter(Boolean);

  const uniquePrefixes = [...new Set(prefixes)];

  for (const prefix of uniquePrefixes) {
    for (const region of POOLER_REGIONS) {
      const url = buildPoolerUrl(ref, password, region, prefix);
      const client = createDbClient(url);
      try {
        await client.connect();
        console.log(`✓ Pooler connected: ${prefix}-${region}.pooler.supabase.com`);
        console.log(
          `  Add to BE/api/.env to skip discovery next time:\n` +
            `  SUPABASE_DB_REGION=${region}\n` +
            `  SUPABASE_DB_POOLER_PREFIX=${prefix}`,
        );
        return client;
      } catch {
        await client.end().catch(() => {});
      }
    }
  }

  throw new Error(
    "Could not connect via direct or pooler. In Supabase → Settings → Database,\n" +
      "copy the Session pooler URI into BE/api/.env as SUPABASE_DB_POOLER_URL=...",
  );
}
