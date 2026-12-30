import {test} from 'node:test';
import assert from 'node:assert/strict';
import {avatarBannerColor} from './avatarBannerColor';

const pixels = (...colors: number[][]) => new Uint8ClampedArray(colors.flat());
const rgb = (hex: string) => hex.slice(1).match(/../g)!.map(value => parseInt(value, 16));

test('avatar banner reflects the main color while toning down saturation', () => {
  const blue = [25, 156, 252, 255];
  const red = [251, 20, 50, 255];
  const white = [255, 255, 255, 255];
  const sample = pixels(...Array(40).fill(blue), ...Array(5).fill(red), ...Array(29).fill(white));
  const color = avatarBannerColor(sample);
  const [r, g, b] = rgb(color);
  assert.ok(b > g && g > r && b - r < 115);
  assert.equal(avatarBannerColor(sample), color);
});

test('monochrome icons produce a neutral banner between black and white', () => {
  const [r, g, b] = rgb(avatarBannerColor(pixels([0,0,0,255],[255,255,255,255],[255,0,0,0])));
  assert.equal(r,g);
  assert.equal(g,b);
  assert.ok(r > 80 && r < 190);
});
