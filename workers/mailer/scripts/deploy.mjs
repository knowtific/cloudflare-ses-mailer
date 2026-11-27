// Deploys the mailer using settings from .env (which is never committed).
//
//   npm run setup    first time, or after changing secrets: uploads secrets, deploys, migrates D1
//   npm run deploy   code or setting changes: deploys and migrates; secrets stay as they are
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const VARS = ["AWS_REGION", "DEFAULT_FROM", "ALLOWED_FROM_DOMAINS"];
const SECRETS = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "ADMIN_TOKEN"];

const root = fileURLToPath(new URL("..", import.meta.url));
const envPath = join(root, ".env");
const withSecrets = process.argv.includes("--with-secrets");

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function run(args) {
  const res = spawnSync("npx", ["wrangler", ...args], { cwd: root, stdio: "inherit" });
  if (res.status !== 0) fail(`wrangler ${args[0]} failed`);
}

if (!existsSync(envPath)) fail("No .env file. Copy .env.example to .env and fill it in.");
const env = parseEnv(readFileSync(envPath, "utf8"));

if (withSecrets && !env.ADMIN_TOKEN) {
  env.ADMIN_TOKEN = `adm_${randomBytes(32).toString("base64url")}`;
  appendFileSync(envPath, `\nADMIN_TOKEN=${env.ADMIN_TOKEN}\n`);
  console.log("Generated ADMIN_TOKEN and saved it to .env");
}

const missing = [...VARS, ...(withSecrets ? SECRETS : [])].filter((k) => !env[k]);
if (missing.length) fail(`Missing in .env: ${missing.join(", ")}`);

const allowed = env.ALLOWED_FROM_DOMAINS.split(",").map((d) => d.trim().toLowerCase());
const fromDomain = /@([^>\s]+)>?\s*$/.exec(env.DEFAULT_FROM)?.[1]?.toLowerCase();
if (!fromDomain || !allowed.includes(fromDomain)) {
  fail(`DEFAULT_FROM must be an address on one of ALLOWED_FROM_DOMAINS (${allowed.join(", ")})`);
}

const deployArgs = ["deploy", ...VARS.flatMap((k) => ["--var", `${k}:${env[k]}`])];
let tmp;
try {
  if (withSecrets) {
    tmp = mkdtempSync(join(tmpdir(), "mailer-"));
    const file = join(tmp, "secrets.json");
    writeFileSync(file, JSON.stringify(Object.fromEntries(SECRETS.map((k) => [k, env[k]]))), { mode: 0o600 });
    deployArgs.push("--secrets-file", file);
  }
  run(deployArgs);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

run(["d1", "migrations", "apply", "mailer", "--remote"]);
console.log("\n✔ Mailer deployed. Set MAILER_URL in .env to the URL above, then try: npm run admin -- test you@example.com\n");
