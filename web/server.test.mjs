import test from "node:test";
import assert from "node:assert/strict";
import { createPlayground } from "./server.mjs";

test("permission request waits for the page, and only the page can answer it", async (t) => {
  const { server, token } = createPlayground();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close()));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, opts = {}) => fetch(base + path, { method: "POST", body: JSON.stringify(body), ...opts });
  const state = async () => {
    const reader = (await fetch(`${base}/events?t=${token}`)).body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return JSON.parse(new TextDecoder().decode(value).trim().split("\n\n").at(-1).slice(6));
  };
  const until = async (ok) => {
    for (let i = 0; i < 100; i++) {
      const s = await state();
      if (ok(s)) return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("state never matched");
  };
  const hook = (hook_event_name, extra) => ({ session_id: "s1", cwd: "/x/shop", hook_event_name, ...extra });

  await post("/hook", hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }));
  assert.equal((await state()).agents[0].doing, "Bash: ls");

  const ask = (tool_name, tool_input, opts) => post("/hook", hook("PermissionRequest", { tool_name, tool_input }), opts);
  const waiting = () => until((s) => s.requests.length === 1);

  let answer = ask("Bash", { command: "rm x" });
  let s = await waiting();
  assert.equal(s.agents[0].status, "waiting");
  const id = s.requests[0].id;
  assert.equal((await post("/decide?t=wrong", { id, allow: true })).status, 403);
  assert.equal((await post("/hook", hook("Stop"), { headers: { Origin: "https://evil.test" } })).status, 403);
  await post(`/decide?t=${token}`, { id, allow: false, message: "nahi" });
  assert.deepEqual((await (await answer).json()).hookSpecificOutput.decision, { behavior: "deny", message: "nahi" });
  assert.equal((await post(`/decide?t=${token}`, { id, allow: true })).status, 409);

  answer = ask("AskUserQuestion", { questions: [] });
  s = await waiting();
  await post(`/decide?t=${token}`, { id: s.requests[0].id, allow: true, answers: { "Q?": "A" } });
  assert.deepEqual((await (await answer).json()).hookSpecificOutput.decision, {
    behavior: "allow",
    updatedInput: { questions: [], answers: { "Q?": "A" } },
  });

  const abort = new AbortController();
  const dropped = ask("Bash", { command: "ls" }, { signal: abort.signal }).catch(() => {});
  await waiting();
  abort.abort();
  await dropped;
  await until((x) => x.requests.length === 0);

  // Answered in the terminal: another tool finishing keeps the request, the same one finishing clears it.
  answer = ask("Bash", { command: "ls" });
  await waiting();
  await post("/hook", hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "pwd" } }));
  await post("/hook", hook("UserPromptSubmit", { prompt: "a message sent mid-turn" }));
  assert.equal((await state()).requests.length, 1);
  await post("/hook", hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }));
  assert.equal(await (await answer).text(), "");
  assert.equal((await state()).requests.length, 0);

  answer = ask("Bash", { command: "ls" });
  await waiting();
  await post("/hook", hook("Interrupt"));
  await answer;
  assert.equal((await state()).agents[0].status, "idle");

  await post("/hook", hook("SessionEnd"));
  assert.equal((await state()).agents.length, 0);
});
