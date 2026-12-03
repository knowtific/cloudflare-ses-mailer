# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue: open the repository's
**Security** tab and choose **Report a vulnerability**. Include what you found, how to
reproduce it, and what an attacker could do with it.

We reply as soon as we can. Confirmed problems are fixed on `main`, and the advisory credits
you unless you prefer otherwise.

## Supported versions

Only the latest `main` is supported. Pull it and run `npm run deploy` to update your Worker.

## Scope

The mailer runs on your own Cloudflare account with your own Amazon SES credentials. In scope:
the `mailer` Worker (the `/v1/send` API, API-key checks, per-key limits and sender rules, the
admin API), the admin CLI, and the examples in `examples/`.

What it is built to protect:

- API keys are stored only as SHA-256 hashes; the admin token is compared in constant time.
- Subjects and addresses with line breaks are rejected (no header injection).
- Senders are limited to your allowed domains or addresses, per key if you want (no spoofing).
- SES credentials and other secrets live in Cloudflare Worker secrets and your local `.env`,
  never in the repository.

Out of scope: someone who already holds a valid API key, the admin token, or access to your
Cloudflare or AWS account. Revoke a leaked key with the CLI right away.
