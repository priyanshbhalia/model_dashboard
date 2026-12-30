import { atom, read, update } from 'claude-code'
import type { EngineInterface, PermissionRequestDecision, Register, UiOpenResult } from 'claude-code'

import type { Agent, Ask, Office, Place } from '../types'
import { drawOffice, statusOf } from './scene'

const PANE = 'agent-playground'
const TITLE = 'Agent Playground'
const MAIN = 'main'
// A next request can appear where the last button was: a double click must not approve it unseen.
const SETTLE_MS = 700

const office = atom({ plugin: 'agent-playground', key: 'office' } as const, { agents: [], asks: [], answeredAt: 0 } as Office, {
  shape: 'office-1',
})

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'agent'

const describe = (tool: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>
  const file = typeof i.file_path === 'string' ? baseName(i.file_path) : undefined
  const what = i.description ?? file ?? i.command ?? i.pattern ?? i.url ?? i.query
  return (what ? `${tool}: ${String(what)}` : tool).slice(0, 200)
}

/** Changes one agent, adding it on first sight, and walks it to where it now belongs. */
const change = async ($: EngineInterface, id: string, patch: Partial<Agent>, edit: (o: Office) => Office = o => o) => {
  const now = await $.clock.now()
  await update($, office, before => {
    const o = edit(before)
    let old = o.agents.find(a => a.id === id)
    if (!old) {
      let slot = 0
      while (o.agents.some(a => a.slot === slot)) slot++
      old = { id, name: id === MAIN ? 'Claude' : 'subagent', task: '', doing: '', isWorking: true, slot, place: 'desk', from: 'door', movedAt: now }
    }
    const next = { ...old, ...patch }
    const place: Place = o.asks.some(a => a.agentId === id) ? 'front' : next.isWorking ? 'desk' : 'charger'
    if (place !== next.place) Object.assign(next, { place, from: old.from === 'door' && old.movedAt === now ? 'door' : old.place, movedAt: now })
    return { ...o, agents: [...o.agents.filter(a => a.id !== id), next].sort((a, b) => a.slot - b.slot) }
  })
}

/** Drops requests that were settled elsewhere (Claude's own dialog, an interrupt) and closes their panes. */
const settle = async ($: EngineInterface, id: string, patch: Partial<Agent>, isSettled: (a: Ask) => boolean = () => true) => {
  const gone = (await read($, office)).asks.filter(a => a.agentId === id && isSettled(a))
  await change($, id, patch, o => ({ ...o, asks: o.asks.filter(a => !gone.some(g => g.id === a.id)) }))
  for (const ask of gone) await $.ui.close({ id: ask.id })
}

const finish = ($: EngineInterface, e: { agent_id?: string; tool_name: string; tool_input: unknown }) => {
  const input = JSON.stringify(e.tool_input)
  return settle(
    $,
    e.agent_id ?? MAIN,
    { doing: '' },
    a => a.tool === e.tool_name && (a.tool === 'AskUserQuestion' || JSON.stringify(a.input) === input),
  )
}

type Question = { question: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'playground', description: 'Agent Playground pane kholo' })
    // Nobody waits on requests from before a reload any more.
    await update($, office, o => ({ ...o, asks: [] }))
    await change($, MAIN, { name: baseName(e.cwd), isWorking: false })
    void $.ui.open({ id: PANE, title: TITLE })
    return next(e)
  })

  on('command.run', { command: 'playground' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Agent Playground khul gaya.' }
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    // A background agent's report starts a turn too, and is no new task. Open requests stay: a message can arrive mid-turn.
    const task = e.source === 'system' || e.prompt.startsWith('<task-notification>') ? {} : { task: e.prompt.slice(0, 300) }
    await change($, MAIN, { ...task, doing: '', isWorking: true })
    return next(e)
  })
  on('classic.Stop', async ($, e, next) => {
    await settle($, MAIN, { doing: (e.last_assistant_message ?? '').slice(0, 300), isWorking: false })
    return next(e)
  })
  on('classic.Interrupt', async ($, e, next) => {
    await settle($, MAIN, { doing: 'Roka gaya', isWorking: false })
    return next(e)
  })

  on('classic.SubagentStart', async ($, e, next) => {
    const task = (await $.agent.list()).find(a => a.id === e.agent_id)?.description ?? ''
    await change($, e.agent_id, { name: e.agent_type || 'subagent', task })
    return next(e)
  })
  on('classic.SubagentStop', async ($, e, next) => {
    await settle($, e.agent_id, {})
    await update($, office, o => ({ ...o, agents: o.agents.filter(a => a.id !== e.agent_id) }))
    return next(e)
  })

  // Only watches: the verdict is always the one beneath.
  on('tool.check', async ($, e, next) => {
    if (e.tool_use_id) await change($, e.agentId ?? MAIN, { doing: describe(e.tool, e.input), isWorking: true })
    return next(e)
  })
  // shortcut: a command allowed in Claude's own dialog stays at the line until it finishes, fix if an event for that answer appears.
  on('classic.PostToolUse', async ($, e, next) => {
    await finish($, e)
    return next(e)
  })
  on('classic.PostToolUseFailure', async ($, e, next) => {
    await finish($, e)
    return next(e)
  })
  on('classic.PermissionDenied', async ($, e, next) => {
    await finish($, e)
    return next(e)
  })

  on('classic.PermissionRequest', async ($, e, next) => {
    const agentId = e.agent_id ?? MAIN
    const ask: Ask = {
      id: `ask-${crypto.randomUUID()}`,
      agentId,
      tool: e.tool_name,
      input: (e.tool_input ?? {}) as Record<string, unknown>,
      cwd: e.cwd,
      at: await $.clock.now(),
    }
    await change($, agentId, {}, o => ({ ...o, asks: [...o.asks, ask] }))
    const closed: UiOpenResult = await $.ui.open({ id: ask.id, title: 'Permission chahiye', wait: true })
    const decision = closed.isPlaced ? (closed.value as PermissionRequestDecision | undefined) : undefined
    // Closed without an answer: Claude's own dialog is still up, so the agent keeps standing at the line.
    if (!decision) return next(e)
    const now = await $.clock.now()
    await change($, agentId, {}, o => ({ ...o, answeredAt: now, asks: o.asks.filter(a => a.id !== ask.id) }))
    return { decision }
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    const o = await read($, office)
    const ask = o.asks.find(a => a.id === e.requestId)
    if (!ask && e.requestId !== PANE) return next(e)
    const { Box, Text, Button, Input, Code } = $.ui.resolve(e)
    const now = await $.clock.now()

    let scene = null
    if (e.surface !== 'terminal') {
      const { Svg } = $.ui.resolve(e)
      scene = <Svg source={drawOffice(o.agents, now)} alt={`Office: ${o.agents.map(a => `${a.name}, ${statusOf(a)}`).join('; ')}`} isInteractive />
    }

    if (!ask)
      return (
        <Box flexDirection="column" gap={1}>
          {scene}
          {o.agents.map(a => (
            <Box flexDirection="column">
              <Text bold color={a.place === 'front' ? 'warning' : undefined}>{`${a.name}: ${statusOf(a)}`}</Text>
              {a.task && <Text maxLines={2}>{`Task: ${a.task}`}</Text>}
              {!a.isWorking && a.doing && <Text dimColor maxLines={3}>{a.doing}</Text>}
            </Box>
          ))}
        </Box>
      )

    const answer = async (decision: PermissionRequestDecision) => {
      const { answeredAt } = await read($, office)
      if ((await $.clock.now()) - Math.max(ask.at, answeredAt) < SETTLE_MS) return
      await $.ui.close({ id: ask.id, value: decision })
    }
    const name = o.agents.find(a => a.id === ask.agentId)?.name ?? 'Agent'

    if (ask.tool === 'AskUserQuestion') {
      const questions = (ask.input.questions ?? []) as Question[]
      const only = questions.length === 1 && !questions[0]?.multiSelect ? questions[0] : undefined
      const reply = (text: string) =>
        only && text.trim() ? answer({ behavior: 'allow', updatedInput: { ...ask.input, answers: { [only.question]: text.trim() } } }) : undefined
      return (
        <Box flexDirection="column" gap={1}>
          {scene}
          <Text bold>{`${name} aapse pooch raha hai`}</Text>
          {questions.map(q => (
            <Text>{q.question}</Text>
          ))}
          {only ? null : <Text dimColor>Iska jawab chat mein Claude ke question card se do.</Text>}
          {only?.options?.map((option, i) => (
            <Box flexDirection="column">
              <Button key={`option-${i}`} label={option.label} onPress={() => reply(option.label)} />
              {option.description && <Text dimColor>{option.description}</Text>}
            </Box>
          ))}
          {only && <Input key="own" placeholder="Ya apna jawab likho" submitLabel="bhejo" onSubmit={text => reply(text)} />}
        </Box>
      )
    }

    const { command, plan, description, ...rest } = ask.input
    const main = command ?? plan
    return (
      <Box flexDirection="column" gap={1}>
        {scene}
        <Text bold>{`${name} ko permission chahiye: ${ask.tool}`}</Text>
        {description ? <Text>{String(description)}</Text> : null}
        <Text dimColor>{`Folder: ${ask.cwd}`}</Text>
        {main === undefined ? null : <Code source={String(main)} />}
        {main === undefined || Object.keys(rest).length > 0 ? <Code source={JSON.stringify(rest, null, 2)} language="json" /> : null}
        <Box gap={1}>
          <Button key="allow" variant="primary" label="Allow karo" onPress={() => answer({ behavior: 'allow' })} />
          <Button key="deny" label="Mana karo" onPress={() => answer({ behavior: 'deny', message: 'User ne Agent Playground se mana kiya.' })} />
        </Box>
        <Input
          key="reason"
          placeholder="Mana karne ki wajah ya naya instruction"
          submitLabel="mana karo"
          onSubmit={text => answer({ behavior: 'deny', message: text.trim() || 'User ne Agent Playground se mana kiya.' })}
        />
      </Box>
    )
  })
}
