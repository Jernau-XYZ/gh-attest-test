#!/usr/bin/env node
// Build one .zapp archive (a gzip'd USTAR tar of the app files plus a generated
// zapp.json manifest) for delegated build-provenance.
//
//   node make-zapp.mjs <app-dir> <out-file>
//
// The manifest's `source` identity and monotonic `version` are read from the
// GitHub Actions environment (GITHUB_WORKFLOW_REF, GITHUB_RUN_NUMBER), which
// also drive the build-provenance attestation, so the attested artifact and the
// manifest describe the same workflow run.

import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const MANIFEST_PATH = 'zapp.json'
const MANIFEST_KIND = 'zodiac.zapp'
const ENTRYPOINT = 'index.html'
const BLOCK_SIZE = 512
const IGNORE = new Set(['node_modules', '.git'])
const enc = new TextEncoder()

// --- source + version from the CI environment --------------------------------

const WORKFLOW_REF =
  /^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/(\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml)@(refs\/(?:heads|tags)\/[A-Za-z0-9._/-]+)$/

function resolveSource(env) {
  const wr = env.GITHUB_WORKFLOW_REF
  if (!wr) throw new Error('GITHUB_WORKFLOW_REF is not set (run under GitHub Actions)')
  const m = WORKFLOW_REF.exec(wr)
  if (!m) throw new Error(`malformed GITHUB_WORKFLOW_REF: ${wr}`)
  return { repo: m[1], workflow: m[2], ref: m[3] }
}

function resolveVersion(env) {
  const raw = env.GITHUB_RUN_NUMBER
  if (raw === undefined) throw new Error('GITHUB_RUN_NUMBER is not set (run under GitHub Actions)')
  if (!/^[0-9]+$/.test(raw)) throw new Error(`version must be a positive integer: ${raw}`)
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`version must be a positive integer: ${raw}`)
  return n
}

// --- file collection ---------------------------------------------------------

async function collectFiles(baseDir) {
  const out = []
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || IGNORE.has(entry.name)) continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(abs)
      } else if (entry.isFile()) {
        const path = relative(baseDir, abs).split('\\').join('/')
        if (path === MANIFEST_PATH || path === 'AGENTS.md') continue
        out.push({ path, bytes: new Uint8Array(await readFile(abs)) })
      }
    }
  }
  await walk(baseDir)
  return out
}

// --- manifest ----------------------------------------------------------------

function serializeManifest(source, version) {
  const out = { v: 1, kind: MANIFEST_KIND, entrypoint: ENTRYPOINT, source, version }
  return enc.encode(`${JSON.stringify(out)}\n`)
}

// --- deterministic USTAR + gzip ---------------------------------------------

function writeString(block, offset, length, value) {
  const bytes = enc.encode(value)
  if (bytes.byteLength > length) throw new Error(`tar field too long: ${value}`)
  block.set(bytes, offset)
}

function writeOctal(block, offset, length, value) {
  const raw = value.toString(8)
  if (raw.length > length - 1) throw new Error(`tar numeric field too large: ${value}`)
  writeString(block, offset, length, raw.padStart(length - 1, '0') + '\0')
}

function isSafeTarPath(path) {
  if (!path || path.startsWith('/') || path.endsWith('/') || path.includes('\\')) return false
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function splitUstarPath(path) {
  if (enc.encode(path).byteLength <= 100) return { name: path, prefix: '' }
  const slashIndexes = [...path.matchAll(/\//g)].map((m) => m.index ?? -1).filter((i) => i > 0)
  for (let i = slashIndexes.length - 1; i >= 0; i--) {
    const slash = slashIndexes[i]
    const prefix = path.slice(0, slash)
    const name = path.slice(slash + 1)
    if (enc.encode(prefix).byteLength <= 155 && enc.encode(name).byteLength <= 100) {
      return { name, prefix }
    }
  }
  throw new Error(`tar path too long for ustar: ${path}`)
}

function headerFor(file) {
  if (!isSafeTarPath(file.path)) throw new Error(`unsafe tar path: ${file.path}`)
  const { name, prefix } = splitUstarPath(file.path)
  const block = new Uint8Array(BLOCK_SIZE)
  writeString(block, 0, 100, name)
  writeOctal(block, 100, 8, 0o644)
  writeOctal(block, 108, 8, 0)
  writeOctal(block, 116, 8, 0)
  writeOctal(block, 124, 12, file.bytes.byteLength)
  writeOctal(block, 136, 12, 0)
  block.fill(0x20, 148, 156)
  writeString(block, 156, 1, '0')
  writeString(block, 257, 6, 'ustar\0')
  writeString(block, 263, 2, '00')
  if (prefix) writeString(block, 345, 155, prefix)
  let checksum = 0
  for (const byte of block) checksum += byte
  writeString(block, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `)
  return block
}

function padLength(length) {
  const remainder = length % BLOCK_SIZE
  return remainder === 0 ? 0 : BLOCK_SIZE - remainder
}

function buildTar(files) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const seen = new Set()
  let total = BLOCK_SIZE * 2
  for (const file of sorted) {
    if (seen.has(file.path)) throw new Error(`duplicate tar path: ${file.path}`)
    seen.add(file.path)
    total += BLOCK_SIZE + file.bytes.byteLength + padLength(file.bytes.byteLength)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const file of sorted) {
    out.set(headerFor(file), offset)
    offset += BLOCK_SIZE
    out.set(file.bytes, offset)
    offset += file.bytes.byteLength + padLength(file.bytes.byteLength)
  }
  return out
}

function buildTarGz(files) {
  const gz = gzipSync(buildTar(files), { level: 9 })
  gz[4] = 0
  gz[5] = 0
  gz[6] = 0
  gz[7] = 0
  return new Uint8Array(gz.buffer, gz.byteOffset, gz.byteLength)
}

// --- main --------------------------------------------------------------------

async function main() {
  const [appDir, outFile] = process.argv.slice(2)
  if (!appDir || !outFile) {
    throw new Error('usage: node make-zapp.mjs <app-dir> <out-file>')
  }
  const absDir = resolve(appDir)
  const dirStat = await stat(absDir).catch(() => null)
  if (!dirStat?.isDirectory()) throw new Error(`${absDir} is not a directory`)
  const entry = await stat(join(absDir, ENTRYPOINT)).catch(() => null)
  if (!entry?.isFile()) throw new Error(`${absDir}/${ENTRYPOINT} not found (the app needs a root ${ENTRYPOINT})`)

  const source = resolveSource(process.env)
  const version = resolveVersion(process.env)
  const files = await collectFiles(absDir)
  const archive = buildTarGz([...files, { path: MANIFEST_PATH, bytes: serializeManifest(source, version) }])

  await writeFile(resolve(outFile), archive)
  console.log(
    `wrote ${outFile} (${(archive.byteLength / 1024).toFixed(1)} KB) — source ${source.repo} ` +
      `(${source.workflow}@${source.ref}) version ${version}`,
  )
}

main().catch((err) => {
  console.error(`make-zapp: ${err?.message ?? err}`)
  process.exit(1)
})
