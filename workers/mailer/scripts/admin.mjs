// Mailer admin CLI. Reads MAILER_URL and ADMIN_TOKEN from .env (run via `npm run admin -- <command>`).
//
//   keys:create <name> [--daily-limit 500] [--allowed-from example.com]
//   keys:list
//   keys:revoke <id>
//   logs [--limit 50] [--source key:<id>|binding:<name>|admin]
//   test <to> [--subject "..."]
import { parseArgs } from "node:util";

const { MAILER_URL, ADMIN_TOKEN } = process.env;
if (!MAILER_URL || !ADMIN_TOKEN) {
  console.error("Set MAILER_URL and ADMIN_TOKEN in .env");
  process.exit(1);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "daily-limit": { type: "string" },
    "allowed-from": { type: "string" },
    limit: { type: "string" },
    source: { type: "string" },
    subject: { type: "string" },
  },
});
const [command, arg] = positionals;

async function call(method, path, body) {
  const res = await fetch(new URL(path, MAILER_URL), {
    method,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`HTTP ${res.status}:`, JSON.stringify(data, null, 2));
    process.exit(1);
  }
  return data;
}

switch (command) {
  case "keys:create": {
    if (!arg) throw new Error("Usage: keys:create <name>");
    const data = await call("POST", "/admin/keys", {
      name: arg,
      daily_limit: values["daily-limit"] ? Number(values["daily-limit"]) : undefined,
      allowed_from: values["allowed-from"],
    });
    console.log(`\nKey for "${data.name}" (id ${data.id}):\n\n  ${data.key}\n\n${data.note}`);
    break;
  }
  case "keys:list": {
    const { keys } = await call("GET", "/admin/keys");
    console.table(keys.map((k) => ({ id: k.id, name: k.name, prefix: k.key_prefix, limit: k.daily_limit, sent_24h: k.sent_24h, last_used: k.last_used_at, revoked: k.revoked_at ?? "" })));
    break;
  }
  case "keys:revoke": {
    if (!arg) throw new Error("Usage: keys:revoke <id>");
    console.log(await call("DELETE", `/admin/keys/${arg}`));
    break;
  }
  case "logs": {
    const qs = new URLSearchParams();
    if (values.limit) qs.set("limit", values.limit);
    if (values.source) qs.set("source", values.source);
    const { logs } = await call("GET", `/admin/logs?${qs}`);
    console.table(logs.map((l) => ({ id: l.id, at: l.created_at, source: l.source, to: JSON.parse(l.to_addrs).to.join(", "), subject: l.subject.slice(0, 40), status: l.status, error: (l.error ?? "").slice(0, 60) })));
    break;
  }
  case "test": {
    if (!arg) throw new Error("Usage: test <to>");
    const data = await call("POST", "/admin/send", {
      to: arg,
      subject: values.subject ?? "Mailer test",
      text: `This is a test email from your mailer Worker, sent at ${new Date().toISOString()}.`,
      html: `<p>This is a test email from your <strong>mailer</strong> Worker.</p><p>Sent at ${new Date().toISOString()}.</p>`,
    });
    console.log("Sent:", data);
    break;
  }
  default:
    console.log("Commands: keys:create <name> | keys:list | keys:revoke <id> | logs | test <to>");
}
