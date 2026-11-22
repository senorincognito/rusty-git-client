//! "Compare to local changes": a commit against the working directory (committed, staged and unstaged work, plus
//! untracked files), with the commit as the old side, so additions are what the working directory has on top of it.

use git2::{Delta, DiffFindOptions, Oid, Repository};
use serde::Serialize;

use super::{diff_options, err, render_diff, CommitFile, FileDiff, MAX_FILES};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CompareDetail {
    pub short_id: String,
    pub summary: String,
    pub files: Vec<CommitFile>,
    pub total_files: usize,
    /// The file list was cut off (very large difference).
    pub truncated: bool,
}

fn commit_of<'r>(repo: &'r Repository, id: &str) -> Result<git2::Commit<'r>, String> {
    let oid = Oid::from_str(id).map_err(|_| format!("\"{id}\" is not a commit id"))?;
    if crate::sidebar::stash::stash_index_of(repo, oid).is_some() {
        return Err("A stash can't be compared to the working directory".into());
    }
    repo.find_commit(oid).map_err(err)
}

fn compare_detail(repo: &Repository, id: &str) -> Result<CompareDetail, String> {
    let commit = commit_of(repo, id)?;
    let tree = commit.tree().map_err(err)?;
    let mut opts = git2::DiffOptions::new();
    opts.include_typechange(true).include_untracked(true).recurse_untracked_dirs(true);
    let mut diff = repo.diff_tree_to_workdir_with_index(Some(&tree), Some(&mut opts)).map_err(err)?;
    let mut find = DiffFindOptions::new();
    find.renames(true);
    diff.find_similar(Some(&mut find)).map_err(err)?;

    let mut files: Vec<CommitFile> = diff
        .deltas()
        .filter_map(|d| {
            let status = match d.status() {
                Delta::Added | Delta::Untracked => "new",
                Delta::Deleted => "deleted",
                Delta::Modified => "modified",
                Delta::Renamed => "renamed",
                Delta::Copied => "copied",
                Delta::Typechange => "typechange",
                _ => return None,
            };
            let (new, old) = (d.new_file().path(), d.old_file().path());
            let path = new.or(old)?.to_string_lossy().replace('\\', "/");
            let old_path = match d.status() {
                Delta::Renamed | Delta::Copied => old.map(|p| p.to_string_lossy().replace('\\', "/")),
                _ => None,
            };
            Some(CommitFile { path, old_path, status })
        })
        .collect();
    files.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()).then_with(|| a.path.cmp(&b.path)));
    let total_files = files.len();
    files.truncate(MAX_FILES);
    Ok(CompareDetail {
        short_id: commit.id().to_string()[..7].to_string(),
        summary: commit.summary().ok().flatten().unwrap_or("").to_string(),
        truncated: total_files > files.len(),
        files,
        total_files,
    })
}

fn compare_diff(
    repo: &Repository,
    id: &str,
    path: &str,
    old_path: Option<&str>,
    full_file: bool,
) -> Result<FileDiff, String> {
    let tree = commit_of(repo, id)?.tree().map_err(err)?;
    let mut opts = diff_options(path, old_path, full_file);
    opts.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
    let mut diff = repo.diff_tree_to_workdir_with_index(Some(&tree), Some(&mut opts)).map_err(err)?;
    if old_path.is_some() {
        let mut find = DiffFindOptions::new();
        find.renames(true);
        diff.find_similar(Some(&mut find)).map_err(err)?;
    }
    render_diff(&diff, full_file)
}

/// The files that differ between a commit and the working directory.
#[tauri::command]
pub async fn get_compare_detail(path: String, id: String) -> Result<CompareDetail, String> {
    tauri::async_runtime::spawn_blocking(move || compare_detail(&Repository::discover(&path).map_err(err)?, &id))
        .await
        .map_err(|e| e.to_string())?
}

/// One file of that comparison as a line diff, commit to working directory.
#[tauri::command]
pub async fn get_compare_diff(
    path: String,
    id: String,
    file: String,
    old_path: Option<String>,
    full_file: bool,
) -> Result<FileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        compare_diff(&Repository::discover(&path).map_err(err)?, &id, &file, old_path.as_deref(), full_file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::test_support::{commit_file, new_repo};

    #[test]
    fn compares_a_commit_with_the_working_directory() {
        let (dir, repo) = new_repo("compare");
        let a = commit_file(&repo, &dir, "a.txt", "one\n", "a");
        commit_file(&repo, &dir, "a.txt", "one\ntwo\n", "b");
        commit_file(&repo, &dir, "later.txt", "x\n", "c");
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap(); // unstaged edit
        std::fs::write(dir.join("new.txt"), "untracked\n").unwrap();
        let id = a.to_string();

        let detail = compare_detail(&repo, &id).unwrap();
        let listed: Vec<_> = detail.files.iter().map(|f| (f.path.as_str(), f.status)).collect();
        assert_eq!(listed, [("a.txt", "modified"), ("later.txt", "new"), ("new.txt", "new")]);
        assert_eq!(detail.summary, "a");

        // The commit is the old side: the working copy has the later lines on top of it.
        let diff = compare_diff(&repo, &id, "a.txt", None, false).unwrap();
        assert_eq!((diff.additions, diff.deletions), (2, 0));
        let untracked = compare_diff(&repo, &id, "new.txt", None, false).unwrap();
        assert_eq!(untracked.additions, 1);

        assert!(compare_detail(&repo, "zz").unwrap_err().contains("not a commit id"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
