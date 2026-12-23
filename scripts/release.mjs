// Release checks and notes.
//   npm run release:check [-- v0.1.0]   versions, changelog entry and tag format must agree
//   node scripts/release.mjs notes 0.1.0   prints that version's changelog section
//   node scripts/release.mjs feed 0.1.0 <release folder>   latest.yml must describe that installer, and the app must look here
// With no tag argument the check uses GITHUB_REF_NAME when it is set, else it checks the files only.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFESTS = ['package.json', ...['app', 'art', 'protocol', 'relay'].map((p) => `packages/${p}/package.json`)]
const SEMVER = /^\d+\.\d+\.\d+$/
const TAG = /^v(\d+\.\d+\.\d+)$/

/** The text under `## [version] - date`, up to the next `## `, or null when there is none. */
export function changelogSection(changelog, version) {
  const lines = changelog.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`## [${version}] - `))
  if (start < 0) return null
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '))
  const body = lines.slice(start + 1, end < 0 ? undefined : end)
  // the link references at the bottom of the file belong to no section
  const refs = body.findIndex((l) => /^\[[^\]]+\]: /.test(l))
  return body
    .slice(0, refs < 0 ? undefined : refs)
    .join('\n')
    .trim()
}

/** Returns a list of problems; empty means the release is consistent. */
export function checkRelease({ versions, changelog, tag }) {
  const problems = []
  const names = Object.keys(versions)
  const first = versions[names[0]]
  if (!SEMVER.test(first ?? '')) problems.push(`${names[0]} has version "${first}", which is not x.y.z`)
  for (const n of names) if (versions[n] !== first) problems.push(`${n} has version ${versions[n]}, expected ${first}`)
  const section = changelogSection(changelog, first)
  if (section === null) problems.push(`CHANGELOG.md has no "## [${first}] - date" entry`)
  else if (section === '') problems.push(`the CHANGELOG.md entry for ${first} is empty`)
  if (tag) {
    const m = TAG.exec(tag)
    if (!m) problems.push(`tag "${tag}" is not of the form vX.Y.Z`)
    else if (m[1] !== first) problems.push(`tag ${tag} does not match version ${first}`)
  }
  return problems
}

/**
 * What the updater of an installed app will read. latest.yml: the version, file name and SHA-512 of the
 * installer. app-update.yml, inside the app: where to look. A mistake in either cannot be fixed by an update.
 */
export function checkFeed({ latest, appUpdate, version, sha512, hasBlockmap }) {
  const problems = []
  const value = (text, key) => new RegExp(`^[ -]*${key}: *'?([^'\\r\\n]+)'?\\s*$`, 'm').exec(text)?.[1]
  const file = `Stray-Setup-${version}.exe`
  if (value(latest, 'version') !== version)
    problems.push(`latest.yml is for ${value(latest, 'version')}, not ${version}`)
  for (const key of ['url', 'path'])
    if (value(latest, key) !== file) problems.push(`latest.yml has ${key} ${value(latest, key)}, expected ${file}`)
  for (const m of latest.matchAll(/sha512: *(\S+)/g))
    if (m[1] !== sha512) problems.push('latest.yml has another SHA-512 than the installer')
  if (!latest.includes('sha512:')) problems.push('latest.yml has no SHA-512')
  if (!hasBlockmap) problems.push(`${file}.blockmap is missing`)
  for (const [key, want] of [
    ['provider', 'github'],
    ['owner', 'Niikkk8'],
    ['repo', 'stray']
  ])
    if (value(appUpdate, key) !== want)
      problems.push(`app-update.yml has ${key} ${value(appUpdate, key)}, expected ${want}`)
  return problems
}

function readVersions() {
  const versions = {}
  for (const f of MANIFESTS) versions[f] = JSON.parse(readFileSync(join(root, f), 'utf8')).version
  // the version the app shows in Settings, About
  versions['packages/app/src/brand.ts'] = /APP_VERSION = '([^']*)'/.exec(
    readFileSync(join(root, 'packages/app/src/brand.ts'), 'utf8')
  )?.[1]
  return versions
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  if (process.argv[2] === 'notes') {
    const section = changelogSection(changelog, process.argv[3] ?? '')
    if (!section) {
      console.error(`no changelog section for ${process.argv[3]}`)
      process.exit(1)
    }
    console.log(section)
  } else if (process.argv[2] === 'feed') {
    const [version, dir] = [process.argv[3] ?? '', resolve(process.argv[4] ?? '')]
    const installer = join(dir, `Stray-Setup-${version}.exe`)
    const problems = checkFeed({
      latest: readFileSync(join(dir, 'latest.yml'), 'utf8'),
      appUpdate: readFileSync(join(dir, 'win-unpacked/resources/app-update.yml'), 'utf8'),
      version,
      sha512: createHash('sha512').update(readFileSync(installer)).digest('base64'),
      hasBlockmap: existsSync(`${installer}.blockmap`)
    })
    for (const p of problems) console.error(`update feed: ${p}`)
    if (problems.length) process.exit(1)
    console.log(`update feed: ok (${version})`)
  } else {
    const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME
    const problems = checkRelease({
      versions: readVersions(),
      changelog,
      tag: tag && TAG.test(tag) ? tag : process.argv[2]
    })
    if (problems.length) {
      for (const p of problems) console.error(`release check: ${p}`)
      process.exit(1)
    }
    console.log(`release check: ok (${Object.values(readVersions())[0]}${tag ? `, ${tag}` : ''})`)
  }
}
