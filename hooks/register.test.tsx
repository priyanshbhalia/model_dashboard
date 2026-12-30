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

/** Stands for the engine: a pane opened with `wait` resolves when it is closed. */
const engine = (on: On) => {
  const waiting = new Map<string, (value: unknown) => void>()
  on('command.register', () => ({ value: { command: 'playground' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [] }))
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
  on('classic.PermissionRequest', () => ({}))
  on('classic.PostToolUse', () => ({}))
  on('classic.Stop', () => ({}))
  on('classic.UserPromptSubmit', () => ({}))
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

test('an answer in the chat clears the request, another tool does not', async ($, on) => {
  mock.clock(on)
  const waiting = engine(on)
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const asked = $.classic.PermissionRequest(request('Bash', { command: 'ls' }))
  await opened(waiting)
  const ui = await $.ui.mount(pane('agent-playground'))
  expect(await ui.find({ type: 'Text', text: /shop: Permission chahiye/ })).toBeDefined()

  const done = (command: string) =>
    $.classic.PostToolUse({ ...base, tool_name: 'Bash', tool_input: { command }, tool_response: {}, tool_use_id: 'u' })
  await done('pwd')
  await $.classic.UserPromptSubmit({ ...base, prompt: 'aur yeh bhi karo' })
  expect(waiting.size).toBe(1)
  await done('ls')
  expect(waiting.size).toBe(0)
  expect((await asked).decision).toBeUndefined()

  await $.classic.Stop({ ...base, stop_hook_active: false })
  expect(await ui.find({ type: 'Text', text: /shop: Free/ })).toBeDefined()
  await ui.unmount()
})
