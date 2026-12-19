// Image helpers on { w, h, rgba } buffers.

export const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
export const rgbToHex = (c) =>
  '#' +
  c
    .slice(0, 3)
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()

export function blank(w, h, bg) {
  const rgba = Buffer.alloc(w * h * 4)
  if (bg) for (let i = 0; i < w * h; i++) rgba.set(bg, i * 4)
  return { w, h, rgba }
}

// Pixel as [r, g, b, a], or null when it is transparent or outside the image.
export function getPixel(im, x, y) {
  if (x < 0 || y < 0 || x >= im.w || y >= im.h) return null
  const i = (y * im.w + x) * 4
  return im.rgba[i + 3] ? [...im.rgba.subarray(i, i + 4)] : null
}
export function setPixel(im, x, y, rgba) {
  im.rgba.set(rgba ?? [0, 0, 0, 0], (y * im.w + x) * 4)
}

// Alpha-composite src over dst at (ox, oy).
export function blit(dst, src, ox, oy) {
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++) {
      const X = ox + x,
        Y = oy + y
      if (X < 0 || Y < 0 || X >= dst.w || Y >= dst.h) continue
      const si = (y * src.w + x) * 4,
        a = src.rgba[si + 3] / 255
      if (!a) continue
      const di = (Y * dst.w + X) * 4,
        da = dst.rgba[di + 3] / 255,
        oa = a + da * (1 - a)
      for (let k = 0; k < 3; k++)
        dst.rgba[di + k] = Math.round((src.rgba[si + k] * a + dst.rgba[di + k] * da * (1 - a)) / oa)
      dst.rgba[di + 3] = Math.round(oa * 255)
    }
  return dst
}

// Nearest-neighbour enlargement by an integer factor.
export function scaleUp({ w, h, rgba }, k) {
  const out = Buffer.alloc(w * k * h * k * 4)
  for (let y = 0; y < h * k; y++)
    for (let x = 0; x < w * k; x++) {
      const s = (((y / k) | 0) * w + ((x / k) | 0)) * 4
      rgba.copy(out, (y * w * k + x) * 4, s, s + 4)
    }
  return { w: w * k, h: h * k, rgba: out }
}

// The pixels of `top` that differ from `base` (everything else transparent).
export function diff(base, top) {
  const out = blank(top.w, top.h)
  for (let i = 0; i < top.w * top.h * 4; i += 4)
    if (top.rgba.compare(base.rgba, i, i + 4, i, i + 4) !== 0) top.rgba.copy(out.rgba, i, i, i + 4)
  return out
}

export function bbox(im) {
  let x0 = im.w,
    y0 = im.h,
    x1 = -1,
    y1 = -1
  for (let y = 0; y < im.h; y++)
    for (let x = 0; x < im.w; x++)
      if (im.rgba[(y * im.w + x) * 4 + 3]) {
        x0 = Math.min(x0, x)
        y0 = Math.min(y0, y)
        x1 = Math.max(x1, x)
        y1 = Math.max(y1, y)
      }
  return x1 < 0 ? null : { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

export function crop(im, b) {
  const out = blank(b.w, b.h)
  for (let y = 0; y < b.h; y++)
    im.rgba.copy(out.rgba, y * b.w * 4, ((b.y0 + y) * im.w + b.x0) * 4, ((b.y0 + y) * im.w + b.x0 + b.w) * 4)
  return out
}

// Repeat a tile horizontally to width w.
export function tileX(src, w) {
  const out = blank(w, src.h)
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < w; x++)
      src.rgba.copy(out.rgba, (y * w + x) * 4, (y * src.w + (x % src.w)) * 4, (y * src.w + (x % src.w)) * 4 + 4)
  return out
}

// Stretch a 9-slice source to w x h (slice = [top, right, bottom, left]); the centre strip repeats.
export function stretch9(src, [t, r, b, l], w, h) {
  const out = blank(w, h)
  const mapX = (x) => (x < l ? x : x >= w - r ? src.w - (w - x) : l + ((x - l) % (src.w - l - r)))
  const mapY = (y) => (y < t ? y : y >= h - b ? src.h - (h - y) : t + ((y - t) % (src.h - t - b)))
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = (mapY(y) * src.w + mapX(x)) * 4
      src.rgba.copy(out.rgba, (y * w + x) * 4, s, s + 4)
    }
  return out
}
