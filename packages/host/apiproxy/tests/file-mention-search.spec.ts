/**
 * host.searchFiles backend: fuzzy scoring and the bounded workspace walk.
 */
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fuzzyScore, searchWorkspaceFiles } from '../src/file-mention-search.ts'

async function workspace(files: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-file-mention-'))
  for (const file of files) {
    const target = join(root, file)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, 'fixture')
  }
  return root
}

describe('fuzzyScore', () => {
  it('scores case-insensitive character subsequences and refuses non-matches', () => {
    expect(fuzzyScore('src/Read.ts', 'read')).toBeTypeOf('number')
    expect(fuzzyScore('src/agent-loop.ts', 'agloop')).toBeTypeOf('number')
    expect(fuzzyScore('src/read.ts', 'zzz')).toBeUndefined()
    expect(fuzzyScore('src/read.ts', '   ')).toBeUndefined()
    expect(fuzzyScore('Makefile', 'make')).toBeTypeOf('number')
  })

  it('prefers basename matches over equally short path-only matches', () => {
    const basename = fuzzyScore('src/read.ts', 're')
    const pathOnly = fuzzyScore('re/plain.ts', 're')
    expect(basename).toBeDefined()
    expect(pathOnly).toBeDefined()
    expect(basename!).toBeGreaterThan(pathOnly!)
  })
})

describe('searchWorkspaceFiles', () => {
  it('answers a blank query without touching the filesystem', async () => {
    await expect(searchWorkspaceFiles('/definitely/missing', '   ')).resolves.toEqual({
      matches: [],
      truncated: false,
    })
  })

  it('requires an absolute workspace path', async () => {
    await expect(searchWorkspaceFiles('relative/path', 'read')).rejects.toThrow(/absolute workspace path/)
  })

  it('requires the workspace root to be a directory', async () => {
    const root = await workspace(['plain.txt'])
    await expect(searchWorkspaceFiles(join(root, 'plain.txt'), 'plain')).rejects.toThrow(/not a directory/)
  })

  it('returns relevance-sorted files while skipping VCS and dependency directories', async () => {
    const root = await workspace([
      'README.md',
      'src/read.ts',
      'notes/reader.md',
      'node_modules/pkg/read.ts',
      '.git/config',
    ])
    const result = await searchWorkspaceFiles(root, 'read')
    expect(result.truncated).toBe(false)
    expect(result.matches.map(match => match.relativePath)).toEqual([
      'src/read.ts',
      'README.md',
      'notes/reader.md',
    ])
    expect(result.matches[0]?.path).toBe(join(root, 'src/read.ts'))
  })

  it('reports truncation after the entry inspection bound and returns the bounded head', async () => {
    const root = await workspace(['file-a.txt', 'file-b.txt', 'file-c.txt'])
    const result = await searchWorkspaceFiles(root, 'file', undefined, 2)
    expect(result.truncated).toBe(true)
    expect(result.matches.map(match => match.relativePath)).toEqual([
      'file-a.txt',
      'file-b.txt',
    ])
  })

  it('propagates truncation from a child walk to the parent iteration', async () => {
    const root = await workspace([
      'dir/a-match.ts',
      'dir/b-match.ts',
      'z-match.ts',
    ])
    const result = await searchWorkspaceFiles(root, 'match', undefined, 2)
    expect(result.truncated).toBe(true)
    expect(result.matches.map(match => match.relativePath)).toEqual(['dir/a-match.ts'])
  })

  it('admits file symlinks and does not follow directory symlinks out of the workspace', async () => {
    if (process.platform === 'win32') return
    const root = await workspace(['target.txt'])
    const outside = await workspace(['escape.txt'])
    await symlink(join(root, 'target.txt'), join(root, 'link-target.ts'))
    await symlink(outside, join(root, 'outside'))
    const result = await searchWorkspaceFiles(root, 'target')
    expect(result.matches.map(match => match.relativePath)).toEqual([
      'target.txt',
      'link-target.ts',
    ])
    const escaping = await searchWorkspaceFiles(root, 'escape')
    expect(escaping.matches).toEqual([])
  })
})
