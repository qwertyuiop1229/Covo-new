import { useMemo, useState, type PointerEvent } from 'react';

const hues = ['#d55e69', '#df8748', '#d8ad43', '#58a564', '#39ad91', '#35a7be',
  '#488ddb', '#6776e4', '#9764d3', '#d067a9', '#d55e69'];
const tint = '#dde0ed';
type Point = { x: number; y: number };
const middle: Point = { x: .65, y: .4 };
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const rgb = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
const colors = hues.map(rgb);
const mist = rgb(tint);

function colorAt({ x, y }: Point) {
  const across = x * (colors.length - 1);
  const left = Math.min(colors.length - 2, Math.floor(across));
  const mix = across - left;
  return '#' + colors[left].map((channel, index) => {
    const hue = channel + (colors[left + 1][index] - channel) * mix;
    return Math.round(hue + (mist[index] - hue) * y).toString(16).padStart(2, '0');
  }).join('');
}

// Each pair of adjacent hues and the tint forms one triangle of the palette.
function pointFor(color: string): Point | undefined {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  const target = rgb(color);
  const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  let best: Point | undefined;
  let error = Infinity;
  for (let i = 0; i < colors.length - 1; i++) {
    const from = colors[i];
    const hue = from.map((value, channel) => colors[i + 1][channel] - value);
    const fade = from.map((value, channel) => mist[channel] - value);
    const offset = from.map((value, channel) => target[channel] - value);
    const aa = dot(hue, hue), ab = dot(hue, fade), bb = dot(fade, fade);
    const det = aa * bb - ab * ab;
    if (!det) continue;
    const da = dot(offset, hue), db = dot(offset, fade);
    const y = clamp((aa * db - ab * da) / det);
    const across = y < 1 ? clamp((bb * da - ab * db) / det / (1 - y)) : .5;
    const point = { x: (i + across) / (colors.length - 1), y };
    const delta = rgb(colorAt(point)).map((value, channel) => value - target[channel]);
    const score = dot(delta, delta);
    if (score < error) { error = score; best = point; }
  }
  return best;
}

const gradient = `linear-gradient(in srgb, #dde0ed00, ${tint}), linear-gradient(90deg in srgb, ${hues.join(',')})`;

export function RoleColorPalette({ color, disabled, onChange }: {
  color: string;
  disabled?: boolean;
  onChange(color: string): void;
}) {
  const [selected, setSelected] = useState<Point>();
  const point = useMemo(() => selected && colorAt(selected) === color.toLowerCase() ? selected : pointFor(color), [color, selected]);

  function select(next: Point) {
    setSelected(next);
    onChange(colorAt(next));
  }

  function selectPointer(event: PointerEvent<HTMLButtonElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    select({ x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) });
  }

  return <div className="covo-role-palette">
    <button
      type="button"
      className="covo-role-color-plane"
      aria-label="カスタムカラーをパレットで選ぶ"
      title="タップまたは矢印キーで色を選ぶ"
      disabled={disabled}
      style={{ backgroundImage: gradient }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        selectPointer(event);
      }}
      onPointerUp={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) selectPointer(event);
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) selectPointer(event);
      }}
      onClick={event => { if (event.detail === 0 && !point) select(middle); }}
      onKeyDown={event => {
        const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!delta) return;
        event.preventDefault();
        const from = point ?? middle;
        const step = event.shiftKey ? .1 : .02;
        select({ x: clamp(from.x + delta[0] * step), y: clamp(from.y + delta[1] * step) });
      }}
    >
      {point && <span className="covo-role-color-point" aria-hidden="true" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />}
    </button>
    <div className="covo-role-color-sample"><span className="covo-role-dot" style={{ backgroundColor: color }} aria-hidden="true" />選択中の色</div>
  </div>;
}
