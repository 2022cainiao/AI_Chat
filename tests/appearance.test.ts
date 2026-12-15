import assert from 'node:assert/strict';
import test from 'node:test';

import { palettes, readAppearance, resolveAppearance } from '../src/lib/appearance';

test('missing or invalid appearance settings follow the system and fall back to light', () => {
  for (const stored of [null, '', 'system', 'unknown']) {
    const preference = readAppearance(stored);
    assert.equal(preference, 'system');
    assert.equal(resolveAppearance(preference, null), 'light');
    assert.equal(resolveAppearance(preference, 'dark'), 'dark');
    assert.equal(resolveAppearance(preference, 'light'), 'light');
  }
});

test('a saved manual appearance overrides system changes', () => {
  for (const stored of ['light', 'dark']) {
    const preference = readAppearance(stored);
    for (const system of ['dark', 'light', null]) {
      assert.equal(resolveAppearance(preference, system), stored);
    }
  }
});

function luminance(hex: string) {
  function linearChannel(offset: number) {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * linearChannel(1) + 0.7152 * linearChannel(3) + 0.0722 * linearChannel(5);
}

for (const [scheme, colors] of Object.entries(palettes)) {
  test(`${scheme} text, links, notices and filled buttons meet 4.5:1 contrast`, () => {
    function check(foreground: keyof typeof colors, background: keyof typeof colors) {
      const a = luminance(colors[foreground]);
      const b = luminance(colors[background]);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= 4.5, `${foreground} on ${background}: ${ratio.toFixed(2)}:1`);
    }
    for (const background of ['background', 'surface', 'inset', 'primarySoft', 'userBubble'] as const) {
      check('text', background);
      check('muted', background);
      check('primary', background);
    }
    check('danger', 'surface');
    check('danger', 'dangerSoft');
    check('text', 'selection');
    check('onPrimary', 'primary');
    check('onDanger', 'danger');
  });
}
