import { useEffect, useRef, useState } from "react";
import { getCompareDetail, type CommitFile, type CompareDetail as CompareDetailData } from "@/api/commit";
import FileBadge from "@/components/FileBadge";
import { followSelection } from "@/hooks/followSelection";
import { useArrowKeys } from "@/hooks/useArrowKeys";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { t } from "@/i18n";
import "./CommitDetail.scss"; // shares the panel's look with the commit detail

/**
 * Right-hand panel for "Compare to Local Changes": the files that differ between a commit and the working directory.
 * The list follows the repository and refreshes when the window regains focus (file edits aren't watched).
 */
export default function CompareDetail({
  path,
  commit,
  refreshKey = 0,
  selectedPath,
  onSelectFile,
  onClose,
}: {
  path: string;
  commit: { id: string; shortId: string };
  refreshKey?: number;
  /** The file currently open in the centre view, if any. */
  selectedPath: string | null;
  onSelectFile: (file: CommitFile) => void;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<CompareDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = useLatestRequest();

  // A different commit starts from an empty panel; a refresh keeps the list on screen.
  useEffect(() => {
    setDetail(null);
    setError(null);
  }, [path, commit.id]);

  useEffect(() => {
    const load = () => {
      const isCurrent = start();
      getCompareDetail(path, commit.id)
        .then((d) => {
          if (!isCurrent()) return;
          setDetail(d);
          setError(null);
        })
        .catch((e) => isCurrent() && setError(String(e)));
    };
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [path, commit.id, refreshKey, start]);

  const files = detail?.files ?? [];
  useArrowKeys(selectedPath !== null, (step) => {
    const at = files.findIndex((f) => f.path === selectedPath);
    if (at < 0) return false;
    const next = files[at + step];
    if (next) onSelectFile(next);
    return true;
  });
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    followSelection(list.current, "li.selected");
  }, [selectedPath]);

  return (
    <aside className="commitdetail">
      <header className="panel-head">
        <span>{t.compare.title}</span>
        <code>{commit.shortId}</code>
        <button className="ghost" onClick={onClose} title={t.compare.closeHint}>
          ×
        </button>
      </header>

      {error && <p className="error side-msg">{error}</p>}
      {!detail && !error && <p className="muted side-msg">{t.compare.loading}</p>}

      {detail && (
        <>
          <div className="cd-meta">
            <p className="cd-summary">{t.compare.heading(detail.shortId, detail.summary)}</p>
            <p className="cd-line">{t.compare.hint}</p>
          </div>

          <section className="filelist">
            <header>
              <span>
                {t.commitDetail.changedFiles} <span className="count">{detail.totalFiles}</span>
              </span>
            </header>
            {detail.files.length === 0 && <p className="muted side-msg">{t.compare.none}</p>}
            <ul ref={list}>
              {detail.files.map((f) => (
                <li
                  key={f.path}
                  className={"selectable" + (f.path === selectedPath ? " selected" : "")}
                  title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectFile(f)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectFile(f);
                    }
                  }}
                >
                  <FileBadge kind={f.status} />
                  <span className="fname">{f.path}</span>
                </li>
              ))}
            </ul>
            {detail.truncated && <p className="muted side-msg">{t.compare.truncated(detail.totalFiles)}</p>}
          </section>
        </>
      )}
    </aside>
  );
}
