/**
 * Workspace-file `@` source behavior: local no-call answers for blank
 * queries and session-less scopes, candidate projection from the runtime
 * search result, and pick-to-absolute-path replacement.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ClientSessionContext, InputTriggerPick } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { createFileMentionSource } from '../src/client/file-mention.ts'

const session: ClientSessionContext = { sessionId: 's1' as never }
const signal = new AbortController().signal

function pick(name: string, description?: string): InputTriggerPick {
  return {
    candidate: { name, ...description === undefined ? {} : { description } },
    session,
    position: 'inline',
    via: 'menu',
    span: { start: 0, end: 2, draftRev: 1 },
  }
}

describe('createFileMentionSource', () => {
  it('declares the files group above the default trigger groups', () => {
    const source = createFileMentionSource({
      sessionCwd: () => undefined,
      search: vi.fn(),
    })
    expect(source.trigger).toBe('@')
    expect(source.name).toBe('files')
    expect(source.order).toBe(-1)
  })

  it('answers a blank query locally without searching', async () => {
    const search = vi.fn()
    const source = createFileMentionSource({ sessionCwd: () => '/w', search })
    await expect(source.candidates(session, {
      query: '   ', position: 'leading', signal,
    })).resolves.toEqual([])
    expect(search).not.toHaveBeenCalled()
  })

  it('is candidate-less when the session has no workspace cwd', async () => {
    const search = vi.fn()
    const source = createFileMentionSource({ sessionCwd: () => undefined, search })
    await expect(source.candidates(session, {
      query: 'read', position: 'inline', signal,
    })).resolves.toEqual([])
    expect(search).not.toHaveBeenCalled()
  })

  it('forwards the trimmed query, cwd, and signal to the workspaces search', async () => {
    const search = vi.fn(async () => ({ matches: [], truncated: false }))
    const source = createFileMentionSource({ sessionCwd: () => '/w', search })
    await source.candidates(session, { query: ' read ', position: 'inline', signal })
    expect(search).toHaveBeenCalledWith('/w', 'read', signal)
  })

  it('projects relative paths as row names and absolute paths as descriptions', async () => {
    const source = createFileMentionSource({
      sessionCwd: () => '/w',
      search: async () => ({
        matches: [
          { path: '/w/src/read.ts', relativePath: 'src/read.ts' },
          { path: '/w/README.md', relativePath: 'README.md' },
        ],
        truncated: false,
      }),
    })
    await expect(source.candidates(session, {
      query: 'read', position: 'inline', signal,
    })).resolves.toEqual([
      { name: 'src/read.ts', description: '/w/src/read.ts' },
      { name: 'README.md', description: '/w/README.md' },
    ])
  })

  it('replaces the token with the absolute path and one trailing space', () => {
    const source = createFileMentionSource({ sessionCwd: () => '/w', search: vi.fn() })
    expect(source.onPick(pick('src/read.ts', '/w/src/read.ts'))).toEqual({
      text: '/w/src/read.ts ',
    })
    expect(source.onPick(pick('README.md'))).toEqual({ text: 'README.md ' })
  })
})
