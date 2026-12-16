import * as vscode from 'vscode';
import * as path from 'path';
import { log } from './log';

/** A page with pictures in more directories than this has the rest unwatched. */
const MAX_DIRECTORIES = 24;

/**
 * Watches exactly the files one preview shows: its document and the local images in it.
 *
 * The workspace-wide watcher in watcher.ts misses files outside the workspace and
 * directories in `files.watcherExclude`. This watches the *directories* of the files,
 * non-recursively, which reaches both, and survives editors that save by replacing the
 * file — a watch on the file itself would be left holding the old one.
 */
export class ResourceWatcher implements vscode.Disposable {
  private readonly watchers = new Map<string, vscode.Disposable>();
  private files = new Set<string>();

  constructor(private readonly changed: (uri: vscode.Uri) => void) {}

  watch(uris: vscode.Uri[]): void {
    this.files = new Set(uris.map((uri) => uri.toString()));
    const directories = new Map<string, vscode.Uri>();
    for (const uri of uris) {
      if (uri.scheme === 'untitled' || directories.size >= MAX_DIRECTORIES) {
        continue;
      }
      const directory = uri.with({ path: path.posix.dirname(uri.path), query: '', fragment: '' });
      directories.set(directory.toString(), directory);
    }
    for (const [key, watcher] of this.watchers) {
      if (!directories.has(key)) {
        watcher.dispose();
        this.watchers.delete(key);
      }
    }
    for (const [key, directory] of directories) {
      if (!this.watchers.has(key)) {
        try {
          this.watchers.set(key, this.watchDirectory(directory));
        } catch (error) {
          log.debug(`cannot watch ${key}`, error);
        }
      }
    }
  }

  private watchDirectory(directory: vscode.Uri): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(directory, '*'),
      false,
      false,
      true
    );
    const notify = (uri: vscode.Uri) => {
      if (this.files.has(uri.toString())) {
        this.changed(uri);
      }
    };
    watcher.onDidChange(notify);
    watcher.onDidCreate(notify);
    return watcher;
  }

  dispose(): void {
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
  }
}
