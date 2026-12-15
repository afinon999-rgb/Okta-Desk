import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {execFileSync} from 'node:child_process';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');

function luminance(hex) {
  const values = hex.slice(1).match(/../g).map(value => {
    const srgb = parseInt(value, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

function contrast(a, b) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test('fixed dark shell matches first paint and keeps text and field outlines legible', async () => {
  const [html, css, manifest] = await Promise.all([read('src/index.html'), read('src/client/style.css'), read('public/manifest.webmanifest').then(JSON.parse)]);
  const critical = html.match(/<style>([^<]+)<\/style>/)[1];
  const block = css.match(/:root\s*\{([^{}]+)\}/)[1];
  assert.match(block, /color-scheme: dark/);
  assert.match(html, /name="color-scheme" content="dark"/);
  assert.doesNotMatch(html + css, /prefers-color-scheme|color-scheme:\s*light/);
  const colors = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})\b/gi)].map(([, token, value]) => [token, value]));
  assert.ok(html.match(/<meta[^>]+name="theme-color"[^>]+>/)[0].includes('content="' + colors.masthead + '"'));
  assert.ok(critical.includes('background:' + colors.canvas));
  assert.ok(critical.includes('color:' + colors.ink));
  assert.equal(manifest.background_color, colors.canvas);
  assert.equal(manifest.theme_color, colors.masthead);
  for (const [foreground, background, minimum] of [
    ['ink', 'canvas', 4.5], ['muted', 'canvas', 4.5], ['muted', 'paper', 4.5],
    ['brand', 'soft', 4.5], ['on-brand', 'brand', 4.5], ['control-edge', 'paper', 3],
  ]) assert.ok(contrast(colors[foreground], colors[background]) >= minimum, foreground + ' on ' + background);
});

test('secondary views and Android palette stay dark independently of the OS', async () => {
  for (const file of ['src/client/poker.css', 'src/client/schedule.css', 'src/client/workspace.css']) {
    assert.doesNotMatch(await read(file), /prefers-color-scheme|light-dark\(/, file);
  }
  const generated = JSON.parse(execFileSync('python3', ['-c', `
import json, runpy, tempfile
from pathlib import Path
prepare = runpy.run_path('android/mobile/build.py')['prepare']
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    prepare(root, '2.0.4', 16, None)
    print(json.dumps({
        'values': (root/'res/values/app.xml').read_text(),
        'values-night': (root/'res/values-night/app.xml').read_text(),
        'activity': (root/'src/ru/oktabrew/desk/mobile/DeskWebActivity.java').read_text(),
    }))
`], {cwd: new URL('../', import.meta.url), encoding: 'utf8'}));
  for (const directory of ['values', 'values-night']) {
    const xml = generated[directory];
    assert.match(xml, /name="desk_canvas">#101B35</);
    assert.match(xml, /name="desk_text">#F6F1E4</);
    assert.match(xml, /name="desk_status">#1D3793</);
    assert.match(xml, /name="desk_navigation">#192849</);
    assert.match(xml, /statusBarColor">@color\/desk_status</);
    assert.match(xml, /windowLightStatusBar">false</);
    assert.match(xml, /navigationBarColor">@color\/desk_navigation</);
    assert.doesNotMatch(xml, /Theme.Material.Light/);
  }
  const activity = generated.activity;
  assert.match(activity, /setStatusBarColor\(0xff1d3793\)/);
  assert.match(activity, /setNavigationBarColor\(0xff192849\)/);
  assert.match(activity, /systemBars = insets.getInsets\(WindowInsets.Type.systemBars\(\)\)/);
  assert.match(activity, /statusInset = systemBars.top; navigationInset = systemBars.bottom/);
  assert.match(activity, /view.setPadding\(bars.left, bars.top, bars.right, bars.bottom\)/);
  assert.match(activity, /bounds.top \+ statusInset, paint/);
  assert.match(activity, /bounds.bottom - navigationInset/);
  assert.match(activity, /setNavigationBarContrastEnforced\(false\)/);
  assert.doesNotMatch(activity, /statusInset = bars|navigationInset = bars/);
  assert.match(activity, /SYSTEM_UI_FLAG_LIGHT_STATUS_BAR/);
  assert.match(activity, /SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR/);
  assert.doesNotMatch(activity, /UI_MODE_NIGHT/);
  assert.match(activity, /setSystemUiVisibility\(flags & ~light\)/);
});

test('Cobalt message colors retain readable text, links and metadata', async () => {
  const css = await read('src/client/conversation.css');
  assert.doesNotMatch(css, /prefers-color-scheme|\/_look\//);
  const palette = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[\da-f]{6}(?:[\da-f]{2})?)\b/gi)].map(([, token, value]) => [token, value]));
  const composite = (front, back) => {
    const alpha = front.length === 9 ? parseInt(front.slice(7), 16) / 255 : 1;
    return '#' + [1, 3, 5].map(i => Math.round(parseInt(front.slice(i, i + 2), 16) * alpha + parseInt(back.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('');
  };
  // Check incoming glass over each gradient stop, including the brightest stop.
  for (const backdrop of ['#10276f', '#325cea', '#153ba9']) {
    const incoming = composite(palette.incoming, backdrop);
    for (const token of ['intext', 'intime', 'caption']) {
      assert.ok(contrast(palette[token], incoming) >= 4.5, token + ' over ' + backdrop);
    }
  }
  for (const token of ['outtext', 'outtime', 'outlink']) {
    assert.ok(contrast(palette[token], composite(palette.outgoing, '#325cea')) >= 4.5, token + ' on outgoing');
  }
});

test('Cobalt glass rule covers text and media independently of message group corners', async () => {
  const css = await read('src/client/conversation.css');
  const selector = '.chat-screen .message-feed .message:not(.media-message,.emoji-only,.sticker-message,.video-note-message)>.bubble,';
  const start = css.indexOf(selector);
  assert.ok(start >= 0);
  const block = css.slice(start, css.indexOf('}', start) + 1);
  assert.ok(block.startsWith(selector + '\n.chat-screen .message-feed .media-message>.bubble>.bubble-line{'));
  for (const property of ['background:var(--glass)', 'color:var(--letters)', 'border-radius:var(--radius)', 'backdrop-filter:blur(11px) saturate(115%)', '-webkit-backdrop-filter:blur(11px) saturate(115%)']) assert.ok(block.includes(property), property);
  assert.doesNotMatch(block, /group-end/);
  const chat = await read('src/client/chat.jsx');
  assert.match(chat, /className="message-quote"/);
  assert.match(chat, /className="danger"/);
});
