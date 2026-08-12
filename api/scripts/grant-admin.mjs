import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const email = process.argv[2]?.trim().toLowerCase();
const password = process.argv[3];
if (!email) {
  console.error("Usage: npm run admin:grant -- your@email.com [password]");
  process.exit(1);
}

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

async function findAuthUserByEmail(searchEmail) {
  const normalized = searchEmail.trim().toLowerCase();
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage });
    if (error) {
      throw error;
    }
    const users = data?.users ?? [];
    const match = users.find((u) => u.email?.toLowerCase() === normalized);
    if (match) return match;
    if (users.length < perPage) return null;
    page += 1;
    if (page > 10) return null;
  }
}

function generatePassword() {
  return Array.from({ length: 12 }, () => Math.random().toString(36).slice(-1) || "a")
    .join("")
    .padEnd(12, "A");
}

let authUser = await findAuthUserByEmail(email);
const finalPassword = password || generatePassword();

if (!authUser) {
  const { data, error: createErr } = await sb.auth.admin.createUser({
    email,
    password: finalPassword,
    email_confirm: true,
  });

  if (createErr || !data?.user) {
    console.error("Error creating auth user:", createErr?.message || "Unknown error");
    process.exit(1);
  }
  authUser = data.user;
} else {
  const { error: updateErr } = await sb.auth.admin.updateUserById(authUser.id, {
    password: finalPassword,
    email_confirm: true,
  });
  if (updateErr) {
    console.error("Error updating auth user:", updateErr.message);
    process.exit(1);
  }
}

// Confirm email (required for password login)
const { error: confirmErr } = await sb.auth.admin.updateUserById(authUser.id, {
  email_confirm: true,
});
if (confirmErr) {
  console.error("Confirm email error:", confirmErr.message);
  process.exit(1);
}

// Ensure profile exists
await sb.from("profiles").upsert(
  { id: authUser.id, email: authUser.email, full_name: authUser.email },
  { onConflict: "id" },
);

// Grant admin role
const { error } = await sb.from("user_roles").upsert(
  { user_id: authUser.id, role: "admin" },
  { onConflict: "user_id,role" },
);

if (error) {
  console.error("Error:", error.message);
  process.exit(1);
}

console.log(`✓ Admin granted + email confirmed for ${email}`);
console.log("  Sign in at /admin/login with your password.");
