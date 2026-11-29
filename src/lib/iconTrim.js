// The header icons are drawn on a 24x24 grid with different amounts of blank
// space either side, so equal CSS gaps don't look equal. With `tight`, an
// icon's box is cropped horizontally to what it actually paints (`inset` is
// the blank space per side, in grid units); the artwork stays the same size.
export function iconBox(size, inset, tight) {
  if (!tight) return { width: size, height: size, viewBox: '0 0 24 24' }
  const units = 24 - inset * 2
  return { width: (size * units) / 24, height: size, viewBox: `${inset} 0 ${units} 24` }
}
