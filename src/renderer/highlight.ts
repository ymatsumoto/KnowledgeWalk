import hljs from 'highlight.js';

export interface Highlighted {
  html: string;
  language: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Names people write that highlight.js does not know, as VS Code's preview maps them. */
const ALIASES: Record<string, string> = {
  shell: 'sh',
  py3: 'python',
  typescriptreact: 'tsx',
  javascriptreact: 'jsx',
  json5: 'json',
  jsonc: 'json',
};

/** The language of a fence: `ts` for "ts {1,3}", "ts:src/a.ts", "ts,ignore" and "{.ts}". */
export function fenceLanguage(info: string): string {
  const name = info
    .trim()
    .replace(/^\{\s*\.?/, '')
    .split(/[\s:,{}?]/, 1)[0]
    .toLowerCase();
  return ALIASES[name] ?? name;
}

export function highlightCode(code: string, language: string): Highlighted {
  if (language && hljs.getLanguage(language)) {
    try {
      return {
        html: hljs.highlight(code, { language, ignoreIllegals: true }).value,
        language,
      };
    } catch {
      // Fall through to the unhighlighted rendering below.
    }
  }
  return { html: escapeHtml(code), language: '' };
}
