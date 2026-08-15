/**
 * Host-side workspace-file search for `@path` mentions. Traversal is local
 * process I/O over the workspace directory; matching is a case-insensitive
 * character-subsequence fuzzy match against the workspace-relative path.
 * @module @deepseek-ai/dsh-host-apiproxy/file-mention-search
 */

import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { FileSearchMatch, FileSearchResult } from './api/host.ts'

/** Maximum matches returned by one host.searchFiles call. */
export const FILE_SEARCH_RESULT_LIMIT = 20

/** Maximum workspace entries inspected by one search (files and directories). */
export const FILE_SEARCH_VISIT_LIMIT = 5_000

/** Directory names never entered by a mention search; workspace files there are not candidate paths. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.bzr',
  '.jj',
  '.sl',
])

interface ScoredMatch {
  match: FileSearchMatch
  score: number
}

/**
 * Score one workspace-relative path against a fuzzy query, or return
 * `undefined` when the query's characters do not appear in order. Basename
 * substring hits outrank path-only subsequence hits; contiguous matched runs
 * and matches at path-segment starts score higher, while longer and deeper
 * paths score lower.
 * @param relativePath - workspace-relative slash path.
 * @param query - non-empty query text.
 * @returns the relevance score, or `undefined` for no subsequence match.
 */
export function fuzzyScore(relativePath: string, query: string): number | undefined {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return undefined
  const haystack = relativePath.toLowerCase()
  const positions: number[] = []
  let cursor = 0
  for (const char of needle) {
    const at = haystack.indexOf(char, cursor)
    if (at === -1) return undefined
    positions.push(at)
    cursor = at + 1
  }
  const first = positions[0]
  /* v8 ignore next 2 -- the loop only exits after finding every query character, so a non-empty
     needle always has a first position. */
  if (first === undefined) return undefined
  const segments = relativePath.split('/')
  const basename = relativePath.slice(relativePath.lastIndexOf('/') + 1).toLowerCase()
  const dot = basename.indexOf('.')
  const stem = dot === -1 ? basename : basename.slice(0, dot)
  let score = 2_000 - haystack.length - first * 2 - Math.max(0, segments.length - 1) * 12
  if (stem === needle) score += 8_000
  if (basename.startsWith(needle)) score += 5_000
  if (basename.includes(needle)) score += 10_000
  let previous = first
  for (const position of positions.slice(1)) {
    if (position === previous + 1) score += 12
    previous = position
  }
  for (const position of positions) {
    if (position === 0 || haystack[position - 1] === '/') score += 6
  }
  return score
}

/**
 * Walk one workspace directory for files whose workspace-relative path
 * matches `query`. Symlinked directories are not followed (they can escape
 * the workspace), symlinked files are admitted under their in-workspace
 * path, and unreadable subtrees are skipped so one broken directory does
 * not hide the rest of the workspace. Results are sorted by
 * {@link fuzzyScore}, then path, and bounded by
 * {@link FILE_SEARCH_RESULT_LIMIT}; `truncated` reports an early stop.
 * @param path - absolute workspace directory.
 * @param query - fuzzy file-name query.
 * @param signal - cancellation; aborts between directory reads.
 * @param visitLimit - entry inspection bound; defaults to {@link FILE_SEARCH_VISIT_LIMIT}.
 * @returns the bounded, relevance-sorted matches.
 */
export async function searchWorkspaceFiles(
  path: string,
  query: string,
  signal?: AbortSignal,
  visitLimit: number = FILE_SEARCH_VISIT_LIMIT,
): Promise<FileSearchResult> {
  signal?.throwIfAborted()
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return { matches: [], truncated: false }
  if (!isAbsolute(path)) {
    throw new Error(`file mention search requires an absolute workspace path, received "${path}"`)
  }
  const root = resolve(path)
  signal?.throwIfAborted()
  const rootInfo = await stat(root)
  signal?.throwIfAborted()
  if (!rootInfo.isDirectory()) {
    throw new Error(`file mention search root is not a directory: ${root}`)
  }

  const scored: ScoredMatch[] = []
  let visited = 0
  let truncated = false

  const walk = async (directory: string, relativeDirectory: string): Promise<void> => {
    signal?.throwIfAborted()
    let dirents
    try {
      dirents = await readdir(directory, { withFileTypes: true, encoding: 'utf8' })
    /* v8 ignore start -- needs a permission or filesystem fault after the parent directory listed successfully. */
    } catch {
      // One unreadable subtree (EACCES/EPERM or a vanished directory) is not
      // candidate territory; the remaining workspace still yields matches.
      return
    }
    /* v8 ignore stop */
    signal?.throwIfAborted()
    dirents.sort((left, right) => left.name.localeCompare(right.name))
    for (const dirent of dirents) {
      if (truncated) return
      signal?.throwIfAborted()
      if (dirent.isDirectory() && SKIPPED_DIRECTORIES.has(dirent.name)) continue
      visited += 1
      if (visited > visitLimit) {
        truncated = true
        return
      }
      const childPath = join(directory, dirent.name)
      const childRelative = relativeDirectory === '' ? dirent.name : `${relativeDirectory}/${dirent.name}`
      if (dirent.isDirectory()) {
        await walk(childPath, childRelative)
        continue
      }
      if (dirent.isFile()) {
        addMatch(childPath, childRelative)
        continue
      }
      /* v8 ignore start -- the false path needs platform special files (FIFO/socket); broken-link
         faults cannot be created portably. Symlink behavior itself is exercised directly. */
      if (dirent.isSymbolicLink()) {
        try {
          const linked = await stat(childPath)
          // A directory symlink can escape the workspace, so only file links
          // become candidates; their prompt path stays the in-workspace link.
          if (linked.isFile()) addMatch(childPath, childRelative)
        } catch {
          // Broken or unreadable symlink: not a selectable file.
        }
      }
      /* v8 ignore stop */
    }
  }

  const addMatch = (filePath: string, relativePath: string): void => {
    const score = fuzzyScore(relativePath, needle)
    if (score === undefined) return
    scored.push({ match: { path: filePath, relativePath }, score })
  }

  await walk(root, '')
  scored.sort((left, right) => right.score - left.score || left.match.relativePath.localeCompare(right.match.relativePath))
  return {
    matches: scored.slice(0, FILE_SEARCH_RESULT_LIMIT).map(scoredMatch => scoredMatch.match),
    truncated,
  }
}
