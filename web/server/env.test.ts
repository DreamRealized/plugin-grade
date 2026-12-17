import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanSetting } from './env.js'

// regression: a client secret pasted into the `vercel env add` prompt kept the terminal's paste markers and a
// newline, and GitHub rejected it ("client_id and/or client_secret passed are incorrect").
test('strips whitespace, bracketed-paste markers and control characters', () => {
  assert.equal(cleanSetting('  abc123\n'), 'abc123')
  assert.equal(cleanSetting('\x1b[200~abc123\x1b[201~'), 'abc123')
  assert.equal(cleanSetting('abc\r\n'), 'abc')
  assert.equal(cleanSetting('a\tb'), 'ab')
})

test('keeps an ordinary value as it is', () => {
  assert.equal(cleanSetting('Ov23lipXN8qML7IWNYDo'), 'Ov23lipXN8qML7IWNYDo')
})

test('an unset or blank value stays empty', () => {
  assert.equal(cleanSetting(undefined), '')
  assert.equal(cleanSetting(' \n'), '')
})
