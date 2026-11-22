import Modal from "@/components/Modal";
import { t } from "@/i18n";
import NewBranchForm from "@/features/toolbar/NewBranchForm";
import "./TagDialog.scss"; // the same dialog form layout (`.tag-form`)

/** "New Branch…" on a commit: the shared name form in a dialog, creating the branch at that commit. */
export default function NewBranchDialog({
  path,
  commit,
  onClose,
  onCreated,
}: {
  path: string;
  commit: { id: string; shortId: string };
  onClose: () => void;
  onCreated: () => void;
}) {
  return (
    <Modal title={t.newBranch.titleAt(commit.shortId)} onClose={onClose} width={460}>
      <NewBranchForm path={path} at={commit.id} className="tag-form" onCreated={onCreated} onCancel={onClose} />
    </Modal>
  );
}
