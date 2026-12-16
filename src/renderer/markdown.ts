import * as vscode from 'vscode';
import MarkdownIt from 'markdown-it';
import type { Options } from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import type Renderer from 'markdown-it/lib/renderer.mjs';
import anchor from 'markdown-it-anchor';
import footnote from 'markdown-it-footnote';
import taskLists from 'markdown-it-task-lists';
import katexPlugin from '@vscode/markdown-it-katex';
import frontMatterPlugin from 'markdown-it-front-matter';
import type { MdxConfig } from '../config';
import { classifyLink, resolveResource } from './linkRewrite';
import { escapeHtml, fenceLanguage, highlightCode } from './highlight';
import { renderFrontMatter, readFrontMatter } from './frontMatter';
import { wikiLinkPlugin } from './wikiLink';
import { rewriteHtml } from './rawHtml';
import type { MarkdownPlugin } from '../markdownExtensions';
import { okfCitePlugin } from './okfCite';
import { parseOkf, type SourceEntry } from '../okf/model';
import type { WikiLinkIndex } from '../wikiIndex';
import { log } from '../log';
import type { PreparedDocument } from '../okf/service';
import type { RootLinkContext } from './linkRewrite';

/**
 * How aggressively plain text is turned into links.
 *
 *  - `off`   nothing is autolinked
 *  - `urls`  only text carrying an explicit scheme, e.g. `https://example.com`
 *  - `all`   also bare domain-like text, which mistakes `build.py` for a host
 */
export type LinkifyMode = 'off' | 'urls' | 'all';

/** Everything the renderer needs to know about where a document lives. */
export interface RenderContext {
  docUri: vscode.Uri;
  webview: vscode.Webview;
  wikiIndex: WikiLinkIndex;
  /** Subtree that `[[wiki links]]` are resolved within; see WikiLinkIndex.rootFor. */
  wikiRoot?: vscode.Uri;
  /** Roots, front matter and file existence looked up before rendering; see OkfService. */
  prepared?: PreparedDocument;
  /** Plugins contributed by other extensions. */
  plugins?: MarkdownPlugin[];
  /** Filled with the local images and media the page shows, so they can be watched. */
  resources?: Map<string, vscode.Uri>;
  /** A number that changes when the file does, to get past the page's image cache. */
  resourceVersion?(uri: vscode.Uri): number | undefined;
}

interface RenderEnv extends RenderContext {
  /** Running counter that gives every anchor in the document a stable id. */
  linkCount: number;
  /** Base for `/`-prefixed links, derived from `prepared`. */
  rootLinks?: RootLinkContext;
  /** Log a problem with the document, once per render. */
  okfWarn(message: string): void;
  /** `sources[].id` -> entry, for `[^id]` citations; see okfCite. */
  okfSources?: Map<string, SourceEntry>;
}

/**
 * Tokens that open a block-level construct and therefore carry a useful source line.
 * `data-line` on these is what lets a double-click in the preview land on the right
 * line of the underlying file.
 */
function isBlockToken(token: Token): boolean {
  return !token.type.endsWith('_close') && !!token.map && token.map.length > 0;
}

let cached: { key: string; plugins: MarkdownPlugin[]; md: MarkdownIt } | undefined;
const NO_PLUGINS: MarkdownPlugin[] = [];

function configKey(cfg: MdxConfig): string {
  return [
    cfg.allowRawHtml,
    cfg.linkify,
    cfg.math,
    cfg.mermaid,
    cfg.frontMatter,
    cfg.wikiLinks,
    cfg.wikiLinkFallback,
    cfg.breaks,
    cfg.typographer,
    JSON.stringify(cfg.mathMacros),
  ].join('|');
}

/** Punctuation GitHub and VS Code drop from heading ids, so `#fragment` links agree. */
const SLUG_DROP =
  /[\]\[!/'"#$%&()*+,./:;<=>?@\\^{|}~`。，、；：？！…—·ˉ¨‘’“”々～‖∶＂＇｀｜〃〔〕〈〉《》「」『』．〖〗【】（）［］｛｝]/g;

function slugify(heading: string): string {
  return encodeURIComponent(
    heading
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(SLUG_DROP, '')
      .replace(/[^\w\-À-￿]/g, '')
  );
}

/** Where a local image or video is, and the URL the page loads it from. */
function localResource(
  src: string,
  env: RenderEnv
): { url: string; source: string } | undefined {
  const uri = resolveResource(src, env.docUri, env.rootLinks);
  if (!uri) {
    return undefined;
  }
  const source = uri.toString();
  env.resources?.set(source, uri);
  const url = env.webview.asWebviewUri(uri).toString();
  const version = env.resourceVersion?.(uri);
  return { url: version === undefined ? url : `${url}?v=${version}`, source };
}

function createMarkdownIt(cfg: MdxConfig, plugins: MarkdownPlugin[]): MarkdownIt {
  const md = new MarkdownIt({
    html: cfg.allowRawHtml,
    linkify: cfg.linkify !== 'off',
    breaks: cfg.breaks,
    typographer: cfg.typographer,
  });

  if (cfg.linkify === 'urls') {
    // linkify-it's "fuzzy" matching treats anything shaped like a hostname as a link,
    // so a filename mentioned in prose — `build.py`, `setup.cfg` — becomes a dead
    // link to a nonexistent host. Only autolink text that says it is a URL.
    md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
  }

  md.use(anchor, {
    level: [1, 2, 3, 4, 5, 6],
    slugify,
  });
  md.use(footnote);
  md.use(okfCitePlugin);
  // Consumes the `---` block at the top of the file, which would otherwise parse as a
  // setext heading. The callback is unused; the token carries the text.
  md.use(frontMatterPlugin, () => undefined);
  md.use(taskLists, { enabled: true, label: true });
  if (cfg.wikiLinks) {
    md.use(wikiLinkPlugin, { fallback: cfg.wikiLinkFallback });
  }

  // Record source lines so double-click can map preview -> editor.
  md.core.ruler.push('mdx_source_lines', (state) => {
    for (const token of state.tokens) {
      if (isBlockToken(token)) {
        token.attrSet('data-line', String(token.map![0]));
      }
    }
    return true;
  });

  const defaultRender = (tokens: Token[], idx: number, options: Options, _env: unknown, self: Renderer) =>
    self.renderToken(tokens, idx, options);

  md.renderer.rules.front_matter = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv;
    const heading = tokens.findIndex((token) => token.type === 'heading_open' && token.tag === 'h1');
    return renderFrontMatter(String(tokens[idx].meta ?? ''), cfg.frontMatter, {
      docUri: renderEnv.docUri,
      prepared: renderEnv.prepared,
      firstH1: heading >= 0 ? tokens[heading + 1]?.content : undefined,
      nextLinkId: () => renderEnv.linkCount++,
      warn: renderEnv.okfWarn,
      now: Date.now(),
    });
  };

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const renderEnv = env as RenderEnv;
    const linkId = renderEnv.linkCount++;
    token.attrSet('data-mdx-link', String(linkId));

    const href = token.attrGet('href');
    if (href) {
      const link = classifyLink(href, renderEnv.docUri, renderEnv.rootLinks);
      token.attrSet('data-mdx-kind', link.kind);
      if (link.target) {
        token.attrSet('data-mdx-target', link.target.toString());
      }
      if (link.href) {
        token.attrSet('data-mdx-href', link.href);
      }
      if (link.fragment) {
        token.attrSet('data-mdx-fragment', link.fragment);
      }
      if (!token.attrGet('title')) {
        token.attrSet('title', link.href ?? link.target?.fsPath ?? href);
      }
    }
    return defaultRender(tokens, idx, options, env, self);
  };

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const renderEnv = env as RenderEnv;
    const src = token.attrGet('src');
    if (src) {
      const local = localResource(src, renderEnv);
      if (local) {
        token.attrSet('src', local.url);
        token.attrSet('data-mdx-src', local.source);
      }
    }
    // markdown-it stores the alt text as inline children rather than an attribute.
    token.attrSet('alt', self.renderInlineAsText(token.children ?? [], options, env));
    return defaultRender(tokens, idx, options, env, self);
  };

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const info = fenceLanguage(token.info || '');
    const line = token.attrGet('data-line');
    const lineAttr = line ? ` data-line="${line}"` : '';

    if (cfg.mermaid && info === 'mermaid') {
      return `<pre class="mdx-mermaid"${lineAttr}>${escapeHtml(token.content)}</pre>\n`;
    }

    const { html, language } = highlightCode(token.content, info);
    const languageClass = language ? ` language-${escapeHtml(language)}` : '';
    return `<pre class="mdx-code"${lineAttr}><code class="hljs${languageClass}">${html}</code></pre>\n`;
  };

  const html = (content: string, env: RenderEnv) =>
    rewriteHtml(content, {
      resource: (src) => localResource(src, env),
      link: (href) => {
        const link = classifyLink(href, env.docUri, env.rootLinks);
        const attributes: [string, string | undefined][] = [
          ['data-mdx-link', String(env.linkCount++)],
          ['data-mdx-kind', link.kind],
          ['data-mdx-target', link.target?.toString()],
          ['data-mdx-href', link.href],
          ['data-mdx-fragment', link.fragment],
        ];
        return attributes
          .filter(([, value]) => value)
          .map(([name, value]) => ` ${name}="${escapeHtml(value!)}"`)
          .join('');
      },
    });
  md.renderer.rules.html_block = (tokens, idx, _options, env) => html(tokens[idx].content, env);
  md.renderer.rules.html_inline = (tokens, idx, _options, env) => html(tokens[idx].content, env);

  // KaTeX must be applied last: it wraps whatever `fence` renderer is in place.
  if (cfg.math) {
    md.use(katexPlugin, {
      enableBareBlocks: true,
      enableFencedBlocks: true,
      // Copied for each formula: KaTeX writes `\gdef` definitions into this object, and
      // they must not carry over into other documents.
      get macros() {
        return { ...cfg.mathMacros };
      },
    });
  }

  // Other extensions' plugins wrap what is there, as they do in the built-in preview.
  let extended = md;
  for (const plugin of plugins) {
    try {
      extended = plugin(extended) ?? extended;
    } catch (error) {
      log.warn('a contributed Markdown plugin failed and is skipped', error);
    }
  }
  return extended;
}

function getMarkdownIt(cfg: MdxConfig, plugins = NO_PLUGINS): MarkdownIt {
  const key = configKey(cfg);
  if (!cached || cached.key !== key || cached.plugins !== plugins) {
    cached = { key, plugins, md: createMarkdownIt(cfg, plugins) };
  }
  return cached.md;
}

export function renderMarkdown(text: string, cfg: MdxConfig, context: RenderContext): string {
  const { prepared } = context;
  const warned = new Set<string>();
  const newEnv = (): RenderEnv => ({
    ...context,
    linkCount: 0,
    okfWarn: (message: string) => {
      if (!warned.has(message)) {
        warned.add(message);
        log.warn(`${context.docUri.path}: ${message}`);
      }
    },
    okfSources: sourcesById(prepared?.frontMatter),
    rootLinks: prepared
      ? { bundleRoot: prepared.roots.bundleRoot, exists: prepared.exists }
      : undefined,
  });
  let html: string;
  try {
    html = getMarkdownIt(cfg, context.plugins).render(text, newEnv());
  } catch (error) {
    if (!context.plugins?.length) {
      throw error;
    }
    // Someone else's plugin must not cost the reader the page.
    log.warn(`${context.docUri.path}: rendering again without contributed plugins`, error);
    html = createMarkdownIt(cfg, NO_PLUGINS).render(text, newEnv());
  }
  // markdown-it-task-lists emits `checked=""type="checkbox"` without a separating
  // space. Parsers recover from it, but there is no reason to ship invalid markup.
  return html.replace(/checked=""type=/g, 'checked="" type=');
}

function sourcesById(frontMatter: Record<string, unknown> | undefined): Map<string, SourceEntry> | undefined {
  if (!frontMatter || !Array.isArray(frontMatter.sources)) {
    return undefined;
  }
  const byId = new Map<string, SourceEntry>();
  for (const source of parseOkf(frontMatter).sources) {
    if (source.id && !byId.has(source.id)) {
      byId.set(source.id, source);
    }
  }
  return byId;
}

/** Invalidate the cached markdown-it instance, e.g. after a settings change. */
export function resetRenderer(): void {
  cached = undefined;
}

// Re-exported so the panel can read a document's `root:` before rendering it, without
// pulling the YAML parser into the eagerly loaded part of the bundle.
export { readFrontMatter };
