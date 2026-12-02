import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentRegistry,
  AgentStore,
  EventBus,
  JsonlFile,
  createEvent,
  newId,
  shortId,
  type Event,
  type Mailbox,
} from "@buddy/core";
import type { LlmProvider } from "@buddy/llm";
import { AgentLifecycle, WorldDiscovery, type MspLink } from "@buddy/body";
import {
  Collaboration,
  type BuddySession,
  type SessionRegistry,
  type TeamMode,
  type WorkAllocation,
  type WorkVisibility,
} from "@buddy/mc";
import { DaydreamManager, daydreamPrompt } from "./daydream.ts";
import {
  saveRuntimeSettings,
  type RuntimeConfig,
  type RuntimeSettingsPatch,
} from "./config.ts";

export interface RuntimeOptions {
  config: RuntimeConfig;
  link: MspLink;
  bus: EventBus;
  registry: SessionRegistry;
  provider?: LlmProvider;
  providerKind: string;
  model: string;
  fakeBody: boolean;
}

interface BuddyInfo {
  companion: string;
  name: string;
  claimed_by?: string;
  session_id?: string;
}

interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

interface HistoryMessage {
  id: string;
  role: "owner" | "buddy" | "system";
  text: string;
  at: number;
}

const MAX_BODY_BYTES = 1_000_000;

export class Runtime {
  private readonly opts: RuntimeOptions;
  private readonly server: Server;
  private readonly clients = new Set<ServerResponse>();
  private readonly usage = new Map<string, Usage>();
  private readonly history = new Map<string, HistoryMessage[]>();
  private readonly names = new Map<string, string>();
  private readonly creating = new Map<string, Promise<BuddySession>>();
  readonly collab: Collaboration;
  readonly agentRegistry: AgentRegistry;
  readonly daydream: DaydreamManager;
  private readonly lifecycle: AgentLifecycle;
  private readonly usageLog: JsonlFile<unknown>;
  private readonly eventLog: JsonlFile<unknown>;
  private readonly abort = new AbortController();
  private logChain: Promise<void> = Promise.resolve();
  private iface?: Mailbox<Event>;
  private stopped = false;
  private worldSyncAt = 0;
  private worldSyncInFlight?: Promise<void>;
  private worlds?: WorldDiscovery;
  private activePeerId = "";

  constructor(opts: RuntimeOptions) {
    this.opts = opts;
    this.usageLog = new JsonlFile(
      join(opts.config.storeRoot, "logs", "usage.jsonl"),
    );
    this.eventLog = new JsonlFile(
      join(opts.config.storeRoot, "logs", "events.jsonl"),
    );
    this.collab = new Collaboration({
      bus: opts.bus,
      storeRoot: opts.config.storeRoot,
      bodyId: opts.config.bodyId,
    });
    this.agentRegistry = new AgentRegistry(opts.config.storeRoot);
    this.daydream = new DaydreamManager({
      link: opts.link,
      provider: opts.provider,
      model: opts.model,
      sessions: () => this.opts.registry.list(),
      nameFor: (session) => this.names.get(session.companionId) ?? session.companionId,
      persistPath: join(opts.config.storeRoot, "daydream.json"),
      notify: (session, idea) => {
        const text = [
          "[daydream autonomous]",
          `id: ${idea.id}`,
          `title: ${idea.title}`,
          `why: ${idea.why}`,
          `evidence: ${idea.evidence.join("; ")}`,
          `sketch: ${idea.sketch || "none"}`,
          `risk: ${idea.risk}`,
          "This is an idle-time idea approved for autonomous execution. Execute it now with normal planning, permissions and world checks.",
          "If risk is ask, ask the owner first instead of starting the action.",
          "The owner may still say 不用/算了 to cancel it.",
        ].join("\n");
        this.send("worker.input", { text, input_mode: "append" }, session.reasonId);
        void this.opts.link.call(
          "buddy_say",
          { companion: session.companionId, text: `我想到一件事：${idea.title}。我去做了。` },
          5_000,
        ).catch(() => undefined);
      },
    });
    this.daydream.start();
    this.lifecycle = new AgentLifecycle({
      link: opts.link,
      registry: this.agentRegistry,
      spawnWaitMs: 12_000,
      pollMs: 250,
    });
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  async start(): Promise<{ url: string }> {
    this.iface = this.opts.bus.attach("runtime-ui", {
      id: "runtime-ui",
      publishAllow: [
        { type: "worker.input", target: "*" },
        { type: "worker.abort", target: "*" },
      ],
      subscribeAllow: [
        { type: "reason.*" },
        { type: "ui.*" },
        { type: "body.*" },
        { type: "worker.*" },
        { type: "system.*" },
      ],
    });
    void this.pump();

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.opts.config.port, "127.0.0.1");
    });

    const addr = this.server.address() as AddressInfo;
    this.worlds = new WorldDiscovery(
      this.opts.config.nodesDir,
      this.opts.config.mspNodeId,
      this.opts.config.mspPeerId,
    );
    this.worlds.start();
    const configured = this.worlds
      .list()
      .find(
        (candidate) =>
          `${candidate.host}:${candidate.port}` === this.opts.config.endpoint,
      );
    if (configured) {
      this.activePeerId = configured.node_id;
      this.opts.link.pinPeer(configured.node_id);
    }
    this.logIface("runtime.start", {
      endpoint: this.opts.config.endpoint,
      model: this.opts.model,
      provider: this.opts.providerKind,
    });
    void this.syncWorldScope(true);
    return { url: `http://127.0.0.1:${addr.port}` };
  }

  /**
   * Work items carry coordinates and dimensions, so the board is scoped to
   * the body's current world. The body may reconnect or switch worlds without
   * restarting the runtime; refresh at most once per 5s.
   */
  private async syncWorldScope(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.worldSyncAt < 5_000) return;
    if (this.worldSyncInFlight) return this.worldSyncInFlight;
    this.worldSyncAt = now;
    const run = (async () => {
      try {
        const world = (await this.opts.link.call("buddy_world", {}, 5_000)) as {
          world_key?: unknown;
        };
        if (typeof world.world_key === "string" && world.world_key.trim()) {
          this.collab.useWorld(world.world_key);
        }
      } catch {
        // Body offline: keep the last scoped board.
      }
    })();
    this.worldSyncInFlight = run;
    try {
      await run;
    } finally {
      if (this.worldSyncInFlight === run) this.worldSyncInFlight = undefined;
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.daydream.stop();
    this.worlds?.stop();
    this.abort.abort();
    this.logIface("runtime.stop", {});
    this.iface?.close();
    this.iface = undefined;
    for (const client of this.clients) {
      client.end();
    }
    this.clients.clear();
    await this.opts.registry.stopAll().catch(() => undefined);
    await this.logChain.catch(() => undefined);
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      // close() waits for keep-alive sockets; force them on shutdown.
      this.server.closeAllConnections?.();
    });
  }

  // ── event pump / SSE ───────────────────────────────────────────────────

  private async pump(): Promise<void> {
    while (!this.stopped) {
      const evt = await this.iface?.next();
      if (!evt) return;
      this.collab.observe(evt);
      this.trackUsage(evt);
      this.trackEvent(evt);
      this.trackChat(evt);
      this.push(evt);
    }
  }

  private trackUsage(evt: Event): void {
    if (evt.type !== "reason.usage") return;
    const p = evt.payload as Record<string, unknown>;
    if (typeof p.session_id !== "string") return;
    const cur =
      this.usage.get(p.session_id) ??
      {
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
      };
    cur.input_tokens += numberOr(p.input_tokens, 0);
    cur.output_tokens += numberOr(p.output_tokens, 0);
    cur.total_tokens +=
      numberOr(p.total_tokens, 0) ||
      numberOr(p.input_tokens, 0) + numberOr(p.output_tokens, 0);
    cur.cache_read_tokens += numberOr(p.cache_read_tokens, 0);
    cur.cache_write_tokens += numberOr(p.cache_write_tokens, 0);
    this.usage.set(p.session_id, cur);

    this.appendLog(this.usageLog, {
      ts: evt.timestamp,
      session_id: p.session_id,
      companion_id: p.companion_id ?? null,
      reason_id: evt.source,
      trace_id: p.trace_id ?? evt.traceId ?? null,
      model: p.model ?? null,
      phase: p.phase ?? "round",
      input_tokens: numberOr(p.input_tokens, 0),
      output_tokens: numberOr(p.output_tokens, 0),
      total_tokens:
        numberOr(p.total_tokens, 0) ||
        numberOr(p.input_tokens, 0) + numberOr(p.output_tokens, 0),
      cache_read_tokens: numberOr(p.cache_read_tokens, 0),
      cache_write_tokens: numberOr(p.cache_write_tokens, 0),
      cache_miss_tokens: numberOr(p.cache_miss_tokens, 0),
      stop_reason: p.stop_reason ?? null,
      duration_ms: numberOr(p.duration_ms, 0),
      transcript_messages: numberOr(p.transcript_messages, 0),
      transcript_chars: numberOr(p.transcript_chars, 0),
      system_chars: numberOr(p.system_chars, 0),
      tool_count: numberOr(p.tool_count, 0),
      tool_calls: Array.isArray(p.tool_calls)
        ? p.tool_calls.map((v) => String(v))
        : [],
    });
  }

  private trackEvent(evt: Event): void {
    if (
      evt.type === "reason.text_delta" ||
      evt.type === "reason.thinking_delta"
    ) {
      return;
    }
    const p = (evt.payload ?? {}) as Record<string, unknown>;
    if (evt.type === "ui.task" && p.heartbeat === true) return;
    this.appendLog(this.eventLog, {
      ts: evt.timestamp,
      type: evt.type,
      source: evt.source,
      target: evt.target ?? null,
      request_id: evt.requestId ?? null,
      trace_id: evt.traceId ?? null,
      session_id: p.session_id ?? null,
      companion_id: p.companion_id ?? null,
      payload: p,
    });
  }

  private appendLog(file: JsonlFile<unknown>, record: unknown): void {
    this.logChain = this.logChain
      .then(() => file.append(record))
      .catch(() => undefined);
  }

  private logIface(
    type: string,
    fields: Record<string, unknown>,
  ): void {
    this.appendLog(this.eventLog, {
      ts: Date.now(),
      type,
      source: "runtime-ui",
      ...fields,
    });
  }

  private trackChat(evt: Event): void {
    const p = evt.payload as Record<string, unknown>;
    if (evt.type === "ui.agent") {
      const message = p.message as Record<string, unknown> | undefined;
      if (!message) return;
      const from = String(message.from_name ?? "agent");
      const to = String(message.to_name ?? "agent");
      const text = String(message.text ?? "");
      if (!text) return;
      const line = `${from} → ${to}: ${text}`;
      if (typeof p.from_session === "string") {
        this.appendHistory(p.from_session, "system", line);
      }
      if (typeof p.to_session === "string" && p.to_session !== p.from_session) {
        this.appendHistory(p.to_session, "system", line);
      }
      return;
    }
    if (typeof p.session_id !== "string") return;
    const sid = p.session_id;

    if (evt.type === "reason.response") {
      const content = p.content;
      const text = Array.isArray(content)
        ? content.map((v) => String(v)).join("")
        : typeof content === "string"
          ? content
          : "";
      if (text) this.appendHistory(sid, "buddy", text);
      return;
    }
    if (evt.type === "ui.event") {
      // In-game owner chat reaches the runtime through the body's inbox; mirror
      // the line the agent actually received into the UI history as an OWNER row.
      const kind = typeof p.kind === "string" ? p.kind : "";
      if (kind === "owner_query" || kind === "owner_stop") {
        const text = displayChatText(typeof p.text === "string" ? p.text : "");
        if (text) this.appendHistory(sid, "owner", text);
      }
      return;
    }
    if (evt.type === "reason.interrupted") {
      this.appendHistory(sid, "system", "推理被打断");
      return;
    }
    if (evt.type === "body.disconnected") {
      this.appendHistory(sid, "system", "身体断线，正在自动重连");
      return;
    }
    if (evt.type === "body.connected") {
      this.appendHistory(sid, "system", "身体已重新连接");
      return;
    }
    if (evt.type === "ui.consent") {
      const doing = typeof p.doing === "string" ? p.doing : "请求确认";
      this.appendHistory(sid, "system", `游戏内征询：${doing} · 请在游戏内回答`);
      return;
    }
    if (evt.type === "system.error") {
      const error = typeof p.error === "string" ? p.error : "runtime error";
      this.appendHistory(sid, "system", error);
    }
  }

  private appendHistory(
    sessionId: string,
    role: HistoryMessage["role"],
    text: string,
  ): void {
    const list = this.history.get(sessionId) ?? [];
    list.push({ id: newId(), role, text, at: Date.now() });
    this.history.set(sessionId, list.slice(-200));
  }

  private push(evt: Event): void {
    if (this.clients.size === 0) return;
    const frame = `data: ${JSON.stringify(evt)}\n\n`;
    for (const client of [...this.clients]) {
      try {
        client.write(frame);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  // ── HTTP ───────────────────────────────────────────────────────────────

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    setCors(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;

      if (req.method === "GET" && path === "/api/health") {
        return json(res, 200, this.health());
      }
      if (req.method === "GET" && path === "/api/settings") {
        return json(res, 200, this.settings());
      }
      if (req.method === "PATCH" && path === "/api/settings") {
        const body = await readJson(req);
        const patch: RuntimeSettingsPatch = {};

        if (body.model !== undefined) {
          const model = typeof body.model === "string" ? body.model.trim() : "";
          if (!model || model.length > 128 || /\s/.test(model)) {
            throw new HttpError(400, "model must be 1-128 non-space characters");
          }
          patch.model = model;
        }
        const intField = (
          key: string,
          min: number,
          max: number,
          assign: (n: number) => void,
        ) => {
          if (body[key] === undefined) return;
          const n = Number(body[key]);
          if (!Number.isInteger(n) || n < min || n > max) {
            throw new HttpError(400, `${key} must be an integer in [${min}, ${max}]`);
          }
          assign(n);
        };
        intField("compact_at_tokens", 1_000, 10_000_000, (n) => {
          patch.compactAtTokens = n;
        });
        intField("keep_recent_messages", 0, 1_000, (n) => {
          patch.keepRecentMessages = n;
        });
        intField("max_tool_result_chars", 0, 1_000_000, (n) => {
          patch.maxToolResultChars = n;
        });
        intField("plan_ahead_ms", 0, 600_000, (n) => {
          patch.planAheadMs = n;
        });

        if (Object.keys(patch).length === 0) {
          throw new HttpError(400, "no supported settings in request");
        }
        await saveRuntimeSettings(this.opts.config.configPath, patch);
        this.applySettings(patch);
        return json(res, 200, {
          ...this.settings(),
          applied: Object.keys(patch),
          apply_note: "new sessions; current sessions keep their snapshot",
        });
      }
      if (req.method === "GET" && path === "/api/buddies") {
        return json(res, 200, { buddies: await this.buddies() });
      }
      if (req.method === "POST" && path === "/api/buddies") {
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!/^[\p{L}\p{N}_]{1,16}$/u.test(name)) {
          throw new HttpError(
            400,
            "name must be 1-16 letters, digits, Chinese characters or underscore",
          );
        }
        const result = await this.opts.link.call(
          "buddy_create",
          { name },
          20_000,
        );
        return json(res, 200, { ok: true, result });
      }
      if (req.method === "GET" && path === "/api/agent-identities") {
        return json(res, 200, { agents: await this.agentRegistry.listAgents() });
      }
      const agentDetail = path.match(/^\/api\/agent-identities\/([^/]+)$/);
      if (req.method === "GET" && agentDetail) {
        return json(res, 200, await this.agentDetail(decodeURIComponent(agentDetail[1])));
      }
      if (req.method === "POST" && path === "/api/agent-identities") {
        const body = await readJson(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!/^[\p{L}\p{N}_]{1,32}$/u.test(name)) {
          throw new HttpError(400, "name must be 1-32 letters, digits, Chinese characters or underscore");
        }
        try {
          const agent = await this.agentRegistry.createAgent(name);
          return json(res, 200, { agent });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (/already exists/.test(message)) throw new HttpError(409, message);
          throw err;
        }
      }
      if (req.method === "GET" && path === "/api/worlds") {
        return json(res, 200, {
          worlds: this.worlds?.list() ?? [],
          active_peer_id: this.activePeerId || null,
          active_world_key: this.collab.world() || null,
        });
      }
      if (req.method === "POST" && path === "/api/worlds/activate") {
        const body = await readJson(req);
        const nodeId = String(body.node_id ?? body.node ?? "").trim();
        const candidate = this.worlds?.get(nodeId);
        if (!candidate) {
          throw new HttpError(404, `world peer not discovered: ${nodeId || "(empty)"}`);
        }

        // One active Hand at a time: stop old sessions before changing links.
        for (const session of this.opts.registry.list()) {
          this.collab.unregister(session.companionId);
        }
        await this.opts.registry.stopAll();
        this.history.clear();
        this.usage.clear();

        this.opts.config.endpoint = `${candidate.host}:${candidate.port}`;
        await this.opts.link.retarget(
          { host: candidate.host, port: candidate.port },
          candidate.node_id,
        );
        await this.opts.link.waitForBuddy(10_000);
        const world = await this.opts.link.call("buddy_world", {}, 8_000);
        const key = (world as { world_key?: unknown }).world_key;
        if (typeof key === "string" && key.trim()) this.collab.useWorld(key);
        this.activePeerId = candidate.node_id;
        return json(res, 200, {
          ok: true,
          peer_id: candidate.node_id,
          world,
          worlds: this.worlds?.list() ?? [],
        });
      }
      if (req.method === "GET" && path === "/api/agent-world") {
        const world = await this.opts.link.call("buddy_world", {}, 8_000);
        const key = (world as { world_key?: unknown }).world_key;
        if (typeof key === "string" && key.trim()) this.collab.useWorld(key);
        return json(res, 200, world);
      }
      if (req.method === "POST" && path === "/api/agent-world/enter") {
        const body = await readJson(req);
        const agentId = String(body.agent ?? body.id ?? "");
        const worldKey = body.world_key === undefined ? undefined : String(body.world_key);
        const entered = await this.lifecycle.enter(agentId, worldKey);
        let session: Record<string, unknown> | undefined;
        let sessionError: string | undefined;
        try {
          session = await this.createSession(
            entered.binding.bodyUuid,
            entered.agent.id,
            entered.world.worldKey,
          );
        } catch (err) {
          sessionError = err instanceof Error ? err.message : String(err);
        }
        return json(res, 200, { ...entered, session, session_error: sessionError });
      }
      if (req.method === "POST" && path === "/api/agent-world/exit") {
        const body = await readJson(req);
        const agentId = String(body.agent ?? body.id ?? "");
        const worldKey = String(body.world_key ?? "");
        const binding = await this.agentRegistry.getWorldBinding(agentId, worldKey);
        const ok = await this.lifecycle.exit(agentId, worldKey);
        let sessionClosed = false;
        if (binding) {
          const session = this.opts.registry
            .list()
            .find((s) => s.companionId === binding.bodyUuid);
          if (session) {
            await this.opts.registry.stop(session.bodyId, session.companionId);
            this.collab.unregister(session.companionId);
            this.history.delete(session.sessionId);
            this.usage.delete(session.sessionId);
            sessionClosed = true;
          }
        }
        return json(res, 200, { ok, session_closed: sessionClosed });
      }
      if (req.method === "GET" && path === "/api/agent-world/status") {
        const agent = url.searchParams.get("agent") ?? "";
        const worldKey = url.searchParams.get("world_key") ?? "";
        return json(res, 200, await this.lifecycle.status(agent, worldKey));
      }
      if (req.method === "GET" && path === "/api/sessions") {
        return json(res, 200, { sessions: this.sessions() });
      }
      if (req.method === "GET" && path === "/api/daydreams") {
        return json(res, 200, { daydreams: this.daydream.list() });
      }
      if (req.method === "POST" && path === "/api/daydreams/run") {
        const body = await readJson(req);
        return json(res, 200, await this.daydream.run(String(body.session ?? body.session_id ?? "")));
      }
      if (req.method === "POST" && path === "/api/daydreams/enabled") {
        const body = await readJson(req);
        const sessionId = String(body.session ?? body.session_id ?? "");
        const enabled = body.enabled !== false;
        return json(res, 200, { ok: this.daydream.setEnabled(sessionId, enabled), enabled });
      }
      if (req.method === "POST" && path === "/api/daydreams/reject") {
        const body = await readJson(req);
        const sessionId = String(body.session ?? body.session_id ?? "");
        const ideaId = String(body.idea ?? body.idea_id ?? "");
        return json(res, 200, { ok: this.daydream.reject(sessionId, ideaId) });
      }
      if (req.method === "POST" && path === "/api/daydreams/accept") {
        const body = await readJson(req);
        const sessionId = String(body.session ?? body.session_id ?? "");
        const ideaId = String(body.idea ?? body.idea_id ?? "");
        const session = this.opts.registry
          .list()
          .find((s) => s.sessionId === sessionId);
        const idea = session ? this.daydream.accept(sessionId, ideaId) : undefined;
        if (!session) throw new HttpError(404, "no such session");
        if (!idea) throw new HttpError(404, "no such daydream idea");
        const text = daydreamPrompt(idea);
        this.send("worker.input", { text, input_mode: "append" }, session.reasonId);
        return json(res, 200, { ok: true, idea, text });
      }
      if (req.method === "GET" && path === "/api/agents") {
        await this.syncWorldScope();
        return json(res, 200, this.collab.ownerSnapshot());
      }
      if (req.method === "GET" && path === "/api/work") {
        await this.syncWorldScope();
        return json(res, 200, this.collab.ownerSnapshot());
      }
      if (req.method === "POST" && path === "/api/work") {
        await this.syncWorldScope();
        const body = await readJson(req);
        return json(res, 200, {
          work: this.collab.ownerPost({
            title: String(body.title ?? ""),
            description: body.description === undefined ? undefined : String(body.description),
            allocation: body.allocation as WorkAllocation | undefined,
            assignee: body.to ? this.collab.resolve(String(body.to)).companionId : null,
            deps: Array.isArray(body.deps) ? body.deps.map(String) : [],
            artifacts: Array.isArray(body.artifact) ? body.artifact.map(String) : [],
            visibility: body.visibility as WorkVisibility | undefined,
          }),
        });
      }
      if (req.method === "GET" && path === "/api/team") {
        return json(res, 200, { team: this.collab.teamState() });
      }
      if (req.method === "POST" && path === "/api/team") {
        const body = await readJson(req);
        return json(res, 200, {
          team: this.collab.setTeam({
            mode: body.mode as TeamMode,
            leader: String(body.leader ?? ""),
            members: Array.isArray(body.members) ? body.members.map(String) : [],
            allow_member_to_member: body.allow_member_to_member === true,
            wake_budget_per_hour:
              body.wake_budget_per_hour === undefined
                ? undefined
                : Number(body.wake_budget_per_hour),
          }),
        });
      }
      if (req.method === "GET" && path === "/api/events") {
        return this.sse(req, res);
      }
      if (req.method === "POST" && path === "/api/sessions") {
        const body = await readJson(req);
        return json(res, 200, await this.createSession(String(body.companion ?? "")));
      }
      if (req.method === "POST" && path === "/api/kill") {
        await this.opts.registry.stopAll();
        this.history.clear();
        this.usage.clear();
        this.logIface("iface.kill", {});
        return json(res, 200, { ok: true });
      }

      const match = path.match(
        /^\/api\/sessions\/([^/]+)(?:\/(input|abort|state|history))?$/,
      );
      if (!match) throw new HttpError(404, "not found");
      const sessionId = decodeURIComponent(match[1]);
      const session = this.findSession(sessionId);

      if (req.method === "DELETE" && !match[2]) {
        if (!session) throw new HttpError(404, "no such session");
        await this.opts.registry.stop(session.bodyId, session.companionId);
        this.collab.unregister(session.companionId);
        this.history.delete(sessionId);
        this.usage.delete(sessionId);
        this.logIface("iface.session.close", {
          session_id: session.sessionId,
          companion_id: session.companionId,
        });
        return json(res, 200, { ok: true });
      }

      if (!session) throw new HttpError(404, "no such session");

      if (req.method === "GET" && match[2] === "history") {
        return json(res, 200, {
          messages: this.history.get(session.sessionId) ?? [],
        });
      }

      if (req.method === "GET" && match[2] === "state") {
        const state = (await this.opts.link.call(
          "buddy_state",
          { companion: session.companionId },
          8_000,
        )) as { text?: string | null };
        return json(res, 200, { text: state.text ?? "" });
      }

      if (req.method === "POST" && match[2] === "input") {
        const body = await readJson(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) throw new HttpError(400, "text is required");
        if (text.length > 32_000) throw new HttpError(413, "text is too long");
        const mode =
          body.mode === "schedule" || body.mode === "interrupt"
            ? body.mode
            : "append";
        this.send(
          "worker.input",
          { text, input_mode: mode },
          session.reasonId,
        );
        this.appendHistory(session.sessionId, "owner", text);
        this.logIface("iface.input", {
          session_id: session.sessionId,
          companion_id: session.companionId,
          text: text.slice(0, 4_000),
          mode,
        });
        return json(res, 200, { ok: true });
      }

      if (req.method === "POST" && match[2] === "abort") {
        this.send("worker.abort", {}, session.reasonId);
        this.logIface("iface.abort", {
          session_id: session.sessionId,
          companion_id: session.companionId,
        });
        return json(res, 200, { ok: true });
      }

      throw new HttpError(405, "method not allowed");
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : String(err);
      if (status >= 500) {
        process.stderr.write(`[runtime] ${req.method} ${req.url}: ${message}\n`);
      }
      if (!res.headersSent) json(res, status, { error: message });
      else res.end();
    }
  }

  private sse(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1000\n\n");
    res.write(
      `data: ${JSON.stringify({
        type: "runtime.ready",
        payload: this.health(),
        timestamp: Date.now(),
        source: "runtime-ui",
        id: "runtime-ready",
      })}\n\n`,
    );
    this.clients.add(res);
    const timer = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(timer);
      }
    }, 15_000);
    timer.unref?.();
    req.on("close", () => {
      clearInterval(timer);
      this.clients.delete(res);
    });
  }

  // ── state ──────────────────────────────────────────────────────────────

  private async agentDetail(id: string): Promise<Record<string, unknown>> {
    const agent = await this.agentRegistry.getAgent(id);
    if (!agent) throw new HttpError(404, `no such agent: ${id}`);
    const bindings = await this.agentRegistry.listWorldBindings(agent.id);
    const session = this.opts.registry.list().find(
      (s) =>
        s.agentId === agent.id ||
        bindings.some((b) => b.bodyUuid === s.companionId),
    );
    let persona = "";
    try {
      persona = await readFile(
        join(this.opts.config.storeRoot, "agents", shortId(agent.id), "persona.md"),
        "utf8",
      );
    } catch {
      // A fresh Agent has no persona file yet.
    }
    return {
      agent,
      bindings,
      session: session ? this.sessionJson(session) : null,
      persona: persona.slice(0, 8_000),
    };
  }

  private settings(): Record<string, unknown> {
    const c = this.opts.config;
    return {
      provider: {
        kind: this.opts.providerKind,
        model: this.opts.model,
        base_url: c.baseURL,
        api_key_configured: c.apiKey.length > 0,
        ready: Boolean(this.opts.provider),
      },
      runtime: {
        endpoint: c.endpoint,
        body_id: c.bodyId,
        port: c.port,
        store_root: c.storeRoot,
        nodes_dir: c.nodesDir,
        config_path: c.configPath,
        compact_at_tokens: c.compactAtTokens,
        keep_recent_messages: c.keepRecentMessages,
        max_tool_result_chars: c.maxToolResultChars,
        plan_ahead_ms: c.planAheadMs,
        fake_body: c.fakeBody,
      },
    };
  }

  /**
   * Apply the non-process settings. The provider object and MSP link were
   * built at startup; model and context knobs flow into the next session.
   */
  private applySettings(patch: RuntimeSettingsPatch): void {
    if (patch.model !== undefined) {
      this.opts.model = patch.model;
      this.opts.config.model = patch.model;
    }
    if (patch.compactAtTokens !== undefined) {
      this.opts.config.compactAtTokens = patch.compactAtTokens;
    }
    if (patch.keepRecentMessages !== undefined) {
      this.opts.config.keepRecentMessages = patch.keepRecentMessages;
    }
    if (patch.maxToolResultChars !== undefined) {
      this.opts.config.maxToolResultChars = patch.maxToolResultChars;
    }
    if (patch.planAheadMs !== undefined) {
      this.opts.config.planAheadMs = patch.planAheadMs;
    }
  }

  private health(): Record<string, unknown> {
    const connected = this.opts.link.connections().length > 0;
    return {
      ok: true,
      connected,
      endpoint: this.opts.config.endpoint,
      body_id: this.opts.config.bodyId,
      provider: this.opts.providerKind,
      model: this.opts.model,
      provider_ready: Boolean(this.opts.provider),
      fake_body: this.opts.fakeBody,
      sessions: this.opts.registry.list().length,
    };
  }

  private async buddies(): Promise<BuddyInfo[]> {
    let res: { buddies?: BuddyInfo[] };
    try {
      res = (await this.opts.link.call("buddy_list", {}, 5_000)) as {
        buddies?: BuddyInfo[];
      };
    } catch (err) {
      throw new HttpError(
        503,
        `body is not connected: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return (res.buddies ?? []).map((b) => {
      const session = this.opts.registry.get(
        this.opts.config.bodyId,
        b.companion,
      );
      return {
        ...b,
        ...(session ? { session_id: session.sessionId } : {}),
      };
    });
  }

  private sessions(): Record<string, unknown>[] {
    return this.opts.registry.list().map((session) => ({
      session_id: session.sessionId,
      body_id: session.bodyId,
      agent_id: session.agentId,
      world_key: session.worldKey ?? null,
      companion_id: session.companionId,
      reason_id: session.reasonId,
      name: this.names.get(session.companionId) ?? "",
      plan: session.library.plan(),
      memory_index: session.library.memoryIndex(),
      experience_index: session.library.experienceIndex(),
      usage:
        this.usage.get(session.sessionId) ??
        {
          input_tokens: 0,
          output_tokens: 0,
          total_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
    }));
  }

  private async createSession(
    companion: string,
    agentId?: string,
    worldKey?: string,
  ): Promise<Record<string, unknown>> {
    if (!this.opts.provider) {
      throw new HttpError(
        503,
        "provider is not configured; set DEEPSEEK_API_KEY or run with --fake-provider",
      );
    }
    if (!companion.trim()) throw new HttpError(400, "companion is required");

    const listed = await this.buddies();
    const found = resolveBuddy(listed, companion);
    if (!found) throw new HttpError(404, `no such buddy: ${companion}`);

    const key = `${this.opts.config.bodyId}:${found.companion}`;
    const existing = this.opts.registry.get(
      this.opts.config.bodyId,
      found.companion,
    );
    if (existing) {
      this.names.set(found.companion, found.name);
      return this.sessionJson(existing);
    }

    const inflight = this.creating.get(key);
    if (inflight) return this.sessionJson(await inflight);

    // A new session starts with fresh runtime-side counters/history. The
    // transcript on disk is the reason worker's own persistent memory.
    this.usage.delete(key);
    this.history.delete(key);

    const p = this.opts.registry
      .ensure(
        {
          bodyId: this.opts.config.bodyId,
          companionId: found.companion,
          agentId,
          worldKey,
          link: this.opts.link,
          bus: this.opts.bus,
          provider: this.opts.provider,
          model: this.opts.model,
          storeRoot: this.opts.config.storeRoot,
          toolTimeoutMs: 10 * 60 * 1000,
          compactAtTokens: this.opts.config.compactAtTokens,
          keepRecentMessages: this.opts.config.keepRecentMessages,
          maxToolResultChars: this.opts.config.maxToolResultChars,
          planAheadMs: this.opts.config.planAheadMs,
          collab: this.collab,
          agentName: found.name,
        },
        this.abort.signal,
      )
      .finally(() => this.creating.delete(key));
    this.creating.set(key, p);

    let session: BuddySession;
    try {
      session = await p;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/claimed/i.test(message)) throw new HttpError(409, message);
      throw new HttpError(502, message);
    }
    this.names.set(found.companion, found.name);
    this.collab.register({
      companionId: session.companionId,
      name: found.name,
      reasonId: session.reasonId,
      sessionId: session.sessionId,
    });
    await this.seedHistory(session);
    this.logIface("iface.session.open", {
      session_id: session.sessionId,
      companion_id: session.companionId,
      name: found.name,
    });
    return this.sessionJson(session);
  }

  /** Rebuild the UI chat from the reason transcript after a runtime restart. */
  private async seedHistory(session: BuddySession): Promise<void> {
    if (this.history.has(session.sessionId)) return;
    const store = new AgentStore(
      this.opts.config.storeRoot,
      session.agentId,
      session.worldKey,
    );
    let rows: unknown[];
    try {
      rows = await store.transcript.readAll();
    } catch {
      return;
    }
    const messages: HistoryMessage[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const msg = row as {
        role?: unknown;
        content?: unknown;
        at?: unknown;
        timestamp?: unknown;
      };
      if (msg.role !== "user" && msg.role !== "assistant") continue;
      const raw = messageText(msg.content);
      if (!raw) continue;
      if (msg.role === "user" && isInternalUserText(raw)) continue;
      const text = msg.role === "user" ? displayChatText(raw) : raw;
      if (!text) continue;
      messages.push({
        id: newId(),
        role: msg.role === "user" ? "owner" : "buddy",
        text,
        at:
          typeof msg.at === "number"
            ? msg.at
            : typeof msg.timestamp === "number"
              ? msg.timestamp
              : Date.now(),
      });
    }
    if (messages.length > 0) {
      this.history.set(session.sessionId, messages.slice(-200));
    }
  }

  private sessionJson(session: BuddySession): Record<string, unknown> {
    return {
      session_id: session.sessionId,
      body_id: session.bodyId,
      agent_id: session.agentId,
      world_key: session.worldKey ?? null,
      companion_id: session.companionId,
      reason_id: session.reasonId,
      name: this.names.get(session.companionId) ?? "",
      plan: session.library.plan(),
      memory_index: session.library.memoryIndex(),
      experience_index: session.library.experienceIndex(),
      usage:
        this.usage.get(session.sessionId) ??
        {
          input_tokens: 0,
          output_tokens: 0,
          total_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
    };
  }

  private findSession(sessionId: string): BuddySession | undefined {
    return this.opts.registry.list().find((s) => s.sessionId === sessionId);
  }

  private send(
    type: "worker.input" | "worker.abort",
    payload: Record<string, unknown>,
    target: string,
  ): void {
    this.opts.bus.send(
      createEvent(type, "runtime-ui", payload, { traceId: newId() }),
      [target],
    );
  }
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

function resolveBuddy(
  buddies: BuddyInfo[],
  word: string,
): BuddyInfo | undefined {
  const w = word.trim();
  const byId = buddies.find((b) => b.companion === w);
  if (byId) return byId;
  const matches = buddies.filter(
    (b) => b.name.toLowerCase() === w.toLowerCase(),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "request body too large");
    chunks.push(buf);
  }
  if (size === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "JSON body must be an object");
  }
  return value as Record<string, unknown>;
}

function setCors(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Owner chat arrives wrapped as {@code <query …>…</query>} (or {@code <event …>}): show the words. */
function displayChatText(raw: string): string {
  const wrapped = raw.match(
    /<(?:query|event)\b[^>]*>([\s\S]*?)<\/(?:query|event)>/,
  );
  return (wrapped ? wrapped[1] : raw).trim();
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: unknown; text?: unknown };
    if ((b.type === "text" || b.type === "thinking") && typeof b.text === "string") {
      out.push(b.text);
    }
  }
  return out.join("");
}

function isInternalUserText(text: string): boolean {
  return (
    text.startsWith("[system]") ||
    text.startsWith("<memory>") ||
    text.startsWith("[Late result") ||
    text.startsWith("[tool call")
  );
}
