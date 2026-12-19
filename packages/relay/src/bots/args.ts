export function makeArgs(argv: string[]) {
  return {
    get(name: string): string | undefined {
      const i = argv.indexOf(`--${name}`)
      return i >= 0 ? argv[i + 1] : undefined
    },
    num(name: string, dflt: number): number {
      const v = this.get(name)
      const n = v === undefined ? NaN : Number(v)
      return Number.isFinite(n) ? n : dflt
    }
  }
}
