import * as vscode from 'vscode';
import type { PreviewManager } from './previewManager';

const DEBOUNCE_MS = 300;

/**
 * Keep open previews in step with the file on disk and with unsaved edits made in a
 * split text editor. Changes are coalesced so typing does not re-render on every stroke,
 * but a file that never stops changing — an agent still writing it — is drawn as it grows.
 */
export function registerWatchers(
  context: vscode.ExtensionContext,
  manager: PreviewManager
): void {
  const pending = new Map<string, NodeJS.Timeout>();

  const schedule = (uri: vscode.Uri) => {
    // Every keystroke in every open document reaches onDidChangeTextDocument; only the
    // files a preview is actually showing are worth a timer.
    if (!manager.isShowing(uri)) {
      return;
    }
    const key = uri.toString();
    // Not restarted by later changes: the render reads whatever is there when it runs.
    if (pending.has(key)) {
      return;
    }
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key);
        manager.refresh(uri);
      }, DEBOUNCE_MS)
    );
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{md,markdown,mdown,mkd,mkdn}');

  context.subscriptions.push(
    manager.onDidChangeResource(schedule),
    watcher,
    watcher.onDidChange(schedule),
    watcher.onDidCreate(schedule),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length > 0) {
        schedule(event.document.uri);
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => schedule(document.uri)),
    new vscode.Disposable(() => {
      for (const timer of pending.values()) {
        clearTimeout(timer);
      }
      pending.clear();
    })
  );
}
