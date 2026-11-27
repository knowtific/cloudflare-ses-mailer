// Deploys stripe-notify using settings from .env (which is never committed).
//
//   npm run setup    first time, or after changing secrets: uploads non-empty secrets, then deploys
//   npm run deploy   code or setting changes: deploys; secrets stay as they are
//
// Empty secrets in .env are skipped, so existing values on the Worker are kept.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const VARS = ["TIMEZONE", "LOCALE", "BRAND_NAME"];
const SECRETS = ["NOTIFY_TO", "STRIPE_WEBHOOK_SECRET", "STRIPE_API_KEY"];

const root = fileURLToPath(new URL("..", import.meta.url));
const envPath = join(root, ".env");
const withSecrets = process.argv.includes("--with-secrets");

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

if (!existsSync(envPath)) fail("No .env file. Copy .env.example to .env and fill it in.");
const env = parseEnv(readFileSync(envPath, "utf8"));

if (env.TIMEZONE) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: env.TIMEZONE });
  } catch {
    fail(`TIMEZONE "${env.TIMEZONE}" is not a valid IANA time zone (e.g. America/New_York)`);
  }
}

const args = ["deploy", ...VARS.filter((k) => env[k]).flatMap((k) => ["--var", `${k}:${env[k]}`])];
let tmp;
try {
  if (withSecrets) {
    const secrets = Object.fromEntries(SECRETS.filter((k) => env[k]).map((k) => [k, env[k]]));
    const skipped = SECRETS.filter((k) => !env[k]);
    if (skipped.length) console.log(`Not uploading empty secrets (existing values are kept): ${skipped.join(", ")}`);
    tmp = mkdtempSync(join(tmpdir(), "stripe-notify-"));
    const file = join(tmp, "secrets.json");
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    args.push("--secrets-file", file);
  }
  const res = spawnSync("npx", ["wrangler", ...args], { cwd: root, stdio: "inherit" });
  if (res.status !== 0) fail("wrangler deploy failed (is the mailer deployed? It must exist first)");
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

console.log("\n✔ stripe-notify deployed. Webhook URL: <the URL above>/webhook  ·  Template previews: <the URL above>/preview\n");
