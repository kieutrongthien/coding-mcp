import { describe, expect, it } from "vitest";
import { buildChildEnv } from "../../src/core/child-env.js";

const parent = {
  PATH: "/usr/bin",
  HOME: "/home/me",
  LANG: "en_US.UTF-8",
  LC_ALL: "C",
  AUTH_API_KEYS: "supersecret:admin:a1",
  AUTH_HEADER_NAME: "x-api-key",
  OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer abc",
  GITHUB_TOKEN: "ghp_secret",
  MY_TOOL_HOME: "/opt/tool",
  GOPATH: "/go",
  SSH_AUTH_SOCK: "/tmp/agent.sock"
};

describe("buildChildEnv", () => {
  it("passes only the basic runtime variables and drops everything else, secrets included", () => {
    const env = buildChildEnv(parent);

    expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8", LC_ALL: "C", GOPATH: "/go" });
    expect(env).not.toHaveProperty("AUTH_API_KEYS");
    expect(env).not.toHaveProperty("OTEL_EXPORTER_OTLP_HEADERS");
    expect(env).not.toHaveProperty("GITHUB_TOKEN");
    expect(env).not.toHaveProperty("MY_TOOL_HOME");
    expect(env).not.toHaveProperty("SSH_AUTH_SOCK");
  });

  it("lets the operator pass additional variables by name", () => {
    const env = buildChildEnv(parent, { passthrough: ["MY_TOOL_HOME", "GITHUB_TOKEN"] });

    expect(env).toMatchObject({ MY_TOOL_HOME: "/opt/tool", GITHUB_TOKEN: "ghp_secret" });
  });

  it("never passes the server's own authentication settings, even when asked", () => {
    const env = buildChildEnv(parent, { passthrough: ["AUTH_API_KEYS", "AUTH_HEADER_NAME", "OTEL_EXPORTER_OTLP_HEADERS"] });

    expect(env).not.toHaveProperty("AUTH_API_KEYS");
    expect(env).not.toHaveProperty("AUTH_HEADER_NAME");
    expect(env).not.toHaveProperty("OTEL_EXPORTER_OTLP_HEADERS");
  });

  it("supports extra allowed variables and prefixes for specific tools", () => {
    const env = buildChildEnv({ ...parent, GIT_SSH_COMMAND: "ssh -i key" }, { allow: ["SSH_AUTH_SOCK"], allowPrefixes: ["GIT_"] });

    expect(env).toMatchObject({ SSH_AUTH_SOCK: "/tmp/agent.sock", GIT_SSH_COMMAND: "ssh -i key" });
  });

  it("applies fixed overrides last", () => {
    expect(buildChildEnv(parent, { overrides: { GIT_TERMINAL_PROMPT: "0", PATH: "/override" } })).toMatchObject({
      GIT_TERMINAL_PROMPT: "0",
      PATH: "/override"
    });
  });

  it("matches names case-insensitively, as Windows environments are", () => {
    expect(buildChildEnv({ Path: "C:\\bin", SystemRoot: "C:\\Windows", auth_api_keys: "x" })).toEqual({
      Path: "C:\\bin",
      SystemRoot: "C:\\Windows"
    });
  });

  it("skips variables without a value", () => {
    expect(buildChildEnv({ PATH: undefined, HOME: "/h" })).toEqual({ HOME: "/h" });
  });
});
