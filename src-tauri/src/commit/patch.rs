//! "Save as Patch": one commit as a `git format-patch` file.

use git2::{Oid, Repository};

use super::err;

/// Writes commit `id` as an mbox-style patch (`git am` and `git apply` read it) to `dest`.
fn save_patch(path: &str, id: &str, dest: &str) -> Result<(), String> {
    let repo = Repository::discover(path).map_err(err)?;
    let oid = Oid::from_str(id).map_err(|_| format!("\"{id}\" is not a commit id"))?;
    let commit = repo.find_commit(oid).map_err(err)?;
    if commit.parent_count() > 1 {
        return Err("A merge commit has no patch of its own".into());
    }
    if crate::sidebar::stash::stash_index_of(&repo, oid).is_some() {
        return Err("A stash can't be saved as a patch".into());
    }
    // format-patch names the file itself: let it write into a scratch folder, then copy the file to the chosen name.
    let scratch = std::env::temp_dir().join(format!(
        "gc-patch-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
    ));
    std::fs::create_dir_all(&scratch).map_err(|e| format!("Could not create a scratch folder: {e}"))?;
    let result = (|| {
        let out = scratch.to_string_lossy().into_owned();
        crate::toolbar::sync::run_git(path, &["format-patch", "-1", "-o", &out, &oid.to_string()])?;
        let file = std::fs::read_dir(&scratch)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .next()
            .ok_or("git produced no patch")?;
        std::fs::copy(&file, dest).map(|_| ()).map_err(|e| format!("Could not write {dest}: {e}"))
    })();
    let _ = std::fs::remove_dir_all(&scratch);
    result
}

/// Saves a commit as a patch file at `dest` (chosen in the native save dialog).
#[tauri::command]
pub async fn save_patch_cmd(path: String, id: String, dest: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_patch(&path, &id, &dest)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::test_support::{commit_file, merge_commit, new_repo};

    fn git(dir: &std::path::Path, args: &[&str]) -> std::process::Output {
        std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap()
    }

    #[test]
    fn a_commit_becomes_a_patch_that_applies() {
        let (dir, repo) = new_repo("patch");
        let a = commit_file(&repo, &dir, "a.txt", "one\n", "a");
        let b = commit_file(&repo, &dir, "a.txt", "one\ntwo\n", "Add two\n\nwith a body");
        let path = dir.to_str().unwrap();
        let dest = dir.join("out.patch");
        let dest = dest.to_str().unwrap();

        save_patch(path, &b.to_string(), dest).unwrap();
        let text = std::fs::read_to_string(dest).unwrap();
        assert!(text.contains("Subject: [PATCH] Add two") && text.contains("+two"), "{text}");

        // It applies on the parent: put the file back to the old content, then apply.
        assert!(git(&dir, &["checkout", &a.to_string(), "--", "a.txt"]).status.success());
        let out = git(&dir, &["apply", dest]);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\ntwo\n");

        let m = merge_commit(&repo, b, a);
        assert!(save_patch(path, &m.to_string(), dest).unwrap_err().contains("merge"));
        assert!(save_patch(path, "zz", dest).unwrap_err().contains("not a commit id"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
