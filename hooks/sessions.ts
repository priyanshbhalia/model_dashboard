import type { EngineInterface, McpToolResult } from 'claude-code'

const RECENT_MS = 3 * 24 * 60 * 60 * 1000

type Session = {
  id: string
  title?: string
  session_status?: string
  status_bucket?: string
  updated_at?: string
  task_summary?: string
  post_turn_summary?: { recent_action?: string; needs_action?: string }
}

export type Other = { id: string; name: string; doing: string; isWorking: boolean; isBlocked: boolean; url: string }

/** The JSON inside the text the server answers with (it wraps it in a tag and may add a note after). */
const parse = (result: McpToolResult): { ccr?: { id?: string; data?: Session[] } } => {
  const text = result.content.map(block => ('text' in block && typeof block.text === 'string' ? block.text : '')).find(t => t.includes('"ccr"')) ?? ''
  if (result.isError || !text) throw new Error('no session list')
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
}

export async function ownId($: EngineInterface): Promise<string | undefined> {
  return parse(await $.mcp.call('claude-code-remote', 'get_session')).ccr?.id
}

/** The person's other sessions, in the cloud and on their computers: at work, waiting on them, or lately idle. */
export async function otherSessions($: EngineInterface, own: string | undefined, now: number): Promise<Other[]> {
  // shortcut: reads the newest 100 sessions, page with after_id if someone runs more than that at once.
  const list = parse(await $.mcp.call('claude-code-remote', 'list_sessions', { mine: true, limit: 100 })).ccr?.data ?? []
  return list
    .filter(s => s.id !== own && s.session_status !== 'SESSION_STATUS_ARCHIVED')
    .map(s => ({
      id: s.id,
      name: s.title || 'Claude',
      isWorking: s.status_bucket === 'SESSION_STATUS_BUCKET_WORKING',
      isBlocked: s.status_bucket === 'SESSION_STATUS_BUCKET_BLOCKED',
      doing: s.task_summary ?? s.post_turn_summary?.needs_action ?? s.post_turn_summary?.recent_action ?? '',
      url: `https://claude.ai/code/${s.id}`,
      updated: Date.parse(s.updated_at ?? ''),
    }))
    .filter(s => s.isWorking || now - s.updated < RECENT_MS)
    .map(({ updated, ...s }) => s)
}
