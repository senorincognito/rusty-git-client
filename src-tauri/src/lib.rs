mod auth;
mod changes;
mod commit;
mod files;
mod gitlog;
mod graph;
mod history;
mod repo;
mod sidebar;
mod terminal;
mod toolbar;
mod undo;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Git started us as its askpass helper (see auth): answer the prompt and exit before any UI exists.
    if std::env::args().nth(1).as_deref() == Some("--askpass") {
        std::process::exit(auth::askpass_main());
    }
    tauri::Builder::default()
        .manage(repo::watch::RepoWatcher::default())
        .manage(terminal::Terminal::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            auth::start(app.handle().clone());
            gitlog::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::answer_credentials,
            gitlog::get_git_log,
            gitlog::clear_git_log,
            undo::get_undo_state,
            undo::undo_cmd,
            undo::redo_cmd,
            commit::file_history::get_file_history,
            files::create_file_cmd,
            files::delete_file_cmd,
            files::save_file_cmd,
            files::blame::get_line_blame,
            files::get_files,
            files::get_file_content,
            graph::fast_forward::fast_forward_cmd,
            graph::merge::merge_branch_cmd,
            graph::pick::cherry_pick_cmd,
            graph::pick::revert_commit_cmd,
            sidebar::branches::checkout_commit_cmd,
            graph::rebase_onto::get_rebase_onto_info,
            graph::rebase_onto::rebase_onto_cmd,
            sidebar::branches::checkout_local_branch,
            sidebar::branches::checkout_remote_branch,
            sidebar::branches::count_unmerged_commits,
            sidebar::branches::create_branch,
            sidebar::branches::delete_local_branch,
            sidebar::branches::delete_synced_branches,
            sidebar::cleanup::delete_merged_local,
            sidebar::cleanup::delete_merged_remote,
            sidebar::cleanup::get_merged_branches,
            sidebar::branches::get_local_branches,
            sidebar::branches::rename_local_branch,
            changes::get_head_commit,
            changes::get_status,
            commit::get_commit_detail,
            commit::compare::get_compare_detail,
            commit::compare::get_compare_diff,
            commit::patch::save_patch_cmd,
            commit::get_file_diff,
            commit::get_working_diff,
            changes::stage_paths,
            changes::unstage_paths,
            changes::discard_paths,
            changes::create_commit,
            graph::get_graph,
            graph::search::search_commits,
            graph::tags::create_tag_cmd,
            graph::tags::get_tags,
            graph::tags::delete_tag_cmd,
            history::drop::drop_latest_commit,
            history::drop::get_drop_info,
            history::rename::get_rename_info,
            changes::conflicts::abort_merge_cmd,
            changes::conflicts::get_conflict,
            changes::conflicts::get_merge_state,
            changes::conflicts::resolve_conflict_side_cmd,
            changes::conflicts::save_resolution_cmd,
            changes::hunks::discard_hunk_cmd,
            changes::hunks::discard_lines_cmd,
            changes::hunks::stage_hunk_cmd,
            changes::hunks::stage_lines_cmd,
            changes::hunks::unstage_hunk_cmd,
            history::rename::rename_commit_message,
            history::rebase::get_rebase_plan,
            history::rebase::apply_rebase_cmd,
            history::rebase::get_squash_info,
            history::rebase::squash_into_parent_cmd,
            history::edit::edit_commit_cmd,
            history::edit::get_rebase_state,
            history::edit::rebase_continue_cmd,
            history::edit::rebase_abort_cmd,
            repo::open_repo,
            repo::get_recent_repos,
            repo::remove_recent_repo,
            graph::reset::get_reset_info,
            graph::reset::reset_to_commit,
            sidebar::remotes::count_unmerged_remote_commits,
            sidebar::remotes::delete_remote_branch,
            sidebar::remotes::get_remotes,
            sidebar::remotes::rename_remote_branch,
            sidebar::remotes::add_remote_cmd,
            sidebar::remotes::set_remote_url_cmd,
            sidebar::remotes::delete_remote_cmd,
            sidebar::remotes::set_target_remote,
            sidebar::stash::apply_stash_cmd,
            sidebar::stash::create_stash,
            sidebar::stash::get_stashes,
            sidebar::stash::pop_stash_cmd,
            sidebar::stash::stash_paths_cmd,
            sidebar::stash::drop_all_stashes_cmd,
            sidebar::stash::drop_stash_cmd,
            sidebar::worktrees::get_worktrees,
            sidebar::worktrees::count_worktree_changes,
            sidebar::worktrees::add_worktree_cmd,
            sidebar::worktrees::remove_worktree_cmd,
            sidebar::worktrees::prune_worktrees_cmd,
            toolbar::sync::get_divergence,
            toolbar::sync::get_sync_status,
            toolbar::sync::git_fetch,
            toolbar::sync::git_auto_fetch,
            toolbar::sync::git_force_push,
            toolbar::sync::git_pull,
            toolbar::sync::git_pull_with,
            toolbar::sync::git_push,
            terminal::term_start,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_stop,
            terminal::term_detach,
            terminal::term_run,
            terminal::term_list,
            terminal::agents::check_agent_commands,
            repo::folders::get_repo_folder,
            repo::folders::scan_repo_folder,
            repo::folders::set_repo_folder,
            repo::watch::watch_repo,
            repo::watch::unwatch_repo,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
