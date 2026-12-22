import * as vscode from 'vscode';

const utf8 = new TextDecoder('utf-8');

/**
 * The text to preview for `uri`.
 *
 * Unsaved changes in an editor are shown as they are typed. Otherwise the file is read
 * from disk, even when VS Code holds it open: VS Code reloads its copy only when it sees
 * the file change itself, and where it does not (a linked folder, a network drive) the
 * copy stays old for as long as something holds it open, such as a chat session that
 * edited the file. Reading the disk also spares `workspace.openTextDocument`, which would
 * build a text model and wake the Markdown language server for every file the reader
 * merely glances at: hundreds of milliseconds, and over a second for a cold file.
 */
export async function readDocumentText(uri: vscode.Uri): Promise<string> {
  const key = uri.toString();
  const open = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === key);
  if (open && (open.isDirty || open.isUntitled)) {
    return open.getText();
  }
  try {
    const encoding = (open as { encoding?: string } | undefined)?.encoding;
    return await decode(uri, await vscode.workspace.fs.readFile(uri), encoding);
  } catch (error) {
    // A document with no file behind it (another extension's virtual one) is only open.
    if (open) {
      return open.getText();
    }
    throw error;
  }
}

type Decode = (
  content: Uint8Array,
  options: { uri: vscode.Uri } | { encoding: string }
) => PromiseLike<string>;

/** Honour `files.encoding` (Shift_JIS, say) where VS Code can decode for us: 1.100 on. */
async function decode(uri: vscode.Uri, bytes: Uint8Array, encoding?: string): Promise<string> {
  const native = (vscode.workspace as { decode?: Decode }).decode;
  if (native) {
    try {
      // The encoding the file is open in, if the reader chose one; else files.encoding.
      return await native(bytes, encoding ? { encoding } : { uri });
    } catch {
      // Not text in that encoding; UTF-8 shows more than an error page would.
    }
  }
  return utf8.decode(bytes);
}
