/**
 * Raw HTML in a document refers to files the same way Markdown does — `<img
 * src="a.png">`, `<a href="other.md">` — but reaches us as an opaque string. These find
 * the attributes that name a resource so they can be resolved like their Markdown
 * counterparts.
 */

const TAG = /<(a|img|video|audio|source|track)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const ATTRIBUTE = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export interface HtmlResolvers {
  /** The URL the page loads `src` from, or undefined to leave it alone. */
  resource(src: string): { url: string; source: string } | undefined;
  /** Extra attributes for a link to `href`, already escaped. */
  link(href: string): string;
}

function unescape(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/** `a.png 1x, b.png 2x`. A `data:` URL contains commas, so those are left as they are. */
function rewriteSrcset(value: string, resource: HtmlResolvers['resource']): string {
  if (/\bdata:/i.test(value)) {
    return value;
  }
  return value
    .split(',')
    .map((candidate) => {
      const [src, ...descriptor] = candidate.trim().split(/\s+/);
      return [resource(src)?.url ?? src, ...descriptor].join(' ');
    })
    .join(', ');
}

export function rewriteHtml(html: string, resolvers: HtmlResolvers): string {
  return html.replace(TAG, (_whole: string, tag: string, attributes: string) => {
    const isLink = tag.toLowerCase() === 'a';
    let extra = '';
    const rewritten = attributes.replace(
      ATTRIBUTE,
      (attribute: string, name: string, double?: string, single?: string, bare?: string) => {
        const raw = double ?? single ?? bare;
        if (raw === undefined) {
          return attribute;
        }
        const value = unescape(raw);
        const lower = name.toLowerCase();
        if (isLink) {
          if (lower === 'href') {
            extra = resolvers.link(value);
          }
          return attribute;
        }
        let next: string | undefined;
        if (lower === 'src' || lower === 'poster') {
          const resolved = resolvers.resource(value);
          next = resolved?.url;
          if (resolved && lower === 'src') {
            extra = ` data-mdx-src="${escapeAttribute(resolved.source)}"`;
          }
        } else if (lower === 'srcset') {
          next = rewriteSrcset(value, resolvers.resource);
        }
        return next === undefined ? attribute : `${name}="${escapeAttribute(next)}"`;
      }
    );
    // Ours go first: the tag may end in a self-closing slash, and where an attribute is
    // written twice the first one counts.
    return `<${tag}${extra}${rewritten}>`;
  });
}
