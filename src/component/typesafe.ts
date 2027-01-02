import { type Duration, Effect, Option, Record as Rec, Schema } from "effect";
import type { SystemFailure } from "jive-abstract-connector";
import type { ClassificationResult, ClassifierQuestion } from "jive-resource-provider-classifier";
import { TYPESAFE_PRODUCTION_API_URL } from "../core/typesafe";

export const TYPESAFE_API_URL = TYPESAFE_PRODUCTION_API_URL;
export const DEFAULT_TIMEOUT: Duration.Input = "20 seconds";
const Probability = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const ModelList = Schema.Struct({ models: Schema.Array(Schema.Struct({ name: Schema.String })) });
const Answer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("noul"), noul: Probability }),
  Schema.Struct({ type: Schema.Literal("choice"), choice: Schema.String, confidence: Probability, probabilities: Schema.Record(Schema.String, Probability) }),
]);
const Reply = Schema.Struct({
  model: Schema.String,
  answers: Schema.Record(Schema.String, Answer),
  usage: Schema.Struct({ input_tokens: Schema.Finite, output_tokens: Schema.Finite }),
});

/** `maybeCode` is one of the connector's `refusals` (system.ts), where one says why. */
export const failure = (message: string, maybeCode = Option.none<string>()): SystemFailure => ({ _tag: "SystemFailure", message, maybeCode });

/** The failure's code when TypeSafe no longer takes the API key. */
export const INVALID_KEY = "invalidKey";
const unavailable = (message: string): SystemFailure => failure(message, Option.some("unavailable"));

/** An address a token may be sent to: HTTPS, or this machine, where tests serve a fake. */
export const mayReceiveToken = (address: string): boolean => {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1");
};

/** Reads `endpoint`, or posts the body where there is one. */
const request = ({
  apiUrl,
  timeout,
  token,
  endpoint,
  maybeBody,
}: {
  readonly apiUrl: string;
  readonly timeout: Duration.Input;
  readonly token: string;
  readonly endpoint: "models" | "systemone";
  readonly maybeBody: Option.Option<string>;
}) => {
  if (!mayReceiveToken(apiUrl)) return Effect.fail(unavailable("TypeSafe's address isn't HTTPS, so nothing was sent"));
  const baseUrl = apiUrl.replace(/\/+$/, "");
  return Effect.tryPromise({
    try: async (signal) => {
      const headers = new Headers({ Authorization: `Bearer ${token}` });
      if (Option.isSome(maybeBody)) {
        headers.set("Content-Type", "application/json");
        headers.set("TypeSafe-Danger-Zone-Long-Context", "true");
      }
      const response = await fetch(`${baseUrl}/${endpoint}`, {
        headers,
        signal,
        redirect: "error",
        ...Option.match(maybeBody, { onNone: () => ({}), onSome: (body) => ({ method: "POST", body }) }),
      });
      return { status: response.status, text: await response.text() };
    },
    catch: () => unavailable("TypeSafe could not be reached"),
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(unavailable("TypeSafe did not respond in time")),
    }),
  );
};

const decode = <A>(schema: Schema.Decoder<A>, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(Effect.mapError(() => failure("TypeSafe returned an invalid response")));

export const models = Effect.fn("TypeSafe.models")(function* (token: string, apiUrl: string = TYPESAFE_API_URL, timeout: Duration.Input = DEFAULT_TIMEOUT) {
  const response = yield* request({ apiUrl, timeout, token, endpoint: "models", maybeBody: Option.none() });
  if (response.status !== 200) {
    const code = response.status === 401 ? INVALID_KEY : response.status === 403 ? "credential" : "unavailable";
    return yield* Effect.fail(failure(`TypeSafe model discovery failed (HTTP ${response.status})`, Option.some(code)));
  }
  const reply = yield* decode(ModelList, response.text);
  return reply.models.map(({ name }) => ({ id: name }));
});

export const classify = Effect.fn("TypeSafe.classify")(function* (input: {
  readonly apiUrl: string;
  readonly timeout: Duration.Input;
  readonly token: string;
  readonly id: string;
  readonly state: unknown;
  readonly questions: Readonly<Record<string, ClassifierQuestion>>;
}): Effect.fn.Return<ClassificationResult, SystemFailure> {
  const questions = Object.fromEntries(
    Object.entries(input.questions).map(([key, question]) => [key, question.type === "yesNo" ? { ...question, type: "noul" } : question]),
  );
  const body = yield* Effect.try({
    try: () => JSON.stringify({ model: input.id, state: input.state, questions }),
    catch: () => failure("classification state must be JSON serializable"),
  });
  const { apiUrl, timeout, token } = input;
  const response = yield* Effect.result(request({ apiUrl, timeout, token, endpoint: "systemone", maybeBody: Option.some(body) }));
  if (response._tag === "Failure") return { status: "unavailable", reason: response.failure.message };
  const { status, text } = response.success;
  if (status === 402) {
    return { status: "unavailable", reason: "TypeSafe classification is unavailable due to a billing issue (HTTP 402)" };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { status: "unavailable", reason: `TypeSafe classification is unavailable (HTTP ${status})` };
  }
  if (status === 400 && /unknown model/i.test(text)) {
    return { status: "unavailable", reason: "the requested model is currently unavailable from TypeSafe" };
  }
  if (status < 200 || status >= 300)
    return yield* Effect.fail(failure(`TypeSafe refused classification (HTTP ${status})`, status === 401 ? Option.some(INVALID_KEY) : Option.none()));

  const reply = yield* decode(Reply, text);
  const answers: Array<readonly [string, number | { choice: string; confidence: number; probabilities: Record<string, number> }]> = [];
  for (const [key, question] of Object.entries(input.questions)) {
    const maybeAnswer = Rec.get(reply.answers, key);
    if (Option.isNone(maybeAnswer)) return yield* Effect.fail(failure("TypeSafe returned an invalid answer for a classification question"));
    const answer = maybeAnswer.value;
    if (question.type === "yesNo" && answer.type === "noul") {
      answers.push([key, answer.noul]);
      continue;
    }
    if (
      question.type === "choice" &&
      answer.type === "choice" &&
      Object.hasOwn(question.criteria, answer.choice) &&
      Object.keys(question.criteria).length === Object.keys(answer.probabilities).length &&
      Object.keys(question.criteria).every((label) => Object.hasOwn(answer.probabilities, label))
    ) {
      answers.push([key, { choice: answer.choice, confidence: answer.confidence, probabilities: answer.probabilities }]);
      continue;
    }
    return yield* Effect.fail(failure("TypeSafe returned an invalid answer for a classification question"));
  }
  return {
    status: "classified",
    model: reply.model,
    answers: Object.fromEntries(answers),
    inputTokens: reply.usage.input_tokens,
    outputTokens: reply.usage.output_tokens,
  };
});
