import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useArrowKeys } from "@/hooks/useArrowKeys";
import { usePersistentState } from "@/hooks/usePersistentState";
import { getGraph, type Edge, type Graph as GraphData, type GraphRow, type RefLabel, type SearchHit } from "@/api/graph";
import type { ResetMode } from "@/api/history";
import ContextMenu, { type MenuItem } from "@/components/ContextMenu";
import { t } from "@/i18n";
import SearchBar from "./SearchBar";
import "./Graph.scss";

const ROW_H = 28;
const LANE_W = 16;
const NODE_R = 4.5;
const PAGE = 1000;
const OVERSCAN = 10;
const COLORS = [
  "#4ea1ff",
  "#e5646b",
  "#58c98b",
  "#e0a64a",
  "#b583f0",
  "#3fc7c7",
  "#e87fb5",
  "#9aa86b",
];

const x = (col: number) => col * LANE_W + LANE_W / 2;
const color = (i: number) => COLORS[i % COLORS.length];

/** Line from the top edge at `from` to the node centre (or node centre to bottom edge). */
function curve(x1: number, y1: number, x2: number, y2: number) {
  if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`;
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}

/** The commit HEAD points at (the tip of the checked-out branch, or the detached HEAD). */
const MOD = /Mac/.test(navigator.userAgent) ? "Cmd" : "Ctrl";

const copyText = (text: string) => navigator.clipboard?.writeText(text).catch(() => {});

/** What "Copy Commit Info" puts on the clipboard: the id, the author, the date and the subject. */
const commitInfo = (row: GraphRow) =>
  [row.id, `${row.author} <${row.email}>`, new Date(row.time * 1000).toLocaleString(), "", row.summary].join("\n");

const isCurrent = (row: GraphRow) => !row.isWip && !row.isStash && row.refs.some((r) => r.isHead);

function RowGraph({ row, width }: { row: GraphRow; width: number }) {
  const mid = ROW_H / 2;
  const cx = x(row.col);
  const line = (e: Edge, d: string, key: string) => (
    <path key={key} d={d} stroke={color(e.color)} strokeWidth={2} fill="none" strokeDasharray={e.dashed ? "3 3" : undefined} />
  );
  return (
    <svg width={width} height={ROW_H} className="lanes">
      {row.through.map((e, i) => line(e, curve(x(e.col), 0, x(e.col), ROW_H), `t${i}`))}
      {row.top.map((e, i) => line(e, curve(x(e.col), 0, cx, mid), `u${i}`))}
      {row.bottom.map((e, i) => line(e, curve(cx, mid, x(e.col), ROW_H), `b${i}`))}
      {isCurrent(row) && <circle cx={cx} cy={mid} r={NODE_R + 4} fill="none" stroke="var(--accent)" strokeWidth={2} />}
      {row.isWip ? (
        <circle cx={cx} cy={mid} r={NODE_R} fill="var(--bg)" stroke={color(row.color)} strokeWidth={2} strokeDasharray="2 2" />
      ) : row.isStash ? (
        <circle cx={cx} cy={mid} r={NODE_R} fill="var(--bg)" stroke={color(row.color)} strokeWidth={2} />
      ) : (
        <circle cx={cx} cy={mid} r={NODE_R} fill={color(row.color)} stroke="var(--bg)" strokeWidth={2} />
      )}
    </svg>
  );
}

/** The branches whose tip is this commit and that can be switched to: every local or remote branch except the checked-out one. */
const checkoutTargets = (row: GraphRow): RefLabel[] =>
  row.isStash || row.isWip ? [] : row.refs.filter((r) => (r.kind === "branch" || r.kind === "remote") && !r.isHead);

/** Double-click: a local branch if there is one, else the only remote branch; with several remotes the menu decides. */
const doubleClickTarget = (row: GraphRow): RefLabel | undefined => {
  const targets = checkoutTargets(row);
  return targets.find((r) => r.kind === "branch") ?? (targets.length === 1 ? targets[0] : undefined);
};

type ColumnId = "graph" | "author" | "date" | "sha";
const COLUMN_IDS: ColumnId[] = ["graph", "author", "date", "sha"];
/** Widths in px; the graph column's default is the width its lanes need, so it has none here. */
const DEFAULT_WIDTH = { author: 140, date: 150, sha: 56 };
const MIN_WIDTH: Record<ColumnId, number> = { graph: 24, author: 50, date: 70, sha: 40 };
const MAX_WIDTH = 600;

interface Columns {
  shown: Record<ColumnId, boolean>;
  widths: Partial<Record<ColumnId, number>>;
}
const DEFAULT_COLUMNS: Columns = { shown: { graph: true, author: true, date: true, sha: true }, widths: {} };

const validColumns = (v: unknown): v is Columns => {
  const c = v as Columns | null;
  return (
    !!c &&
    typeof c === "object" &&
    !!c.shown &&
    COLUMN_IDS.every((id) => typeof c.shown[id] === "boolean") &&
    !!c.widths &&
    COLUMN_IDS.every((id) => c.widths[id] === undefined || typeof c.widths[id] === "number")
  );
};

/** A drag handle on a header cell's edge. `grow` is +1 when dragging right widens the column, -1 when it narrows it. */
function ColumnHandle({
  side,
  grow,
  width,
  onResize,
  onReset,
}: {
  side: "left" | "right";
  grow: 1 | -1;
  width: () => number;
  onResize: (width: number) => void;
  onReset: () => void;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  return (
    <div
      className={`gh-handle ${side}`}
      role="separator"
      aria-orientation="vertical"
      title={t.graph.columnResizeHint}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={onReset}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width() };
      }}
      onPointerMove={(e) => {
        if (start.current) onResize(Math.round(start.current.w + (e.clientX - start.current.x) * grow));
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
    />
  );
}

const dateFmt = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export default function Graph({
  path,
  refreshKey = 0,
  selectedId,
  keyboard = true,
  onSelectCommit,
  onSelectWip,
  onRenameCommit,
  onInteractiveRebase,
  onDropCommit,
  onResetCommit,
  onFastForward,
  onCheckoutCommit,
  onCherryPick,
  onRevert,
  onStashAction,
  onCheckout,
  onMerge,
  onRebaseOnto,
  onDeleteBranch,
  onAddTag,
  onNewBranch,
  onSavePatch,
  onCompare,
  onSquashIntoParent,
  onEditCommit,
  onDeleteTag,
  hasChanges,
  detached,
  branch,
  rebaseBusy,
  searchOpen,
  searchFocus,
  onCloseSearch,
  revealRequest,
}: {
  path: string;
  refreshKey?: number;
  /** Scroll to this commit (a new `n` is a new request), e.g. from the Files tab's blame hint. */
  revealRequest?: { n: number; hit: SearchHit } | null;
  /** The commit whose details are open, if any (none: the working-directory changes are shown). */
  selectedId: string | null;
  /** Up/Down move the selection. Off while something else covers the graph (a diff, the rebase screen). */
  keyboard?: boolean;
  onSelectCommit: (commit: { id: string; shortId: string }) => void;
  /** The uncommitted-changes row was clicked. */
  onSelectWip: () => void;
  onRenameCommit: (commit: { id: string; shortId: string }) => void;
  /** Start an interactive rebase of the commits after this one. */
  onInteractiveRebase: (commit: { id: string; shortId: string }) => void;
  /** Drop a commit of the current branch (the commits after it are re-created). */
  onDropCommit: (commit: { id: string; shortId: string }) => void;
  /** Reset the branch to a commit (soft, mixed or hard). */
  onResetCommit: (commit: { id: string; shortId: string }, mode: ResetMode) => void;
  onFastForward: (commit: { id: string; shortId: string }) => void;
  /** Detach HEAD at this commit. */
  onCheckoutCommit: (commit: { id: string; shortId: string }) => void;
  /** Copy this commit onto the checked-out branch. */
  onCherryPick: (commit: { id: string; shortId: string }) => void;
  /** Add a commit that undoes this one. */
  onRevert: (commit: { id: string; shortId: string }) => void;
  /** Right-click on a stash: apply, pop or delete it. */
  onStashAction: (action: "apply" | "pop" | "drop", stash: { id: string; label: string; message: string }) => void;
  /** Check out the branch whose tip this is (a local branch, or a remote one that becomes a local branch). */
  onCheckout: (ref: RefLabel) => void;
  /** Merge a branch (full ref name, display name) into the checked-out branch. */
  onMerge: (target: string, source: string) => void;
  /** Rebase the checked-out branch onto a branch (full ref name, display name). */
  onRebaseOnto: (target: string, source: string) => void;
  /** Delete a local branch, or a remote one on the server (asks first). */
  onDeleteBranch: (ref: RefLabel) => void;
  /** Tag this commit (opens the name dialog). */
  onAddTag: (commit: { id: string; shortId: string }) => void;
  /** Create a branch at this commit (opens the name dialog). */
  onNewBranch: (commit: { id: string; shortId: string }) => void;
  /** Write this commit to a patch file (asks where). */
  onSavePatch: (commit: { id: string; shortId: string }) => void;
  /** List what differs between this commit and the working directory. */
  onCompare: (commit: { id: string; shortId: string }) => void;
  /** Meld this commit into its parent (`fixup`: without its message). */
  onSquashIntoParent: (commit: { id: string; shortId: string }, fixup: boolean) => void;
  /** Stop the branch at this commit for editing. */
  onEditCommit: (commit: { id: string; shortId: string }) => void;
  /** Delete a local tag by name (asks first). */
  onDeleteTag: (name: string) => void;
  /** The checked-out branch (null when HEAD is detached): named in the menu's rebase and reset entries. */
  branch: string | null;
  /** A rebase is stopped (for editing, or on conflicts): rewriting the history waits until it is finished. */
  rebaseBusy: boolean;
  /** There are uncommitted changes, so a stash can't be applied cleanly. */
  hasChanges: boolean;
  /** HEAD is detached, so a cherry-pick or revert has no branch to land on. */
  detached: boolean;
  /** The find bar is shown above the graph. */
  searchOpen: boolean;
  /** Bumped when the search is asked for again: its field takes the focus. */
  searchFocus: number;
  onCloseSearch: () => void;
}) {
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const scroller = useRef<HTMLDivElement>(null);
  const loading = useRef(false);
  // Bumped by every reload, so a page that was requested before it is dropped when it arrives.
  const generation = useRef(0);
  // Commits loaded so far (without the uncommitted-changes row): where the next page starts, and how much a reload asks for.
  const loaded = useRef(0);
  const [cols, setCols] = usePersistentState<Columns>("graph.columns", DEFAULT_COLUMNS, validColumns);
  const [headMenu, setHeadMenu] = useState<{ x: number; y: number } | null>(null);
  const closeHeadMenu = useCallback(() => setHeadMenu(null), []);
  const [focusTick, setFocusTick] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; row: GraphRow } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  // Commits matching the search (highlighted), and the hit to scroll to once its row is loaded.
  const [matches, setMatches] = useState<ReadonlySet<string>>(new Set());
  const [reveal, setReveal] = useState<SearchHit | null>(null);
  const onHits = useCallback((hits: SearchHit[]) => setMatches(new Set(hits.map((h) => h.id))), []);

  // Reset when switching repositories.
  useEffect(() => {
    setGraph(null);
    loaded.current = 0;
    setMenu(null);
    setReveal(null);
    scroller.current?.scrollTo({ top: 0 });
  }, [path]);

  // (Re)load everything shown so far in one request, so scrolling far down survives a refresh.
  useEffect(() => {
    const mine = ++generation.current;
    loading.current = true;
    getGraph(path, 0, Math.max(PAGE, loaded.current))
      .then((g) => {
        if (generation.current !== mine) return;
        loaded.current = g.rows.filter((r) => !r.isWip).length;
        setGraph(g);
        setError(null);
      })
      .catch((e) => generation.current === mine && setError(String(e)))
      .finally(() => {
        if (generation.current === mine) loading.current = false;
      });
  }, [path, refreshKey, focusTick]);

  // Edits made in another program change the uncommitted-changes row (only .git is watched).
  useEffect(() => {
    const onFocus = () => setFocusTick((t) => t + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => graph?.rows ?? [], [graph]);
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);

  // Up/Down move the selection to the row above/below. The uncommitted-changes row counts as selected while no
  // commit is, so Down leaves it for the first commit.
  useArrowKeys(keyboard, (step) => {
    const current = selectedId === null ? rows.findIndex((r) => r.isWip) : rows.findIndex((r) => r.id === selectedId);
    if (current < 0) return false; // nothing selected in the graph
    const row = rows[current + step];
    if (row?.isWip) onSelectWip();
    else if (row) onSelectCommit({ id: row.id, shortId: row.shortId });
    return true;
  });

  // Shortcuts that act on the selected commit (or, for a new branch, the checked-out one): Ctrl/Cmd+Shift+B new branch,
  // +Shift+G new tag, +C copy the SHA (unless text is selected, which then keeps its normal copy), +Shift+C copy the info.
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey) return;
      if (!(MOD === "Cmd" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (!(key === "c" || ((key === "b" || key === "g") && e.shiftKey))) return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
      if (target?.closest?.(".xterm") || document.querySelector(".ctxmenu, .modal-backdrop")) return;
      if (key === "c" && !e.shiftKey && window.getSelection()?.toString()) return;
      const row = rows.find((r) => r.id === selectedId) ?? (key === "b" ? rows.find(isCurrent) : undefined);
      if (!row || row.isWip || row.isStash) return;
      e.preventDefault();
      const commit = { id: row.id, shortId: row.shortId };
      if (key === "b") onNewBranch(commit);
      else if (key === "g") onAddTag(commit);
      else copyText(e.shiftKey ? commitInfo(row) : row.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboard, rows, selectedId, onNewBranch, onAddTag]);

  // Keep the selected row in view when the selection moves (the list is virtualised, so scroll by arithmetic).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const index = selectedId === null ? rows.findIndex((r) => r.isWip) : rows.findIndex((r) => r.id === selectedId);
    if (index < 0) return;
    const top = index * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
    // Only when the selection changes, not on every reload of the rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Appends `limit` more commits; nothing is fetched twice.
  const loadMore = useCallback(
    (limit: number) => {
      const mine = generation.current;
      loading.current = true;
      getGraph(path, loaded.current, limit)
        .then((page) => {
          if (generation.current !== mine) return;
          loaded.current += page.rows.length;
          setGraph((prev) =>
            prev && { rows: [...prev.rows, ...page.rows], maxLanes: Math.max(prev.maxLanes, page.maxLanes), hasMore: page.hasMore },
          );
        })
        .catch((e) => generation.current === mine && setError(String(e)))
        .finally(() => {
          if (generation.current === mine) loading.current = false;
        });
    },
    [path],
  );

  // Load the next page when the user nears the end.
  useEffect(() => {
    if (!graph?.hasMore || loading.current || last < rows.length - 50) return;
    loadMore(PAGE);
  }, [graph, last, rows.length, loadMore]);

  // A search hit far down: load through its row (in one request), then centre it.
  useEffect(() => {
    const el = scroller.current;
    if (!reveal || !el || !graph) return;
    const index = rows.findIndex((r) => r.id === reveal.id);
    if (index >= 0) {
      setReveal(null);
      el.scrollTop = Math.max(0, index * ROW_H - (el.clientHeight - ROW_H) / 2);
    } else if (!graph.hasMore || reveal.index < loaded.current) {
      setReveal(null); // the history changed since the search; its refresh brings new hits
    } else if (!loading.current) {
      loadMore(reveal.index + 1 - loaded.current + PAGE);
    }
  }, [reveal, graph, rows, loadMore]);

  useEffect(() => {
    if (revealRequest) setReveal(revealRequest.hit);
  }, [revealRequest]);

  const goToHit = (hit: SearchHit) => {
    onSelectCommit({ id: hit.id, shortId: hit.id.slice(0, 7) });
    setReveal(hit);
  };

  // Commits on the checked-out branch can be dropped (the backend also checks the details: the commit
  // must be on the branch's own line, with no merge after it, and not a detached HEAD).
  const dropReason = !menu
    ? undefined
    : menu.row.isStash
      ? t.graph.dropStash
      : !menu.row.onHead
        ? t.graph.dropNotOnBranch
        : menu.row.parents.length === 0
          ? t.graph.dropFirst
          : undefined;

  // An interactive rebase covers the commits after this one on the current branch (the backend also
  // requires it to be on the branch's own first-parent line).
  const rebaseReason = !menu
    ? undefined
    : menu.row.isStash
      ? t.graph.rebaseStash
      : !menu.row.onHead
        ? t.graph.rebaseNotOnBranch
        : rows.find((r) => r.onHead && !r.isWip && !r.isStash)?.id === menu.row.id
          ? t.graph.rebaseNothingAfter
          : undefined;

  // The quick actions rewrite the branch from this commit on: it must be on the checked-out branch, have a parent and
  // not be a merge (the backend checks the rest, e.g. that the parent can take a squash).
  const quickReason = (needsParent: boolean) =>
    !menu
      ? undefined
      : rebaseBusy
        ? t.graph.quickBusy
        : !menu.row.onHead
          ? t.graph.quickNotOnBranch
          : menu.row.parents.length > 1
            ? t.graph.quickMerge
            : needsParent && menu.row.parents.length === 0
              ? t.graph.quickFirst
              : undefined;

  // "Check out" for the branches whose tip is the clicked commit: one item, or a group when there are several.
  const checkoutItems = (row: GraphRow): MenuItem[] => {
    const targets = checkoutTargets(row);
    if (targets.length === 0) return [];
    if (targets.length === 1) {
      const [only] = targets;
      return [{ label: t.graph.checkout(only.name), title: t.graph.checkoutHint(only.name), onClick: () => onCheckout(only) }];
    }
    return [
      {
        label: t.graph.checkoutGroup,
        children: targets.map((r) => ({ label: r.name, title: t.graph.checkoutHint(r.name), onClick: () => onCheckout(r) })),
      },
    ];
  };

  // "Copy branch name" for every branch label on the row (the checked-out one too): one item, or a group when there are several.
  const copyNameItems = (row: GraphRow): MenuItem[] => {
    const names = row.refs.filter((r) => r.kind === "branch" || r.kind === "remote");
    const copy = (name: string) => navigator.clipboard?.writeText(name).catch(() => {});
    if (names.length === 0) return [];
    if (names.length === 1) {
      return [{ label: t.common.copyBranchName, title: t.common.copyBranchNameHint, onClick: () => copy(names[0].name) }];
    }
    return [
      {
        label: t.common.copyBranchName,
        title: t.common.copyBranchNameHint,
        children: names.map((r) => ({ label: r.name, onClick: () => copy(r.name) })),
      },
    ];
  };

  // "Delete branch" for every branch label on the row: one item, or a group when there are several.
  // The checked-out branch is disabled here; the backend also refuses the upstream of it.
  const deleteItems = (row: GraphRow): MenuItem[] => {
    const refs = row.refs.filter((r) => r.kind === "branch" || r.kind === "remote");
    const leaf = (r: RefLabel, label: string): MenuItem => ({
      label,
      danger: true,
      disabled: r.isHead,
      title: r.isHead ? t.localBranches.deleteCurrent : r.kind === "remote" ? t.graph.deleteRemoteHint : t.graph.deleteLocalHint,
      onClick: () => onDeleteBranch(r),
    });
    if (refs.length === 0) return [];
    if (refs.length === 1) {
      const [only] = refs;
      return [leaf(only, only.kind === "remote" ? t.graph.deleteRemote(only.name) : t.graph.deleteLocal(only.name))];
    }
    return [{ label: t.graph.deleteGroup, danger: true, children: refs.map((r) => leaf(r, r.kind === "remote" ? t.graph.deleteRemoteEntry(r.name) : r.name)) }];
  };

  // "Delete tag" for every tag on the row: one item, or a group when there are several.
  const deleteTagItems = (row: GraphRow): MenuItem[] => {
    const tags = row.refs.filter((r) => r.kind === "tag");
    const leaf = (r: RefLabel, label: string): MenuItem => ({ label, danger: true, title: t.graph.deleteTagHint, onClick: () => onDeleteTag(r.name) });
    if (tags.length === 0) return [];
    if (tags.length === 1) return [leaf(tags[0], t.graph.deleteTag(tags[0].name))];
    return [{ label: t.graph.deleteTagGroup, danger: true, children: tags.map((r) => leaf(r, r.name)) }];
  };

  // "Merge" / "Rebase onto" for the same branches (never the checked-out one): one item, or a group when there are several.
  const branchActionItems = (row: GraphRow): MenuItem[] => {
    const targets = checkoutTargets(row);
    const fullRef = (r: RefLabel) => (r.kind === "remote" ? `refs/remotes/${r.name}` : `refs/heads/${r.name}`);
    const make = (
      label: (name: string) => string,
      group: string,
      hint: string,
      run: (target: string, source: string) => void,
    ): MenuItem[] => {
      const leaf = (r: RefLabel, text: string): MenuItem => ({
        label: text,
        disabled: detached,
        title: detached ? t.graph.branchDetached : hint,
        onClick: () => run(fullRef(r), r.name),
      });
      if (targets.length === 0) return [];
      if (targets.length === 1) return [leaf(targets[0], label(targets[0].name))];
      return [{ label: group, disabled: detached, title: detached ? t.graph.branchDetached : hint, children: targets.map((r) => leaf(r, r.name)) }];
    };
    return [
      ...make(t.graph.mergeBranch, t.graph.mergeGroup, t.graph.mergeBranchHint, onMerge),
      ...make(t.graph.rebaseBranch, t.graph.rebaseGroup, t.graph.rebaseBranchHint, onRebaseOnto),
    ];
  };

  const laneWidth = Math.min(Math.max(graph?.maxLanes ?? 1, 1), 24) * LANE_W + 4;
  // The graph column may be narrower than its lanes (the rest is clipped) or wider.
  const lanesCol = cols.widths.graph ?? laneWidth;
  const colWidth = (id: ColumnId) => (id === "graph" ? lanesCol : (cols.widths[id] ?? DEFAULT_WIDTH[id]));
  const resizeCol = (id: ColumnId, w: number) =>
    setCols({ ...cols, widths: { ...cols.widths, [id]: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH[id], w)) } });
  const resetCol = (id: ColumnId) => {
    const widths = { ...cols.widths };
    delete widths[id];
    setCols({ ...cols, widths });
  };
  const headCell = (id: Exclude<ColumnId, "graph">, label: string) =>
    cols.shown[id] && (
      <div className={`gh-cell gh-${id}`} style={{ width: colWidth(id) }}>
        {label}
        <ColumnHandle side="left" grow={-1} width={() => colWidth(id)} onResize={(w) => resizeCol(id, w)} onReset={() => resetCol(id)} />
      </div>
    );
  const headMenuItems: MenuItem[] = [
    ...COLUMN_IDS.map((id) => ({
      label: t.graph.columnNames[id],
      checked: cols.shown[id],
      onClick: () => setCols({ ...cols, shown: { ...cols.shown, [id]: !cols.shown[id] } }),
    })),
    { label: t.graph.columnsReset, separatorBefore: true, onClick: () => setCols(DEFAULT_COLUMNS) },
  ];

  if (error) return <p className="error pad">{error}</p>;
  if (graph && rows.length === 0) return <p className="muted pad">{t.graph.noCommits}</p>;

  return (
    <>
      {searchOpen && (
        <SearchBar
          path={path}
          refreshKey={refreshKey}
          selectedId={selectedId}
          focusKey={searchFocus}
          onHits={onHits}
          onGo={goToHit}
          onClose={onCloseSearch}
        />
      )}
      <div
        className="graph-head"
        title={t.graph.columnsHint}
        onContextMenu={(e) => {
          e.preventDefault();
          setHeadMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {cols.shown.graph && (
          <div className="gh-cell gh-graph" style={{ width: lanesCol }}>
            {t.graph.columnNames.graph}
            <ColumnHandle side="right" grow={1} width={() => lanesCol} onResize={(w) => resizeCol("graph", w)} onReset={() => resetCol("graph")} />
          </div>
        )}
        <div className="gh-cell gh-subject">{t.graph.columnMessage}</div>
        {headCell("author", t.graph.columnNames.author)}
        {headCell("date", t.graph.columnNames.date)}
        {headCell("sha", t.graph.columnNames.sha)}
      </div>
      {headMenu && <ContextMenu x={headMenu.x} y={headMenu.y} onClose={closeHeadMenu} items={headMenuItems} />}
      <div className="graph" ref={scroller} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        {!graph && (
          <div className="graph-loading" role="status">
            <span className="spinner" aria-hidden="true" />
            <strong>{t.graph.loading}</strong>
            <span className="muted">{t.graph.loadingHint}</span>
          </div>
        )}
        <div style={{ height: rows.length * ROW_H, position: "relative" }}>
          {rows.slice(first, last).map((row, i) => (
            <div
              key={row.id}
              className={
                "row" +
                (row.isWip ? " wip" : "") +
                ((row.isWip ? selectedId === null : row.id === selectedId) ? " selected" : "") +
                (row.id === menu?.row.id ? " ctx" : "") +
                (searchOpen && matches.has(row.id) ? " match" : "") +
                (isCurrent(row) ? " current" : "") +
                // Commits that are not part of the checked-out branch's history fade back, so its history stands out.
                (!row.onHead && !row.isWip && !row.isStash ? " off" : "")
              }
              style={{ top: (first + i) * ROW_H, height: ROW_H }}
              onClick={() => (row.isWip ? onSelectWip() : onSelectCommit({ id: row.id, shortId: row.shortId }))}
              onDoubleClick={() => {
                const target = doubleClickTarget(row);
                if (target) onCheckout(target);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (row.isWip) return; // nothing to do with the uncommitted changes here
                setMenu({ x: e.clientX, y: e.clientY, row });
              }}
            >
              {cols.shown.graph && (
                <div className="lanes-col" style={{ width: lanesCol }}>
                  <RowGraph row={row} width={laneWidth} />
                </div>
              )}
              <div className="subject">
                {row.refs.map((r) => (
                  <span
                    key={r.kind + r.name}
                    className={`ref ${r.kind}${r.isHead ? " head" : ""}${r.worktree ? " in-worktree" : ""}`}
                    title={r.worktree ? t.graph.inWorktree(r.worktree) : undefined}
                  >
                    {r.name}
                  </span>
                ))}
                <span className="summary">{row.summary}</span>
              </div>
              {cols.shown.author && (
                <span className="author" style={{ width: colWidth("author") }}>
                  {row.author}
                </span>
              )}
              {cols.shown.date && (
                <span className="date" style={{ width: colWidth("date") }}>
                  {row.isWip ? "" : dateFmt.format(new Date(row.time * 1000))}
                </span>
              )}
              {cols.shown.sha && (
                <span className="sha" style={{ width: colWidth("sha") }}>
                  {row.shortId}
                </span>
              )}
            </div>
          ))}
        </div>
        {menu && menu.row.isStash && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            onClose={closeMenu}
            items={(() => {
              const stash = {
                id: menu.row.id,
                label: menu.row.refs.find((r) => r.kind === "stash")?.name ?? menu.row.shortId,
                message: menu.row.summary,
              };
              return [
                {
                  label: t.stashes.apply,
                  disabled: hasChanges,
                  title: hasChanges ? t.stashes.popNeedsClean : t.stashes.applyHint,
                  onClick: () => onStashAction("apply", stash),
                },
                {
                  label: t.stashes.pop,
                  disabled: hasChanges,
                  title: hasChanges ? t.stashes.popNeedsClean : t.stashes.popHint,
                  onClick: () => onStashAction("pop", stash),
                },
                {
                  label: t.stashes.delete,
                  danger: true,
                  separatorBefore: true,
                  title: t.stashes.deleteHint,
                  onClick: () => onStashAction("drop", stash),
                },
              ];
            })()}
          />
        )}
        {menu && !menu.row.isStash && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            onClose={closeMenu}
            items={(() => {
              const commit = { id: menu.row.id, shortId: menu.row.shortId };
              return [
                ...deleteItems(menu.row),
                ...deleteTagItems(menu.row),
                ...copyNameItems(menu.row),
                ...checkoutItems(menu.row),
                ...branchActionItems(menu.row),
                {
                  label: t.graph.newBranch,
                  shortcut: `${MOD}+Shift+B`,
                  title: t.graph.newBranchHint,
                  onClick: () => onNewBranch(commit),
                },
                {
                  label: t.graph.addTag,
                  shortcut: `${MOD}+Shift+G`,
                  title: t.graph.addTagHint,
                  onClick: () => onAddTag(commit),
                },
                // Everything that rewrites the branch from this commit on.
                {
                  label: t.graph.rebaseGroupLabel,
                  separatorBefore: true,
                  children: [
                    {
                      label: t.graph.rebase(branch),
                      disabled: rebaseReason !== undefined,
                      title: rebaseReason ?? t.graph.rebaseHint,
                      onClick: () => onInteractiveRebase(commit),
                    },
                    { label: t.graph.quickActions, heading: true, separatorBefore: true },
                    {
                      label: t.graph.reword,
                      disabled: !menu.row.onHead,
                      title: menu.row.onHead ? t.graph.rewordHint : t.graph.renameNotOnBranch,
                      onClick: () => onRenameCommit(commit),
                    },
                    {
                      label: t.graph.edit,
                      disabled: quickReason(true) !== undefined || detached,
                      title: quickReason(true) ?? (detached ? t.graph.cherryPickDetached : t.graph.editHint),
                      onClick: () => onEditCommit(commit),
                    },
                    {
                      label: t.graph.squashParent,
                      disabled: quickReason(true) !== undefined,
                      title: quickReason(true) ?? t.graph.squashParentHint,
                      onClick: () => onSquashIntoParent(commit, false),
                    },
                    {
                      label: t.graph.fixupParent,
                      disabled: quickReason(true) !== undefined,
                      title: quickReason(true) ?? t.graph.fixupParentHint,
                      onClick: () => onSquashIntoParent(commit, true),
                    },
                    {
                      label: t.graph.drop,
                      danger: true,
                      disabled: dropReason !== undefined,
                      title: dropReason ?? t.graph.dropHint,
                      onClick: () => onDropCommit(commit),
                    },
                  ],
                },
                // One group; the three reset modes open to its right.
                {
                  label: t.graph.reset(branch),
                  title: t.graph.resetHint,
                  children: (
                    [
                      ["soft", t.graph.resetSoft, t.graph.resetSoftHint],
                      ["mixed", t.graph.resetMixed, t.graph.resetMixedHint],
                      ["hard", t.graph.resetHard, t.graph.resetHardHint],
                    ] as const
                  ).map(([mode, label, title]) => ({
                    label,
                    title,
                    danger: mode === "hard",
                    onClick: () => onResetCommit(commit, mode),
                  })),
                },
                {
                  label: t.graph.fastForward,
                  disabled: menu.row.onHead,
                  title: menu.row.onHead ? t.graph.fastForwardContained : t.graph.fastForwardHint,
                  onClick: () => onFastForward(commit),
                },
                {
                  label: t.graph.checkoutCommit,
                  separatorBefore: true,
                  disabled: isCurrent(menu.row),
                  title: t.graph.checkoutCommitHint,
                  onClick: () => onCheckoutCommit(commit),
                },
                {
                  label: t.graph.cherryPick,
                  disabled: detached,
                  title: detached ? t.graph.cherryPickDetached : t.graph.cherryPickHint,
                  onClick: () => onCherryPick(commit),
                },
                {
                  label: t.graph.revert,
                  disabled: detached,
                  title: detached ? t.graph.cherryPickDetached : t.graph.revertHint,
                  onClick: () => onRevert(commit),
                },
                {
                  label: t.graph.savePatch,
                  disabled: menu.row.parents.length > 1,
                  title: menu.row.parents.length > 1 ? t.graph.savePatchMerge : t.graph.savePatchHint,
                  onClick: () => onSavePatch(commit),
                },
                {
                  label: t.graph.compare,
                  separatorBefore: true,
                  title: t.graph.compareHint,
                  onClick: () => onCompare(commit),
                },
                {
                  label: t.graph.copySha,
                  separatorBefore: true,
                  shortcut: `${MOD}+C`,
                  title: t.graph.copyShaHint,
                  onClick: () => copyText(menu.row.id),
                },
                {
                  label: t.graph.copyInfo,
                  shortcut: `${MOD}+Shift+C`,
                  title: t.graph.copyInfoHint,
                  onClick: () => copyText(commitInfo(menu.row)),
                },
              ];
            })()}
          />
        )}
      </div>
    </>
  );
}
