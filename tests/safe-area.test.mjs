import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const blocks = (css, selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.trim() === selector).map(([, , body]) => body);
const safe = (body, side) => assert.match(body, new RegExp(`max\\([^;{}]*env\\(safe-area-inset-${side},\\s*0px\\)`));

// Parse the enclosing blocks: formatting cannot turn a broad standalone rule
// into an accepted Apple-only presentation exception.
function cssBlock(css, opening) {
  let depth = 1, end = opening + 1;
  for (; end < css.length && depth; end++) {
    if (css[end] === '{') depth++;
    else if (css[end] === '}') depth--;
  }
  assert.equal(depth, 0, 'balanced CSS block');
  return {body: css.slice(opening + 1, end - 1), end};
}
function checkAppleStandalonePresentation(css) {
  const modes = [...css.matchAll(/display-mode\s*:\s*standalone/g)];
  assert.equal(modes.length, 2, 'one standalone media block with portrait and landscape branches');
  const supports = [...css.matchAll(/@supports\s*\(\s*-webkit-touch-callout\s*:\s*none\s*\)\s*\{/g)];
  assert.equal(supports.length, 1, 'one WebKit capability gate');
  const start = supports[0].index, opening = css.indexOf('{', start);
  const apple = cssBlock(css, opening);
  assert.ok(modes.every(mode => mode.index > opening && mode.index < apple.end), 'standalone remains inside WebKit gate');
  const media = /^\s*@media\s+\(display-mode:standalone\) and \(max-width:760px\),\s+\(display-mode:standalone\) and \(pointer:coarse\) and \(orientation:landscape\) and \(max-width:1000px\) and \(max-height:550px\)\s*\{/.exec(apple.body);
  assert.ok(media, 'standalone exception is limited to phone width');
  const scoped = cssBlock(apple.body, apple.body.indexOf('{'));
  assert.equal(apple.body.slice(scoped.end).trim(), '', 'no siblings outside the phone media gate');
  assert.doesNotMatch(scoped.body.replace(/\/\*[\s\S]*?\*\//g, ''), /@|safe-area-inset-(?:top|right|left)|(?:^|[;{])\s*(?:margin|inset|left|right|top|bottom|width|transform|position|padding-(?:left|right|inline))\s*:/, 'system insets and side boundaries remain untouched');
  // Exact presentation allowlist forbids shrinking a button, resetting a safe
  // padding shorthand, or adding another selector. The icon is not the target.
  const allowed = new Map([
    ['.board-header', {'background':'var(--canvas)'}],
    ['.board-header-inner', {'background':'var(--masthead)'}],
    ['.mobile-nav', {'background':'var(--canvas)','border-top':'0','padding-top':'0','padding-bottom':'max(2px,calc(min(44px,env(safe-area-inset-bottom,0px)) - var(--covered-bottom,0px)))'}],
    ['[data-system-inset-reserved] .mobile-nav', {'padding-bottom':'2px'}],
    ['.mobile-nav button', {'justify-content':'flex-end','padding-bottom':'1px','gap':'1px'}],
    ['.mobile-nav button .mobile-nav-icon', {'height':'24px','min-height':'24px'}],
  ]);
  const rules = [...scoped.body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  assert.equal(rules.length, allowed.size);
  for (const [, rawSelector, body] of rules) {
    const selector = rawSelector.trim().replace(/\s+/g, ' ');
    assert.ok(allowed.has(selector), 'permitted presentation selector: ' + selector);
    const declarations = body.split(';').map(value => value.trim()).filter(Boolean).map(value => value.split(':').map(part => part.trim()));
    assert.equal(declarations.length, Object.keys(allowed.get(selector)).length, selector);
    assert.deepEqual(Object.fromEntries(declarations), allowed.get(selector), selector);
    allowed.delete(selector);
  }
  // Existing target geometry is retained, separately from the 24px icon.
  assert.match(css, /\.mobile-nav button\s*\{\s*min-height\s*:\s*44px/);
  assert.match(css, /\.board-actions \.icon-button,\.board-actions \.account-button\s*\{\s*width\s*:\s*44px;\s*height\s*:\s*44px/);
}

test('safe sides survive header and content breakpoints in browser and standalone', async () => {
  const [board, workspace, chat, dual] = await Promise.all(['board', 'workspace', 'conversation', 'dual-screen'].map(name => read(`src/client/${name}.css`)));
  checkAppleStandalonePresentation(workspace);
  for (const [css, selector] of [
    [board, '.board-header-inner'], [workspace, '.board-header-inner'],
    [board, '.main-content'], [board, '.main-content.topic-open'],
    [workspace, '.chat-screen .main-content.page-topics'],
    [workspace, '.chat-screen .main-content.topic-open'],
    [chat, '.chat-screen .main-content.page-topics'],
    [dual, '.app-shell .board-header-inner'],
  ]) {
    const padded = blocks(css, selector).filter(body => /padding(?:-inline|-left|-right)?:/.test(body));
    assert.ok(padded.length, selector);
    for (const body of padded) for (const side of ['left', 'right']) safe(body, side);
  }
  assert.match(workspace, /max\(5px,env\(safe-area-inset-left,0px\)\)/);
  assert.match(dual, /max\(8px, env\(safe-area-inset-left,0px\)\)/);
  // The pane remains bounded by its segment, without hiding overflow globally.
  assert.match(dual, /width: var\(--pane-width\)/);
});

test('edge-to-edge threads own their insets once; forms keep four safe edges', async () => {
  const [chat, dual, email, workspace, account] = await Promise.all(['conversation', 'dual-screen', 'email-auth', 'workspace', 'account-controls'].map(name => read(`src/client/${name}.css`)));
  assert.match(chat, /\.thread-open \.main-content.page-topics \{margin:0;padding:0;max-width:none\}/);
  assert.match(dual, /body \.thread-open \.main-content.page-topics \{ padding: 0; margin: 0 \}/);
  const tools = blocks(chat, '.group-topic-tools').find(body => body.includes('!important'));
  for (const side of ['left', 'right', 'top']) safe(tools, side);
  for (const [css, selector] of [[email, '.email-scroll'], [workspace, '.format-welcome'], [account, '.fest-team-page']]) {
    const body = blocks(css, selector).find(body => body.includes('padding:'));
    for (const side of ['left', 'right', 'top', 'bottom']) safe(body, side);
  }
});

test('first paint covers the body and iOS text sizing keeps zoom available', async () => {
  const [html, css] = await Promise.all([read('src/index.html'), read('src/client/style.css')]);
  const critical = html.match(/<style>([^<]+)<\/style>/)[1];
  assert.match(critical, /body\{margin:0;background:#101b35\}/);
  for (const source of [critical, css]) {
    assert.match(source, /-webkit-text-size-adjust:100%/);
    assert.match(source, /(?<!-)text-size-adjust:100%/);
  }
  assert.doesNotMatch(html, /user-scalable|maximum-scale|minimum-scale/);
});
