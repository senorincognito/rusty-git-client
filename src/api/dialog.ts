import { ask, message, open, save } from "@tauri-apps/plugin-dialog";
import { t } from "@/i18n";

/** Shows the native folder picker; resolves to null if cancelled. */
export async function pickFolder(title = t.welcome.pickerTitle): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title });
  return typeof selected === "string" ? selected : null;
}

/** Shows the native save dialog; resolves to the chosen file path, or null if cancelled. */
export const pickSavePath = (title: string, defaultName: string, extension: string, filterName: string) =>
  save({ title, defaultPath: defaultName, filters: [{ name: filterName, extensions: [extension] }] });

/** Native yes/no dialog. */
export const confirmDialog = (message: string, title: string, danger = false, okLabel = t.common.delete) =>
  ask(message, {
    title,
    kind: danger ? "warning" : "info",
    okLabel,
    cancelLabel: t.common.cancel,
  });

/** Native error message box. */
export const showError = (text: string, title: string) => message(text, { title, kind: "error" });

/** Native information message box. */
export const showInfo = (text: string, title: string) => message(text, { title, kind: "info" });
