/**
 * TypeSafe's API v1 as this connector calls it, served on this machine (`127.0.0.1`).
 * Every key, model name and classification answer here is invented.
 */
import { Option, Record as Rec, Schema } from "effect";

export const API_KEY = "typesafe-contract-test-key-0123456789";
export const MODEL = "jev-latest";
/** Words returned in upstream error bodies, which no connector response may echo. */
export const LEAK = "internal upstream detail from TypeSafe";

export type Json = Readonly<Record<string, unknown>>;

/** An object decoded from JSON, where a field can be null. */
export const wire = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)));

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
}

export interface ClassificationFixture {
  readonly model: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly usage: { readonly input_tokens: number; readonly output_tokens: number };
}

export const defaultClassificationFixture = (model = "jev-version") => ({
  model,
  answers: {
    relevant: { type: "noul", noul: 0.97 },
    route: { type: "choice", choice: "keep", confidence: 0.83, probabilities: { keep: 0.83, revise: 0.17 } },
  },
  usage: { input_tokens: 24, output_tokens: 2 },
});

export class FakeTypeSafe {
  seen: Array<Seen> = [];
  /** API keys currently accepted by the fake server. Remove a key to simulate revocation (HTTP 401). */
  validKeys = new Set<string>([API_KEY]);
  /** Model names returned by `GET /v1/models`. */
  models: ReadonlyArray<string> = [MODEL];
  /** Default JSON payload returned by `POST /v1/systemone`. */
  classificationFixture: ClassificationFixture = defaultClassificationFixture();
  /** Per-route overrides keyed by `"<METHOD> <PATH>"`, such as `"POST /v1/systemone"`. */
  answers = new Map<string, (request: Seen) => Response | Promise<Response>>();
  /** Global override applied to every request regardless of path or authorization. */
  maybeEveryCall: Option.Option<(request: Seen) => Response | Promise<Response>> = Option.none();

  private readonly server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const seen: Seen = {
        method: request.method,
        path: pathname,
        query: Object.fromEntries(searchParams),
        headers,
        rawBody: await request.text(),
      };
      this.seen.push(seen);
      const maybeOwn = Option.fromUndefinedOr(this.answers.get(`${seen.method} ${seen.path}`));
      if (Option.isSome(maybeOwn)) return await maybeOwn.value(seen);
      if (Option.isSome(this.maybeEveryCall)) return await this.maybeEveryCall.value(seen);
      return this.answer(seen);
    },
  });

  /** Base URL including `/v1`, suitable for `TYPESAFE_API_URL`. */
  get address(): string {
    return `${this.server.url.origin}/v1`;
  }

  get origin(): string {
    return this.server.url.origin;
  }

  stop(): Promise<void> {
    return this.server.stop(true);
  }

  sent(method: string, path: string): ReadonlyArray<Seen> {
    return this.seen.filter((request) => request.method === method && request.path === path);
  }

  private isAuthorized(headers: Readonly<Record<string, string>>): boolean {
    const maybeAuth = Rec.get(headers, "authorization");
    return Option.exists(maybeAuth, (value) => value.startsWith("Bearer ") && this.validKeys.has(value.slice("Bearer ".length)));
  }

  private answer(request: Seen): Response {
    if (!this.isAuthorized(request.headers)) {
      return Response.json({ error: `${LEAK} ${API_KEY}` }, { status: 401 });
    }
    if (request.method === "GET" && request.path === "/v1/models") {
      return Response.json({ models: this.models.map((name) => ({ name })) });
    }
    if (request.method === "POST" && request.path === "/v1/systemone") {
      return Response.json(this.classificationFixture);
    }
    return Response.json({ error: `unexpected ${request.method} ${request.path}` }, { status: 404 });
  }
}
