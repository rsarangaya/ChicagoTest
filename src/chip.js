// A CTA line is told by its colour alone: a field of it with only the destination on it, on trains, the HUD and in texts.
export const css = (c) => (typeof c === 'number' ? '#' + c.toString(16).padStart(6, '0') : c);

/** White letters, as CTA sets them, except on a field as light as the Yellow Line's. */
export function ink(color) {
  const [r, g, b] = [1, 3, 5].map((i) => (parseInt(css(color).slice(i, i + 2), 16) / 255) ** 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? '#111111' : '#ffffff';
}

/** A part of a prompt or toast (hud.js): the destination in its line's colour. */
export const chip = (color, dest) => ({ dest, color: css(color), ink: ink(color) });
