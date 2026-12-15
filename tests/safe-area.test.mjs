import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const blocks = (css, selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.trim() === selector).map(([, , body]) => body);
const safe = (body, side) => assert.match(body, new RegExp(`max\\([^;{}]*env\\(safe-area-inset-${side},\\s*0px\\)`));

test('safe sides survive header and content breakpoints in browser and standalone', async () => {
  const [board, workspace, chat, dual] = await Promise.all(['board', 'workspace', 'conversation', 'dual-screen'].map(name => read(`src/client/${name}.css`)));
  assert.doesNotMatch(workspace, /@media\s*\(display-mode:standalone\)/);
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
