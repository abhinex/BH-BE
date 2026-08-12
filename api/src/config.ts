import "dotenv/config";

const PLACEHOLDER_PATTERNS = ["your-", "your_", "xxx", "changeme", "replace-me", "your-project"];

function isPlaceholder(value: string): boolean {
  const v = value.toLowerCase();
  return PLACEHOLDER_PATTERNS.some((p) => v.includes(p));
}

function required(name: string, hint: string): string {
  const value = process.env[name]?.trim();
  if (!value || isPlaceholder(value)) {
    throw new Error(
      `\n❌ ${name} is missing or still a placeholder.\n` +
      `   ${hint}\n` +
      `   Copy BE/api/.env.example → BE/api/.env and fill real values.\n`,
    );
  }
  return value;
}

const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
const razorpayConfigured = Boolean(razorpayKeyId && razorpayKeySecret);

// Dev: skip payment unless SKIP_PAYMENT=false.
// Prod: skip when SKIP_PAYMENT=true, or when Razorpay keys missing (avoids dead paid flow on Render).
const skipPaymentExplicit = process.env.SKIP_PAYMENT?.trim().toLowerCase();
const skipPayment =
  skipPaymentExplicit === "true"
    ? true
    : skipPaymentExplicit === "false"
      ? !razorpayConfigured // false only works if Razorpay keys exist
      : process.env.NODE_ENV === "production"
        ? !razorpayConfigured
        : true;

const corsOriginOverride = process.env.CORS_ORIGIN?.trim();
const defaultDevOrigins = "http://localhost:5173,http://localhost:3000,http://localhost:8080,http://localhost:8081";
const corsOrigin = corsOriginOverride || (process.env.NODE_ENV === "production" ? "" : defaultDevOrigins);
if (process.env.NODE_ENV === "production" && !corsOrigin) {
  throw new Error(
    "\n❌ CORS_ORIGIN is required in production. Set it to your deployed frontend URL, e.g. https://bh-fe.onrender.com\n",
  );
}

export const config = {
  isProd: process.env.NODE_ENV === "production",
  port: Number(process.env.PORT || 3001),
  supabaseUrl: required(
    "SUPABASE_URL",
    "Get from Supabase → Project Settings → API → Project URL",
  ),
  supabaseServiceRoleKey: required(
    "SUPABASE_SERVICE_ROLE_KEY",
    "Get from Supabase → Project Settings → API → service_role key (secret)",
  ),
  razorpayKeyId,
  razorpayKeySecret,
  corsOrigin: process.env.CORS_ORIGIN?.trim() || "http://localhost:8080,http://localhost:8081",
  skipPayment,
};
