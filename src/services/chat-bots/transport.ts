/**
 * The one place a bot API is reached over the network (M81 T81.16).
 *
 * A request is `https://<host>/bot<token>/<method>`: the credential is in the
 * path. So the URL is built here, used once and never kept, logged or put in
 * an error, and what the rest of the module handles is the request as fields.
 * A test replaces the transport with recorded answers; no test reaches a
 * messenger.
 */

export interface ChatBotFile {
  /** The parameter the file is sent as: `photo`, `document`. */
  readonly field: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Buffer;
}

export interface ChatBotRequest {
  readonly host: string;
  readonly token: string;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly file?: ChatBotFile;
  readonly timeoutMs: number;
}

/** The HTTP status and the body as JSON, or null where it was not JSON. */
export interface ChatBotResponse {
  readonly status: number;
  readonly body: unknown;
}

export type ChatBotTransport = (request: ChatBotRequest) => Promise<ChatBotResponse>;

/** A parameter as a form field: text as it is, anything else as JSON. */
const formValue = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

const overHttps: ChatBotTransport = async (request) => {
  const url = `${request.host}/bot${request.token}/${request.method}`;
  let init: RequestInit;
  if (request.file) {
    // A file is uploaded as multipart, and only so: both messengers say it.
    const form = new FormData();
    for (const [name, value] of Object.entries(request.params)) {
      if (value !== undefined && value !== null) form.set(name, formValue(value));
    }
    form.set(
      request.file.field,
      new Blob([new Uint8Array(request.file.bytes)], { type: request.file.mimeType }),
      request.file.filename,
    );
    init = { method: "POST", body: form };
  } else {
    init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request.params),
    };
  }
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(request.timeoutMs) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // A gateway's HTML error page, or nothing: the status is the answer.
  }
  return { status: response.status, body };
};

let transport: ChatBotTransport = overHttps;

export function chatBotTransport(): ChatBotTransport {
  return transport;
}

/** Test seam: recorded answers in the network's place. Null puts the network back. */
export function setChatBotTransportForTests(next: ChatBotTransport | null): void {
  transport = next ?? overHttps;
}
