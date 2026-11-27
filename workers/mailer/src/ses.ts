import { AwsClient } from "aws4fetch";

export interface SesMessage {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  html?: string;
  text?: string;
}

export class SesError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Sends one email through the SES v2 HTTP API and returns the SES message id. */
export async function sesSend(env: Env, msg: SesMessage): Promise<string> {
  const aws = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    region: env.AWS_REGION,
    service: "ses",
  });

  const body: Record<string, unknown> = {};
  if (msg.html !== undefined) body.Html = { Data: msg.html, Charset: "UTF-8" };
  if (msg.text !== undefined) body.Text = { Data: msg.text, Charset: "UTF-8" };

  const res = await aws.fetch(`https://email.${env.AWS_REGION}.amazonaws.com/v2/email/outbound-emails`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      FromEmailAddress: msg.from,
      Destination: {
        ToAddresses: msg.to,
        CcAddresses: msg.cc,
        BccAddresses: msg.bcc,
      },
      ReplyToAddresses: msg.replyTo,
      Content: {
        Simple: {
          Subject: { Data: msg.subject, Charset: "UTF-8" },
          Body: body,
        },
      },
    }),
  });

  const raw = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(raw);
  } catch {
    // SES occasionally returns non-JSON errors (e.g. from the edge); keep the raw text.
  }

  if (!res.ok) {
    const code = (res.headers.get("x-amzn-errortype") ?? "").split(":")[0] || undefined;
    const message = (data.message ?? data.Message ?? raw.slice(0, 500)) as string;
    throw new SesError(message || `SES returned ${res.status}`, res.status, code);
  }
  return data.MessageId as string;
}
