//! "Edit" a commit: an interactive rebase (system git) that stops there so the user can change files and amend, then
//! continue or abort. Unlike the other rewrites this one leaves a rebase in progress on purpose.

use git2::{Repository, RepositoryState};
use serde::Serialize;

use super::rebase::rebase_plan;
use super::{blocking, err};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RebaseState {
    /// Files that still have conflicts.
    pub conflicts: usize,
    /// The step the rebase is at and the number of steps (0 when git's files don't say).
    pub step: usize,
    pub total: usize,
}

fn in_rebase(repo: &Repository) -> bool {
    matches!(repo.state(), RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge)
}

fn rebase_state(repo: &Repository) -> Result<Option<RebaseState>, String> {
    if !in_rebase(repo) {
        return Ok(None);
    }
    let conflicts = repo.index().map_err(err)?.conflicts().map_err(err)?.count();
    let read = |name: &str| {
        let dir = if repo.path().join("rebase-merge").is_dir() { "rebase-merge" } else { "rebase-apply" };
        let file = if name == "step" {
            if dir == "rebase-merge" {
                "msgnum"
            } else {
                "next"
            }
        } else {
            "end"
        };
        std::fs::read_to_string(repo.path().join(dir).join(file)).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0)
    };
    Ok(Some(RebaseState { conflicts, step: read("step"), total: read("total") }))
}

/// Starts `git rebase -i <parent>` with a todo that picks every commit up to HEAD and marks `id` as `edit`, so git stops
/// right after applying it. The todo is written by us (and copied over git's by the sequence editor), which keeps the
/// rewrite independent of the user's editor and `rebase.*` settings.
fn edit_commit(path: &str, id: &str) -> Result<(), String> {
    let repo = Repository::discover(path).map_err(err)?;
    if repo.state() != RepositoryState::Clean {
        return Err("Finish the merge, rebase or other operation in progress first".into());
    }
    if repo.head().map(|h| !h.is_branch()).unwrap_or(true) {
        return Err("HEAD is detached. Check out a branch to edit one of its commits.".into());
    }
    if !crate::changes::status_of(&repo)?.is_empty() {
        return Err("The working directory has uncommitted changes. Commit or stash them first.".into());
    }
    let oid = git2::Oid::from_str(id).map_err(|_| format!("\"{id}\" is not a commit id"))?;
    if id.len() < 40 {
        return Err("Pick the commit from the graph: an abbreviated id can't be edited".into());
    }
    let commit = repo.find_commit(oid).map_err(err)?;
    if commit.parent_count() != 1 {
        return Err(if commit.parent_count() == 0 {
            "The first commit of the repository can't be edited this way".to_string()
        } else {
            "A merge commit can't be edited this way".to_string()
        });
    }
    let parent = commit.parent_id(0).map_err(err)?.to_string();
    let plan = rebase_plan(&repo, &parent)?;
    if let Some(merge) = plan.commits.iter().find(|c| c.is_merge) {
        return Err(format!("{} is a merge commit after it; a rebase would flatten it", merge.short_id));
    }
    // Match on the canonical id: `id` may be an abbreviation that Oid::from_str happily resolved above.
    let oid_at = oid.to_string();
    let todo: String = plan
        .commits
        .iter()
        .rev()
        .map(|c| format!("{} {}\n", if c.id == oid_at { "edit" } else { "pick" }, c.id))
        .collect();
    let file = std::env::temp_dir().join(format!(
        "gc-rebase-todo-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
    ));
    std::fs::write(&file, todo).map_err(|e| format!("Could not write the rebase todo: {e}"))?;
    // git runs the sequence editor through a shell: forward slashes and single quotes work on every platform.
    let quoted = file.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
    let editor = format!("sequence.editor=cp '{quoted}'");
    let result = crate::toolbar::sync::run_git(path, &["-c", &editor, "rebase", "-i", &parent]);
    let _ = std::fs::remove_file(&file);
    result.map(|_| ()).map_err(|original| {
        crate::toolbar::sync::cancel_unfinished(
            path,
            "Edit the commit in the terminal with \"git rebase -i\".",
            original,
        )
    })
}

fn continue_rebase(path: &str) -> Result<(), String> {
    let repo = Repository::discover(path).map_err(err)?;
    let state = rebase_state(&repo)?.ok_or("There is no rebase in progress")?;
    if state.conflicts > 0 {
        return Err("Resolve the conflicts and stage the files first".into());
    }
    // `core.editor=true`: a continue that wants a message keeps the one git prepared instead of waiting for an editor.
    crate::toolbar::sync::run_git(path, &["-c", "core.editor=true", "rebase", "--continue"]).map(|_| ())
}

fn abort_rebase(path: &str) -> Result<(), String> {
    let repo = Repository::discover(path).map_err(err)?;
    if !in_rebase(&repo) {
        return Err("There is no rebase in progress".into());
    }
    crate::toolbar::sync::run_git(path, &["rebase", "--abort"]).map(|_| ())
}

/// Rebases so that git stops at commit `id` for editing; the rebase stays in progress until continued or aborted.
#[tauri::command]
pub async fn edit_commit_cmd(path: String, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || edit_commit(&path, &id)).await.map_err(|e| e.to_string())?
}

/// The rebase in progress, if any.
#[tauri::command]
pub async fn get_rebase_state(path: String) -> Result<Option<RebaseState>, String> {
    blocking(path, rebase_state).await
}

#[tauri::command]
pub async fn rebase_continue_cmd(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || continue_rebase(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rebase_abort_cmd(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || abort_rebase(&path)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::test_support::{commit_file, log, new_repo};

    fn git(dir: &std::path::Path, args: &[&str]) {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn edit_stops_at_the_commit_and_continues() {
        let (dir, repo) = new_repo("edit-stop");
        commit_file(&repo, &dir, "a.txt", "1", "a");
        let b = commit_file(&repo, &dir, "a.txt", "2", "b");
        commit_file(&repo, &dir, "b.txt", "x", "c");
        commit_file(&repo, &dir, "d.txt", "y", "d");
        let path = dir.to_str().unwrap();
        git(&dir, &["config", "user.name", "Editor"]);
        git(&dir, &["config", "user.email", "e@example.com"]);
        let id = b.to_string();

        // An abbreviated id is refused before it can build an all-pick todo.
        assert!(edit_commit(path, &id[..7]).unwrap_err().contains("abbreviated"));
        let tip = repo.head().unwrap().target().unwrap();
        edit_commit(path, &id).unwrap();
        assert_eq!(rebase_state(&Repository::open(&dir).unwrap()).unwrap().unwrap().conflicts, 0);
        abort_rebase(path).unwrap();
        assert!(rebase_state(&Repository::open(&dir).unwrap()).unwrap().is_none());
        assert_eq!(Repository::open(&dir).unwrap().head().unwrap().target().unwrap(), tip);

        edit_commit(path, &id).unwrap();
        let repo = Repository::open(&dir).unwrap();
        let state = rebase_state(&repo).unwrap().unwrap();
        assert!(state.total >= 3, "{state:?}");
        // HEAD is the edited commit; amend it, then let the rest replay.
        assert_eq!(repo.head().unwrap().peel_to_commit().unwrap().summary(), Ok(Some("b")));
        std::fs::write(dir.join("extra.txt"), "added while stopped").unwrap();
        git(&dir, &["add", "extra.txt"]);
        git(&dir, &["commit", "--amend", "--no-edit", "-q"]);
        continue_rebase(path).unwrap();

        let repo = Repository::open(&dir).unwrap();
        assert!(rebase_state(&repo).unwrap().is_none());
        assert_eq!(log(&repo), ["d", "c", "b", "a"]);
        let tree = repo.head().unwrap().peel_to_commit().unwrap().tree().unwrap();
        assert!(tree.get_name("extra.txt").is_some(), "the amended file reaches the tip");
        assert!(continue_rebase(path).unwrap_err().contains("no rebase"));
        assert!(abort_rebase(path).unwrap_err().contains("no rebase"));

        // Refusals: the first commit, and a dirty working directory.
        let first = repo.revwalk().map(|mut w| {
            w.push_head().unwrap();
            w.last().unwrap().unwrap().to_string()
        });
        assert!(edit_commit(path, &first.unwrap()).unwrap_err().contains("first commit"));
        std::fs::write(dir.join("a.txt"), "dirty").unwrap();
        assert!(edit_commit(path, &id).unwrap_err().contains("uncommitted"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
