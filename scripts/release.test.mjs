import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changelogSection, checkFeed, checkRelease } from './release.mjs'

const changelog = `# Changelog

## [Unreleased]

## [0.2.0] - 2027-01-02

### Added

- Two things.

## [0.1.0] - 2026-12-19

First release.

[Unreleased]: https://example.invalid/compare
[0.1.0]: https://example.invalid/tag
`

test('changelogSection returns one version without its neighbours or the link references', () => {
  assert.equal(changelogSection(changelog, '0.2.0'), '### Added\n\n- Two things.')
  assert.equal(changelogSection(changelog, '0.1.0'), 'First release.')
  assert.equal(changelogSection(changelog, '0.3.0'), null)
})

test('a consistent release has no problems', () => {
  assert.deepEqual(checkRelease({ versions: { a: '0.2.0', b: '0.2.0' }, changelog, tag: 'v0.2.0' }), [])
})

test('mismatched versions, a missing entry and a bad tag are each reported', () => {
  const p = checkRelease({ versions: { a: '0.3.0', b: '0.2.0' }, changelog, tag: 'release-0.3.0' })
  assert.equal(p.length, 3)
  assert.match(p[0], /b has version 0.2.0/)
  assert.match(p[1], /no "## \[0.3.0\]/)
  assert.match(p[2], /not of the form/)
})

test('a tag for another version is refused', () => {
  const p = checkRelease({ versions: { a: '0.1.0' }, changelog, tag: 'v0.2.0' })
  assert.deepEqual(p, ['tag v0.2.0 does not match version 0.1.0'])
})

test('the update feed must describe the installer that was built, and point at this repository', () => {
  const good = {
    latest: `version: 0.2.0
files:
  - url: Stray-Setup-0.2.0.exe
    sha512: abc+/==
    size: 5
path: Stray-Setup-0.2.0.exe
sha512: abc+/==
releaseDate: '2027-01-02T00:00:00.000Z'
`,
    appUpdate: 'owner: Niikkk8\nrepo: stray\nprovider: github\nupdaterCacheDirName: x\n',
    version: '0.2.0',
    sha512: 'abc+/==',
    hasBlockmap: true
  }
  assert.deepEqual(checkFeed(good), [])
  assert.equal(checkFeed({ ...good, version: '0.2.1' }).length, 3)
  assert.equal(checkFeed({ ...good, sha512: 'other' }).length, 2)
  assert.equal(checkFeed({ ...good, latest: '' }).length, 4)
  assert.equal(checkFeed({ ...good, hasBlockmap: false }).length, 1)
  assert.equal(checkFeed({ ...good, appUpdate: good.appUpdate.replace('stray', 'other') }).length, 1)
})
