# Commit graph

## Commit graph
- All local branches, remote branches and tags, plus a detached HEAD, newest first.
  Stash and notes refs are left out.
- Coloured lane layout computed in Rust: branches, merges and joins are drawn as curved
  lines per row.
- Ref chips on each commit (current branch highlighted; branches, remotes and tags
  styled separately).
- The commit you are on (HEAD) stands out: a ring around its node, an accent bar and a faint tint on its row, and a bold message. The chip of the checked-out
  branch is filled with a halo. Commits that are not part of the checked-out branch's history (other branches' own commits) are shown faded, so the
  current branch's history is easy to follow.
- Columns for graph, message, author, date and short hash, under a header row. Drag the edge between two headers to resize a column (double-click the edge
  to reset it); the message column takes the remaining width and the graph column clips its lanes when narrowed. Right-click the header to show or hide the
  graph, author, date and SHA columns, or to reset them all. Both are remembered.
- Virtualised rendering, with history loaded in pages of 1000 as you scroll.
- While there are uncommitted changes, a dashed "N file changes in working directory" row sits on top
  of the graph, joined to the commit you are on. Clicking it shows those changes (the staging panel) in
  the right panel; it is highlighted whenever no commit is selected. The row updates when you come back
  to the window after editing files elsewhere.
- Click a row to select it.

## Search
- **Search** at the right end of the title bar, or `Ctrl` + `F` (`Cmd` + `F` on macOS), opens a find bar above the graph. It searches the full
  commit messages (subject and body, ignoring case), tag names (a part of the name is enough) and commit ids: 4 or more hex digits also match the start of a SHA. All commits in the graph
  are searched, not only the ones loaded so far.
- Matching rows are highlighted, and the bar shows how many there are (and which one is selected). **Enter** / **▼** selects the next match,
  **Shift** + **Enter** / **▲** the previous one, wrapping around; the graph loads far enough down and centres the commit, and its details open on
  the right. At most 1000 matches are listed ("1000+").
- The search follows the repository: new commits are searched as they appear. **Esc** or **✕** closes it. Opening it closes a diff or file history
  that covers the graph; it is not available during an interactive rebase. The shortcut works from text fields too, but not in the terminal, where
  `Ctrl` + `F` belongs to the shell.

## Commit graph context menu
- A commit that is the tip of a branch, local or remote, has **Check out `<branch>`** at the top of its right-click menu (a **Check out** group listing the
  branches when several end at the same commit). **Double-clicking** the commit does the same: it switches to the local branch, or, when only remote branches
  end there, to the remote branch (a local branch that tracks it is created, like checking it out from the sidebar). With several remote branches and no local one,
  double-click does nothing and the menu lets you choose. The checked-out branch is not offered. A checkout never overwrites uncommitted changes; if they are in the way
  you get an error and nothing changes. **Undo** switches back. While a branch switch runs (from the graph or the sidebar) the whole left panel is locked and shows a loading state, and a failure is shown in a dialog.
- The commit menu, top to bottom (below the branch items): **New Branch…** (a name dialog; the branch starts at this commit and is checked out, safely: uncommitted
  changes the checkout would overwrite stop it and leave no branch behind; Undo switches back), **New Tag…**, **Interactive Rebase** (a group, see
  [Interactive rebase](interactive-rebase.md)), **Reset '<branch>' to Here…** (soft / mixed / hard), **Fast-forward**, then **Checkout this commit** (detaches HEAD there; safe,
  uncommitted changes in the way stop it), **Cherry pick this commit** and **Revert commit** (each asks first, then adds a new commit on the checked-out branch;
  merge commits use their first parent; a conflict cancels it and names the files; both need a checked-out branch; Undo takes them back), **Save as Patch…**
  (the native save dialog picks the file, suggested name `<short id>.patch`; it is a `git format-patch` file that `git am` and `git apply` read; merge commits
  have no patch of their own), **Compare to Local Changes**, **Copy Commit SHA** and **Copy Commit Info** (id, author, date and subject).
- **Compare to Local Changes** fills the right panel with the files that differ between the commit and your working directory (committed, staged, unstaged and
  untracked changes alike). The commit is the old side, so a file that was added after it shows as new. A click opens the file's diff in the centre (read only,
  no stage or discard buttons); both refresh when the window regains focus. The × (or selecting another commit) returns to the usual panels. Stashes can't be compared.
- Shortcuts on the selected commit (the checked-out commit for a new branch when none is selected), shown in the menu: `Ctrl`/`Cmd` + `Shift` + `B` new branch, `Shift` + `G`
  new tag, `C` copy the SHA (not while text is selected), `Shift` + `C` copy the commit info. They are ignored in text fields, the terminal, menus and dialogs.
- Right-click a commit that is the tip of another branch (local or remote): **Merge <branch> into the current branch** and **Rebase the current
  branch onto <branch>** (same confirmations and conflict handling as in the sidebar; a submenu when several branches sit on the commit).
- **Tags**: tags are shown as yellow labels on their commit (the left panel's Tags tab lists them all) and are found by the search. Right-click a commit > **New Tag…** asks for a name
  and an optional message: without a message the tag is lightweight, with one it is annotated and records you as the tagger. An existing name is refused, not moved.
  A commit that carries tags has **Delete tag `<name>`** (a **Delete tag** submenu when several), which asks first. Tags are local: nothing is pushed and a deleted
  tag stays on any server it was pushed to. Add/delete tag are not in the Undo history.
- Right-click a commit that carries a branch label: **Delete branch `<name>`** (local) or **Delete remote branch `<name>`** (removed on the server) is the very first item
  (a **Delete branch** submenu when several branches sit on the commit). It asks first, with the same warnings as in the left panel, and is greyed out for the
  checked-out branch; a remote branch that is the checked-out branch's upstream is refused. A local delete can be undone, a remote one cannot.
- Right-click a commit that carries a branch label (local or remote, the checked-out branch too): **Copy branch name** comes next (a submenu when several
  branches sit on the commit).
- Right-click a branch in the sidebar (local or remote): **Copy branch name** puts the name (`feature/x`, `origin/feature/x`) on the clipboard.
- Right-click a commit: **Interactive Rebase > Reword…** opens an editor in the right panel with the full
  message and **Update** / **Cancel** buttons (Esc cancels, Ctrl+Enter updates). Only
  commits on the current branch can be reworded.
- Update rewrites the commit's message and rebuilds every later commit on the branch on top
  of it (same files, authors and dates, new ids), then moves the branch. Files and the index
  are untouched, so there can be no conflicts. Other branches keep their old history. The
  panel warns when later commits are rewritten and when the commit is already pushed (a
  force push is then needed).

Back to the [feature index](../../FEATURES.md).
