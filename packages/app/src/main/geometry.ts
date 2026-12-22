// Where the floor strip goes. Pure, so it is unit tested for every taskbar position.
interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Headroom above the floor, in cat sizes (room for effects, the name tag and a sign with two lines). */
const HEADROOM = 2

/**
 * The strip spans the work area's width and sits exactly on its bottom edge. It never extends
 * into the taskbar (bottom, top, left or right), so the clock and the tray icons are never
 * painted over; the work area is what Windows leaves free of the taskbar. The floor line is the
 * strip's last row, so the few pixels of shadow under the cat's feet are clipped.
 */
export function stripBounds(workArea: Rect, size: number): { bounds: Rect; floorY: number } {
  const height = Math.min(Math.ceil(size * HEADROOM), Math.max(1, workArea.height))
  return {
    bounds: { x: workArea.x, y: workArea.y + workArea.height - height, width: workArea.width, height },
    floorY: height
  }
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Keep a cat box [x, x + size] on a floor of this width. */
export function clampX(x: number, width: number, size: number): number {
  return Math.min(Math.max(x, 0), Math.max(0, width - size))
}
