export type Place = 'desk' | 'charger' | 'front'

export type Agent = {
  id: string
  name: string
  task: string
  doing: string
  isWorking: boolean
  /** Another Claude session of the person's, by its page on claude.ai. */
  url?: string
  /** Another session that stopped to ask the person something. */
  isBlocked?: boolean
  /** Its rank in the office, kept while it lives. */
  slot: number
  place: Place
  from: Place | 'door'
  movedAt: number
}

export type Ask = {
  /** The id of the pane that asks. */
  id: string
  agentId: string
  tool: string
  input: Record<string, unknown>
  cwd: string
  at: number
}

export type Office = {
  agents: Agent[]
  asks: Ask[]
  answeredAt: number
  /** Whose call last needed a decision. */
  lastAsker: string
  /** Who stands at the line while Claude's own dialog is up. */
  waiting: string | null
  /** Why the person's other sessions could not be read, if so. */
  othersError: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'agent-playground': { office: Shaped<Office> }
  }
}
