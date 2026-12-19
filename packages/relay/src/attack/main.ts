import { runAttacks, table } from './attacks.js'

const rs = await runAttacks()
console.log(table(rs))
const failed = rs.filter((r) => !r.pass).length
console.log(`\n${rs.length - failed} of ${rs.length} attacks stopped as expected.`)
process.exit(failed ? 1 : 0)
