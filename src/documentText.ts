import * as vscode from 'vscode';

const utf8 = new TextDecoder('utf-8');

/**
 * The text to preview for `uri`.
 *
 * When the file is already open in an editor its in-memory contents are used, so the
 * preview follows unsaved edits. Otherwise the bytes are read straight from disk:
 * `workspace.openTextDocument` would build a text model and wake the Markdown language
 * server for every file the reader merely glances at, which measured in the hundreds of
 * milliseconds — and over a second for a cold file.
 */
export async function readDocumentText(uri: vscode.Uri): Promise<string> {
  const key = uri.toString();
  const open = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === key);
  if (open) {
    return open.getText();
  }
  return decode(uri, await vscode.workspace.fs.readFile(uri));
}

type Decode = (content: Uint8Array, options: { uri: vscode.Uri }) => PromiseLike<string>;

/** Honour `files.encoding` (Shift_JIS, say) where VS Code can decode for us: 1.100 on. */
async function decode(uri: vscode.Uri, bytes: Uint8Array): Promise<string> {
  const native = (vscode.workspace as { decode?: Decode }).decode;
  if (native) {
    try {
      return await native(bytes, { uri });
    } catch {
      // Not text in that encoding; UTF-8 shows more than an error page would.
    }
  }
  return utf8.decode(bytes);
}
