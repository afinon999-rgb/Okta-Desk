import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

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

test('day and night shell colors match the first paint and keep text and field outlines legible', async () => {
  const [html, css, manifest] = await Promise.all([read('src/index.html'), read('src/client/style.css'), read('public/manifest.webmanifest').then(JSON.parse)]);
  const critical = html.match(/<style>([^<]+)<\/style>/)[1];
  const rules = [...css.matchAll(/:root\s*\{([^{}]+)\}/g)].map(match => match[1]);
  for (const scheme of ['light', 'dark']) {
    const block = rules.find(rule => rule.includes('color-scheme: ' + scheme));
    assert.ok(block, scheme);
    const colors = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})\b/gi)].map(([, token, value]) => [token, value]));
    const meta = html.match(new RegExp('<meta[^>]+name="theme-color"[^>]+prefers-color-scheme: ' + scheme + '[^>]+>'));
    assert.ok(meta?.[0].includes('content="' + colors.canvas + '"'), scheme + ' browser bar');
    const inline = critical.split('@media')[scheme === 'dark' ? 1 : 0];
    assert.ok(inline.includes('background:' + colors.canvas), scheme + ' first paint');
    assert.equal(manifest[scheme === 'dark' ? 'background_color' : 'theme_color'], colors.canvas);
    for (const [foreground, background, minimum] of [
      ['ink', 'canvas', 4.5], ['muted', 'canvas', 4.5], ['muted', 'paper', 4.5],
      ['brand', 'soft', 4.5], ['on-brand', 'brand', 4.5], ['control-edge', 'paper', 3],
    ]) {
      assert.ok(contrast(colors[foreground], colors[background]) >= minimum, scheme + ' ' + foreground + ' on ' + background);
    }
  }
});
