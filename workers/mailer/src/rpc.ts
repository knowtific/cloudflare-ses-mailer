// Public contract of the mailer's RPC entrypoint. Keep this file free of Env and runtime
// imports: other Workers in this repo import these types directly.

/** What callers send, over HTTP (JSON body) or the service binding. */
export interface SendInput {
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string | string[];
  /** Defaults to DEFAULT_FROM. Must be on an allowed domain. */
  from?: string;
  subject: string;
  html?: string;
  text?: string;
  /** Repeating a send with the same key returns the first result instead of sending again. */
  idempotency_key?: string;
}

export interface SendResult {
  id: number;
  message_id: string;
  deduplicated: boolean;
}

export type MailerResult = ({ ok: true } & SendResult) | { ok: false; status: number; code: string; error: string };

export interface MailerRpc {
  send(input: SendInput, opts?: { source?: string }): Promise<MailerResult>;
}
