// Environment handed to child processes (commands and git).
//
// The server's own environment holds its secrets (AUTH_API_KEYS, OTLP headers, tokens), and the
// people allowed to run commands do not necessarily hold those secrets: an editor who can run
// `node -e` would otherwise read the admin API key from process.env. Children therefore get an
// explicit allowlist, plus whatever the operator lists in COMMAND_ENV_PASSTHROUGH.

const BASE_NAMES = [
  // POSIX basics
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "TZ", "TMPDIR", "TMP", "TEMP", "CI", "NODE_ENV",
  // Windows basics
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERNAME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
  // Where toolchains live (paths, not secrets)
  "GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME", "JAVA_HOME", "DOTNET_ROOT", "VIRTUAL_ENV",
  "PYENV_ROOT", "NVM_DIR", "NVM_BIN", "NVM_INC", "VOLTA_HOME", "PNPM_HOME", "BUN_INSTALL", "COREPACK_HOME",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR"
];
const BASE_PREFIXES = ["LC_"];

// Never passed to children, not even when listed explicitly.
const ALWAYS_BLOCKED = [/^AUTH_/i, /^OTEL_EXPORTER_OTLP_HEADERS$/i];

export interface ChildEnvOptions {
  /** Extra variable names chosen by the operator (COMMAND_ENV_PASSTHROUGH). */
  passthrough?: readonly string[];
  /** Extra names this kind of child needs (for example SSH_AUTH_SOCK for git). */
  allow?: readonly string[];
  allowPrefixes?: readonly string[];
  /** Fixed values that win over the parent environment. */
  overrides?: Readonly<Record<string, string>>;
}

export function buildChildEnv(source: Readonly<Record<string, string | undefined>>, options: ChildEnvOptions = {}): Record<string, string> {
  const names = new Set([...BASE_NAMES, ...(options.allow ?? []), ...(options.passthrough ?? [])].map((name) => name.toUpperCase()));
  const prefixes = [...BASE_PREFIXES, ...(options.allowPrefixes ?? [])].map((prefix) => prefix.toUpperCase());

  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) {
      continue;
    }

    const upper = name.toUpperCase();
    if (ALWAYS_BLOCKED.some((pattern) => pattern.test(name))) {
      continue;
    }

    if (names.has(upper) || prefixes.some((prefix) => upper.startsWith(prefix))) {
      env[name] = value;
    }
  }

  return { ...env, ...options.overrides };
}
