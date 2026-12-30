import { stringSetting } from "./setting-fields.js";
import {
  ProviderError,
  type ProviderContext,
  type ProviderErrorClass,
  type ProviderUsage,
} from "./types.js";
import { classifyStatus, postForJson } from "./vendor-http.js";

/**
 * One question to a service that speaks the OpenAI chat completions API: OpenAI
 * itself, OpenRouter, and the many that copied it.
 *
 * ## The plainest request
 *
 * `model` and `messages`, and nothing else. Every other parameter is refused
 * somewhere: `temperature` and `max_tokens` by OpenAI's reasoning models, a
 * strict JSON schema by many of the copies. So the shape of the answer is asked
 * for in words, read tolerantly, and checked by the adapter.
 *
 * ## What an answer can be
 *
 * - HTTP 200 does not mean it worked: OpenRouter reports a failure of the model
 *   behind it in the body, as `error` or as `choices[0].error`.
 * - `finish_reason: "length"` is an answer cut in the middle. It is refused
 *   whole: half a translation looks like a translation.
 * - A refusal comes as `message.refusal` or `finish_reason: "content_filter"`,
 *   and its words are not a suggestion.
 *
 * Sources: https://developers.openai.com/api/reference/resources/chat,
 * https://openrouter.ai/docs/api-reference/overview and `/errors`.
 */

export type ChatContent =
  string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

export interface ChatQuestion {
  what: string;
  /** The task. Ours, and the only part the model is told to obey. */
  instructions: string;
  /** The material. Data, kept in a message of its own. */
  material: ChatContent;
  defaultTimeoutMs: number;
  /** What to record when the service reports no usage. */
  unreportedUsage: (answer: string) => ProviderUsage;
}

export interface ChatAnswer {
  text: string;
  usage: ProviderUsage;
}

type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `<base>/chat/completions`, whether or not the base was pasted with it. */
export function chatCompletionsUrl(baseUrl: string | null): string | null {
  if (!baseUrl) return null;
  const base = baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/i, "");
  return `${base}/chat/completions`;
}

/**
 * This API's statuses. The shared reading first asks "is the vendor down?";
 * these are the ones it would get wrong. No credit left (402) is a refusal like
 * a spent quota, which OpenAI answers as 429. Whatever else is below 500 is the
 * configuration's or the request's, not an outage, and must not open the
 * breaker: a model or an address that does not exist (404), a request too large
 * (413), an address that has moved (a POST is never redirected).
 */
function classifyChatStatus(status: number): ProviderErrorClass {
  if (status === 402) return "rate_limited";
  if (status === 408) return "transient";
  const shared = classifyStatus(status);
  return shared === "provider_error" ? "invalid_request" : shared;
}

/** Tokens, as the service counted them; null when it did not say. */
function reportedUsage(body: Json): ProviderUsage | null {
  const usage = body.usage;
  if (!isObject(usage)) return null;
  const count = (name: string): number => {
    const value = usage[name];
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const units = count("total_tokens") || count("prompt_tokens") + count("completion_tokens");
  // Zero for an answered question is a service that fills the field in without
  // counting, not a free answer.
  return units > 0 ? { units: Math.round(units), unitKind: "tokens" } : null;
}

/** The text of a message: a string, or (rarely, on an answer) a list of parts. */
function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.filter(isObject).map((part) => part.text);
  const texts = parts.filter((text): text is string => typeof text === "string");
  return texts.length > 0 ? texts.join("") : null;
}

export async function askChat(
  question: ChatQuestion,
  context: ProviderContext,
): Promise<ChatAnswer> {
  const { what } = question;
  const model = stringSetting(context.settings, "model");
  if (!model) throw new ProviderError("invalid_request", `${what} model is not configured`);

  const raw = await postForJson({
    what,
    url: chatCompletionsUrl(stringSetting(context.settings, "baseUrl")),
    context,
    defaultTimeoutMs: question.defaultTimeoutMs,
    classify: classifyChatStatus,
    payload: {
      model,
      messages: [
        // `system` and not `developer`: OpenAI takes both, the copies only this.
        { role: "system", content: question.instructions },
        { role: "user", content: question.material },
      ],
    },
  });

  const body = isObject(raw) ? raw : {};
  const reported = reportedUsage(body);
  const failure = (errorClass: ProviderErrorClass, why: string, usage = reported) =>
    new ProviderError(errorClass, `${what} endpoint ${why}`, undefined, usage ?? undefined);

  const choices: unknown[] = Array.isArray(body.choices) ? body.choices : [];
  const choice = isObject(choices[0]) ? choices[0] : {};
  const error = body.error ?? choice.error;
  const finish = choice.finish_reason;
  if (error || finish === "error") {
    const code = isObject(error) ? Number(error.code) : NaN;
    // Its code only. The message beside it is the vendor's words.
    throw failure(
      code >= 400 && code < 600 ? classifyChatStatus(code) : "provider_error",
      "reported a failure in its answer",
    );
  }
  const message = choice.message;
  if (!isObject(message)) throw failure("provider_error", "returned no answer");

  const text = textOf(message.content);
  const usage = reported ?? question.unreportedUsage(text ?? "");
  // Neither is an outage: asked again, or asked of another vendor, it is paid
  // for twice.
  if (finish === "content_filter" || (typeof message.refusal === "string" && message.refusal)) {
    throw failure("invalid_request", "declined to answer", usage);
  }
  if (finish === "length") throw failure("invalid_request", "cut its answer short", usage);
  if (text === null) throw failure("provider_error", "returned an answer with no text", usage);
  return { text: withoutThinking(text), usage };
}

/** Some open models put their reasoning in front of the answer. */
function withoutThinking(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>/i, "").trim();
}

/** The answer was paid for and is not what was asked for. */
export function unusableAnswer(what: string, answer: ChatAnswer): ProviderError {
  return new ProviderError(
    "provider_error",
    `${what} endpoint did not answer in the shape asked for`,
    undefined,
    answer.usage,
  );
}

/**
 * The JSON object in an answer: the whole of it, or what stands inside a code
 * fence or between a sentence before and one after. Null when there is none.
 */
export function jsonObjectIn(text: string): Json | null {
  const fenced = /```[a-z]*\s*([\s\S]*?)```/i.exec(text)?.[1];
  const braced = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  for (const candidate of [text, fenced, braced]) {
    if (!candidate) continue;
    try {
      const value: unknown = JSON.parse(candidate);
      if (isObject(value)) return value;
    } catch {
      // Not this reading of it; the next is tried.
    }
  }
  return null;
}
