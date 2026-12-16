import * as vscode from 'vscode';
import type { WebviewConfig } from './protocol';
import type { FrontMatterMode } from './renderer/frontMatter';
import type { LinkifyMode } from './renderer/markdown';
import type { WikiLinkFallback } from './wikiIndex';

export interface MdxConfig {
  doubleClickToEdit: boolean;
  mermaid: boolean;
  math: boolean;
  allowRawHtml: boolean;
  frontMatter: FrontMatterMode;
  /** `knowledgeWalk.frontMatterDisplay`: the user layer of the card layout. */
  frontMatterDisplay: unknown;
  /** Front matter key that names a document's wiki root. */
  wikiRootKey: string;
  /** Extra extensions that mark a front matter value as a file, normalised to `.ext`. */
  knownFileExtensions: string[];
  wikiLinks: boolean;
  wikiRootMarkers: string[];
  wikiLinkFallback: WikiLinkFallback;
  linkify: LinkifyMode;
  maxHistoryLength: number;
  reclaimTextEditors: boolean;
  scrollOffset: number;
  retainHiddenPreviews: boolean;
  /** Run the Markdown plugins and stylesheets other extensions contribute. */
  markdownExtensions: boolean;
  /** `markdown.preview.breaks`: a newline in a paragraph is a line break. */
  breaks: boolean;
  /** `markdown.preview.typographer`. */
  typographer: boolean;
  /** `markdown.math.macros`. */
  mathMacros: Record<string, string>;
  /** Font overrides, only where the reader actually set `markdown.preview.*`. */
  font: { family?: string; size?: number; lineHeight?: number };
  /** `markdown.styles`, as written. */
  styles: string[];
  /** Wrap long lines in code blocks, following `editor.wordWrap`. */
  wordWrap: boolean;
}

export function readConfig(scope?: vscode.Uri): MdxConfig {
  const c = vscode.workspace.getConfiguration('knowledgeWalk', scope ?? null);
  return {
    doubleClickToEdit: c.get<boolean>('doubleClickToEdit', true),
    mermaid: c.get<boolean>('mermaid.enabled', true),
    math: c.get<boolean>('math.enabled', true),
    allowRawHtml: c.get<boolean>('allowRawHtml', true),
    frontMatter: c.get<FrontMatterMode>('frontMatter', 'auto'),
    frontMatterDisplay: c.get<unknown>('frontMatterDisplay', {}),
    wikiRootKey: rootKey(c.get<unknown>('wikiRootKey', 'root')),
    knownFileExtensions: extensions(c.get<unknown>('knownFileExtensions', [])),
    wikiLinks: c.get<boolean>('wikiLinks', true),
    wikiRootMarkers: c.get<string[]>('wikiRootMarkers', ['.obsidian']),
    wikiLinkFallback: c.get<WikiLinkFallback>('wikiLinkFallback', 'unique'),
    linkify: c.get<LinkifyMode>('linkify', 'urls'),
    maxHistoryLength: Math.max(2, c.get<number>('maxHistoryLength', 50)),
    reclaimTextEditors: c.get<boolean>('reclaimTextEditors', true),
    scrollOffset: Math.max(0, c.get<number>('scrollOffset', 8)),
    retainHiddenPreviews: c.get<boolean>('retainHiddenPreviews', true),
    markdownExtensions: c.get<boolean>('markdownExtensions', true),
    ...readMarkdownConfig(scope),
  };
}

/**
 * VS Code's own settings for Markdown previews. A reader who set these for the built-in
 * preview means them for any preview.
 */
function readMarkdownConfig(
  scope?: vscode.Uri
): Pick<MdxConfig, 'breaks' | 'typographer' | 'mathMacros' | 'font' | 'styles' | 'wordWrap'> {
  const c = vscode.workspace.getConfiguration('markdown', scope ?? null);
  // The defaults of the font settings describe the built-in preview's look, not a wish
  // of the reader's, so only values that were actually set count.
  const chosen = <T>(key: string): T | undefined => {
    const found = c.inspect<T>(key);
    return found?.workspaceFolderValue ?? found?.workspaceValue ?? found?.globalValue;
  };
  const size = chosen<unknown>('preview.fontSize');
  const lineHeight = chosen<unknown>('preview.lineHeight');
  const family = chosen<unknown>('preview.fontFamily');
  const styles = c.get<unknown>('styles', []);
  const macros = c.get<unknown>('math.macros', {});
  const editor = vscode.workspace.getConfiguration(
    'editor',
    scope ? { uri: scope, languageId: 'markdown' } : null
  );
  return {
    breaks: !!c.get<boolean>('preview.breaks', false),
    typographer: !!c.get<boolean>('preview.typographer', false),
    mathMacros: macros && typeof macros === 'object' ? { ...(macros as Record<string, string>) } : {},
    font: {
      family: typeof family === 'string' && family.trim() ? family : undefined,
      size: typeof size === 'number' && size > 0 ? size : undefined,
      lineHeight: typeof lineHeight === 'number' && lineHeight > 0 ? lineHeight : undefined,
    },
    styles: Array.isArray(styles) ? styles.filter((s): s is string => typeof s === 'string') : [],
    wordWrap: editor.get<string>('wordWrap', 'off') !== 'off',
  };
}

/** The built-in preview's switches for keeping an editor and a preview together. */
export function readSyncConfig(scope: vscode.Uri): {
  scrollPreviewWithEditor: boolean;
  scrollEditorWithPreview: boolean;
  markEditorSelection: boolean;
} {
  const c = vscode.workspace.getConfiguration('markdown.preview', scope);
  return {
    scrollPreviewWithEditor: c.get<boolean>('scrollPreviewWithEditor', true),
    scrollEditorWithPreview: c.get<boolean>('scrollEditorWithPreview', true),
    markEditorSelection: c.get<boolean>('markEditorSelection', false),
  };
}

function rootKey(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : 'root';
}

function extensions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => {
      const ext = item.trim().toLowerCase();
      return ext.startsWith('.') ? ext : `.${ext}`;
    });
}

/** `styles` are URLs the page can load; see PreviewPanel.styleUrls. */
export function toWebviewConfig(cfg: MdxConfig, styles: string[] = []): WebviewConfig {
  return {
    doubleClickToEdit: cfg.doubleClickToEdit,
    mermaid: cfg.mermaid,
    scrollOffset: cfg.scrollOffset,
    font: cfg.font,
    wordWrap: cfg.wordWrap,
    styles,
  };
}
