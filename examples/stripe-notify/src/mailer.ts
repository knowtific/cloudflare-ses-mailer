import type { MailerRpc } from "../../../workers/mailer/src/rpc.ts";

/**
 * The MAILER service binding, typed with the mailer's RPC contract.
 * (Wrangler can only type the binding from the mailer's source, which would pull the
 * mailer's whole Env into this Worker's type-check; the shared contract avoids that.)
 */
export function mailer(env: Env): MailerRpc {
  return env.MAILER as unknown as MailerRpc;
}
