// Sample the cropped icon. Group nearby hues so small details and
// complementary colors cannot pull the banner toward unrelated hues.
export function avatarBannerColor(pixels: Uint8ClampedArray): string {
  const groups = Array.from({length: 12}, () => ({weight: 0, x: 0, y: 0, light: 0, sat: 0}));
  let gray = 0;
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const opacity = pixels[i + 3] / 255;
    if (opacity < .25) continue;
    const [red, green, blue] = [pixels[i], pixels[i + 1], pixels[i + 2]].map(value => value / 255);
    const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
    const chroma = high - low, light = (high + low) / 2;
    gray += light * opacity;
    visible += opacity;
    if (chroma < .09 || light < .13 || light > .91) continue;
    const hue = (high === red ? (green - blue) / chroma
      : high === green ? 2 + (blue - red) / chroma : 4 + (red - green) / chroma) * Math.PI / 3;
    const sector = (Math.round(hue * 6 / Math.PI) + 12) % 12;
    const weight = opacity * Math.min(chroma, .48);
    const group = groups[sector];
    group.weight += weight;
    group.x += Math.cos(hue) * weight;
    group.y += Math.sin(hue) * weight;
    group.light += light * weight;
    group.sat += (chroma / (1 - Math.abs(2 * light - 1))) * weight;
  }

  const nearest = (i: number) => [groups[(i + 11) % 12], groups[i], groups[(i + 1) % 12]];
  const score = (i: number) => nearest(i).reduce((sum, group) => sum + group.weight, 0);
  const best = groups.reduce((index, _, i) => score(i) > score(index) ? i : index, 0);
  const pair = nearest(best).reduce((sum, group) => ({
    weight: sum.weight + group.weight, x: sum.x + group.x, y: sum.y + group.y,
    light: sum.light + group.light, sat: sum.sat + group.sat,
  }), {weight: 0, x: 0, y: 0, light: 0, sat: 0});
  const hex = (value: number) => Math.round(value * 255).toString(16).padStart(2, '0');
  if (pair.weight < visible * .024 || !pair.weight) {
    return '#' + hex(.33 + .38 * (gray / (visible || 1))).repeat(3);
  }
  const hue = Math.atan2(pair.y, pair.x) * 6 / Math.PI + 12;
  const light = .42 + .34 * pair.light / pair.weight;
  const saturation = .24 + .24 * pair.sat / pair.weight;
  const amplitude = saturation * Math.min(light, 1 - light);
  const channel = (offset: number) => {
    const phase = (offset + hue) % 12;
    return hex(light - amplitude * Math.max(-1, Math.min(phase - 3, 9 - phase, 1)));
  };
  return '#' + channel(0) + channel(8) + channel(4);
}
