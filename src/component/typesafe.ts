import { Effect, Option, Schema } from "effect";
import type { SystemFailure } from "jive-abstract-connector";
import type { ClassificationResult, ClassifierQuestion } from "jive-resource-provider-classifier";

const API = "https://api.typesafe.ai/v1";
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

export const failure = (message: string, code?: string): SystemFailure => ({
  _tag: "SystemFailure", message, maybeCode: Option.fromUndefinedOr(code),
});

/** The failure's code when TypeSafe no longer takes the API key. */
export const INVALID_KEY = "invalidKey";

const request = (token: string, endpoint: "models" | "systemone", body?: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const headers = new Headers({ Authorization: `Bearer ${token}` });
      if (body !== undefined) {
        headers.set("Content-Type", "application/json");
        headers.set("TypeSafe-Danger-Zone-Long-Context", "true");
      }
      const response = await fetch(`${API}/${endpoint}`, {
        headers, signal, redirect: "error",
        ...(body === undefined ? {} : { method: "POST", body }),
      });
      return { status: response.status, text: await response.text() };
    },
    catch: () => failure("TypeSafe could not be reached", "unavailable"),
  }).pipe(Effect.timeoutOrElse({
    duration: "20 seconds",
    orElse: () => Effect.fail(failure("TypeSafe did not respond in time", "unavailable")),
  }));

const decode = <A>(schema: Schema.Decoder<A>, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError(() => failure("TypeSafe returned an invalid response")),
  );

export const models = Effect.fn("TypeSafe.models")(function* (token: string) {
  const response = yield* request(token, "models");
  if (response.status !== 200) {
    const code = response.status === 401 ? INVALID_KEY : response.status === 403 ? "credential" : "unavailable";
    return yield* Effect.fail(failure(`TypeSafe model discovery failed (HTTP ${response.status})`, code));
  }
  const reply = yield* decode(ModelList, response.text);
  return reply.models.map(({ name }) => ({ id: name }));
});

export const classify = Effect.fn("TypeSafe.classify")(function* (input: {
  readonly token: string;
  readonly id: string;
  readonly state: unknown;
  readonly questions: Readonly<Record<string, ClassifierQuestion>>;
}): Effect.fn.Return<ClassificationResult, SystemFailure> {
  const questions = Object.fromEntries(Object.entries(input.questions).map(([key, question]) => [
    key, question.type === "yesNo" ? { ...question, type: "noul" } : question,
  ]));
  const body = yield* Effect.try({
    try: () => JSON.stringify({ model: input.id, state: input.state, questions }),
    catch: () => failure("classification state must be JSON serializable"),
  });
  const response = yield* Effect.result(request(input.token, "systemone", body));
  if (response._tag === "Failure") return { status: "unavailable", reason: response.failure.message };
  const { status, text } = response.success;
  if (status === 408 || status === 429 || status >= 500) {
    return { status: "unavailable", reason: `TypeSafe classification is unavailable (HTTP ${status})` };
  }
  if (status === 400 && /unknown model/i.test(text)) {
    return { status: "unavailable", reason: "the requested model is currently unavailable from TypeSafe" };
  }
  if (status < 200 || status >= 300) return yield* Effect.fail(failure(`TypeSafe refused classification (HTTP ${status})`, status === 401 ? INVALID_KEY : undefined));

  const reply = yield* decode(Reply, text);
  const answers: Array<readonly [string, number | { choice: string; confidence: number; probabilities: Record<string, number> }]> = [];
  for (const [key, question] of Object.entries(input.questions)) {
    const answer = Object.hasOwn(reply.answers, key) ? reply.answers[key] : undefined;
    if (question.type === "yesNo" && answer?.type === "noul") {
      answers.push([key, answer.noul]);
      continue;
    }
    if (question.type === "choice" && answer?.type === "choice"
      && Object.hasOwn(question.criteria, answer.choice)
      && Object.keys(question.criteria).length === Object.keys(answer.probabilities).length
      && Object.keys(question.criteria).every((label) => Object.hasOwn(answer.probabilities, label))) {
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
