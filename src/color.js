// Terminal colors matching Recy's website and demo video. Only used when printing straight to a
// terminal: Claude Code shows hook messages as plain text, where color codes would appear as junk.
// Respects NO_COLOR (https://no-color.org) and FORCE_COLOR.

const rgb = (r, g, b) => (s) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
const PALETTE = {
  lime: rgb(185, 245, 74),
  coral: rgb(255, 107, 90),
  sun: rgb(255, 210, 63),
  sky: rgb(124, 196, 255),
  dim: rgb(125, 132, 150),
  bold: (s) => `\x1b[1m${s}\x1b[22m`,
};
const PLAIN = Object.fromEntries(Object.keys(PALETTE).map((k) => [k, (s) => s]));

export function useColor(stream = process.stdout) {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(stream && stream.isTTY);
}

export function palette(enabled) {
  return enabled ? PALETTE : PLAIN;
}
