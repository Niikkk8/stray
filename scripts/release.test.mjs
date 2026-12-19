import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changelogSection, checkRelease } from './release.mjs'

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
