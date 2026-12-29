window.__ModuleLoader__.load({
  id: "@local/global-pins",
  factory(require) {
    const React = require("react"),
      h = React.createElement;
    const KEY = "local.global-pins.v1";
    const COMMITTED = KEY + ":saved";
    // Host route that serves the plugin's own conversation index. It answers
    // loopback same-origin requests only; see index.js.
    const SEARCH_ENDPOINT = "/api/local-global-pins/search";
    // The conversation header sits in a different slot tree than the sidebar
    // palette, so this window event is how its button opens that palette.
    // How many working days the Recent tab keeps, counting today when today is
    // a working day.
    const RECENT_WORKDAYS = 3;
    // Local public holidays ("YYYY-MM-DD") and make-up working days. A listed
    // holiday counts as a rest day even on a weekday; a listed make-up counts as
    // a working day even on a weekend. Refresh the list once a year against the
    // State Council notice for the coming year.
    const HOLIDAYS = new Set([]);
    const MAKEUP_WORKDAYS = new Set([]);
    // Match the shipped IconPinOutlineRegular / IconPinFillRegular artwork.
    function pinIcon(pinned = false) {
      return h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          "aria-hidden": "true",
          focusable: "false",
          strokeWidth: 1,
        },
        h("path", {
          d: "M9.96976 1.70572L13.1554 3.93629L10.9019 8.12317L11.5158 11.605L10.7192 12.7427L2.52767 7.00693L3.3243 5.86922L6.80612 5.25528L9.96976 1.70572Z",
          stroke: "currentColor",
          strokeLinejoin: "round",
          fill: pinned ? "currentColor" : "none",
        }),
        h("path", {
          d: "M6.05285 9.47511C6.27284 9.16094 6.70586 9.08458 7.02003 9.30457C7.3342 9.52455 7.41055 9.95757 7.19057 10.2717L3.98587 14.4708L3.21223 13.9291L6.05285 9.47511Z",
          fill: "currentColor",
        }),
      );
    }
    // Shipped IconArchiveOutlineRegular, displayed at the native row size.
    function archiveIcon() {
      return h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          strokeWidth: 1,
          "aria-hidden": "true",
          focusable: "false",
        },
        ...[
          "M13.5 2.5H2.5C1.94772 2.5 1.5 2.94772 1.5 3.5V4.5C1.5 5.05228 1.94772 5.5 2.5 5.5H13.5C14.0523 5.5 14.5 5.05228 14.5 4.5V3.5C14.5 2.94772 14.0523 2.5 13.5 2.5Z",
          "M2.5 5.5V13.5C2.5 13.7652 2.60536 14.0196 2.79289 14.2071C2.98043 14.3946 3.23478 14.5 3.5 14.5H12.5C12.7652 14.5 13.0196 14.3946 13.2071 14.2071C13.3946 14.0196 13.5 13.7652 13.5 13.5V5.5",
          "M6.5 9.5H9.5",
        ].map((d) => h("path", { key: d, d, stroke: "currentColor" })),
      );
    }
    // Right-side running indicator; the CSS animation keeps the arc moving.
    function spinnerIcon() {
      return h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          "aria-hidden": "true",
          focusable: "false",
        },
        h("circle", {
          cx: 8,
          cy: 8,
          r: 6,
          stroke: "currentColor",
          strokeWidth: 1.5,
          opacity: 0.25,
        }),
        h("path", {
          d: "M8 2a6 6 0 0 1 6 6",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
        }),
      );
    }
    // Shipped magnifier artwork for the search trigger.
    function searchIcon() {
      return h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          strokeWidth: 1.2,
          "aria-hidden": "true",
          focusable: "false",
        },
        h("circle", {
          cx: 6.75,
          cy: 6.75,
          r: 4.25,
          stroke: "currentColor",
        }),
        h("path", {
          d: "M10.25 10.25L14 14",
          stroke: "currentColor",
          strokeLinecap: "round",
        }),
      );
    }
    // Target artwork for the jump-to-current-session trigger.
    function locateIcon() {
      return h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          strokeWidth: 1.2,
          "aria-hidden": "true",
          focusable: "false",
        },
        h("circle", {
          cx: 8,
          cy: 8,
          r: 4.25,
          stroke: "currentColor",
        }),
        h("path", {
          d: "M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15",
          stroke: "currentColor",
          strokeLinecap: "round",
        }),
      );
    }
    function reconcile(ids, saved = []) {
      const allowed = new Set(ids);
      return [...new Set([...saved.filter((id) => allowed.has(id)), ...ids])];
    }
    function move(ids, id, before) {
      if (!ids.includes(id) || id === before) return ids;
      const result = ids.filter((x) => x !== id);
      const index = result.indexOf(before);
      result.splice(index < 0 ? result.length : index, 0, id);
      return result;
    }
    function recent(ids, byId) {
      return byTime(ids, (id) => byId[id]?.updatedAt);
    }
    function byTime(ids, timestamp) {
      return [...ids].sort(
        (a, b) =>
          (timestamp(b) ?? 0) - (timestamp(a) ?? 0) || a.localeCompare(b),
      );
    }
    function dayKey(timestamp) {
      const date = new Date(timestamp);
      return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    }
    // The recent tab keeps the last RECENT_WORKDAYS working days, so a
    // conversation touched on Friday is still findable on Monday morning.
    function localDayStart(value) {
      const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value));
      if (parts)
        return new Date(
          Number(parts[1]),
          Number(parts[2]) - 1,
          Number(parts[3]),
        );
      const date = new Date(value);
      date.setHours(0, 0, 0, 0);
      return date;
    }
    function isoDay(value) {
      const date = new Date(value);
      const month = `${date.getMonth() + 1}`.padStart(2, "0");
      const day = `${date.getDate()}`.padStart(2, "0");
      return `${date.getFullYear()}-${month}-${day}`;
    }
    function isWorkday(date, calendar) {
      const key = isoDay(date.getTime());
      if ((calendar.makeups ?? MAKEUP_WORKDAYS).has(key)) return true;
      if ((calendar.holidays ?? HOLIDAYS).has(key)) return false;
      const weekday = date.getDay();
      return weekday !== 0 && weekday !== 6;
    }
    // Start of the window that holds the last `workdays` working days, today
    // included when today is one. Guarded so a long holiday run still ends.
    function recentWindowStart(day, workdays = RECENT_WORKDAYS, calendar = {}) {
      const cursor = localDayStart(day);
      let counted = 0;
      for (let step = 0; step < 90 && counted < workdays; step += 1) {
        if (isWorkday(cursor, calendar)) counted += 1;
        if (counted < workdays) cursor.setDate(cursor.getDate() - 1);
      }
      return cursor;
    }
    function withinRecentDays(timestamp, day, workdays = RECENT_WORKDAYS) {
      const start = recentWindowStart(day, workdays);
      const end = localDayStart(day);
      end.setDate(end.getDate() + 1);
      return timestamp >= start.getTime() && timestamp < end.getTime();
    }
    function reconcilePins(ids, saved = []) {
      const known = new Set(saved);
      return reconcile(ids, [...ids.filter((id) => !known.has(id)), ...saved]);
    }
    function partition(ids, pinned, archived) {
      const pins = new Set(pinned),
        archive = new Set(archived);
      return {
        pinned: ids.filter((id) => pins.has(id) && !archive.has(id)),
        ordinary: ids.filter((id) => !pins.has(id) || archive.has(id)),
      };
    }
    // Search text is folded once here so titles, workspace names and query
    // terms agree on case, full-width forms and spacing. Compacting drops every
    // separator so "Alpha  Release", "alpha-release" and "alpharelease" rank
    // as the same title while the original text is still what gets displayed.
    function normalizeSearch(value) {
      return String(value ?? "")
        .normalize("NFKC")
        .toLowerCase();
    }
    function compactSearch(value) {
      return normalizeSearch(value).replace(/[^\p{L}\p{N}]+/gu, "");
    }
    function includesAllTerms(text, terms) {
      const flat = normalizeSearch(text),
        compact = compactSearch(text);
      return terms.every((term) => {
        const normalized = normalizeSearch(term);
        if (normalized === "") return true;
        if (flat.includes(normalized)) return true;
        const piece = compactSearch(normalized);
        return piece !== "" && compact.includes(piece);
      });
    }
    // Higher is a better title match. The compact phrase comparison comes
    // first (exact, prefix, then anywhere); otherwise every query term found
    // in the title adds weight, with a bonus when the terms stay in order.
    function titleRelevance(titleText, terms, query) {
      const phrase = compactSearch(query),
        compact = compactSearch(titleText);
      if (phrase === "" || compact === "") return 0;
      if (compact === phrase) return 1200;
      if (compact.startsWith(phrase))
        return 1000 - Math.min(120, compact.length - phrase.length);
      const at = compact.indexOf(phrase);
      if (at >= 0) return 800 - Math.min(200, at);
      let score = 0,
        cursor = 0,
        ordered = true;
      for (const term of terms) {
        const piece = compactSearch(term);
        if (piece === "") continue;
        const position = compact.indexOf(piece);
        if (position < 0) continue;
        score += 60;
        if (compact.startsWith(piece)) score += 30;
        if (position < cursor) ordered = false;
        cursor = position + piece.length;
      }
      if (ordered && terms.length > 1) score += 20;
      return score;
    }
    // The Host may describe which field matched. A title-only hit must not
    // borrow the body snippet; "mixed" only satisfies the query across fields,
    // so it is a content hit. Older payloads have no `match`: a zero hit count
    // means the title matched and anything else is content.
    function searchMatchFlags(item) {
      const kind = item?.match;
      if (kind === "title") return { title: true, body: false };
      if (kind === "body") return { title: false, body: true };
      if (kind === "both") return { title: true, body: true };
      if (kind === "mixed") return { title: false, body: true };
      const hits = item?.hits;
      if (typeof hits !== "number" || !Number.isFinite(hits))
        return { title: false, body: true };
      return hits === 0
        ? { title: true, body: false }
        : { title: false, body: true };
    }
    // The chat view keys every rendered message by its conversation node key.
    // Search hits carry the session event seq of the matched message; map it
    // to the node key using the Chat view snapshot exposed by the Host.
    // User and steering nodes store the event seq on `data.seq`, while a
    // settled assistant step exposes the assistant/message seq on
    // `data.finalNode.seq` (its `anchorSeq` may point at the first visible
    // chunk instead). Hidden nodes are kept as a fallback.
    function chatNodeKeyForSeq(snapshot, seq) {
      if (
        !snapshot ||
        typeof seq !== "number" ||
        !Number.isInteger(seq) ||
        seq < 0
      )
        return "";
      const nodes = snapshot.nodes;
      if (!nodes) return "";
      const list =
        nodes instanceof Map
          ? nodes.values()
          : typeof nodes.values === "function"
            ? nodes.values()
            : Array.isArray(nodes)
              ? nodes
              : [];
      let hidden = "";
      for (const node of list) {
        if (!node || typeof node.key !== "string" || node.key === "") continue;
        let match = false;
        if (
          node.kind === "user" ||
          node.kind === "steering" ||
          node.kind === "context" ||
          node.kind === "turn-trigger"
        ) {
          match = Boolean(node.data) && node.data.seq === seq;
        } else if (node.kind === "assistant-step") {
          const final = node.data && node.data.finalNode;
          match = final ? final.seq === seq : node.anchorSeq === seq;
        }
        if (!match) continue;
        if (node.visibility !== "hidden") return node.key;
        if (!hidden) hidden = node.key;
      }
      return hidden;
    }
    // Scroll a freshly opened conversation to the message a search hit
    // quoted. Older history is pulled through the Host session API when the
    // message sits before the initial window. The chat snapshot maps the
    // event seq to the node key rendered as data-chat-node-key.
    let locateGeneration = 0;
    function pause(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function")
        return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }
    function conversationRoot(sessionId) {
      if (typeof document === "undefined") return null;
      const nodes = document.querySelectorAll("[data-conversation-session]");
      for (const node of nodes) {
        if (node.getAttribute("data-conversation-session") === sessionId)
          return node;
      }
      return null;
    }
    function hiddenAncestor(element, root) {
      let current = element;
      while (current && current !== root) {
        if (
          current.hidden === true ||
          (typeof current.hasAttribute === "function" &&
            current.hasAttribute("hidden"))
        )
          return current;
        current = current.parentElement;
      }
      return null;
    }
    function clearHighlight() {
      if (typeof CSS === "undefined" || !CSS || !CSS.highlights) return;
      try {
        CSS.highlights.delete("gp-find-hit");
      } catch {}
    }
    function highlightTermsIn(element, query) {
      if (
        typeof document === "undefined" ||
        typeof Highlight === "undefined" ||
        typeof CSS === "undefined" ||
        !CSS ||
        !CSS.highlights
      )
        return null;
      const terms = String(query || "")
        .toLowerCase()
        .split(/[\s\u3000]+/u)
        .filter(Boolean);
      if (terms.length === 0) return null;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const ranges = [];
      let textNode = walker.nextNode();
      while (textNode && ranges.length < 200) {
        const value = textNode.nodeValue || "";
        const lower = value.toLowerCase();
        for (const term of terms) {
          let at = lower.indexOf(term);
          while (at >= 0 && ranges.length < 200) {
            const range = document.createRange();
            range.setStart(textNode, at);
            range.setEnd(textNode, at + term.length);
            ranges.push(range);
            at = lower.indexOf(term, at + term.length);
          }
        }
        textNode = walker.nextNode();
      }
      if (ranges.length === 0) return null;
      try {
        CSS.highlights.set("gp-find-hit", new Highlight(...ranges));
      } catch {
        return null;
      }
      return ranges[0];
    }
    function navigationApi(ctx) {
      return {
        chatSnapshot(id) {
          const binding = ctx.sessions.binding(id);
          return binding
            ? ctx.uiConversation.binding(binding).target("chat").getSnapshot()
            : null;
        },
        async loadThrough(id, seq) {
          const session = ctx.sessions.binding(id)?.session;
          await session?.loadThrough?.(seq);
          return session?.getSnapshot?.()?.historyLoadStatus !== "error";
        },
      };
    }
    async function locateInConversation(
      api,
      id,
      seq,
      query,
      onFailure,
      signal,
    ) {
      const generation = ++locateGeneration;
      const active = () => !signal?.aborted && generation === locateGeneration;
      let timeout;
      try {
        const deadline = new Promise((resolve) => {
          timeout = setTimeout(() => resolve(false), 15000);
        });
        if (
          await Promise.race([
            revealMessage(api, id, seq, query, active),
            deadline,
          ])
        )
          return;
      } catch {
        // A rejected history request and a missing row have the same recovery.
      } finally {
        clearTimeout(timeout);
      }
      if (active()) {
        locateGeneration++;
        onFailure();
      }
    }
    async function revealMessage(api, id, seq, query, active) {
      if (
        typeof seq !== "number" ||
        !Number.isInteger(seq) ||
        seq < 0 ||
        typeof document === "undefined"
      )
        return false;
      const deadline = Date.now() + 15000;
      clearHighlight();
      let key = "";
      let lastLoad = 0;
      while (active() && Date.now() < deadline) {
        if (Date.now() - lastLoad > 200) {
          lastLoad = Date.now();
          if ((await api.loadThrough?.(id, seq)) === false) return false;
        }
        try {
          const found = chatNodeKeyForSeq(api.chatSnapshot?.(id), seq);
          if (found) {
            key = found;
            break;
          }
        } catch {}
        await pause(120);
      }
      if (!active() || !key) return false;
      let element = null;
      while (active() && Date.now() < deadline) {
        const root = conversationRoot(id);
        if (root) {
          element = root.querySelector(
            `[data-chat-node-key="${cssEscape(key)}"]`,
          );
          if (element) break;
        }
        await pause(100);
      }
      if (!active() || !element) return false;
      for (let attempt = 0; attempt < 15; attempt++) {
        const root = conversationRoot(id);
        const hidden = root ? hiddenAncestor(element, root) : null;
        if (!active()) return false;
        if (!hidden) break;
        try {
          hidden.dispatchEvent(new Event("beforematch"));
        } catch {}
        const toggle = hidden.parentElement?.querySelector?.(
          "button[data-turn-process]",
        );
        if (toggle && attempt > 3) {
          try {
            toggle.click();
          } catch {}
        }
        await pause(100);
      }
      const root = conversationRoot(id);
      if (
        !active() ||
        !element.isConnected ||
        !root ||
        root.contains?.(element) === false ||
        hiddenAncestor(element, root)
      )
        return false;
      try {
        element.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch {}
      const range = highlightTermsIn(element, query);
      if (range && typeof range.getBoundingClientRect === "function") {
        try {
          const rect = range.getBoundingClientRect();
          if (
            rect &&
            typeof window !== "undefined" &&
            window.innerHeight > 0 &&
            (rect.top < 48 || rect.bottom > window.innerHeight - 48)
          )
            window.scrollBy?.({
              top: rect.top - window.innerHeight / 2,
              behavior: "smooth",
            });
        } catch {}
      }
      try {
        element.setAttribute("data-gp-find-target", "true");
        setTimeout(() => {
          try {
            element.removeAttribute("data-gp-find-target");
          } catch {}
        }, 2600);
      } catch {}
      return true;
    }
    function clean(value) {
      const extra = {};
      for (const field of [
        "aliases",
        "projects",
        "colors",
        "sessionProjects",
        "memberships",
        "fold",
      ]) {
        if (value?.[field] && typeof value[field] === "object")
          extra[field] = Object.fromEntries(
            Object.entries(value[field]).filter(
              ([k, v]) =>
                !["__proto__", "constructor", "prototype"].includes(k) &&
                typeof v === (field === "fold" ? "boolean" : "string"),
            ),
          );
      }
      for (const field of [
        "groups",
        "locked",
        "workspaceOrder",
        "pinnedWorkspaces",
        "hiddenWorkspaces",
      ])
        if (Array.isArray(value?.[field]))
          extra[field] = [
            ...new Set(value[field].filter((x) => typeof x === "string")),
          ];
      for (const field of [
        "showArchived",
        "pinsOpen",
        "previews",
        "recentWorkdays",
        "searchArchived",
      ])
        if (typeof value?.[field] === "boolean") extra[field] = value[field];
      if (["flat", "project", "custom"].includes(value?.view))
        extra.view = value.view;
      if ([1, 3, 7, 14, 30].includes(value?.recentDays))
        extra.recentDays = value.recentDays;
      return {
        ...extra,
        mode: ["manual", "hybrid"].includes(value?.mode)
          ? value.mode
          : "recent",
        // Which header tab is open: pinned conversations or today's activity.
        tab: value?.tab === "recent" ? "recent" : "pins",
        orders: Object.fromEntries(
          Object.entries(value?.orders ?? {}).filter(
            ([k, v]) =>
              Array.isArray(v) && v.every((x) => typeof x === "string"),
          ),
        ),
      };
    }
    const stripNumber = (text) =>
      text.replace(/^\s*\d+\s*[-–—]\s*(?=\[[^\]]+\])/u, "");
    function shortName(name) {
      const parts = name.split(/[\s._/\\-]+/u).filter(Boolean);
      if (Array.from(name).length > 7 && parts.length > 1)
        return (
          parts
            .filter(
              (x) =>
                !["plugin", "service", "monorepo"].includes(x.toLowerCase()),
            )
            .map((x) => Array.from(x)[0])
            .join("")
            .slice(0, 6)
            .toUpperCase() || name
        );
      return Array.from(name)
        .slice(0, /\p{Script=Han}/u.test(name) ? 4 : 6)
        .join("");
    }
    // Keep shortName as the existing color and filter key, not the visible label.
    const badgeNames = new Map([
      ["dsh-session-title-format", ["DSH", "Title", "会话标题"]],
      ["dsh-global-pins", ["DSH", "Pins", "全局置顶"]],
      ["global-pins-plugin", ["DSH", "Pins", "全局置顶"]],
      ["tidb-management-service", ["TiDB", "Mgmt", "管理服务"]],
      ["clinic-ui", ["Clinic", "UI", "前端"]],
      ["app-delivery", ["App", "Delivery", "交付"]],
      ["serverless-service", ["Serverless"]],
    ]);
    function badgeLines(name, chinese) {
      const known = badgeNames.get(name.toLowerCase());
      if (known) return [known[0], known[chinese ? 2 : 1]].filter(Boolean);
      const parts = name.split(/[\s._/\\-]+/u).filter(Boolean);
      if (parts.length > 1 && /^(plugin|service|monorepo)$/i.test(parts.at(-1)))
        parts.pop();
      if (parts.length > 1) {
        const first = parts.shift();
        return [first.toLowerCase() === "dsh" ? "DSH" : first, parts.join("-")];
      }
      const word = parts[0] || name;
      const chars = Array.from(word);
      if (/\p{Script=Han}/u.test(word) && chars.length > 4)
        return [chars.slice(0, 4).join(""), chars.slice(4).join("")];
      return [word];
    }
    function tint(name) {
      let seed = 0;
      for (const c of name) seed = (seed * 31 + c.codePointAt(0)) >>> 0;
      const hue = seed % 360;
      const component = (n) => {
        const k = (n + hue / 30) % 12;
        return Math.round(
          255 * (0.51 - 0.22 * Math.max(-1, Math.min(k - 3, 9 - k, 1))),
        )
          .toString(16)
          .padStart(2, "0");
      };
      return "#" + [0, 8, 4].map(component).join("");
    }
    async function localData(op, suffix = "", body, signal) {
      const response = await fetch(`${SEARCH_ENDPOINT}?op=${op}${suffix}`, {
        signal,
        cache: "no-store",
        headers: {
          accept: "application/json",
          ...(body
            ? { "content-type": "application/json", "X-Global-Pins": "1" }
            : {}),
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
      const data = await response.json();
      if (!response.ok || !data.ok)
        throw Object.assign(new Error(data.error || String(response.status)), {
          status: response.status,
        });
      return data;
    }
    async function readSearchResponse(response, onBatch) {
      if (
        !response.headers
          ?.get("content-type")
          ?.startsWith("application/x-ndjson")
      )
        return response.json().catch(() => null);
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error("Incomplete search response");
          const lines = (buffer + value).split("\n");
          buffer = lines.pop();
          for (const line of lines) {
            const frame = JSON.parse(line);
            if (typeof frame.ok === "boolean") return frame;
            onBatch(frame.items);
          }
        }
      } finally {
        await reader.cancel();
      }
    }
    const en = {
      editWorkspace: "Edit workspace folders and name",
      locateFailed:
        "Could not locate the message. Load older messages and try again.",
      partialSearch: "Some history could not be searched",
      alias: "Alias",
      project: "Project",
      select: "Select",
      lock: "Keep first",
      unlock: "Release position",
      hybrid: "Fixed first, then recent",
      settings: "Settings",
      batchArchive:
        "Archive selected conversations? Active work will be skipped.",
      skipped: "Skipped / failed",
      done: "Completed",
      group: "Group",
      today: "Today",
      yesterday: "Yesterday",
      older: "Earlier",
      emptyWindow: "No recent conversations",
      flat: "Flat",
      custom: "Custom groups",
      onlyCurrent: "Only current workspace",
      hidden: "Hidden workspaces",
      preferences: "Preferences",
      newGroup: "New group",
      ungroup: "No group",
      preview: "Preview conversations",
      exportPrefs: "Export settings",
      importPrefs: "Import settings",
      syncError: "Settings not saved. Reload to retry.",
      hide: "Hide",
      fixed: "Fixed",
      waiting: "Waiting for input",
      failed: "Failed",
      pins: "Pinned",
      pinsTab: "Pins",
      pinExpiry:
        "After more than 5 days of inactivity, a conversation is unpinned. You can pin it again from its workspace.",
      recentTab: "Recent",
      activity: "Activity",
      activityEmpty: "Nothing waiting, failed, unread or running.",
      activitySummary:
        "{waiting} waiting · {failed} failed · {completed} unread · {running} running",
      switchBack: "Previous conversation",
      visited: "Recently opened in this window",
      quickRecent: "Recently updated conversations",
      clearQuickFilters: "Reset filters",
      editGone: "The conversation left this list. Rename canceled.",
      sidebarViews: "Conversation views",
      workspaces: "Workspaces",
      collapseAll: "Collapse all",
      expandAll: "Expand all",
      recent: "Last updated",
      recentSessions: "Recent",
      manual: "Manual order",
      empty: "Pin a conversation or drag it here.",
      emptyRecent: "No conversations in the last 3 working days",
      searchOpen: "Search session titles and messages",
      findOpen: "Find in this conversation",
      findPlaceholder: "Find in conversation history",
      findNone: "No matches",
      findPrev: "Previous match",
      findNext: "Next match",
      findClose: "Close find",
      findMore: "Load older messages",
      findLoading: "Loading older messages…",
      findMoreNone: "No older history is left to load.",
      findFailed: "Could not load older messages",
      findHint: "Enter next · Shift+Enter previous · Esc close",
      searchEntry: "Search",
      searchPlaceholder: "Search titles, messages or session IDs",
      searching: "Searching session history…",
      noMatches: "No matching sessions",
      noMatchesHint: "Try fewer words or check the Archived switch.",
      searchEmptyTitle: "Find a conversation",
      searchEmptyHint: "Type to search session titles and messages.",
      searchResults: "{n} conversations",
      searchScopeNote: "ID prefix: 6+ characters",
      clearSearch: "Clear search",
      searchMore: "Message results truncated. Narrow your search.",
      searchNext: "Show {n} more",
      searchRetry: "Retry message search",
      searchId: "Session ID",
      searchRestoring: "Restoring conversation…",
      searchFailed: "Search failed",
      restoreFailed: "Restore failed",
      groupSessions: "Title or ID matches",
      groupWorkspaces: "Workspaces",
      groupContent: "Message matches",
      searchTabs: "Result categories",
      tabAll: "All",
      tabSessions: "Titles",
      tabWorkspaces: "Workspaces",
      tabContent: "Messages",
      emptyTab: "No matches in this category",
      matchTitle: "Title",
      matchBody: "Message",
      matchBoth: "Title + message",
      matchWorkspace: "Workspace",
      searchIndexing: "Reading stored conversations… {i}/{n}",
      searchIndexingFirst: "Reading stored conversations…",
      searchArchived: "Archived",
      searchArchivedHint: "Also search archived conversations",
      chipArchived: "Archived",
      searchHint: "↑↓ select · Enter open · Esc close",
      searchTabHint: "Tab to categories, then ← →",
      timeJustNow: "just now",
      timeMinutes: "{n}m ago",
      timeHours: "{n}h ago",
      timeDays: "{n}d ago",
      locate: "Jump to current session",
      new: "New session",
      add: "Add workspace",
      pin: "Pin",
      unpin: "Unpin",
      archive: "Archive",
      restore: "Restore",
      rename: "Rename",
      fork: "Fork session",
      markRead: "Mark as read",
      markUnread: "Mark as unread",
      dismissReply: "Dismiss in this window",
      copySessionId: "Copy Session ID",
      sessionIdCopied: "Session ID copied",
      sessionIdCopyFailed: "Copy failed. Try again.",
      readingFailed: "Could not confirm reading state. Try again.",
      forkRequiresOpen:
        "Open the original session to complete migration before creating a branch.",
      forkFailed: "Could not fork the session. Try again.",
      navigateWorkspace: "Go to workspace",
      more: "Actions",
      sort: "Sort, view, and settings",
      untitled: "Untitled",
      ungrouped: "Ungrouped",
      archived: "Show archived",
      up: "Move up",
      down: "Move down",
      cancel: "Cancel",
      save: "Save",
      path: "Workspace folder path",
      delete:
        "Remove workspace registration? Files and conversations are retained.",
      remove: "Remove workspace",
      failure: "Operation failed",
      loading: "Loading…",
      completed: "Completed (unread)",
      running: "Running",
      archiveActive: "This conversation is still active",
      archiveActiveNote:
        "Archiving stops and deletes the items above; a deleted scheduled task cannot be restored.",
      archiveAndStop: "Archive and stop",
      activityTurn: "A turn is still running",
      unsaved: "Changes not saved. Export before reloading.",
      retrySave: "Retry",
      reloadSettings: "Reload from disk",
      discardChanges: "Discard unsaved changes and load settings from disk?",
      installationDirectory: "DSH updates can replace files in this installation folder. Add it as a workspace anyway?",
      approval: "Waiting for approval",
      question: "Waiting for an answer",
      planReview: "Waiting for plan review",
      workdays: "3 working days",
      days: "{n} days",
      activitySchedule: "Scheduled task",
      activityJob: "Background task",
      activitySubagent: "Running subagent",
      activityOther: "Active work",
      invalidOrder: "Invalid saved order",
      orderChanged:
        "Order changed during the operation. Pin state saved; drag again to reorder.",
    };
    const zh = {
      editWorkspace: "编辑工作区目录和名称",
      locateFailed: "未能定位原消息，请加载更早的消息后重试。",
      partialSearch: "部分历史记录未能检索",
      alias: "别名",
      project: "项目",
      select: "多选",
      lock: "固定在前",
      unlock: "解除固定",
      hybrid: "固定优先，其余按最近更新",
      settings: "插件设置",
      batchArchive: "归档所选会话？有未结束活动的会话会自动跳过。",
      skipped: "跳过或失败",
      done: "已处理",
      group: "分组",
      today: "今天",
      yesterday: "昨天",
      older: "更早",
      emptyWindow: "这段时间没有最近会话",
      flat: "平铺",
      custom: "自定义分组",
      onlyCurrent: "仅展开当前工作区",
      hidden: "隐藏的工作区",
      preferences: "偏好设置",
      newGroup: "新建分组",
      ungroup: "未分组",
      preview: "悬停预览会话",
      exportPrefs: "导出设置",
      importPrefs: "导入设置",
      syncError: "设置未保存，请刷新后重试。",
      hide: "隐藏",
      fixed: "固定",
      waiting: "等待处理",
      failed: "执行失败",
      pins: "全局置顶",
      pinsTab: "置顶",
      pinExpiry:
        "超过 5 天没有活动的会话会自动取消置顶，可在原工作区重新置顶。",
      recentTab: "最近",
      activity: "动态",
      activityEmpty: "暂无待处理、失败、未读或运行中的会话",
      activitySummary:
        "{waiting} 待处理 · {failed} 失败 · {completed} 未读 · {running} 运行中",
      switchBack: "返回上一个会话",
      visited: "本窗口最近打开",
      quickRecent: "最近更新的会话",
      clearQuickFilters: "重置筛选",
      editGone: "会话已不在此列表，已取消改名。",
      sidebarViews: "会话视图",
      workspaces: "工作区",
      collapseAll: "全部收起",
      expandAll: "全部展开",
      recent: "最近更新",
      recentSessions: "最近会话",
      manual: "手动排序",
      empty: "把会话拖到这里即可置顶。",
      emptyRecent: "最近三个工作日还没有会话活动",
      searchOpen: "搜索会话标题和消息",
      findOpen: "在会话中查找",
      findPlaceholder: "在会话历史中查找",
      findNone: "没有匹配",
      findPrev: "上一处",
      findNext: "下一处",
      findClose: "关闭查找",
      findMore: "加载更早的消息",
      findLoading: "正在加载更早的消息…",
      findMoreNone: "没有更早的历史可以加载了。",
      findFailed: "加载更早的消息失败",
      findHint: "Enter 下一处 · Shift+Enter 上一处 · Esc 关闭",
      searchEntry: "搜索",
      searchPlaceholder: "搜索标题、消息或会话 ID",
      searching: "正在搜索会话历史…",
      noMatches: "无匹配会话",
      noMatchesHint: "试试减少关键词，或检查“含归档”开关。",
      searchEmptyTitle: "找一段会话",
      searchEmptyHint: "输入关键词，搜索会话标题和消息正文。",
      searchResults: "{n} 个会话",
      searchScopeNote: "会话 ID 前缀至少 6 位",
      clearSearch: "清空搜索",
      searchMore: "正文结果未全部显示，请缩小搜索范围。",
      searchNext: "再显示 {n} 条",
      searchRetry: "重试正文搜索",
      searchId: "会话 ID",
      searchRestoring: "正在恢复会话…",
      searchFailed: "搜索失败",
      restoreFailed: "恢复失败",
      groupSessions: "标题或 ID 命中",
      groupWorkspaces: "工作区",
      groupContent: "正文命中",
      searchTabs: "结果分类",
      tabAll: "全部",
      tabSessions: "标题",
      tabWorkspaces: "工作区",
      tabContent: "正文",
      emptyTab: "这个分类下没有匹配",
      matchTitle: "标题",
      matchBody: "正文",
      matchBoth: "标题 + 正文",
      matchWorkspace: "工作区",
      searchIndexing: "正在读取全部会话（{i}/{n}）…",
      searchIndexingFirst: "正在读取全部会话…",
      searchArchived: "含归档",
      searchArchivedHint: "同时搜索已归档的会话",
      chipArchived: "归档",
      searchHint: "↑↓ 选择 · Enter 打开 · Esc 关闭",
      searchTabHint: "Tab 到分类栏后用 ← → 切换",
      timeJustNow: "刚刚",
      timeMinutes: "{n} 分钟前",
      timeHours: "{n} 小时前",
      timeDays: "{n} 天前",
      locate: "定位当前会话",
      new: "新会话",
      add: "添加工作区",
      pin: "置顶",
      unpin: "取消置顶",
      archive: "归档",
      restore: "恢复",
      rename: "重命名",
      fork: "分叉会话",
      markRead: "标为已读",
      markUnread: "标为未读",
      dismissReply: "清除本窗口的提醒",
      copySessionId: "复制 Session ID",
      sessionIdCopied: "Session ID 已复制",
      sessionIdCopyFailed: "复制失败，请重试",
      readingFailed: "未能确认阅读状态，请重试",
      forkRequiresOpen: "请先打开原会话完成迁移，再创建分支",
      forkFailed: "无法分叉会话，请重试",
      navigateWorkspace: "导航到对应工作区",
      more: "操作",
      sort: "排序、视图与设置",
      untitled: "未命名",
      ungrouped: "未分组",
      archived: "显示归档",
      up: "上移",
      down: "下移",
      cancel: "取消",
      save: "保存",
      path: "工作区文件夹路径",
      delete: "移除工作区登记？文件和会话会保留。",
      remove: "移除工作区",
      failure: "操作失败",
      loading: "加载中…",
      completed: "已完成（未读）",
      running: "运行中",
      archiveActive: "该会话还有未结束的活动",
      archiveActiveNote:
        "归档会立即停止并删除上面这些活动；被删除的定时任务无法恢复。",
      archiveAndStop: "归档并停止",
      activityTurn: "有一轮对话正在运行",
      unsaved: "修改未保存。重新读取前可先导出设置。",
      retrySave: "重试",
      reloadSettings: "重新读取",
      discardChanges: "放弃未保存的修改，重新读取磁盘设置？",
      installationDirectory: "这个文件夹位于 DSH 安装目录内，更新时里面的文件可能被覆盖。仍要添加为工作区吗？",
      approval: "等待审批",
      question: "等待回答",
      planReview: "等待确认计划",
      workdays: "3 个工作日",
      days: "{n} 天",
      activitySchedule: "定时任务",
      activityJob: "后台任务",
      activitySubagent: "子代理正在运行",
      activityOther: "活动",
      invalidOrder: "保存的排序数据无效",
      orderChanged: "操作期间排序已变化。置顶状态已保存，请重新拖拽排序。",
    };
    // Desktop can show window material behind the sidebar. A second coat of
    // the sidebar fill is not the same color. Keep navigation out of the list
    // scroller so it needs neither a painted backdrop nor a sticky offset.
    const css = `.gp{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;overflow:auto;padding:4px 4px 0;font:inherit;color:var(--gp-ink);container-type:inline-size;background:transparent;color-scheme:inherit;
--gp-ink:var(--dsw-alias-label-primary,CanvasText);
--gp-project-width:clamp(36px,19%,52px);
--gp-muted:color-mix(in oklab,var(--gp-ink) 72%,transparent);
--gp-line:color-mix(in oklab,var(--gp-ink) 12%,transparent);
--gp-line-strong:color-mix(in oklab,var(--gp-ink) 20%,transparent);
--gp-well:color-mix(in oklab,var(--gp-ink) 5%,transparent);
--gp-hover:color-mix(in oklab,var(--gp-ink) 7%,transparent);
--gp-selected:color-mix(in oklab,var(--gp-ink) 10%,transparent);
--gp-accent:var(--dsw-alias-brand-primary,Highlight)}
.gp{font-size:13px}
.gp-scroll{flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable;scroll-padding-block:4px 8px;padding:4px 4px 12px;isolation:isolate}
.gp>:is(.gp-error,.gp-note,.gp-menu,.gp-bulk){flex:none;margin-inline:4px}
.gp :where(button,input,select){font:inherit;color:inherit;box-sizing:border-box}
.gp :where(button){cursor:pointer;background:transparent;border:0;border-radius:8px;padding:6px}
.gp :where(button:enabled):hover,.gp-row:hover{background:var(--gp-hover)}
.gp .gp-title:hover{background:transparent}
.gp :where(button,input,select):focus-visible{outline:2px solid var(--gp-accent);outline-offset:1px}
.gp :where(input,select){max-width:100%;background:var(--dsw-alias-bg-base);border:1px solid var(--gp-line);border-radius:7px;padding:5px 7px}
.gp-header{margin:8px 0 4px;display:flex;align-items:center;gap:4px;background:transparent;border:0;padding:0 4px}
.gp-header strong{flex:1;min-width:0;font-size:12px;font-weight:600;color:var(--gp-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-section{margin-top:2px;padding:0 4px}
.gp-below-shortcuts .gp-section{margin-top:12px;padding-top:8px;border-top:1px solid var(--gp-line)}
.gp-group .gp-header strong{color:var(--gp-ink)}
.gp-workspace-toggle{display:flex;align-items:center;gap:6px;flex:1;min-width:0;min-height:30px;padding:3px 6px 3px 2px;text-align:left}
.gp-chevron{flex:none;width:16px;text-align:center;color:var(--gp-muted);font-size:15px;line-height:1}
.gp-fold-all{font-size:11px;color:var(--gp-muted);padding:5px 7px}
.gp-header+.gp-row{margin-top:2px}
.gp-group+.gp-group,.gp-pins+.gp-group{margin-top:14px}
.gp-pins{display:flex;flex-direction:column;gap:1px}
.gp-group{margin-top:8px;padding-top:0}
.gp-recent{margin-top:0}
.gp-toolbar{flex:none;z-index:1;flex-wrap:wrap;gap:4px 2px;padding:0;margin:0 4px;background:transparent}
.gp-tabs{display:flex;flex:1 0 100%;align-items:center;min-width:0;overflow-x:auto;scrollbar-width:none}
.gp-tabs::-webkit-scrollbar{display:none}
.gp-tab{position:relative;flex:1 0 auto;justify-content:center;display:inline-flex;align-items:center;gap:4px;min-height:30px;padding:4px 3px 6px;border-radius:6px;font-size:12px;white-space:nowrap;color:var(--gp-muted)}
.gp-tab[aria-selected=true]{color:var(--gp-ink);font-weight:600}
.gp-tab[aria-selected=true]::after{content:"";position:absolute;inset:auto 0 0;margin-inline:auto;inline-size:18px;border-bottom:2px solid currentColor;border-radius:2px}
.gp .gp-tab:focus-visible{outline-offset:-2px}
.gp-tab .gp-count{flex:none;line-height:16px}
.gp-tab[data-tab=activity] .gp-count{min-width:16px;border-radius:8px;background:var(--gp-hover);padding-inline:3px;box-sizing:border-box;font-weight:600}
.gp-tab[data-waiting=true] .gp-count{background:color-mix(in oklab,var(--dsw-alias-state-warn-primary) 22%,transparent);color:var(--gp-ink)}
.gp-count{font-size:11px;font-weight:500;color:var(--gp-muted);font-variant-numeric:tabular-nums}
.gp-search-open{display:flex;align-items:center;gap:6px;flex:1 1 0;min-width:26px;height:30px;padding:0 8px;border-radius:8px;background:var(--gp-well);color:var(--gp-muted);text-align:start}
.gp-search-open:hover:enabled{background:var(--gp-selected)}
.gp-search-open svg{flex:none}
.gp-search-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
.gp-kbd{flex:none;font:inherit;font-size:11px}
.gp-back,.gp-new,.gp-action,.gp-locate{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;color:var(--gp-muted)}
.gp-action{font-size:18px;line-height:1}
.gp-toolbar button:hover:enabled,.gp-action:hover:enabled{color:var(--gp-ink)}
.gp-toolbar button:disabled{opacity:.45;cursor:default}
.gp-sort{position:relative}
.gp-sort summary{display:grid;place-items:center;width:30px;height:30px;list-style:none;cursor:pointer;border-radius:7px;color:var(--gp-muted)}
.gp-sort summary::-webkit-details-marker{display:none}
.gp-sort summary:hover,.gp-sort[open] summary{background:var(--gp-hover);color:var(--gp-ink)}
.gp-sort summary:focus-visible{outline:2px solid var(--gp-accent)}
.gp-sort-options{position:absolute;right:0;top:100%;z-index:10;min-width:160px;max-height:var(--gp-room,50vh);overflow:auto;padding:5px;background:var(--dsw-alias-bg-overlay);backdrop-filter:blur(18px) saturate(1.5);-webkit-backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.35)}
.gp-sort-options button{display:flex;justify-content:space-between;gap:20px;width:100%;text-align:left;padding:9px}
.gp-sort-options span{width:1em}
.gp-row{display:flex;align-items:center;min-height:32px;border-radius:8px;gap:2px;padding:0 2px 0 5px;position:relative}
.gp-row[data-selected=true]{background:var(--gp-selected)}
.gp-row[data-selected=true] .gp-title{font-weight:600}
.gp-row[draggable=true]{cursor:grab}
.gp-title{flex:1;text-align:start;min-width:0;min-height:28px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 0 4px 2px;border-radius:6px;font-size:12.5px}
.gp-project{flex:0 0 var(--gp-project-width);box-sizing:border-box;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center;padding:0 1px;margin-inline-end:2px;font-size:10.5px;font-weight:500;line-height:18px;border-radius:5px;background:color-mix(in oklab,var(--gp-tint) 12%,transparent);color:color-mix(in oklab,var(--gp-ink) 69%,var(--gp-tint))}
.gp-project>span{display:block;overflow:hidden;text-overflow:ellipsis}
.gp-project[data-lines="2"]{font-size:8px;line-height:9px}
.gp-project[data-long="true"]{font-size:8px}
.gp-row[data-checked=true]{background:var(--gp-selected);outline:1px solid var(--gp-line-strong);outline-offset:-1px}
.gp-row input[type=checkbox]{width:14px;margin:0 3px;accent-color:var(--gp-accent)}
.gp-preview{position:fixed;inset:auto;margin:0;box-sizing:border-box;pointer-events:none;width:min(340px,95vw);max-height:min(260px,80vh);overflow:hidden;padding:14px;border:1px solid var(--gp-line);border-radius:12px;background:var(--dsw-alias-bg-overlay);color:var(--gp-ink);box-shadow:0 6px 26px #0002;overflow-wrap:anywhere;line-height:1.5;font-size:13px}
.gp-preview small{display:block;color:var(--gp-muted)}
.gp-preview p{margin:7px 0 0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.gp-bulk{padding-block:4px;display:flex;align-items:center;gap:3px;flex-wrap:wrap;border-bottom:1px solid var(--gp-line);font-size:12px}
.gp-bulk select{width:auto;max-width:100%}
.gp-settings{width:min(520px,90vw);max-height:80vh;padding:16px;overflow:auto;background:var(--dsw-alias-bg-overlay);color:var(--gp-ink);border:1px solid var(--gp-line);border-radius:14px;box-shadow:0 12px 48px #0003;font-size:13px}
.gp-settings::backdrop{background:#0004}
.gp-settings :is(header,label,section,footer){display:flex;align-items:center;gap:6px;padding:6px 0;flex-wrap:wrap}
.gp-settings :is(header,section,footer){border-bottom:1px solid var(--gp-line)}
.gp-settings :is(strong,span){flex:1;min-width:6em;overflow-wrap:anywhere}
.gp-settings input{width:auto;max-width:10em}.gp-settings input[type=color]{width:30px;padding:2px}
.gp-settings button{border:1px solid var(--gp-line)}
.gp-bucket{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;text-align:start;color:var(--gp-muted);width:100%}
.gp-actions{display:flex;align-items:center;justify-content:flex-end;flex:none;min-width:48px}
.gp-row-actions{display:inline-flex;align-items:center}
@media (hover:hover) and (pointer:fine){
.gp-row .gp-actions{min-width:0;width:0;overflow:hidden}
.gp-row[data-running=true] .gp-actions{width:18px}
.gp-row:is(:hover,:focus-within) .gp-actions{width:48px;overflow:visible}
.gp-row .gp-row-actions{opacity:0;pointer-events:none}
.gp-row:is(:hover,:focus-within) .gp-row-actions{opacity:1;pointer-events:auto}
.gp-row[data-running=true] .gp-spin{position:absolute;right:0}
.gp-row[data-running=true]:is(:hover,:focus-within) .gp-spin{visibility:hidden}
}
@media (forced-colors:active){.gp-row[data-selected=true],.gp-find-row[data-active=true]{outline:1px solid Highlight;outline-offset:-1px}.gp-tab[aria-selected=true]::after{border-color:Highlight}}
.gp-actions button{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;color:var(--gp-muted);border-radius:6px}
.gp-actions button:disabled{opacity:.4;cursor:default}
.gp-actions button:enabled:hover{color:var(--dsw-alias-label-primary);background:transparent}
.gp-actions svg{flex:none;display:block}
.gp-spin{display:none;align-items:center;justify-content:center;width:24px;height:24px;color:var(--gp-muted)}
.gp-row[data-running=true] .gp-spin{display:inline-flex}
.gp-spin svg{animation:gp-spin-frame 1s linear infinite}
@keyframes gp-spin-frame{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.gp-spin svg{animation:none}}
.gp-completed{width:6px;height:6px;flex:none;border-radius:50%;margin:0 5px;background:var(--dsw-alias-state-success-primary)}
.gp-state{display:inline-grid;place-items:center;width:14px;height:14px;flex:none;margin:0 1px;border-radius:50%;font:600 11px/1 system-ui;background:color-mix(in oklab,var(--state-color) 18%,transparent);color:color-mix(in oklab,var(--gp-ink) 70%,var(--state-color));--state-color:var(--dsw-alias-state-warn-primary)}
.gp-state[data-failure=true]{--state-color:var(--dsw-alias-state-error-primary)}
.gp-rename{display:flex;align-items:center;flex:1;min-width:0;gap:2px}
.gp-rename input{min-width:0;width:100%;flex:1}
.gp-menu{padding:4px;border:1px solid var(--gp-line);border-radius:10px;display:flex;flex-wrap:wrap}
.gp-note{font-size:12px;color:var(--dsw-alias-label-secondary);padding:8px}
.gp-empty{padding:16px 12px;text-align:center;font-size:12px;line-height:1.5;color:var(--gp-muted)}
.gp-archive-toggle{display:flex;align-items:center;gap:7px;padding:8px 6px 2px;font-size:11px;color:var(--gp-muted);cursor:pointer;user-select:none}
.gp-archive-toggle input{width:auto;margin:0;padding:0;accent-color:var(--gp-accent)}
.gp-error{padding:8px;overflow-wrap:anywhere;border:1px solid currentColor}
.gp-drop{min-height:40px;border-radius:8px}
.gp-row,.gp-drop,.gp-group{position:relative}
.gp [data-drop]::before{content:"";position:absolute;left:8px;right:8px;height:2px;background:var(--dsw-alias-brand-primary);z-index:2;pointer-events:none}
.gp [data-drop]::after{content:"";position:absolute;left:5px;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);z-index:2;pointer-events:none}
.gp [data-drop="before"]::before{top:-1px}.gp [data-drop="before"]::after{top:-3px}
.gp [data-drop="after"]::before,.gp [data-drop="end"]::before{bottom:-1px}
.gp [data-drop="after"]::after,.gp [data-drop="end"]::after{bottom:-3px}
.gp-row[data-flash=true],.gp-header[data-flash=true]{animation:gp-flash 1.4s ease-out}
@keyframes gp-flash{0%,55%{background:var(--gp-line-strong)}}
@media (prefers-reduced-motion:reduce){.gp-row[data-flash=true],.gp-header[data-flash=true]{animation:none}}
.gp-find{position:fixed;inset:0;z-index:50;display:none;align-items:flex-start;justify-content:center;width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;padding:10vh 16px 16px;background:transparent;overflow:hidden;box-sizing:border-box}
.gp-find[open]{display:flex;color:var(--gp-ink);overscroll-behavior:contain}
.gp-find::backdrop{overflow:hidden;overscroll-behavior:contain;background:rgba(0,0,0,.3);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px)}
.gp-find-input::-webkit-search-cancel-button{display:none}
.gp-find-panel{display:flex;flex-direction:column;width:min(760px,100%);max-height:min(72vh,720px);background:var(--dsw-alias-bg-overlay);border:1px solid var(--gp-line-strong);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.34),0 2px 8px rgba(0,0,0,.2);overflow:hidden;animation:gp-find-in .16s ease-out}
@keyframes gp-find-in{from{opacity:0;transform:translateY(-6px) scale(.995)}}
@media (prefers-reduced-motion:reduce){.gp-find-panel{animation:none}}
.gp-find-head{display:flex;align-items:center;gap:8px;padding:12px}
.gp-find-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:32px;color:var(--gp-muted)}
.gp-find-icon svg{width:16px;height:16px}
.gp-find-input{flex:1;min-width:0;height:34px;padding:0 10px;border:1px solid var(--gp-line);border-radius:9px;background:var(--dsw-alias-bg-base);font-size:14px;letter-spacing:.01em}
.gp-find-input:focus-visible{border-color:var(--gp-accent);outline:2px solid var(--dsw-alias-brand-primary);outline-offset:0}
.gp-find-clear{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:26px;padding:0;border-radius:999px;font-size:16px;line-height:1;color:var(--gp-muted)}
.gp-find-clear:hover{background:var(--gp-hover);color:var(--dsw-alias-label-primary)}
.gp-find-archive{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;user-select:none}
.gp-find-archive input{width:auto;margin:0;padding:0;accent-color:var(--gp-accent);cursor:pointer}
.gp-find-results{flex:1;min-height:0;overflow:auto;padding:0 8px 8px;scroll-padding-top:34px}
.gp-find-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:220px;padding:32px 24px;text-align:center;color:var(--gp-muted)}
.gp-find-empty-icon{display:inline-flex;width:38px;height:38px;align-items:center;justify-content:center;border:1px solid var(--gp-line);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.gp-find-empty-icon svg{width:18px;height:18px}
.gp-find-empty strong{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.gp-find-empty>span:last-child{max-width:44ch;font-size:12px;line-height:1.55}
.gp-find-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"title badge" "where where" "snippet snippet";gap:2px 10px;width:100%;padding:9px 11px;border:1px solid transparent;border-radius:10px;text-align:left;position:relative}
.gp-find-row:hover{background:var(--gp-hover)}
.gp-find-row[data-active=true]{background:var(--gp-hover);border-color:var(--gp-line);box-shadow:inset 2px 0 0 var(--gp-accent)}
.gp-find-title{grid-area:title;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}
.gp-find-badge{grid-area:badge;align-self:start;padding:1px 7px;border:1px solid var(--gp-line);border-radius:999px;font-size:10px;line-height:1.6;color:var(--gp-muted);white-space:nowrap;background:var(--dsw-alias-bg-base)}
.gp-find-badge[data-match=matchBoth]{border-color:color-mix(in oklab,var(--gp-accent) 42%,var(--gp-line));color:var(--dsw-alias-label-primary)}
.gp-find-where{grid-area:where;display:flex;align-items:center;gap:8px;min-width:0;font-size:11px;color:var(--gp-muted)}
.gp-find-workspace{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-find-time{flex:none;font-variant-numeric:tabular-nums;opacity:.85}
.gp-find-chip{flex:none;padding:0 5px;border:1px solid var(--gp-line);border-radius:999px;font-size:10px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.gp-find-snippet{grid-area:snippet;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.gp-find-group{display:flex;align-items:center;gap:8px;position:sticky;top:0;z-index:1;padding:9px 12px 4px;background:var(--dsw-alias-bg-overlay);font-size:11px;font-weight:600;letter-spacing:.03em;color:var(--gp-muted)}
.gp-find-group .gp-find-count{margin-left:auto;height:15px;min-width:16px;font-size:9.5px}
.gp-find-status{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 14px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.gp-find-status button{min-height:26px;padding:2px 8px;border:1px solid var(--gp-line);border-radius:6px;color:var(--dsw-alias-label-primary)}
.gp-find-status button:hover{background:var(--gp-hover)}
.gp-find-status-hint{color:var(--gp-muted)}
.gp-find-hint{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 14px;border-top:1px solid var(--gp-line);font-size:11px;color:var(--gp-muted)}
.gp-find-scope-note{margin-left:auto;opacity:.9}
.gp-find-tabs{display:flex;gap:4px;padding:7px 10px 9px;border-top:1px solid var(--gp-line);overflow-x:auto;background:var(--dsw-alias-bg-overlay)}
.gp-find-tab{flex:none;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border:1px solid transparent;border-radius:999px;font-size:12px;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.gp-find-tab:hover,.gp-find-tab:focus-visible{color:var(--dsw-alias-label-primary)}
.gp-find-tab[aria-selected=true]{background:var(--dsw-alias-bg-base);border-color:var(--gp-line-strong);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.gp-find-count{font-size:10px;font-variant-numeric:tabular-nums;color:var(--gp-muted);padding:0 4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);line-height:1.6}
.gp-find-count[data-zero=true]{opacity:.55}
.gp-find-mark{background:var(--dsw-alias-bg-layer-2);background:color-mix(in oklab,var(--gp-accent) 18%,transparent);color:inherit;font-weight:600;border-radius:3px;padding:0 1px;text-decoration:none}
.gp-find-tools{display:flex;align-items:center;gap:6px;flex:none}
.gp-find-filter-toggle{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:1px solid var(--gp-line);border-radius:999px;background:var(--dsw-alias-bg-base);font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gp-find-filter-toggle:hover{border-color:var(--gp-line-strong);color:var(--dsw-alias-label-primary)}
.gp-find-filter-toggle[aria-expanded=true]{border-color:var(--gp-accent);color:var(--dsw-alias-label-primary)}
.gp-find-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(148px,1fr));gap:8px 10px;flex:none;padding:0 12px 12px}
.gp-find-field{display:flex;flex-direction:column;gap:4px;min-width:0;font-size:11px;color:var(--gp-muted)}
.gp-find-field select{height:28px;font-size:12px;color:var(--dsw-alias-label-primary)}
.gp-find-filters-foot{grid-column:1/-1;display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.gp-find-check{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none}
.gp-find-check input{width:auto;margin:0;padding:0;accent-color:var(--gp-accent);cursor:pointer}
.gp-find-reset{margin-left:auto;min-height:26px;padding:2px 9px;border:1px solid var(--gp-line);border-radius:999px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.gp-find-empty .gp-find-reset{margin:6px 0 0;color:var(--gp-ink)}
.gp-find-reset:hover:enabled{border-color:var(--gp-line-strong);color:var(--dsw-alias-label-primary)}
.gp-find-reset:disabled{opacity:.45;cursor:default}
.gp-find-orig{color:var(--gp-muted);font-size:12px;font-weight:400}
.gp-find-item{position:relative;display:block}
.gp-find-item .gp-find-row{padding-right:88px}
.gp-find-item[data-quick=true] .gp-find-row{padding-right:11px}
.gp-find-context-open{position:absolute;top:8px;right:8px;z-index:1;height:22px;padding:0 9px;border:1px solid var(--gp-line);border-radius:999px;background:var(--dsw-alias-bg-base);font-size:11px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gp-find-context-open:hover{border-color:var(--gp-line-strong);color:var(--dsw-alias-label-primary)}
.gp-find-context{display:flex;flex-direction:column;flex:none;min-height:0;max-height:46%;margin:0 8px 8px;border:1px solid var(--gp-line-strong);border-radius:12px;background:var(--dsw-alias-bg-base);overflow:hidden}
.gp-find-context-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--gp-line);font-size:12px}
.gp-find-context-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gp-muted)}
.gp-find-context-close{flex:none;width:22px;height:22px;padding:0;border-radius:999px;font-size:14px;line-height:1;color:var(--gp-muted)}
.gp-find-context-close:hover{background:var(--gp-hover);color:var(--dsw-alias-label-primary)}
.gp-find-context-list{flex:1;min-height:0;display:flex;flex-direction:column;gap:6px;overflow:auto;padding:8px;scroll-padding-block:8px}
.gp-find-context-msg{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border:1px solid transparent;border-radius:9px}
.gp-find-context-msg[data-match=true]{border-color:color-mix(in oklab,var(--gp-accent) 45%,var(--gp-line));background:var(--dsw-alias-bg-layer-1)}
.gp-find-context-msg[data-match=true][aria-current=true]{box-shadow:inset 2px 0 0 var(--gp-accent)}
.gp-find-context-role{font-size:10px;font-weight:600;letter-spacing:.03em;color:var(--gp-muted)}
.gp-find-context-text{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.gp-find-context-msg[data-match=true] .gp-find-context-text{color:var(--dsw-alias-label-primary)}
.gp-find-context-status{padding:18px 14px;text-align:center;font-size:12px;color:var(--gp-muted)}
.gp-find-context-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 10px;border-top:1px solid var(--gp-line);font-size:11px;color:var(--gp-muted)}
.gp-find-context-foot button{height:24px;padding:0 9px;border:1px solid var(--gp-line);border-radius:999px;font-size:11px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gp-find-context-foot button:hover:enabled{border-color:var(--gp-line-strong);color:var(--dsw-alias-label-primary)}
.gp-find-context-foot button:disabled{opacity:.45;cursor:default}
.gp-find-context-pos{font-variant-numeric:tabular-nums}
.gp-find-context-note{flex-basis:100%;font-size:10.5px;line-height:1.4;color:var(--gp-muted);opacity:.9}
@container (max-width:320px){.gp-tab:not([data-tab=activity]) .gp-count{display:none}}
@container (max-width:248px){.gp-kbd{display:none}.gp-tab{padding-inline:2px}}
@container (max-width:236px){.gp-tab{font-size:11px;gap:2px;padding-inline:1px}.gp-search-open{padding-inline:4px}}
@container (max-width:212px){.gp-search-label{display:none}.gp-search-open{justify-content:center}.gp-tabs{flex-wrap:wrap}.gp-tab{flex:1 0 50%;min-height:26px}.gp-toolbar{row-gap:2px}}
[data-chat-node-key][data-gp-find-target=true]{animation:gp-find-message-flash 2.6s ease-out;border-radius:10px}
@keyframes gp-find-message-flash{0%,55%{background:rgba(59,130,246,.22)}100%{background:transparent}}
::highlight(gp-find-hit){background-color:rgba(250,204,21,.42);color:inherit}
@media (prefers-reduced-motion:reduce){[data-chat-node-key][data-gp-find-target=true]{animation:none;outline:2px solid rgba(59,130,246,.8);outline-offset:-2px}}`;
    // The Host may hide completionUnread as soon as a Session opens, even
    // when the reader is still looking at older messages. Observe only our
    // own marker at the latest closed Turn, not another plugin's DOM.
    const replyEnds = new Set(),
      replyListeners = new Set();
    function ReplyEnd({ sessionId, turn, seq, useChat, useSession }) {
      const latest = useChat(
        (chat) => chat.timeline?.turnOrder.at(-1) === turn.turn,
      );
      const open = useSession((s) => s.openState === "open" && !s.running);
      const marker = React.useRef(null);
      React.useEffect(() => {
        if (!latest || !open || !marker.current) return;
        const reply = { sessionId, seq, visible: false };
        replyEnds.add(reply);
        function show(visible) {
          if (visible === reply.visible) return;
          reply.visible = visible;
          for (const notify of replyListeners) notify(sessionId);
        }
        const observer = new IntersectionObserver(
          (entries) => {
            if (!replyEnds.has(reply)) return;
            const entry = entries.at(-1);
            show(entry.isIntersecting && entry.intersectionRatio >= 1);
          },
          { threshold: 1 },
        );
        observer.observe(marker.current);
        return () => {
          observer.disconnect();
          replyEnds.delete(reply);
          show(false);
        };
      }, [latest, open, sessionId, seq]);
      return latest && open && typeof IntersectionObserver === "function"
        ? h("span", {
            ref: marker,
            "aria-hidden": true,
            style: {
              position: "absolute",
              width: 1,
              height: 1,
              pointerEvents: "none",
            },
          })
        : null;
    }
    function watchReply(id, after, seen) {
      let timer;
      const visible = () =>
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        Array.from(replyEnds).some(
          (reply) =>
            reply.sessionId === id && reply.seq > after && reply.visible,
        );
      function check() {
        clearTimeout(timer);
        // Scrolling past the end or immediately switching away isn't a visit.
        if (visible())
          timer = setTimeout(() => {
            if (visible()) seen();
          }, 800);
      }
      const changed = (sessionId) => {
        if (id === sessionId) check();
      };
      replyListeners.add(changed);
      document.addEventListener("visibilitychange", check);
      window.addEventListener("focus", check);
      window.addEventListener("blur", check);
      check();
      return () => {
        clearTimeout(timer);
        replyListeners.delete(changed);
        document.removeEventListener("visibilitychange", check);
        window.removeEventListener("focus", check);
        window.removeEventListener("blur", check);
      };
    }
    // One record per live or not-yet-viewed conversation, never a transcript.
    function trackReply(id, previous, running, status) {
      if (running) {
        if (previous?.running) return previous;
        // The previous tail can still be mounted when a new run starts.
        let after = -1;
        for (const end of replyEnds)
          if (end.sessionId === id) after = Math.max(after, end.seq);
        return { running: true, after };
      }
      if (status?.completionFailed) return;
      if (previous?.running) return { after: previous.after };
      if (previous && !previous.seen) return previous;
      // A short run may finish between snapshots. Don't re-arm an already
      // viewed reply while the Host still publishes the same unread flag.
      if (status?.completionUnread) return previous ?? { after: -1 };
    }
    function Browser(p) {
      const canPickDirectory =
        p.useRemoteAccess?.("directoryPicker/pick") ?? false;
      const { t, api } = p,
        list = p.useSessions((s) => s),
        ws = p.useWorkspaces((s) => s),
        statuses = p.useSessionStatus((s) => s);
      const readingReady = p.useReadingReady
        ? p.useReadingReady((ready) => ready)
        : true;
      const [prefs, setPrefs] = React.useState(() => {
        try {
          return clean(JSON.parse(localStorage.getItem(KEY) || "null"));
        } catch {
          return clean(null);
        }
      });
      const { fold = {}, showArchived = false, pinsOpen = true } = prefs;
      // Activity is a temporary lens, not a new value in the shared settings.
      const [activityOpen, setActivityOpen] = React.useState(false);
      const view = activityOpen
        ? "activity"
        : pinsOpen
          ? prefs.tab
          : "workspaces";
      const [editor, setEditor] = React.useState(null);
      const [rename, setRename] = React.useState(null);
      const actionOrigin = React.useRef(null);
      const focusPending = React.useRef(false);
      // Stable mount ref: focus the editor and select the whole title once, so
      // typing replaces it instead of appending. Later renders keep the same
      // function identity and never re-select while the user edits.
      const focusRename = React.useRef(null);
      if (!focusRename.current)
        focusRename.current = (node) => {
          if (!node) return;
          node.focus();
          node.select();
        };
      const composing = React.useRef(false);
      function cancelRename() {
        if (lock.current) return;
        setRename(null);
        setError("");
        focusPending.current = true;
      }
      const [error, setError] = React.useState(""),
        [menu, setMenu] = React.useState(null),
        [busy, setBusy] = React.useState(false),
        [over, setOver] = React.useState(null),
        [find, setFind] = React.useState(null),
        [lastHits, setHits] = React.useState(null),
        [archiveConfirm, setArchiveConfirm] = React.useState(null),
        [reveal, setReveal] = React.useState(null),
        [revealWorkspace, setRevealWorkspace] = React.useState(null),
        [flash, setFlash] = React.useState(null),
        [flashWorkspace, setFlashWorkspace] = React.useState(null),
        [notice, setNotice] = React.useState(""),
        [restoreStatus, setRestoreStatus] = React.useState(""),
        // Local calendar day; the Recent section is rebuilt when it changes.
        [day, setDay] = React.useState(() => dayKey(Date.now()));
      const findInput = React.useRef(null),
        findTrigger = React.useRef(null),
        findDialog = React.useRef(null),
        findComposing = React.useRef(false),
        restorePending = React.useRef(null),
        restoring = React.useRef(new Map()),
        scrollBox = React.useRef(null),
        viewScroll = React.useRef({}),
        foldAnchor = React.useRef(null);
      // Restore after the new rows mount, before an explicit locate takes priority.
      React.useEffect(() => {
        if (scrollBox.current)
          scrollBox.current.scrollTop = viewScroll.current[view] ?? 0;
      }, [view]);
      // Collapsing removes rows, so keep the clicked header at the same
      // viewport position instead of letting the scroll container jump.
      function scrollable(node) {
        if (typeof document === "undefined") return null;
        for (let el = node?.parentElement; el; el = el.parentElement) {
          const overflow = getComputedStyle(el).overflowY;
          if (
            (overflow === "auto" || overflow === "scroll") &&
            el.scrollHeight > el.clientHeight
          )
            return el;
        }
        return null;
      }
      function toggleFold(button, apply) {
        const box = scrollable(button) || scrollBox.current;
        foldAnchor.current =
          typeof document !== "undefined" &&
          box &&
          button?.getBoundingClientRect
            ? { button, box, top: button.getBoundingClientRect().top }
            : null;
        apply();
      }
      React.useEffect(() => {
        const saved = foldAnchor.current;
        foldAnchor.current = null;
        if (!saved?.button?.isConnected || !saved.box) return;
        saved.box.scrollTop +=
          saved.button.getBoundingClientRect().top - saved.top;
      }, [fold, pinsOpen]);
      React.useEffect(() => {
        // Wait until React re-enables the row action after rename/pending state.
        if (focusPending.current && !busy && !rename && !menu) {
          focusPending.current = false;
          actionOrigin.current?.focus();
        }
      }, [busy, rename, menu]);
      React.useEffect(() => {
        // One timer at the next local midnight keeps the day boundary fresh
        // without polling; a resumed tab rechecks on visibility instead.
        function sync() {
          const next = dayKey(Date.now());
          setDay((current) => (current === next ? current : next));
        }
        const now = Date.now();
        const midnight = new Date(now);
        midnight.setHours(24, 0, 0, 0);
        const timer = setTimeout(
          sync,
          Math.max(1000, midnight.getTime() - now + 1000),
        );
        function onVisible() {
          if (
            typeof document === "undefined" ||
            document.visibilityState === "visible"
          )
            sync();
        }
        window.addEventListener("visibilitychange", onVisible);
        return () => {
          clearTimeout(timer);
          window.removeEventListener("visibilitychange", onVisible);
        };
      }, [day]);
      React.useEffect(() => {
        // Drop transient locate highlights once the target has settled.
        if (flash === null && flashWorkspace === null) return;
        const timer = setTimeout(() => {
          setFlash(null);
          setFlashWorkspace(null);
        }, 1400);
        return () => clearTimeout(timer);
      }, [flash, flashWorkspace]);
      React.useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => {
          if (mounted.current) setNotice("");
        }, 2000);
        return () => clearTimeout(timer);
      }, [notice]);
      React.useEffect(() => {
        // Runs again after a fold change has rendered the target row.
        if (!reveal || typeof document === "undefined") return;
        const nodes =
          scrollBox.current?.querySelectorAll(
            ".gp-group[data-workspace] .gp-row[data-session]",
          ) ?? [];
        const node = Array.prototype.find.call(
          nodes,
          (el) => el.getAttribute("data-session") === reveal.id,
        );
        if (!node) return;
        node.scrollIntoView?.({ block: "center" });
        node.querySelector?.(".gp-title")?.focus?.({ preventScroll: true });
        setFlash(reveal.id);
        setReveal(null);
      }, [reveal, fold, showArchived]);
      React.useEffect(() => {
        if (!revealWorkspace) return;
        if (typeof document !== "undefined") {
          const groups =
            scrollBox.current?.querySelectorAll(".gp-group[data-workspace]") ??
            [];
          const group = Array.prototype.find.call(
            groups,
            (el) => el.getAttribute("data-workspace") === revealWorkspace,
          );
          group
            ?.querySelector(".gp-header")
            ?.scrollIntoView?.({ block: "center" });
          group
            ?.querySelector(".gp-workspace-toggle")
            ?.focus?.({ preventScroll: true });
        }
        setFlashWorkspace(revealWorkspace);
        setRevealWorkspace(null);
      }, [revealWorkspace, fold]);
      const prefsRef = React.useRef(prefs);
      prefsRef.current = prefs;
      const [selected, setSelected] = React.useState([]),
        [batchConfirm, setBatchConfirm] = React.useState(null),
        [report, setReport] = React.useState(null),
        [panel, setPanel] = React.useState(null),
        [preview, setPreview] = React.useState(null);
      const anchor = React.useRef(null),
        dragSource = React.useRef(null),
        workspaceDrag = React.useRef(null),
        menuKey = React.useRef(null),
        previewTimer = React.useRef(null),
        previewController = React.useRef(null);
      function update(delta) {
        save({ ...prefsRef.current, ...delta });
      }
      function setFold(next) {
        update({
          fold:
            typeof next === "function"
              ? next(prefsRef.current.fold || {})
              : next,
        });
      }
      const setShowArchived = (showArchived) => update({ showArchived });
      const disk = React.useRef({
        revision: null,
        pending: null,
        writing: false,
        failed: false,
        initial: prefs,
      });
      const [syncError, setSyncError] = React.useState("");
      async function flush() {
        const d = disk.current;
        if (!api.saveSettings || d.writing || d.revision === null || d.failed)
          return;
        d.writing = true;
        try {
          while (d.pending) {
            const next = d.pending;
            let stored;
            try {
              stored = await api.saveSettings(next, d.revision);
            } catch (e) {
              if (e.status !== 503) throw e;
              await new Promise((resolve) => setTimeout(resolve, 160));
              if (!mounted.current) return;
              stored = await api.saveSettings(next, d.revision);
            }
            d.revision = stored.revision;
            if (d.pending === next) d.pending = null;
            if (mounted.current) setSyncError("");
            if (!d.pending)
              localStorage.setItem(
                COMMITTED,
                JSON.stringify({ revision: d.revision, settings: next }),
              );
          }
        } catch (e) {
          d.failed = e.status === 409;
          if (mounted.current) setSyncError(t("unsaved") + " " + e.message);
        } finally {
          d.writing = false;
        }
      }
      async function retrySettings(discard) {
        const d = disk.current;
        if (d.writing) return;
        if (!discard && d.revision !== null) {
          d.failed = false;
          d.pending = prefsRef.current;
          return flush();
        }
        if (d.pending && !window.confirm(t("discardChanges"))) return;
        const before = prefsRef.current;
        try {
          const { settings, revision } = await api.readSettings();
          if (
            !mounted.current ||
            before !== prefsRef.current ||
            d.writing ||
            typeof revision !== "string"
          )
            return;
          d.revision = revision;
          d.failed = false;
          d.pending = null;
          setSyncError("");
          const next = clean(settings ?? before);
          prefsRef.current = next;
          setPrefs(next);
          localStorage.setItem(KEY, JSON.stringify(next));
          if (!settings) save(next);
        } catch (e) {
          if (mounted.current) setSyncError(t("unsaved") + " " + e.message);
        }
      }
      React.useEffect(() => {
        if (!api.readSettings) return;
        let disposed = false;
        api
          .readSettings()
          .then(({ settings, revision }) => {
            if (disposed) return;
            if (typeof revision !== "string")
              throw Error("Settings API unavailable");
            const d = disk.current;
            d.revision ??= revision;
            if (d.external) {
              void flush();
              return;
            }
            const remote = clean(settings);
            // A new profile with the untouched default layout is not a migration
            // source. Keep existing browser orders on the first real connection.
            const defaults =
              JSON.stringify(remote) === JSON.stringify(clean(null));
            const next = defaults ? { ...d.initial } : remote;
            if (d.pending) {
              // Only replay edits made while the first read was in flight.
              for (const [key, value] of Object.entries(d.pending)) {
                if (JSON.stringify(value) === JSON.stringify(d.initial[key]))
                  continue;
                if (key === "orders" && !defaults) continue;
                if (
                  value &&
                  typeof value === "object" &&
                  !Array.isArray(value)
                ) {
                  const map = { ...next[key] };
                  for (const name of new Set([
                    ...Object.keys(d.initial[key] || {}),
                    ...Object.keys(value),
                  ])) {
                    if (value[name] === d.initial[key]?.[name]) continue;
                    if (Object.hasOwn(value, name)) map[name] = value[name];
                    else delete map[name];
                  }
                  next[key] = map;
                } else next[key] = value;
              }
            }
            d.pending =
              !settings ||
              JSON.stringify(next) !== JSON.stringify(clean(settings))
                ? next
                : null;
            if (JSON.stringify(prefsRef.current) !== JSON.stringify(next)) {
              prefsRef.current = next;
              setPrefs(next);
            }
            void flush();
            localStorage.setItem(KEY, JSON.stringify(next));
          })
          .catch((e) => {
            if (!disposed) setSyncError(t("syncError") + " " + e.message);
          });
        return () => {
          disposed = true;
        };
      }, []);
      async function importPrefs(file) {
        if (!file) return;
        try {
          if (file.size > 262144) throw Error(t("invalidOrder"));
          const data = JSON.parse(await file.text()),
            next = data?.version === 1 ? data.settings : data;
          if (
            !next?.orders ||
            !["manual", "recent", "hybrid"].includes(next.mode)
          )
            throw Error(t("invalidOrder"));
          if (!window.confirm(t("importPrefs") + "?")) return;
          const d = disk.current;
          if (d.writing || d.pending || d.failed || d.revision === null)
            throw Error(t("syncError"));
          d.writing = true;
          try {
            const result = await api.saveSettings(next, d.revision);
            d.revision = result.revision;
            if (!d.pending && mounted.current) {
              const saved = clean(result.settings);
              prefsRef.current = saved;
              setPrefs(saved);
              localStorage.setItem(KEY, JSON.stringify(saved));
              localStorage.setItem(
                COMMITTED,
                JSON.stringify({ revision: d.revision, settings: saved }),
              );
            }
          } finally {
            d.writing = false;
            void flush();
          }
        } catch (err) {
          setError(err.message);
        } finally {
          setPanel(null);
        }
      }
      const drag = React.useRef(null),
        lock = React.useRef(false),
        mounted = React.useRef(true);
      React.useEffect(() => {
        mounted.current = true;
        try {
          const raw = localStorage.getItem(KEY);
          if (raw) JSON.parse(raw);
        } catch (e) {
          setError(e.message);
        }
        return () => {
          mounted.current = false;
          drag.current = null;
        };
      }, []);
      React.useEffect(() => {
        function sync(e) {
          const d = disk.current;
          if (e.key === COMMITTED && e.newValue && !d.writing && !d.pending) {
            try {
              const { revision, settings } = JSON.parse(e.newValue);
              if (
                typeof revision === "string" &&
                JSON.stringify(clean(settings)) ===
                  JSON.stringify(clean(prefsRef.current))
              )
                d.revision = revision;
            } catch {
              setError(t("invalidOrder"));
            }
          }
          if (e.key === KEY) {
            try {
              if (d.writing || d.pending) return;
              const next = clean(JSON.parse(e.newValue));
              d.external = true;
              prefsRef.current = next;
              setPrefs(next);
            } catch {
              setError(t("invalidOrder"));
            }
          }
        }
        window.addEventListener("storage", sync);
        return () => window.removeEventListener("storage", sync);
      }, []);
      function save(next) {
        if (!mounted.current) return;
        try {
          prefsRef.current = next;
          setPrefs(next);
          disk.current.pending = next;
          void flush();
          localStorage.setItem(KEY, JSON.stringify(next));
        } catch (e) {
          setError(e.message);
        }
      }
      function addWorkspace() {
        const create = (path) => api.create(path, () =>
          mounted.current && window.confirm(`${t("installationDirectory")}\n\n${path}`) === true,
        );
        const manual = () =>
          setEditor({
            label: t("path"),
            value: "",
            submit: create,
          });
        if (!canPickDirectory || !api.pickDirectory) return manual();
        return run(async () => {
          let path;
          try {
            path = await api.pickDirectory();
          } catch (error) {
            if (mounted.current) manual();
            throw error;
          }
          // Cancellation is not a request to enter a path manually.
          if (mounted.current && typeof path === "string" && path.trim())
            await create(path);
        });
      }
      async function run(fn) {
        if (lock.current || ws.phase !== "ready" || ws.state === "loading")
          return;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
          await fn();
        } catch (e) {
          if (mounted.current) setError(e.message || String(e));
        } finally {
          lock.current = false;
          if (mounted.current) setBusy(false);
        }
      }
      // Archiving a Session that still owns live work is refused by the Host
      // with `workspace/session-active`, naming what must stop first. Offer
      // that work as a confirmation instead of a dead end: the confirmed
      // retry archives with `stopActivity`, which stops the turn, its
      // subagents and background jobs, and deletes the Session's scheduled
      // tasks. Silence is never consent, so nothing is stopped before the
      // dialog is confirmed.
      const activityLabels = {
        turn: "activityTurn",
        schedule: "activitySchedule",
        job: "activityJob",
        subagent: "activitySubagent",
      };
      function activeWork(error) {
        // The Host business error travels as { code, message, details } on the
        // service error's `rpcError`; older carriers used `data`.
        for (const source of [
          error?.rpcError?.details,
          error?.rpcError?.data,
          error?.details,
          error?.data,
        ]) {
          if (Array.isArray(source?.activity) && source.activity.length > 0)
            return source.activity;
        }
        // Last resort: the stable Host message names the kinds in order.
        const message = error?.message || String(error ?? "");
        const named = /the session is active \(([^)]*)\)/.exec(message);
        if (!named) return null;
        const kinds = named[1]
          .split(",")
          .map((kind) => kind.trim())
          .filter(Boolean);
        return kinds.length > 0 ? kinds.map((kind) => ({ kind })) : null;
      }
      async function archive(id) {
        try {
          await api.archive(id);
        } catch (error) {
          const work = activeWork(error);
          if (!work || !mounted.current) throw error;
          setArchiveConfirm({ id, work });
        }
      }
      const byId = list.byId,
        pins = new Set(ws.pinnedSessionIds),
        archives = new Set(ws.archivedSessionIds),
        groups = ws.items;
      React.useEffect(() => {
        // A pin response can publish its snapshot before the awaiting drop resumes.
        // Reconcile after that operation, not during its pending ordering commit.
        if (
          busy ||
          lock.current ||
          ws.phase !== "ready" ||
          prefs.mode !== "manual"
        )
          return;
        const next = reconcilePins(ws.pinnedSessionIds, prefs.orders.pins);
        if (JSON.stringify(next) !== JSON.stringify(prefs.orders.pins))
          save({ ...prefs, orders: { ...prefs.orders, pins: next } });
      }, [ws.pinnedSessionIds, ws.phase, prefs, busy]);
      const owner = new Map(
        groups.flatMap((g) => g.sessionIds.map((id) => [id, g.workspaceId])),
      );
      const active = list.ids.find(
        (id) => (byId[id]?.retainedBy?.mainView ?? 0) > 0,
      );
      const shortcutLabel =
        typeof navigator !== "undefined" &&
        /Mac|iPhone|iPad|iPod/.test(
          navigator.platform || navigator.userAgent || "",
        )
          ? "⌘F"
          : "Ctrl F";
      const valid = (id) =>
        byId[id] &&
        byId[id].origin !== "subagent" &&
        (!byId[id].blank || id === active);
      // Follow the host's confirmed main view, including navigation outside the
      // plugin. Do not retain messages, titles or a cross-window browsing log.
      const visits = React.useRef([]);
      const currentVisit = active && shortcutEligible(active) ? active : null;
      React.useEffect(() => {
        if (!currentVisit) return;
        visits.current = [
          currentVisit,
          ...visits.current.filter((id) => id !== currentVisit),
        ].slice(0, 9);
      }, [currentVisit]);
      const previous = visits.current
        .filter((id) => id !== active && shortcutEligible(id))
        .slice(0, 8);
      const originalTitle = (id) =>
        byId[id]?.title ||
        byId[id]?.displayTitle ||
        t(byId[id]?.blank ? "new" : "untitled");
      const title = (id) => stripNumber(originalTitle(id));
      const displayTitle = (id) =>
        prefs.aliases?.[id] ||
        title(id).replace(/^\[[^\]]+\]\s*/u, "") ||
        title(id);
      function projectSource(id) {
        const component = title(id).match(/^\[([^\]]+)\]/u)?.[1];
        return (owner.has(id) && label(id)) || component || label(id);
      }
      function customProject(id) {
        return (
          prefs.sessionProjects?.[id] ||
          prefs.projects?.[owner.get(id) || "ungrouped"]
        );
      }
      function project(id) {
        return customProject(id) || shortName(projectSource(id));
      }
      function editField(field, id, caption, initial = "") {
        setEditor({
          label: caption,
          value: prefs[field]?.[id] || initial,
          allowEmpty: true,
          submit: (value) => {
            const map = { ...prefsRef.current[field] };
            if (value) map[id] = value;
            else delete map[id];
            update({ [field]: map });
          },
        });
      }
      function selectRow(e, id) {
        if (busy || byId[id].blank) return;
        if ((e?.shiftKey || e?.nativeEvent?.shiftKey) && anchor.current) {
          const rows = Array.from(
            scrollBox.current?.querySelectorAll(".gp-row[data-session]") || [],
          );
          const start = rows.indexOf(anchor.current),
            end = rows.indexOf(e.currentTarget.closest(".gp-row"));
          if (start >= 0 && end >= 0) {
            setSelected([
              ...new Set([
                ...selected,
                ...rows
                  .slice(Math.min(start, end), Math.max(start, end) + 1)
                  .map((n) => n.dataset.session)
                  .filter((x) => valid(x) && !byId[x].blank),
              ]),
            ]);
            return;
          }
        }
        anchor.current = e?.currentTarget?.closest?.(".gp-row");
        setSelected(
          selected.includes(id)
            ? selected.filter((x) => x !== id)
            : [...selected, id],
        );
      }
      function waitingFor(status) {
        const pending = status?.pendingInteraction;
        return pending
          ? t(
              {
                approval: "approval",
                question: "question",
                "plan-review": "planReview",
              }[pending.kind] || "waiting",
            )
          : "";
      }
      // Follow runs and unread completions in this window. Never infer a reply from
      // idle history, title changes or updatedAt. The object identifies a
      // particular completion so a late mark-read cannot dismiss a new one.
      const tracked = React.useRef(new Map());
      const [, refreshActivity] = React.useState(0);
      const ready = !list.phase || list.phase === "ready";
      const runs = ready ? new Map() : tracked.current;
      function dismissReply(id, reply) {
        if (
          !mounted.current ||
          !reply ||
          reply.running ||
          tracked.current.get(id) !== reply
        )
          return;
        tracked.current.set(id, { seen: true });
        refreshActivity((n) => n + 1);
      }
      function activityOf(id, includeLocal = true) {
        const status = statuses.get(id);
        if (status?.pendingInteraction) return "waiting";
        if (status?.running ?? byId[id].running) return "running";
        if (status?.completionFailed) return "failed";
        if (
          status?.completionUnread ||
          (includeLocal && runs.has(id) && !runs.get(id).seen)
        )
          return "completed";
        return null;
      }
      function batch(action, ids) {
        return run(async () => {
          const skipped = [];
          let done = 0;
          for (const id of new Set(ids)) {
            if (!mounted.current) return;
            try {
              if (!valid(id) || byId[id].blank) throw Error(t("untitled"));
              if (action === "archive" && waitingFor(statuses.get(id)))
                throw Error(waitingFor(statuses.get(id)));
              if (
                action === "archive" &&
                (statuses.get(id)?.running ?? byId[id].running)
              )
                throw Error(t("activityTurn"));
              if (action === "restore" ? !archives.has(id) : archives.has(id))
                throw Error(t(action === "restore" ? "restore" : "archived"));
              if (
                (action === "pin" && pins.has(id)) ||
                (action === "unpin" && !pins.has(id))
              )
                throw Error(t(action === "pin" ? "pins" : "unpin"));
              // Never retry a refusal with stopActivity, even after bulk confirmation.
              await api[action](id);
              done++;
            } catch (e) {
              const reason =
                activeWork(e)
                  ?.map((a) => t(activityLabels[a.kind] || "activityOther"))
                  .join(", ") ||
                e.message ||
                String(e);
              skipped.push(`${displayTitle(id)} · ${reason}`);
            }
          }
          if (mounted.current) {
            setSelected([]);
            setReport({ done, skipped });
          }
        });
      }
      const label = (id) =>
        workspaceById.get(owner.get(id))?.title ?? t("ungrouped");
      const visible = (id) =>
        valid(id) && (rename?.id === id || showArchived || !archives.has(id));
      // Hold positions, not permissions or membership. A busy session updating
      // must not move the drop target or unmount the inline editor.
      const [held, setHeld] = React.useState(null);
      function holdOrder(id, key) {
        setHeld({
          id,
          key,
          times: new Map(list.ids.map((sid) => [sid, byId[sid]?.updatedAt])),
          activity: key === "activity" ? activityOf(id) : null,
        });
      }
      const holding =
        held && (menu || rename || drag.current)
          ? { ...held, visible: false }
          : null;
      const rankAt = (id) =>
        holding?.times.has(id) ? holding.times.get(id) : byId[id]?.updatedAt;
      // A removed source need not fire blur/dragend. Match the actual rendered
      // copy, since the same session may still appear in its home workspace.
      React.useEffect(() => {
        if (!held || holding?.visible) return;
        setHeld(null);
        if (menu) closeMenu(false);
        if (rename) {
          composing.current = false;
          setRename(null);
          if (!busy) setNotice(t("editGone"));
        }
        if (drag.current === held.id) {
          drag.current = null;
          setOver(null);
        }
      }, [holding, held]);
      function ordered(ids, key) {
        if (prefs.mode === "hybrid" && key !== "pins")
          return reconcile(ids, prefs.orders[key]);
        if (prefs.mode === "hybrid") {
          const available = new Set(ids),
            fixed = (prefs.locked || []).filter((id) => available.has(id)),
            locked = new Set(fixed);
          return [
            ...fixed,
            ...byTime(
              ids.filter((id) => !locked.has(id)),
              rankAt,
            ),
          ];
        }
        return prefs.mode === "recent"
          ? byTime(ids, rankAt)
          : key === "pins"
            ? reconcilePins(ids, prefs.orders[key])
            : reconcile(ids, prefs.orders[key]);
      }
      const lockedPins = new Set(prefs.locked || []);
      const unarchivedPins = ws.pinnedSessionIds.filter(
        (id) => !archives.has(id),
      );
      // Inactive tabs need counts, not a fresh sort on every status update.
      const pinIds =
        view === "pins" ? ordered(unarchivedPins, "pins") : unarchivedPins;
      // Recent is a shortcut, never a transfer out of the home workspace.
      // Use calendar midnights (not 24-hour arithmetic) across DST boundaries.
      const today = localDayStart(day),
        yesterday = localDayStart(day),
        windowStart = localDayStart(day);
      yesterday.setDate(today.getDate() - 1);
      windowStart.setDate(today.getDate() - (prefs.recentDays ?? 7) + 1);
      const startTime = prefs.recentWorkdays
        ? recentWindowStart(day).getTime()
        : windowStart.getTime();
      const tomorrow = localDayStart(day);
      tomorrow.setDate(today.getDate() + 1);
      const recentIds = list.ids.filter(
        (id) =>
          valid(id) &&
          !byId[id].blank &&
          !pins.has(id) &&
          !archives.has(id) &&
          rankAt(id) != null &&
          rankAt(id) >= startTime &&
          rankAt(id) < tomorrow.getTime(),
      );
      const workspaceIds = reconcile(
        groups.map((g) => g.workspaceId),
        prefs.workspaceOrder,
      );
      const workspaceById = new Map(groups.map((g) => [g.workspaceId, g]));
      const workspacePinned = (id) =>
        prefs.pinnedWorkspaces?.includes(id) ?? false;
      workspaceIds.sort(
        (a, b) => Number(workspacePinned(b)) - Number(workspacePinned(a)),
      );
      const workspaceGroups = [
        ...workspaceIds
          .filter((id) => !prefs.hiddenWorkspaces?.includes(id))
          .map((id) => workspaceById.get(id)),
        {
          workspaceId: "ungrouped",
          title: t("ungrouped"),
          sessionIds: list.ids.filter((id) => !owner.has(id) && visible(id)),
        },
      ];
      if (!workspaceGroups.at(-1).sessionIds.length) workspaceGroups.pop();
      const activityGroups = {
        waiting: [],
        failed: [],
        completed: [],
        running: [],
      };
      let activityCount = 0;
      for (const id of list.ids) {
        if (!eligible(id)) continue;
        if (ready) {
          const status = statuses.get(id);
          const next = trackReply(
            id,
            tracked.current.get(id),
            status?.running ?? byId[id].running,
            status,
          );
          if (next) runs.set(id, next);
        }
        if (!shortcutEligible(id)) continue;
        const kind =
          holding?.id === id && holding.activity
            ? holding.activity
            : activityOf(id);
        if (!kind) continue;
        activityGroups[kind].push(id);
        activityCount++;
      }
      React.useEffect(() => {
        tracked.current = runs;
      }, [runs]);
      const reply = runs.get(active);
      const covered = Boolean(
        find || panel || editor || archiveConfirm || batchConfirm || report,
      );
      const viewingReply =
        ready &&
        reply &&
        !reply.seen &&
        !covered &&
        activityOf(active) === "completed";
      React.useEffect(() => {
        if (!viewingReply || typeof document === "undefined") return;
        return watchReply(active, reply.after, () =>
          dismissReply(active, reply),
        );
      }, [active, reply, viewingReply]);
      const activitySummary = t("activitySummary").replace(
        /\{(\w+)\}/g,
        (_, key) => activityGroups[key].length,
      );
      const views = [
        ["pins", t("pinsTab"), t("pins"), pinIds.filter(visible).length],
        ["recent", t("recentTab"), t("recentSessions"), recentIds.length],
        [
          "activity",
          t("activity"),
          t("activity") + ": " + activitySummary,
          activityCount,
        ],
        [
          "workspaces",
          t("workspaces"),
          t("workspaces"),
          workspaceGroups.length,
        ],
      ];
      function showView(id) {
        if (rename || busy) return;
        hidePreview();
        if (id === view) {
          if (scrollBox.current) scrollBox.current.scrollTop = 0;
          return;
        }
        viewScroll.current[view] = scrollBox.current?.scrollTop ?? 0;
        setSelected([]);
        anchor.current = null;
        setActivityOpen(id === "activity");
        if (id === "workspaces") {
          if (pinsOpen) update({ pinsOpen: false });
        } else if (id !== "activity" && (!pinsOpen || prefs.tab !== id)) {
          update({ tab: id, ...(!pinsOpen && { pinsOpen: true }) });
        }
      }
      const allFolded = workspaceGroups.every((g) => fold[g.workspaceId]);
      function reorder(key, ids, id, before) {
        const currentPrefs = prefsRef.current;
        if (key === "pins" && currentPrefs.mode === "hybrid") {
          update({
            locked: move(
              reconcile(
                [...(currentPrefs.locked || []), id],
                currentPrefs.locked,
              ),
              id,
              before,
            ),
          });
          return;
        }
        const orders = { ...currentPrefs.orders };
        save({
          ...currentPrefs,
          mode: currentPrefs.mode === "hybrid" ? "hybrid" : "manual",
          orders: { ...orders, [key]: move(ids, id, before) },
        });
      }
      function eligible(id) {
        return valid(id) && !byId[id].blank && !archives.has(id);
      }
      function shortcutEligible(id) {
        return (
          eligible(id) &&
          (pins.has(id) || !prefs.hiddenWorkspaces?.includes(owner.get(id)))
        );
      }
      function shownIds(key, ids) {
        return ids.filter((id) => visible(id) && eligible(id));
      }
      // Search: local title/Workspace matches plus Host conversation hits. The
      // Host keeps a substring index of every stored conversation (archived
      // included, CJK included); the built-in session-query FTS cannot do that.
      const SEARCH_DEBOUNCE_MS = 250,
        // One answer carries at most 50 conversations (the Host's cap), so a
        // broad query shows every session that still fits instead of stopping
        // at a short page.
        SEARCH_LIMIT = 50,
        SEARCH_MAX_CODE_UNITS = 200,
        SEARCH_ARCHIVE_KEY = "global-pins:search-archived";
      // Bottom tabs of the search overlay: one per result category, in the
      // order they stack in "All".
      const SEARCH_TABS = ["all", "sessions", "workspaces", "content"],
        SEARCH_TAB_LABELS = {
          all: "tabAll",
          sessions: "tabSessions",
          workspaces: "tabWorkspaces",
          content: "tabContent",
        },
        SEARCH_GROUP_LABELS = {
          visited: "visited",
          recent: "quickRecent",
          sessions: "groupSessions",
          workspaces: "groupWorkspaces",
          content: "groupContent",
        };
      // The advanced-search labels live with the palette instead of the shared
      // sidebar dictionary: custom search copy stays in one place, and a host
      // that renders no translator still falls back to the key the tests use.
      const SEARCH_COPY = {
          en: {
            filter: "Filters",
            filterActive: "{n} active",
            filterProject: "Project",
            filterWorkspace: "Workspace",
            filterDate: "Updated",
            dateAll: "Any time",
            dateToday: "Today",
            date7: "Last 7 days",
            date30: "Last 30 days",
            anyProject: "All projects",
            anyWorkspace: "All workspaces",
            filterPinned: "Pinned only",
            filterArchivedOnly: "Archived only",
            resetFilters: "Reset",
            noFilterMatch: "No matches with these filters",
            originalTitle: "Old title",
            contextOpen: "Context",
            contextOpenHint: "Show the matching message in context",
            contextTitle: "Match context",
            contextLoading: "Loading context…",
            contextClose: "Close context",
            contextCopy: "Copy",
            contextCopied: "Copied",
            contextCopyFailed: "Copy failed",
            contextPrev: "Previous",
            contextNext: "Next",
            contextJump: "Open conversation",
            contextJumpHint:
              "Opening the conversation will not scroll to the original message: this host cannot locate one.",
            contextUnsupported:
              "Context preview is not available on this host; showing the snippet only.",
            contextGone: "This conversation no longer exists.",
            contextEmpty: "No matching message returned.",
            contextPosition: "{i} / {n}",
            contextMatches: "{n} matching messages",
            roleUser: "You",
            roleAssistant: "Assistant",
            contextHint: "↑↓ matches · C copy · Enter open",
          },
          zh: {
            filter: "筛选",
            filterActive: "{n} 项",
            filterProject: "项目",
            filterWorkspace: "工作区",
            filterDate: "更新时间",
            dateAll: "不限时间",
            dateToday: "今天",
            date7: "近 7 天",
            date30: "近 30 天",
            anyProject: "全部项目",
            anyWorkspace: "全部工作区",
            filterPinned: "仅置顶",
            filterArchivedOnly: "仅归档",
            resetFilters: "重置",
            noFilterMatch: "当前筛选条件下没有匹配",
            originalTitle: "旧标题",
            contextOpen: "上下文",
            contextOpenHint: "查看命中消息的高亮上下文",
            contextTitle: "命中上下文",
            contextLoading: "正在读取上下文…",
            contextClose: "关闭上下文",
            contextCopy: "复制",
            contextCopied: "已复制",
            contextCopyFailed: "复制失败",
            contextPrev: "上一条",
            contextNext: "下一条",
            contextJump: "打开会话",
            contextJumpHint:
              "打开会话不会自动定位到原文：当前宿主不支持消息定位。",
            contextUnsupported: "当前宿主不支持上下文预览，仅显示命中片段。",
            contextGone: "会话已不存在。",
            contextEmpty: "没有返回命中消息。",
            contextPosition: "{i} / {n}",
            contextMatches: "{n} 条命中消息",
            roleUser: "你",
            roleAssistant: "助手",
            contextHint: "↑↓ 切换命中 · C 复制 · Enter 打开",
          },
        },
        SEARCH_DATE_RANGES = ["all", "today", "7d", "30d"];
      function searchLang() {
        const value = t("searchOpen");
        if (value === en.searchOpen) return "en";
        if (value === zh.searchOpen) return "zh";
        return "key";
      }
      function st(key) {
        const lang = searchLang();
        return (lang === "key" ? null : SEARCH_COPY[lang]?.[key]) ?? key;
      }
      function readSearchArchive() {
        try {
          return window.localStorage.getItem(SEARCH_ARCHIVE_KEY) !== "false";
        } catch {
          return true;
        }
      }
      // Keep the sent phrase inside the Host's contract: strip NUL and cap
      // length without splitting a surrogate pair.
      function sanitizeQuery(value) {
        const withoutNul = value.replaceAll("\0", "");
        if (withoutNul.length <= SEARCH_MAX_CODE_UNITS) return withoutNul;
        let end = SEARCH_MAX_CODE_UNITS;
        const last = withoutNul.charCodeAt(end - 1),
          next = withoutNul.charCodeAt(end);
        if (
          last >= 0xd800 &&
          last <= 0xdbff &&
          next >= 0xdc00 &&
          next <= 0xdfff
        )
          end--;
        return withoutNul.slice(0, end);
      }
      const searchText = find === null ? "" : sanitizeQuery(find.query).trim();
      const limit = find?.limit ?? SEARCH_LIMIT;
      const [searchArchive, setSearchArchive] = React.useState(() =>
        typeof prefs.searchArchived === "boolean"
          ? prefs.searchArchived
          : readSearchArchive(),
      );
      const [searchTick, setSearchTick] = React.useState(0);
      const [findTab, setFindTab] = React.useState("all");
      // The palette opens simple. Narrow the host query before its result cap
      // and also check local matches against the same filters.
      const defaultFilters = {
        project: "",
        workspace: "",
        date: "all",
        pinned: false,
        archived: false,
      };
      const [searchFilters, setSearchFilters] = React.useState({
        open: false,
        ...defaultFilters,
      });
      const [lastContext, setFindContext] = React.useState(null);
      const findContextRequest = React.useRef(null);
      // Key and send the same membership snapshot, ignoring list reordering.
      const searchIds = searchText
        ? (qualifiedSearchIds()?.sort() ?? null)
        : null;
      const scopeKey = JSON.stringify([
        searchText,
        searchArchive,
        searchFilters.project,
        searchFilters.workspace,
        searchFilters.date,
        searchFilters.pinned,
        searchFilters.archived,
        searchIds,
      ]);
      // Effects run after rendering. Hide stale rows, progress and retry controls immediately.
      const hits = lastHits?.scopeKey === scopeKey ? lastHits : null;
      const findContext =
        lastContext?.scopeKey === scopeKey ? lastContext : null;
      React.useEffect(() => {
        if (
          typeof prefs.searchArchived === "boolean" &&
          prefs.searchArchived !== searchArchive
        )
          setSearchArchive(prefs.searchArchived);
      }, [prefs.searchArchived]);
      const searchTerms =
        searchText === ""
          ? []
          : Array.from(
              new Set(
                normalizeSearch(searchText)
                  .split(/[\s\u3000]+/)
                  .filter(Boolean),
              ),
            );
      // Split a string into plain and matched runs so the overlay can underline
      // every query term without injecting HTML.
      function markedRuns(text) {
        if (typeof text !== "string" || text === "" || searchTerms.length === 0)
          return [text];
        const lower = text.toLowerCase(),
          spans = [];
        for (const term of searchTerms) {
          let at = lower.indexOf(term);
          while (at >= 0 && spans.length < 200) {
            spans.push([at, at + term.length]);
            at = lower.indexOf(term, at + term.length);
          }
        }
        if (spans.length === 0) return [text];
        spans.sort((a, b) => a[0] - b[0]);
        const merged = [];
        for (const span of spans) {
          const last = merged[merged.length - 1];
          if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
          else merged.push([span[0], span[1]]);
        }
        const runs = [];
        let cursor = 0;
        merged.forEach(([start, end], index) => {
          if (start > cursor) runs.push(text.slice(cursor, start));
          runs.push(
            h(
              "mark",
              { key: "mark-" + index, className: "gp-find-mark" },
              text.slice(start, end),
            ),
          );
          cursor = end;
        });
        if (cursor < text.length) runs.push(text.slice(cursor));
        return runs;
      }
      // A row shows the alias when one exists; the stored conversation title
      // (generated numeric prefix and bracketed project removed) stays
      // available as the old title, and both stay searchable.
      function storedOriginalTitle(id) {
        const raw = byId[id]?.title;
        return typeof raw === "string"
          ? stripNumber(raw)
              .replace(/^\[[^\]]+\]\s*/u, "")
              .trim()
          : "";
      }
      function hostOriginalTitle(item) {
        const raw = typeof item?.title === "string" ? item.title : "";
        return stripNumber(raw)
          .replace(/^\[[^\]]+\]\s*/u, "")
          .trim();
      }
      // The search row always hides the generated sequence number: an alias
      // wins, then the stored title with its number/project prefix removed.
      function searchStoredTitle(id) {
        return (
          prefs.aliases?.[id] || storedOriginalTitle(id) || displayTitle(id)
        );
      }
      function searchStoredOriginalTitle(id) {
        return prefs.aliases?.[id] ? storedOriginalTitle(id) : "";
      }
      function searchFilterCount(value = searchFilters) {
        return (
          (value.project ? 1 : 0) +
          (value.workspace ? 1 : 0) +
          (value.date !== "all" ? 1 : 0) +
          (value.pinned ? 1 : 0) +
          (value.archived ? 1 : 0)
        );
      }
      function searchDateCutoff(key) {
        if (key === "all") return 0;
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        if (key === "today") return start.getTime();
        start.setDate(start.getDate() - (key === "7d" ? 6 : 29));
        return start.getTime();
      }
      // Filters run on the merged local + Host rows, after the Host has already
      // ranked and capped its own matches; counts are recomputed from what
      // remains so the tabs never advertise rows the filters removed.
      function passesSearchFilters(entry) {
        if (searchFilters.project && entry.project !== searchFilters.project)
          return false;
        if (
          searchFilters.workspace &&
          entry.workspaceKey !== searchFilters.workspace
        )
          return false;
        if (
          searchFilters.date !== "all" &&
          !(entry.updatedAt >= searchDateCutoff(searchFilters.date))
        )
          return false;
        if (searchFilters.pinned && !entry.pinned) return false;
        if (searchFilters.archived && !entry.archived) return false;
        return true;
      }
      // When anything narrows the result set (an advanced filter, or excluding
      // archived conversations), the Host must apply it before its own cap so a
      // matching session outside the first page is not lost. `null` means "no
      // narrowing" and keeps the plain GET search; `[]` is a real answer and
      // must never fall back to searching everything.
      function qualifiedSearchIds() {
        if (searchFilterCount() === 0 && searchArchive) return null;
        return list.ids.filter((id) => {
          if (!valid(id) || byId[id]?.blank) return false;
          const archived = archives.has(id);
          if (searchFilters.archived) {
            if (!archived) return false;
          } else if (!searchArchive && archived) return false;
          return passesSearchFilters({
            project: project(id),
            workspaceKey: owner.get(id) ?? "ungrouped",
            updatedAt: byId[id]?.updatedAt ?? 0,
            pinned: pins.has(id),
            archived,
          });
        });
      }
      function closeFindContext() {
        findContextRequest.current?.abort?.();
        findContextRequest.current = null;
        setFindContext(null);
      }
      // `offset` is the zero-based ordinal of a matching message, not a
      // character or row offset. The Host answers with a window of messages and
      // the index of the match inside that window.
      function requestContext(id, query, offset = 0, titleText = "") {
        if (!id || !query) return;
        // A Host-only row still shows its own title in the context header.
        const label =
          titleText ||
          (findContext && findContext.id === id ? findContext.title : "");
        findContextRequest.current?.abort?.();
        const controller = new AbortController();
        findContextRequest.current = controller;
        setFindContext({
          scopeKey,
          id,
          query,
          offset,
          title: label || displayTitle(id),
          status: "loading",
          messages: [],
          index: -1,
          total: 0,
          seq: null,
          error: "",
          copy: "",
        });
        api
          .context(id, query, offset, controller.signal)
          .then((payload) => {
            if (controller.signal.aborted || !mounted.current) return;
            const messages = (
              Array.isArray(payload?.messages) ? payload.messages : []
            )
              .filter((message) => message && typeof message.text === "string")
              .map((message, index) => ({
                key: String(message.seq ?? index),
                seq: Number(message.seq) || 0,
                role: message.role === "assistant" ? "assistant" : "user",
                text: message.text,
                match: Boolean(message.match),
              }));
            const rawIndex = Number.isInteger(payload?.index)
              ? payload.index
              : messages.findIndex((message) => message.match);
            const index =
              rawIndex >= 0 && rawIndex < messages.length ? rawIndex : -1;
            // index counts surrounding messages; offset counts matches.
            const total = Math.max(
              Number(payload?.total) || 0,
              index >= 0 ? offset + 1 : 0,
            );
            setFindContext({
              scopeKey,
              id,
              query,
              offset,
              title: label || displayTitle(id),
              total,
              truncated: Boolean(payload?.truncated),
              incomplete: Boolean(payload?.incomplete),
              status: "ready",
              messages,
              index,
              seq: payload?.seq ?? (index >= 0 ? messages[index].seq : null),
              error: "",
              copy: "",
            });
          })
          .catch((reason) => {
            if (controller.signal.aborted || !mounted.current) return;
            const code =
              reason?.code === "gone"
                ? "gone"
                : reason?.code === "unsupported"
                  ? "unsupported"
                  : "error";
            setFindContext({
              scopeKey,
              id,
              query,
              offset,
              title: label || displayTitle(id),
              status: code,
              messages: [],
              index: -1,
              total: 0,
              seq: null,
              error: String(reason?.message || reason),
              copy: "",
            });
          });
      }
      function legacyCopyText(text) {
        if (typeof document === "undefined" || !document.body) return false;
        const field = document.createElement("textarea");
        field.value = text;
        field.setAttribute("readonly", "");
        field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
        document.body.append(field);
        field.select();
        try {
          return document.execCommand("copy");
        } catch {
          return false;
        } finally {
          field.remove();
        }
      }
      async function writeClipboard(text) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch {
          return legacyCopyText(text);
        }
      }
      async function copySessionIdText(id) {
        let copied = false;
        try {
          copied = await writeClipboard(id);
        } catch {
          copied = false;
        }
        if (!mounted.current) return;
        if (copied) {
          setError("");
          setNotice(t("sessionIdCopied"));
        } else {
          setNotice("");
          setError(t("sessionIdCopyFailed"));
        }
      }
      async function copyFindContext() {
        const current = findContext;
        if (!current || current.messages.length === 0) return;
        const text =
          current.messages[current.index]?.text ||
          current.messages.find((message) => message.match)?.text ||
          current.messages.map((message) => message.text).join("\n\n");
        if (!text) return;
        const copied = await writeClipboard(text);
        if (!mounted.current) return;
        setFindContext((value) =>
          value && value.id === current.id
            ? { ...value, copy: copied ? "ok" : "fail" }
            : value,
        );
        setTimeout(() => {
          if (mounted.current)
            setFindContext((value) =>
              value && value.id === current.id && value.copy
                ? { ...value, copy: "" }
                : value,
            );
        }, 2000);
      }
      function jumpFindContext() {
        const current = findContext;
        if (!current) return;
        openResult({
          id: current.id,
          seq: findContext.seq,
          query: findContext.query,
        });
      }
      React.useEffect(() => {
        if (lastContext && !findContext) closeFindContext();
      }, [lastContext, findContext]);
      React.useEffect(() => () => findContextRequest.current?.abort(), []);
      React.useEffect(() => {
        if (searchText === "") {
          setHits(null);
          return;
        }
        const controller = new AbortController();
        // Only a poll scheduled by this request can continue its scan. A
        // manual retry starts afresh while keeping the same scope's results.
        let retained = hits?.items ?? [];
        setHits({ scopeKey, status: "loading", items: retained });
        let timer = setTimeout(() => run(false), SEARCH_DEBOUNCE_MS);
        async function run(continuation) {
          const batch = [];
          const showBatch = (items) => {
            if (controller.signal.aborted || retained.length) return;
            batch.push(...items);
            setHits({ scopeKey, status: "streaming", items: [...batch] });
          };
          try {
            const result = await api.searchContent(
              searchText,
              controller.signal,
              searchIds,
              showBatch,
              continuation,
            );
            if (controller.signal.aborted) return;
            const indexing =
              result.state === "building" || result.state === "idle";
            if (result.items?.length || !(indexing || result.incomplete))
              retained = result.items ?? [];
            else if (!retained.length) retained = batch;
            setHits({
              scopeKey,
              status: indexing ? "building" : "ready",
              items: retained,
              hasMore: Boolean(result.truncated),
              incomplete: result.incomplete,
              error: result.error || "",
              indexed: result.indexed || 0,
              total: result.total || 0,
            });
            if (indexing) timer = setTimeout(() => run(true), 1200);
          } catch (reason) {
            if (controller.signal.aborted) return;
            setHits({
              scopeKey,
              status: "error",
              items: retained.length ? retained : batch,
              hasMore: false,
              error: String(reason?.message || reason),
              indexed: 0,
              total: 0,
            });
          }
        }
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      }, [scopeKey, api, searchTick]);
      React.useEffect(() => {
        if (find === null) return;
        const node = findDialog.current;
        if (!node) return;
        // Native modal: the browser makes the rest of the page inert, keeps
        // focus inside, and returns focus to the trigger when it closes.
        if (typeof node.showModal === "function" && !node.open)
          node.showModal();
        return () => {
          try {
            node.close?.();
          } catch {}
        };
      }, [find !== null]);
      React.useEffect(() => {
        if (find !== null) findInput.current?.focus?.();
      }, [find !== null]);
      const results = find === null ? null : searchView();
      React.useEffect(() => {
        if (find === null || typeof document === "undefined") return;
        const node = document.querySelector?.(
          "#gp-find-results [data-active=true]",
        );
        node?.scrollIntoView?.({ block: "nearest" });
      }, [results?.active, findTab, searchText, results?.shown[0]?.id]);
      // Keep the matched message (not just the window start) in view whenever a
      // context window or match index changes.
      React.useEffect(() => {
        if (
          !findContext ||
          findContext.status !== "ready" ||
          typeof document === "undefined"
        )
          return;
        const node = document.querySelector?.(
          '#gp-find-context [aria-current="true"]',
        );
        node?.scrollIntoView?.({ block: "nearest" });
      }, [findContext]);
      // Every field that can match owns its own category, while "All" keeps one
      // row per conversation and labels it by the strongest field: a title
      // match first, then a message match, then a workspace-name match. This
      // keeps a title+body hit visible in both of its tabs without showing it
      // twice in "All", where the message snippet is preserved. Message hits
      // deliberately stack before workspace-only hits so a content match is
      // never pushed out by a workspace whose name happens to contain the term.
      function searchRows() {
        if (searchText === "") {
          // Keep the order captured on open, but check live membership and
          // filters. A quick switch never restores an archived conversation.
          const quick = [];
          for (const [id, group] of find.suggestions) {
            if (id === active || !shortcutEligible(id)) continue;
            const entry = {
              id,
              group,
              title: displayTitle(id),
              workspace: label(id),
              workspaceKey: owner.get(id) ?? "ungrouped",
              project: project(id),
              updatedAt: byId[id].updatedAt,
              pinned: pins.has(id),
              archived: false,
            };
            if (passesSearchFilters(entry)) quick.push(entry);
            if (quick.length === 8) break;
          }
          return {
            total: quick.length,
            counts: {
              all: quick.length,
              sessions: 0,
              workspaces: 0,
              content: 0,
            },
            all: quick,
            titleRows: [],
            workspaceRows: [],
            bodyRows: [],
          };
        }
        const needle = normalizeSearch(searchText),
          terms = searchTerms,
          // "Archived only" is itself a request to look inside the archive, so
          // it overrides the broader "include archived" scope switch.
          inScope = (id) =>
            searchArchive || searchFilters.archived || !archives.has(id),
          include = (id) => valid(id) && !byId[id].blank && inScope(id);
        const content = hits?.items ?? [];
        const entries = new Map(),
          ensure = (id) => {
            if (!entries.has(id))
              entries.set(id, {
                id,
                order: Infinity,
                snippet: "",
                titleHit: false,
                bodyHit: false,
                workspaceHit: false,
                updatedAt: 0,
                title: "",
                orig: "",
                workspace: "",
                workspaceKey: "",
                project: "",
                pinned: false,
                archived: false,
                hostTitle: "",
                hostCwd: "",
                seq: null,
              });
            return entries.get(id);
          };
        // A Host hit keeps list order: the Host already ranks message matches,
        // and a session outside this list has no local row of its own.
        content.forEach((item, index) => {
          if (!item || typeof item.sessionId !== "string") return;
          const id = item.sessionId;
          if (byId[id]) {
            if (!include(id)) return;
          } else if (!inScope(id)) return;
          const entry = ensure(id),
            flags = searchMatchFlags(item);
          entry.order = Math.min(entry.order, index);
          entry.snippet = entry.snippet || item.snippet || "";
          entry.titleHit = entry.titleHit || flags.title;
          entry.bodyHit = entry.bodyHit || flags.body;
          entry.hostTitle = item.title || entry.hostTitle;
          entry.hostCwd = item.cwd || entry.hostCwd;
          if (entry.seq === null && Number.isInteger(item.seq) && item.seq >= 0)
            entry.seq = item.seq;
          const updated = Number(item.updatedAt);
          if (Number.isFinite(updated) && updated > entry.updatedAt)
            entry.updatedAt = updated;
          if (byId[id]) {
            const current = searchStoredTitle(id),
              oldHost = hostOriginalTitle(item);
            entry.title = current;
            entry.orig =
              searchStoredOriginalTitle(id) ||
              (oldHost && oldHost !== current ? oldHost : "");
            entry.workspaceKey = owner.get(id) ?? "ungrouped";
            entry.workspace = label(id);
            entry.project = project(id);
            entry.pinned = pins.has(id);
            entry.archived = archives.has(id);
          } else {
            // A Host hit outside this list still has to answer the project,
            // workspace and date filters; its cwd and update time are the only
            // durable signals available.
            const path = shortPath(item.cwd || "");
            entry.title = hostOriginalTitle(item) || t("untitled");
            entry.orig = "";
            entry.workspaceKey = item.cwd ? `cwd:${item.cwd}` : "unknown";
            entry.workspace = path || t("ungrouped");
            entry.project = shortName(path || t("ungrouped"));
            entry.pinned = false;
            entry.archived = archives.has(id);
          }
        });
        // Loaded sessions match their title and workspace name without waiting
        // for the Host answer, so typing stays useful while the index builds.
        for (const id of list.ids) {
          if (!include(id)) continue;
          const entry = ensure(id);
          entry.title = searchStoredTitle(id);
          // Keep a stale Host title discovered above: it is the old original
          // title this row should still expose.
          entry.orig = entry.orig || searchStoredOriginalTitle(id);
          entry.workspaceKey = owner.get(id) ?? "ungrouped";
          entry.workspace = label(id);
          entry.project = project(id);
          entry.pinned = pins.has(id);
          entry.archived = archives.has(id);
          entry.updatedAt = byId[id]?.updatedAt ?? entry.updatedAt;
          const rawTitle = byId[id]?.title;
          // Short arbitrary fragments are too noisy for opaque identifiers.
          if (needle.length >= 6 && normalizeSearch(id).startsWith(needle)) {
            entry.idHit = true;
            entry.titleHit = true;
          }
          if (
            includesAllTerms(entry.title, terms) ||
            includesAllTerms(entry.orig, terms) ||
            includesAllTerms(prefs.aliases?.[id] || "", terms) ||
            (typeof rawTitle === "string" &&
              includesAllTerms(stripNumber(rawTitle), terms))
          )
            entry.titleHit = true;
          if (includesAllTerms(entry.workspace, terms))
            entry.workspaceHit = true;
          if (includesAllTerms(entry.project, terms)) entry.workspaceHit = true;
        }
        const titleRows = [],
          bodyRows = [],
          workspaceRows = [],
          all = [];
        for (const entry of entries.values()) {
          if (!entry.titleHit && !entry.bodyHit && !entry.workspaceHit)
            continue;
          if (!entry.title) {
            entry.title =
              hostOriginalTitle({ title: entry.hostTitle }) || t("untitled");
            entry.workspace =
              entry.workspace || shortPath(entry.hostCwd) || t("ungrouped");
            entry.archived = archives.has(entry.id);
          }
          if (!passesSearchFilters(entry)) continue;
          const row = {
            ...entry,
            score: entry.idHit
              ? normalizeSearch(entry.id) === needle
                ? 2000
                : 1500
              : titleRelevance(entry.title, terms, searchText),
            snippet: entry.bodyHit ? entry.snippet : "",
          };
          if (entry.titleHit) titleRows.push(row);
          if (entry.bodyHit) bodyRows.push(row);
          if (entry.workspaceHit) workspaceRows.push(row);
          all.push({
            ...row,
            group: entry.titleHit
              ? "sessions"
              : entry.bodyHit
                ? "content"
                : "workspaces",
          });
        }
        const rank = { sessions: 0, content: 1, workspaces: 2 };
        titleRows.sort(
          (a, b) =>
            b.score - a.score ||
            b.updatedAt - a.updatedAt ||
            a.id.localeCompare(b.id),
        );
        bodyRows.sort(
          (a, b) =>
            a.order - b.order ||
            b.updatedAt - a.updatedAt ||
            a.id.localeCompare(b.id),
        );
        workspaceRows.sort(
          (a, b) =>
            b.updatedAt - a.updatedAt ||
            a.title.localeCompare(b.title) ||
            a.id.localeCompare(b.id),
        );
        all.sort(
          (a, b) =>
            rank[a.group] - rank[b.group] ||
            (a.group === "sessions"
              ? b.score - a.score ||
                b.updatedAt - a.updatedAt ||
                a.id.localeCompare(b.id)
              : a.group === "content"
                ? a.order - b.order ||
                  b.updatedAt - a.updatedAt ||
                  a.id.localeCompare(b.id)
                : b.updatedAt - a.updatedAt ||
                  a.title.localeCompare(b.title) ||
                  a.id.localeCompare(b.id)),
        );
        return {
          total: all.length,
          counts: {
            all: all.length,
            sessions: titleRows.length,
            workspaces: workspaceRows.length,
            content: bodyRows.length,
          },
          all,
          titleRows,
          workspaceRows,
          bodyRows,
        };
      }
      // One view of the results for both the list and the keyboard: counts per
      // tab, the rows of the selected tab, and the slice actually rendered.
      function searchView() {
        const built = searchRows();
        const rows =
          findTab === "sessions"
            ? built.titleRows
            : findTab === "workspaces"
              ? built.workspaceRows
              : findTab === "content"
                ? built.bodyRows
                : built.all;
        const selected = find?.activeId
          ? rows.findIndex((row) => row.id === find.activeId)
          : -1;
        const active = selected >= 0 ? selected : 0;
        return {
          all: { total: built.total, rows: built.all },
          counts: built.counts,
          rows,
          shown: rows.slice(0, Math.max(limit, active + 1)),
          active,
        };
      }
      function resetFind(query = find.query) {
        restorePending.current = null;
        setRestoreStatus("");
        closeFindContext();
        if (!sanitizeQuery(query).trim()) setFindTab("all");
        setFind({ query, suggestions: find.suggestions });
      }
      function shortPath(path) {
        if (typeof path !== "string") return "";
        const parts = path.split("/").filter(Boolean);
        return parts.length === 0 ? path : parts[parts.length - 1];
      }
      function openFind() {
        if (find !== null) {
          findInput.current?.focus?.();
          findInput.current?.select?.();
          return;
        }
        if (lock.current || busy || rename) return;
        setMenu(null);
        closeFindContext();
        setSearchFilters((value) => ({ ...value, open: false }));
        setFindTab("all");
        setRestoreStatus("");
        const suggestions = new Map(previous.map((id) => [id, "visited"]));
        for (const id of recent([...pinIds, ...recentIds], byId)) {
          if (
            id === active ||
            suggestions.has(id) ||
            !shortcutEligible(id) ||
            !(
              byId[id].updatedAt >= startTime &&
              byId[id].updatedAt < tomorrow.getTime()
            )
          )
            continue;
          suggestions.set(id, "recent");
        }
        setFind({ query: "", suggestions });
      }
      function closeFind() {
        restorePending.current = null;
        findComposing.current = false;
        closeFindContext();
        setFind(null);
        setHits(null);
        setFindTab("all");
        setRestoreStatus("");
        findTrigger.current?.focus?.();
      }
      function openResult(row) {
        const id = typeof row === "string" ? row : row?.id;
        if (!id) return;
        const seq =
          typeof row?.seq === "number" && Number.isInteger(row.seq)
            ? row.seq
            : null;
        const query = row?.query || searchText;
        const openAndLocate = () => {
          // Any open invalidates an older pending locate. A title-only hit has
          // no target seq, so it simply opens the conversation normally.
          locateGeneration += 1;
          const generation = locateGeneration;
          api.open(id);
          if (seq === null) return;
          // Defer one task so the click that closed the palette has finished
          // before the new conversation binds; name still checks the
          // generation so a later open cancels a stale jump.
          setTimeout(() => {
            if (generation !== locateGeneration) return;
            void locateInConversation(api, id, seq, query, () => {
              if (mounted.current) setNotice(t("locateFailed"));
            });
          }, 0);
        };
        if (!archives.has(id)) {
          closeFind();
          openAndLocate();
          return;
        }
        if (restorePending.current?.id === id) return;
        // An archived conversation cannot be opened directly: the host's
        // openSession would create a new blank conversation. Restore it to
        // its workspace first, then open it. Keep the palette open with the
        // failure if the restore is rejected.
        const request = { id };
        restorePending.current = request;
        setRestoreStatus(t("searchRestoring"));
        let operation = restoring.current.get(id);
        if (!operation) {
          operation = Promise.resolve()
            .then(() => api.restore(id))
            .finally(() => restoring.current.delete(id));
          restoring.current.set(id, operation);
        }
        operation.then(
          () => {
            if (!mounted.current || restorePending.current !== request) return;
            restorePending.current = null;
            closeFind();
            openAndLocate();
          },
          (reason) => {
            if (!mounted.current || restorePending.current !== request) return;
            restorePending.current = null;
            setRestoreStatus(
              t("restoreFailed") + ": " + String(reason?.message || reason),
            );
          },
        );
      }
      function exposeWorkspace(id) {
        if (view === "activity") showView("workspaces");
        const key = owner.get(id) ?? "ungrouped";
        if (prefs.hiddenWorkspaces?.includes(key))
          update({
            hiddenWorkspaces: prefs.hiddenWorkspaces.filter((x) => x !== key),
          });
        if (fold[key]) {
          const next = { ...fold };
          delete next[key];
          setFold(next);
        }
        return key;
      }
      function locateCurrent() {
        if (!active) return;
        exposeWorkspace(active);
        if (archives.has(active)) setShowArchived(true);
        setReveal({ id: active });
      }
      function navigateToWorkspace(id) {
        setRevealWorkspace(exposeWorkspace(id));
      }
      // Cmd/Ctrl+F belongs to the global search from any conversation. The
      // listener runs in the capture phase so the browser's own find never
      // opens on top of the palette.
      const openFindRef = React.useRef(openFind);
      openFindRef.current = openFind;
      React.useEffect(() => {
        function onKey(e) {
          if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
          if (String(e.key).toLowerCase() !== "f") return;
          e.preventDefault();
          e.stopPropagation();
          openFindRef.current();
        }
        window.addEventListener("keydown", onKey, true);
        return () => {
          window.removeEventListener("keydown", onKey, true);
        };
      }, []);
      function selectResult(activeId, limit) {
        // Cancel the old navigation only. The host restoration is still shared.
        if (restorePending.current && restorePending.current.id !== activeId) {
          restorePending.current = null;
          setRestoreStatus("");
        }
        setFind({ ...find, activeId, limit });
      }
      function findKeys(e) {
        if (
          e.isComposing ||
          e.nativeEvent?.isComposing ||
          e.keyCode === 229 ||
          findComposing.current
        )
          return;
        if (
          e.defaultPrevented ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey
        )
          return;
        const tag = e.target?.tagName?.toLowerCase();
        if (
          tag &&
          tag !== "dialog" &&
          (tag !== "input" || e.target.type !== "search")
        )
          return;
        const { rows, active } = results;
        if (!rows.length) return;
        if (e.key === "Enter") {
          e.preventDefault();
          openResult(rows[active]);
          return;
        }
        const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[
          e.key
        ];
        if (!Number.isInteger(delta)) return;
        e.preventDefault();
        const next = Math.max(0, Math.min(rows.length - 1, active + delta));
        selectResult(
          rows[next].id,
          Math.max(limit, Math.ceil((next + 1) / SEARCH_LIMIT) * SEARCH_LIMIT),
        );
      }
      function target(key, ids, rowId, e) {
        const id = drag.current;
        if (
          lock.current ||
          ws.phase !== "ready" ||
          ws.state === "loading" ||
          !id ||
          !eligible(id) ||
          (key !== "pins" &&
            (fold[key] || (owner.get(id) || "ungrouped") !== key))
        )
          return null;
        const shown = shownIds(key, ids);
        let before,
          edge = "end";
        if (rowId !== undefined) {
          if (!shown.includes(rowId)) return null;
          const rect = e.currentTarget.getBoundingClientRect();
          edge = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
          before = edge === "before" ? rowId : shown[shown.indexOf(rowId) + 1];
        }
        if (before === id) return null;
        const sameSection = dragSource.current === key;
        if (
          sameSection &&
          move(shown, id, before).every((x, i) => x === shown[i])
        )
          return null;
        return { key, before, row: rowId, edge };
      }
      function hover(e, key, ids, rowId) {
        e.stopPropagation();
        const next = target(key, ids, rowId, e);
        setOver(next);
        if (next) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }
      }
      function leave(e) {
        if (!e.currentTarget.contains(e.relatedTarget)) setOver(null);
      }
      function indicator(key, ids, rowId) {
        if (!over || over.key !== key || over.row !== rowId) return undefined;
        // Revalidate after snapshot changes without retaining a DOM event.
        const current = target(key, ids, rowId, {
          clientY: over.edge === "before" ? 0 : 1,
          currentTarget: {
            getBoundingClientRect: () => ({ top: 0, height: 1 }),
          },
        });
        return current && current.before === over.before
          ? over.edge
          : undefined;
      }
      function drop(e, key, ids, rowId) {
        e.preventDefault();
        e.stopPropagation();
        const next = target(key, ids, rowId, e);
        const id = drag.current;
        drag.current = null;
        setHeld(null);
        setOver(null);
        if (!next) return;
        run(async () => {
          const startingPrefs = prefsRef.current;
          if (key === "pins" && !pins.has(id)) await api.pin(id);
          else if (
            key !== "pins" &&
            dragSource.current === "pins" &&
            pins.has(id)
          )
            await api.unpin(id);
          if (prefsRef.current !== startingPrefs) {
            if (mounted.current) setError(t("orderChanged"));
            return;
          }
          reorder(key, reconcile([id, ...ids], ids), id, next.before);
        });
      }
      function closeMenu(restoreFocus = true) {
        setMenu(null);
        if (restoreFocus) focusPending.current = true;
      }
      function openMenu(id, origin) {
        if (lock.current || rename) return;
        holdOrder(id, menuKey.current);
        actionOrigin.current = origin;
        setMenu(id);
        drag.current = null;
        setOver(null);
      }
      function menuKeys(e) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeMenu();
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          const items = [
            ...e.currentTarget.querySelectorAll(
              '[role="menuitem"]:not(:disabled)',
            ),
          ];
          const index = items.indexOf(e.target);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? items.length - 1
                : (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length;
          items[next]?.focus();
        }
      }
      function ago(value) {
        const time = Number(value);
        if (!Number.isFinite(time) || time <= 0) return "";
        const diff = Date.now() - time;
        if (diff < 60_000) return t("timeJustNow");
        const minutes = Math.floor(diff / 60_000);
        if (minutes < 60)
          return t("timeMinutes").replace("{n}", String(minutes));
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return t("timeHours").replace("{n}", String(hours));
        const days = Math.floor(hours / 24);
        if (days < 30) return t("timeDays").replace("{n}", String(days));
        const date = new Date(time),
          month = String(date.getMonth() + 1).padStart(2, "0"),
          day = String(date.getDate()).padStart(2, "0");
        return `${date.getFullYear()}-${month}-${day}`;
      }
      function hidePreview() {
        clearTimeout(previewTimer.current);
        previewController.current?.abort();
        setPreview(null);
      }
      React.useEffect(
        () => () => {
          clearTimeout(previewTimer.current);
          previewController.current?.abort();
        },
        [],
      );
      function showPreview(node, id, key) {
        hidePreview();
        if (
          prefs.previews === false ||
          menu ||
          rename ||
          drag.current ||
          byId[id].blank
        )
          return;
        previewTimer.current = setTimeout(async () => {
          if (!node.isConnected) return;
          const box = node.getBoundingClientRect(),
            controller = new AbortController();
          previewController.current = controller;
          const base = {
            id,
            key,
            left: Math.max(
              4,
              Math.min(box.right + 10, window.innerWidth - 350),
            ),
            top: Math.max(4, Math.min(box.top, window.innerHeight - 270)),
          };
          setPreview(base);
          try {
            const detail = await api.preview(id, controller.signal);
            if (!controller.signal.aborted)
              setPreview({
                ...base,
                user: detail.user,
                assistant: detail.assistant,
              });
          } catch {
            /* Older hosts still show local title and time. */
          }
        }, 400);
      }
      function row(id, key, ids, fixed = false, members = ids) {
        if (!visible(id)) return null;
        if (holding?.id === id && holding.key === key) holding.visible = true;
        const archived = archives.has(id),
          projectName = byId[id].blank ? "" : project(id),
          badge =
            !projectName || customProject(id)
              ? [projectName]
              : badgeLines(projectSource(id), searchLang() === "zh"),
          workspaceName = label(id),
          status = statuses.get(id),
          activity = eligible(id) ? activityOf(id, key === "activity") : null,
          waiting = activity === "waiting" && waitingFor(status),
          running = activity === "running",
          failed = activity === "failed",
          completed = activity === "completed";
        const fixedOrder = key === "pins" && prefs.mode === "hybrid";
        const movable =
          !fixed && eligible(id) && (!fixedOrder || lockedPins.has(id));
        // Move within the visible group without displacing interleaved groups.
        function stepRow(delta) {
          if (
            !movable ||
            busy ||
            lock.current ||
            rename ||
            selected.length ||
            prefsRef.current !== prefs ||
            ws.phase !== "ready" ||
            ws.state === "loading"
          )
            return;
          const items = shownIds(key, members),
            index = items.indexOf(id);
          const neighbor = items[index + delta];
          if (index < 0 || !neighbor) return;
          const swap = (x) => (x === id ? neighbor : x === neighbor ? id : x);
          if (fixedOrder) {
            if (lockedPins.has(neighbor))
              update({ locked: prefs.locked.map(swap) });
            return;
          }
          const orders = { ...prefs.orders, [key]: ids.map(swap) };
          update({
            mode: prefs.mode === "recent" ? "manual" : prefs.mode,
            orders,
          });
        }
        const unread = completed || status?.completionUnread === true;
        const markAllowed =
          !archived && (!api.can || api.can(id, "sessionStatus/mark"));
        const localOnly =
          completed &&
          !status?.completionUnread &&
          (!markAllowed || !readingReady);
        const forkAllowed = !api.can || api.can(id, "session/fork");
        return h(
          "div",
          { key: id, className: "gp-row-wrap" },
          h(
            "div",
            {
              className: "gp-row",
              "data-session": id,
              "data-checked": selected.includes(id),
              "data-selected": id === active,
              "data-running": running ? "true" : undefined,
              "data-flash": flash === id ? "true" : undefined,
              "data-drop": fixed ? undefined : indicator(key, ids, id),
              draggable:
                !fixed &&
                !busy &&
                !rename &&
                !menu &&
                ws.phase === "ready" &&
                !archived &&
                !byId[id].blank,
              onContextMenu: (e) => {
                if (
                  e.target.closest("input,textarea") ||
                  byId[id].blank ||
                  rename
                )
                  return;
                e.preventDefault();
                e.stopPropagation();
                hidePreview();
                menuKey.current = key;
                openMenu(
                  id,
                  e.currentTarget.querySelector(".gp-title:not([disabled])") ||
                    e.currentTarget.querySelector(
                      ".gp-actions button:not([disabled])",
                    ),
                );
              },
              onDragStart: (e) => {
                if (
                  fixed ||
                  rename ||
                  menu ||
                  lock.current ||
                  e.target?.closest("button,input,form")
                ) {
                  e.preventDefault();
                  return;
                }
                hidePreview();
                holdOrder(id, key);
                dragSource.current = key;
                drag.current = id;
                e.dataTransfer.setData("text/plain", id);
                e.dataTransfer.effectAllowed = "move";
              },
              onDragEnd: () => {
                drag.current = null;
                setHeld(null);
                setOver(null);
              },
              onDragOver: fixed ? undefined : (e) => hover(e, key, ids, id),
              onDragLeave: fixed ? undefined : leave,
              onDrop: fixed ? undefined : (e) => drop(e, key, ids, id),
            },
            selected.length > 0 &&
              !byId[id].blank &&
              h("input", {
                type: "checkbox",
                disabled: busy,
                "aria-label": t("select") + " " + displayTitle(id),
                checked: selected.includes(id),
                onChange: (e) => selectRow(e, id),
              }),
            !byId[id].blank &&
              !(rename?.id === id && rename.key === key) &&
              h(
                "span",
                {
                  className: "gp-project",
                  "data-lines": badge.length,
                  "data-long": badge.length === 1 && badge[0].length > 7,
                  "aria-label": badge.join(" "),
                  style: {
                    "--gp-tint":
                      prefs.colors?.[projectName] || tint(projectName),
                  },
                  title:
                    badge.join(" ") === workspaceName
                      ? workspaceName
                      : `${badge.join(" ")} · ${workspaceName}`,
                },
                ...badge.map((line, key) => h("span", { key }, line)),
              ),
            rename?.id === id && rename.key === key
              ? h(
                  "form",
                  {
                    className: "gp-rename",
                    onClick: (e) => e.stopPropagation(),
                    onDragStart: (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    },
                    onSubmit: (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const value = rename.value.trim();
                      if (!value || composing.current) return;
                      run(async () => {
                        await api.rename(id, value);
                        if (mounted.current) {
                          setRename(null);
                          focusPending.current = true;
                        }
                      });
                    },
                    onKeyDown: (e) => {
                      e.stopPropagation();
                      if (
                        e.isComposing ||
                        e.nativeEvent?.isComposing ||
                        e.keyCode === 229 ||
                        composing.current
                      ) {
                        if (e.key === "Enter") e.preventDefault();
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelRename();
                      }
                    },
                  },
                  h("input", {
                    ref: focusRename.current,
                    "aria-label": t("rename"),
                    value: rename.value,
                    disabled: busy,
                    onCompositionStart: () => {
                      composing.current = true;
                    },
                    onCompositionEnd: () => {
                      composing.current = false;
                    },
                    onChange: (e) =>
                      setRename({ id, key, value: e.target.value }),
                  }),
                  h(
                    "button",
                    {
                      type: "submit",
                      disabled: busy || !rename.value.trim(),
                      "aria-label": t("save"),
                      title: t("save"),
                    },
                    "✓",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      disabled: busy,
                      onClick: cancelRename,
                      "aria-label": t("cancel"),
                      title: t("cancel"),
                    },
                    "×",
                  ),
                )
              : h(
                  "button",
                  {
                    className: "gp-title",
                    "aria-current": id === active ? "true" : undefined,
                    "aria-keyshortcuts": !movable
                      ? undefined
                      : "Alt+ArrowUp Alt+ArrowDown",
                    onKeyDown: (e) => {
                      if (
                        !movable ||
                        !e.altKey ||
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.isComposing ||
                        e.repeat ||
                        !["ArrowUp", "ArrowDown"].includes(e.key)
                      )
                        return;
                      e.preventDefault();
                      e.stopPropagation();
                      hidePreview();
                      stepRow(e.key === "ArrowUp" ? -1 : 1);
                    },
                    "aria-disabled": archived && !selected.length,
                    "aria-label": displayTitle(id),
                    "aria-describedby":
                      preview?.id === id && preview.key === key
                        ? "gp-preview"
                        : undefined,
                    onMouseEnter: (e) => showPreview(e.currentTarget, id, key),
                    onMouseLeave: hidePreview,
                    onFocus: (e) => {
                      if (e.currentTarget.matches(":focus-visible"))
                        showPreview(e.currentTarget, id, key);
                    },
                    onBlur: hidePreview,
                    onClick: (e) => {
                      hidePreview();
                      if (
                        !byId[id].blank &&
                        (selected.length ||
                          e?.metaKey ||
                          e?.ctrlKey ||
                          e?.shiftKey)
                      )
                        return selectRow(e, id);
                      if (!archived) {
                        locateGeneration++;
                        api.open(id);
                      }
                    },
                  },
                  displayTitle(id),
                ),
            (waiting || failed) &&
              h(
                "span",
                {
                  className: "gp-state",
                  role: "img",
                  "aria-label": waiting || t("failed"),
                  title: waiting || t("failed"),
                  "data-failure": failed,
                },
                failed ? "!" : "?",
              ),
            completed &&
              h("span", {
                className: "gp-completed",
                role: "img",
                "aria-label": t("completed"),
                title: t("completed"),
              }),
            !byId[id].blank &&
              h(
                "span",
                { className: "gp-actions" },
                running
                  ? h(
                      "span",
                      {
                        className: "gp-spin",
                        role: "img",
                        "aria-label": t("running"),
                        title: t("running"),
                      },
                      spinnerIcon(),
                    )
                  : null,
                h(
                  "span",
                  { className: "gp-row-actions" },
                  h(
                    "button",
                    {
                      disabled: busy || archived || Boolean(rename),
                      title: t(pins.has(id) ? "unpin" : "pin"),
                      "aria-label": t(pins.has(id) ? "unpin" : "pin"),
                      onClick: () =>
                        run(() => (pins.has(id) ? api.unpin(id) : api.pin(id))),
                    },
                    pinIcon(pins.has(id)),
                  ),
                  h(
                    "button",
                    {
                      disabled: busy || Boolean(rename),
                      title: t(archived ? "restore" : "archive"),
                      "aria-label": t(archived ? "restore" : "archive"),
                      onClick: () =>
                        run(() => (archived ? api.restore(id) : archive(id))),
                    },
                    archiveIcon(),
                  ),
                ),
              ),
          ),
          menu === id &&
            menuKey.current === key &&
            h(
              "div",
              {
                className: "gp-menu gp-row-menu",
                role: "menu",
                "aria-label": t("more"),
                ref: (node) => {
                  if (node && !node.contains(node.ownerDocument.activeElement))
                    node.querySelector('[role="menuitem"]')?.focus();
                },
                onKeyDown: menuKeys,
                onBlur: (e) => {
                  if (
                    e.relatedTarget !== actionOrigin.current &&
                    !e.currentTarget.contains(e.relatedTarget)
                  )
                    closeMenu(false);
                },
                onContextMenu: (e) => e.preventDefault(),
              },
              ...[
                "rename",
                ...(localOnly
                  ? ["dismissReply"]
                  : markAllowed
                    ? [unread ? "markRead" : "markUnread"]
                    : []),
                ...(forkAllowed ? ["fork"] : []),
                "copySessionId",
                ...(key === "pins" || fixed ? ["navigateWorkspace"] : []),
                archived ? "restore" : "archive",
                ...(movable || (fixedOrder && eligible(id))
                  ? ["up", "down"]
                  : []),
                "alias",
                "project",
                "select",
                ...(pins.has(id)
                  ? [prefs.locked?.includes(id) ? "unlock" : "lock"]
                  : []),
              ].map((action) =>
                h(
                  "button",
                  {
                    key: action,
                    role: "menuitem",
                    disabled:
                      busy ||
                      ((action === "markRead" || action === "markUnread") &&
                        !readingReady),
                    onClick: () => {
                      closeMenu(
                        action !== "rename" && action !== "navigateWorkspace",
                      );
                      if (lock.current) return;
                      if (action === "rename") {
                        composing.current = false;
                        setError("");
                        setRename({ id, key, value: originalTitle(id) });
                        return;
                      }
                      if (action === "navigateWorkspace")
                        return navigateToWorkspace(id);
                      if (action === "copySessionId") {
                        void copySessionIdText(id);
                        return;
                      }
                      if (action === "dismissReply")
                        return dismissReply(id, runs.get(id));
                      if (action === "markRead" || action === "markUnread") {
                        if (!readingReady) return;
                        const completion = runs.get(id);
                        return run(async () => {
                          try {
                            await api.mark(id, action === "markUnread");
                          } catch {
                            throw new Error(t("readingFailed"));
                          }
                          if (action === "markRead")
                            dismissReply(id, completion);
                        });
                      }
                      if (action === "fork")
                        return run(async () => {
                          try {
                            await api.fork(id);
                          } catch (e) {
                            const code =
                              e?.rpcError?.code ?? e?.data?.code ?? e?.code;
                            throw new Error(
                              t(
                                code === "session/migration-required"
                                  ? "forkRequiresOpen"
                                  : "forkFailed",
                              ),
                            );
                          }
                        });
                      if (action === "alias" || action === "project")
                        return editField(
                          action === "alias" ? "aliases" : "sessionProjects",
                          id,
                          t(action),
                        );
                      if (action === "select")
                        return selectRow(
                          { currentTarget: actionOrigin.current },
                          id,
                        );
                      if (action === "lock" || action === "unlock")
                        return update({
                          mode: "hybrid",
                          locked:
                            action === "lock"
                              ? [...(prefs.locked || []), id]
                              : (prefs.locked || []).filter((x) => x !== id),
                        });
                      if (action === "up" || action === "down") {
                        if (movable) return stepRow(action === "up" ? -1 : 1);
                        // Preserve the menu's existing hybrid promotion for unfixed pins.
                        if (fixedOrder && eligible(id)) {
                          const index = members.indexOf(id);
                          reorder(
                            key,
                            ids,
                            id,
                            action === "up"
                              ? members[Math.max(0, index - 1)]
                              : members[index + 2],
                          );
                        }
                        return;
                      }
                      run(async () => {
                        if (action === "archive") await archive(id);
                        else await api[action](id);
                      });
                    },
                  },
                  t(action),
                ),
              ),
            ),
        );
      }
      function arrangeWorkspaces(id, target, after = false) {
        if (
          !workspaceById.has(id) ||
          !workspaceById.has(target) ||
          workspacePinned(id) !== workspacePinned(target)
        )
          return;
        const before = after
          ? workspaceIds[workspaceIds.indexOf(target) + 1]
          : target;
        update({ workspaceOrder: move(workspaceIds, id, before) });
      }
      function foldWorkspaces(except) {
        setFold((current) => {
          const next = { ...current };
          for (const g of workspaceGroups)
            next[g.workspaceId] = except !== true && g.workspaceId !== except;
          return next;
        });
      }
      function bucket(name, caption, items, key) {
        if (!items.length) return null;
        return h(
          "section",
          { key: name },
          h(
            "button",
            {
              className: "gp-bucket",
              disabled: Boolean(rename),
              "aria-expanded": !fold[name],
              onClick: (event) =>
                toggleFold(event?.currentTarget, () =>
                  setFold((current) => ({
                    ...current,
                    [name]: !current[name],
                  })),
                ),
            },
            fold[name] ? "▸" : "▾",
            caption,
            h("span", { className: "gp-count" }, items.length),
          ),
          !fold[name] &&
            items.map((id) =>
              row(
                id,
                key,
                key === "pins" ? pinIds : items,
                key !== "pins",
                items,
              ),
            ),
        );
      }
      function pinList() {
        const visiblePins = pinIds.filter(visible);
        if (!visiblePins.length)
          return h(
            "div",
            { className: "gp-note gp-empty" },
            t("empty") + " " + t("pinExpiry"),
          );
        if (!prefs.view || prefs.view === "flat")
          return visiblePins.map((id) => row(id, "pins", pinIds));
        const buckets = new Map();
        for (const id of visiblePins) {
          const name =
            prefs.view === "project"
              ? project(id)
              : prefs.memberships?.[id] || t("ungroup");
          if (!buckets.has(name)) buckets.set(name, []);
          buckets.get(name).push(id);
        }
        return Array.from(buckets, ([name, items]) =>
          bucket(prefs.view + ":" + name, name, items, "pins"),
        );
      }
      function recentList() {
        const sections = { today: [], yesterday: [], older: [] };
        for (const id of byTime(recentIds, rankAt)) {
          const ts = rankAt(id);
          sections[
            ts >= today ? "today" : ts >= yesterday ? "yesterday" : "older"
          ].push(id);
        }
        return Object.entries(sections).map(([name, items]) =>
          bucket("bucket:" + name, t(name), items, "recent"),
        );
      }
      function dialog(caption, close, ...children) {
        return h(
          "dialog",
          {
            className: "gp-settings",
            "aria-label": caption,
            ref: (node) => {
              if (node && !node.open) node.showModal();
            },
            onCancel: (e) => {
              e.preventDefault();
              close();
            },
          },
          h(
            "header",
            null,
            h("strong", null, caption),
            h("button", { "aria-label": t("cancel"), onClick: close }, "×"),
          ),
          ...children,
        );
      }
      function assignGroup(name) {
        if (
          name.length > 64 ||
          ["constructor", "prototype", "__proto__"].includes(name)
        )
          throw Error(t("invalidOrder"));
        const memberships = { ...prefs.memberships };
        for (const id of selected) {
          if (name) memberships[id] = name;
          else delete memberships[id];
        }
        update({
          memberships,
          groups: name
            ? [...new Set([...(prefs.groups || []), name])]
            : prefs.groups || [],
        });
        setSelected([]);
      }
      function bulkBar() {
        return h(
          "div",
          { className: "gp-bulk", role: "group", "aria-label": t("select") },
          h("strong", null, selected.length),
          ...["pin", "unpin", "archive", "restore"].map((action) =>
            h(
              "button",
              {
                key: action,
                disabled: busy,
                onClick: () =>
                  action === "archive"
                    ? setBatchConfirm([...selected])
                    : batch(action, selected),
              },
              t(action),
            ),
          ),
          h(
            "select",
            {
              "aria-label": t("group"),
              value: "",
              disabled: busy,
              onChange: (e) => {
                const value = e.target.value;
                if (value === "new")
                  setEditor({
                    label: t("newGroup"),
                    value: "",
                    submit: assignGroup,
                  });
                else assignGroup(value === "clear" ? "" : value.slice(2));
              },
            },
            h("option", { value: "", disabled: true }, t("group")),
            h("option", { value: "new" }, t("newGroup")),
            h("option", { value: "clear" }, t("ungroup")),
            ...(prefs.groups || []).map((name) =>
              h("option", { key: name, value: "g:" + name }, name),
            ),
          ),
          h(
            "button",
            { disabled: busy, onClick: () => setSelected([]) },
            t("cancel"),
          ),
        );
      }
      function settingsPanel() {
        function renameGroup(oldName, name) {
          if (oldName === name) return;
          if (
            name.length > 64 ||
            ["constructor", "prototype", "__proto__"].includes(name)
          )
            throw Error(t("invalidOrder"));
          const memberships = { ...prefsRef.current.memberships };
          for (const [id, current] of Object.entries(memberships))
            if (current === oldName) {
              if (name) memberships[id] = name;
              else delete memberships[id];
            }
          const groups = [
            ...new Set(
              (prefsRef.current.groups || [])
                .filter((x) => x !== oldName)
                .concat(name ? [name] : []),
            ),
          ];
          const nextFold = { ...prefsRef.current.fold };
          if (name && nextFold["custom:" + oldName])
            nextFold["custom:" + name] = true;
          delete nextFold["custom:" + oldName];
          update({ groups, memberships, fold: nextFold });
        }
        const toggle = (field, id) => {
          const items = prefs[field] || [];
          update({
            [field]: items.includes(id)
              ? items.filter((x) => x !== id)
              : [...items, id],
          });
        };
        const action = (label, onClick, disabled = false) =>
          h("button", { onClick, disabled }, label);
        const orderedGroups = workspaceIds.map((id) => workspaceById.get(id));
        const colorNames = [
          ...new Set([
            ...list.ids.filter(valid).map(project),
            ...Object.values(prefs.projects || {}),
          ]),
        ];
        return dialog(
          t("settings"),
          () => setPanel(null),
          h(
            "label",
            null,
            t("recentSessions"),
            h(
              "select",
              {
                value: prefs.recentWorkdays
                  ? "work"
                  : String(prefs.recentDays || 7),
                onChange: (e) =>
                  update({
                    recentWorkdays: e.target.value === "work",
                    recentDays:
                      e.target.value === "work" ? 3 : Number(e.target.value),
                  }),
              },
              ...[1, 3, "work", 7, 14, 30].map((n) =>
                h(
                  "option",
                  { key: n, value: n },
                  n === "work"
                    ? t("workdays")
                    : t("days").replace("{n}", String(n)),
                ),
              ),
            ),
          ),
          h(
            "label",
            null,
            h("input", {
              type: "checkbox",
              checked: prefs.previews !== false,
              onChange: (e) => update({ previews: e.target.checked }),
            }),
            t("preview"),
          ),
          action(
            t("onlyCurrent"),
            () => {
              const id = owner.get(active) || "ungrouped";
              if (prefs.hiddenWorkspaces?.includes(id))
                toggle("hiddenWorkspaces", id);
              foldWorkspaces(id);
              setPanel(null);
            },
            !active,
          ),
          h("h3", null, t("workspaces")),
          ...orderedGroups.map(({ workspaceId: id, title: name }, i) =>
            h(
              "section",
              { key: id },
              h("span", null, name),
              h("input", {
                "aria-label": t("project") + " " + name,
                placeholder: shortName(name),
                maxLength: 24,
                defaultValue: prefs.projects?.[id] || "",
                onBlur: (e) => {
                  const value = e.target.value.trim(),
                    projects = { ...prefsRef.current.projects };
                  if (value) projects[id] = value;
                  else delete projects[id];
                  update({ projects });
                },
              }),
              action(
                "↑",
                () => arrangeWorkspaces(id, workspaceIds[i - 1]),
                !i ||
                  workspacePinned(id) !== workspacePinned(workspaceIds[i - 1]),
              ),
              action(
                "↓",
                () => arrangeWorkspaces(id, workspaceIds[i + 1], true),
                i === workspaceIds.length - 1 ||
                  workspacePinned(id) !== workspacePinned(workspaceIds[i + 1]),
              ),
              action(workspacePinned(id) ? t("unlock") : t("lock"), () =>
                toggle("pinnedWorkspaces", id),
              ),
              action(
                prefs.hiddenWorkspaces?.includes(id) ? t("restore") : t("hide"),
                () => toggle("hiddenWorkspaces", id),
              ),
            ),
          ),
          h("h3", null, t("project")),
          ...colorNames.map((name) =>
            h(
              "label",
              { key: name },
              h("span", null, name),
              h("input", {
                type: "color",
                value: prefs.colors?.[name] || tint(name),
                onChange: (e) =>
                  update({
                    colors: { ...prefs.colors, [name]: e.target.value },
                  }),
              }),
            ),
          ),
          h("h3", null, t("custom")),
          action(t("newGroup"), () => {
            setPanel(null);
            setEditor({
              label: t("newGroup"),
              value: "",
              submit: (name) => renameGroup("", name),
            });
          }),
          ...(prefs.groups || []).map((name) =>
            h(
              "section",
              { key: "custom:" + name },
              h("span", null, name),
              action(t("rename"), () => {
                setPanel(null);
                setEditor({
                  label: t("group"),
                  value: name,
                  submit: (value) => renameGroup(name, value),
                });
              }),
              action(t("ungroup"), () => {
                if (window.confirm(`${name} → ${t("ungroup")}?`))
                  renameGroup(name, "");
              }),
            ),
          ),
          h(
            "footer",
            null,
            action(t("exportPrefs"), () => {
              const a = document.createElement("a");
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(prefs, null, 2)], {
                  type: "application/json",
                }),
              );
              a.download = "global-pins-settings.json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            }),
            h(
              "label",
              null,
              t("importPrefs"),
              h("input", {
                type: "file",
                accept: ".json",
                onChange: (e) => importPrefs(e.target.files?.[0]),
              }),
            ),
          ),
        );
      }
      function menuOption(field, value) {
        const checked =
          (field === "mode" ? prefs.mode : prefs.view || "flat") === value;
        return h(
          "button",
          {
            key: value,
            type: "button",
            disabled: busy || ws.phase !== "ready",
            "aria-pressed": checked,
            onClick: (e) => {
              const popup = e.currentTarget.closest("details");
              popup.open = false;
              popup.querySelector("summary").focus();
              if (!checked) update({ [field]: value });
            },
          },
          t(value),
          h("span", { "aria-hidden": "true" }, checked ? "✓" : ""),
        );
      }
      if (!p.wide)
        return h(
          "button",
          { onClick: p.expandSidebar, title: t("pins") },
          pinIcon(),
        );
      return h(
        "section",
        {
          className: "gp",
          "aria-label": t("pins"),
          onKeyDown: (e) => {
            if (
              e.key === "Escape" &&
              !e.isComposing &&
              !e.nativeEvent?.isComposing
            ) {
              hidePreview();
              if (
                !find &&
                !rename &&
                !menu &&
                !panel &&
                !editor &&
                !batchConfirm &&
                !busy
              )
                setSelected([]);
            }
            if (
              rename &&
              e.key === "Escape" &&
              !e.isComposing &&
              !e.nativeEvent?.isComposing &&
              !composing.current
            ) {
              e.preventDefault();
              e.stopPropagation();
              cancelRename();
            }
          },
        },
        h(
          "style",
          null,
          css +
            `
.gp-row-wrap{position:relative}
.gp-row-menu{position:absolute;right:0;top:100%;z-index:20;min-width:150px;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);backdrop-filter:blur(18px) saturate(1.5);-webkit-backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.35)}
.gp-row-menu button{text-align:left}
.gp-confirm{width:min(460px,100%);max-height:none}
.gp-confirm-list{margin:0;padding:0 14px;list-style:none;display:flex;flex-direction:column;gap:6px}
.gp-confirm-items{margin:4px 0 0;padding-left:16px;list-style:disc;font-size:12px;color:var(--dsw-alias-label-secondary)}
.gp-confirm-actions{display:flex;justify-content:flex-end;gap:8px;padding:10px 12px 12px;border-top:1px solid var(--dsw-alias-border-l1)}
.gp-confirm-actions button{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:6px 14px}
.gp-confirm-go{font-weight:600;border-color:currentColor}
`,
        ),
        preview &&
          h(
            "aside",
            {
              id: "gp-preview",
              className: "gp-preview",
              role: "tooltip",
              popover: "manual",
              ref: (node) => {
                if (node?.showPopover && !node.matches(":popover-open"))
                  node.showPopover();
              },
              style: { left: preview.left, top: preview.top },
            },
            h("strong", null, title(preview.id)),
            h(
              "small",
              null,
              [label(preview.id), ago(byId[preview.id]?.updatedAt)]
                .filter(Boolean)
                .join(" · "),
            ),
            preview.user && h("p", null, preview.user),
            preview.assistant && h("p", null, "AI · ", preview.assistant),
          ),
        panel && settingsPanel(),
        batchConfirm &&
          dialog(
            t("archive"),
            () => setBatchConfirm(null),
            h("p", null, t("batchArchive")),
            h(
              "ul",
              null,
              ...batchConfirm.map((id) =>
                h("li", { key: id }, displayTitle(id)),
              ),
            ),
            h(
              "footer",
              null,
              h(
                "button",
                { autoFocus: true, onClick: () => setBatchConfirm(null) },
                t("cancel"),
              ),
              h(
                "button",
                {
                  className: "gp-batch-go",
                  onClick: () => {
                    setBatchConfirm(null);
                    return batch("archive", batchConfirm);
                  },
                },
                t("archive"),
              ),
            ),
          ),
        report &&
          dialog(
            t("done") + " " + report.done,
            () => setReport(null),
            report.skipped.length > 0 && h("strong", null, t("skipped")),
            h(
              "ul",
              null,
              ...report.skipped.map((s, i) => h("li", { key: i }, s)),
            ),
          ),
        syncError &&
          h(
            "div",
            { className: "gp-error", role: "alert" },
            syncError,
            h(
              "button",
              { onClick: () => retrySettings(false) },
              t("retrySave"),
            ),
            h(
              "button",
              { onClick: () => retrySettings(true) },
              t("reloadSettings"),
            ),
            h("button", { onClick: () => setPanel("settings") }, t("settings")),
          ),
        selected.length > 0 && bulkBar(),
        editor &&
          h(
            "form",
            {
              className: "gp-menu",
              onSubmit: (e) => {
                e.preventDefault();
                const value = editor.value.trim();
                if (value || editor.allowEmpty)
                  run(async () => {
                    await editor.submit(value);
                    if (mounted.current) setEditor(null);
                  });
              },
              onKeyDown: (e) => {
                if (e.key === "Escape") setEditor(null);
              },
            },
            h(
              "label",
              null,
              editor.label,
              h("input", {
                autoFocus: true,
                value: editor.value,
                maxLength:
                  editor.label === t("alias")
                    ? 512
                    : editor.label === t("project")
                      ? 24
                      : 64,
                onChange: (e) =>
                  setEditor({ ...editor, value: e.target.value }),
              }),
            ),
            h(
              "button",
              {
                type: "submit",
                disabled: busy || (!editor.allowEmpty && !editor.value.trim()),
              },
              t("save"),
            ),
            h(
              "button",
              {
                type: "button",
                disabled: busy,
                onClick: () => setEditor(null),
              },
              t("cancel"),
            ),
          ),
        (ws.phase !== "ready" || ws.state === "loading") &&
          h("div", { className: "gp-note", role: "status" }, t("loading")),
        ws.error &&
          h(
            "div",
            { className: "gp-error", role: "alert" },
            ws.error.message || String(ws.error),
          ),
        error &&
          h(
            "div",
            { className: "gp-error", role: "alert" },
            t("failure"),
            ": ",
            error,
          ),
        notice && h("div", { className: "gp-note", role: "status" }, notice),
        h(
          "div",
          { className: "gp-header gp-toolbar" },
          h(
            "button",
            {
              type: "button",
              className: "gp-back",
              disabled: !previous.length || busy || Boolean(rename),
              title: previous.length
                ? t("switchBack") + ": " + displayTitle(previous[0])
                : t("switchBack"),
              "aria-label": t("switchBack"),
              onClick: () => {
                if (!previous.length || busy || rename) return;
                hidePreview();
                locateGeneration++;
                api.open(previous[0]);
              },
            },
            h(
              "svg",
              {
                width: 16,
                height: 16,
                viewBox: "0 0 16 16",
                "aria-hidden": "true",
              },
              h("path", {
                d: "M13 8H3m5-5L3 8l5 5",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: 1.5,
                strokeLinecap: "round",
                strokeLinejoin: "round",
              }),
            ),
          ),
          h(
            "button",
            {
              ref: findTrigger,
              className: "gp-search-open",
              title: t("searchOpen") + " · " + shortcutLabel,
              "aria-label": t("searchOpen"),
              "aria-keyshortcuts": "Meta+f Control+f",
              disabled: busy || Boolean(rename),
              onClick: openFind,
            },
            searchIcon(),
            h("span", { className: "gp-search-label" }, t("searchEntry")),
            h(
              "kbd",
              { className: "gp-kbd", "aria-hidden": "true" },
              shortcutLabel,
            ),
          ),
          h(
            "button",
            {
              className: "gp-locate",
              title: t("locate"),
              "aria-label": t("locate"),
              disabled: !active || busy || Boolean(rename),
              onClick: locateCurrent,
            },
            locateIcon(),
          ),
          h(
            "button",
            {
              type: "button",
              className: "gp-new",
              title: t("new"),
              "aria-label": t("new"),
              disabled: busy || Boolean(rename),
              onClick: () => {
                if (!lock.current && !busy && !rename) api.start();
              },
            },
            h(
              "svg",
              {
                width: 16,
                height: 16,
                viewBox: "0 0 16 16",
                "aria-hidden": "true",
              },
              h("path", {
                d: "M8 2.5v11M2.5 8h11",
                stroke: "currentColor",
                strokeWidth: 1.5,
                strokeLinecap: "round",
              }),
            ),
          ),
          h(
            "details",
            {
              className: "gp-sort",
              onToggle: (e) => {
                if (e.currentTarget.open && scrollBox.current) {
                  e.currentTarget.style.setProperty(
                    "--gp-room",
                    `${scrollBox.current.clientHeight}px`,
                  );
                }
              },
              onBlur: (e) => {
                if (!e.currentTarget.contains(e.relatedTarget))
                  e.currentTarget.open = false;
              },
              onKeyDown: (e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector("summary").focus();
                }
              },
            },
            h(
              "summary",
              {
                title: t("sort"),
                "aria-label": t("sort"),
                "aria-disabled": busy || ws.phase !== "ready",
                onClick: (e) => {
                  if (busy || ws.phase !== "ready") e.preventDefault();
                },
              },
              h(
                "svg",
                {
                  width: 16,
                  height: 16,
                  viewBox: "0 0 16 16",
                  fill: "currentColor",
                  "aria-hidden": "true",
                },
                ...[3, 8, 13].map((cx) =>
                  h("circle", { key: cx, cx, cy: 8, r: 1.2 }),
                ),
              ),
            ),
            h(
              "div",
              {
                className: "gp-sort-options",
                role: "group",
                "aria-label": t("sort"),
              },
              ...["manual", "recent", "hybrid"].map((mode) =>
                menuOption("mode", mode),
              ),
              ...["flat", "project", "custom"].map((view) =>
                menuOption("view", view),
              ),
              h(
                "button",
                {
                  onClick: (e) => {
                    e.currentTarget.closest("details").open = false;
                    setPanel("settings");
                  },
                },
                t("settings"),
              ),
            ),
          ),
          h(
            "div",
            {
              className: "gp-tabs",
              role: "tablist",
              "aria-label": t("sidebarViews"),
              onKeyDown: (e) => {
                if (
                  e.altKey ||
                  e.ctrlKey ||
                  e.metaKey ||
                  e.shiftKey ||
                  e.isComposing
                )
                  return;
                const at = views.findIndex(([id]) => id === view);
                const index = {
                  Home: 0,
                  End: views.length - 1,
                  ArrowLeft: (at + views.length - 1) % views.length,
                  ArrowRight: (at + 1) % views.length,
                }[e.key];
                if (!Number.isInteger(index)) return;
                e.preventDefault();
                const button =
                  e.currentTarget.querySelectorAll('[role="tab"]')[index];
                button.focus();
                showView(views[index][0]);
              },
            },
            views.map(([id, caption, description, count]) =>
              h(
                "button",
                {
                  key: id,
                  type: "button",
                  role: "tab",
                  id: "gp-tab-" + id,
                  tabIndex: view === id ? 0 : -1,
                  "aria-controls": view === id ? "gp-content" : undefined,
                  "data-tab": id,
                  "data-waiting":
                    id === "activity" && activityGroups.waiting.length > 0
                      ? "true"
                      : undefined,
                  className: "gp-tab",
                  disabled: busy || Boolean(rename),
                  "aria-selected": view === id,
                  "aria-label":
                    id === "activity"
                      ? description
                      : description + " · " + count,
                  "aria-description":
                    id === "pins" ? t("pinExpiry") : undefined,
                  title:
                    id === "activity"
                      ? description
                      : description +
                        " · " +
                        count +
                        (id === "pins" ? "\n" + t("pinExpiry") : ""),
                  onClick: () => showView(id),
                },
                caption,
                h(
                  "span",
                  { className: "gp-count", "aria-hidden": "true" },
                  String(count),
                ),
              ),
            ),
          ),
        ),
        h(
          "div",
          { className: "gp-scroll", ref: scrollBox, onScroll: hidePreview },
          view === "pins" &&
            h(
              "div",
              {
                className: "gp-drop",
                id: "gp-content",
                role: "tabpanel",
                "aria-labelledby": "gp-tab-pins",
                "data-drop": indicator("pins", pinIds),
                onDragOver: (e) => hover(e, "pins", pinIds),
                onDragLeave: leave,
                onDrop: (e) => drop(e, "pins", pinIds),
              },
              h("div", { className: "gp-pins" }, pinList()),
            ),
          view === "recent" &&
            h(
              "section",
              {
                className: "gp-group gp-recent",
                id: "gp-content",
                role: "tabpanel",
                "aria-labelledby": "gp-tab-recent",
                "aria-label": t("recentSessions"),
              },
              recentIds.length > 0
                ? recentList()
                : h("div", { className: "gp-note gp-empty" }, t("emptyWindow")),
            ),
          view === "activity" &&
            h(
              "section",
              {
                className: "gp-activity",
                id: "gp-content",
                role: "tabpanel",
                "aria-labelledby": "gp-tab-activity",
              },
              activityCount
                ? Object.entries(activityGroups).map(([kind, items]) =>
                    bucket(
                      "activity:" + kind,
                      t(kind),
                      byTime(items, rankAt),
                      "activity",
                    ),
                  )
                : h(
                    "div",
                    { className: "gp-note gp-empty", role: "status" },
                    t("activityEmpty"),
                  ),
            ),
          view !== "activity" &&
            h(
              "div",
              view === "workspaces"
                ? {
                    id: "gp-content",
                    role: "tabpanel",
                    "aria-labelledby": "gp-tab-workspaces",
                  }
                : { className: "gp-below-shortcuts" },
              h(
                "div",
                { className: "gp-header gp-section" },
                h("strong", null, t("workspaces")),
                h(
                  "span",
                  { className: "gp-count", "aria-hidden": "true" },
                  String(workspaceGroups.length),
                ),
                h(
                  "button",
                  {
                    className: "gp-action",
                    title: t("add"),
                    "aria-label": t("add"),
                    disabled:
                      busy ||
                      Boolean(rename) ||
                      Boolean(editor) ||
                      ws.phase !== "ready" ||
                      ws.state === "loading",
                    onClick: addWorkspace,
                  },
                  "+",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "gp-fold-all",
                    disabled: Boolean(rename),
                    onClick: (e) =>
                      toggleFold(e?.currentTarget, () =>
                        foldWorkspaces(allFolded),
                      ),
                  },
                  t(allFolded ? "expandAll" : "collapseAll"),
                ),
              ),
              ...workspaceGroups.map((g) => {
                const ids = ordered(g.sessionIds, g.workspaceId),
                  shown = ids.filter(visible);
                return h(
                  "section",
                  {
                    key: g.workspaceId,
                    className: "gp-group",
                    "data-workspace": g.workspaceId,
                    "data-drop": indicator(g.workspaceId, ids),
                    onDragOver: (e) => hover(e, g.workspaceId, ids),
                    onDragLeave: leave,
                    onDrop: (e) => drop(e, g.workspaceId, ids),
                  },
                  h(
                    "div",
                    {
                      className: "gp-header",
                      "data-flash":
                        flashWorkspace === g.workspaceId ? "true" : undefined,
                      draggable:
                        g.workspaceId !== "ungrouped" && !rename && !busy,
                      onDragStart: (e) => {
                        workspaceDrag.current = g.workspaceId;
                        e.dataTransfer.setData("text/plain", g.workspaceId);
                        e.stopPropagation();
                      },
                      onDragEnd: () => {
                        workspaceDrag.current = null;
                      },
                      onDragOver: (e) => {
                        if (workspaceDrag.current) {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      },
                      onDrop: (e) => {
                        if (workspaceDrag.current) {
                          e.preventDefault();
                          e.stopPropagation();
                          const box = e.currentTarget.getBoundingClientRect();
                          arrangeWorkspaces(
                            workspaceDrag.current,
                            g.workspaceId,
                            e.clientY >= box.top + box.height / 2,
                          );
                          workspaceDrag.current = null;
                        }
                      },
                    },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "gp-workspace-toggle",
                        title: g.title,
                        disabled: Boolean(rename),
                        "aria-expanded": !fold[g.workspaceId],
                        onClick: (e) =>
                          toggleFold(e?.currentTarget, () =>
                            setFold((current) => ({
                              ...current,
                              [g.workspaceId]: !current[g.workspaceId],
                            })),
                          ),
                      },
                      h(
                        "span",
                        { className: "gp-chevron", "aria-hidden": "true" },
                        fold[g.workspaceId] ? "▸" : "▾",
                      ),
                      h("strong", null, g.title),
                      h(
                        "span",
                        { className: "gp-count", "aria-hidden": "true" },
                        String(shown.length),
                      ),
                    ),
                    g.workspaceId !== "ungrouped" &&
                      h(
                        "button",
                        {
                          title: t("new"),
                          disabled: busy || Boolean(rename),
                          onClick: () => api.start(g.workspaceId),
                        },
                        "+",
                      ),
                    g.workspaceId !== "ungrouped" &&
                      api.canEditWorkspace?.(g.workspaceId) !== false &&
                      h(
                        "button",
                        {
                          title: t(
                            api.editWorkspace ? "editWorkspace" : "rename",
                          ),
                          onClick: () =>
                            api.editWorkspace
                              ? api.editWorkspace(g.workspaceId)
                              : setEditor({
                                  label: t("rename"),
                                  value: g.title,
                                  submit: (title) =>
                                    api.renameWorkspace(g.workspaceId, title),
                                }),
                        },
                        "✎",
                      ),
                  ),
                  !fold[g.workspaceId] &&
                    shown.map((id) => row(id, g.workspaceId, ids)),
                );
              }),
              h(
                "label",
                { className: "gp-note gp-archive-toggle" },
                h("input", {
                  type: "checkbox",
                  checked: showArchived,
                  onChange: (e) => setShowArchived(e.target.checked),
                }),
                t("archived"),
              ),
            ),
        ),
        find !== null &&
          h(
            "dialog",
            {
              ref: findDialog,
              className: "gp-find",
              "aria-label": t("searchOpen"),
              closedby: "any",
              onKeyDown: findKeys,
              onCancel: (e) => {
                e.preventDefault?.();
                closeFind();
              },
              onMouseDown: (e) => {
                if (e.target === e.currentTarget) closeFind();
              },
            },
            (() => {
              const { all, counts, rows, shown, active } = results,
                total = rows.length;
              const filterCount = searchFilterCount(),
                projectOptions = searchFilters.open
                  ? Array.from(
                      new Set(
                        list.ids
                          .filter((id) => valid(id) && !byId[id]?.blank)
                          .map((id) => project(id)),
                      ),
                    ).sort((a, b) => a.localeCompare(b))
                  : [],
                workspaceOptions = workspaceGroups.map((group) => ({
                  key: group.workspaceId,
                  title: group.title,
                })),
                applyFilter = (patch) => {
                  setSearchFilters((value) => ({ ...value, ...patch }));
                  resetFind();
                };
              const pending =
                searchText !== "" && (!hits || hits.status === "loading");
              const failed =
                hits?.status === "error"
                  ? hits.error
                  : hits?.incomplete
                    ? t("partialSearch")
                    : "";
              const ready = hits?.status === "ready";
              const building = hits?.status === "building";
              const indexedText =
                hits && hits.total > 0
                  ? t("searchIndexing")
                      .replace("{i}", String(hits.indexed))
                      .replace("{n}", String(hits.total))
                  : t("searchIndexingFirst");
              const statusText =
                pending && shown.length === 0
                  ? t("searching")
                  : failed
                    ? t("searchFailed") + ": " + failed
                    : building
                      ? indexedText
                      : ready && shown.length === 0
                        ? filterCount > 0
                          ? st("noFilterMatch")
                          : all.rows.length > 0
                            ? t("emptyTab")
                            : t("noMatches")
                        : "";
              const empty = searchText === "",
                matchKey = (row) =>
                  row.idHit
                    ? "searchId"
                    : row.titleHit && row.bodyHit
                      ? "matchBoth"
                      : row.bodyHit
                        ? "matchBody"
                        : row.titleHit
                          ? "matchTitle"
                          : "matchWorkspace",
                groupCount = (group) =>
                  all.rows.filter((row) => row.group === group).length;
              return h(
                "div",
                {
                  className: "gp-find-panel",
                },
                h(
                  "div",
                  { className: "gp-find-head" },
                  h(
                    "span",
                    { className: "gp-find-icon", "aria-hidden": "true" },
                    searchIcon(),
                  ),
                  h("input", {
                    ref: findInput,
                    className: "gp-find-input",
                    type: "search",
                    role: "combobox",
                    value: find.query,
                    placeholder: t("searchPlaceholder"),
                    "aria-label": t("searchPlaceholder"),
                    "aria-controls": "gp-find-results",
                    "aria-expanded": true,
                    "aria-autocomplete": "list",
                    "aria-activedescendant":
                      shown.length > 0
                        ? `gp-find-option-${Math.min(active, shown.length - 1)}`
                        : undefined,
                    autoComplete: "off",
                    spellCheck: false,
                    enterKeyHint: "go",
                    onCompositionStart: () => {
                      findComposing.current = true;
                    },
                    onCompositionEnd: () => {
                      findComposing.current = false;
                    },
                    onChange: (e) => {
                      resetFind(e.target.value);
                    },
                  }),
                  searchText !== ""
                    ? h(
                        "button",
                        {
                          type: "button",
                          className: "gp-find-clear",
                          title: t("clearSearch"),
                          "aria-label": t("clearSearch"),
                          onClick: () => {
                            findInput.current?.focus?.();
                            resetFind("");
                          },
                        },
                        "×",
                      )
                    : null,
                  h(
                    "div",
                    { className: "gp-find-tools" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "gp-find-filter-toggle",
                        "aria-expanded": searchFilters.open ? "true" : "false",
                        "aria-controls": "gp-find-filters",
                        onClick: () =>
                          setSearchFilters((value) => ({
                            ...value,
                            open: !value.open,
                          })),
                      },
                      st("filter"),
                      filterCount > 0
                        ? h(
                            "span",
                            { className: "gp-find-count" },
                            String(filterCount),
                          )
                        : null,
                    ),
                    h(
                      "label",
                      {
                        className: "gp-find-archive",
                        title: t("searchArchivedHint"),
                      },
                      h("input", {
                        type: "checkbox",
                        checked: searchArchive,
                        onChange: (e) => {
                          const next = e.target.checked;
                          resetFind();
                          setSearchArchive(next);
                          update({ searchArchived: next });
                          try {
                            window.localStorage.setItem(
                              SEARCH_ARCHIVE_KEY,
                              next ? "true" : "false",
                            );
                          } catch {
                            // Private mode or a blocked origin: keep the in-memory
                            // choice for this session instead of failing the toggle.
                          }
                        },
                      }),
                      h("span", null, t("searchArchived")),
                    ),
                  ),
                ),
                searchFilters.open &&
                  h(
                    "div",
                    {
                      id: "gp-find-filters",
                      className: "gp-find-filters",
                      role: "group",
                      "aria-label": st("filter"),
                    },
                    h(
                      "label",
                      { className: "gp-find-field" },
                      h("span", null, st("filterProject")),
                      h(
                        "select",
                        {
                          value: searchFilters.project,
                          onChange: (e) =>
                            applyFilter({ project: e.target.value }),
                        },
                        h("option", { value: "" }, st("anyProject")),
                        projectOptions.map((name) =>
                          h("option", { key: name, value: name }, name),
                        ),
                      ),
                    ),
                    h(
                      "label",
                      { className: "gp-find-field" },
                      h("span", null, st("filterWorkspace")),
                      h(
                        "select",
                        {
                          value: searchFilters.workspace,
                          onChange: (e) =>
                            applyFilter({ workspace: e.target.value }),
                        },
                        h("option", { value: "" }, st("anyWorkspace")),
                        workspaceOptions.map((option) =>
                          h(
                            "option",
                            { key: option.key, value: option.key },
                            option.title,
                          ),
                        ),
                      ),
                    ),
                    h(
                      "label",
                      { className: "gp-find-field" },
                      h("span", null, st("filterDate")),
                      h(
                        "select",
                        {
                          value: searchFilters.date,
                          onChange: (e) =>
                            applyFilter({ date: e.target.value }),
                        },
                        SEARCH_DATE_RANGES.map((range) =>
                          h(
                            "option",
                            { key: range, value: range },
                            st(
                              range === "all"
                                ? "dateAll"
                                : range === "today"
                                  ? "dateToday"
                                  : range === "7d"
                                    ? "date7"
                                    : "date30",
                            ),
                          ),
                        ),
                      ),
                    ),
                    h(
                      "div",
                      { className: "gp-find-filters-foot" },
                      h(
                        "label",
                        { className: "gp-find-check" },
                        h("input", {
                          type: "checkbox",
                          checked: searchFilters.pinned,
                          onChange: (e) =>
                            applyFilter({ pinned: e.target.checked }),
                        }),
                        h("span", null, st("filterPinned")),
                      ),
                      h(
                        "label",
                        { className: "gp-find-check" },
                        h("input", {
                          type: "checkbox",
                          checked: searchFilters.archived,
                          onChange: (e) =>
                            applyFilter({ archived: e.target.checked }),
                        }),
                        h("span", null, st("filterArchivedOnly")),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          className: "gp-find-reset",
                          disabled: filterCount === 0,
                          onClick: () => applyFilter(defaultFilters),
                        },
                        st("resetFilters"),
                      ),
                    ),
                  ),
                findContext &&
                  h(
                    "section",
                    {
                      id: "gp-find-context",
                      className: "gp-find-context",
                      "aria-label": st("contextTitle"),
                    },
                    h(
                      "div",
                      { className: "gp-find-context-head" },
                      h("strong", null, st("contextTitle")),
                      h(
                        "span",
                        {
                          className: "gp-find-context-title",
                          title: findContext.id,
                        },
                        findContext.title || displayTitle(findContext.id),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          className: "gp-find-context-close",
                          title: st("contextClose"),
                          "aria-label": st("contextClose"),
                          onClick: closeFindContext,
                        },
                        "×",
                      ),
                    ),
                    findContext.incomplete &&
                      h(
                        "div",
                        { className: "gp-find-context-status", role: "status" },
                        t("partialSearch"),
                      ),
                    findContext.status === "loading"
                      ? h(
                          "div",
                          {
                            className: "gp-find-context-status",
                            role: "status",
                          },
                          st("contextLoading"),
                        )
                      : findContext.status === "gone" ||
                          findContext.status === "unsupported" ||
                          findContext.status === "error"
                        ? h(
                            "div",
                            {
                              className: "gp-find-context-status",
                              role: "status",
                              title: findContext.error || undefined,
                            },
                            findContext.status === "gone"
                              ? st("contextGone")
                              : findContext.status === "unsupported"
                                ? st("contextUnsupported")
                                : t("searchFailed") + ": " + findContext.error,
                          )
                        : findContext.messages.length === 0
                          ? h(
                              "div",
                              { className: "gp-find-context-status" },
                              st("contextEmpty"),
                            )
                          : h(
                              "div",
                              {
                                className: "gp-find-context-list",
                                role: "list",
                                "aria-label": st("contextTitle"),
                              },
                              findContext.messages.map((message, index) =>
                                h(
                                  "div",
                                  {
                                    key: message.key + "-" + index,
                                    role: "listitem",
                                    className: "gp-find-context-msg",
                                    "data-match": message.match
                                      ? "true"
                                      : undefined,
                                    "aria-current":
                                      index === findContext.index
                                        ? "true"
                                        : undefined,
                                  },
                                  h(
                                    "span",
                                    { className: "gp-find-context-role" },
                                    message.role === "assistant"
                                      ? st("roleAssistant")
                                      : st("roleUser"),
                                  ),
                                  h(
                                    "span",
                                    { className: "gp-find-context-text" },
                                    ...markedRuns(message.text),
                                  ),
                                ),
                              ),
                            ),
                    h(
                      "div",
                      { className: "gp-find-context-foot" },
                      h(
                        "button",
                        {
                          type: "button",
                          disabled:
                            findContext.status !== "ready" ||
                            findContext.offset <= 0,
                          onClick: () =>
                            requestContext(
                              findContext.id,
                              findContext.query,
                              Math.max(0, findContext.offset - 1),
                              findContext.title,
                            ),
                        },
                        "↑ " + st("contextPrev"),
                      ),
                      findContext.total > 0
                        ? h(
                            "span",
                            { className: "gp-find-context-pos" },
                            st("contextPosition")
                              .replace("{i}", String(findContext.offset + 1))
                              .replace(
                                "{n}",
                                String(findContext.total) +
                                  (findContext.truncated ? "+" : ""),
                              ),
                          )
                        : null,
                      h(
                        "button",
                        {
                          type: "button",
                          disabled:
                            findContext.status !== "ready" ||
                            findContext.total === 0 ||
                            findContext.offset >= findContext.total - 1,
                          onClick: () =>
                            requestContext(
                              findContext.id,
                              findContext.query,
                              findContext.offset + 1,
                              findContext.title,
                            ),
                        },
                        st("contextNext") + " ↓",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          disabled:
                            findContext.status !== "ready" ||
                            findContext.messages.length === 0,
                          onClick: copyFindContext,
                        },
                        st("contextCopy"),
                      ),
                      findContext.copy
                        ? h(
                            "span",
                            {
                              className: "gp-find-context-pos",
                              role: "status",
                            },
                            findContext.copy === "ok"
                              ? st("contextCopied")
                              : st("contextCopyFailed"),
                          )
                        : null,
                      h(
                        "button",
                        {
                          type: "button",
                          onClick: jumpFindContext,
                          title: st("contextJumpHint"),
                        },
                        st("contextJump"),
                      ),
                      h(
                        "span",
                        { className: "gp-find-context-note" },
                        st("contextJumpHint"),
                      ),
                    ),
                  ),
                empty &&
                  !shown.length &&
                  h(
                    "div",
                    { className: "gp-find-empty" },
                    h(
                      "span",
                      {
                        className: "gp-find-empty-icon",
                        "aria-hidden": "true",
                      },
                      searchIcon(),
                    ),
                    h(
                      "strong",
                      null,
                      filterCount ? st("noFilterMatch") : t("searchEmptyTitle"),
                    ),
                    h("span", null, t("searchEmptyHint")),
                    filterCount > 0 &&
                      !searchFilters.open &&
                      h(
                        "button",
                        {
                          type: "button",
                          className: "gp-find-reset",
                          onClick: () => {
                            applyFilter(defaultFilters);
                            findInput.current?.focus?.();
                          },
                        },
                        t("clearQuickFilters"),
                      ),
                  ),
                h(
                  "div",
                  {
                    id: "gp-find-results",
                    className: "gp-find-results",
                    role: "listbox",
                    "aria-label": t("searchOpen"),
                  },
                  shown.map((row, i) => {
                    const header =
                      findTab === "all" &&
                      (i === 0 || row.group !== shown[i - 1].group)
                        ? h(
                            "div",
                            {
                              key: "group-" + row.group,
                              className: "gp-find-group",
                              role: "presentation",
                            },
                            t(
                              SEARCH_GROUP_LABELS[row.group] || "groupSessions",
                            ),
                            h(
                              "span",
                              { className: "gp-find-count" },
                              String(groupCount(row.group)),
                            ),
                          )
                        : null;
                    return [
                      header,
                      h(
                        "div",
                        {
                          key: row.id + "-item",
                          className: "gp-find-item",
                          "data-quick": empty || undefined,
                        },
                        h(
                          "button",
                          {
                            key: row.id,
                            id: `gp-find-option-${i}`,
                            role: "option",
                            "aria-selected": i === active,
                            tabIndex: -1,
                            "data-active": i === active ? "true" : undefined,
                            className: "gp-find-row",
                            title: row.title,
                            onClick: () => openResult(row),
                          },
                          h(
                            "span",
                            { className: "gp-find-title" },
                            ...markedRuns(row.title),
                            row.idHit
                              ? h(
                                  "span",
                                  { className: "gp-find-orig" },
                                  " · ",
                                  ...markedRuns(row.id),
                                )
                              : null,
                            row.orig
                              ? h(
                                  "span",
                                  {
                                    key: "orig",
                                    className: "gp-find-orig",
                                    title: st("originalTitle"),
                                  },
                                  " · " + row.orig,
                                )
                              : null,
                          ),
                          h(
                            "span",
                            { className: "gp-find-where" },
                            row.archived
                              ? h(
                                  "span",
                                  { className: "gp-find-chip" },
                                  t("chipArchived"),
                                )
                              : null,
                            row.workspace
                              ? h(
                                  "span",
                                  { className: "gp-find-workspace" },
                                  row.workspace,
                                )
                              : null,
                            ago(row.updatedAt)
                              ? h(
                                  "span",
                                  { className: "gp-find-time" },
                                  ago(row.updatedAt),
                                )
                              : null,
                          ),
                          !empty &&
                            h(
                              "span",
                              {
                                className: "gp-find-badge",
                                "data-match": matchKey(row),
                              },
                              t(matchKey(row)),
                            ),
                          row.snippet
                            ? h(
                                "span",
                                { className: "gp-find-snippet" },
                                ...markedRuns(row.snippet),
                              )
                            : null,
                        ),
                        row.bodyHit && searchText !== ""
                          ? h(
                              "button",
                              {
                                key: row.id + "-context",
                                type: "button",
                                className: "gp-find-context-open",
                                title: st("contextOpenHint"),
                                onClick: (e) => {
                                  e.stopPropagation?.();
                                  requestContext(
                                    row.id,
                                    searchText,
                                    0,
                                    row.title,
                                  );
                                },
                              },
                              st("contextOpen"),
                            )
                          : null,
                      ),
                    ];
                  }),
                ),
                restoreStatus &&
                  h(
                    "div",
                    { className: "gp-find-status", role: "status" },
                    restoreStatus,
                  ),
                statusText
                  ? h(
                      "div",
                      {
                        className: "gp-find-status",
                        role: "status",
                        title: failed ? hits.error : undefined,
                      },
                      statusText,
                      failed
                        ? h(
                            "button",
                            {
                              type: "button",
                              onClick: () => {
                                findInput.current?.focus?.();
                                setSearchTick((tick) => tick + 1);
                              },
                            },
                            t("searchRetry"),
                          )
                        : null,
                      ready &&
                        shown.length === 0 &&
                        all.rows.length === 0 &&
                        filterCount === 0 &&
                        !failed
                        ? h(
                            "span",
                            { className: "gp-find-status-hint" },
                            t("noMatchesHint"),
                          )
                        : null,
                    )
                  : null,
                total > shown.length &&
                  h(
                    "div",
                    { className: "gp-find-status" },
                    h(
                      "button",
                      {
                        type: "button",
                        onClick: () => {
                          findInput.current?.focus?.();
                          selectResult(
                            rows[shown.length].id,
                            shown.length + SEARCH_LIMIT,
                          );
                        },
                      },
                      t("searchNext").replace(
                        "{n}",
                        String(Math.min(SEARCH_LIMIT, total - shown.length)),
                      ),
                    ),
                  ),
                ready &&
                  hits.hasMore &&
                  h(
                    "div",
                    { className: "gp-find-status", role: "status" },
                    t("searchMore"),
                  ),
                h(
                  "div",
                  { className: "gp-find-hint" },
                  h("span", null, t("searchHint")),
                  !empty && h("span", null, t("searchTabHint")),
                  !empty &&
                    h(
                      "span",
                      { className: "gp-find-scope-note" },
                      t("searchScopeNote"),
                    ),
                ),
                !empty &&
                  h(
                    "div",
                    {
                      className: "gp-find-tabs",
                      role: "tablist",
                      "aria-label": t("searchTabs"),
                      onKeyDown: (e) => {
                        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
                          return;
                        const at = SEARCH_TABS.indexOf(findTab),
                          count = SEARCH_TABS.length;
                        const index = {
                          Home: 0,
                          End: count - 1,
                          ArrowLeft: (at + count - 1) % count,
                          ArrowRight: (at + 1) % count,
                        }[e.key];
                        if (!Number.isInteger(index)) return;
                        e.preventDefault();
                        setFindTab(SEARCH_TABS[index]);
                        resetFind();
                        e.currentTarget
                          ?.querySelectorAll?.('[role="tab"]')
                          [index]?.focus();
                      },
                    },
                    SEARCH_TABS.map((key) =>
                      h(
                        "button",
                        {
                          key,
                          type: "button",
                          role: "tab",
                          className: "gp-find-tab",
                          "aria-selected": findTab === key,
                          tabIndex: findTab === key ? 0 : -1,
                          onClick: () => {
                            setFindTab(key);
                            resetFind();
                          },
                        },
                        t(SEARCH_TAB_LABELS[key]),
                        h(
                          "span",
                          {
                            className: "gp-find-count",
                            "data-zero": counts[key] === 0 ? "true" : undefined,
                          },
                          String(counts[key]),
                        ),
                      ),
                    ),
                  ),
              );
            })(),
          ),
        archiveConfirm !== null &&
          h(
            "dialog",
            {
              className: "gp-find",
              ref: (node) => {
                if (node && !node.open) node.showModal();
              },
              role: "alertdialog",
              "aria-label": t("archiveActive"),
              onCancel: (e) => {
                e.preventDefault();
                if (!busy) setArchiveConfirm(null);
              },
              onMouseDown: (e) => {
                if (e.target === e.currentTarget && !busy)
                  setArchiveConfirm(null);
              },
            },
            h(
              "div",
              {
                className: "gp-find-panel gp-confirm",
                onKeyDown: (e) => {
                  if (e.key === "Escape" && !busy) {
                    e.preventDefault();
                    setArchiveConfirm(null);
                  }
                },
              },
              h("div", { className: "gp-find-group" }, t("archiveActive")),
              h(
                "ul",
                { className: "gp-confirm-list" },
                archiveConfirm.work.map((entry, index) =>
                  h(
                    "li",
                    { key: index },
                    t(activityLabels[entry.kind] || "activityOther"),
                    Array.isArray(entry.items) && entry.items.length > 0
                      ? h(
                          "ul",
                          { className: "gp-confirm-items" },
                          entry.items.map((item, itemIndex) =>
                            h("li", { key: itemIndex }, item.label || item.id),
                          ),
                        )
                      : null,
                  ),
                ),
              ),
              h("div", { className: "gp-note" }, t("archiveActiveNote")),
              h(
                "div",
                { className: "gp-confirm-actions" },
                h(
                  "button",
                  {
                    type: "button",
                    autoFocus: true,
                    disabled: busy,
                    onClick: () => setArchiveConfirm(null),
                  },
                  t("cancel"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "gp-confirm-go",
                    disabled: busy,
                    onClick: () => {
                      const target = archiveConfirm.id;
                      return run(async () => {
                        await api.archive(target, { stopActivity: true });
                        if (mounted.current) setArchiveConfirm(null);
                      });
                    },
                  },
                  t("archiveAndStop"),
                ),
              ),
            ),
          ),
      );
    }
    // Two search surfaces: the sidebar palette searches the Host-backed index
    // over every stored conversation (titles and message text); the
    // conversation header find bar searches only the open conversation's
    // rendered transcript and can page older history in through the Host.
    const LOCAL_FIND_CSS = `.gp-find-open{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.gp-find-open:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.gp-local-find{position:fixed;top:56px;right:24px;z-index:70;display:flex;flex-wrap:wrap;align-items:center;gap:4px;width:min(330px,calc(100vw - 16px));padding:8px;border:1px solid var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-overlay);box-shadow:0 10px 30px rgba(0,0,0,.22);color:var(--dsw-alias-label-primary);font-size:12px}
.gp-local-find input{flex:1;min-width:0;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.gp-local-find input:focus{border-color:var(--dsw-alias-brand-primary,Highlight)}
.gp-local-find-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px}
.gp-local-find-btn:hover:enabled{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.gp-local-find-btn:disabled{opacity:.4;cursor:default}
.gp-local-find-count{min-width:48px;padding:0 4px;text-align:center;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.gp-local-find-note,.gp-local-find-hint{flex-basis:100%;font-size:11px;color:var(--dsw-alias-label-secondary)}
.gp-local-find-more{width:auto;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l3);border-radius:999px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.gp-local-find-more:hover:enabled{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
::highlight(gp-local-hit){background-color:rgba(250,204,21,.42);color:inherit}
::highlight(gp-local-current){background-color:rgba(249,115,22,.78);color:#111}`;

    // Case-insensitive, non-overlapping hits in display order.
    function findMatches(text, query) {
      const haystack = String(text).toLowerCase(),
        needle = String(query).toLowerCase(),
        out = [];
      if (!needle) return out;
      let at = haystack.indexOf(needle);
      while (at !== -1) {
        out.push(at);
        at = haystack.indexOf(needle, at + needle.length);
      }
      return out;
    }

    function stepMatch(index, total, delta) {
      if (!total) return 0;
      return (((index + delta) % total) + total) % total;
    }

    function localFindRegistry() {
      return typeof Highlight === "function" &&
        typeof CSS !== "undefined" &&
        CSS &&
        CSS.highlights
        ? CSS.highlights
        : null;
    }

    function clearLocalFindHighlights() {
      const registry = localFindRegistry();
      if (!registry) return;
      try {
        registry.delete("gp-local-hit");
        registry.delete("gp-local-current");
      } catch {}
    }

    function localTranscriptRoot(sessionId) {
      if (typeof document === "undefined") return null;
      const root = conversationRoot(sessionId);
      if (root) {
        return (
          root.querySelector?.("[data-chat-flow]") ||
          root.querySelector?.('[data-slot="conversation.chat.flow"]') ||
          root
        );
      }
      return null;
    }

    function localTranscriptLength(sessionId) {
      const root = localTranscriptRoot(sessionId);
      return root ? String(root.textContent || "").length : 0;
    }

    function collectLocalMatches(sessionId, query, limit = 300) {
      const root = localTranscriptRoot(sessionId);
      if (!root || typeof document === "undefined" || !query) return [];
      const ranges = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (
        let node = walker.nextNode();
        node && ranges.length < limit;
        node = walker.nextNode()
      ) {
        const parent = node.parentElement;
        if (!parent) continue;
        const tag = String(parent.tagName || "").toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
        if (!String(node.data || "").trim()) continue;
        if (parent.closest?.("[data-gp-find-ui]")) continue;
        for (const at of findMatches(node.data, query)) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + query.length);
          ranges.push(range);
          if (ranges.length >= limit) break;
        }
      }
      return ranges;
    }

    function paintLocalFindHighlights(ranges, index) {
      const registry = localFindRegistry();
      if (!registry) return;
      try {
        registry.set("gp-local-hit", new Highlight(...ranges));
        registry.set(
          "gp-local-current",
          ranges[index] ? new Highlight(ranges[index]) : new Highlight(),
        );
      } catch {
        clearLocalFindHighlights();
      }
    }

    function nextLocalFindPaint() {
      return new Promise((resolve) => {
        if (typeof requestAnimationFrame !== "function") {
          setTimeout(resolve, 50);
          return;
        }
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    }

    function scrollLocalRangeIntoView(sessionId, range) {
      if (!range || typeof document === "undefined") return;
      const node = range.startContainer;
      const element =
        node?.parentElement ||
        (node && node.nodeType === 3 ? node.parentNode : node);
      const target = element?.closest?.("[data-chat-node-key]") || element;
      if (!target || typeof target.scrollIntoView !== "function") return;
      const root = conversationRoot(sessionId);
      const hidden = root ? hiddenAncestor(target, root) : null;
      if (hidden) {
        try {
          hidden.dispatchEvent(new Event("beforematch"));
        } catch {}
      }
      try {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch {}
      if (hidden && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          try {
            target.scrollIntoView({ block: "center", behavior: "smooth" });
          } catch {}
        });
      }
    }

    function SessionFind(p) {
      const { t, api, sessionId } = p,
        anchor = React.useRef(null),
        field = React.useRef(null),
        ranges = React.useRef([]),
        indexRef = React.useRef(0),
        pendingHistory = React.useRef(null),
        pendingJump = React.useRef(null),
        openRef = React.useRef(false);
      const [open, setOpen] = React.useState(false),
        [query, setQuery] = React.useState(""),
        [match, setMatch] = React.useState({ total: 0, index: 0 }),
        [note, setNote] = React.useState(""),
        [tick, setTick] = React.useState(0),
        [box, setBox] = React.useState(null);
      openRef.current = open;

      function paint(index, scroll = true) {
        const total = ranges.current.length;
        if (!total) {
          clearLocalFindHighlights();
          indexRef.current = 0;
          setMatch({ total: 0, index: 0 });
          return;
        }
        const at = stepMatch(index, total, 0);
        indexRef.current = at;
        setMatch({ total, index: at });
        pendingJump.current?.abort();
        clearHighlight();
        const hit = ranges.current[at];
        if (Number.isInteger(hit.seq)) {
          clearLocalFindHighlights();
          const controller = new AbortController();
          pendingJump.current = controller;
          setNote("");
          void locateInConversation(
            api,
            sessionId,
            hit.seq,
            query,
            () => setNote(t("locateFailed")),
            controller.signal,
          );
          return;
        }
        paintLocalFindHighlights(
          ranges.current.filter((item) => !Number.isInteger(item.seq)),
          at,
        );
        if (scroll) scrollLocalRangeIntoView(sessionId, hit);
      }

      React.useEffect(() => {
        setNote("");
        return () => {
          pendingHistory.current = null;
          clearLocalFindHighlights();
        };
      }, [sessionId]);
      function close() {
        pendingHistory.current = null;
        setOpen(false);
        ranges.current = [];
        indexRef.current = 0;
        setMatch({ total: 0, index: 0 });
        setNote("");
        clearLocalFindHighlights();
      }

      function show() {
        const el = anchor.current;
        if (el && typeof el.getBoundingClientRect === "function") {
          const rect = el.getBoundingClientRect();
          setBox({
            top: Math.round((rect.bottom || 52) + 6),
            right: Math.max(
              8,
              Math.round((window.innerWidth || 1200) - (rect.right || 0)),
            ),
          });
        }
        setOpen(true);
        if (typeof requestAnimationFrame === "function")
          requestAnimationFrame(() => {
            field.current?.focus?.();
            field.current?.select?.();
          });
      }

      React.useEffect(() => {
        if (!open) return;
        const term = query.trim();
        const controller = new AbortController();
        ranges.current = [];
        setMatch({ total: 0, index: 0 });
        if (!term) {
          clearLocalFindHighlights();
          return;
        }
        const timer = setTimeout(async () => {
          ranges.current = collectLocalMatches(sessionId, term, 300);
          paint(0);
          if (!api.within) return;
          try {
            const result = await api.within(sessionId, term, controller.signal);
            if (controller.signal.aborted || !Array.isArray(result.items))
              return;
            // Keep per-occurrence navigation on rendered text. Append only
            // messages that do not already have a local range.
            const visible = new Set(
              ranges.current
                .map((range) =>
                  range.startContainer?.parentElement
                    ?.closest?.("[data-chat-node-key]")
                    ?.getAttribute?.("data-chat-node-key"),
                )
                .filter(Boolean),
            );
            const snapshot = visible.size ? api.chatSnapshot(sessionId) : null;
            const older = result.items.filter(
              ({ seq }) =>
                Number.isSafeInteger(seq) &&
                seq >= 0 &&
                !visible.has(chatNodeKeyForSeq(snapshot, seq)),
            );
            const first = !ranges.current.length;
            ranges.current.push(...older);
            if (first && older.length) paint(0);
            else
              setMatch({
                total: ranges.current.length,
                index: indexRef.current,
              });
            if (!result.complete || result.truncated)
              setNote(t("partialSearch"));
          } catch (error) {
            if (
              !controller.signal.aborted &&
              error.status !== 501 &&
              error.status !== 404
            )
              setNote(t("partialSearch"));
          }
        }, 140);
        return () => {
          clearTimeout(timer);
          controller.abort();
          pendingJump.current?.abort();
          if (pendingJump.current) clearHighlight();
          pendingJump.current = null;
        };
      }, [open, query, tick, sessionId]);

      React.useEffect(() => {
        if (!open) return;
        function onKey(e) {
          if (e.key === "Escape") {
            e.preventDefault?.();
            e.stopPropagation?.();
            close();
          }
        }
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
      }, [open]);

      async function loadOlder() {
        if (pendingHistory.current) return;
        const request = {};
        pendingHistory.current = request;
        setNote(t("findLoading"));
        const before = localTranscriptLength(sessionId);
        try {
          const loaded = await api.loadOlder(sessionId);
          if (pendingHistory.current !== request) return;
          if (loaded === false) {
            setNote(t("findFailed"));
            return;
          }
          await nextLocalFindPaint();
          if (pendingHistory.current !== request) return;
          setTick((n) => n + 1);
          setNote(
            localTranscriptLength(sessionId) === before
              ? t("findMoreNone")
              : "",
          );
        } catch (e) {
          if (pendingHistory.current === request)
            setNote(`${t("findFailed")}: ${e?.message ?? e}`);
        } finally {
          if (pendingHistory.current === request) pendingHistory.current = null;
        }
      }

      return h(
        React.Fragment,
        null,
        h(
          "button",
          {
            ref: anchor,
            type: "button",
            className: "gp-find-open",
            title: t("findOpen"),
            "aria-label": t("findOpen"),
            "aria-expanded": open,
            onClick: () => (openRef.current ? close() : show()),
          },
          searchIcon(),
        ),
        open &&
          h(
            "div",
            {
              className: "gp-local-find",
              "data-gp-find-ui": "",
              role: "dialog",
              "aria-label": t("findOpen"),
              style: box ?? undefined,
            },
            h("input", {
              ref: field,
              type: "search",
              value: query,
              placeholder: t("findPlaceholder"),
              "aria-label": t("findPlaceholder"),
              onChange: (e) => {
                if (!pendingHistory.current) setNote("");
                setQuery(e.currentTarget.value);
              },
              onKeyDown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  paint(indexRef.current + (e.shiftKey ? -1 : 1));
                }
              },
            }),
            h(
              "span",
              { className: "gp-local-find-count", "aria-live": "polite" },
              match.total ? `${match.index + 1}/${match.total}` : t("findNone"),
            ),
            h(
              "button",
              {
                type: "button",
                className: "gp-local-find-btn",
                title: t("findPrev"),
                "aria-label": t("findPrev"),
                disabled: match.total === 0,
                onClick: () => paint(indexRef.current - 1),
              },
              "↑",
            ),
            h(
              "button",
              {
                type: "button",
                className: "gp-local-find-btn",
                title: t("findNext"),
                "aria-label": t("findNext"),
                disabled: match.total === 0,
                onClick: () => paint(indexRef.current + 1),
              },
              "↓",
            ),
            h(
              "button",
              {
                type: "button",
                className: "gp-local-find-btn",
                title: t("findClose"),
                "aria-label": t("findClose"),
                onClick: close,
              },
              "✕",
            ),
            note
              ? h(
                  "div",
                  { className: "gp-local-find-note", role: "status" },
                  note,
                )
              : null,
            h(
              "button",
              {
                type: "button",
                className: "gp-local-find-btn gp-local-find-more",
                disabled: note === t("findLoading"),
                onClick: loadOlder,
              },
              t("findMore"),
            ),
            h("div", { className: "gp-local-find-hint" }, t("findHint")),
          ),
      );
    }

    return {
      inject: [
        "slots",
        "locale",
        "uiWorkspace",
        "workspaces",
        "sessions",
        "remote",
        "remote.session",
        "remoteAccess",
        "uiSession",
        "uiSession.sessionStatus",
        "uiConversation",
      ],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register("local.globalPins", { en, zh }));
        ctx.effect(() => {
          if (typeof document === "undefined") return;
          if (
            !document.querySelector(
              'style[data-plugin-css="local-global-pins-find"]',
            )
          ) {
            const style = document.createElement("style");
            style.setAttribute("data-plugin-css", "local-global-pins-find");
            style.textContent = LOCAL_FIND_CSS;
            document.head.append(style);
          }
          return () => {
            document
              .querySelector('style[data-plugin-css="local-global-pins-find"]')
              ?.remove();
          };
        });
        ctx.slots.inject("conversation.chat.turnTail", () =>
          ctx.slots.register(
            {
              name: "conversation.chat.turnTail",
              id: "local-global-pins-reply-end",
              order: -100,
            },
            ReplyEnd,
          ),
        );
        ctx.slots.inject("conversation.session.header.utilities", () =>
          ctx.slots.register(
            {
              name: "conversation.session.header.utilities",
              id: "local-global-pins-find",
              order: -20,
              locale: "local.globalPins",
              inject: () => ({
                api: {
                  ...navigationApi(ctx),
                  within: (id, query, signal) =>
                    localData(
                      "within",
                      `&id=${encodeURIComponent(id)}&q=${encodeURIComponent(query)}`,
                      undefined,
                      signal,
                    ),
                  loadOlder: async (sessionId) => {
                    const session = ctx.sessions.binding(sessionId)?.session;
                    if (typeof session?.loadOlder !== "function") return false;
                    await session.loadOlder();
                    // alpha.2 can report failure through the snapshot; older bindings may omit this status.
                    return (
                      session.getSnapshot?.()?.historyLoadStatus !== "error"
                    );
                  },
                },
              }),
            },
            SessionFind,
          ),
        );
        ctx.slots.inject("sidebar.workspaces", () =>
          ctx.slots.register(
            {
              name: "sidebar.workspaces",
              // SlotCore selects the lowest numeric priority before the built-in 0.
              priority: -100,
              locale: "local.globalPins",
              inject: () => ({
                hooks: {
                  readingReady: ctx.uiSession.sessionStatus.readingReady,
                },
                api: {
                  readSettings: () => localData("settings"),
                  saveSettings: (settings, revision) =>
                    localData("settings", "", { settings, revision }),
                  preview: (id, signal) =>
                    localData(
                      "preview",
                      `&id=${encodeURIComponent(id)}`,
                      undefined,
                      signal,
                    ),
                  open: (id) => ctx.uiWorkspace.openSession(id),
                  ...navigationApi(ctx),
                  searchContent: async (query, signal, ids, onBatch, retry) => {
                    // `ids === null` keeps the original GET search. An array
                    // (including an empty one) asks the Host to restrict the
                    // index before its result cap, so the client's scope and
                    // filters never lose a qualifying session to truncation.
                    const restricted = Array.isArray(ids);
                    const url = restricted
                      ? `${SEARCH_ENDPOINT}?op=search`
                      : `${SEARCH_ENDPOINT}?q=${encodeURIComponent(query)}&limit=50`;
                    const accept =
                      onBatch && typeof TextDecoderStream === "function"
                        ? "application/x-ndjson"
                        : "application/json";
                    const response = await fetch(
                      retry ? `${url}&retry=1` : url,
                      {
                        signal,
                        method: restricted ? "POST" : "GET",
                        headers: restricted
                          ? {
                              accept,
                              "content-type": "application/json",
                              "X-Global-Pins": "1",
                            }
                          : { accept },
                        ...(restricted
                          ? {
                              body: JSON.stringify({
                                q: query,
                                limit: 50,
                                ids,
                              }),
                            }
                          : {}),
                      },
                    );
                    const payload = await readSearchResponse(response, onBatch);
                    if (!response.ok || !payload || payload.ok !== true)
                      throw new Error(
                        payload?.error ||
                          `search request failed (${response.status})`,
                      );
                    return payload;
                  },
                  // Context around one matching message. `offset` is the
                  // zero-based ordinal of that match inside the conversation,
                  // not a message or character offset. A Host that predates
                  // this op answers with a search payload (or 404/501), which
                  // the caller reports as an explicit unsupported state.
                  context: async (sessionId, query, offset, signal) => {
                    const url = `${SEARCH_ENDPOINT}?op=context&id=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(query)}&offset=${Number(offset) || 0}`;
                    const response = await fetch(url, {
                      signal,
                      headers: { accept: "application/json" },
                    });
                    const payload = await response.json().catch(() => null);
                    if (response.status === 404) {
                      const failure = new Error(
                        payload?.error || "session not found",
                      );
                      failure.code = "gone";
                      throw failure;
                    }
                    if (response.status === 501) {
                      const failure = new Error(
                        payload?.error || "context unsupported",
                      );
                      failure.code = "unsupported";
                      throw failure;
                    }
                    if (!payload || payload.ok !== true) {
                      const failure = new Error(
                        payload?.error ||
                          `context request failed (${response.status})`,
                      );
                      failure.code = "error";
                      throw failure;
                    }
                    if (!Array.isArray(payload.messages)) {
                      const failure = new Error("context unsupported");
                      failure.code = "unsupported";
                      throw failure;
                    }
                    return payload;
                  },
                  start: (id) => ctx.uiWorkspace.startSession(id),
                  pin: (id) => ctx.workspaces.pinSession(id),
                  unpin: (id) => ctx.workspaces.unpinSession(id),
                  archive: (id, options) =>
                    ctx.uiWorkspace.archiveSession(id, options),
                  restore: (id) => ctx.uiWorkspace.unarchiveSession(id),
                  fork: (id) =>
                    ctx.uiWorkspace.forkSession(id, undefined, {
                      allowMigration: false,
                    }),
                  can: (id, action) =>
                    ctx.remoteAccess
                      .source("session", id, action)
                      .getSnapshot(),
                  mark: (id, unread) =>
                    ctx.uiSession.sessionStatus.mark(id, unread),
                  rename: async (sessionId, title) => {
                    const r = await ctx.remote.session.rename({
                      sessionId,
                      title,
                    });
                    if (!r.ok) throw new Error(r.error.message);
                  },
                  pickDirectory:
                    typeof window.__DSH_DIRECTORY_PICKER__?.pick === "function"
                      ? () => window.__DSH_DIRECTORY_PICKER__.pick()
                      : typeof ctx.uiWorkspace.pickDirectory === "function"
                        ? () => ctx.uiWorkspace.pickDirectory()
                        : null,
                  create: async (path, confirmInstallation) => {
                    let g;
                    try {
                      g = await ctx.workspaces.create({ path });
                    } catch (error) {
                      if (error?.name !== "WorkspaceCreateError" ||
                          error.rpcError?.code !== "workspace/installation-directory") throw error;
                      if (!confirmInstallation()) return;
                      g = await ctx.workspaces.create({ path, acceptInstallationDirectory: true });
                    }
                    await ctx.uiWorkspace.openWorkspace(g.workspaceId);
                  },
                  canEditWorkspace: (id) =>
                    ctx.remoteAccess
                      .source("workspace", id, "workspace/rename")
                      .getSnapshot(),
                  editWorkspace:
                    typeof ctx.uiWorkspace.editProject === "function"
                      ? (id) => ctx.uiWorkspace.editProject(id)
                      : null,
                  renameWorkspace: (id, title) =>
                    ctx.workspaces.rename(id, title),
                },
              }),
            },
            Browser,
          ),
        );
      },
      test: {
        reconcile,
        reconcilePins,
        move,
        recent,
        clean,
        partition,
        dayKey,
        isoDay,
        isWorkday,
        recentWindowStart,
        withinRecentDays,
        normalizeSearch,
        compactSearch,
        includesAllTerms,
        titleRelevance,
        searchMatchFlags,
        chatNodeKeyForSeq,
        findMatches,
        stepMatch,
      },
    };
  },
});
