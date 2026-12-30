// Local-only server: Claude Code hooks POST to /hook, the page listens on /events and answers on /decide.
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const STALE_MS = 2 * 60 * 60 * 1000;

const describe = (tool, i = {}) => {
  const what = i.description || (i.file_path && basename(i.file_path)) || i.command || i.pattern || i.url || i.query;
  return (what ? `${tool}: ${what}` : tool).slice(0, 200);
};

export function createPlayground() {
  // Only the page opened from the printed URL knows this, so neither websites nor agents can approve requests.
  const token = randomBytes(16).toString("hex");
  const agents = new Map();
  const pending = new Map();
  const viewers = new Set();

  const snapshot = () => {
    const requests = [...pending.values()].map(({ res, ...r }) => r);
    return `data: ${JSON.stringify({
      agents: [...agents.values()].map((a) => (requests.some((r) => r.agentId === a.id) ? { ...a, status: "waiting" } : a)),
      requests,
    })}\n\n`;
  };
  const broadcast = () => {
    const data = snapshot();
    for (const v of viewers) v.write(data);
  };

  const drop = (match) => {
    for (const p of pending.values()) {
      if (!match(p)) continue;
      pending.delete(p.id);
      p.res.end();
    }
  };
  const remove = (match) => {
    for (const a of agents.values()) if (match(a)) agents.delete(a.id);
    drop((p) => !agents.has(p.agentId));
  };

  function onHook(e, res) {
    const id = e.agent_id ? `${e.session_id}/${e.agent_id}` : e.session_id;
    const event = e.hook_event_name;

    if (event === "SessionEnd" || event === "SubagentStop") {
      remove((a) => (event === "SessionEnd" ? a.session === e.session_id : a.id === id));
      broadcast();
      return res.end();
    }

    const agent = agents.get(id) ?? {
      id,
      session: e.session_id,
      sub: Boolean(e.agent_id),
      name: e.agent_id ? e.agent_type || "subagent" : basename(e.cwd || "") || "agent",
      project: basename(e.cwd || ""),
      task: "",
      steps: 0,
    };
    agent.status = "working";
    agent.seen = Date.now();
    agents.set(id, agent);

    // Claude Code keeps the hook connection open when a request is answered in the terminal, so later events clear it.
    // shortcut: an allowed command stays on the page until it finishes, fix if Claude Code adds an event for the answer.
    if (["Stop", "Interrupt"].includes(event)) drop((p) => p.agentId === id);
    if (event === "PostToolUse" || event === "PostToolUseFailure")
      drop(
        (p) =>
          p.agentId === id &&
          p.tool === e.tool_name &&
          (p.tool === "AskUserQuestion" || JSON.stringify(p.input) === JSON.stringify(e.tool_input)),
      );

    if (event === "UserPromptSubmit") agent.task = String(e.prompt ?? "").slice(0, 300);
    if (event === "PreToolUse") {
      agent.doing = describe(e.tool_name, e.tool_input);
      agent.steps++;
    } else if (event === "Stop" || event === "Interrupt") {
      agent.status = "idle";
      agent.doing = String(e.last_assistant_message ?? "").slice(0, 300);
    } else if (event !== "PermissionRequest") {
      agent.doing = "Soch raha hai...";
    }

    if (event === "PermissionRequest") {
      const reqId = randomUUID();
      pending.set(reqId, { id: reqId, agentId: id, tool: e.tool_name, input: e.tool_input ?? {}, cwd: e.cwd, res });
      // Fires when the session was killed or the hook timed out.
      res.on("close", () => pending.delete(reqId) && broadcast());
    } else {
      res.end();
    }
    broadcast();
  }

  function onDecide({ id, allow, message, answers }, res) {
    const p = pending.get(id);
    if (!p) return res.writeHead(409).end();
    const decision =
      allow === true
        ? { behavior: "allow", ...(answers && { updatedInput: { ...p.input, answers } }) }
        : { behavior: "deny", message: String(message || "User denied this from the playground.") };
    pending.delete(id);
    p.res.setHeader("Content-Type", "application/json");
    p.res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));
    broadcast();
    res.end();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(readFileSync(new URL("index.html", import.meta.url)));
    }
    // Browsers always send Origin on cross-site POSTs; Claude Code hooks never do.
    const allowed = route === "POST /hook" ? !req.headers.origin : url.searchParams.get("t") === token;
    if (!allowed) return res.writeHead(403).end();

    if (route === "GET /events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(snapshot());
      viewers.add(res);
      return res.on("close", () => viewers.delete(res));
    }
    if (route !== "POST /hook" && route !== "POST /decide") return res.writeHead(404).end();

    let body;
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return res.writeHead(400).end();
    }
    if (route === "POST /decide") return onDecide(body, res);
    if (!body?.session_id) return res.writeHead(400).end();
    onHook(body, res);
  });

  // Killed sessions never send SessionEnd.
  setInterval(() => {
    const waiting = new Set([...pending.values()].map((p) => p.agentId));
    remove((a) => !waiting.has(a.id) && Date.now() - a.seen > STALE_MS);
    broadcast();
  }, 60_000).unref();

  return { server, token };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { server, token } = createPlayground();
  server.listen(4545, "127.0.0.1", () => console.log(`\n  Agent Playground: http://127.0.0.1:4545/#${token}\n`));
}
