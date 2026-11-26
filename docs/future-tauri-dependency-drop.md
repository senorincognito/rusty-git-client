# Future Evaluation: Dropping Tauri for a Native Windows UI

Architectural and effort analysis (as of `v0.4.0`) for replacing the Tauri/WebView2 frontend on Windows with a full native Windows UI while keeping the Rust backend (and optionally leaving macOS on Tauri or migrating later).

---

## 1. Current UI Snapshot (`v0.4.0`)

Despite zero heavy UI framework dependencies (no component library, state manager, or router—just React 19, SCSS, and `@xterm/xterm`), the frontend is a feature-dense, custom-crafted desktop IDE interface (~14.7k lines of frontend code paired with ~11.1k lines of Rust):

| Layer | Files | Lines | Role |
| --- | ---: | ---: | --- |
| **UI Components & Hooks** (`src/features`, `src/components`, `src/hooks`) | 62 | ~9,665 | Screens, virtualized views, menus, keyboard handling |
| **Stylesheets** (`src/**/*.scss`) | 41 | ~3,096 | Custom dark theme, flex/splitter layouts, animations |
| **UI Strings** (`src/i18n/en.ts`, `src/i18n/fill.tsx`) | 3 | ~1,052 | Every label, tooltip, pluralized prompt, and disabled reason |
| **Typed IPC Wrappers** (`src/api/*`) | 20 | ~903 | Wraps **117 Tauri commands** + **4 event streams**, plus status coalescing & busy tracking |
| **Rust Backend** (`src-tauri/src/*`) | 41 | ~11,092 | `git2`, system `git`, `portable-pty`, `.git` file watcher, undo journal |

### Key UI Characteristics
1. **Multi-pane IDE Shell (`App.tsx`, `RepoView.tsx`)**
   - Browser-style repository tabs (`TabBar.tsx`) + `Welcome.tsx` start screen. Only the active tab's `RepoView` stays mounted so background tabs do not run `.git` watchers, auto-fetch timers, or conflicting global shortcuts.
   - Custom horizontal and proportional vertical splitters (`ResizablePanel.tsx`, `Splitter.tsx`, `Section.tsx`) keeping collapsible section headers pinned while inner lists scroll.
   - 4-tab `Sidebar.tsx` (*Branches/Remotes/Worktrees*, *Stashes*, *Tags*, *Files*) with `/` folder tree builders (`branchTree.tsx`), shared multi-word filtering, and background agent status indicators.
2. **Custom Context Menus & Coordinated Keyboard Routing**
   - Almost all Git operations live in nested, hover-intent right-click menus (`ContextMenu.tsx`) where disabled items carry dynamic *why-disabled* tooltips.
   - ~20 global and panel-scoped keyboard shortcuts (`Esc` priority chains, `Ctrl+F`, `Ctrl+Z/Y`, virtualized list arrow navigation, `Ctrl+Up/Down` interactive rebase reordering) coordinated so modals, menus, text fields, and the terminal do not collide.
3. **Four Custom-Rendered "Heavy" Views**
   - **Commit Lane Graph (`Graph.tsx`, ~853 lines)**: Fixed-height (`28px`) virtualized list paging 1,000 commits at a time, rendering per-row SVG cubic Bézier curves, dashed edges, WIP/stash/HEAD rings, ref chips, resizable/hideable columns, and search-hit jump-scrolling. *(All topological sorting and lane/color coordinates are already computed in Rust in `src-tauri/src/graph/mod.rs`.)*
   - **3-Mode Diff Viewer (`FileDiff.tsx`, ~642 lines)**: Fixed-height (`20px`) virtualized viewer supporting `full`, `hunks`, and side-by-side `split` modes, custom scrollbar overview marks, hunk-to-hunk jumping, and **cross-row DOM `Selection`/`Range` inspection** to stage or discard arbitrary selected lines.
   - **Embedded Terminal + Git Autocomplete (`TerminalPanel.tsx`, ~414 lines)**: `@xterm/xterm` attached to backend ConPTY sessions (`src-tauri/src/terminal/mod.rs`) with 256 KB buffer replay across tab switches, alternate-screen detection, and a shadow prompt tracker (`completion.ts`) anchoring a branch/tag autocomplete popup to exact cursor cell `(col, row)` pixel coordinates.
   - **Specialized Editors**: `InteractiveRebase.tsx` (~498 lines; live squash/drop dependency validation & commit reordering), `ConflictView.tsx` (~270 lines; 2-column ours/theirs picker + live editable result), and `FileViewer.tsx` (~381 lines; line-range gutter selection + inline floating `git blame` pill positioned at end-of-line).

---

## 2. Rust Backend Readiness

Extracting a shared `git-core` workspace crate (used by both `src-tauri` and a native Windows frontend) is **~3–5 days of refactoring** because `src-tauri/src/` already separates pure Rust domain functions from thin `#[tauri::command]` + `spawn_blocking` wrappers at the bottom of each module:

- **Domain logic (~95% of Rust code)**: Reusable as-is (`git2`, system `git`, `portable-pty`, `notify-debouncer-mini`, `sysinfo`, and the undo journal in `undo/mod.rs`).
- **Four Tauri seams to abstract**:
  1. **Backend -> UI events (`app.emit`)**: Only 4 event channels exist: `repo-changed` (`repo/watch.rs`), `credentials-request` (`auth/mod.rs`), `git-log` (`gitlog/mod.rs`), and `term-data` / `term-exit` (`terminal/mod.rs`, which already abstracts `impl Fn(TermEvent) + Send + 'static`). Replace `AppHandle` with an `EventSink` trait.
  2. **Managed state (`State<RepoWatcher>`, `State<Terminal>`)**: Move onto a shared `Arc<AppContext>` struct.
  3. **App data directory (`app.path().app_data_dir()`)** in `repo/mod.rs` and `repo/folders.rs`: Pass `PathBuf` (`%APPDATA%\net.senorincognito.gitclient`) at startup.
  4. **Dialogs, opener & `--askpass` CLI entry**: Keep the `--askpass` check (`lib.rs`) in `main.rs`, and replace `tauri-plugin-dialog` / `tauri-plugin-opener` with Win32 `IFileDialog` / `MessageBox` / `ShellExecuteW` (or `rfd` + `open` crates).
- **Frontend-owned plumbing to move to Rust**: Settings and panel dimensions currently stored in WebView `localStorage` (`usePersistentState.ts`, `useSetting.ts`), `getStatus` request coalescing (`api/changes.ts`), and in-flight command tracking for `BusyBar` (`api/invoke.ts`).

---

## 3. Native Windows UI Stack Options

### Path A: Pure Rust GPU-Rendered UI (`gpui` or `iced`)
- **Architecture**: Single pure-Rust `.exe` rendering via DirectX / DirectWrite, calling `git-core` structs directly in-process with **zero FFI or JSON serialization**.
- **Strengths**: Matches a dense, custom dark developer tool aesthetic naturally; `alacritty_terminal` integrates natively in Rust (`gpui` already has mature terminal, split-pane, virtual-list, and DirectWrite primitives); also compiles on macOS if we ever want to drop Tauri completely and eliminate maintaining two UIs.
- **Tradeoffs**: Custom widget styling in Rust instead of stock Win11 controls; accessibility/IME polish depends on toolkit `accesskit` maturity.

### Path B: WinUI 3 / Windows App SDK (C#/.NET Native AOT or C++/WinRT + Rust FFI)
- **Architecture**: OS-native Windows 11 controls (`TabView`, `TreeView`, `MenuFlyout` with submenus, Mica/Fluent chrome) calling `git-core.dll` over C-ABI.
- **Strengths**: Instant native menus, dialogs, text inputs, tree views, and accessibility.
- **Hidden friction**:
  1. **FFI surface**: Requires generated bindings (`uniffi` or `csbindgen`) and async marshaling across **117 commands, ~60 DTO structs/enums, and 4 callback streams**.
  2. **Custom rendering still required**: Commit lanes still need `Win2D` (`CanvasControl`); side-by-side virtualized diffs with cross-row text selection and scrollbar minimaps fight stock `ListView`; and WinUI has no built-in terminal control (requires embedding `Microsoft.Terminal.Control` from Windows Terminal or rendering `alacritty_terminal` via `Win2D`).

---

## 4. Effort Breakdown (1:1 Parity with `v0.4.0`)

Estimates assume a single experienced engineer (AI-assisted coding can compress mechanical UI/FFI porting by ~30–40%, though custom hit-testing and terminal edge cases still require hands-on debugging):

| Subsystem | Key Complexity / Gotchas | Path A: Rust Native (`gpui` / `iced`) | Path B: WinUI 3 (C# + FFI) |
| --- | --- | ---: | ---: |
| **1. Backend Split & Plumbing** | Extract `git-core` crate, `EventSink` trait, JSON settings store, `getStatus` coalescing, `BusyBar` tracker (+ `uniffi`/`csbindgen` FFI for Path B) | **0.5 – 1 wk** | **1.5 – 2 wks** |
| **2. App Shell, Tabs, Layout & Menus** | Repo tabs, Welcome screen, persistent 2-axis splitters, lock overlays, nested context menus w/ disabled tooltips, native dialogs, shortcut routing | **1.5 – 2 wks** | **1 – 1.5 wks** |
| **3. Sidebar, Toolbar & Dialogs** | 4-tab sidebar, `/` folder trees, live filter, Branches/Remotes/Stashes/Tags/Worktrees + agent dots, SyncBar split-buttons, Undo/Redo, Auth, Settings, GitLog | **2 – 3 wks** | **2 – 2.5 wks** |
| **4. Commit Graph + Search** | Virtualized 28px rows, Direct2D/Win2D Bézier lanes & node rings from Rust `GraphRow` data, resizable columns, infinite paging, search reveal, 20-action menu | **1.5 – 2 wks** | **1.5 – 2.5 wks** |
| **5. Diff Viewer & Conflict View** | 3 modes (`full`/`hunks`/`split`), virtualized rows, scrollbar change minimap, hunk jump, **multi-line text selection -> `LineRef` staging**, 2-pane conflict resolver | **2 – 3 wks** | **2.5 – 3.5 wks** |
| **6. Changes, History, Rebase & File Viewer** | Split staged/unstaged lists, amend/merge/stopped-rebase banners, `CommitDetail`, `CompareDetail`, `FileHistory`, `InteractiveRebase` validation, `FileViewer` + blame pill | **2 – 2.5 wks** | **2 – 2.5 wks** |
| **7. Embedded Terminal + Ref Autocomplete** | **Largest single risk.** Replacing `@xterm/xterm`: VT/ANSI state machine, 256 KB replay, selection/copy, resize, and cursor-cell-anchored Git ref popup | **1.5 – 2.5 wks** | **2 – 3.5 wks** |
| **Total Initial Port** | **Full Windows parity** | **~11 – 16 dev-weeks** *(~3–4 months)* | **~12.5 – 18 dev-weeks** *(~3–4.5 months)* |

---

## 5. Key Risks & Decision Criteria

1. **`xterm.js` and DOM text selection account for ~35–40% of the hidden effort**: Replacing `@xterm/xterm` (including ConPTY quirks, full-screen TUI CLI agents, and cursor-anchored autocomplete) and replicating multi-line text selection inside a virtualized side-by-side diff (`FileDiff.tsx`) are by far the hardest UI pieces to rebuild natively.
2. **Dual-UI maintenance tax**: Keeping macOS on Tauri/React while maintaining a separate Windows UI adds **~40–80% overhead** to every future UI feature. Choosing a cross-platform native Rust UI (`gpui` / `iced`) keeps the door open to eventually dropping Tauri on macOS too and returning to a single codebase.
3. **Clarify the trigger before starting**:
   - If the goal is **eliminating WebView2 RAM (~100–200 MB), instant cold start, and zero FFI**, **Path A (`gpui` / `iced`)** is the strongest technical fit.
   - If the goal is **minor Windows 11 polish** (Mica backdrop, custom titlebar, native menus), Tauri 2 plugins/APIs can achieve that in days without rewriting 14.7k lines of frontend code.
