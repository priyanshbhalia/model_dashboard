export type Place = 'desk' | 'charger' | 'front'

export type Agent = {
  id: string
  name: string
  task: string
  doing: string
  isWorking: boolean
  /** Its column and row in the office, kept while it lives. */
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

export type Office = { agents: Agent[]; asks: Ask[]; answeredAt: number }

declare module 'claude-code' {
  interface PluginState {
    'agent-playground': { office: Shaped<Office> }
  }
}
