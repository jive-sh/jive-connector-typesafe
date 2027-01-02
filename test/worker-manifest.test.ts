import { describe, expect, test } from "bun:test";
import { Array as Arr, Option } from "effect";
import { typeSafeIdentity } from "../src/client/index";
import {
  TYPESAFE_PRODUCTION_API_URL,
  TYPESAFE_PRODUCTION_HOST,
  evaluateClassifierCapacity,
  isValidTypeSafeApiKey,
  parseClassifierCapacityTarget,
  scrubTypeSafeSecrets,
  typeSafeApiUrlOf,
} from "../src/core/typesafe";
import { TYPESAFE_API_URL } from "../src/component/typesafe";
import {
  MAX_WORKER_ALLOWED_HOSTS,
  TYPESAFE_ALLOWED_HOST,
  TYPESAFE_ALLOWED_HOSTS,
  TYPESAFE_WORKER_MANIFEST,
  isAllowedTypeSafeHost,
  isPublicWorkerHostname,
} from "../src/worker-manifest";

const FORBIDDEN_MANIFEST_KEYS = ["bindings", "scriptName", "entrypoint", "readinessPath", "additionalModules"] as const;
const IMPORT_SPECIFIER_PATTERN = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;
const COMMENT_PATTERN = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

const stripComments = (source: string): string => source.replaceAll(COMMENT_PATTERN, "");

const importSpecifiersOf = (source: string): ReadonlyArray<string> => {
  const specifiers: Array<string> = [];
  for (const match of stripComments(source).matchAll(IMPORT_SPECIFIER_PATTERN)) {
    const maybeSpecifier = Arr.get(match, 1);
    if (Option.isSome(maybeSpecifier)) specifiers.push(maybeSpecifier.value);
  }
  return specifiers;
};

describe("TYPESAFE_WORKER_MANIFEST", () => {
  test("declares the locked Dynamic Worker manifest strictly from TypeSafe's production API host", () => {
    expect(TYPESAFE_API_URL).toBe(TYPESAFE_PRODUCTION_API_URL);
    expect(TYPESAFE_ALLOWED_HOST).toBe("api.typesafe.ai");
    expect(TYPESAFE_PRODUCTION_HOST).toBe("api.typesafe.ai");
    expect(TYPESAFE_ALLOWED_HOSTS).toEqual(["api.typesafe.ai"]);
    expect(TYPESAFE_WORKER_MANIFEST).toEqual({
      connector: typeSafeIdentity.system,
      mainModule: "dist/worker.mjs",
      compatibilityDate: "2026-01-01",
      allowedHosts: ["api.typesafe.ai"],
      allowDynamicConnectionHost: false,
    });
    expect(TYPESAFE_WORKER_MANIFEST.compatibilityDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const forbidden of FORBIDDEN_MANIFEST_KEYS) {
      expect(Object.hasOwn(TYPESAFE_WORKER_MANIFEST, forbidden)).toBe(false);
    }
  });

  test("enforces strict allowedHosts compliance (<= 64 unique public hostnames, no IPs, localhost, or wildcards)", () => {
    const hosts = TYPESAFE_WORKER_MANIFEST.allowedHosts;
    expect(hosts.length).toBeGreaterThanOrEqual(1);
    expect(hosts.length).toBeLessThanOrEqual(MAX_WORKER_ALLOWED_HOSTS);
    expect(new Set(hosts).size).toBe(hosts.length);
    for (const host of hosts) {
      expect(isPublicWorkerHostname(host)).toBe(true);
      expect(host.includes("*")).toBe(false);
    }

    expect(isAllowedTypeSafeHost("api.typesafe.ai")).toBe(true);
    for (const rejected of [
      "",
      " ",
      "API.TYPESAFE.AI",
      "*.typesafe.ai",
      "*",
      "localhost",
      "api.localhost",
      "api.internal",
      "api.local",
      "127.0.0.1",
      "169.254.169.254",
      "::1",
      "[::1]",
      "https://api.typesafe.ai",
      "api.typesafe.ai:443",
      "api.typesafe.ai/v1",
      "api.typesafe.ai\r\n",
      "other.typesafe.ai",
      "evil.example.com",
    ]) {
      expect(isAllowedTypeSafeHost(rejected)).toBe(false);
    }
  });
});

describe("runtime-neutral module boundary", () => {
  test("pure Worker manifest and core connector modules contain zero convex/* or _generated/* imports", async () => {
    const runtimeNeutralModules = [
      "../src/worker-manifest.ts",
      "../src/core/typesafe.ts",
      "../src/client/index.ts",
      "../src/component/typesafe.ts",
      "../src/component/credential.ts",
      "../src/component/system.ts",
    ] as const;

    for (const relativePath of runtimeNeutralModules) {
      const source = await Bun.file(new URL(relativePath, import.meta.url)).text();
      const specifiers = importSpecifiersOf(source);
      for (const specifier of specifiers) {
        expect(specifier === "convex" || specifier.startsWith("convex/")).toBe(false);
        expect(specifier.includes("_generated")).toBe(false);
      }
      expect(stripComments(source).includes("process.env")).toBe(false);
    }
  });
});

describe("pure TypeSafe core helpers", () => {
  test("typeSafeApiUrlOf resolves explicit URLs and defaults to production without reading process.env", () => {
    expect(typeSafeApiUrlOf(Option.none())).toBe("https://api.typesafe.ai/v1");
    expect(typeSafeApiUrlOf(Option.some("http://127.0.0.1:4000/v1"))).toBe("http://127.0.0.1:4000/v1");
  });

  test("isValidTypeSafeApiKey accepts printable ASCII keys and rejects empty, whitespace, or non-ASCII values", () => {
    expect(isValidTypeSafeApiKey("ts_live_abc123")).toBe(true);
    for (const invalid of ["", "key with space", "key\n", "key\r\nX-Injected: 1", "key-\u00e9"]) {
      expect(isValidTypeSafeApiKey(invalid)).toBe(false);
    }
  });

  test("parseClassifierCapacityTarget and evaluateClassifierCapacity match Convex capacity semantics", () => {
    expect(parseClassifierCapacityTarget({ id: "jev-latest", model: "jev-latest" })).toEqual(Option.some({ id: "jev-latest", reach: "jev-latest" }));
    expect(parseClassifierCapacityTarget({ id: "jev-latest", model: "jev-other" })).toEqual(Option.none());
    for (const invalid of ["", "*", "jev/latest", "jev latest", "../bad"]) {
      expect(parseClassifierCapacityTarget({ id: invalid, model: invalid })).toEqual(Option.none());
    }

    expect(evaluateClassifierCapacity({ maybeExpiresAt: Option.none(), nowMs: 1_000 })).toEqual({ available: true, windows: [] });
    expect(evaluateClassifierCapacity({ maybeExpiresAt: Option.some(2_000), nowMs: 1_000 })).toEqual({ available: true, windows: [] });
    expect(evaluateClassifierCapacity({ maybeExpiresAt: Option.some(1_000), nowMs: 1_000 })).toEqual({ available: false, windows: [] });
    expect(evaluateClassifierCapacity({ maybeExpiresAt: Option.some(500), nowMs: 1_000 })).toEqual({ available: false, windows: [] });
  });

  test("scrubTypeSafeSecrets redacts every non-empty secret occurrence", () => {
    expect(scrubTypeSafeSecrets("Bearer ts-secret-1 failed for ts-secret-1", ["ts-secret-1", ""])).toBe("Bearer [REDACTED] failed for [REDACTED]");
    expect(scrubTypeSafeSecrets("clean message", [])).toBe("clean message");
  });
});
