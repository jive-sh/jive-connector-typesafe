import { Option } from "effect";
import { isSafeId } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";

/**
 * Runtime-neutral TypeSafe core helpers shared by the Convex adapter and the upcoming Cloudflare Dynamic Worker
 * (`jive-abstract-connector#33`). Contains zero `convex/*` imports and zero `process.env` reads.
 */

export const TYPESAFE_PRODUCTION_API_URL = "https://api.typesafe.ai/v1";
export const TYPESAFE_PRODUCTION_HOST: string = new URL(TYPESAFE_PRODUCTION_API_URL).hostname;

const TYPESAFE_API_KEY_PATTERN = /^[!-~]+$/;

export interface ClassifierCapacityTarget {
  readonly id: string;
  readonly reach: string;
}

export interface ClassifierCapacity {
  readonly available: boolean;
  readonly windows: [];
}

/** Resolves an explicitly configured TypeSafe API base URL, falling back to TypeSafe's production API. */
export const typeSafeApiUrlOf = (maybeConfiguredUrl: Option.Option<string>): string => Option.getOrElse(maybeConfiguredUrl, () => TYPESAFE_PRODUCTION_API_URL);

/** Whether `value` is a printable non-whitespace ASCII API key accepted by TypeSafe bearer authentication. */
export const isValidTypeSafeApiKey = (value: string): boolean => TYPESAFE_API_KEY_PATTERN.test(value);

/**
 * Parses and validates a `classifiers.capacity` target without opening credentials or calling TypeSafe.
 * Returns none when `id` and `model` disagree or the model ID fails the classifier provider's safe ID checks.
 */
export const parseClassifierCapacityTarget = ({ id, model }: { readonly id: string; readonly model: string }): Option.Option<ClassifierCapacityTarget> => {
  if (id !== model) return Option.none();
  const type = classifier.resourceTypes.classifier;
  return Option.map(Option.filter(type.id.parseId(id), isSafeId), (parsed) => ({ id, reach: parsed.reach }));
};

/** Computes read-only capacity availability from an optional connection expiry timestamp. */
export const evaluateClassifierCapacity = ({
  maybeExpiresAt,
  nowMs,
}: {
  readonly maybeExpiresAt: Option.Option<number>;
  readonly nowMs: number;
}): ClassifierCapacity => {
  const isOver = Option.exists(maybeExpiresAt, (expiresAt) => expiresAt <= nowMs);
  return { available: !isOver, windows: [] };
};

/** Redacts any non-empty secret substrings from a text value before surfacing diagnostics. */
export const scrubTypeSafeSecrets = (text: string, secrets: ReadonlyArray<string>): string => {
  let scrubbed = text;
  for (const secret of secrets) {
    if (secret.length > 0) scrubbed = scrubbed.replaceAll(secret, "[REDACTED]");
  }
  return scrubbed;
};
