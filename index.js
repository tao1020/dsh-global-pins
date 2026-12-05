// Mutations use the same Host business operations as the sidebar; no workspace
// membership or permission data is written by this plugin.
import { SessionSearchIndex } from "./search.js";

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
/** Delay the first pass so start-up work is not slowed by a full read. */
const FIRST_PASS_DELAY_MS = 2_000;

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
  if (typeof host !== "string" || host === "") return false;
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

export function apply(ctx) {
  ctx.effect(() =>
    ctx.tools.register({
      name: "global_pins_manage",
      description:
        "Pin, unpin, archive or restore a session; create or rename a workspace; rename a session. Pinning never changes workspace membership. Archive refuses running work rather than stopping it. Returns the committed result. Fork creates a child at the latest completed turn without automatic migration, navigation or title increment. Sorting is a browser-only view preference.",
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

  // Conversation index: keeps a copy of every stored session's user/assistant
  // text so the search field can substring-match CJK phrases and archived
  // sessions, which the built-in session-query index cannot.
  const index = new SessionSearchIndex(ctx.sessionPersistence);
  ctx.effect(() => {
    const controller = new AbortController();
    const first = setTimeout(
      () => void index.refresh(controller.signal),
      FIRST_PASS_DELAY_MS,
    );
    const timer = setInterval(
      () => void index.refresh(controller.signal),
      REFRESH_INTERVAL_MS,
    );
    first.unref?.();
    timer.unref?.();
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(timer);
    };
  });

  ctx.effect(() =>
    ctx.webServer.register({
      kind: "exact",
      path: SEARCH_ENDPOINT,
      handler: (request, response) => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405, { allow: "GET, HEAD" });
          response.end();
          return;
        }
        if (!trustedLocalRequest(request)) {
          sendJson(response, 403, {
            ok: false,
            error: "search endpoint accepts loopback same-origin requests only",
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
        const query = url.searchParams.get("q") ?? "";
        const limit = Number(url.searchParams.get("limit") ?? "20");
        const state = index.state;
        const found = index.search(query, limit);
        if (request.method === "HEAD") {
          response.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end();
          return;
        }
        sendJson(response, 200, {
          ok: true,
          state: state.phase,
          indexed: state.indexed,
          total: state.total,
          chars: state.chars,
          error: state.error,
          items: found.items,
          hits: found.total,
          truncated: found.truncated,
        });
      },
    }),
  );
}
