import * as vscode from 'vscode';
import * as path from 'path';
import type MarkdownIt from 'markdown-it';
import { log } from './log';

/**
 * What other extensions contribute to VS Code's Markdown preview, through the same
 * contribution points the built-in preview reads: `markdown.markdownItPlugins` and
 * `markdown.previewStyles`. `markdown.previewScripts` is not supported: our page only
 * ever runs our own scripts.
 */
export type MarkdownPlugin = (md: MarkdownIt) => MarkdownIt | undefined;

/** Extensions whose plugin does something this preview already does itself. */
const REDUNDANT = new Set([
  'bierner.markdown-checkbox',
  'bierner.markdown-footnotes',
  'bierner.markdown-mermaid',
  'bierner.markdown-yaml-preamble',
]);

function contributors(key: string): vscode.Extension<any>[] {
  return vscode.extensions.all.filter(
    (extension) =>
      extension.packageJSON?.contributes?.[key] &&
      // The built-in ones are math and Mermaid, which are rendered here already.
      !extension.id.toLowerCase().startsWith('vscode.') &&
      !REDUNDANT.has(extension.id.toLowerCase())
  );
}

let plugins: Promise<MarkdownPlugin[]> | undefined;

/** The contributed plugins; their extensions are activated the first time this is asked. */
export function markdownPlugins(): Promise<MarkdownPlugin[]> {
  plugins ??= Promise.all(
    contributors('markdown.markdownItPlugins').map(async (extension) => {
      try {
        const api = await extension.activate();
        if (typeof api?.extendMarkdownIt === 'function') {
          log.info(`using the Markdown plugin of ${extension.id}`);
          return ((md) => api.extendMarkdownIt(md)) as MarkdownPlugin;
        }
      } catch (error) {
        log.warn(`could not load the Markdown plugin of ${extension.id}`, error);
      }
      return undefined;
    })
  ).then((all) => all.filter((plugin): plugin is MarkdownPlugin => !!plugin));
  return plugins;
}

/** Forget the plugins, after extensions were installed, removed or updated. */
export function resetMarkdownPlugins(): void {
  plugins = undefined;
}

/** Stylesheets other extensions contribute, and the folders they are served from. */
export function contributedStyles(): { styles: vscode.Uri[]; roots: vscode.Uri[] } {
  const styles: vscode.Uri[] = [];
  const roots: vscode.Uri[] = [];
  for (const extension of contributors('markdown.previewStyles')) {
    const paths = extension.packageJSON.contributes['markdown.previewStyles'];
    if (Array.isArray(paths)) {
      roots.push(extension.extensionUri);
      for (const item of paths) {
        if (typeof item === 'string') {
          styles.push(vscode.Uri.joinPath(extension.extensionUri, item));
        }
      }
    }
  }
  return { styles, roots };
}

/**
 * A `markdown.styles` entry as something the page can load: a URL as it is, a path
 * against the workspace folder, or against the document when there is none.
 */
export function resolveUserStyle(
  style: string,
  docUri: vscode.Uri,
  webview: vscode.Webview
): string {
  if (/^https?:/i.test(style)) {
    return style;
  }
  if (/^file:/i.test(style)) {
    return webview.asWebviewUri(vscode.Uri.parse(style)).toString();
  }
  if (path.isAbsolute(style)) {
    return webview.asWebviewUri(vscode.Uri.file(style)).toString();
  }
  const base =
    vscode.workspace.getWorkspaceFolder(docUri)?.uri ??
    docUri.with({ path: path.posix.dirname(docUri.path), query: '', fragment: '' });
  return webview.asWebviewUri(vscode.Uri.joinPath(base, style)).toString();
}
