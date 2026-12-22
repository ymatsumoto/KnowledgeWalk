import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { log } from './log';

/** A page with pictures in more directories than this has the rest unwatched. */
const MAX_DIRECTORIES = 24;

/** A file as the preview shows it, and one place on disk where its changes are seen. */
interface Entry {
  shown: vscode.Uri;
  directory: vscode.Uri;
  name: string;
}

/**
 * Watches exactly the files one preview shows: its document and the local images in it.
 *
 * The workspace-wide watcher in watcher.ts misses files outside the workspace and
 * directories in `files.watcherExclude`. This watches the *directories* of the files,
 * non-recursively, which reaches both, and survives editors that save by replacing the
 * file — a watch on the file itself would be left holding the old one.
 *
 * VS Code's watchers do not follow symbolic links: a file reached through a linked
 * folder (`wiki -> ~/notes`), or that is a link itself, sends no events under the path
 * the preview shows. Its real directory is watched as well, and what changes there is
 * reported under the path the preview knows.
 */
export class ResourceWatcher implements vscode.Disposable {
  private readonly watchers = new Map<string, vscode.Disposable>();
  private entries: Entry[] = [];
  /** The entries for the real places of linked files, as last resolved. */
  private linked: Entry[] = [];
  private generation = 0;
  private disposed = false;

  constructor(private readonly changed: (uri: vscode.Uri) => void) {}

  watch(uris: vscode.Uri[]): void {
    const generation = ++this.generation;
    const files = uris.filter((uri) => uri.scheme !== 'untitled');
    const direct = files.map((shown) => entryAt(shown, shown));
    // Until the links are resolved afresh, keep watching where they led last time: a
    // re-render must not leave a gap in which a change goes unseen.
    const kept = new Set(files.map((uri) => uri.toString()));
    this.entries = [...direct, ...this.linked.filter((entry) => kept.has(entry.shown.toString()))];
    this.update();
    void this.resolveLinks(files).then((linked) => {
      if (generation === this.generation && !this.disposed) {
        this.linked = linked;
        this.entries = [...direct, ...linked];
        this.update();
      }
    });
  }

  /** Entries for the files whose real place on disk differs from the one shown. */
  private async resolveLinks(files: vscode.Uri[]): Promise<Entry[]> {
    const linked: Entry[] = [];
    await Promise.all(
      files
        .filter((uri) => uri.scheme === 'file')
        .map(async (shown) => {
          const real = await realPath(shown.fsPath);
          if (real && real !== shown.fsPath) {
            log.debug(`${shown.fsPath} is really ${real}; watching there too`);
            linked.push(entryAt(shown, vscode.Uri.file(real)));
          }
        })
    );
    return linked;
  }

  private update(): void {
    const directories = new Map<string, vscode.Uri>();
    for (const entry of this.entries) {
      if (directories.size >= MAX_DIRECTORIES) {
        break;
      }
      directories.set(entry.directory.toString(), entry.directory);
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
    const key = directory.toString();
    const notify = (uri: vscode.Uri) => {
      const name = path.posix.basename(uri.path);
      const reported = new Set<string>();
      for (const entry of this.entries) {
        const shown = entry.shown.toString();
        if (entry.name === name && entry.directory.toString() === key && !reported.has(shown)) {
          reported.add(shown);
          this.changed(entry.shown);
        }
      }
    };
    watcher.onDidChange(notify);
    watcher.onDidCreate(notify);
    return watcher;
  }

  dispose(): void {
    this.disposed = true;
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
  }
}

/** `shown` as seen at `place`: the directory to watch and the name to look for there. */
function entryAt(shown: vscode.Uri, place: vscode.Uri): Entry {
  return {
    shown,
    directory: place.with({ path: path.posix.dirname(place.path), query: '', fragment: '' }),
    name: path.posix.basename(place.path),
  };
}

/**
 * Where `file` really is, links resolved. A file that does not exist (yet) is placed in
 * its directory's real place, so it is still seen when it is created.
 */
async function realPath(file: string): Promise<string | undefined> {
  try {
    return await fs.promises.realpath(file);
  } catch {
    try {
      return path.join(await fs.promises.realpath(path.dirname(file)), path.basename(file));
    } catch {
      return undefined;
    }
  }
}
