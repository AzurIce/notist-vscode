import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import textmate from 'vscode-textmate';
import oniguruma from 'vscode-oniguruma';

const require = createRequire(import.meta.url);
const wasm = await readFile(require.resolve('vscode-oniguruma/release/onig.wasm'));
await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
const registry = new textmate.Registry({
  onigLib: Promise.resolve({
    createOnigScanner: patterns => new oniguruma.OnigScanner(patterns),
    createOnigString: value => new oniguruma.OnigString(value),
  }),
  loadGrammar: async scope => {
    if (scope === 'text.html.markdown' && process.env.VSCODE_MARKDOWN_GRAMMAR) {
      return JSON.parse(await readFile(process.env.VSCODE_MARKDOWN_GRAMMAR, 'utf8'));
    }
    const name = {
      'source.notist': 'notist',
      'text.html.markdown.notist': 'notist-markdown',
      'notist.markdown.injection': 'notist-markdown-injection',
    }[scope];
    return name ? JSON.parse(await readFile(new URL(`../syntaxes/${name}.tmLanguage.json`, import.meta.url), 'utf8')) : null;
  },
  getInjections: scope => scope === 'text.html.markdown.notist' ? ['notist.markdown.injection'] : [],
});

async function tokenize(source, scope = 'source.notist') {
  const grammar = await registry.loadGrammar(scope);
  let state = textmate.INITIAL;
  return source.split('\n').map(line => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    return { line, tokens: result.tokens };
  });
}

function hasScope(line, text, scope) {
  const offset = line.line.indexOf(text);
  assert.notEqual(offset, -1, `Missing text: ${text}`);
  const token = line.tokens.find(token => token.startIndex <= offset && token.endIndex > offset);
  assert.ok(token?.scopes.includes(scope), `${text}: expected ${scope}, got ${token?.scopes}`);
}

test('notist code declarations, structs, paths, methods, strings, generics, comments and embedded content', async () => {
  const lines = await tokenize(
    'import "./math.not" as m;\nstruct Wide;\nstruct Tag(String);\nstruct Agent { human: Bool = false, cover: Path = p"./cover.png" }\nfn Block.banner<C: Type>(self, x: C) -> Block where C == Inline {\n let value = r##"raw"##;\n let text = """multi\nline""";\n let nums = (1_000, 2);\n let a = Agent { human: true };\n let p = p"./data.json";\n callout("tip")[ #x and #strong[Hello] ]\n}',
    'source.notist',
  );
  hasScope(lines[0], 'import', 'keyword.control.notist');
  hasScope(lines[0], './math.not', 'string.quoted.double.notist');
  hasScope(lines[1], 'struct', 'keyword.control.notist');
  hasScope(lines[1], 'Wide', 'entity.name.type.struct.notist');
  hasScope(lines[2], 'Tag', 'entity.name.type.struct.notist');
  hasScope(lines[3], 'Agent', 'entity.name.type.struct.notist');
  hasScope(lines[3], 'human', 'variable.other.property.notist');
  hasScope(lines[3], './cover.png', 'string.quoted.double.path.notist');
  hasScope(lines[4], 'fn', 'keyword.control.notist');
  hasScope(lines[4], 'Block', 'support.type.notist');
  hasScope(lines[4], 'banner', 'entity.name.function.notist');
  hasScope(lines[4], 'self', 'variable.language.self.notist');
  hasScope(lines[4], 'where', 'keyword.control.notist');
  hasScope(lines[5], 'raw', 'string.quoted.double.raw.notist');
  hasScope(lines[7], 'line', 'string.quoted.triple.notist');
  hasScope(lines[8], '1_000', 'constant.numeric.notist');
  hasScope(lines[9], 'Agent', 'support.type.notist');
  hasScope(lines[9], 'human', 'variable.other.property.notist');
  hasScope(lines[10], './data.json', 'string.quoted.double.path.notist');
  hasScope(lines[11], 'callout', 'entity.name.function.notist');
  hasScope(lines[11], 'x', 'variable.other.notist');
  hasScope(lines[11], 'strong', 'entity.name.function.notist');
});

test('nested block comments and URLs in code', async () => {
  const lines = await tokenize('/* outer /* inner */\nstill outer */\nlet u = "https://example.com"; // comment', 'source.notist');
  hasScope(lines[1], 'still', 'comment.block.notist');
  hasScope(lines[2], 'comment', 'comment.line.double-slash.notist');
  hasScope(lines[2], 'https:', 'string.quoted.double.notist');
});

test('unterminated single-line strings do not swallow declarations', async () => {
  const lines = await tokenize('let x = "oops\nfn next() -> Int { 1 }', 'source.notist');
  hasScope(lines[1], 'fn', 'keyword.control.notist');
});

test('hyphenated identifiers do not contain keywords or numeric literals', async () => {
  const [line] = await tokenize('let if-value = item-42;', 'source.notist');
  const scopes = line.tokens.filter(t => t.startIndex >= 4).flatMap(t => t.scopes);
  assert.ok(!scopes.includes('keyword.control.notist'));
  assert.ok(!scopes.includes('constant.numeric.notist'));
});

test('Notist Markdown injection highlights calls, imports, next-gen annotations, paths, and #(expr)', async () => {
  const lines = await tokenize(
    [
      '#import "notist/ssg": Page',
      '#import "./lib.not": badge;',
      '#pele.diagram(r#"raw"#)',
      '@!{ title: "Doc", cover: p"./banner.png" }',
      '@!meta.Agent { human: true }',
      '@Wide',
      '@Tag("rust")',
      '@{ id: "intro" }',
      'Inline @Wide@Tag("a")@{ class: "hi" }**bold** and foo@bar.com and @Alice and @Bob (lead)',
      'Value: #(1 + 2)',
    ].join('\n'),
    'notist.markdown.injection',
  );
  hasScope(lines[0], 'import', 'keyword.control.notist');
  hasScope(lines[0], 'notist/ssg', 'string.quoted.double.notist');
  hasScope(lines[0], 'Page', 'support.type.notist');
  hasScope(lines[1], 'import', 'keyword.control.notist');
  hasScope(lines[1], './lib.not', 'string.quoted.double.notist');
  hasScope(lines[2], 'pele.diagram', 'entity.name.function.notist');
  hasScope(lines[2], 'raw', 'string.quoted.double.raw.notist');
  hasScope(lines[3], 'title', 'variable.parameter.notist');
  hasScope(lines[3], './banner.png', 'string.quoted.double.path.notist');
  hasScope(lines[4], 'meta.Agent', 'support.type.notist');
  hasScope(lines[4], 'human', 'variable.parameter.notist');
  hasScope(lines[5], 'Wide', 'support.type.notist');
  hasScope(lines[6], 'Tag', 'support.type.notist');
  hasScope(lines[6], 'rust', 'string.quoted.double.notist');
  hasScope(lines[7], 'id', 'variable.parameter.notist');
  hasScope(lines[8], 'Wide', 'support.type.notist');
  hasScope(lines[8], 'Tag', 'support.type.notist');
  hasScope(lines[8], 'class', 'variable.parameter.notist');
  for (const prose of ['foo@bar.com', '@Alice', '@Bob']) {
    const offset = lines[8].line.indexOf(prose);
    const token = lines[8].tokens.find(t => t.startIndex <= offset && t.endIndex > offset);
    assert.ok(!token?.scopes.includes('meta.annotation.notist'), `${prose} must remain prose`);
  }
  hasScope(lines[9], '1', 'constant.numeric.notist');
});

test('Notist injection works inside real Markdown and leaves headings and code opaque', { skip: !process.env.VSCODE_MARKDOWN_GRAMMAR }, async () => {
  const lines = await tokenize('# Heading\n\nText #badge() and **bold**.\n\n`#literal()`\n\n```text\n#literal()\n```', 'text.html.markdown.notist');
  hasScope(lines[0], 'Heading', 'markup.heading.markdown');
  hasScope(lines[2], 'badge', 'entity.name.function.notist');
  for (const line of [lines[4], lines[7]]) {
    assert.ok(!line.tokens.some(token => token.scopes.includes('entity.name.function.notist')));
  }
});

function markedText(line, scope) {
  return line.tokens
    .filter(token => token.scopes.includes(scope))
    .map(token => line.line.slice(token.startIndex, token.endIndex));
}

test('only attributes in their Markdown context receive annotation scopes', async () => {
  const lines = await tokenize([
    '  @!meta.Wide',
    '@!meta.Agent {',
    '  human: true,',
    '  cover: p"./cover.png",',
    '}',
    '@Data { id: "intro", data-level: "1" }',
    '@A@B #para[Hello]',
    '中文，@meta.Tag("a")@Wide@{ class: "hi" }**bold**',
    'text @Tag(1)@Alice',
    '中文@Tag(1) foo@bar.com x_@A(1) ７@A(1) contact @Alice and @Bob (lead)',
    'Prose @!{ id: "no" } @!Tag(1) @A@Bob meet',
    '\\@Tag(1) @坏名(1) @bad-name(1) @(id: "old") @!(title: "old")',
    '# @!Tag(1)',
  ].join('\n'), 'notist.markdown.injection');
  const marker = 'punctuation.definition.annotation.notist';
  assert.deepEqual(markedText(lines[0], marker), ['@!']);
  hasScope(lines[1], 'meta.Agent', 'support.type.notist');
  hasScope(lines[2], 'human', 'variable.parameter.notist');
  hasScope(lines[3], './cover.png', 'string.quoted.double.path.notist');
  hasScope(lines[5], 'data-level', 'variable.parameter.notist');
  assert.deepEqual(markedText(lines[6], marker), ['@', '@']);
  assert.deepEqual(markedText(lines[7], marker), ['@', '@', '@']);
  assert.deepEqual(markedText(lines[7], 'support.type.notist'), ['meta.Tag', 'Wide']);
  assert.deepEqual(markedText(lines[8], 'support.type.notist'), ['Tag']);
  for (const line of lines.slice(9)) {
    assert.deepEqual(markedText(line, 'meta.annotation.notist'), [], line.line);
  }
});

test('code literals retain inline calls and annotations and return to code at the closing bracket', async () => {
  const [line] = await tokenize('fn label(x: String) -> Inline { [Hi #x @Wide@Tag(1)**bold** #show[hello]]; let done = true; }');
  hasScope(line, '#x', 'punctuation.definition.function.notist');
  hasScope(line, 'Wide', 'support.type.notist');
  hasScope(line, 'Tag', 'support.type.notist');
  hasScope(line, 'show', 'entity.name.function.notist');
  hasScope(line, 'let', 'keyword.control.notist');
});

test('Markdown links, code and escaped mentions do not leak Notist scopes', { skip: !process.env.VSCODE_MARKDOWN_GRAMMAR }, async () => {
  const lines = await tokenize([
    '[components](https://example.org/@Tag(1))：KaTeX、Typst **after**',
    '',
    '中文@Tag(1) `@Tag(2)` \\@Tag(3) and @!Tag(4) and @Wide**bold**',
    '',
    '```text',
    '@Tag(5)',
    '```',
  ].join('\n'), 'text.html.markdown.notist');
  hasScope(lines[0], 'https:', 'markup.underline.link.markdown');
  hasScope(lines[0], 'after', 'markup.bold.markdown');
  assert.deepEqual(markedText(lines[0], 'meta.annotation.notist'), []);
  assert.deepEqual(markedText(lines[0], 'comment.line.double-slash.notist'), []);
  assert.deepEqual(markedText(lines[2], 'support.type.notist'), ['Wide']);
  assert.deepEqual(markedText(lines[5], 'meta.annotation.notist'), []);
});
