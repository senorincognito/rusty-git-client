import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { ChangeKind } from "@/api/changes";
import { savePatch, type CommitFile, type HistoryEntry } from "@/api/commit";
import { confirmDialog, pickSavePath, showError, showInfo } from "@/api/dialog";
import { checkoutCommit, checkoutLocalBranch, checkoutRemoteBranch, countUnmergedCommits, deleteLocalBranch } from "@/api/branches";
import { countUnmergedRemoteCommits, deleteRemoteBranch } from "@/api/remotes";
import { deleteTag, searchCommits, type RefLabel, type SearchHit } from "@/api/graph";
import { applyStash, dropStash, popStash } from "@/api/stash";
import {
  cherryPick,
  dropLatestCommit,
  editCommit,
  fastForward,
  getDropInfo,
  getRebaseOntoInfo,
  getRebaseState,
  getResetInfo,
  getSquashInfo,
  mergeBranch,
  rebaseOnto,
  resetToCommit,
  revertCommit,
  squashIntoParent,
  type ResetMode,
} from "@/api/history";
import { deleteFile } from "@/api/files";
import { openRepo, type RepoInfo } from "@/api/repo";
import { termList } from "@/api/terminal";
import { unwatchRepo, watchRepo } from "@/api/watch";
import GitLogPanel from "@/features/gitlog/GitLogPanel";
import { usePersistentState } from "@/hooks/usePersistentState";
import { useCommitMessageDraft } from "@/hooks/useSetting";
import { useWorkingChangeCount } from "@/hooks/useWorkingChangeCount";
import BusyBar from "@/components/BusyBar";
import ResizablePanel from "@/components/ResizablePanel";
import Changes from "@/features/changes/Changes";
import CommitDetail from "@/features/commit/CommitDetail";
import CompareDetail from "@/features/commit/CompareDetail";
import StashDialog from "@/features/changes/StashDialog";
import FileHistory from "@/features/commit/FileHistory";
import FileDiff from "@/features/commit/FileDiff";
import ConflictView from "@/features/conflicts/ConflictView";
import Graph from "@/features/graph/Graph";
import NewBranchDialog from "@/features/graph/NewBranchDialog";
import TagDialog from "@/features/graph/TagDialog";
import InteractiveRebase from "@/features/rebase/InteractiveRebase";
import RenameCommit from "@/features/rename/RenameCommit";
import FileViewer from "@/features/files/FileViewer";
import NewFileDialog from "@/features/files/NewFileDialog";
import Sidebar, { isSidebarTab, type SidebarTab } from "@/features/sidebar/Sidebar";
import BranchButton from "@/features/toolbar/BranchButton";
import SyncBar from "@/features/toolbar/SyncBar";
import UndoButtons from "@/features/toolbar/UndoButtons";
import { t } from "@/i18n";
import { describeReset } from "./describeReset";
import "./RepoView.scss";

const TerminalPanel = lazy(() => import("@/features/terminal/TerminalPanel"));

const isMac = /Mac/.test(navigator.userAgent);

/** The screen for an open repository: title bar, sidebar, graph, changes and terminal. */
export default function RepoView({
  repo,
  onRepoChange,
  onOpenRepo,
  onCloseRepo,
}: {
  repo: RepoInfo;
  onRepoChange: (repo: RepoInfo) => void;
  /** Open another repository (a worktree of this one) as a tab. */
  onOpenRepo: (repo: RepoInfo) => void;
  /** Close the tab of a repository that no longer exists (a removed worktree). */
  onCloseRepo: (path: string) => void;
}) {
  const [graphKey, setGraphKey] = useState(0);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // The git command list; remembered because a tab switch remounts this view.
  const [commandsOpen, setCommandsOpen] = usePersistentState("gitLog.open", false, (v): v is boolean => typeof v === "boolean");
  // xterm is the biggest dependency, so its code is fetched on the first open. After that the panel stays mounted
  // (hidden) so the shell session survives closing it.
  const [terminalLoaded, setTerminalLoaded] = useState(false);
  // Text for the shell's prompt (a file or line reference from the Files tab); a new id is a new request.
  const [terminalPaste, setTerminalPaste] = useState<{ id: number; text: string } | null>(null);
  const sendToTerminal = (text: string) => {
    setTerminalLoaded(true);
    setTerminalOpen(true);
    setTerminalPaste((p) => ({ id: (p?.id ?? 0) + 1, text }));
  };
  useEffect(() => {
    if (terminalOpen) setTerminalLoaded(true);
  }, [terminalOpen]);
  // A worktree with an agent that was started in the background: show its terminal when the tab opens.
  useEffect(() => {
    termList()
      .then((list) => {
        if (list.some((s) => s.path === repo.path && s.agent)) setTerminalOpen(true);
      })
      .catch(() => {});
  }, [repo.path]);
  // The Stash button in the title bar opens the same dialog as the one under the staging lists.
  const [stashOpen, setStashOpen] = useState(false);
  // The draft message, shared with the Changes panel, so the toolbar's dialog can offer it as the starting point.
  const [draftMessage] = useCommitMessageDraft();
  // Why the last fetch failed (shown as a warning beside "origin"), null while fetching works.
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; shortId: string } | null>(null);
  // The base commit of an open interactive rebase (its screen covers the sidebar and the graph).
  const [rebasing, setRebasing] = useState<{ id: string; shortId: string } | null>(null);
  // The commit whose files are shown in the right panel (instead of the working-directory changes).
  const [selectedCommit, setSelectedCommit] = useState<{ id: string; shortId: string } | null>(null);
  // A file of the selected commit shown in the centre instead of the graph.
  const [openFile, setOpenFile] = useState<CommitFile | null>(null);
  // "Compare to Local Changes": the commit whose differences to the working directory fill the right panel, and the
  // file of them shown in the centre.
  const [comparing, setComparing] = useState<{ id: string; shortId: string } | null>(null);
  const [compareFile, setCompareFile] = useState<CommitFile | null>(null);
  const closeCompare = useCallback(() => {
    setComparing(null);
    setCompareFile(null);
  }, []);
  // A rebase is stopped (to edit a commit, or on conflicts): the history can't be rewritten again until it's finished.
  const [rebaseStopped, setRebaseStopped] = useState(false);
  // An uncommitted file (staged or not) shown in the centre; chosen from the Changes panel.
  const [openWorkingFile, setOpenWorkingFile] = useState<{ path: string; staged: boolean; status: ChangeKind } | null>(null);
  // A conflicted file (path) shown in the centre in the conflict view; chosen from the Changes panel.
  const [resolving, setResolving] = useState<string | null>(null);
  // The history of one file shown in the centre (from the Changes right-click menu), and the commit of it whose diff is open.
  const [history, setHistory] = useState<{
    file: string;
    /** Start at this commit (opened from a commit's file list); null = the newest commits. */
    from: { id: string; shortId: string } | null;
    entry: HistoryEntry | null;
  } | null>(null);
  // The find bar above the graph; `searchFocus` is bumped by every request so an open bar takes the focus back.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  const path = repo.path;
  // The left panel's tab. The Files tab takes over the screen: the centre shows a file and the right panel is hidden.
  const [tab, setTab] = usePersistentState<SidebarTab>("sidebarTab", "branches", isSidebarTab);
  const [viewedFile, setViewedFile] = useState<string | null>(null);
  // The viewer has unsaved edits: another file may only replace it after they are given up.
  const [viewerDirty, setViewerDirty] = useState(false);
  const [newFileIn, setNewFileIn] = useState<string | null>(null);
  const viewFile = async (file: string | null) => {
    if (file === viewedFile) return;
    if (viewerDirty && viewedFile !== null) {
      if (!(await confirmDialog(t.files.discardConfirm(viewedFile), t.files.discardTitle, true, t.files.discard))) return;
    }
    setViewedFile(file);
  };
  // Delete from the Files tab (list or viewer): the file goes from the working directory, not through git.
  const removeFile = async (file: string) => {
    try {
      if (!(await confirmDialog(t.files.deleteConfirm(file), t.files.deleteTitle, true))) return;
      await deleteFile(path, file);
      if (file === viewedFile) setViewedFile(null);
      if (history?.file === file) setHistory(null);
      reload();
    } catch (e) {
      await showError(String(e), t.files.deleteTitle);
    }
  };
  const filesMode = tab === "files" && !rebasing;
  // The blame hint's link: show the graph with that commit selected, scrolled into view and its files on the right.
  const [revealRequest, setRevealRequest] = useState<{ n: number; hit: SearchHit } | null>(null);
  const showCommit = async (id: string) => {
    changeTab("branches");
    selectCommit({ id, shortId: id.slice(0, 7) });
    try {
      // The search knows each commit's row in the graph, which the graph needs to load that far and scroll there.
      const hit = (await searchCommits(path, id)).hits.find((h) => h.id === id);
      if (hit) setRevealRequest((r) => ({ n: (r?.n ?? 0) + 1, hit }));
    } catch {
      /* the commit stays selected; it just isn't scrolled to */
    }
  };
  const changeTab = (next: SidebarTab) => {
    setHistory(null); // a file's history belongs to the tab it was opened from
    if (next === "files") {
      // The diffs and the file history cover the graph, which the Files tab hides; they would keep their key handlers.
      setOpenFile(null);
      setOpenWorkingFile(null);
      setResolving(null);
      setHistory(null);
      setCompareFile(null);
    }
    setTab(next);
  };
  // The branch chip in the title bar copies the name on click; its tooltip confirms until the pointer leaves.
  const [branchCopied, setBranchCopied] = useState(false);
  const branchLabel = (repo.detached ? t.repo.detached : "") + (repo.head ?? t.repo.noCommits);
  const changeCount = useWorkingChangeCount(path, graphKey);

  // Right-click > Interactive rebase: its screen replaces the sidebar and the graph; the right panel
  // goes back to the working-directory changes.
  const startRebase = (base: { id: string; shortId: string }) => {
    setRenaming(null);
    closeCompare();
    closeCommit();
    setOpenWorkingFile(null);
    setResolving(null);
    setHistory(null);
    setSearchOpen(false);
    setRebasing(base);
  };
  const cancelRebase = useCallback(() => {
    setRebasing(null);
    setSelectedCommit(null); // back to the working-directory changes
    setOpenFile(null);
  }, []);

  const selectCommit = (commit: { id: string; shortId: string }) => {
    closeCompare();
    setSelectedCommit(commit);
    setOpenFile(null);
    setOpenWorkingFile(null);
    setResolving(null);
    setHistory(null);
  };
  // Right-click > Drop commit: confirm what will be lost and rewritten, then drop it.
  const dropCommit = async (commit: { id: string; shortId: string }) => {
    try {
      const info = await getDropInfo(path, commit.id);
      if (!(await confirmDialog(t.repo.dropConfirm(info), t.repo.dropTitle, true, t.repo.dropTitle))) return;
      await dropLatestCommit(path, commit.id);
      closeCommit(); // the dropped commit may be the one shown in the right panel
      reload();
    } catch (e) {
      await showError(String(e), t.repo.dropTitle);
    }
  };

  // Right-click > Squash / Fixup into Parent: the rebase engine melds the commit into the one before it.
  const squashCommit = async (commit: { id: string; shortId: string }, fixup: boolean) => {
    const title = fixup ? t.repo.fixupTitle : t.repo.squashTitle;
    try {
      const info = await getSquashInfo(path, commit.id);
      const text = t.repo.squashConfirm(info, commit.shortId, fixup);
      if (!(await confirmDialog(text, title, info.pushed, fixup ? t.repo.fixupOk : t.repo.squashOk))) return;
      await squashIntoParent(path, commit.id, fixup);
      closeCommit(); // the melded commit (and the ones after it) have new ids
      reload();
    } catch (e) {
      await showError(String(e), title);
    }
  };

  // Right-click > Edit: the branch stops at the commit; the Changes panel then offers Continue and Abort.
  const editAt = async (commit: { id: string; shortId: string }) => {
    try {
      await editCommit(path, commit.id);
      closeCommit();
      setOpenWorkingFile(null);
      reload();
      await showInfo(t.repo.editStopped(commit.shortId), t.repo.editTitle);
    } catch (e) {
      reload(); // a failed start may still have left a stopped rebase behind
      await showError(String(e), t.repo.editTitle);
    }
  };

  // Right-click > Save as Patch: the native save dialog picks the file.
  const savePatchOf = async (commit: { id: string; shortId: string }) => {
    try {
      const dest = await pickSavePath(t.repo.savePatchTitle, `${commit.shortId}.patch`, "patch", t.repo.patchFilter);
      if (dest) await savePatch(path, commit.id, dest);
    } catch (e) {
      await showError(String(e), t.repo.savePatchTitle);
    }
  };

  // Right-click > Compare to Local Changes: the right panel lists the files that differ from the working directory.
  const compareWithLocal = (commit: { id: string; shortId: string }) => {
    setRenaming(null);
    closeCommit();
    setOpenWorkingFile(null);
    setResolving(null);
    setHistory(null);
    setCompareFile(null);
    setComparing(commit);
  };

  // Right-click > New Branch: asks for the name, then creates the branch at the commit and checks it out.
  const [branching, setBranching] = useState<{ id: string; shortId: string } | null>(null);

  // Right-click > Reset to this commit (soft / mixed / hard): show the consequences, then reset.
  const resetCommit = async (commit: { id: string; shortId: string }, mode: ResetMode) => {
    try {
      const info = await getResetInfo(path, commit.id);
      if (!(await confirmDialog(describeReset(info, mode), t.repo.resetTitle(mode), true, t.repo.resetOk(mode)))) return;
      await resetToCommit(path, commit.id, mode);
      closeCommit(); // the selected commit may no longer be on the branch
      setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
      reload();
    } catch (e) {
      await showError(String(e), t.repo.resetTitle(mode));
    }
  };

  // Right-click > Fast-forward (on a commit or a local branch): move the checked-out branch forward to the target.
  const fastForwardTo = async (target: string) => {
    try {
      await fastForward(path, target);
      setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
      reload();
    } catch (e) {
      await showError(String(e), t.repo.fastForwardTitle);
    }
  };

  // Right-click > Check out (or double-click) on a commit that is the tip of a branch. A remote branch ("origin/x") becomes
  // a local branch that tracks it, like checking it out from the sidebar.
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const checkoutRef = async (ref: RefLabel) => {
    if (switchingTo !== null) return;
    setSwitchingTo(ref.name);
    try {
      if (ref.kind === "remote") {
        const slash = ref.name.indexOf("/");
        await checkoutRemoteBranch(path, ref.name.slice(0, slash), ref.name.slice(slash + 1));
      } else {
        await checkoutLocalBranch(path, ref.name);
      }
      setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
      reload();
    } catch (e) {
      await showError(String(e), t.repo.checkoutTitle);
    } finally {
      setSwitchingTo(null);
    }
  };

  // Right-click > Checkout this commit: detach HEAD there.
  const checkoutAt = async (commit: { id: string; shortId: string }) => {
    try {
      await checkoutCommit(path, commit.id);
      setOpenWorkingFile(null);
      reload();
    } catch (e) {
      await showError(String(e), t.repo.checkoutTitle);
    }
  };

  // Right-click > Cherry pick / Revert: a new commit on the checked-out branch, after a confirmation.
  const pickOrRevert = async (commit: { id: string; shortId: string }, kind: "pick" | "revert") => {
    const title = kind === "pick" ? t.repo.cherryPickTitle : t.repo.revertTitle;
    try {
      const text = kind === "pick" ? t.repo.cherryPickConfirm(commit.shortId) : t.repo.revertConfirm(commit.shortId);
      if (!(await confirmDialog(text, title, false, title))) return;
      await (kind === "pick" ? cherryPick : revertCommit)(path, commit.id);
      setOpenWorkingFile(null);
      reload();
    } catch (e) {
      await showError(String(e), title);
    }
  };

  // Right-click > Delete branch on a graph label: same confirmations as the sidebar lists (the backend refuses
  // the checked-out branch and the upstream of it).
  const deleteBranchRef = async (ref: RefLabel) => {
    const title = ref.kind === "remote" ? t.remotes.deleteBranch : t.localBranches.deleteTitle;
    try {
      if (ref.kind === "remote") {
        const slash = ref.name.indexOf("/");
        const remote = ref.name.slice(0, slash);
        const name = ref.name.slice(slash + 1);
        const unique = await countUnmergedRemoteCommits(path, remote, name);
        if (!(await confirmDialog(t.remotes.deleteBranchConfirm(ref.name, unique), title, true))) return;
        await deleteRemoteBranch(path, remote, name);
      } else {
        const unmerged = await countUnmergedCommits(path, ref.name);
        const message = unmerged > 0 ? t.localBranches.deleteUnmerged(ref.name, unmerged) : t.localBranches.deleteConfirm(ref.name);
        if (!(await confirmDialog(message, title, unmerged > 0))) return;
        await deleteLocalBranch(path, ref.name);
      }
      reload();
    } catch (e) {
      await showError(String(e), title);
    }
  };

  // Right-click > Add tag… opens the dialog; Delete tag asks first. Tags are local and outside the undo journal.
  const [tagging, setTagging] = useState<{ id: string; shortId: string } | null>(null);
  const deleteTagByName = async (name: string) => {
    try {
      if (!(await confirmDialog(t.repo.deleteTagConfirm(name), t.repo.deleteTagTitle, true))) return;
      await deleteTag(path, name);
      reload();
    } catch (e) {
      await showError(String(e), t.repo.deleteTagTitle);
    }
  };

  // Right-click > Merge on a branch: merge it into the checked-out branch after a confirmation.
  const mergeInto = async (target: string, source: string) => {
    try {
      if (!(await confirmDialog(t.repo.mergeConfirm(source), t.repo.mergeTitle, false, t.repo.mergeOk))) return;
      const outcome = await mergeBranch(path, target);
      setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
      reload();
      if (outcome === "upToDate") await showInfo(t.repo.mergeUpToDate(source), t.repo.mergeTitle);
      if (outcome === "conflicts") await showInfo(t.conflicts.merged(source), t.repo.mergeTitle);
    } catch (e) {
      await showError(String(e), t.repo.mergeTitle);
    }
  };

  // Right-click > Rebase on a local branch: replay the checked-out branch on top of it, after a confirmation.
  const rebaseOntoBranch = async (target: string, source: string) => {
    try {
      const info = await getRebaseOntoInfo(path, target);
      const ok = await confirmDialog(t.repo.rebaseOntoConfirm(info, source), t.repo.rebaseOntoTitle, info.pushed > 0, t.repo.rebaseOntoOk);
      if (!ok) return;
      const outcome = await rebaseOnto(path, target);
      closeCommit(); // the commits that were replayed have new ids
      setOpenWorkingFile(null);
      reload();
      if (outcome === "upToDate") await showInfo(t.repo.rebaseOntoUpToDate(source), t.repo.rebaseOntoTitle);
    } catch (e) {
      await showError(String(e), t.repo.rebaseOntoTitle);
    }
  };

  // Right-click on a stash in the graph: apply it (keeping it), pop it, or delete it after a confirmation.
  const stashAction = async (action: "apply" | "pop" | "drop", stash: { id: string; label: string; message: string }) => {
    try {
      if (action === "drop") {
        const ok = await confirmDialog(
          t.stashes.deleteConfirm(stash.label, stash.message),
          t.stashes.delete,
          true,
          t.common.delete,
        );
        if (!ok) return;
        await dropStash(path, stash.id);
      } else if (action === "pop") {
        await popStash(path, stash.id);
      } else {
        await applyStash(path, stash.id);
      }
      if (action !== "apply" && selectedCommit?.id === stash.id) closeCommit(); // its detail view has nothing left to show
      setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
      reload();
    } catch (e) {
      await showError(String(e), t.repo.stashTitle);
    }
  };

  const closeCommit = () => {
    setSelectedCommit(null);
    setOpenFile(null);
  };

  // Redraw everything and refresh the branch label (a first commit creates the branch).
  const reload = useCallback(() => {
    setGraphKey((k) => k + 1);
    openRepo(path).then(onRepoChange).catch(() => {});
  }, [path, onRepoChange]);

  // Whether a rebase is stopped; asked again after every change (Continue and Abort end it).
  useEffect(() => {
    let current = true;
    getRebaseState(path)
      .then((s) => current && setRebaseStopped(s !== null))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [path, graphKey]);

  // Follow changes made outside the app (terminal, editor, other tools).
  useEffect(() => {
    watchRepo(path).catch(() => {});
    const unlisten = listen("repo-changed", reload);
    return () => {
      unlisten.then((fn) => fn());
      unwatchRepo().catch(() => {});
    };
  }, [path, reload]);

  // The search works on the graph, so whatever covers it (a diff, a file's history) is closed.
  const openSearch = useCallback(() => {
    if (rebasing) return;
    setOpenFile(null);
    setOpenWorkingFile(null);
    setResolving(null);
    setHistory(null);
    if (tab === "files") setTab("branches"); // the search works on the graph, which the Files tab hides
    setSearchOpen(true);
    setSearchFocus((k) => k + 1);
  }, [rebasing, tab, setTab]);
  const closeSearch = useCallback(() => setSearchOpen(false), []);

  // Ctrl+F (Cmd+F on macOS) opens the search, also from text fields; the terminal keeps the key for the shell.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
      if (!(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      if ((e.target as HTMLElement | null)?.closest?.(".xterm")) return;
      if (document.querySelector(".ctxmenu, .modal-backdrop")) return;
      e.preventDefault(); // also keeps the webview's own find bar away
      openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  // Ctrl+` toggles the terminal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.code === "Backquote") {
        e.preventDefault();
        setTerminalOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="shell">
      <header className="titlebar">
        <strong>{repo.name}</strong>
        <button
          className="branch"
          title={branchCopied ? t.repo.branchCopied(branchLabel) : t.repo.branchHint(branchLabel)}
          onClick={() => {
            navigator.clipboard?.writeText(repo.head ?? "").catch(() => {});
            setBranchCopied(true);
          }}
          onMouseLeave={() => setBranchCopied(false)}
          disabled={!repo.head}
        >
          {branchLabel}
        </button>
        <BranchButton path={path} onCreated={reload} />
        <UndoButtons
          path={path}
          refreshKey={graphKey}
          disabled={rebasing !== null}
          onDone={() => {
            closeCommit(); // the selected commit may be gone now
            setOpenWorkingFile(null);
            setResolving(null);
            setHistory(null);
            reload();
          }}
        />
        <SyncBar path={path} refreshKey={graphKey} onFetchError={setFetchError} />
        <button
          className="syncbtn stashbtn"
          disabled={changeCount === 0}
          onClick={() => setStashOpen(true)}
          title={changeCount === 0 ? t.repo.stashNothing : t.changes.stashAllHint}
        >
          {t.repo.stash}
        </button>
        <button
          className={"syncbtn termtoggle" + (terminalOpen ? " active" : "")}
          onClick={() => setTerminalOpen((o) => !o)}
          title={t.repo.terminalHint}
        >
          {t.repo.terminal}
        </button>
        <button
          className={"syncbtn cmdtoggle" + (commandsOpen ? " active" : "")}
          onClick={() => setCommandsOpen(!commandsOpen)}
          title={t.repo.commandsHint}
        >
          {t.repo.commands}
        </button>
        <button
          className={"syncbtn searchbtn" + (searchOpen ? " active" : "")}
          disabled={rebasing !== null}
          onClick={() => (searchOpen ? closeSearch() : openSearch())}
          title={rebasing ? t.repo.searchRebasing : t.repo.searchHint(isMac ? "Cmd" : "Ctrl")}
        >
          {t.repo.search}
        </button>
      </header>
      <div className="body">
        <div className="workarea">
          {/* Sidebar and graph stay mounted under the rebase screen, so they come back as they were. */}
          <div className={"workarea-content" + (rebasing ? " covered" : "")} inert={rebasing !== null}>
            <Sidebar
              path={path}
              tab={tab}
              onTabChange={changeTab}
              openFile={viewedFile}
              onOpenFile={viewFile}
              onNewFile={setNewFileIn}
              onDeleteFile={removeFile}
              onFileHistory={(file) => {
                setHistory({ file, from: null, entry: null });
              }}
              refreshKey={graphKey}
              onChanged={reload}
              onCheckout={checkoutRef}
              switchingTo={switchingTo}
              fetchError={fetchError}
              selectedId={selectedCommit?.id ?? null}
              onSelectCommit={selectCommit}
              onStashPopped={(id) => {
                if (selectedCommit?.id === id) closeCommit(); // its detail view has nothing left to show
                reload();
              }}
              onFastForward={fastForwardTo}
              onMerge={mergeInto}
              onRebaseOnto={rebaseOntoBranch}
              onDeleteTag={deleteTagByName}
              onOpenWorktree={onOpenRepo}
              onWorktreeRemoved={onCloseRepo}
              onStashApplied={reload}
              onAllStashesDropped={(ids) => {
                if (selectedCommit && ids.includes(selectedCommit.id)) closeCommit();
                reload();
              }}
              onStashDropped={(id) => {
                if (selectedCommit?.id === id) closeCommit();
                reload();
              }}
            />
            <div className="center">
              <BusyBar path={path} panel="graph" />
              {/* Everything of the other tabs stays mounted (just hidden) while the Files tab shows a file. */}
              <div className={"center-pane" + (filesMode ? " hidden" : "")}>
              {/* The graph stays mounted (just hidden) while a file is open, so its scroll position survives. */}
              <div className={"center-pane" + (openFile || compareFile || openWorkingFile || resolving || history ? " hidden" : "")}>
                <Graph
                  path={path}
                  refreshKey={graphKey}
                  selectedId={selectedCommit?.id ?? null}
                  keyboard={!rebasing && !filesMode && !openFile && !compareFile && !openWorkingFile && !resolving && !renaming && !history}
                  onSelectCommit={selectCommit}
                  onSelectWip={() => {
                    closeCommit(); // back to the working-directory changes in the right panel
                    closeCompare();
                    setRenaming(null);
                    setRebasing(null);
                  }}
                  onRenameCommit={(c) => {
                    setRebasing(null);
                    closeCompare();
                    setRenaming(c);
                  }}
                  onInteractiveRebase={startRebase}
                  onDropCommit={dropCommit}
                  onResetCommit={resetCommit}
                  onFastForward={(c) => fastForwardTo(c.id)}
                  onCheckoutCommit={checkoutAt}
                  onCherryPick={(c) => pickOrRevert(c, "pick")}
                  onRevert={(c) => pickOrRevert(c, "revert")}
                  detached={repo.detached}
                  onStashAction={stashAction}
                  onCheckout={checkoutRef}
                  onMerge={mergeInto}
                  onRebaseOnto={rebaseOntoBranch}
                  onDeleteBranch={deleteBranchRef}
                  onAddTag={setTagging}
                  onNewBranch={setBranching}
                  onSavePatch={savePatchOf}
                  onCompare={compareWithLocal}
                  onSquashIntoParent={squashCommit}
                  onEditCommit={editAt}
                  branch={repo.detached ? null : repo.head}
                  rebaseBusy={rebaseStopped}
                  onDeleteTag={deleteTagByName}
                  hasChanges={changeCount > 0}
                  searchOpen={searchOpen && !rebasing}
                  searchFocus={searchFocus}
                  revealRequest={revealRequest}
                  onCloseSearch={closeSearch}
                />
              </div>
              {openFile && selectedCommit && !rebasing && (
                <FileDiff
                  path={path}
                  source={{ kind: "commit", id: selectedCommit.id, shortId: selectedCommit.shortId }}
                  file={openFile}
                  onClose={() => setOpenFile(null)}
                />
              )}
              {compareFile && comparing && !openFile && !rebasing && (
                <FileDiff
                  path={path}
                  source={{ kind: "compare", id: comparing.id, shortId: comparing.shortId }}
                  file={compareFile}
                  refreshKey={graphKey}
                  onClose={() => setCompareFile(null)}
                />
              )}
              {resolving && !openFile && !rebasing && (
                <ConflictView
                  path={path}
                  file={resolving}
                  refreshKey={graphKey}
                  onClose={() => setResolving(null)}
                  onResolved={() => {
                    setResolving(null);
                    reload(); // the file leaves the conflict list; the merge may be ready to commit
                  }}
                />
              )}
              {openWorkingFile && !openFile && (
                <FileDiff
                  path={path}
                  source={{ kind: openWorkingFile.staged ? "staged" : "unstaged" }}
                  file={{ path: openWorkingFile.path, status: openWorkingFile.status }}
                  refreshKey={graphKey}
                  onChanged={reload} // a staged or discarded hunk changes the staging lists and the graph
                  onClose={() => setOpenWorkingFile(null)}
                />
              )}
              </div>
              {/* Always mounted, so edits in progress survive a visit to another tab. */}
              <div className={"center-pane" + (!filesMode || history ? " hidden" : "")}>
                <FileViewer
                  path={path}
                  file={viewedFile}
                  refreshKey={graphKey}
                  onDirtyChange={setViewerDirty}
                  onSaved={reload}
                  onDelete={removeFile}
                  onSendToTerminal={sendToTerminal}
                  onShowCommit={showCommit}
                />
              </div>
              {history && !rebasing && (
                <div className={"center-pane" + (history.entry ? " hidden" : "")}>
                  <FileHistory
                    path={path}
                    file={history.file}
                    from={history.from}
                    refreshKey={graphKey}
                    active={history.entry === null && !openFile && !openWorkingFile && !resolving}
                    openId={history.entry?.id ?? null}
                    onOpen={(entry) => setHistory({ ...history, entry })}
                    onClose={() => setHistory(null)}
                    backLabel={filesMode ? t.fileHistory.backToFiles : undefined}
                    backHint={filesMode ? t.fileHistory.backToFilesHint : undefined}
                  />
                </div>
              )}
              {history?.entry && !rebasing && (
                <FileDiff
                  path={path}
                  source={{ kind: "commit", id: history.entry.id, shortId: history.entry.shortId }}
                  file={{ path: history.entry.path, oldPath: history.entry.oldPath, status: history.entry.status }}
                  backLabel={t.fileHistory.backToList}
                  backHint={t.fileHistory.backToListHint}
                  onClose={() => setHistory({ ...history, entry: null })}
                />
              )}
            </div>
          </div>
          {rebasing && (
            <InteractiveRebase
              path={path}
              base={rebasing}
              selectedId={selectedCommit?.id ?? null}
              diffOpen={openFile !== null}
              onSelectCommit={selectCommit}
              onCancel={cancelRebase}
              onApplied={() => {
                setRebasing(null);
                closeCommit(); // the reworded commits (and the ones after them) have new ids
                reload();
              }}
            />
          )}
          {/* A file of the selected commit opens over the rebase screen; Back returns to the list. */}
          {rebasing && openFile && selectedCommit && (
            <div className="rebase-diff">
              <FileDiff
                path={path}
                source={{ kind: "commit", id: selectedCommit.id, shortId: selectedCommit.shortId }}
                file={openFile}
                onClose={() => setOpenFile(null)}
              />
            </div>
          )}
        </div>
        {/* Stays mounted while hidden, so a half-typed commit message survives a visit to the Files tab. */}
        <ResizablePanel edge="left" storageKey="changesWidth" defaultWidth={340} min={260} hidden={filesMode}>
          <BusyBar path={path} panel="right" />
          {renaming && (
            <RenameCommit
              path={path}
              commit={renaming}
              onClose={() => setRenaming(null)}
              onRenamed={() => {
                setRenaming(null);
                closeCommit(); // renaming gives the commit (and its successors) new ids
                reload();
              }}
            />
          )}
          {!renaming && comparing && (
            <CompareDetail
              path={path}
              commit={comparing}
              refreshKey={graphKey}
              selectedPath={compareFile?.path ?? null}
              onSelectFile={setCompareFile}
              onClose={closeCompare}
            />
          )}
          {!renaming && !comparing && selectedCommit && (
            <CommitDetail
              path={path}
              commit={selectedCommit}
              refreshKey={graphKey}
              selectedPath={openFile?.path ?? null}
              onSelectFile={setOpenFile}
              onFileHistory={
                rebasing
                  ? undefined
                  : (file) => {
                      setOpenFile(null);
                      setOpenWorkingFile(null);
                      setHistory({ file: file.path, from: selectedCommit, entry: null });
                    }
              }
              onStashPopped={() => {
                closeCommit(); // the stash is gone; the right panel shows the restored changes
                reload();
              }}
              onClose={closeCommit}
            />
          )}
          <Changes
            path={path}
            refreshKey={graphKey}
            hidden={renaming !== null || selectedCommit !== null || comparing !== null}
            selected={openWorkingFile ? { path: openWorkingFile.path, staged: openWorkingFile.staged } : resolving ? { path: resolving, staged: false } : null}
            // A diff would open underneath the rebase screen.
            onSelectFile={(f) => {
              if (rebasing) return;
              setHistory(null); // the file diff takes over the centre
              if (f.status === "conflicted") {
                setOpenWorkingFile(null);
                setResolving(f.path);
              } else {
                setResolving(null);
                setOpenWorkingFile(f);
              }
            }}
            onFileHistory={(file) => {
              if (rebasing) return;
              setOpenFile(null);
              setOpenWorkingFile(null);
              setResolving(null);
              setHistory({ file, from: null, entry: null });
            }}
            onCommitted={() => {
              setOpenWorkingFile(null); // what was committed no longer has a working diff
              setResolving(null);
              reload();
            }}
          />
        </ResizablePanel>
      </div>
      {stashOpen && (
        <StashDialog
          path={path}
          fileCount={changeCount}
          initialMessage={draftMessage}
          onClose={() => setStashOpen(false)}
          onStashed={() => {
            setStashOpen(false);
            setOpenWorkingFile(null); // what was stashed no longer has a working diff
            reload();
          }}
        />
      )}
      {newFileIn !== null && (
        <NewFileDialog
          path={path}
          folder={newFileIn}
          onClose={() => setNewFileIn(null)}
          onCreated={(file) => {
            setNewFileIn(null);
            viewFile(file); // an unsaved edit in the viewer gets the same question as any other switch
            reload();
          }}
        />
      )}
      {tagging && (
        <TagDialog
          path={path}
          commit={tagging}
          onClose={() => setTagging(null)}
          onTagged={() => {
            setTagging(null);
            reload();
          }}
        />
      )}
      {branching && (
        <NewBranchDialog
          path={path}
          commit={branching}
          onClose={() => setBranching(null)}
          onCreated={() => {
            setBranching(null);
            setOpenWorkingFile(null); // the files may have changed under an open working-tree diff
            reload();
          }}
        />
      )}
      {commandsOpen && <GitLogPanel onClose={() => setCommandsOpen(false)} />}
      {terminalLoaded && (
        <Suspense fallback={null}>
          <TerminalPanel
            path={path}
            open={terminalOpen}
            onClose={() => setTerminalOpen(false)}
            paste={terminalPaste}
            refsKey={graphKey}
          />
        </Suspense>
      )}
    </div>
  );
}
