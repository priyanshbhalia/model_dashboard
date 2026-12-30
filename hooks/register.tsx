import { atom, read, update } from 'claude-code'
import type { EngineInterface, PermissionRequestDecision, Register, UiOpenResult } from 'claude-code'

import type { Agent, Ask, Office, Place } from '../types'
import { drawOffice, statusOf } from './scene'
import { otherSessions, ownId } from './sessions'

const PANE = 'agent-playground'
const TITLE = 'Agent Playground'
const MAIN = 'main'
// A next request can appear where the last button was: a double click must not approve it unseen.
const SETTLE_MS = 700
const POLL_MS = 15_000

const office = atom({ plugin: 'agent-playground', key: 'office' } as const, { agents: [], asks: [], answeredAt: 0, lastAsker: MAIN, waiting: null, othersError: null } as Office, {
  shape: 'office-3',
})

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'agent'

const describe = (tool: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>
  const file = typeof i.file_path === 'string' ? baseName(i.file_path) : undefined
  const what = i.description ?? file ?? i.command ?? i.pattern ?? i.url ?? i.query
  return (what ? `${tool}: ${String(what)}` : tool).slice(0, 200)
}

/** Edits the office, then walks every agent to where it now belongs. */
const edit = async ($: EngineInterface, fn: (o: Office, now: number) => Office) => {
  const now = await $.clock.now()
  await update($, office, before => {
    const o = fn(before, now)
    return {
      ...o,
      agents: o.agents.map(a => {
        const isAsking = a.isBlocked || o.waiting === a.id || o.asks.some(ask => ask.agentId === a.id)
        const place: Place = isAsking ? 'front' : a.isWorking ? 'desk' : 'charger'
        return place === a.place ? a : { ...a, place, from: a.place, movedAt: now }
      }),
    }
  })
}

const change = ($: EngineInterface, id: string, patch: Partial<Agent>) =>
  edit($, o => ({ ...o, agents: o.agents.map(a => (a.id === id ? { ...a, ...patch } : a)) }))

type Newcomer = Pick<Agent, 'id' | 'name' | 'isWorking'> & Partial<Agent>

const seat = (agents: Agent[], who: Newcomer, now: number): Agent[] => {
  if (agents.some(a => a.id === who.id)) return agents
  let slot = 0
  while (agents.some(a => a.slot === slot)) slot++
  const place: Place = who.isBlocked ? 'front' : who.isWorking ? 'desk' : 'charger'
  return [...agents, { task: '', doing: '', ...who, slot, place, from: 'door' as const, movedAt: now }].sort((a, b) => a.slot - b.slot)
}

const join = ($: EngineInterface, who: Newcomer) => edit($, (o, now) => ({ ...o, agents: seat(o.agents, who, now) }))

/** Brings the office in line with the person's other sessions. */
const syncOthers = async ($: EngineInterface, own: string | undefined) => {
  const others = await otherSessions($, own, await $.clock.now())
  await edit($, (o, now) => {
    const known = o.agents
      .filter(a => !a.url || others.some(s => s.id === a.id))
      .map(a => ({ ...a, ...others.find(s => s.id === a.id) }))
    return { ...o, othersError: null, agents: others.reduce((agents, s) => seat(agents, s, now), known) }
  })
}

type Question = { question: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'playground', description: 'Agent Playground pane kholo' })
    // Nobody waits on requests from before a reload any more.
    await edit($, o => ({ ...o, asks: [], waiting: null }))
    await join($, { id: MAIN, name: baseName(e.cwd), isWorking: false })
    void $.ui.open({ id: PANE, title: TITLE })

    let own: string | undefined
    const poll = async () => {
      // Nobody is looking: ask nothing.
      if (!(await $.ui.panes()).some(p => p.id === PANE && p.isPlaced)) return
      try {
        own ??= await ownId($)
        await syncOthers($, own)
      } catch (error) {
        await edit($, o => ({ ...o, othersError: String(error).slice(0, 200) }))
      }
    }
    $.clock.after(1000, () => void poll())
    $.clock.every(POLL_MS, () => void poll())
    return next(e)
  })

  on('command.run', { command: 'playground' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Agent Playground khul gaya.' }
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      // A background agent's report starts a turn too, and is no new task.
      const isTask = e.text && !e.text.startsWith('<task-notification>')
      await change($, MAIN, { ...(isTask ? { task: e.text.slice(0, 300) } : {}), doing: '', isWorking: true })
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    if (e.agentId) await edit($, o => ({ ...o, agents: o.agents.filter(a => a.id !== e.agentId) }))
    else await change($, MAIN, { doing: e.answer.replace(/[*`#]/g, '').slice(0, 300), isWorking: false })
    return next(e)
  })
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.agentId) await join($, { id: started.agentId, name: e.subagentType || 'subagent', task: e.description ?? '', isWorking: true })
    return started
  })

  // Only watches: the verdict is always the one beneath.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (e.tool_use_id) {
      const id = e.agentId ?? MAIN
      await change($, id, { doing: describe(e.tool, e.input), isWorking: true })
      if (verdict.decision === 'ask') await edit($, o => ({ ...o, lastAsker: id }))
    }
    return verdict
  })

  // shortcut: Claude says that it waits, not for whom, so of several waiting at once only the last asker walks up.
  on('session.state', async ($, e, next) => {
    const isAsking = e.waitingFor === 'permission prompt' || e.waitingFor === 'input needed'
    const settled = e.status === 'waiting' ? [] : (await read($, office)).asks
    await edit($, o => ({
      ...o,
      waiting: isAsking ? (o.agents.some(a => a.id === o.lastAsker) ? o.lastAsker : MAIN) : null,
      asks: o.asks.filter(a => !settled.some(s => s.id === a.id)),
    }))
    // Answered in Claude's own dialog, or stopped: nothing is left to press here.
    for (const ask of settled) await $.ui.close({ id: ask.id })
    return next(e)
  })

  // On a Team or Enterprise account Claude keeps this event from a personal mod: there the chat's dialog alone answers.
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
    await edit($, o => ({ ...o, asks: [...o.asks, ask] }))
    const closed: UiOpenResult = await $.ui.open({ id: ask.id, title: 'Permission chahiye', wait: true })
    const decision = closed.isPlaced ? (closed.value as PermissionRequestDecision | undefined) : undefined
    // Closed without an answer: Claude's own dialog is still up, so the agent keeps standing at the line.
    if (!decision) return next(e)
    await edit($, (o, now) => ({ ...o, waiting: null, answeredAt: now, asks: o.asks.filter(a => a.id !== ask.id) }))
    return { decision }
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    const o = await read($, office)
    const ask = o.asks.find(a => a.id === e.requestId)
    if (!ask && e.requestId !== PANE) return next(e)
    const { Box, Text, Button, Input, Code, Link } = $.ui.resolve(e)
    const now = await $.clock.now()

    let scene = null
    if (e.surface !== 'terminal') {
      const { Svg } = $.ui.resolve(e)
      scene = <Svg {...drawOffice(o.agents, now, e.props.bodyColumns)} alt={`Office: ${o.agents.map(a => `${a.name}, ${statusOf(a)}`).join('; ')}`} isInteractive />
    }

    if (!ask)
      return (
        <Box flexDirection="column" gap={1}>
          {scene}
          {o.waiting && o.asks.length === 0 ? <Text bold color="warning">Jawab chat mein Claude ke dialog se do.</Text> : null}
          {o.othersError ? <Text dimColor>{`Baaki sessions nahi dikh rahe: ${o.othersError}`}</Text> : null}
          {(['front', 'desk', 'charger'] as const).flatMap(place => o.agents.filter(a => a.place === place)).map(a => (
            <Box flexDirection="column">
              <Text bold color={a.place === 'front' ? 'warning' : undefined}>{`${a.name}: ${statusOf(a)}`}</Text>
              {a.task && <Text maxLines={2}>{`Task: ${a.task}`}</Text>}
              {!a.isWorking && a.doing && <Text dimColor maxLines={3}>{a.doing}</Text>}
              {a.url && a.place !== 'charger' && <Link href={a.url} label="Yeh session kholo" />}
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
