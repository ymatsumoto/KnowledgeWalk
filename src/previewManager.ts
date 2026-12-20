import * as vscode from 'vscode';
import * as path from 'path';
import type { PreviewState, ToWebview } from './protocol';
import { readSyncConfig } from './config';
import { PreviewPanel, type PreviewHost } from './previewPanel';
import type { EditModeTracker } from './editModeTracker';
import type { WikiLinkIndex } from './wikiIndex';
import type { OkfService } from './okf/service';
import { log } from './log';

/** How long a tab that was shown is given to come back from VS Code. */
const REVIVE_MS = 1500;

function isPreviewTab(tab: vscode.Tab): boolean {
  // VS Code reports a panel's view type with a prefix of its own.
  return (
    tab.input instanceof vscode.TabInputWebview &&
    tab.input.viewType.endsWith(PreviewPanel.viewType)
  );
}

const GROUP_ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];

/** Make the editor group in `column` the active one; there are commands for eight. */
async function focusGroup(column: vscode.ViewColumn): Promise<boolean> {
  if (vscode.window.tabGroups.activeTabGroup.viewColumn === column) {
    return true;
  }
  const ordinal = GROUP_ORDINALS[column - 1];
  if (!ordinal) {
    return false;
  }
  await vscode.commands.executeCommand(`workbench.action.focus${ordinal}EditorGroup`);
  return vscode.window.tabGroups.activeTabGroup.viewColumn === column;
}

async function until(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Long enough for an editor's smooth scrolling to finish. */
const FOLLOW_MS = 250;

/**
 * Owns every open preview tab, decides whether a request opens a new tab or reveals an
 * existing one, and keeps the `knowledgeWalk.canGoBack` / `canGoForward` context keys in
 * sync with whichever preview is focused.
 */
export class PreviewManager implements vscode.Disposable, PreviewHost {
  private readonly panels = new Set<PreviewPanel>();
  private activePanel: PreviewPanel | undefined;
  private lastFocused: PreviewPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly opening = new Map<string, Promise<PreviewPanel>>();
  /**
   * Previews closed a moment ago, by title and column. Their tabs linger in the tab list
   * for a short while after the panel is gone, and must not pass for hidden ones.
   */
  private readonly closing: { title: string; column?: vscode.ViewColumn; until: number }[] = [];
  /** Tabs an earlier extension host left behind; see reviveHidden. */
  private readonly orphans = new WeakSet<vscode.Tab>();
  /** Document -> until when its editor's scrolling is our own doing; see syncEditors. */
  private readonly editorFollows = new Map<string, number>();

  private readonly resourceChanged = new vscode.EventEmitter<vscode.Uri>();
  /** Fires with a document's URI when it, or an image in it, changed on disk. */
  readonly onDidChangeResource = this.resourceChanged.event;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly editing: EditModeTracker,
    readonly wikiIndex: WikiLinkIndex,
    readonly okf: OkfService
  ) {
    this.disposables.push(
      this.resourceChanged,
      vscode.window.onDidChangeActiveTextEditor(() => this.syncActive()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.syncActive())
    );
  }

  get active(): PreviewPanel | undefined {
    return this.activePanel;
  }

  get all(): PreviewPanel[] {
    return [...this.panels];
  }

  /**
   * Show `uri` as a preview. A tab already displaying that exact document is reused,
   * so re-opening a file never leaves duplicate tabs behind; anything else gets a tab
   * of its own.
   */
  open(
    uri: vscode.Uri,
    column: vscode.ViewColumn,
    fragment?: string,
    line?: number
  ): PreviewPanel | Promise<PreviewPanel> {
    // Two requests for one file while the first is still looking for its tab — the
    // reader's click and the reclaim safety net, say — must end up in the same tab.
    const key = uri.toString();
    const pending = this.opening.get(key);
    if (pending) {
      return pending;
    }
    // Opening a preview means the reader is no longer editing this file.
    this.editing.unmark(uri);
    const existing = this.find(uri);
    if (existing || !this.mayBeHidden(uri)) {
      // The usual case, and done at once: callers close the tab the preview replaces
      // straight afterwards, and VS Code must not see the slot empty in between.
      return this.show(existing, uri, column, fragment, line);
    }
    const opening = this.reviveHidden(uri)
      .then(async (found) => {
        if (found instanceof PreviewPanel) {
          return this.show(found, uri, column, fragment, line);
        }
        const preview = this.show(undefined, uri, column, fragment, line);
        // The dead tab goes only now, so the new one takes its place in the reader's eyes.
        if (found) {
          await vscode.window.tabGroups.close(found, true);
        }
        return preview;
      })
      .finally(() => this.opening.delete(key));
    this.opening.set(key, opening);
    return opening;
  }

  private show(
    existing: PreviewPanel | undefined,
    uri: vscode.Uri,
    column: vscode.ViewColumn,
    fragment?: string,
    line?: number
  ): PreviewPanel {
    if (existing) {
      existing.reveal(column);
      if (typeof line === 'number') {
        existing.revealLine(line);
      }
      return existing;
    }
    return this.track(
      PreviewPanel.create(this.extensionUri, this, uri, column, fragment, false, line)
    );
  }

  /** Whether a tab of ours with this document's name is one we have not been given. */
  private mayBeHidden(uri: vscode.Uri): boolean {
    const title = path.basename(uri.path);
    return vscode.window.tabGroups.all.some((group) => {
      const tabs = group.tabs.filter((tab) => isPreviewTab(tab) && tab.label === title).length;
      const now = Date.now();
      const known =
        [...this.panels].filter(
          (panel) => panel.viewColumn === group.viewColumn && panel.title === title
        ).length +
        this.closing.filter(
          (closed) => closed.until > now && closed.column === group.viewColumn && closed.title === title
        ).length;
      return tabs > known;
    });
  }

  markEditing(uri: vscode.Uri): void {
    this.editing.mark(uri);
  }

  /**
   * A browser's ctrl-click: a new tab next to the current one that does not steal focus,
   * so the reader can keep going and come back to it later. An existing tab for the same
   * document is revealed instead of duplicated.
   */
  openInNewTab(uri: vscode.Uri, column: vscode.ViewColumn, fragment?: string): void {
    const existing = this.find(uri);
    if (existing) {
      existing.reveal(column, true);
      return;
    }
    this.editing.unmark(uri);
    this.track(PreviewPanel.create(this.extensionUri, this, uri, column, fragment, true));
  }

  async openBeside(uri: vscode.Uri, fragment?: string, line?: number): Promise<void> {
    const found =
      this.find(uri) ?? (this.mayBeHidden(uri) ? await this.reviveHidden(uri) : undefined);
    const existing = found instanceof PreviewPanel ? found : undefined;
    if (found && !(found instanceof PreviewPanel)) {
      void vscode.window.tabGroups.close(found, true);
    }
    if (existing) {
      existing.reveal();
      if (typeof line === 'number') {
        existing.revealLine(line);
      }
      return;
    }
    this.track(
      PreviewPanel.create(
        this.extensionUri,
        this,
        uri,
        vscode.ViewColumn.Beside,
        fragment,
        false,
        line
      )
    );
  }

  restore(panel: vscode.WebviewPanel, state: PreviewState | undefined): void {
    const preview = PreviewPanel.restore(this.extensionUri, this, panel, state);
    if (preview) {
      this.track(preview);
    }
  }

  /** Re-render every tab that is currently showing the changed document. */
  refresh(uri: vscode.Uri): void {
    for (const panel of this.panels) {
      panel.refreshIfShowing(uri);
    }
  }

  /** True when some tab is currently showing this document. */
  isShowing(uri: vscode.Uri): boolean {
    return this.find(uri) !== undefined;
  }

  notifyChanged(uri: vscode.Uri): void {
    this.resourceChanged.fire(uri);
  }

  /** Scroll the previews of `uri` to where its text editor is. */
  syncPreviews(uri: vscode.Uri, line: number): void {
    this.sendTo(uri, { type: 'syncLine', line });
  }

  /** Mark the block holding the editor's cursor. */
  markLine(uri: vscode.Uri, line: number): void {
    this.sendTo(uri, { type: 'markLine', line });
  }

  private sendTo(uri: vscode.Uri, message: ToWebview): void {
    const key = uri.toString();
    for (const panel of this.panels) {
      if (panel.isVisible && panel.currentUri?.toString() === key) {
        panel.send(message);
      }
    }
  }

  /** Scroll the text editors of `uri` to where the reader scrolled its preview. */
  syncEditors(uri: vscode.Uri, line: number): void {
    if (!readSyncConfig(uri).scrollEditorWithPreview) {
      return;
    }
    const key = uri.toString();
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== key) {
        continue;
      }
      const row = Math.min(Math.max(0, Math.floor(line)), editor.document.lineCount - 1);
      const column = Math.floor((line - row) * editor.document.lineAt(row).text.length);
      this.editorFollows.set(key, Date.now() + FOLLOW_MS);
      editor.revealRange(
        new vscode.Range(row, Math.max(0, column), row + 1, 0),
        vscode.TextEditorRevealType.AtTop
      );
    }
  }

  /**
   * True while an editor is scrolling because its preview did. Reporting that back to
   * the preview would make the two chase each other.
   */
  isEditorFollowing(uri: vscode.Uri): boolean {
    return Date.now() < (this.editorFollows.get(uri.toString()) ?? 0);
  }

  /** Re-render every tab, e.g. after a settings change. */
  refreshAll(): void {
    for (const panel of this.panels) {
      panel.refresh();
    }
  }

  /**
   * After a window reload, or a restart of the extension host — which an extension
   * update causes — VS Code hands a preview tab back to us only when it is shown. Until
   * then a tab may well be showing `uri` without our knowing, and opening the file would
   * add a second tab beside it. So before giving up, show each tab of ours that could be
   * it and has not come back yet, which makes VS Code return it.
   *
   * A restart of the extension host is worse: VS Code never hands back the tabs the old
   * one had, so they stay on screen with no one behind them — links and updates dead.
   * When nothing comes back, that tab is returned, for the caller to replace.
   */
  private async reviveHidden(uri: vscode.Uri): Promise<PreviewPanel | vscode.Tab | undefined> {
    const title = path.basename(uri.path);
    for (const group of vscode.window.tabGroups.all) {
      const candidates = group.tabs
        .map((tab, index) => ({ tab, index }))
        .filter(({ tab }) => isPreviewTab(tab) && tab.label === title);
      const known = [...this.panels].filter(
        (panel) => panel.viewColumn === group.viewColumn && panel.title === title
      ).length;
      // Tabs and the panels behind them cannot be paired up, only counted: every tab
      // with this title is tried until the ones we do not know have been seen.
      if (candidates.length <= known) {
        continue;
      }
      const orphan = candidates.find(({ tab }) => this.orphans.has(tab));
      if (orphan) {
        return orphan.tab;
      }
      if (!(await focusGroup(group.viewColumn))) {
        continue;
      }
      for (const { tab, index } of candidates) {
        const before = this.panels.size;
        await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
        // Either VS Code hands the tab back, or it was one we knew and is now in front.
        await until(
          () =>
            this.panels.size > before ||
            [...this.panels].some(
              (panel) =>
                panel.isVisible && panel.viewColumn === group.viewColumn && panel.title === title
            ),
          REVIVE_MS
        );
        const found = this.find(uri);
        if (found) {
          log.info(`revived the hidden preview of ${uri.path} instead of opening another`);
          return found;
        }
        if (this.panels.size === before && !this.isKnownTabActive(group)) {
          log.info(`replacing a preview tab left behind by an extension host restart: ${title}`);
          this.orphans.add(tab);
          return tab;
        }
      }
    }
    return undefined;
  }

  /** Whether the tab in front of `group` is one of ours that we know. */
  private isKnownTabActive(group: vscode.TabGroup): boolean {
    return [...this.panels].some((panel) => panel.isVisible && panel.viewColumn === group.viewColumn);
  }

  private find(uri: vscode.Uri): PreviewPanel | undefined {
    const key = uri.toString();
    for (const panel of this.panels) {
      if (panel.currentUri?.toString() === key) {
        return panel;
      }
    }
    return undefined;
  }

  private track(panel: PreviewPanel): PreviewPanel {
    this.panels.add(panel);
    panel.onDidDispose(() => {
      const now = Date.now();
      this.closing.splice(0, this.closing.length, ...this.closing.filter((closed) => closed.until > now));
      this.closing.push({ title: panel.title, column: panel.viewColumn, until: now + 2000 });
      this.panels.delete(panel);
      if (this.activePanel === panel) {
        this.activePanel = undefined;
      }
      if (this.lastFocused === panel) {
        this.lastFocused = undefined;
      }
      this.syncActive();
    });
    panel.onDidChangeState(() => this.syncActive());
    this.syncActive();
    return panel;
  }

  private syncActive(): void {
    let focused: PreviewPanel | undefined;
    for (const panel of this.panels) {
      if (panel.isActive) {
        focused = panel;
        break;
      }
    }
    if (focused) {
      this.lastFocused = focused;
    }

    /*
     * `WebviewPanel.active` means the webview has keyboard focus, but VS Code keeps
     * treating a preview as the *active editor* after focus moves elsewhere — and
     * clicking a button in the editor's own title bar is exactly such a move. Commands
     * fired from those buttons would otherwise find no panel to act on, so fall back to
     * the preview that had focus last, for as long as it is still on screen.
     */
    const active =
      focused ??
      (this.lastFocused && this.panels.has(this.lastFocused) && this.lastFocused.isVisible
        ? this.lastFocused
        : undefined);
    this.activePanel = active;
    void vscode.commands.executeCommand('setContext', 'knowledgeWalk.canGoBack', !!active?.canGoBack);
    void vscode.commands.executeCommand(
      'setContext',
      'knowledgeWalk.canGoForward',
      !!active?.canGoForward
    );
  }

  dispose(): void {
    for (const d of this.disposables.splice(0)) {
      d.dispose();
    }
    for (const panel of [...this.panels]) {
      panel.dispose();
    }
  }
}
