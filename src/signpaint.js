// Lettering for the landmarks (src/sites.js), painted in their worker: one picture for all panels of a site, and
// the quads that show it. No logos, no typefaces of anyone's.
const PX = 48; // canvas pixels a metre, at most
const FONT = (px) => `bold ${px}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
function paint(c, s, w, h) {
  const fill = (colour, x = 0, y = 0, ww = w, hh = h) => { c.fillStyle = colour; c.fillRect(x, y, ww, hh); };
  const write = (text, x, y, px, colour, width = w * 0.96) => { c.fillStyle = colour; c.font = FONT(px); c.fillText(text, x, y, width); };
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  if (s.kind === 'marquee') {
    fill('#b02026');
    c.strokeStyle = '#f4efe6';
    c.lineWidth = h * 0.02;
    c.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h * 0.9);
    write(s.lines[0], w / 2, h * 0.27, h * 0.32, '#fff', w * 0.9);
    write(s.lines[1], w / 2, h * 0.54, h * 0.15, '#fff');
    write(s.lines[2], w / 2, h * 0.77, h * 0.24, '#fff', w * 0.8);
  } else if (s.kind === 'number') {
    fill('#964e3a');
    write(s.lines[0], w / 2, h * 0.53, h * 0.78, '#ffd21f', w * 0.94);
  } else if (s.kind === 'name') { // a landmark's name in white on red, plain lettering
    fill('#a81c2c');
    write(s.lines[0], w / 2, h * 0.54, h * 0.68, '#fff', w * 0.94);
  } else if (s.kind === 'board') { // a plain name board; several lines stand one above another
    fill('#2a2420');
    const step = h / s.lines.length;
    s.lines.forEach((t, i) => write(t, w / 2, step * (i + 0.53), Math.min(step * 0.9, w * 0.92), '#f6e7bc', w * 0.94));
  } else if (s.kind === 'ticker') {
    fill('#14100c');
    write(s.lines[0], w / 2, h / 2, h * 0.62, '#ffb23a');
  } else if (s.kind === 'carved') { // letters cut in stone
    fill('#e6e0d2');
    write(s.lines[0], w / 2, h / 2, h * 0.7, '#4a443a');
  } else if (s.kind === 'video') {
    // bright: a screen that is on, indoors
    fill(s.bright ? '#2a5f9e' : '#101820');
    fill(s.bright ? '#4d9be6' : '#1d3550', w * 0.04, h * 0.08, w * 0.92, h * 0.84);
    write(s.lines[0] ?? 'WRIGLEY FIELD', w / 2, h / 2, h * 0.2, '#e8eef4');
  } else if (s.kind === 'clock') {
    fill('#1c4634');
    c.fillStyle = '#f4f1e4';
    c.beginPath(); c.arc(w / 2, h / 2, h * 0.47, 0, 7); c.fill();
    c.strokeStyle = '#1a1a1a';
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2;
      c.lineWidth = h * 0.025;
      c.beginPath(); c.moveTo(w / 2 + Math.sin(a) * h * 0.38, h / 2 - Math.cos(a) * h * 0.38);
      c.lineTo(w / 2 + Math.sin(a) * h * 0.44, h / 2 - Math.cos(a) * h * 0.44); c.stroke();
    }
    for (const [a, l, t] of [[-Math.PI / 3, 0.22, 0.05], [Math.PI / 3, 0.34, 0.035]]) {
      c.lineWidth = h * t;
      c.beginPath(); c.moveTo(w / 2, h / 2); c.lineTo(w / 2 + Math.sin(a) * h * l, h / 2 - Math.cos(a) * h * l); c.stroke();
    }
  } else if (s.kind === 'score') {
    // the hand-turned board: innings across, a number plate in every square, no teams
    fill('#1c4634');
    const cell = w / 26;
    const table = (x0, title) => {
      write(title, x0 + cell * 5.5, h * 0.07, h * 0.075, '#f4f1e4', cell * 11);
      for (let i = 0; i < 10; i++) write(i < 9 ? String(i + 1) : 'R', x0 + cell * (1.5 + i), h * 0.16, h * 0.06, '#f4f1e4', cell);
      for (let row = 0; row < 6; row++) {
        const y = h * (0.22 + row * 0.125);
        fill('#f4f1e4', x0 + cell * 0.1, y + h * 0.02, cell * 0.8, h * 0.075);
        for (let i = 0; i < 10; i++) {
          fill('#0e241b', x0 + cell * (1.1 + i), y, cell * 0.8, h * 0.105);
          if ((row * 7 + i * 3) % 5 < 2 && i < 6) write(String((row + i) % 3), x0 + cell * (1.5 + i), y + h * 0.056, h * 0.08, '#f4f1e4', cell);
        }
      }
    };
    table(cell * 0.3, 'NATIONAL');
    table(cell * 14.7, 'AMERICAN');
    ['BALL', 'STRIKE', 'OUT'].forEach((t, i) => {
      write(t, w / 2, h * (0.2 + i * 0.24), h * 0.07, '#f4f1e4', cell * 3);
      for (let k = 0; k < (i ? 2 : 3); k++) { c.fillStyle = i === 2 ? '#e8503a' : '#e6c34a'; c.beginPath(); c.arc(w / 2 + (k - (i ? 0.5 : 1)) * cell, h * (0.3 + i * 0.24), h * 0.03, 0, 7); c.fill(); }
    });
  }
}

/** signs as build() gives them -> { image, position, uv, index }, positions relative to (ox, oz). */
export function lettering(signs, ox, oz) {
  const SIZE = 2048, canvas = new OffscreenCanvas(SIZE, SIZE);
  const c = canvas.getContext('2d');
  const pos = [], tex = [], index = [];
  let x = 0, y = 0, row = 0;
  for (const s of signs) {
    const k = Math.min(PX * 2, (SIZE - 4) / s.w, (s.kind === 'marquee' ? 320 : 420) / s.h), w = Math.floor(s.w * k), h = Math.floor(s.h * k);
    if (x + w > SIZE) { x = 0; y += row + 4; row = 0; }
    c.save();
    c.translate(x, y);
    c.beginPath(); c.rect(0, 0, w, h); c.clip();
    paint(c, s, w, h);
    c.restore();
    const [cx, cy, cz] = s.c, [nx, nz] = s.n, first = pos.length / 3;
    // seen from where n points: its left is at +(nz, -nx) going right
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(cx - ox + nz * u * s.w / 2, cy + v * s.h / 2, cz - oz - nx * u * s.w / 2);
      tex.push((x + (u + 1) / 2 * w) / SIZE, (y + (1 - v) / 2 * h) / SIZE);
    }
    index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    if (y + h > SIZE) console.warn('a sign does not fit the picture', s.kind);
    x += w + 4;
    row = Math.max(row, h);
  }
  return { image: canvas.transferToImageBitmap(), position: Float32Array.from(pos), uv: Float32Array.from(tex), index: Uint16Array.from(index) };
}
