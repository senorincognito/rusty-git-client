import { invoke } from "./invoke";

export interface BranchInfo {
  name: string;
  isHead: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Path of the other worktree that has this branch checked out, if any. */
  worktree: string | null;
}

export const getLocalBranches = (path: string) =>
  invoke<BranchInfo[]>("get_local_branches", { path });

/** Creates a branch at the current commit (or at commit `at`, a hex id) and checks it out. */
export const createBranch = (path: string, name: string, at?: string) =>
  invoke<void>("create_branch", { path, name, at });

/** Switches to an existing local branch; rejects if local changes would be overwritten. */
export const checkoutLocalBranch = (path: string, name: string) =>
  invoke<void>("checkout_local_branch", { path, name });

/** Detaches HEAD at a commit (hex id); rejects if local changes would be overwritten. */
export const checkoutCommit = (path: string, id: string) => invoke<void>("checkout_commit_cmd", { path, id });

/** Checks out a remote branch as a local branch of the same name that tracks it (created if needed). */
export const checkoutRemoteBranch = (path: string, remote: string, name: string) =>
  invoke<void>("checkout_remote_branch", { path, remote, name });

/** Number of commits that would be left unreachable by deleting the branch (0 if merged). */
export const countUnmergedCommits = (path: string, name: string) =>
  invoke<number>("count_unmerged_commits", { path, name });
export const deleteLocalBranch = (path: string, name: string) =>
  invoke<void>("delete_local_branch", { path, name });

/** Renames a local branch that is not checked out. */
export const renameLocalBranch = (path: string, name: string, newName: string) =>
  invoke<void>("rename_local_branch", { path, name, newName });

/**
 * Deletes those of the given local branches that are still fully synced with their upstream (same commit); the
 * checked-out branch and anything ahead, behind or without an upstream is skipped. Resolves to the deleted names.
 */
export const deleteSyncedBranches = (path: string, names: string[]) =>
  invoke<string[]>("delete_synced_branches", { path, names });

/** A branch found by "Clean up merged": local when `remote` is null. */
export interface MergedBranch {
  remote: string | null;
  name: string;
}

export interface MergedBranches {
  /** The main branches they were merged into ("main", "origin/main"); empty when the repository has none. */
  bases: string[];
  branches: MergedBranch[];
}

/** The local branches (or, with `remote`, the remote branches) whose work is already contained in main. */
export const getMergedBranches = (path: string, remote: boolean) =>
  invoke<MergedBranches>("get_merged_branches", { path, remote });
/** Deletes those of the named local branches that are still merged. Resolves to the deleted names. */
export const deleteMergedLocal = (path: string, names: string[]) =>
  invoke<string[]>("delete_merged_local", { path, names });
/** Deletes those of the listed branches that are still merged from their remote servers (not undoable). */
export const deleteMergedRemote = (path: string, items: MergedBranch[]) =>
  invoke<MergedBranch[]>("delete_merged_remote", { path, items });
