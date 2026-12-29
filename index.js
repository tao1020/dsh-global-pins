// Mutations use the same Host business operations as the sidebar; no workspace
// membership or permission data is written by this plugin.
import {
  SessionSearchIndex,
  SEARCH_ORIGINS,
  readableLog,
  searchCacheDir,
  needsSupplement,
} from "./search.js";
import {
  provider,
  searchNative,
  mergeResults,
  snippetContext,
  within,
} from "./native-search.js";
import {
  createSettingsStore,
  SETTINGS_LIMITS,
  SettingsError,
} from "./settings.js";
import { startPinExpiry } from "./pin-expiry.js";

export const inject = [
  "tools",
  "workspaceController",
  "sessionController",
  "sessionPersistence",
  "webServer",
];

export const SEARCH_ENDPOINT = "/api/local-global-pins/search";

/** How often the conversation index looks for new or changed sessions. */
const REFRESH_INTERVAL_MS = 20_000;
const SUPPLEMENT_IDLE_MS = 5 * 60_000;
/** Delay the first pass so start-up work is not slowed by a full read. */
const FIRST_PASS_DELAY_MS = 2_000;

/**
 * Largest settings document the sidebar may persist, in encoded bytes. The
 * store owns this limit, so the route rejects exactly what the store would and
 * never a document the store could still save.
 */
export const MAX_SETTINGS_BYTES = SETTINGS_LIMITS.documentBytes;
/** Room for the JSON envelope around one settings document. */
const MAX_BODY_BYTES = MAX_SETTINGS_BYTES + 4 * 1024;
const MAX_ID_CHARS = 256;
const MAX_REVISION_CHARS = 256;
const MAX_OFFSET = 100_000;
/** The index clamps to this range too; the write route rejects instead. */
const MAX_SEARCH_LIMIT = 50;
const MAX_QUERY_CHARS = 512;
const MAX_SEARCH_IDS = 5_000;
const MAX_SEARCH_BODY_BYTES = 512 * 1024;

function isLoopback(address) {
  if (typeof address !== "string") return false;
  return (
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.") ||
    address.startsWith("::ffff:127.")
  );
}

/**
 * The `Host` header must itself name the loopback interface. Without that, a
 * DNS-rebinding page served from an attacker domain resolves to 127.0.0.1 and
 * then presents a matching `Origin`, so the socket address alone would let it
 * read conversations and settings.
 */
function isLoopbackHost(host) {
  let name;
  try {
    name = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  if (name === "localhost") return true;
  return isLoopback(name.replace(/^\[|\]$/gu, ""));
}

/**
 * Same-origin, loopback-only guard for the read endpoint. The route serves
 * conversation text, so it must not answer requests from another origin or
 * from a network interface.
 */
function trustedLocalRequest(request) {
  if (!isLoopback(request.socket?.remoteAddress)) return false;
  const site = request.headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "same-origin" && site !== "none")
    return false;
  const host = request.headers.host;
  if (typeof host !== "string" || host === "" || !isLoopbackHost(host))
    return false;
  const origin = request.headers.origin;
  if (typeof origin !== "string" || origin === "") return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function sendStatus(response, statusCode, headers = {}) {
  response.writeHead(statusCode, headers);
  response.end();
}

/** A rejected request whose status code the route returns verbatim. */
class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read a request body, refusing anything past `limit` before it is buffered
 * whole. The declared length is checked first so an oversized upload never
 * reaches memory.
 */
function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const declared = Number(request.headers?.["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      fail(new HttpError(413, "request body is too large"));
      return;
    }
    const chunks = [];
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new HttpError(413, "request body is too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", (error) => fail(error));
  });
}

/**
 * The settings write body: `{settings, revision}` and nothing else. The
 * caller's revision is an optimistic-concurrency check, so a stale sidebar
 * overwrite becomes 409 instead of silently replacing a newer choice.
 */
function readSettingsWrite(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "body must be JSON");
  }
  if (!isPlainObject(body)) throw new HttpError(400, "body must be an object");
  for (const key of Object.keys(body)) {
    if (key !== "settings" && key !== "revision")
      throw new HttpError(400, `unexpected parameter: ${key}`);
  }
  if (!isPlainObject(body.settings))
    throw new HttpError(400, "settings must be an object");
  if (typeof body.revision !== "string")
    throw new HttpError(400, "revision must be a string");
  if (body.revision.length > MAX_REVISION_CHARS)
    throw new HttpError(400, "revision is too long");
  if (
    Buffer.byteLength(JSON.stringify(body.settings), "utf8") >
    MAX_SETTINGS_BYTES
  )
    throw new HttpError(413, "settings are too large");
  return { settings: body.settings, revision: body.revision };
}

/**
 * The browser-side write guard. JSON parsing and a custom header are enough to
 * force a CORS preflight, so a cross-site page cannot reach either POST route
 * even before the Origin check runs.
 */
function requireSidebarWrite(request) {
  const type = String(request.headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    throw new HttpError(415, "writes require application/json");
  if (request.headers["x-global-pins"] !== "1")
    throw new HttpError(403, "missing X-Global-Pins: 1");
}

/**
 * The filtered search body: `{q, limit?, ids}`. `ids` is required and an empty
 * array means "no session qualifies" — it is never treated as no filter, so a
 * client that filtered everything out cannot receive the whole index.
 */
function readSearchRequest(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "body must be JSON");
  }
  if (!isPlainObject(body)) throw new HttpError(400, "body must be an object");
  for (const key of Object.keys(body)) {
    if (key !== "q" && key !== "limit" && key !== "ids")
      throw new HttpError(400, `unexpected parameter: ${key}`);
  }
  const query = body.q ?? "";
  if (typeof query !== "string") throw new HttpError(400, "q must be a string");
  if (query.length > MAX_QUERY_CHARS) throw new HttpError(400, "q is too long");
  let limit = 20;
  if (body.limit !== undefined) {
    if (
      !Number.isInteger(body.limit) ||
      body.limit < 1 ||
      body.limit > MAX_SEARCH_LIMIT
    )
      throw new HttpError(
        400,
        `limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}`,
      );
    limit = body.limit;
  }
  const ids = body.ids;
  if (!Array.isArray(ids))
    throw new HttpError(400, "ids must be an array of session ids");
  if (ids.length > MAX_SEARCH_IDS)
    throw new HttpError(400, `ids must hold at most ${MAX_SEARCH_IDS} entries`);
  for (const id of ids) {
    if (typeof id !== "string" || id === "" || id.length > MAX_ID_CHARS)
      throw new HttpError(
        400,
        `every id must be a non-empty string of at most ${MAX_ID_CHARS} characters`,
      );
  }
  return { query, limit, ids };
}

function readSessionId(url) {
  const id = url.searchParams.get("id") ?? "";
  if (id === "") throw new HttpError(400, "id is required");
  if (id.length > MAX_ID_CHARS) throw new HttpError(400, "id is too long");
  if (id === "." || id === ".." || /[\\/\0]/u.test(id) || !id.trim())
    throw new HttpError(400, "invalid session id");
  return id;
}

function readOffset(url) {
  const raw = url.searchParams.get("offset");
  if (raw === null || raw === "") return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_OFFSET)
    throw new HttpError(400, "offset must be a non-negative integer");
  return value;
}

function requireIndexMethod(index, name) {
  if (typeof index?.[name] !== "function")
    throw new HttpError(501, `${name} is not supported by this host`);
  return index[name].bind(index);
}

/**
 * Translate the store's typed failures into a status code and a body. A stale
 * revision is 409 (the client reloads and retries), an invalid or oversized
 * document is the client's 400/413, and a damaged or busy store is 5xx.
 */
function settingsFailure(error) {
  if (!(error instanceof SettingsError)) return null;
  switch (error.code) {
    case "conflict":
      return {
        statusCode: 409,
        error: "settings revision conflict",
        revision: error.revision,
      };
    case "too-large":
      return { statusCode: 413, error: "settings are too large" };
    case "invalid":
      return { statusCode: 400, error: "settings are not valid" };
    case "corrupt":
      return {
        statusCode: 500,
        error: "settings document is corrupt",
        revision: error.revision,
      };
    case "locked":
      return { statusCode: 503, error: "settings are busy; retry" };
    default:
      return null;
  }
}

const fields = {
  pin: ["sessionId"],
  unpin: ["sessionId"],
  archive: ["sessionId"],
  restore: ["sessionId"],
  fork: ["sessionId"],
  createWorkspace: ["path"],
  renameWorkspace: ["workspaceId", "title"],
  renameSession: ["sessionId", "title"],
};

function validate(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new TypeError("Expected an action object.");
  }
  if (!Object.hasOwn(fields, args.action))
    throw new TypeError("Unknown sidebar action.");
  const allowed = ["action", ...fields[args.action]];
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key))
      throw new TypeError(`Unexpected parameter: ${key}`);
  }
  for (const key of fields[args.action]) {
    if (typeof args[key] !== "string" || !args[key].trim()) {
      throw new TypeError(`${key} must be a non-empty string.`);
    }
  }
  return args;
}

// A native service can mount late, disappear or be replaced. Once seen, never
// resurrect the legacy disk cache during this plugin's lifetime.
function searchIndexes(ctx) {
  let nativeHost = false;
  let generation = new AbortController();
  let timer, idle, cache;
  function discard() {
    clearTimeout(idle);
    cache?.controller.abort();
    cache = undefined;
  }
  function mounted() {
    if (nativeHost) return;
    nativeHost = true;
    clearTimeout(timer);
    discard();
  }
  function current() {
    const value = provider(ctx);
    if (value !== undefined) mounted();
    if (nativeHost && !value) {
      discard();
      throw new HttpError(503, "session search unavailable");
    }
    return value;
  }
  function local() {
    return (cache ??= {
      index: new SessionSearchIndex(
        ctx.sessionPersistence,
        nativeHost ? { native: true } : { dir: searchCacheDir() },
      ),
      controller: new AbortController(),
      refreshing: false,
      refreshedAt: 0,
    });
  }
  function refresh(ids) {
    const pass = local();
    if (nativeHost) {
      clearTimeout(idle);
      idle = setTimeout(discard, SUPPLEMENT_IDLE_MS);
      idle.unref?.();
    }
    const stale =
      !pass.refreshedAt || Date.now() - pass.refreshedAt >= REFRESH_INTERVAL_MS;
    const expanded =
      pass.scope && (!ids || ids.some((id) => !pass.scope.has(id)));
    if (!pass.refreshing && (stale || expanded)) {
      // Keep one shared pass. During its freshness window, widen only to
      // previously requested ids so two palettes cannot evict each other.
      pass.scope = ids
        ? new Set(stale ? ids : [...pass.scope, ...ids])
        : undefined;
      pass.refreshing = true;
      void pass.index
        .refresh(pass.controller.signal, pass.scope)
        .finally(() => {
          pass.refreshing = false;
          if (stale) pass.refreshedAt = Date.now();
        });
    }
    return pass;
  }
  ctx.effect(() => {
    const warmLegacy = () => {
      if (provider(ctx) !== undefined) mounted();
      else if (!nativeHost) {
        refresh();
        timer = setTimeout(warmLegacy, REFRESH_INTERVAL_MS);
        timer.unref?.();
      }
    };
    if (provider(ctx) !== undefined) mounted();
    else {
      timer = setTimeout(warmLegacy, FIRST_PASS_DELAY_MS);
      timer.unref?.();
    }
    return () => {
      clearTimeout(timer);
      discard();
    };
  });
  ctx.inject?.(["sessionSearch"], (scope) => {
    mounted();
    // A replaced service may still finish a stream. Invalidate its requests
    // before the replacement can publish results or start a supplement.
    scope.effect(() => () => {
      generation.abort(new HttpError(503, "session search unavailable"));
      generation = new AbortController();
      discard();
    });
  });
  return {
    current,
    local,
    refresh,
    get signal() {
      return generation.signal;
    },
  };
}

export function apply(ctx) {
  ctx.effect(() =>
    ctx.tools.register({
      name: "global_pins_manage",
      description:
        "Pin, unpin, archive or restore a session; create or rename a workspace; rename a session. Pins expire after more than 5 days of inactivity without changing workspace membership. Archive refuses running work rather than stopping it. Returns the committed result. Fork creates a child at the latest completed turn without automatic migration, navigation or title increment. Sorting is a local view preference.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: Object.keys(fields) },
          sessionId: {
            type: "string",
            description: "Required for session actions.",
          },
          workspaceId: {
            type: "string",
            description: "Required for renameWorkspace.",
          },
          title: {
            type: "string",
            description: "Non-empty title for either rename action.",
          },
          path: {
            type: "string",
            description: "Existing directory path for createWorkspace.",
          },
        },
      },
      output: {
        schema: {
          type: "object",
          properties: {
            action: { type: "string" },
            result: { type: "object", additionalProperties: true },
          },
          required: ["action", "result"],
          additionalProperties: false,
        },
        render: (_args, value) => [
          { type: "text", text: JSON.stringify(value) },
        ],
      },
      async execute(input, exec) {
        const args = validate(input);
        exec.signal.throwIfAborted();
        const workspace = ctx.workspaceController;
        let result;
        // Do not catch business errors: the tool registry retains their reasons and
        // marks the call failed. In particular, do not retry archive with stopActivity.
        switch (args.action) {
          case "pin":
            result = await workspace.pinSession({ sessionId: args.sessionId });
            break;
          case "unpin":
            result = await workspace.unpinSession({
              sessionId: args.sessionId,
            });
            break;
          case "archive":
            result = await workspace.archiveSession({
              sessionId: args.sessionId,
            });
            break;
          case "restore":
            result = await workspace.unarchiveSession({
              sessionId: args.sessionId,
            });
            break;
          case "createWorkspace":
            result = await workspace.create({ path: args.path });
            break;
          case "renameWorkspace":
            result = await workspace.rename({
              workspaceId: args.workspaceId,
              title: args.title,
            });
            break;
          case "renameSession":
            result = await ctx.sessionController.rename({
              sessionId: args.sessionId,
              title: args.title,
            });
            break;
          case "fork":
            result = await ctx.sessionController.fork({
              sessionId: args.sessionId,
              allowMigration: false,
            });
            break;
        }
        return { action: args.action, result };
      },
    }),
  );

  ctx.effect(() => startPinExpiry(ctx));
  const indexes = searchIndexes(ctx);
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());

  const store = createSettingsStore();

  const handleSearch = async (request, response, url, signal, filter) => {
    const query = (filter?.query ?? url.searchParams.get("q") ?? "").trim();
    const limit =
      filter?.limit ??
      Math.max(
        1,
        Math.min(
          MAX_SEARCH_LIMIT,
          Math.trunc(Number(url.searchParams.get("limit"))) || 20,
        ),
      );
    const ids = filter?.ids;
    const options = ids ? { filter: { sessionIds: ids } } : {};
    signal.throwIfAborted();
    const native = indexes.current();
    let state;
    let found;
    const stream = request.headers.accept === "application/x-ndjson";
    const partial = (items) => {
      if (!stream) return;
      if (!response.headersSent)
        response.writeHead(200, {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store",
        });
      response.write(JSON.stringify({ items }) + "\n");
    };
    if (!native) {
      const { index } = indexes.refresh();
      state = index.state;
      found = index.search(query, limit, options);
    } else if (!query || ids?.length === 0) {
      state = { phase: "ready" };
      found = { items: [], truncated: false };
    } else {
      if (query.length > MAX_QUERY_CHARS || query.includes("\0"))
        throw new HttpError(400, "invalid search query");
      const result = await searchNative(
        native,
        {
          query,
          limit,
          ids,
          continuation: url.searchParams.get("retry") === "1",
        },
        signal,
        partial,
      );
      signal.throwIfAborted();
      indexes.current();
      const indexing =
        !result.complete && result.progress?.state === "indexing";
      state = {
        phase: indexing ? "building" : "ready",
        ...result.progress?.counts,
        incomplete: !result.complete && !indexing,
      };
      found = result;
      if (
        result.complete &&
        result.items.length < limit &&
        !result.truncated &&
        needsSupplement(query, result.items.length > 0)
      ) {
        const { index, refreshing } = indexes.refresh(ids);
        if (refreshing) {
          state = {
            phase: "building",
            indexed: index.state.indexed,
            total: index.state.total,
          };
        } else if (index.state.error) {
          state.incomplete = true;
        } else {
          found = mergeResults(
            result,
            index.search(query, limit, {
              ...options,
              fuzzy: !result.items.length,
            }),
            limit,
          );
          if (index.state.incomplete) state.incomplete = true;
        }
      }
    }
    const body = {
      ok: true,
      state: state.phase,
      indexed: state.indexed ?? 0,
      total: state.total ?? 0,
      chars: state.chars ?? 0,
      error: state.error ?? "",
      incomplete: state.incomplete,
      items: found.items,
      hits: found.total ?? found.items.length,
      truncated: found.truncated,
    };
    if (response.headersSent) response.end(JSON.stringify(body) + "\n");
    else sendJson(response, 200, body);
  };

  const handleSettingsRead = async (response) => {
    let current;
    try {
      current = await store.read();
    } catch (error) {
      const failure = settingsFailure(error);
      if (!failure) throw error;
      sendJson(response, failure.statusCode, {
        ok: false,
        error: failure.error,
        ...(failure.revision === undefined
          ? {}
          : { revision: failure.revision }),
      });
      return;
    }
    if (!isPlainObject(current) || typeof current.revision !== "string")
      throw new HttpError(500, "settings store returned an invalid document");
    sendJson(response, 200, {
      ok: true,
      revision: current.revision,
      settings: current.settings ?? null,
    });
  };

  const handleSettingsWrite = async (request, response) => {
    requireSidebarWrite(request);
    const { settings, revision } = readSettingsWrite(
      await readBody(request, MAX_BODY_BYTES),
    );
    let written;
    try {
      written = await store.write(settings, revision);
    } catch (error) {
      const failure = settingsFailure(error);
      if (!failure) throw error;
      sendJson(response, failure.statusCode, {
        ok: false,
        error: failure.error,
        ...(failure.revision === undefined
          ? {}
          : { revision: failure.revision }),
      });
      return;
    }
    if (!isPlainObject(written) || typeof written.revision !== "string")
      throw new HttpError(500, "settings store returned an invalid document");
    sendJson(response, 200, {
      ok: true,
      revision: written.revision,
      settings: isPlainObject(written.settings) ? written.settings : settings,
    });
  };

  const conversationSnapshot = async (id, signal) => {
    const snapshot = await ctx.sessionPersistence.stat(id, { signal });
    signal.throwIfAborted();
    const header = snapshot?.header;
    if (header?.id !== id || !SEARCH_ORIGINS.includes(header.origin ?? null))
      throw new HttpError(404, "session not found");
    return snapshot;
  };

  const conversation = async (id, signal, native, preview = false) => {
    if (!native) return indexes.local().index;
    const snapshot = await conversationSnapshot(id, signal);
    if (!readableLog(snapshot)) return null;
    return SessionSearchIndex.forSession(
      ctx.sessionPersistence,
      snapshot,
      signal,
      preview,
    );
  };

  const handlePreview = async (response, url, signal) => {
    const id = readSessionId(url);
    const index = await conversation(id, signal, indexes.current(), true);
    signal.throwIfAborted();
    const preview = index
      ? requireIndexMethod(index, "preview")(id)
      : { user: "", assistant: "" };
    if (!preview) throw new HttpError(404, "session not found");
    sendJson(response, 200, {
      ok: true,
      user: typeof preview.user === "string" ? preview.user : "",
      assistant: typeof preview.assistant === "string" ? preview.assistant : "",
    });
  };

  const handleContext = async (response, url, signal) => {
    const id = readSessionId(url);
    const query = url.searchParams.get("q")?.trim() ?? "";
    if (query.length > MAX_QUERY_CHARS || query.includes("\0"))
      throw new HttpError(400, "invalid search query");
    const offset = readOffset(url);
    const native = indexes.current();
    const index = await conversation(id, signal, native);
    signal.throwIfAborted();
    const found = index
      ? requireIndexMethod(index, "context")(id, query, offset)
      : query
        ? await snippetContext(native, id, query, offset, signal)
        : {};
    signal.throwIfAborted();
    if (!found) throw new HttpError(404, "session not found");
    sendJson(response, 200, {
      ok: true,
      messages: Array.isArray(found.messages) ? found.messages : [],
      index: Number.isInteger(found.index) ? found.index : -1,
      total: Number.isInteger(found.total) ? found.total : 0,
      seq: Number.isInteger(found.seq) && found.seq >= 0 ? found.seq : null,
      ...(found.truncated && { truncated: true }),
      ...(found.incomplete && { incomplete: true }),
    });
  };

  ctx.effect(() =>
    ctx.webServer.register({
      kind: "exact",
      path: SEARCH_ENDPOINT,
      handler: async (request, response) => {
        const connection = new AbortController();
        const cancel = () => connection.abort();
        response.once?.("close", cancel);
        const signal = AbortSignal.any([
          connection.signal,
          lifetime.signal,
          indexes.signal,
          AbortSignal.timeout(15_000),
        ]);
        try {
          const method = request.method ?? "GET";
          if (method !== "GET" && method !== "HEAD" && method !== "POST") {
            sendStatus(response, 405, { allow: "GET, HEAD, POST" });
            return;
          }
          if (!trustedLocalRequest(request)) {
            sendJson(response, 403, {
              ok: false,
              error:
                "search endpoint accepts loopback same-origin requests only",
            });
            return;
          }
          let url;
          try {
            url = new URL(request.url ?? "/", "http://localhost");
          } catch {
            sendJson(response, 400, {
              ok: false,
              error: "malformed request url",
            });
            return;
          }
          if (method === "HEAD") {
            sendStatus(response, 200, {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
            });
            return;
          }
          if (method === "POST") {
            const op = url.searchParams.get("op");
            if (op === "settings") {
              await handleSettingsWrite(request, response);
              return;
            }
            if (op === "search") {
              requireSidebarWrite(request);
              const filter = readSearchRequest(
                await readBody(request, MAX_SEARCH_BODY_BYTES),
              );
              await handleSearch(request, response, url, signal, filter);
              return;
            }
            sendJson(response, 404, {
              ok: false,
              error: "unknown operation",
            });
            return;
          }
          switch (url.searchParams.get("op") ?? "search") {
            case "search":
              await handleSearch(request, response, url, signal);
              return;
            case "within": {
              const id = readSessionId(url);
              const query = url.searchParams.get("q")?.trim();
              if (
                !query ||
                query.length > MAX_QUERY_CHARS ||
                query.includes("\0")
              )
                throw new HttpError(400, "invalid search query");
              const native = indexes.current();
              if (!native)
                throw new HttpError(501, "within search unavailable");
              await conversationSnapshot(id, signal);
              const result = await within(native, id, query, signal);
              signal.throwIfAborted();
              sendJson(response, 200, { ok: true, ...result });
              return;
            }
            case "settings":
              await handleSettingsRead(response);
              return;
            case "preview":
              await handlePreview(response, url, signal);
              return;
            case "context":
              await handleContext(response, url, signal);
              return;
            default:
              sendJson(response, 400, {
                ok: false,
                error: "unknown operation",
              });
          }
        } catch (error) {
          if (response.writableEnded || response.destroyed) return;
          if (response.headersSent) {
            response.end(
              JSON.stringify({ ok: false, error: "search interrupted" }) + "\n",
            );
            return;
          }
          if (signal.reason instanceof HttpError) error = signal.reason;
          if (error instanceof HttpError) {
            sendJson(response, error.statusCode, {
              ok: false,
              error: error.message,
            });
            return;
          }
          if (error?.code === "SESSION_SEARCH_SESSION_NOT_FOUND")
            return sendJson(response, 404, {
              ok: false,
              error: "session not found",
            });
          if (
            ["SESSION_SEARCH_DISABLED", "SESSION_SEARCH_CLOSED"].includes(
              error?.code,
            )
          )
            return sendJson(response, 503, {
              ok: false,
              error: "session search unavailable",
            });
          if (signal.reason?.name === "TimeoutError")
            return sendJson(response, 504, {
              ok: false,
              error: "session search timed out",
            });
          sendJson(response, 500, { ok: false, error: "internal error" });
        } finally {
          response.off?.("close", cancel);
        }
      },
    }),
  );
}
