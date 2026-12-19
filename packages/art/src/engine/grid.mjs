// Text grids: rows of characters where '.' is empty. "N|" at the start of a row indents it by N;
// spaces are ignored. Used for the hand-drawn face and paw details of the cat.
export function grid(src, name = 'grid') {
  const rows = src
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const m = r.match(/^(\d+)\|(.*)$/)
      return (m ? '.'.repeat(Number(m[1])) : '') + (m ? m[2] : r).replace(/ /g, '')
    })
  const w = Math.max(...rows.map((r) => r.length))
  if (!rows.length) throw new Error(`${name}: empty grid`)
  return rows.map((r) => r.padEnd(w, '.'))
}
export const flipGrid = (g) => g.map((r) => [...r].reverse().join(''))
