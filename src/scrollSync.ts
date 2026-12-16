import * as vscode from 'vscode';
import type { PreviewManager } from './previewManager';
import { readSyncConfig } from './config';

/**
 * Keep a preview and a text editor of the same file on the same passage when they are
 * open side by side. VS Code's own `markdown.preview.*` switches decide which directions
 * are on, so the behaviour matches what the reader set up for the built-in preview.
 */
export function registerScrollSync(
  context: vscode.ExtensionContext,
  manager: PreviewManager
): void {
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor, visibleRanges }) => {
      const { uri } = textEditor.document;
      if (
        visibleRanges.length === 0 ||
        !manager.isShowing(uri) ||
        manager.isEditorFollowing(uri) ||
        !readSyncConfig(uri).scrollPreviewWithEditor
      ) {
        return;
      }
      const { start } = visibleRanges[0];
      // With word wrap the view can start part of the way through a long line.
      const length = textEditor.document.lineAt(start.line).text.length;
      manager.syncPreviews(uri, start.line + (length ? start.character / (length + 1) : 0));
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections }) => {
      const { uri } = textEditor.document;
      if (manager.isShowing(uri) && readSyncConfig(uri).markEditorSelection) {
        manager.markLine(uri, selections[0].active.line);
      }
    })
  );
}
