import { describe, expect, it } from "vitest";
import {
  InvalidApiBaseUrlError,
  validateApiBaseUrl,
  validateWebSocketBaseUrl,
} from "./apiUrl";

describe("validateApiBaseUrl", () => {
  it("accepts a valid https URL", () => {
    expect(validateApiBaseUrl("https://api.carbonscribe.io")).toBe(
      "https://api.carbonscribe.io",
    );
  });

  it("accepts http in non-production", () => {
    expect(
      validateApiBaseUrl("http://localhost:8080", { isProduction: false }),
    ).toBe("http://localhost:8080");
  });

  it("strips a trailing slash", () => {
    expect(validateApiBaseUrl("https://api.carbonscribe.io/")).toBe(
      "https://api.carbonscribe.io",
    );
  });

  it("rejects http in production", () => {
    expect(() =>
      validateApiBaseUrl("http://api.carbonscribe.io", { isProduction: true }),
    ).toThrow(InvalidApiBaseUrlError);
  });

  it("rejects an empty value", () => {
    expect(() => validateApiBaseUrl("  ", { isProduction: false })).toThrow(
      InvalidApiBaseUrlError,
    );
  });

  it("rejects a malformed URL", () => {
    expect(() =>
      validateApiBaseUrl("not a url", { isProduction: false }),
    ).toThrow(InvalidApiBaseUrlError);
  });

  it("rejects a non-http(s) scheme", () => {
    expect(() =>
      validateApiBaseUrl("ftp://api.carbonscribe.io", { isProduction: false }),
    ).toThrow(InvalidApiBaseUrlError);
  });
});

describe("validateWebSocketBaseUrl", () => {
  it("accepts wss in production", () => {
    expect(
      validateWebSocketBaseUrl("wss://api.carbonscribe.io/ws", {
        isProduction: true,
      }),
    ).toBe("wss://api.carbonscribe.io/ws");
  });

  it("rejects ws in production", () => {
    expect(() =>
      validateWebSocketBaseUrl("ws://api.carbonscribe.io/ws", {
        isProduction: true,
      }),
    ).toThrow(InvalidApiBaseUrlError);
  });

  it("accepts ws in non-production", () => {
    expect(
      validateWebSocketBaseUrl("ws://localhost:8080/ws", {
        isProduction: false,
      }),
    ).toBe("ws://localhost:8080/ws");
  });
});
