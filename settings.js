/**
 * Host-side preference store for Global Pins.
 *
 * The document holds sidebar preferences only: orderings, aliases, group
 * names, fold state and view options. It never holds conversation content, so
 * the file stays small and can live in a private directory.
 *
 * Layout: `<dir>/settings.json`, where `<dir>` defaults to
 * `$DSH_HOME/global-pins` and falls back to `~/.dsh/global-pins`. The directory
 * is created (and kept) at 0700, the document at 0600. A write serializes the
 * normalized document, writes it to a 0600 temporary file in the same
 * directory, fsyncs it and renames it over the target, so a crash leaves either
 * the previous document or the new one, never a partial file.
 *
 * Concurrency: every write takes a lock file (`settings.json.lock`, created
 * with `wx`) and then compares the revision of the document on disk with the
 * revision the caller last read. A mismatch fails with code `conflict` instead
 * of overwriting another client's change; the caller re-reads and retries. A
 * revision is `sha256:<hex>` of the stored bytes, so it names the exact
 * document and changes on every write.
 *
 * A document that does not parse, has the wrong shape or fails the schema is
 * reported as code `corrupt` together with its `revision`, and is left exactly
 * as it is. `write` refuses to replace it unless the caller passes that same
 * corrupt revision, so damage is never repaired by accident.
 *
 * Document shape: `{"version": 1, "settings": {...}}`. Only the fields listed
 * in `FIELDS` are accepted; unknown fields are rejected rather than dropped,
 * so a typo in a client can never silently persist. Object keys and list
 * entries named `__proto__`, `constructor` or `prototype` are rejected, and
 * the result is built from fresh objects, so a stored document cannot reach
 * `Object.prototype`.
 *
 * Field values: `mode`, `view` and `tab` are enumerated strings, `recentDays`
 * is one of 1/3/7/14/30, `colors` values are `#RRGGBB`, and the rest are
 * boolean flags, id strings (at most `MAX_ID_LENGTH` characters) or free-text
 * labels (at most `MAX_TEXT_LENGTH` characters). `orders` keys are a workspace
 * id or the literal `pins`; `fold`, `locked` and the other keyed fields accept
 * opaque ids, including group names such as `bucket:today` and
 * `custom:by-area`, so a colon is part of the name rather than a separator.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  open as openFile,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const FILE_NAME = "settings.json";
const LOCK_NAME = "settings.json.lock";
const TEMP_PREFIX = `.${FILE_NAME}.`;
const TEMP_SUFFIX = ".tmp";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const DOC_VERSION = 1;

/**
 * Revision reported for a document that does not exist yet; pass it to
 * `write` to create the first one.
 */
export const ABSENT_REVISION = "";
const CORRUPT_PREFIX = "corrupt:sha256:";

/** How long a write waits for another client's lock before giving up. */
const LOCK_TIMEOUT_MS = 5_000;
/** Base pause between lock attempts; a little jitter avoids lock-step. */
const LOCK_RETRY_MS = 15;
/**
 * A lock older than this is treated as left behind by a dead process. The
 * breaker cannot be perfectly atomic with the creator, but the window is tiny
 * and only a crashed writer can leave a lock that old.
 */
const LOCK_STALE_MS = 15_000;

/** Largest document accepted, in bytes. */
const MAX_DOCUMENT_BYTES = 256 * 1024;
/** Entries per record field (`orders`, `aliases`, ...). */
const MAX_RECORD_ENTRIES = 1_000;
/** Entries per list field (`groups`, `locked`, ...). */
const MAX_LIST_ENTRIES = 2_000;
/** Strings plus record keys across the whole document. */
const MAX_TOTAL_ITEMS = 20_000;
/** Longest workspace/session identifier accepted. */
const MAX_ID_LENGTH = 256;
/** Longest free-text value (alias, project name, color). */
const MAX_TEXT_LENGTH = 512;
/** Colours are stored as `#RRGGBB`; case is preserved as written. */
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Exported so a caller can reject oversized input before building it, and so
 * tests can assert the boundary without duplicating the numbers.
 */
export const SETTINGS_LIMITS = Object.freeze({
  documentBytes: MAX_DOCUMENT_BYTES,
  recordEntries: MAX_RECORD_ENTRIES,
  listEntries: MAX_LIST_ENTRIES,
  totalItems: MAX_TOTAL_ITEMS,
  idLength: MAX_ID_LENGTH,
  textLength: MAX_TEXT_LENGTH,
});

/** Field whitelist; a field absent from here cannot be stored. */
const FIELDS = {
  mode: { kind: "enum", values: ["manual", "recent", "hybrid"] },
  orders: { kind: "idLists" },
  aliases: { kind: "textMap" },
  projects: { kind: "textMap" },
  colors: { kind: "colorMap" },
  sessionProjects: { kind: "textMap" },
  memberships: { kind: "textMap" },
  groups: { kind: "idList" },
  locked: { kind: "idList" },
  workspaceOrder: { kind: "idList" },
  pinnedWorkspaces: { kind: "idList" },
  hiddenWorkspaces: { kind: "idList" },
  fold: { kind: "boolMap" },
  pinsOpen: { kind: "boolean" },
  showArchived: { kind: "boolean" },
  previews: { kind: "boolean" },
  view: { kind: "enum", values: ["flat", "project", "custom"] },
  recentDays: { kind: "enum", values: [1, 3, 7, 14, 30] },
  recentWorkdays: { kind: "boolean" },
  tab: { kind: "enum", values: ["pins", "recent"] },
  searchArchived: { kind: "boolean" },
};

/** Keys that would rewrite a prototype if they were used as assignments. */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Raised for every expected settings failure; `code` says which one. */
export class SettingsError extends Error {
  /**
   * @param {"invalid" | "conflict" | "corrupt" | "too-large" | "locked"} code
   * @param {string} message
   * @param {{ path?: string, revision?: string, expected?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "SettingsError";
    this.code = code;
    if (details.path !== undefined) this.path = details.path;
    if (details.revision !== undefined) this.revision = details.revision;
    if (details.expected !== undefined) this.expected = details.expected;
  }
}

function invalid(message) {
  return new SettingsError("invalid", message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function describePath(path) {
  return path === "" ? "settings" : path;
}

function assertKey(key, path) {
  if (UNSAFE_KEYS.has(key)) {
    throw invalid(`${describePath(path)}: unsafe key ${JSON.stringify(key)}`);
  }
  if (key.trim() === "") {
    throw invalid(`${describePath(path)}: keys must be non-empty strings`);
  }
  if (key.length > MAX_ID_LENGTH) {
    throw invalid(
      `${describePath(path)}: key exceeds ${MAX_ID_LENGTH} characters`,
    );
  }
}

function normalizeTextMap(value, path, check) {
  if (!isPlainObject(value)) {
    throw invalid(`${describePath(path)}: expected a plain object`);
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_RECORD_ENTRIES) {
    throw invalid(
      `${describePath(path)}: ${keys.length} entries exceed the limit of ${MAX_RECORD_ENTRIES}`,
    );
  }
  const result = {};
  for (const key of keys) {
    assertKey(key, path);
    const entry = value[key];
    if (typeof entry !== "string") {
      throw invalid(
        `${describePath(path)}[${JSON.stringify(key)}]: expected a string`,
      );
    }
    if (entry.length > MAX_TEXT_LENGTH) {
      throw invalid(
        `${describePath(path)}[${JSON.stringify(key)}]: exceeds ${MAX_TEXT_LENGTH} characters`,
      );
    }
    check?.(entry, `${describePath(path)}[${JSON.stringify(key)}]`);
    result[key] = entry;
  }
  return result;
}

function normalizeColorMap(value, path) {
  return normalizeTextMap(value, path, (entry, where) => {
    if (!COLOR_PATTERN.test(entry)) {
      throw invalid(`${where}: expected a #RRGGBB color`);
    }
  });
}

function normalizeIdList(value, path) {
  if (!Array.isArray(value)) {
    throw invalid(`${describePath(path)}: expected an array of id strings`);
  }
  if (value.length > MAX_LIST_ENTRIES) {
    throw invalid(
      `${describePath(path)}: ${value.length} entries exceed the limit of ${MAX_LIST_ENTRIES}`,
    );
  }
  const result = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string") {
      throw invalid(`${describePath(path)}[${index}]: expected an id string`);
    }
    if (entry.trim() === "") {
      throw invalid(
        `${describePath(path)}[${index}]: ids must be non-empty strings`,
      );
    }
    if (UNSAFE_KEYS.has(entry)) {
      throw invalid(
        `${describePath(path)}[${index}]: unsafe id ${JSON.stringify(entry)}`,
      );
    }
    if (entry.length > MAX_ID_LENGTH) {
      throw invalid(
        `${describePath(path)}[${index}]: exceeds ${MAX_ID_LENGTH} characters`,
      );
    }
    result.push(entry);
  }
  return result;
}

function normalizeIdLists(value, path) {
  if (!isPlainObject(value)) {
    throw invalid(`${describePath(path)}: expected a plain object`);
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_RECORD_ENTRIES) {
    throw invalid(
      `${describePath(path)}: ${keys.length} entries exceed the limit of ${MAX_RECORD_ENTRIES}`,
    );
  }
  const result = {};
  for (const key of keys) {
    assertKey(key, path);
    result[key] = normalizeIdList(
      value[key],
      `${path}[${JSON.stringify(key)}]`,
    );
  }
  return result;
}

function normalizeBoolMap(value, path) {
  if (!isPlainObject(value)) {
    throw invalid(`${describePath(path)}: expected a plain object`);
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_RECORD_ENTRIES) {
    throw invalid(
      `${describePath(path)}: ${keys.length} entries exceed the limit of ${MAX_RECORD_ENTRIES}`,
    );
  }
  const result = {};
  for (const key of keys) {
    assertKey(key, path);
    const entry = value[key];
    if (typeof entry !== "boolean") {
      throw invalid(
        `${describePath(path)}[${JSON.stringify(key)}]: expected a boolean`,
      );
    }
    result[key] = entry;
  }
  return result;
}

function normalizeField(spec, value, path) {
  switch (spec.kind) {
    case "enum":
      if (!spec.values.includes(value)) {
        throw invalid(
          `${describePath(path)}: expected one of ${spec.values
            .map((item) => JSON.stringify(item))
            .join(", ")}`,
        );
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") {
        throw invalid(`${describePath(path)}: expected a boolean`);
      }
      return value;
    case "textMap":
      return normalizeTextMap(value, path);
    case "colorMap":
      return normalizeColorMap(value, path);
    case "idList":
      return normalizeIdList(value, path);
    case "idLists":
      return normalizeIdLists(value, path);
    case "boolMap":
      return normalizeBoolMap(value, path);
    default:
      throw invalid(`${describePath(path)}: unsupported field kind`);
  }
}

/** Strings plus record keys; the measure the document limit is expressed in. */
function itemCost(value) {
  if (Array.isArray(value)) {
    return value.reduce((total, entry) => total + itemCost(entry), 0);
  }
  if (isPlainObject(value)) {
    let total = 0;
    for (const key of Object.keys(value)) {
      total += 1 + itemCost(value[key]);
    }
    return total;
  }
  return 1;
}

function normalizeSettings(input) {
  if (!isPlainObject(input)) {
    throw invalid("settings: expected a plain object");
  }
  const result = {};
  let items = 0;
  for (const key of Object.keys(input)) {
    if (UNSAFE_KEYS.has(key)) {
      throw invalid(`settings: unsafe field ${JSON.stringify(key)}`);
    }
    if (!Object.hasOwn(FIELDS, key)) {
      throw invalid(
        `settings: unknown field ${JSON.stringify(key)}; only sidebar preferences are stored`,
      );
    }
    const value = input[key];
    // `{ ...defaults, ...patch }` leaves holes; a hole is an absent field.
    if (value === undefined) continue;
    const normalized = normalizeField(FIELDS[key], value, `settings.${key}`);
    items += 1 + itemCost(normalized);
    result[key] = normalized;
  }
  if (items > MAX_TOTAL_ITEMS) {
    throw invalid(
      `settings: ${items} stored items exceed the limit of ${MAX_TOTAL_ITEMS}`,
    );
  }
  return result;
}

/** Stable key order keeps the bytes, and therefore the revision, repeatable. */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (isPlainObject(value)) {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      result[key] = sortKeys(value[key]);
    }
    return result;
  }
  return value;
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function revisionOf(bytes) {
  return `sha256:${digest(bytes)}`;
}

/**
 * Default directory: `$DSH_HOME/global-pins`, falling back to
 * `~/.dsh/global-pins` when `DSH_HOME` is unset or blank.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function settingsDir(env = process.env) {
  const configured =
    typeof env?.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  const home = configured === "" ? join(homedir(), ".dsh") : configured;
  return join(home, "global-pins");
}

/**
 * Open the settings store for one directory.
 *
 * @param {string} [dir] Directory holding `settings.json`; defaults to
 *   `settingsDir()`.
 * @returns {{
 *   read: () => Promise<{ revision: string, settings: object | null }>,
 *   write: (settings: object, revision: string) => Promise<{ revision: string, settings: object }>,
 * }}
 */
export function createSettingsStore(dir) {
  const target = dir === undefined || dir === null ? settingsDir() : dir;
  if (typeof target !== "string" || target.trim() === "") {
    throw new TypeError(
      "createSettingsStore(dir): dir must be a non-empty string.",
    );
  }
  const directory = resolve(target.trim());
  const file = join(directory, FILE_NAME);
  const lockPath = join(directory, LOCK_NAME);

  function corrupt(reason, bytes) {
    return new SettingsError(
      "corrupt",
      `${file} is not a valid settings document (${reason}); the file was left unchanged.`,
      { path: file, revision: `${CORRUPT_PREFIX}${digest(bytes)}` },
    );
  }

  function decode(bytes) {
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw corrupt(`file is larger than ${MAX_DOCUMENT_BYTES} bytes`, bytes);
    }
    let document;
    try {
      document = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw corrupt(`invalid JSON (${error.message})`, bytes);
    }
    if (!isPlainObject(document)) {
      throw corrupt("expected a JSON object", bytes);
    }
    const keys = Object.keys(document);
    if (
      keys.length !== 2 ||
      !Object.hasOwn(document, "version") ||
      !Object.hasOwn(document, "settings")
    ) {
      throw corrupt('expected exactly "version" and "settings"', bytes);
    }
    if (document.version !== DOC_VERSION) {
      throw corrupt(
        `unsupported version ${JSON.stringify(document.version)}`,
        bytes,
      );
    }
    let settings;
    try {
      settings = normalizeSettings(document.settings);
    } catch (error) {
      throw corrupt(`invalid settings: ${error.message}`, bytes);
    }
    return { revision: revisionOf(bytes), settings };
  }

  function encode(settings) {
    const body =
      JSON.stringify(
        { version: DOC_VERSION, settings: sortKeys(settings) },
        null,
        2,
      ) + "\n";
    const bytes = Buffer.from(body, "utf8");
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new SettingsError(
        "too-large",
        `settings serialize to ${bytes.length} bytes, over the limit of ${MAX_DOCUMENT_BYTES}; split the change or prune old ids.`,
        { path: file },
      );
    }
    return bytes;
  }

  async function read() {
    let bytes;
    try {
      bytes = await readFile(file);
    } catch (error) {
      // A missing document is a normal first run, not an error.
      if (error?.code === "ENOENT") {
        return { revision: ABSENT_REVISION, settings: null };
      }
      throw error;
    }
    return decode(bytes);
  }

  async function ensureDirectory() {
    await mkdir(directory, { recursive: true, mode: DIR_MODE });
    // `mkdir` honours the umask and leaves an existing directory untouched.
    await chmod(directory, DIR_MODE);
  }

  async function clearStaleLock() {
    try {
      const info = await stat(lockPath);
      if (Date.now() - info.mtimeMs < LOCK_STALE_MS) return;
      await unlink(lockPath);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  async function acquireLock() {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        const handle = await openFile(lockPath, "wx", FILE_MODE);
        return async () => {
          await handle.close().catch(() => {});
          await unlink(lockPath).catch(() => {});
        };
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      await clearStaleLock();
      if (Date.now() >= deadline) {
        throw new SettingsError(
          "locked",
          `${lockPath} is held by another client; the settings file was not changed.`,
          { path: lockPath },
        );
      }
      await delay(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
    }
  }

  async function syncDirectory() {
    let handle;
    try {
      handle = await openFile(directory, "r");
      await handle.sync();
    } catch {
      // Durability hint only; not every platform permits fsync on a directory.
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async function writeAtomically(bytes) {
    const temp = join(
      directory,
      `${TEMP_PREFIX}${process.pid}.${randomBytes(6).toString("hex")}${TEMP_SUFFIX}`,
    );
    let handle;
    try {
      handle = await openFile(temp, "wx", FILE_MODE);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await chmod(temp, FILE_MODE);
      await rename(temp, file);
    } catch (error) {
      await handle?.close().catch(() => {});
      await unlink(temp).catch(() => {});
      throw error;
    }
    await syncDirectory();
  }

  async function write(settings, revision) {
    if (typeof revision !== "string") {
      throw new TypeError(
        "write(settings, revision): revision must be the string returned by read().",
      );
    }
    const normalized = normalizeSettings(settings);
    // Serialize before taking the lock: bad input should not wait on a peer.
    const bytes = encode(normalized);
    await ensureDirectory();
    const release = await acquireLock();
    try {
      let current;
      try {
        current = await read();
      } catch (error) {
        // A damaged document is replaced only when the caller proves it saw
        // that exact damage: the revision from the `corrupt` error.
        const acknowledged =
          error instanceof SettingsError &&
          error.code === "corrupt" &&
          revision === error.revision;
        if (!acknowledged) throw error;
        current = null;
      }
      if (current !== null && current.revision !== revision) {
        throw new SettingsError(
          "conflict",
          `${file} changed since revision ${JSON.stringify(revision)} was read (current ${JSON.stringify(current.revision)}); reload and retry.`,
          { path: file, revision: current.revision, expected: revision },
        );
      }
      await writeAtomically(bytes);
      return { revision: revisionOf(bytes), settings: normalized };
    } finally {
      await release();
    }
  }

  return { read, write };
}
