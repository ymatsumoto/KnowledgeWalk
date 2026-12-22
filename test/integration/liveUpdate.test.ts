import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { assert, getApi, test, waitFor } from './harness';
import { closeEverything } from './shared';

/** Outside the workspace on purpose: the workspace-wide watcher never sees this. */
const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kw-live-'));
const file = path.join(directory, 'note.md');
const uri = vscode.Uri.file(file);
const html = () => getApi().renderedHtml() ?? '';

const long = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.\n`).join('\n');

/** Through the preview: a plain text editor nobody asked for is turned back into one. */
async function openInEditor(): Promise<vscode.TextEditor> {
  await vscode.commands.executeCommand('vscode.open', uri);
  await waitFor('the preview', () => getApi().activePreview?.isReady, 15000);
  await vscode.commands.executeCommand('knowledgeWalk.switchToEditor');
  return waitFor('a text editor', () => {
    const editor = vscode.window.activeTextEditor;
    return editor?.document.uri.toString() === uri.toString() ? editor : undefined;
  });
}

async function settled(since: number) {
  return waitFor(
    'the preview to settle',
    () => {
      const scroll = getApi().activePreview?.lastScroll;
      return scroll && scroll.final && scroll.at >= since ? scroll : undefined;
    },
    10000
  );
}

test('a file outside the workspace is re-rendered when it changes on disk', async () => {
  await closeEverything();
  fs.writeFileSync(file, '# First\n');
  await vscode.commands.executeCommand('vscode.open', uri);
  await waitFor('the first version', () => html().includes('First'), 15000);

  fs.writeFileSync(file, '# Second\n');
  await waitFor('the second version', () => html().includes('Second'), 10000);
});

test('a file replaced by rename, as many tools save, is still followed', async () => {
  for (const version of ['Third', 'Fourth']) {
    fs.writeFileSync(`${file}.tmp`, `# ${version}\n`);
    fs.renameSync(`${file}.tmp`, file);
    await waitFor(version, () => html().includes(version), 10000);
  }
});

test('a file that never stops changing is drawn while it grows', async () => {
  let count = 0;
  const writer = setInterval(() => fs.appendFileSync(file, `\nline ${count++}\n`), 100);
  try {
    await waitFor('a render between writes', () => html().includes('line 3'), 4000);
  } finally {
    clearInterval(writer);
  }
});

test('an image in the page is reloaded when its file changes', async () => {
  const image = path.join(directory, 'picture.svg');
  const svg = (color: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="${color}"/></svg>`;
  fs.writeFileSync(image, svg('red'));
  fs.writeFileSync(file, '# With a picture\n\n![p](picture.svg)\n');
  await waitFor('the picture', () => html().includes('picture.svg"'), 10000);

  fs.writeFileSync(image, svg('blue'));
  await waitFor('a new image URL', () => /picture\.svg\?v=\d+"/.test(html()), 10000);
});

test('text added above the reader does not move what they are reading', async () => {
  fs.writeFileSync(file, long);
  await waitFor('the long version', () => html().includes('Paragraph 79'), 10000);
  // Open it again at a line half way down, as coming from an editor would.
  await closeEverything();
  const editor = await openInEditor();
  editor.selection = new vscode.Selection(100, 0, 100, 0);
  let since = Date.now();
  await vscode.commands.executeCommand('knowledgeWalk.showPreview');
  const before = await settled(since);
  assert.ok(before.scrollTop > 0);

  since = Date.now();
  fs.writeFileSync(file, `${'New text.\n\n'.repeat(10)}${long}`);
  await waitFor('the new text', () => html().includes('New text.'), 10000);
  const after = await settled(since);
  assert.ok(
    after.scrollTop > before.scrollTop + 100,
    `the page should scroll along with the text (${before.scrollTop} -> ${after.scrollTop})`
  );
});

test('a preview beside an editor scrolls with it', async () => {
  await closeEverything();
  fs.writeFileSync(file, long);
  const editor = await openInEditor();
  const opened = Date.now();
  await vscode.commands.executeCommand('knowledgeWalk.showPreviewToSide');
  const preview = () => getApi().previews.find((p) => p.uri === uri.toString());
  await waitFor(
    'the side preview to settle',
    () => preview()?.lastScroll?.final && preview()!.lastScroll!.at >= opened,
    15000
  );

  editor.revealRange(new vscode.Range(100, 0, 100, 0), vscode.TextEditorRevealType.AtTop);
  await waitFor('the preview to follow', () => {
    const at = preview()?.line;
    // Not line 100 exactly: the editor leaves room for its sticky header.
    const top = editor.visibleRanges[0]?.start.line ?? 0;
    if (at === undefined || top < 80 || Math.abs(at - top) > 3) {
      throw new Error(`preview at ${at}, editor at ${top}`);
    }
    return true;
  });
});

test('a link to a line of a source file opens it there', async () => {
  await closeEverything();
  fs.writeFileSync(path.join(directory, 'code.ts'), 'x;\n'.repeat(50));
  await vscode.commands.executeCommand('vscode.open', uri);
  await waitFor('the preview', () => getApi().activePreview?.isReady, 15000);
  getApi().followLink('code.ts#L20');
  const editor = await waitFor('the source file', () => {
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.path.endsWith('/code.ts') ? active : undefined;
  });
  await waitFor('the cursor on line 20', () => editor.selection.active.line === 19);
});

test('a link without an extension finds the Markdown file', async () => {
  await closeEverything();
  fs.writeFileSync(path.join(directory, 'other.md'), '# Other\n');
  await vscode.commands.executeCommand('vscode.open', uri);
  await waitFor('the preview', () => getApi().activePreview?.isReady, 15000);
  getApi().followLink('other');
  await waitFor('other.md', () => getApi().activePreview?.uri.endsWith('/other.md'));
  await closeEverything();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('a file reached through a linked folder is followed', async () => {
  // VS Code's watchers do not follow links: the change is seen only at the real path.
  await closeEverything();
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kw-link-'));
  const real = path.join(base, 'real');
  const link = path.join(base, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, 'dir');
  try {
    fs.writeFileSync(path.join(real, 'linked.md'), '# Linked one\n');
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(link, 'linked.md')));
    await waitFor('the first version', () => html().includes('Linked one'), 15000);

    fs.writeFileSync(path.join(real, 'linked.md'), '# Linked two\n');
    await waitFor('the second version', () => html().includes('Linked two'), 10000);
  } finally {
    await closeEverything();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('unsaved edits in an editor beside the preview are shown, and saved ones too', async () => {
  await closeEverything();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, '# Saved\n');
  const editor = await openInEditor();
  await vscode.commands.executeCommand('knowledgeWalk.showPreviewToSide');
  await waitFor('the saved text', () => html().includes('Saved'), 15000);

  await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), '\nTyped, not saved.\n'));
  await waitFor('the unsaved edit', () => html().includes('Typed, not saved.'), 10000);

  await editor.document.save();
  fs.writeFileSync(file, '# Rewritten on disk\n');
  await waitFor('the rewrite on disk', () => html().includes('Rewritten on disk'), 10000);
  await closeEverything();
});
