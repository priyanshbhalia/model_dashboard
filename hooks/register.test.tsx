import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const pane = (requestId: string) =>
  ({
    plugin: 'agent-playground',
    component: 'Pane',
    requestId,
    surface: 'desktop',
    props: { title: 'x', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

const base = { session_id: 's', transcript_path: '/t', cwd: '/work/shop' }

const row = (id: string, title: string, bucket: string, more = {}) =>
  ({ id, title, session_status: 'SESSION_STATUS_IDLE', status_bucket: `SESSION_STATUS_BUCKET_${bucket}`, updated_at: '1970-01-01T00:00:00Z', ...more })
const LIST = `<other-session nonce="1">\n${JSON.stringify({
  ccr: {
    data: [
      row('me', 'Khud', 'WORKING'),
      row('s1', 'Tara', 'WORKING', { task_summary: 'Trend dekh rahi' }),
      row('s2', 'Dev', 'BLOCKED', { post_turn_summary: { needs_action: 'Voice key do' } }),
      row('s3', 'Purana', 'COMPLETED', { session_status: 'SESSION_STATUS_ARCHIVED' }),
    ],
  },
})}\n</other-session>`

/** Stands for the engine: a pane opened with `wait` resolves when it is closed. */
const engine = (on: On) => {
  const waiting = new Map<string, (value: unknown) => void>()
  on('command.register', () => ({ value: { command: 'playground' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', async (_, e) => {
    if (!e.wait) return { value: { isPlaced: true } }
    const value = await new Promise(resolve => waiting.set(e.id, resolve))
    return { value: { isPlaced: true, origin: { kind: 'plugin' }, value } }
  })
  on('ui.close', (_, e) => {
    waiting.get(e.id)?.(e.value)
    waiting.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [{ id: 'agent-playground', title: 'x', isShown: true, isFocused: false, isPlaced: true }] }))
  on('mcp.call', (_, e) => ({ value: { isError: false, content: [{ type: 'text', text: e.tool === 'get_session' ? '{"ccr":{"id":"me"}}' : LIST }] } }))
  on('classic.PermissionRequest', () => ({}))
  on('session.state', (_, e) => ({ status: e.status }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('agent.spawn', () => ({ model: 'm', agentId: 'a1' }))
  return waiting
}

const request = (tool_name: string, tool_input: unknown) =>
  ({ ...base, tool_name, tool_input }) as const

const opened = async (waiting: Map<string, unknown>) => {
  for (let i = 0; i < 200 && waiting.size === 0; i++) await Promise.resolve().then(() => undefined)
  const id = [...waiting.keys()][0]
  if (!id) throw new Error('no pane was opened for the request')
  return id
}

test('allow, deny with a reason, and an answer reach the agent', async ($, on) => {
  const clock = mock.clock(on)
  const waiting = engine(on)
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })

  let asked = $.classic.PermissionRequest(request('Bash', { command: 'rm x', dangerouslyDisableSandbox: true }))
  let ui = await $.ui.mount(pane(await opened(waiting)))
  // What is approved is shown whole, the flags beside the command too.
  expect((await ui.findAll({ type: 'Code' })).length).toBe(2)
  await ui.press({ key: 'allow' })
  expect(waiting.size).toBe(1) // too soon after it appeared: ignored
  await clock.advance(1000)
  await ui.press({ key: 'allow' })
  expect((await asked).decision).toEqual({ behavior: 'allow' })
  await ui.unmount()

  asked = $.classic.PermissionRequest(request('Bash', { command: 'rm y' }))
  ui = await $.ui.mount(pane(await opened(waiting)))
  await clock.advance(1000)
  await ui.input({ key: 'reason', text: 'pehle backup' })
  expect((await asked).decision).toEqual({ behavior: 'deny', message: 'pehle backup' })
  await ui.unmount()

  const questions = [{ question: 'Chai?', options: [{ label: 'Haan' }, { label: 'Nahi' }] }]
  asked = $.classic.PermissionRequest(request('AskUserQuestion', { questions }))
  ui = await $.ui.mount(pane(await opened(waiting)))
  await clock.advance(1000)
  await ui.press({ key: 'option-1' })
  expect((await asked).decision).toEqual({ behavior: 'allow', updatedInput: { questions, answers: { 'Chai?': 'Nahi' } } })
  await ui.unmount()
})

test('an answer in the chat clears the request, a new message does not', async ($, on) => {
  mock.clock(on)
  const waiting = engine(on)
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const asked = $.classic.PermissionRequest(request('Bash', { command: 'ls' }))
  await opened(waiting)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await $.turn.start({ text: 'aur yeh bhi karo', turnId: 't2' })
  expect(waiting.size).toBe(1)

  await $.session.state({ status: 'busy' })
  expect(waiting.size).toBe(0)
  expect((await asked).decision).toBeUndefined()
})

test('where the permission event is withheld, the asking subagent still walks to the line', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(pane('agent-playground'))
  // Without a size of its own the app draws the picture tiny.
  expect((await ui.find({ type: 'Svg' }))?.props.width).toBe(400)
  await $.agent.spawn({ prompt: 'p', description: 'Files dekho', subagentType: 'Explore', tool_use_id: 't', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: false, fork: false })
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'u', agentId: 'a1' })
  expect(await ui.find({ type: 'Text', text: /Explore: Bash: ls/ })).toBeDefined()

  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(await ui.find({ type: 'Text', text: /Explore: Permission chahiye/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /shop: Permission/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Claude ke dialog/ })).toBeDefined()

  await $.session.state({ status: 'busy' })
  expect(await ui.find({ type: 'Text', text: /Permission chahiye/ })).toBeUndefined()
  await ui.unmount()
})

test('other sessions work or wait in the same office', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(pane('agent-playground'))
  await clock.advance(1500)
  expect(await ui.find({ type: 'Text', text: /Tara: Trend dekh rahi/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Dev: Jawab chahiye/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Voice key do/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Khud|Purana/ })).toBeUndefined()
  await ui.unmount()
})
