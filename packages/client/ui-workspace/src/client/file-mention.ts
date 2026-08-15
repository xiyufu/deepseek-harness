/**
 * Workspace-file `@` trigger source. Candidates are fuzzy matches under the
 * addressed session's cwd; the row shows the workspace-relative path and the
 * pick inserts the absolute host path.
 */
import type {
  ClientSessionContext, InputTriggerSource,
} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { FileSearchResult } from '@deepseek-ai/dsh-client-runtime/client'

/** Dependencies the file-mention source reads for each trigger interaction. */
export interface FileMentionDeps {
  /** Resolve one session's workspace directory; undefined leaves the source candidate-less. */
  sessionCwd(session: ClientSessionContext): string | undefined
  /** Fuzzy workspace-file search, forwarded through the runtime workspaces face. */
  search(path: string, query: string, signal?: AbortSignal): Promise<FileSearchResult>
}

/**
 * Build the `files` source for the input-trigger pipeline. A blank query is
 * answered locally with no candidates (the menu still opens for other `@`
 * sources); picks replace the typed token with the absolute path plus one
 * trailing space.
 * @param deps - session-cwd and search delegates.
 * @returns the frozen trigger-source object.
 */
export function createFileMentionSource(deps: FileMentionDeps): InputTriggerSource {
  return {
    trigger: '@',
    name: 'files',
    order: -1,
    async candidates(session, { query, signal }) {
      const trimmed = query.trim()
      if (trimmed.length === 0) return []
      const cwd = deps.sessionCwd(session)
      if (cwd === undefined) return []
      const result = await deps.search(cwd, trimmed, signal)
      return result.matches.map(match => ({
        name: match.relativePath,
        description: match.path,
      }))
    },
    onPick({ candidate }) {
      return { text: `${candidate.description ?? candidate.name} ` }
    },
  }
}
