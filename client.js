window.__ModuleLoader__.load({
  id: "@local/global-pins",
  factory(require) {
    const React = require("react"),
      h = React.createElement;
    const KEY = "local.global-pins.v1";
    // Host route that serves the plugin's own conversation index. It answers
    // loopback same-origin requests only; see index.js.
    const SEARCH_ENDPOINT = "/api/local-global-pins/search";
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
      return [...ids].sort(
        (a, b) =>
          (byId[b]?.updatedAt ?? 0) - (byId[a]?.updatedAt ?? 0) ||
          a.localeCompare(b),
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
      return reconcile(ids, [
        ...ids.filter((id) => !saved.includes(id)),
        ...saved,
      ]);
    }
    function partition(ids, pinned, archived) {
      const pins = new Set(pinned),
        archive = new Set(archived);
      return {
        pinned: ids.filter((id) => pins.has(id) && !archive.has(id)),
        ordinary: ids.filter((id) => !pins.has(id) || archive.has(id)),
      };
    }
    function clean(value) {
      return {
        mode: value?.mode === "manual" ? "manual" : "recent",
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
    const en = {
      pins: "Pinned",
      workspaces: "Workspaces",
      recent: "Last updated",
      recentSessions: "Recent",
      manual: "Manual order",
      empty: "Pin a conversation or drag it here",
      emptyRecent: "No conversations in the last 3 working days",
      searchOpen: "Search sessions and content",
      searchPlaceholder: "Search session names or content",
      searching: "Searching session history…",
      noMatches: "No matching sessions",
      searchMore: "Showing the first {n} results. Narrow your search.",
      searchFailed: "Search failed",
      groupSessions: "Sessions",
      groupWorkspaces: "Workspaces",
      groupContent: "Content",
      searchTabs: "Result categories",
      tabAll: "All",
      tabSessions: "Chats",
      tabWorkspaces: "Workspaces",
      tabContent: "Content",
      emptyTab: "No matches in this category",
      searchIndexing: "Reading stored conversations… {i}/{n}",
      searchIndexingFirst: "Reading stored conversations…",
      searchArchived: "Archived",
      searchArchivedHint: "Also search archived conversations",
      chipArchived: "Archived",
      searchHint: "↑↓ to select · Enter to open · Esc to close",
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
      locate: "Jump to current session",
      new: "New session",
      add: "Add workspace",
      pin: "Pin",
      unpin: "Unpin",
      archive: "Archive",
      restore: "Restore",
      rename: "Rename",
      fork: "Fork",
      more: "Actions",
      sort: "Sort conversations",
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
      activitySchedule: "Scheduled task",
      activityJob: "Background task",
      activitySubagent: "Running subagent",
      activityOther: "Active work",
      invalidOrder: "Invalid saved order",
      orderChanged:
        "Order changed during the operation. Pin state saved; drag again to reorder.",
    };
    const zh = {
      pins: "全局置顶",
      workspaces: "工作区",
      recent: "最近更新",
      recentSessions: "最近会话",
      manual: "手动排序",
      empty: "置顶会话或拖拽到这里",
      emptyRecent: "最近三个工作日还没有会话活动",
      searchOpen: "搜索会话和内容",
      searchPlaceholder: "搜索会话名称或内容",
      searching: "正在搜索会话历史…",
      noMatches: "无匹配会话",
      searchMore: "仅显示前 {n} 条结果，请缩小搜索范围。",
      searchFailed: "搜索失败",
      groupSessions: "会话",
      groupWorkspaces: "工作区",
      groupContent: "内容",
      searchTabs: "结果分类",
      tabAll: "全部",
      tabSessions: "聊天",
      tabWorkspaces: "工作区",
      tabContent: "内容",
      emptyTab: "这个分类下没有匹配",
      searchIndexing: "正在读取全部会话（{i}/{n}）…",
      searchIndexingFirst: "正在读取全部会话…",
      searchArchived: "含归档",
      searchArchivedHint: "同时搜索已归档的会话",
      chipArchived: "归档",
      searchHint: "↑↓ 选择 · Enter 打开 · Esc 关闭",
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
      locate: "定位当前会话",
      new: "新会话",
      add: "添加工作区",
      pin: "置顶",
      unpin: "取消置顶",
      archive: "归档",
      restore: "恢复",
      rename: "重命名",
      fork: "分叉",
      more: "操作",
      sort: "会话排序",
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
      activitySchedule: "定时任务",
      activityJob: "后台任务",
      activitySubagent: "子代理正在运行",
      activityOther: "活动",
      invalidOrder: "保存的排序数据无效",
      orderChanged: "操作期间排序已变化。置顶状态已保存，请重新拖拽排序。",
    };
    const css = `.gp{min-height:0;overflow:auto;padding:8px;font:inherit;color:var(--dsw-alias-label-primary);flex:1}.gp button,.gp input,.gp select{font:inherit;color:inherit}.gp button{cursor:pointer;background:transparent;border:0;border-radius:7px;padding:6px}.gp button:hover,.gp-row:hover,.gp-row[data-selected=true]{background:var(--dsw-alias-bg-layer-2)}.gp .gp-title:hover{background:transparent}.gp button:focus-visible,.gp input:focus-visible,.gp select:focus-visible{outline:2px solid currentColor;outline-offset:1px}.gp-header{display:flex;align-items:center;gap:4px;margin:12px 0 5px}.gp-header strong{flex:1;font-size:13px;color:var(--dsw-alias-label-secondary)}.gp-tabs{display:flex;flex:1;gap:2px;min-width:0;overflow:hidden}.gp-tab{flex:none;padding:4px 10px;border-radius:7px;border:1px solid transparent;font-size:12px;white-space:nowrap;color:var(--dsw-alias-label-secondary)}.gp-tab[aria-selected=true]{background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:600}.gp-tab:hover{color:var(--dsw-alias-label-primary)}.gp input,.gp select{box-sizing:border-box;max-width:100%;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:5px}.gp-row{display:flex;align-items:center;min-height:36px;border-radius:8px;gap:2px}.gp-title{flex:1;text-align:left;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gp-actions{display:flex;align-items:center}.gp-menu{padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;display:flex;flex-wrap:wrap}.gp-note{font-size:12px;color:var(--dsw-alias-label-secondary);padding:8px}.gp-error{padding:8px;overflow-wrap:anywhere;border:1px solid currentColor}.gp-drop{min-height:40px;border-radius:8px}.gp-group{margin-top:12px}.gp-row[draggable=true]{cursor:grab}.gp-sort{position:relative}.gp-sort summary{list-style:none;cursor:pointer;border-radius:7px;padding:4px 8px;font-size:20px;line-height:1}.gp-sort summary::-webkit-details-marker{display:none}.gp-sort summary:hover{background:var(--dsw-alias-bg-layer-2)}.gp-sort summary:focus-visible{outline:2px solid currentColor}.gp-sort-options{position:absolute;right:0;top:100%;z-index:10;min-width:160px;padding:5px;background:var(--dsw-specific-menu,#303136f0);background-color:var(--dsw-specific-menu,#303136f0);backdrop-filter:blur(18px) saturate(1.5);-webkit-backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.35)}.gp-sort-options button{display:flex;justify-content:space-between;gap:20px;width:100%;text-align:left;padding:9px}.gp-sort-options span{width:1em}.gp-search-open{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0}.gp-find{position:fixed;inset:0;z-index:50;display:flex;align-items:flex-start;justify-content:center;padding:12vh 16px 16px;background:rgba(0,0,0,.28)}.gp-find-panel{display:flex;flex-direction:column;width:min(680px,100%);max-height:64vh;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);overflow:hidden}.gp-find-head{display:flex;align-items:center;gap:8px;padding:10px}.gp-find-input{flex:1;min-width:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base)}.gp-find-archive{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;user-select:none}.gp-find-archive input{width:auto;margin:0;padding:0;accent-color:currentColor;cursor:pointer}.gp-find-chip{margin-right:6px;padding:0 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;font-size:10px;color:var(--dsw-alias-label-secondary)}.gp-find-results{flex:1;min-height:0;overflow:auto;padding:0 6px 6px}.gp-find-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"title where" "snippet snippet";gap:2px 10px;width:100%;padding:8px 10px;border-radius:8px;text-align:left}.gp-find-row[data-active=true]{background:var(--dsw-alias-bg-layer-2)}.gp-find-title{grid-area:title;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gp-find-where{grid-area:where;font-size:12px;color:var(--dsw-alias-label-secondary)}.gp-find-snippet{grid-area:snippet;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gp-find-group{padding:10px 12px 2px;font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary)}.gp-find-status{padding:6px 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}.gp-find-hint{padding:6px 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}.gp-find-tabs{display:flex;gap:4px;padding:7px 10px;border-top:1px solid var(--dsw-alias-border-l1);overflow-x:auto}.gp-find-tab{flex:none;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border:1px solid transparent;border-radius:999px;font-size:12px;white-space:nowrap;color:var(--dsw-alias-label-secondary)}.gp-find-tab:hover,.gp-find-tab:focus-visible{color:var(--dsw-alias-label-primary)}.gp-find-tab[aria-selected=true]{background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:600}.gp-find-count{font-size:11px;font-variant-numeric:tabular-nums;opacity:.65}.gp-find-mark{background:transparent;color:inherit;font-weight:700;text-decoration:underline;text-decoration-thickness:1.5px;text-underline-offset:2px;text-decoration-color:color-mix(in oklab,currentColor 55%,transparent)}`;
    function Browser(p) {
      const { t, api } = p,
        list = p.useSessions((s) => s),
        ws = p.useWorkspaces((s) => s),
        statuses = p.useSessionStatus((s) => s);
      const [prefs, setPrefs] = React.useState(() => {
        try {
          return clean(JSON.parse(localStorage.getItem(KEY) || "null"));
        } catch {
          return clean(null);
        }
      });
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
        [showArchived, setShowArchived] = React.useState(false),
        [fold, setFold] = React.useState({}),
        [menu, setMenu] = React.useState(null),
        [busy, setBusy] = React.useState(false),
        [over, setOver] = React.useState(null),
        [find, setFind] = React.useState(null),
        [hits, setHits] = React.useState(null),
        [archiveConfirm, setArchiveConfirm] = React.useState(null),
        [pinsOpen, setPinsOpen] = React.useState(true),
        [reveal, setReveal] = React.useState(null),
        [flash, setFlash] = React.useState(null),
        // Local calendar day; the Recent section is rebuilt when it changes.
        [day, setDay] = React.useState(() => dayKey(Date.now()));
      const findInput = React.useRef(null),
        findTrigger = React.useRef(null),
        scrollBox = React.useRef(null),
        foldAnchor = React.useRef(null);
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
        // Drop the transient locate highlight once the row has settled.
        if (flash === null) return;
        const timer = setTimeout(() => setFlash(null), 1400);
        return () => clearTimeout(timer);
      }, [flash]);
      React.useEffect(() => {
        // Runs again after a fold change has rendered the target row.
        if (!reveal || typeof document === "undefined") return;
        const nodes = document.querySelectorAll("[data-session]");
        const node = Array.prototype.find.call(
          nodes,
          (el) => el.getAttribute("data-session") === reveal.id,
        );
        if (!node) return;
        node.scrollIntoView?.({ block: "center" });
        setFlash(reveal.id);
        setReveal(null);
      }, [reveal, fold, showArchived]);
      const prefsRef = React.useRef(prefs);
      prefsRef.current = prefs;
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
          if (e.key === KEY) {
            try {
              const next = clean(JSON.parse(e.newValue));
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
          localStorage.setItem(KEY, JSON.stringify(next));
          prefsRef.current = next;
          setPrefs(next);
        } catch (e) {
          setError(e.message);
        }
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
      const valid = (id) =>
        byId[id] &&
        byId[id].origin !== "subagent" &&
        (!byId[id].blank || id === active);
      const title = (id) =>
        byId[id]?.title || t(byId[id]?.blank ? "new" : "untitled");
      const label = (id) =>
        groups.find((g) => g.workspaceId === owner.get(id))?.title ??
        t("ungrouped");
      const visible = (id) =>
        valid(id) && (rename?.id === id || showArchived || !archives.has(id));
      function ordered(ids, key) {
        return prefs.mode === "recent"
          ? recent(ids, byId)
          : key === "pins"
            ? reconcilePins(ids, prefs.orders[key])
            : reconcile(ids, prefs.orders[key]);
      }
      const pinIds = ordered(
        ws.pinnedSessionIds.filter((id) => !archives.has(id)),
        "pins",
      );
      // Sessions touched in the last RECENT_WORKDAYS working days stay in one recent bucket
      // above the workspace groups, then fall back to their own workspace once
      // that window passes. The list snapshot carries no creation time, so the
      // update time is the durable signal available to the plugin.
      const recentIds = recent(
        list.ids.filter(
          (id) =>
            valid(id) &&
            !byId[id].blank &&
            !pins.has(id) &&
            !archives.has(id) &&
            byId[id].updatedAt != null &&
            withinRecentDays(byId[id].updatedAt, day),
        ),
        byId,
      );
      const recentSet = new Set(recentIds);
      function reorder(key, ids, id, before) {
        const currentPrefs = prefsRef.current;
        const orders = { ...currentPrefs.orders };
        if (currentPrefs.mode === "recent") {
          orders.pins = recent(ws.pinnedSessionIds, byId);
          for (const g of groups)
            orders[g.workspaceId] = recent(g.sessionIds, byId);
          orders.ungrouped = recent(
            list.ids.filter((id) => !owner.has(id)),
            byId,
          );
        }
        save({
          ...currentPrefs,
          mode: "manual",
          orders: { ...orders, [key]: move(ids, id, before) },
        });
      }
      function eligible(id) {
        return valid(id) && !byId[id].blank && !archives.has(id);
      }
      function shownIds(key, ids) {
        return ids.filter(
          (id) =>
            visible(id) && eligible(id) && (key === "pins" || !pins.has(id)),
        );
      }
      // Search: local title/Workspace matches plus Host conversation hits. The
      // Host keeps a substring index of every stored conversation (archived
      // included, CJK included); the built-in session-query FTS cannot do that.
      const SEARCH_DEBOUNCE_MS = 250,
        SEARCH_LIMIT = 20,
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
          sessions: "groupSessions",
          workspaces: "groupWorkspaces",
          content: "groupContent",
        };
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
      const limit = SEARCH_LIMIT;
      const [searchArchive, setSearchArchive] =
        React.useState(readSearchArchive);
      const [searchTick, setSearchTick] = React.useState(0);
      const [findTab, setFindTab] = React.useState("all");
      const searchTerms =
        searchText === ""
          ? []
          : Array.from(
              new Set(
                searchText
                  .toLowerCase()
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
      React.useEffect(() => {
        if (searchText === "") {
          setHits(null);
          return;
        }
        const controller = new AbortController();
        let cancelled = false;
        setHits((previous) => ({
          query: searchText,
          status: "loading",
          items:
            previous && previous.query === searchText ? previous.items : [],
          hasMore: false,
          error: "",
          indexed:
            previous && previous.query === searchText ? previous.indexed : 0,
          total: previous && previous.query === searchText ? previous.total : 0,
        }));
        const timer = setTimeout(() => {
          api
            .searchContent(searchText, controller.signal)
            .then((result) => {
              if (cancelled) return;
              const indexing =
                result.state === "building" || result.state === "idle";
              setHits({
                query: searchText,
                status: indexing ? "building" : "ready",
                items: result.items || [],
                hasMore: Boolean(result.truncated),
                error: result.error || "",
                indexed: result.indexed || 0,
                total: result.total || 0,
              });
            })
            .catch((reason) => {
              if (cancelled || controller.signal.aborted) return;
              setHits({
                query: searchText,
                status: "error",
                items: [],
                hasMore: false,
                error: String(reason?.message || reason),
                indexed: 0,
                total: 0,
              });
            });
        }, SEARCH_DEBOUNCE_MS);
        return () => {
          cancelled = true;
          clearTimeout(timer);
          controller.abort();
        };
      }, [searchText, find !== null, api, searchTick]);
      // The first pass over stored conversations takes seconds; poll so results
      // fill in without making the user retype.
      React.useEffect(() => {
        if (searchText === "" || !hits || hits.status !== "building") return;
        const timer = setTimeout(() => setSearchTick((tick) => tick + 1), 1200);
        return () => clearTimeout(timer);
      }, [hits, searchText]);
      React.useEffect(() => {
        if (find !== null) findInput.current?.focus?.();
      }, [find !== null]);
      function searchRows() {
        if (searchText === "") return { total: 0, rows: [] };
        const q = searchText.toLowerCase();
        const inScope = (id) => searchArchive || !archives.has(id);
        const include = (id) => valid(id) && !byId[id].blank && inScope(id);
        // The Host index also knows conversations this list never loaded, so
        // keep each hit for its title, path and snippet.
        const snippetOf = new Map(),
          extra = new Map();
        const content =
          hits &&
          hits.query === searchText &&
          (hits.status === "ready" || hits.status === "building")
            ? hits.items
            : [];
        for (const item of content) {
          if (!item || typeof item.sessionId !== "string") continue;
          if (!snippetOf.has(item.sessionId))
            snippetOf.set(item.sessionId, item.snippet || "");
          if (!extra.has(item.sessionId)) extra.set(item.sessionId, item);
        }
        // Rows stay in fixed category order (chats, workspaces, content) so the
        // "All" tab reads as sections and each tab is a contiguous slice.
        const rows = [],
          seen = new Set(),
          row = (id, group, snippet) => ({
            id,
            group,
            title: byId[id] ? title(id) : extra.get(id)?.title || t("untitled"),
            workspace: byId[id] ? label(id) : shortPath(extra.get(id)?.cwd),
            archived: archives.has(id),
            snippet,
          });
        for (const id of recent(
          list.ids.filter(
            (id) => include(id) && title(id).toLowerCase().includes(q),
          ),
          byId,
        )) {
          seen.add(id);
          rows.push(row(id, "sessions", snippetOf.get(id) || ""));
        }
        for (const id of recent(
          list.ids.filter(
            (id) =>
              !seen.has(id) &&
              include(id) &&
              label(id).toLowerCase().includes(q),
          ),
          byId,
        )) {
          seen.add(id);
          rows.push(row(id, "workspaces", snippetOf.get(id) || ""));
        }
        for (const item of extra.values()) {
          const id = item.sessionId;
          if (seen.has(id)) continue;
          if (byId[id]) {
            if (!include(id)) continue;
          } else if (!searchArchive && archives.has(id)) continue;
          seen.add(id);
          rows.push(row(id, "content", snippetOf.get(id) || ""));
        }
        return { total: rows.length, rows };
      }
      // One view of the results for both the list and the keyboard: counts per
      // tab, the rows of the selected tab, and the slice actually rendered.
      function searchView() {
        const all = searchRows(),
          counts = {
            all: all.rows.length,
            sessions: 0,
            workspaces: 0,
            content: 0,
          };
        for (const row of all.rows) counts[row.group] += 1;
        const rows =
          findTab === "all"
            ? all.rows
            : all.rows.filter((row) => row.group === findTab);
        return { all, counts, rows, shown: rows.slice(0, limit) };
      }
      function shortPath(path) {
        if (typeof path !== "string") return "";
        const parts = path.split("/").filter(Boolean);
        return parts.length === 0 ? path : parts[parts.length - 1];
      }
      function openFind() {
        if (lock.current || busy || rename) return;
        setMenu(null);
        setFindTab("all");
        setFind({ query: "", active: 0 });
      }
      function closeFind() {
        setFind(null);
        setHits(null);
        setFindTab("all");
        findTrigger.current?.focus?.();
      }
      function openResult(id) {
        setFind(null);
        setHits(null);
        api.open(id);
      }
      function locateCurrent() {
        if (!active) return;
        const key = pins.has(active)
          ? "pins"
          : (owner.get(active) ?? "ungrouped");
        if (fold[key]) {
          const next = { ...fold };
          delete next[key];
          setFold(next);
        }
        if (archives.has(active)) setShowArchived(true);
        setReveal({ id: active });
      }
      function findKeys(e) {
        const { shown: rows } = searchView(),
          active = find === null ? 0 : find.active;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation?.();
          closeFind();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const delta = e.key === "ArrowDown" ? 1 : -1;
          setFind(
            (f) =>
              f && {
                ...f,
                active: Math.max(
                  0,
                  Math.min(Math.max(0, rows.length - 1), f.active + delta),
                ),
              },
          );
        } else if (e.key === "Enter") {
          const row = rows[Math.min(active, Math.max(0, rows.length - 1))];
          if (row) {
            e.preventDefault();
            openResult(row.id);
          }
        } else if (
          e.key === "Tab" &&
          typeof document !== "undefined" &&
          e.currentTarget
        ) {
          const focusable = [
            ...e.currentTarget.querySelectorAll(
              "button:not(:disabled), input:not(:disabled)",
            ),
          ];
          const first = focusable[0],
            last = focusable[focusable.length - 1];
          if (!first) return;
          if (first === last) {
            e.preventDefault();
            first.focus();
            return;
          }
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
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
        const sameSection = key === "pins" ? pins.has(id) : !pins.has(id);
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
        setOver(null);
        if (!next) return;
        run(async () => {
          const startingPrefs = prefsRef.current;
          if (key === "pins" && !pins.has(id)) await api.pin(id);
          else if (key !== "pins" && pins.has(id)) await api.unpin(id);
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
      function row(id, key, ids, fixed = false) {
        if (!visible(id)) return null;
        const archived = archives.has(id),
          status = statuses.get(id),
          running = status?.running ?? byId[id].running,
          completed =
            !running &&
            !archived &&
            !byId[id].blank &&
            status?.completionUnread === true;
        return h(
          "div",
          { key: id, className: "gp-row-wrap" },
          h(
            "div",
            {
              className: "gp-row",
              "data-session": id,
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
                drag.current = id;
                e.dataTransfer.setData("text/plain", id);
                e.dataTransfer.effectAllowed = "move";
              },
              onDragEnd: () => {
                drag.current = null;
                setOver(null);
              },
              onDragOver: fixed ? undefined : (e) => hover(e, key, ids, id),
              onDragLeave: fixed ? undefined : leave,
              onDrop: fixed ? undefined : (e) => drop(e, key, ids, id),
            },
            rename?.id === id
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
                    onChange: (e) => setRename({ id, value: e.target.value }),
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
                    disabled: archived,
                    title: title(id),
                    onClick: () => api.open(id),
                  },
                  title(id),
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
                "fork",
                archived ? "restore" : "archive",
                ...(fixed ? [] : ["up", "down"]),
              ].map((action) =>
                h(
                  "button",
                  {
                    key: action,
                    role: "menuitem",
                    disabled: busy,
                    onClick: () => {
                      closeMenu(action !== "rename");
                      if (lock.current) return;
                      if (action === "rename") {
                        composing.current = false;
                        setError("");
                        setRename({ id, value: title(id) });
                        return;
                      }
                      run(async () => {
                        if (action === "up" || action === "down") {
                          const visibleIds = ids.filter(
                            (x) =>
                              visible(x) && (key === "pins" || !pins.has(x)),
                          );
                          const i = visibleIds.indexOf(id);
                          reorder(
                            key,
                            ids,
                            id,
                            action === "up"
                              ? visibleIds[Math.max(0, i - 1)]
                              : visibleIds[i + 2],
                          );
                        } else if (action === "archive") await archive(id);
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
          ref: scrollBox,
          "aria-label": t("pins"),
          onKeyDown: (e) => {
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
.gp-row-wrap{position:relative}.gp-row-menu{position:absolute;right:0;top:100%;z-index:20;min-width:150px;display:flex;flex-direction:column;background:var(--dsw-specific-menu,#303136f0);background-color:var(--dsw-specific-menu,#303136f0);backdrop-filter:blur(18px) saturate(1.5);-webkit-backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.35)}.gp-row-menu button{text-align:left}.gp-actions button{color:var(--dsw-alias-label-tertiary)}.gp-actions button:hover{color:var(--dsw-alias-label-primary)}
.gp-rename{display:flex;align-items:center;flex:1;min-width:0}.gp-rename input{min-width:0;width:100%;flex:1}.gp-actions{display:flex;align-items:center;justify-content:flex-end;flex:none;min-width:48px}.gp-row-actions{display:inline-flex;align-items:center}.gp-actions button{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0}.gp-actions svg{flex:none;display:block}.gp-spin{display:none;align-items:center;justify-content:center;width:24px;height:24px;color:var(--dsw-alias-label-tertiary)}.gp-row[data-running=true] .gp-spin{display:inline-flex}.gp-row[data-running=true] .gp-row-actions{display:none}.gp-row[data-running=true]:hover .gp-spin,.gp-row[data-running=true]:focus-within .gp-spin{display:none}.gp-row[data-running=true]:hover .gp-row-actions,.gp-row[data-running=true]:focus-within .gp-row-actions{display:inline-flex}.gp-spin svg{animation:gp-spin-frame 1s linear infinite}@keyframes gp-spin-frame{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.gp-spin svg{animation:none}}
.gp-completed{width:6px;height:6px;flex:none;border-radius:50%;margin:0 5px;background:var(--dsw-alias-state-success-primary)}
.gp-row,.gp-drop,.gp-group{position:relative}
.gp [data-drop]::before{content:"";position:absolute;left:8px;right:8px;height:2px;background:var(--dsw-alias-brand-primary);z-index:2;pointer-events:none}
.gp [data-drop]::after{content:"";position:absolute;left:5px;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);z-index:2;pointer-events:none}
.gp [data-drop="before"]::before{top:-1px}.gp [data-drop="before"]::after{top:-3px}
.gp [data-drop="after"]::before,.gp [data-drop="end"]::before{bottom:-1px}
.gp [data-drop="after"]::after,.gp [data-drop="end"]::after{bottom:-3px}
.gp{font-size:13px}.gp-header strong{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:none;color:var(--dsw-alias-label-secondary)}.gp-row{min-height:32px}.gp-header{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:3px 8px}.gp-header+.gp-row{margin-top:2px}.gp-group+.gp-group,.gp-pins+.gp-group{margin-top:14px}.gp-pins{display:flex;flex-direction:column}.gp-group{margin-top:8px;padding-top:0}.gp-recent{margin-top:8px}.gp-header{margin:8px 0 4px;padding:3px 8px}.gp-toolbar{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:3px 6px}.gp-toolbar strong{font-size:12px}.gp-locate{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0}.gp-locate:disabled{opacity:.4;cursor:default}.gp-row[data-flash=true]{animation:gp-flash 1.4s ease-out}@keyframes gp-flash{0%,55%{background:var(--dsw-alias-bg-layer-3)}100%{background:transparent}}@media (prefers-reduced-motion:reduce){.gp-row[data-flash=true]{animation:none}}
.gp-confirm{width:min(460px,100%);max-height:none}.gp-confirm-list{margin:0;padding:0 14px;list-style:none;display:flex;flex-direction:column;gap:6px}.gp-confirm-items{margin:4px 0 0;padding-left:16px;list-style:disc;font-size:12px;color:var(--dsw-alias-label-secondary)}.gp-confirm-actions{display:flex;justify-content:flex-end;gap:8px;padding:10px 12px 12px;border-top:1px solid var(--dsw-alias-border-l1)}.gp-confirm-actions button{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:6px 14px}.gp-confirm-go{font-weight:600;border-color:currentColor}
`,
        ),
        editor &&
          h(
            "form",
            {
              className: "gp-menu",
              onSubmit: (e) => {
                e.preventDefault();
                const value = editor.value.trim();
                if (value)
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
                onChange: (e) =>
                  setEditor({ ...editor, value: e.target.value }),
              }),
            ),
            h(
              "button",
              { type: "submit", disabled: busy || !editor.value.trim() },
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
        h(
          "div",
          { className: "gp-header" },
          h("button", { onClick: () => api.start() }, "+ " + t("new")),
          h(
            "button",
            {
              disabled: busy,
              onClick: () =>
                setEditor({
                  label: t("path"),
                  value: "",
                  submit: (path) => api.create(path),
                }),
            },
            "+ " + t("add"),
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
        h(
          "div",
          { className: "gp-header gp-toolbar" },
          h(
            "button",
            {
              className: "gp-fold",
              disabled: Boolean(rename),
              "aria-expanded": pinsOpen,
              onClick: (e) =>
                toggleFold(e?.currentTarget, () => setPinsOpen(!pinsOpen)),
            },
            pinsOpen ? "▾" : "▸",
          ),
          h(
            "div",
            { className: "gp-tabs", role: "tablist" },
            [
              ["pins", t("pins")],
              ["recent", t("recentSessions")],
            ].map(([id, label]) =>
              h(
                "button",
                {
                  key: id,
                  type: "button",
                  role: "tab",
                  "data-tab": id,
                  className: "gp-tab",
                  "aria-selected": prefs.tab === id,
                  title: label,
                  onClick: () => {
                    if (prefsRef.current.tab !== id)
                      save({ ...prefsRef.current, tab: id });
                  },
                },
                label,
              ),
            ),
          ),
          h(
            "button",
            {
              ref: findTrigger,
              className: "gp-search-open",
              title: t("searchOpen"),
              "aria-label": t("searchOpen"),
              disabled: busy || Boolean(rename),
              onClick: openFind,
            },
            searchIcon(),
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
            "details",
            {
              className: "gp-sort",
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
              "⋯",
            ),
            h(
              "div",
              {
                className: "gp-sort-options",
                role: "group",
                "aria-label": t("sort"),
              },
              ...["manual", "recent"].map((mode) =>
                h(
                  "button",
                  {
                    key: mode,
                    type: "button",
                    disabled: busy || ws.phase !== "ready",
                    "aria-pressed": prefs.mode === mode,
                    onClick: (e) => {
                      const popup = e.currentTarget.closest("details");
                      popup.open = false;
                      popup.querySelector("summary").focus();
                      if (mode === prefs.mode) return;
                      const orders = {};
                      if (mode === "manual") {
                        orders.pins = pinIds;
                        for (const g of groups)
                          orders[g.workspaceId] = recent(g.sessionIds, byId);
                        orders.ungrouped = recent(
                          list.ids.filter((id) => !owner.has(id)),
                          byId,
                        );
                      }
                      save({ ...prefsRef.current, mode, orders });
                    },
                  },
                  t(mode),
                  h(
                    "span",
                    { "aria-hidden": "true" },
                    prefs.mode === mode ? "✓" : "",
                  ),
                ),
              ),
            ),
          ),
        ),
        pinsOpen &&
          prefs.tab === "pins" &&
          h(
            "div",
            {
              className: "gp-drop",
              "data-drop": indicator("pins", pinIds),
              onDragOver: (e) => hover(e, "pins", pinIds),
              onDragLeave: leave,
              onDrop: (e) => drop(e, "pins", pinIds),
            },
            h(
              "div",
              { className: "gp-pins" },
              pinIds.some(visible)
                ? pinIds.map((id) => row(id, "pins", pinIds))
                : h("div", { className: "gp-note" }, t("empty")),
            ),
          ),
        pinsOpen &&
          prefs.tab === "recent" &&
          h(
            "section",
            {
              className: "gp-group gp-recent",
              "aria-label": t("recentSessions"),
            },
            recentIds.length > 0
              ? recentIds.map((id) => row(id, "recent", recentIds, true))
              : h("div", { className: "gp-note" }, t("emptyRecent")),
          ),
        h(
          "div",
          { className: "gp-header" },
          h("strong", null, t("workspaces")),
        ),
        ...[
          ...groups,
          {
            workspaceId: "ungrouped",
            title: t("ungrouped"),
            sessionIds: list.ids.filter((id) => !owner.has(id)),
          },
        ].map((g) => {
          const ids = ordered(g.sessionIds, g.workspaceId),
            shown = partition(
              ids,
              ws.pinnedSessionIds,
              ws.archivedSessionIds,
            ).ordinary.filter((id) => !recentSet.has(id));
          return h(
            "section",
            {
              key: g.workspaceId,
              className: "gp-group",
              "data-drop": indicator(g.workspaceId, ids),
              onDragOver: (e) => hover(e, g.workspaceId, ids),
              onDragLeave: leave,
              onDrop: (e) => drop(e, g.workspaceId, ids),
            },
            h(
              "div",
              { className: "gp-header" },
              h(
                "button",
                {
                  className: "gp-fold",
                  disabled: Boolean(rename),
                  "aria-expanded": !fold[g.workspaceId],
                  onClick: (e) =>
                    toggleFold(e?.currentTarget, () =>
                      setFold({
                        ...fold,
                        [g.workspaceId]: !fold[g.workspaceId],
                      }),
                    ),
                },
                fold[g.workspaceId] ? "▸" : "▾",
              ),
              h("strong", null, g.title),
              g.workspaceId !== "ungrouped" &&
                h(
                  "button",
                  { title: t("new"), onClick: () => api.start(g.workspaceId) },
                  "+",
                ),
              g.workspaceId !== "ungrouped" &&
                h(
                  "button",
                  {
                    title: t("rename"),
                    onClick: () =>
                      setEditor({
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
          { className: "gp-note" },
          h("input", {
            type: "checkbox",
            checked: showArchived,
            onChange: (e) => setShowArchived(e.target.checked),
          }),
          t("archived"),
        ),
        find !== null &&
          h(
            "div",
            {
              className: "gp-find",
              onMouseDown: (e) => {
                if (e.target === e.currentTarget) closeFind();
              },
            },
            (() => {
              const { all, counts, rows, shown } = searchView(),
                total = rows.length,
                active = Math.min(find.active, Math.max(0, shown.length - 1));
              const pending =
                searchText !== "" &&
                (!hits ||
                  hits.query !== searchText ||
                  hits.status === "loading");
              const failed =
                hits && hits.query === searchText && hits.status === "error"
                  ? hits.error
                  : "";
              const ready =
                Boolean(hits) &&
                hits.query === searchText &&
                hits.status === "ready";
              const building =
                Boolean(hits) &&
                hits.query === searchText &&
                hits.status === "building";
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
                        ? all.rows.length > 0
                          ? t("emptyTab")
                          : t("noMatches")
                        : "";
              return h(
                "div",
                {
                  className: "gp-find-panel",
                  role: "dialog",
                  "aria-modal": "true",
                  "aria-label": t("searchOpen"),
                  onKeyDown: findKeys,
                },
                h(
                  "div",
                  { className: "gp-find-head" },
                  h("input", {
                    ref: findInput,
                    className: "gp-find-input",
                    type: "search",
                    value: find.query,
                    placeholder: t("searchPlaceholder"),
                    "aria-label": t("searchPlaceholder"),
                    "aria-controls": "gp-find-results",
                    onChange: (e) =>
                      setFind({ ...find, query: e.target.value, active: 0 }),
                  }),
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
                        setSearchArchive(next);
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
                          )
                        : null;
                    return [
                      header,
                      h(
                        "button",
                        {
                          key: row.id,
                          role: "option",
                          "aria-selected": i === active,
                          "data-active": i === active ? "true" : undefined,
                          className: "gp-find-row",
                          onClick: () => openResult(row.id),
                        },
                        h(
                          "span",
                          { className: "gp-find-title" },
                          ...markedRuns(row.title),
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
                          row.workspace,
                        ),
                        row.snippet
                          ? h(
                              "span",
                              { className: "gp-find-snippet" },
                              ...markedRuns(row.snippet),
                            )
                          : null,
                      ),
                    ];
                  }),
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
                    )
                  : null,
                ready &&
                  (hits.hasMore || total > shown.length) &&
                  h(
                    "div",
                    { className: "gp-find-status", role: "status" },
                    t("searchMore").replace("{n}", String(limit)),
                  ),
                h("div", { className: "gp-find-hint" }, t("searchHint")),
                h(
                  "div",
                  {
                    className: "gp-find-tabs",
                    role: "tablist",
                    "aria-label": t("searchTabs"),
                    onKeyDown: (e) => {
                      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight")
                        return;
                      e.preventDefault();
                      const at = SEARCH_TABS.indexOf(findTab),
                        delta = e.key === "ArrowRight" ? 1 : -1,
                        next =
                          SEARCH_TABS[
                            (at + delta + SEARCH_TABS.length) %
                              SEARCH_TABS.length
                          ];
                      setFindTab(next);
                      setFind({ ...find, active: 0 });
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
                          setFind({ ...find, active: 0 });
                        },
                      },
                      t(SEARCH_TAB_LABELS[key]),
                      counts[key] > 0
                        ? h(
                            "span",
                            { className: "gp-find-count" },
                            String(counts[key]),
                          )
                        : null,
                    ),
                  ),
                ),
              );
            })(),
          ),
        archiveConfirm !== null &&
          h(
            "div",
            {
              className: "gp-find",
              onMouseDown: (e) => {
                if (e.target === e.currentTarget && !busy)
                  setArchiveConfirm(null);
              },
            },
            h(
              "div",
              {
                className: "gp-find-panel gp-confirm",
                role: "alertdialog",
                "aria-modal": "true",
                "aria-label": t("archiveActive"),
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
    // ---- Find inside one conversation -------------------------------------
    // Searches the rendered transcript the way the browser's own find bar
    // would, marks every hit, and scrolls between them. Matches are painted
    // with the CSS Custom Highlight API, because rewriting React-owned text
    // with <mark> would be wiped by the next render.
    const MATCH_LIMIT = 300,
      HL_ALL = "gp-find",
      HL_CURRENT = "gp-find-current",
      FIND_CSS = `.gp-find-open{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.gp-find-open:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.gp-findbar{position:fixed;z-index:70;width:min(330px,calc(100vw - 16px));display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:8px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.22)}.gp-findbar input{flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}.gp-find-count{font-size:12px;color:var(--dsw-alias-label-secondary);min-width:42px;text-align:center}.gp-findbar button{border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:6px;padding:3px 7px;cursor:pointer;font:inherit;font-size:12px}.gp-findbar button:hover:enabled{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.gp-findbar button:disabled{opacity:.4;cursor:default}.gp-find-note,.gp-find-hint{flex-basis:100%;font-size:11px;color:var(--dsw-alias-label-secondary)}::highlight(gp-find){background-color:rgba(250,204,21,.38);color:inherit}::highlight(gp-find-current){background-color:rgba(249,115,22,.78);color:#111}`;

    // Case-insensitive, non-overlapping hits in display order.
    function findMatches(text, query) {
      const haystack = text.toLowerCase(),
        needle = query.toLowerCase(),
        out = [];
      if (!needle) return out;
      let at = haystack.indexOf(needle);
      while (at !== -1) {
        out.push(at);
        at = haystack.indexOf(needle, at + needle.length);
      }
      return out;
    }

    // Cycle a match index so Up/Down wrap around the list.
    function stepMatch(index, total, delta) {
      if (!total) return 0;
      return (((index + delta) % total) + total) % total;
    }

    function highlightRegistry() {
      return typeof Highlight === "function" &&
        typeof CSS !== "undefined" &&
        CSS.highlights
        ? CSS.highlights
        : null;
    }

    function clearHighlights() {
      const registry = highlightRegistry();
      if (!registry) return;
      try {
        registry.delete(HL_ALL);
        registry.delete(HL_CURRENT);
      } catch {
        // The registry is best-effort decoration; losing it never blocks find.
      }
    }

    function paintHighlights(ranges, index) {
      const registry = highlightRegistry();
      if (!registry) return;
      try {
        registry.set(HL_ALL, new Highlight(...ranges));
        registry.set(
          HL_CURRENT,
          ranges[index] ? new Highlight(ranges[index]) : new Highlight(),
        );
      } catch {
        clearHighlights();
      }
    }

    // Chat rows carry data-chat-node-key, and the transcript is the
    // conversation.chat.flow slot. Both are internal attributes: read them
    // defensively and degrade to "no matches" when a future version renames
    // them.
    function transcriptRoot() {
      const flow = document.querySelector(
        '[data-slot="conversation.chat.flow"]',
      );
      if (flow) return flow;
      const node = document.querySelector("[data-chat-node-key]");
      return node ? node.parentElement : null;
    }

    function transcriptLength() {
      const root = transcriptRoot();
      return root ? root.textContent.length : 0;
    }

    function collectMatches(query, limit) {
      const root = transcriptRoot();
      if (!root || !query) return [];
      const ranges = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(text) {
          const parent = text.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName;
          if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT")
            return NodeFilter.FILTER_REJECT;
          if (!text.data.trim()) return NodeFilter.FILTER_REJECT;
          if (parent.closest("[data-gp-find-ui]"))
            return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      for (
        let node = walker.nextNode();
        node && ranges.length < limit;
        node = walker.nextNode()
      ) {
        for (const at of findMatches(node.data, query)) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + query.length);
          ranges.push(range);
          if (ranges.length >= limit) return ranges;
        }
      }
      return ranges;
    }

    function nextPaint() {
      return new Promise((resolve) => {
        if (typeof requestAnimationFrame !== "function") {
          setTimeout(resolve, 50);
          return;
        }
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
    }

    function scrollToRange(range) {
      const element = range?.startContainer?.parentElement;
      const target = element?.closest("[data-chat-node-key]") || element;
      if (target?.scrollIntoView)
        target.scrollIntoView({ block: "center", behavior: "smooth" });
    }

    function SessionFind(p) {
      const { t, api } = p,
        anchor = React.useRef(null),
        field = React.useRef(null),
        ranges = React.useRef([]),
        indexRef = React.useRef(0),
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
          clearHighlights();
          indexRef.current = 0;
          setMatch({ total: 0, index: 0 });
          return;
        }
        const at = stepMatch(index, total, 0);
        indexRef.current = at;
        setMatch({ total, index: at });
        paintHighlights(ranges.current, at);
        if (scroll) scrollToRange(ranges.current[at]);
      }

      function close() {
        setOpen(false);
        ranges.current = [];
        indexRef.current = 0;
        setMatch({ total: 0, index: 0 });
        setNote("");
        clearHighlights();
      }

      function show() {
        const el = anchor.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          setBox({
            top: Math.round(rect.bottom + 6),
            right: Math.round(Math.max(8, window.innerWidth - rect.right)),
          });
        }
        setOpen(true);
        requestAnimationFrame(() => {
          field.current?.focus();
          field.current?.select();
        });
      }

      React.useEffect(() => {
        if (!open) return;
        const term = query.trim();
        if (!term) {
          ranges.current = [];
          indexRef.current = 0;
          setMatch({ total: 0, index: 0 });
          clearHighlights();
          return;
        }
        const timer = setTimeout(() => {
          ranges.current = collectMatches(term, MATCH_LIMIT);
          paint(0);
        }, 140);
        return () => clearTimeout(timer);
      }, [open, query, tick]);

      React.useEffect(() => {
        function onKey(e) {
          // Cmd/Ctrl+F belongs to this conversation while it is open.
          if (
            (e.metaKey || e.ctrlKey) &&
            !e.altKey &&
            !e.shiftKey &&
            e.key.toLowerCase() === "f"
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (openRef.current) {
              field.current?.focus();
              field.current?.select();
            } else show();
            return;
          }
          if (e.key === "Escape" && openRef.current) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }
        window.addEventListener("keydown", onKey, true);
        return () => {
          window.removeEventListener("keydown", onKey, true);
          clearHighlights();
        };
      }, []);

      async function loadOlder() {
        setNote(t("findLoading"));
        const before = transcriptLength();
        try {
          await api.loadOlder(p.sessionId);
          // The transcript repaints asynchronously; measure after it settles so
          // a page that did arrive is never reported as "nothing left".
          await nextPaint();
          setTick((n) => n + 1);
          setNote(transcriptLength() === before ? t("findMoreNone") : "");
        } catch (e) {
          setNote(`${t("findFailed")}: ${e?.message ?? e}`);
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
          h(
            "svg",
            {
              width: 15,
              height: 15,
              viewBox: "0 0 16 16",
              fill: "none",
              "aria-hidden": "true",
              focusable: "false",
            },
            h("circle", {
              cx: 7,
              cy: 7,
              r: 4.6,
              stroke: "currentColor",
              strokeWidth: 1.4,
            }),
            h("path", {
              d: "M10.6 10.6L14 14",
              stroke: "currentColor",
              strokeWidth: 1.4,
              strokeLinecap: "round",
            }),
          ),
        ),
        open &&
          h(
            "div",
            {
              className: "gp-findbar",
              "data-gp-find-ui": "",
              role: "dialog",
              "aria-label": t("findOpen"),
              style: box ?? undefined,
            },
            h("input", {
              ref: field,
              value: query,
              placeholder: t("findPlaceholder"),
              "aria-label": t("findPlaceholder"),
              onChange: (e) => setQuery(e.currentTarget.value),
              onKeyDown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  paint(indexRef.current + (e.shiftKey ? -1 : 1));
                }
              },
            }),
            h(
              "span",
              { className: "gp-find-count", "aria-live": "polite" },
              match.total ? `${match.index + 1}/${match.total}` : t("findNone"),
            ),
            h(
              "button",
              {
                type: "button",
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
                title: t("findClose"),
                "aria-label": t("findClose"),
                onClick: close,
              },
              "✕",
            ),
            note ? h("div", { className: "gp-find-note" }, note) : null,
            h(
              "button",
              { type: "button", className: "gp-find-more", onClick: loadOlder },
              t("findMore"),
            ),
            h("div", { className: "gp-find-hint" }, t("findHint")),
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
            style.textContent = FIND_CSS;
            document.head.append(style);
          }
          return () => {
            document
              .querySelector('style[data-plugin-css="local-global-pins-find"]')
              ?.remove();
          };
        });
        ctx.slots.inject("conversation.session.header.utilities", () =>
          ctx.slots.register(
            {
              name: "conversation.session.header.utilities",
              id: "local-global-pins-find",
              order: -20,
              locale: "local.globalPins",
              inject: () => ({
                api: {
                  loadOlder: async (sessionId) => {
                    const binding = ctx.sessions.binding(sessionId);
                    if (binding) await binding.session.loadOlder();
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
                api: {
                  open: (id) => ctx.uiWorkspace.openSession(id),
                  searchContent: async (query, signal) => {
                    const url = `${SEARCH_ENDPOINT}?q=${encodeURIComponent(query)}`;
                    const response = await fetch(url, {
                      signal,
                      headers: { accept: "application/json" },
                    });
                    const payload = await response.json().catch(() => null);
                    if (!response.ok || !payload || payload.ok !== true)
                      throw new Error(
                        payload?.error ||
                          `search request failed (${response.status})`,
                      );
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
                  rename: async (sessionId, title) => {
                    const r = await ctx.remote.session.rename({
                      sessionId,
                      title,
                    });
                    if (!r.ok) throw new Error(r.error.message);
                  },
                  create: async (path) => {
                    const g = await ctx.workspaces.create({ path });
                    await ctx.uiWorkspace.openWorkspace(g.workspaceId);
                  },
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
        findMatches,
        stepMatch,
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
      },
    };
  },
});
