import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const { data, error } = await sb
  .from("events")
  .update({ status: "published" })
  .eq("slug", "sample-event")
  .select("slug, title, status");

if (error) {
  console.error("Error:", error.message);
  process.exit(1);
}

if (!data?.length) {
  console.log("No sample-event found — run db:push first.");
} else {
  console.log("✓ Published:", data[0].title);
}
