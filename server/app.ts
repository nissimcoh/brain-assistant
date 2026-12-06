import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Config } from './config.ts';
import type { Attachment, Db, Device } from './db.ts';
import { createUploads, MAX_ATTACHMENTS, MAX_UPLOAD_BYTES, UploadError, type Uploads } from './uploads.ts';
import { createAuth } from './auth.ts';
import { listModels, loadedModels, OllamaError, warmUp } from './ollama.ts';
import { type CloudDeps, createAgent, type Emit, type Engine, type Settings, shouldThink, type ThinkingMode } from './agent.ts';
import { AGENT_NAMES, STATE_NAMES, type AgentJob, type Agents, createAgents } from './agents.ts';
import { createPush, type Notice, type Push, type StoredSubscription, validSubscription, type VapidKeys } from './push.ts';
import { CATEGORY_NAMES, cloudSettings, type CloudSettings, DATA_CATEGORIES, modelName, type Provider, PROVIDER_NAMES, PROVIDERS } from './cloud.ts';
import { createFiles, defaultPolicy, type Files } from './files.ts';
import { machineMetrics, requestQuit, runningApps } from './mac.ts';
import { addDays, createGoogle, type Google, heDay, israelInstant } from './google.ts';
import { createGuard, type Guard, type GuardEvent, type GuardMode, guardSettings } from './guard.ts';
import { createHookFiles, HOOK_PATH, type HookEvent, macIdleSeconds, parseHook } from './hooks.ts';
import { homedir } from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { type Apple, createApple } from './apple.ts';
import { createWeb, type Web } from './web.ts';
import { createInfo, currencyName, formatIls, type Info, InfoError, MAIN_CURRENCIES, ratesLine, weatherLine, weatherWords } from './info.ts';
import { randomUUID } from 'node:crypto';
import { type Coin, CoinError, createCoins, type Coins, DEFAULT_COINS, formatChange, formatUsd, MAX_COINS, type Price } from './coins.ts';
import { type BriefData, coinAlerts, israelClock, mailAlert, morningBrief, morningDue, quietNow, routineSettings, type RoutineSettings, type RoutineState, waitingAgents } from './routines.ts';

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
import { createToolRegistry, defaultExec, type Exec, snippet, sensitiveReason, MAX_MEMORIES, type ToolContext, ToolInputError, type ToolRegistry } from './tools.ts';

export const VERSION = '0.23.0';

const MAX_MEMORY_CHARS = 500;

const MAX_BODY_BYTES = 1_000_000;
const MAX_MESSAGE_CHARS = 20_000;
const UUID = '[0-9a-f-]{36}';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'הבקשה גדולה מדי');
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'גוף הבקשה אינו JSON תקין');
  }
}

/** A raw request body, up to `max` bytes. */
async function readBody(req: IncomingMessage, max: number, tooBig: string): Promise<Buffer> {
  // Too big: answer at once, and let the rest of the upload drain so the phone gets the answer
  // instead of a broken connection.
  if (Number(req.headers['content-length'] ?? 0) > max) {
    req.resume();
    throw new HttpError(413, tooBig);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) over = true;
    if (!over) chunks.push(chunk as Buffer);
  }
  if (over) throw new HttpError(413, tooBig);
  return Buffer.concat(chunks);
}

/**
 * Opens a server-sent-events response. Leaving the app closes it, but the work goes on in the
 * background (see streamAgent): the emitter simply stops writing once the phone is gone.
 */
function openStream(res: ServerResponse): { emit: Emit } {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const emit: Emit = (event, data) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  return { emit };
}

function memoryText(body: Record<string, unknown>): string {
  const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
  if (!text) throw new HttpError(400, 'העובדה ריקה');
  if (text.length > MAX_MEMORY_CHARS) throw new HttpError(413, `עובדה עד ${MAX_MEMORY_CHARS} תווים`);
  if (sensitiveReason(text)) throw new HttpError(400, 'העובדה מכילה מידע רגיש שאי אפשר לשמור בזיכרון.');
  return text;
}

function titleFrom(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 40 ? `${oneLine.slice(0, 40)}…` : oneLine;
}

const THINKING_MODES: ThinkingMode[] = ['auto', 'off', 'on'];

/** Types the phone can preview; anything else downloads. HTML and SVG are deliberately not here. */
const DOWNLOAD_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};

export function createApp(
  config: Config,
  db: Db,
  options: {
    exec?: Exec;
    platform?: string;
    tools?: ToolRegistry;
    files?: Files;
    google?: Google | null;
    apple?: Apple | null;
    web?: Web | null;
    autoWarm?: boolean;
    /** Replaces the network for the cloud providers (tests). */
    cloudFetch?: typeof fetch;
    /** Claude Code / Codex on this Mac (null: none; tests pass their own). */
    agents?: Agents | null;
    /** Replaces the network for the push services (tests). */
    pushFetch?: typeof fetch;
    /** The Mac's camera (null: none; tests pass their own). */
    camera?: ToolContext['camera'] | null;
    /** How long a live view lasts before it asks again (seconds). */
    liveSeconds?: number;
    /** Crypto prices (null: none; tests pass their own). */
    coins?: Coins | null;
    /** The weather and exchange rates (null: none; tests pass their own). */
    info?: Info | null;
    /** Runs guard mode on the Mac's camera (tests pass their own; default: Brain Helper). */
    guardRun?: (dir: string, opts: { mode: GuardMode; maxSeconds: number }) => Promise<unknown>;
    /** The home folder whose ~/.claude and ~/.codex get Brain's hooks (tests pass a temporary one). */
    home?: string;
    /** Seconds since the Mac was last used (tests pass their own). */
    idleSeconds?: () => Promise<number | null>;
  } = {},
) {
  const auth = createAuth(db);
  const tools = options.tools ?? createToolRegistry();

  // ---- notifications to the phone (push.ts): sealed on the Mac, only paired devices ----
  const push: Push = createPush({
    subscriptions: { load: () => db.getSetting<StoredSubscription[]>('push.subscriptions', []), save: (l) => db.setSetting('push.subscriptions', l) },
    keys: { load: () => db.getSetting<VapidKeys | null>('push.vapid', null), save: (k) => db.setSetting('push.vapid', k) },
    activeDevices: () => new Set(db.listDevices().filter((d) => !d.revoked).map((d) => d.id)),
    fetch: options.pushFetch,
    log: (event, details) => db.audit(event, details),
  });
  /** With "show content" off, a notification only says that something happened, not what. */
  function notify(notice: Notice, opts?: { urgent?: boolean; deviceId?: string }) {
    const preview = db.getSetting<boolean>('push.preview', true);
    return push.send(preview ? notice : { ...notice, body: 'פתח את בריין כדי לראות.' }, opts).catch(() => 0);
  }

  const settings = (): Settings => ({
    localModel: db.getSetting('localModel', config.localModel),
    thinking: db.getSetting<ThinkingMode>('thinking', 'auto'),
  });
  const exec = options.exec ?? defaultExec;
  const platform = options.platform ?? process.platform;
  const files =
    options.files ??
    (() => {
      const policy = defaultPolicy(undefined, config.dataDir);
      policy.roots.push(...config.extraFileRoots);
      policy.blocked.push(...config.extraBlockedPaths);
      return createFiles(policy, exec, platform);
    })();
  // Photos and files from the phone, and photos from the Mac's camera (uploads.ts): ~/.brain/uploads.
  const uploads: Uploads = createUploads({ dir: join(config.dataDir, 'uploads'), db, exec, platform });
  const toolContext: ToolContext = {
    exec,
    platform,
    files,
    memory: {
      list: () => db.listMemories(),
      get: (id) => db.getMemory(id),
      find: (text) => db.findMemory(text),
      add: (text, conversationId) => db.addMemory(text, 'chat', conversationId),
      remove: (id) => db.deleteMemory(id),
    },
    search: (query, limit) => db.searchMessages(query, limit),
    // Gmail / Calendar / Contacts. Credentials stay on this Mac (Keychain); see google.ts.
    google:
      options.google === null
        ? undefined
        : (options.google ?? createGoogle({ dataDir: config.dataDir, exec, platform, renewDays: config.googleRenewDays })),
    // Calendar, Reminders, Contacts, Notes, Messages on this Mac, through Brain Helper (apple.ts).
    // Never the real one inside tests.
    apple:
      options.apple === null
        ? undefined
        : (options.apple ?? (process.env.NODE_TEST_CONTEXT ? undefined : createApple({ dataDir: config.dataDir, platform }))),
    // The internet, from the Mac (web.ts). Never the real one inside tests.
    web: options.web === null ? undefined : (options.web ?? (process.env.NODE_TEST_CONTEXT ? undefined : createWeb({ tavilyKey: config.tavilyKey }))),
    // Claude Code and Codex conversations on this Mac (agents.ts). Never the real ones inside tests.
    agents:
      options.agents === null
        ? undefined
        : (options.agents ??
          (process.env.NODE_TEST_CONTEXT || platform !== 'darwin'
            ? undefined
            : createAgents({
                jobs: { load: () => db.getSetting<AgentJob[]>('agents.jobs', []), save: (jobs) => db.setSetting('agents.jobs', jobs) },
                log: (event, details) => db.audit(event, details),
                onFinish: (job, next) => void notifyAgent(job, next),
                autoResume: () => routines().autoResume.on,
              }))),
    // The Mac's camera, through Brain Helper (it holds the camera permission). Never the real one inside tests.
    camera: options.camera === null ? undefined : (options.camera ?? undefined),
    // A file kept with the conversation (an email's attachment): shown to the phone, its text to the model.
    saveFile: async (name, bytes, source, conversationId) => {
      let saved;
      try {
        saved = await uploads.save(source === 'mail' ? 'mail' : 'mac', name, bytes, source, conversationId);
      } catch (err) {
        if (err instanceof UploadError) throw new Error(err.message);
        throw err;
      }
      db.audit('file.saved', { source, uploadId: saved.id, name: saved.name, size: saved.size, conversationId });
      return { attachment: uploads.attachment(saved), text: saved.text };
    },
    // A file sent to the phone stays with the conversation: the app asks for it again by this id.
    keepSent: (file) => {
      const id = randomUUID();
      db.setSetting(`sent:${id}`, { ...file, created: Date.now() });
      return id;
    },
  };
  // ---- the cloud (cloud.ts): keys stay in ~/.brain/config.json on this Mac ----
  const keyOf = (p: Provider) => (p === 'openai' ? config.openaiKey : config.anthropicKey);
  const month = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }).slice(0, 7);
  const spend = () => {
    const s = db.getSetting<{ month: string; usd: number }>('cloud.spend', { month: month(), usd: 0 });
    return s.month === month() ? s.usd : 0;
  };
  const cloud: CloudDeps = {
    settings: () => cloudSettings(db.getSetting<Partial<CloudSettings>>('cloud', {})),
    key: keyOf,
    model: (p) => config.cloudModels[p],
    spent: (usd) => db.setSetting('cloud.spend', { month: month(), usd: spend() + usd }),
    fetch: options.cloudFetch,
  };
  const cloudInfo = () => {
    const s = cloud.settings();
    const ready = agent.cloudReady();
    return {
      ...s,
      ready: ready.ok,
      reason: ready.ok ? undefined : ready.reason,
      model: config.cloudModels[s.provider],
      modelName: modelName(config.cloudModels[s.provider]),
      providers: PROVIDERS.map((p) => ({ id: p, name: PROVIDER_NAMES[p], model: config.cloudModels[p], modelName: modelName(config.cloudModels[p]), hasKey: !!keyOf(p) })),
      categories: DATA_CATEGORIES.map((c) => ({ id: c, name: CATEGORY_NAMES[c] })),
      monthUsd: Math.round(spend() * 10000) / 10000,
    };
  };

  let loadingModel: string | null = null;
  if (options.camera === undefined && toolContext.apple) {
    const apple = toolContext.apple;
    toolContext.camera = {
      available: () => apple.has('camera').catch(() => false),
      async photo(conversationId) {
        const tmp = join(config.dataDir, 'uploads', `camera-${randomUUID()}.jpg`);
        await guard?.pause();
        try {
          await apple.cameraPhoto(tmp);
          const saved = await uploads.save('mac', 'מצלמת המק.jpg', await readFile(tmp), 'camera', conversationId);
          db.audit('camera.photo', { conversationId, uploadId: saved.id });
          return uploads.attachment(saved);
        } finally {
          guard?.resume();
          await rm(tmp, { force: true });
        }
      },
    };
  }
  /** A photo kept on the Mac, for a model that can see it. */
  const imageData = (a: Attachment): string | null => {
    const u = db.getUpload(a.id);
    if (!u) return null;
    try {
      return readFileSync(uploads.pathOf(u)).toString('base64');
    } catch {
      return null;
    }
  };
  const agent = createAgent({ config, db, tools, toolContext, settings, cloud, imageData, loadingModel: () => loadingModel });

  // Ollama status is refreshed in the background so /api/health always answers instantly,
  // even while Ollama is busy loading a model.
  const ollamaStatus = { ok: false, models: [] as string[], checkedAt: 0 };
  let refreshing: Promise<void> | null = null;
  function refreshOllama(): Promise<void> {
    refreshing ??= listModels(config.ollamaUrl)
      .then((models) => {
        const cameUp = models !== null && !ollamaStatus.ok;
        if (models !== null) ollamaStatus.models = models;
        ollamaStatus.ok = models !== null;
        ollamaStatus.checkedAt = Date.now();
        // Ollama just became reachable (Brain started first, e.g. after a restart): load the model now,
        // not on the first question.
        if (cameUp && autoWarm) void prepare(true, 'Ollama זמין');
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }
  // ---- keeping the first answer fast ----
  // Loading the model takes ~5 s and reading the instructions ~7 s. Both happen ahead of time:
  // when Ollama comes up, and when the app opens or starts a new conversation.
  const autoWarm = options.autoWarm ?? !process.env.NODE_TEST_CONTEXT;
  let preparing: Promise<void> | null = null;
  let warmController: AbortController | null = null;
  let lastPrefixWarm = 0;
  let warmingPrefix = false;
  let activeChats = 0;
  function prepare(newConversation: boolean, reason: string): Promise<void> {
    if (preparing || activeChats) return preparing ?? Promise.resolve();
    const controller = new AbortController();
    warmController = controller;
    preparing = (async () => {
      const model = settings().localModel;
      const loaded = await loadedModels(config.ollamaUrl);
      if (loaded === null || controller.signal.aborted) return;
      if (!loaded.includes(model)) {
        const t = Date.now();
        loadingModel = model;
        const loaded = await warmUp(config.ollamaUrl, model, config.keepAlive, config.contextLength).finally(() => { loadingModel = null; });
        if (loaded) {
          console.log(`[warm] ${reason}: המודל ${model} נטען (${((Date.now() - t) / 1000).toFixed(1)} שנ׳)`);
        }
      }
      // Never while a conversation is answering, and not over and over.
      if (newConversation && activeChats === 0 && !controller.signal.aborted) {
        // The user left the previous conversation, so its cache no longer matters: name it now
        // (and up to 2 older ones), then read the new conversation's start last.
        let named = 0;
        for (const c of db.untitledConversations(3)) {
          if (activeChats > 0 || controller.signal.aborted) return;
          const name = await agent.nameConversation(c.id, controller.signal).catch(() => null);
          if (name) console.log(`[warm] שם לשיחה: ${name}`);
          named++;
        }
        // Not over and over, unless naming just pushed the warm start out of the cache.
        if (activeChats > 0 || controller.signal.aborted || (!named && Date.now() - lastPrefixWarm < 20_000)) return;
        warmingPrefix = true;
        const r = await agent.warm(controller.signal).finally(() => { warmingPrefix = false; });
        if (controller.signal.aborted) return;
        lastPrefixWarm = Date.now();
        console.log(`[warm] ${reason}: ההוראות נקראו מראש (${r.promptTokens ?? '?'} טוקנים, ${((r.promptMs ?? 0) / 1000).toFixed(1)} שנ׳)`);
      }
    })()
      .catch((err) => console.warn(`[warm] ${reason}: ${(err as Error).message}`))
      .finally(() => {
        preparing = null;
        warmController = null;
      });
    return preparing;
  }
  // Messages to Claude Code / Codex that wait for a usage reset go out on time.
  if (toolContext.agents && !process.env.NODE_TEST_CONTEXT) {
    toolContext.agents.recover();
    setInterval(() => toolContext.agents?.tick(), 60_000).unref();
  }
  // Uploads never used in a message, and those of deleted conversations.
  if (!process.env.NODE_TEST_CONTEXT) {
    void uploads.cleanup().catch(() => {});
    setInterval(() => void uploads.cleanup().catch(() => {}), 3600_000).unref();
  }
  if (autoWarm) {
    void refreshOllama();
    setInterval(() => void refreshOllama(), 15_000).unref();
    if (platform === 'darwin') {
      setTimeout(() => void googleRenewalReminder(), 60_000).unref();
      setInterval(() => void googleRenewalReminder(), 3600_000).unref();
    }
  }

  /**
   * While the Google app is in Testing, Google cancels the permission every 7 days. A day before,
   * a notification on the Mac (once per account and date); the phone shows it when the app opens.
   */
  async function googleRenewalReminder() {
    const g = toolContext.google;
    if (!g) return [];
    const sent: string[] = [];
    for (const a of (await g.status()).accounts) {
      if (!a.renewBy || a.renewBy - Date.now() > 86_400_000) continue;
      const key = `google.reminded.${a.key}`;
      if (db.getSetting<number>(key, 0) === a.renewBy) continue;
      db.setSetting(key, a.renewBy);
      const text =
        a.renewBy > Date.now()
          ? `החיבור של ${a.label} (${a.email}) פג מחר. בטרמינל: npm run google:connect`
          : `החיבור של ${a.label} (${a.email}) פג. בטרמינל: npm run google:connect`;
      await exec('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Brain – Google"', '-e', 'end run', text]).catch(() => {});
      void notify({ title: 'Google צריך חידוש', body: text, tag: `google-${a.key}` });
      sent.push(a.email);
    }
    return sent;
  }

  /** An answer finished after the phone left the app: what it says, or the approval it waits for. */
  async function notifyAnswer(conversationId: string) {
    const conv = db.getConversation(conversationId);
    if (!conv) return;
    const url = `/?c=${conversationId}`;
    const pending = db.pendingActions(conversationId)[0];
    if (pending) {
      const what = tools.get(pending.tool)?.label ?? 'פעולה';
      await notify({ title: 'מחכה לאישור שלך', body: `${what} · ${conv.title}`, url, tag: conversationId }, { urgent: true });
      return;
    }
    const last = db.listMessages(conversationId).reverse().find((m) => m.role === 'assistant' && m.content.trim());
    if (!last) return;
    await notify({ title: conv.title || 'בריין', body: last.content, url, tag: conversationId });
  }

  /** A message sent to Claude Code / Codex came back. */
  async function notifyAgent(job: AgentJob, next?: number) {
    const title = `${AGENT_NAMES[job.agent]} · ${job.project}`;
    const at = (t: number) => new Date(t).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
    const body =
      job.status === 'done' ? `סיים: ${job.result || 'בלי סיכום.'}` :
      job.status === 'limited'
        ? next
          ? `נגמר ה־usage. אשלח לו להמשיך ב־${at(next)}.`
          : routines().autoResume.on
            ? 'נגמר ה־usage, וכבר ניסיתי להמשיך 5 פעמים. כדאי לבדוק בשיחה.'
            : 'נגמר ה־usage. ההמשך האוטומטי כבוי ברוטינות.'
        :
      `נעצר: ${job.result || 'שגיאה.'}`;
    await notify({ title, body, tag: `agent-${job.sessionId}` });
  }

  // ---- Home, Tasks and Routines (coins.ts, routines.ts) ----
  const coins: Coins | undefined =
    options.coins === null ? undefined : (options.coins ?? (process.env.NODE_TEST_CONTEXT ? undefined : createCoins()));
  const coinList = () => db.getSetting<Coin[]>('coins.list', DEFAULT_COINS);
  const routines = (): RoutineSettings => routineSettings(db.getSetting('routines', {}));
  const routineState = () => db.getSetting<RoutineState>('routines.state', {});
  // The weather and the Bank of Israel's rates (info.ts): public, no key. Never the real ones inside tests.
  const info: Info | undefined =
    options.info === null ? undefined : (options.info ?? (process.env.NODE_TEST_CONTEXT ? undefined : createInfo()));
  toolContext.info = info;
  toolContext.coins = coins ? { prices: coins.prices, resolve: coins.resolve, list: coinList } : undefined;
  toolContext.homeCity = () => routines().morning.city;
  const saveRoutineState = (patch: Partial<RoutineState>) => db.setSetting('routines.state', { ...routineState(), ...patch });
  const markRun = (k: keyof NonNullable<RoutineState['last']>) => saveRoutineState({ last: { ...(routineState().last ?? {}), [k]: Date.now() } });

  // ---- Claude Code and Codex hooks (hooks.ts): what they finished, or that they need you, as it happens ----
  const hookSecret = () => {
    let s = db.getSetting<string>('agents.hookSecret', '');
    if (!s) {
      s = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
      db.setSetting('agents.hookSecret', s);
    }
    return s;
  };
  const hookFiles = createHookFiles({ home: options.home ?? homedir(), port: config.port, secret: hookSecret });
  const idleSeconds = options.idleSeconds ?? (() => (platform === 'darwin' ? macIdleSeconds(exec) : Promise.resolve(null)));

  async function agentHook(e: HookEvent) {
    const s = routines();
    db.setSetting('agents.lastHook', { at: Date.now(), agent: e.agent, kind: e.kind, project: e.project, sessionId: e.sessionId });
    db.audit('agent.hook', { agent: e.agent, kind: e.kind, project: e.project });
    if (!s.agentWaiting.on) return 'off';
    // A message Brain itself sent: Brain reports its end on its own (notifyAgent).
    if (toolContext.agents?.jobsFor(e.sessionId).some((j) => j.status === 'running')) return 'brain';
    // At the Mac you see it yourself.
    if (s.agentWaiting.onlyAway) {
      const idle = await idleSeconds();
      if (idle !== null && idle < 120) return 'at-mac';
    }
    markRun('agents');
    const name = e.agent === 'claude' ? 'Claude Code' : 'Codex';
    await notify(
      {
        title: `${name} · ${e.project}`,
        body: e.kind === 'done' ? `סיים: ${e.text || 'בלי סיכום.'}` : `צריך אותך: ${e.text}`,
        url: '/#tasks',
        tag: `agent-${e.sessionId}`,
      },
      { urgent: e.kind === 'needs-you' },
    );
    return 'sent';
  }

  /**
   * Answers that are slow to get (Brain Helper starts a process per question, Gmail is a round trip) are kept
   * for a short while, and asking again while one is on its way waits for that one instead of starting another.
   */
  const memo = new Map<string, { at: number; value?: unknown; pending?: Promise<unknown> }>();
  function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
    const m = memo.get(key);
    if (m?.pending) return m.pending as Promise<T>;
    if (m && 'value' in m && Date.now() - m.at < ms) return Promise.resolve(m.value as T);
    const pending = fn().then(
      (value) => {
        memo.set(key, { at: Date.now(), value });
        return value;
      },
      (err) => {
        memo.delete(key);
        throw err;
      },
    );
    memo.set(key, { ...(m ?? { at: 0 }), pending });
    return pending;
  }

  /** A part of a screen that may fail on its own (no permission, no internet) without failing the screen. */
  async function part<T>(fn: () => Promise<T>, ms = 15_000): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    try {
      const value = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref())]);
      return { ok: true, value };
    } catch (err) {
      const e = err as { userMessage?: string; message?: string };
      const error = e.userMessage ?? (e.message === 'timeout' ? 'לא ענה בזמן' : err instanceof CoinError || err instanceof InfoError ? e.message : 'לא זמין כרגע');
      return { ok: false, error: error ?? 'לא זמין כרגע' };
    }
  }

  /** Today's calendar: Apple's calendar when it's allowed, otherwise Google's. */
  async function todayEvents(): Promise<{ title: string; time: string; allDay: boolean; location: string }[]> {
    const { ymd } = israelClock();
    const apple = toolContext.apple;
    const hm = (iso: string, allDay: boolean) => (allDay || iso.length <= 10 ? '' : iso.slice(11, 16));
    if (apple && (await apple.has('calendar'))) {
      const list = await apple.events(ymd, addDays(ymd, 1));
      return list
        .filter((e) => e.allDay || e.end.slice(0, 16) > `${ymd}T${israelClock().hm}` || e.start.slice(0, 10) === ymd)
        .map((e) => ({ title: e.title, time: hm(e.start, e.allDay), allDay: e.allDay, location: e.location }))
        .sort((a, b) => (a.time || '00:00').localeCompare(b.time || '00:00'));
    }
    const g = toolContext.google;
    if (!g) return [];
    const { events } = await g.listEvents(ymd, ymd);
    return events
      .map((e) => ({ title: e.title, time: hm(e.start, e.allDay), allDay: e.allDay, location: e.location }))
      .sort((a, b) => (a.time || '00:00').localeCompare(b.time || '00:00'));
  }

  /** Open reminders due today or earlier. */
  async function todayReminders(): Promise<{ id: string; title: string; due: string; late: boolean }[]> {
    const apple = toolContext.apple;
    if (!apple || !(await apple.has('reminders'))) return [];
    const { ymd } = israelClock();
    return (await apple.reminders())
      .filter((r) => r.due && r.due.slice(0, 10) <= ymd)
      .sort((a, b) => a.due.localeCompare(b.due))
      .map((r) => ({ id: r.id, title: r.title, due: r.due.length > 10 ? r.due.slice(11, 16) : '', late: r.due.slice(0, 10) < ymd }));
  }

  async function mailCounts() {
    const g = toolContext.google;
    if (!g || !(await g.status()).accounts.length) return [];
    return g.unreadCounts();
  }

  const priceView = (p: Price) => ({ symbol: p.symbol, usd: p.usd, price: formatUsd(p.usd), change: Math.round(p.change24h * 10) / 10, changeText: formatChange(p.change24h) });

  /** The weather for Home: now, and today with the next days. */
  async function weatherView() {
    if (!info) return null;
    const w = await info.weather(routines().morning.city);
    const day = (d: (typeof w.days)[number]) => ({ date: d.date, max: d.max, min: d.min, rain: d.rainChance, ...weatherWords(d.code) });
    return {
      place: w.place,
      now: { temp: w.now.temp, feels: w.now.feels, humidity: w.now.humidity, wind: w.now.wind, ...weatherWords(w.now.code) },
      today: day(w.days[0]),
      sunset: w.days[0].sunset,
      next: w.days.slice(1, 4).map(day),
      hours: w.hours.map((h) => ({ time: h.time, temp: h.temp, rain: h.rainChance, ...weatherWords(h.code) })),
    };
  }

  async function ratesView() {
    if (!info) return [];
    const rates = await info.rates();
    return MAIN_CURRENCIES.map((c) => rates.find((r) => r.code === c))
      .filter((r) => !!r)
      .map((r) => ({ code: r!.code, name: currencyName(r!.code), price: formatIls(r!.ils), change: Math.round(r!.change * 10) / 10, changeText: formatChange(r!.change) }));
  }

  async function homeView() {
    const now = new Date();
    const { ymd, hm } = israelClock(now);
    const h = Number(hm.slice(0, 2));
    const greeting = h >= 5 && h < 12 ? 'בוקר טוב' : h >= 12 && h < 17 ? 'צהריים טובים' : h >= 17 && h < 21 ? 'ערב טוב' : 'לילה טוב';
    const pending = db.allPendingActions(5);
    const [events, reminders, mail, prices, weather, rates] = await Promise.all([
      part(() => cached('events', 60_000, todayEvents)),
      part(() => cached('reminders', 60_000, todayReminders)),
      part(() => cached('mail', 120_000, mailCounts)),
      part(async () => (coins ? (await coins.prices(coinList())).map(priceView) : [])),
      part(weatherView),
      part(ratesView),
    ]);
    const first = pending[0];
    return {
      greeting,
      date: heDay(ymd).replace(/, (\d+)\.(\d+)$/, (_, d, m) => `, ${d} ב${MONTHS[Number(m) - 1]}`),
      pending: {
        count: pending.length,
        first: first ? { conversationId: first.conversation_id, label: tools.get(first.tool)?.label ?? first.tool, title: db.getConversation(first.conversation_id)?.title ?? '' } : null,
      },
      events,
      reminders,
      mail,
      coins: prices,
      coinsEnabled: Boolean(coins),
      weather,
      rates,
      infoEnabled: Boolean(info),
    };
  }

  async function tasksView() {
    const pending = db.allPendingActions(20).map((a) => ({
      ...agent.present(a),
      conversationId: a.conversation_id,
      conversationTitle: db.getConversation(a.conversation_id)?.title ?? '',
      createdAt: a.created_at,
    }));
    const background = [...runs.entries()].map(([conversationId, r]) => ({
      conversationId,
      title: db.getConversation(conversationId)?.title ?? 'שיחה',
      progress: r.label,
    }));
    const ag = toolContext.agents;
    const sessions = ag
      ? ag
          .sessions(8)
          .filter((x) => x.state === 'working' || Date.now() - x.updatedAt < 24 * 3600_000)
          .map((x) => {
            const jobs = ag.jobsFor(x.id);
            const scheduled = jobs.find((j) => j.status === 'scheduled');
            const running = jobs.some((j) => j.status === 'running');
            const last = [...x.turns].reverse().find((t) => t.role === 'agent');
            return {
              id: x.id,
              agent: x.agent,
              agentName: AGENT_NAMES[x.agent],
              project: x.project,
              title: x.title,
              state: running ? 'working' : x.state,
              updatedAt: x.updatedAt,
              resumeAt: scheduled?.runAt ?? null,
              last: last ? last.text.slice(0, 220) : '',
            };
          })
      : [];
    const { ymd } = israelClock();
    const since = israelInstant(ymd).getTime();
    const done = db.actionsDoneSince(since, 10).map((a) => ({
      id: a.id,
      label: tools.get(a.tool)?.label ?? a.tool,
      conversationId: a.conversation_id,
      ok: a.status === 'done',
      at: a.decided_at,
    }));
    return { pending, background, agents: sessions, agentsAvailable: Boolean(ag), done };
  }

  /**
   * Important mail: every 5 minutes, outside the quiet hours. Only messages not seen before are fetched, and the
   * very first look only learns what's already there (no flood of old mail).
   */
  let mailCheckedAt = 0;
  async function importantMailTick(s: RoutineSettings) {
    const g = toolContext.google;
    if (!g || !s.importantMail.on || Date.now() - mailCheckedAt < 5 * 60_000) return;
    if (quietNow(s.importantMail.quietFrom, s.importantMail.quietTo)) return;
    mailCheckedAt = Date.now();
    if (!(await g.status()).accounts.length) return;
    markRun('mailChecked');
    const state = routineState();
    const seen = new Set(state.mail ?? []);
    const { mails } = await g.searchMail('is:unread is:important category:primary newer_than:2d', 15, undefined, (id) => seen.has(id));
    const fresh = mails.filter((m) => !seen.has(m.id));
    saveRoutineState({ mail: [...fresh.map((m) => m.id), ...(state.mail ?? [])].slice(0, 300), mailPrimed: true });
    if (!fresh.length || !state.mailPrimed) return;
    db.audit('routine.mail', { count: fresh.length });
    markRun('mail');
    await notify({ ...mailAlert(fresh), url: '/#home', tag: 'mail' });
  }

  /** Every minute: the morning summary, coin alerts, agents that wait for you, and important mail. */
  async function routineTick() {
    const s = routines();
    await importantMailTick(s).catch(() => {});
    const state = routineState();
    if (morningDue(s, state)) {
      saveRoutineState({ morning: israelClock().ymd });
      memo.clear();
      const [events, reminders, mail, prices, weather, rates] = await Promise.all([
        part(() => cached('events', 60_000, todayEvents)),
        part(() => cached('reminders', 60_000, todayReminders)),
        part(() => cached('mail', 120_000, mailCounts)),
        part(async () => (coins ? coins.prices(coinList()) : [])),
        part(async () => (info ? weatherLine(await info.weather(s.morning.city)) : '')),
        part(async () => (info ? ratesLine(await info.rates()) : '')),
      ]);
      const data: BriefData = {
        events: events.ok ? events.value : [],
        reminders: reminders.ok ? reminders.value.map((r) => r.title) : [],
        mail: mail.ok ? mail.value : [],
        coins: prices.ok ? prices.value : [],
        weather: weather.ok ? weather.value : '',
        rates: rates.ok ? rates.value : '',
      };
      const brief = morningBrief(data);
      db.audit('routine.morning', { events: data.events.length, reminders: data.reminders.length });
      markRun('morning');
      await notify({ ...brief, url: '/#home', tag: 'morning' });
    }
    if (coins && s.coinAlert.on) {
      const prices = await part(() => coins.prices(coinList()));
      if (prices.ok) {
        const alerts = coinAlerts(prices.value, s, state);
        if (alerts.length) {
          saveRoutineState({ coins: { ...(state.coins ?? {}), ...Object.fromEntries(alerts.map((a) => [a.price.symbol, a.key])) } });
          markRun('coins');
          for (const { price } of alerts) {
            await notify({ title: `${price.symbol} ${formatChange(price.change24h)} ב־24 שעות`, body: `המחיר עכשיו ${formatUsd(price.usd)}`, url: '/#home', tag: `coin-${price.symbol}` });
          }
        }
      }
    }
    const ag = toolContext.agents;
    // With the hooks connected, updates come from Claude Code and Codex themselves (see agentHook); this guess from
    // their files is only for a Mac without them.
    const hooked = Date.now() - (db.getSetting<{ at: number } | null>('agents.lastHook', null)?.at ?? 0) < 14 * 86_400_000;
    if (ag && s.agentWaiting.on && !hooked) {
      const sentByBrain = (id: string) => ag.jobsFor(id).some((j) => j.status === 'running' || j.status === 'scheduled' || (j.endedAt ?? 0) > Date.now() - 6 * 3600_000);
      const waiting = waitingAgents(ag.sessions(8), s, state, sentByBrain);
      if (waiting.length) {
        saveRoutineState({ agents: { ...(state.agents ?? {}), ...Object.fromEntries(waiting.map((w) => [w.id, w.updatedAt])) } });
        markRun('agents');
        for (const w of waiting) {
          await notify({ title: `${AGENT_NAMES[w.agent]} · ${w.project}`, body: STATE_NAMES[w.state], url: '/#tasks', tag: `agent-${w.id}` });
        }
      }
    }
  }

  // ---- guard mode (guard.ts): the Mac's camera watches while you're away ----
  const guardRun =
    options.guardRun ??
    (toolContext.apple && !process.env.NODE_TEST_CONTEXT ? (dir: string, o: { mode: GuardMode; maxSeconds: number }) => toolContext.apple!.cameraGuard(dir, o) : null);
  const guardEvents = () => db.getSetting<GuardEvent[]>('guard.events', []);
  const guard: Guard | null = guardRun
    ? createGuard({
        dir: join(config.dataDir, 'guard'),
        run: guardRun,
        settings: () => guardSettings(db.getSetting('guard', {})),
        log: (event, details) => db.audit(event, details),
        onEvent: (e) => {
          db.setSetting('guard.events', [e, ...guardEvents()].slice(0, 50));
          db.audit('guard.event', { id: e.id, people: e.people });
          const time = new Date(e.at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
          void notify(
            {
              title: e.people ? 'מצב שמירה: מישהו בבית' : 'מצב שמירה: זוהתה תנועה',
              body: e.people > 1 ? `${e.people} אנשים מול המצלמה של המק · ${time}` : `מול המצלמה של המק · ${time}`,
              url: '/#mac',
              tag: 'guard',
            },
            { urgent: true },
          );
        },
      })
    : null;
  if (guard && !process.env.NODE_TEST_CONTEXT) void guard.cleanup().then(() => guard.apply());

  function guardView() {
    return {
      available: Boolean(guard),
      settings: guardSettings(db.getSetting('guard', {})),
      ...(guard?.status() ?? { running: false, paused: false, error: '', since: 0 }),
      events: guardEvents().filter((e) => guard?.picture(e.id)),
    };
  }

  if (!process.env.NODE_TEST_CONTEXT) {
    setTimeout(() => void routineTick().catch(() => {}), 20_000).unref();
    setInterval(() => void routineTick().catch(() => {}), 60_000).unref();
  }

  async function ollama(maxWaitMs: number) {
    if (Date.now() - ollamaStatus.checkedAt > 10_000) {
      await Promise.race([refreshOllama(), new Promise((r) => setTimeout(r, maxWaitMs))]);
    }
    return ollamaStatus;
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const root = normalize(config.webDir + sep);
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) throw new HttpError(404, 'לא נמצא');
    let target = file;
    try {
      const s = await stat(target);
      if (s.isDirectory()) target = join(target, 'index.html');
    } catch {
      // Unknown paths fall back to the app shell (single-page app).
      if (extname(rel)) throw new HttpError(404, 'לא נמצא');
      target = join(root, 'index.html');
    }
    const body = await readFile(target);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': CONTENT_TYPES[extname(target)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  /** Runs the agent on a stream and turns failures into a Hebrew error event. */
  /**
   * Answers being worked on, by conversation. They keep going when the phone leaves the app;
   * only the stop button (or a new message in the same conversation) stops one.
   */
  const runs = new Map<string, { controller: AbortController; done: Promise<void>; label: string }>();
  const actionProgress = new Map<string, { label: string }>();
  function runStatus(id: string) {
    const active = runs.get(id) ?? actionProgress.get(id);
    return active ? { running: true, progress: active.label } : { running: false };
  }

  async function stopRun(conversationId: string) {
    const r = runs.get(conversationId);
    if (!r) return false;
    r.controller.abort();
    await r.done;
    return true;
  }

  /**
   * One question, one answer, no streaming: for Siri, the Action button and other Shortcuts (POST /api/ask).
   * A question within 10 minutes of the last one continues the same conversation, so "and tomorrow?" works.
   * An answer that takes longer than the Shortcut waits goes on at the Mac and arrives as a notification.
   */
  async function ask(req: IncomingMessage, res: ServerResponse, device: Device, url: URL) {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new HttpError(400, 'השאלה ריקה');
    if (text.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'השאלה ארוכה מדי');
    const key = `ask.last.${device.id}`;
    const last = db.getSetting<{ id: string; at: number } | null>(key, null);
    let conversation = last && body.fresh !== true && Date.now() - last.at < 10 * 60_000 ? db.getConversation(last.id) : undefined;
    conversation ??= db.createConversation(titleFrom(text));
    const id = conversation.id;
    await stopRun(id);
    agent.expirePending(id);
    db.addMessage(id, 'user', text);
    db.setSetting(key, { id, at: Date.now() });
    db.audit('ask', { deviceId: device.id, conversationId: id });

    let approval: { label: string; summary: string } | null = null;
    let choice = false;
    let failed = '';
    const controller = new AbortController();
    let finish!: () => void;
    const run = { controller, done: new Promise<void>((r) => (finish = r)), label: 'עונה ל־Siri…' };
    runs.set(id, run);
    const emit: Emit = (event, data) => {
      if (event === 'progress') run.label = (data as { label: string }).label;
      if (event === 'approval') approval = data as { label: string; summary: string };
      if (event === 'choice') choice = true;
    };
    activeChats++;
    const working = agent
      .run(id, emit, { think: false, deviceId: device.id, signal: controller.signal, autoThinking: false })
      .catch((err) => {
        failed = err instanceof OllamaError ? err.userMessage : 'שגיאה לא צפויה בשירות.';
        db.audit('chat.error', { deviceId: device.id, conversationId: id, error: String(err) });
      })
      .finally(() => {
        activeChats--;
        if (runs.get(id)?.controller === controller) runs.delete(id);
        finish();
      });
    const waitMs = Math.min(55_000, Math.max(5_000, Number(url.searchParams.get('wait')) * 1000 || 45_000));
    const inTime = await Promise.race([working.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), waitMs))]);

    let answer: string;
    if (!inTime) {
      answer = 'זה לוקח קצת יותר זמן. אני ממשיך במק ואשלח לך התראה כשהתשובה מוכנה.';
      void working.then(() => notifyAnswer(id));
    } else if (failed) answer = failed;
    else if (approval) {
      const a = approval as { label: string; summary: string };
      answer = `מחכה לאישור שלך באפליקציה: ${a.label}. ${a.summary}`;
      void notifyAnswer(id);
    } else if (choice) answer = 'זו משימה מורכבת. פתח את בריין כדי לבחור אם לענות במק או בענן.';
    else {
      const reply = db.listMessages(id).reverse().find((m) => m.role === 'assistant' && m.content.trim());
      answer = reply?.content.trim() || 'לא היה לי מה לענות.';
    }
    // For speaking aloud: no Markdown marks.
    const spoken = answer.replace(/\*\*|__|`{1,3}|^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '');
    if (url.searchParams.get('format') === 'text') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(spoken);
      return;
    }
    send(res, 200, { answer: spoken, conversationId: id, done: inTime, waitingForApproval: Boolean(approval) });
  }

  async function streamAgent(res: ServerResponse, emit: Emit, conversationId: string, device: Device, think: boolean, engine?: Engine) {
    const controller = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    const run = { controller, done, label: 'מכין את השיחה…' };
    runs.set(conversationId, run);
    const report: Emit = (event, data) => {
      if (event === 'progress') run.label = (data as { label: string }).label;
      emit(event, data);
    };
    activeChats++;
    // The first message of a new conversation needs exactly the start the warm-up is reading: let it
    // finish (Ollama answers right after it, from its cache). Stopping it would throw ~15 s of reading away.
    if (!(warmingPrefix && db.listMessages(conversationId).length <= 1)) warmController?.abort();
    try {
      await agent.run(conversationId, report, { think, deviceId: device.id, signal: controller.signal, autoThinking: settings().thinking === 'auto', engine });
    } catch (err) {
      const userMsg = err instanceof OllamaError ? err.userMessage : 'שגיאה לא צפויה בשירות.';
      console.error('[agent]', err);
      db.audit('chat.error', { deviceId: device.id, conversationId, error: String(err) });
      // The phone may be gone: keep the error in the conversation, so it shows when the user returns.
      if (res.destroyed && !controller.signal.aborted) db.addMessage(conversationId, 'assistant', `⚠ ${userMsg}`, { engine: agent.currentEngine(conversationId) });
      emit('error', { message: userMsg });
    } finally {
      activeChats--;
      if (runs.get(conversationId)?.controller === controller) runs.delete(conversationId);
      finish();
    }
    // The phone left while Brain was answering: tell it the answer is ready (not after a stop).
    if (res.destroyed && !controller.signal.aborted) void notifyAnswer(conversationId);
    if (!res.destroyed) res.end();
  }

  // ---- live view from the Mac's camera ----
  // Only one at a time; the newest viewer takes over. The helper writes the newest frame to a folder in
  // ~/.brain and stops on its own if Brain stops touching it. Frames go to the phone as [4-byte length][JPEG].
  const liveSeconds = options.liveSeconds ?? 300;
  interface LiveSession {
    dir: string;
    deviceId: string;
    talk: boolean;
    talked: boolean;
    seq: number;
    stop: () => void;
    /** For the app's technical details: what went through Brain, and when. */
    stats: { started: number; firstFrameMs: number; audioSent: number; talkChunks: number; talkBytes: number; firstTalkMs: number };
  }
  let live: LiveSession | null = null;
  /**
   * Live view of the Mac's camera. Version 1 (older apps): [length][JPEG]… Version 2: [kind][length][bytes]…,
   * kind 1 = a JPEG frame, kind 2 = sound from the Mac's microphone (16 kHz mono 16-bit), when the phone asked to listen.
   * Talking goes the other way, through POST /api/camera/talk, while the view is open.
   */
  async function cameraLive(res: ServerResponse, device: Device, params: URLSearchParams) {
    const apple = toolContext.apple;
    if (!toolContext.camera || !apple || !(await toolContext.camera.available().catch(() => false))) {
      throw new HttpError(409, 'המצלמה של המק לא מחוברת לבריין. במק: npm run apple:setup');
    }
    const v2 = params.get('v') === '2';
    // Guard mode lets go of the camera while you watch, and takes it back after.
    await guard?.pause();
    try {
      await liveView(res, device, params, v2);
    } finally {
      guard?.resume();
    }
  }

  async function liveView(res: ServerResponse, device: Device, params: URLSearchParams, v2: boolean) {
    const apple = toolContext.apple!;
    const listen = v2 && params.get('listen') === '1';
    const talk = v2 && params.get('talk') === '1';
    live?.stop();
    const dir = join(config.dataDir, 'camera-live', randomUUID());
    await mkdir(join(dir, 'talk'), { recursive: true, mode: 0o700 });
    const alive = join(dir, 'alive');
    const frame = join(dir, 'frame.jpg');
    const audioFile = join(dir, 'audio.pcm');
    await writeFile(alive, '', { mode: 0o600 });
    let stopped = false;
    const session: LiveSession = {
      dir,
      deviceId: device.id,
      talk,
      talked: false,
      seq: 0,
      stats: { started: Date.now(), firstFrameMs: -1, audioSent: 0, talkChunks: 0, talkBytes: 0, firstTalkMs: -1 },
      stop: () => {
        if (stopped) return;
        stopped = true;
        void writeFile(join(dir, 'stop'), '').catch(() => {});
      },
    };
    live = session;
    res.on('close', session.stop);
    const started = Date.now();
    let helperError: Error | null = null;
    let helperDone = false;
    const helper = apple
      .cameraLive(dir, liveSeconds, 5, { listen, talk })
      .catch((err: Error) => { helperError = err; })
      .finally(() => { helperDone = true; });
    const touch = setInterval(() => void utimes(alive, new Date(), new Date()).catch(() => {}), 2000);
    const name = device.name || 'מכשיר מצומד';
    db.audit('camera.live.started', { deviceId: device.id, listen, talk });
    // Whoever is at the Mac sees that someone is watching (as well as the camera's green light, and the
    // orange microphone light while listening).
    if (platform === 'darwin') {
      const what = listen ? 'צפייה חיה ושמע מהמק' : 'צפייה חיה במצלמה של המק';
      void exec('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Brain"', '-e', 'end run',
        `${what} מ־${name}`]).catch(() => {});
    }
    let frames = 0;
    let last = 0;
    let audioAt = -1;
    let audioBytes = 0;
    const packet = (kind: number, body: Buffer) => {
      if (v2) {
        const head = Buffer.alloc(5);
        head.writeUInt8(kind, 0);
        head.writeUInt32BE(body.length, 1);
        res.write(head);
      } else {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(body.length);
        res.write(len);
      }
      res.write(body);
    };
    try {
      while (!stopped && !res.destroyed) {
        const st = await stat(frame).catch(() => null);
        if (st && st.mtimeMs !== last) {
          last = st.mtimeMs;
          const jpeg = await readFile(frame).catch(() => null);
          // A slow connection skips frames instead of piling them up.
          if (jpeg?.length && res.writableLength < 512 * 1024) {
            if (!frames) {
              res.writeHead(200, {
                ...SECURITY_HEADERS,
                'content-type': 'application/octet-stream',
                'cache-control': 'no-store',
                'x-live-seconds': String(liveSeconds),
                'x-live-audio': (await readFile(join(dir, 'audio-state'), 'utf8').catch(() => '')) || (listen || talk ? 'on' : 'off'),
              });
            }
            packet(1, jpeg);
            if (!frames) session.stats.firstFrameMs = Date.now() - started;
            frames++;
          }
        }
        // Sound: only what was recorded since the picture started, and never a backlog on a slow connection.
        if (listen && frames) {
          const size = (await stat(audioFile).catch(() => null))?.size ?? 0;
          if (audioAt < 0 || size - audioAt > 16000 * 2) audioAt = size - (size % 2);
          const take = Math.min(size - audioAt, 64 * 1024) & ~1;
          if (take > 0) {
            const fh = await open(audioFile, 'r').catch(() => null);
            if (fh) {
              const chunk = Buffer.alloc(take);
              const { bytesRead } = await fh.read(chunk, 0, take, audioAt).catch(() => ({ bytesRead: 0 }));
              await fh.close().catch(() => {});
              audioAt += bytesRead;
              audioBytes += bytesRead;
              if (bytesRead && res.writableLength < 512 * 1024) {
                packet(2, chunk.subarray(0, bytesRead));
                session.stats.audioSent += bytesRead;
              }
            }
          }
        }
        if (helperDone) break;
        if (!frames && Date.now() - started > 15_000) break;
        await new Promise((r) => setTimeout(r, listen ? 60 : 100));
      }
    } finally {
      clearInterval(touch);
      session.stop();
      if (live === session) live = null;
      await helper;
      await rm(dir, { recursive: true, force: true });
      db.audit('camera.live.stopped', {
        deviceId: device.id,
        seconds: Math.round((Date.now() - started) / 1000),
        frames,
        ...(listen ? { listenedSeconds: Math.round(audioBytes / 32000) } : {}),
        ...(talk ? { talked: session.talked } : {}),
      });
    }
    if (!frames) throw new HttpError(503, (helperError as Error | null)?.message ?? 'המצלמה של המק לא שלחה תמונה.');
    if (!res.destroyed) res.end();
  }

  /** A piece of what the phone says (16 kHz mono 16-bit), played on the Mac's speakers by the open live view. */
  async function cameraTalk(req: IncomingMessage, device: Device) {
    const session = live;
    if (!session || session.deviceId !== device.id || !session.talk) {
      req.resume();
      throw new HttpError(409, 'אין צפייה חיה פתוחה עם דיבור.');
    }
    const body = await readBody(req, 128 * 1024, 'קטע הדיבור ארוך מדי');
    if (!body.length || body.length % 2) throw new HttpError(400, 'שמע לא תקין');
    const file = join(session.dir, 'talk', `${String(++session.seq).padStart(8, '0')}.pcm`);
    await writeFile(`${file}.part`, body, { mode: 0o600 });
    await rename(`${file}.part`, file);
    session.stats.talkChunks++;
    session.stats.talkBytes += body.length;
    if (session.stats.firstTalkMs < 0) session.stats.firstTalkMs = Date.now() - session.stats.started;
    if (!session.talked) {
      session.talked = true;
      db.audit('camera.talk', { deviceId: device.id });
    }
  }

  async function chat(req: IncomingMessage, res: ServerResponse, device: Device) {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    // Photos and files sent from the phone just before (POST /api/uploads), by id.
    const ids = Array.isArray(body.attachments) ? body.attachments.filter((x): x is string => typeof x === 'string') : [];
    if (ids.length > MAX_ATTACHMENTS) throw new HttpError(400, `אפשר לצרף עד ${MAX_ATTACHMENTS} קבצים להודעה`);
    const ups = ids.map((id) => db.getUpload(id));
    if (ups.some((u) => !u)) throw new HttpError(404, 'קובץ מצורף לא נמצא במק. נסה לצרף אותו שוב.');
    if (!text && !ups.length) throw new HttpError(400, 'ההודעה ריקה');
    if (text.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'ההודעה ארוכה מדי');
    // The switch in the app: answer this conversation in the cloud, or on the Mac (from now on).
    const engine = body.engine === 'cloud' || body.engine === 'local' ? (body.engine as Engine) : undefined;

    let conversation = typeof body.conversationId === 'string' ? db.getConversation(body.conversationId) : undefined;
    if (body.conversationId && !conversation) throw new HttpError(404, 'השיחה לא נמצאה');
    if (ups.some((u) => u!.conversation_id && u!.conversation_id !== conversation?.id)) throw new HttpError(409, 'הקובץ הזה כבר שייך לשיחה אחרת');
    conversation ??= db.createConversation(titleFrom(text || (ups[0]!.kind === 'image' ? 'תמונה' : ups[0]!.name)));

    // A new message replaces an answer still being worked on in this conversation.
    await stopRun(conversation.id);
    agent.expirePending(conversation.id);
    db.attachUploads(ids, conversation.id);
    const userMessage = db.addMessage(conversation.id, 'user', text, { attachments: ups.map((u) => uploads.attachment(u!)) });
    const s = settings();
    const think = shouldThink(s.thinking, text);

    const { emit } = openStream(res);
    const now = engine === 'cloud' && !agent.cloudReady().ok ? 'local' : (engine ?? agent.currentEngine(conversation.id));
    emit('meta', {
      conversationId: conversation.id,
      title: conversation.title,
      userMessageId: userMessage.id,
      model: now === 'cloud' ? cloud.model(cloud.settings().provider) : s.localModel,
      engine: now,
      thinking: now === 'local' && think,
    });
    await streamAgent(res, emit, conversation.id, device, think, engine);
  }

  async function decideAction(req: IncomingMessage, res: ServerResponse, device: Device, actionId: string, reportProgress: boolean) {
    const body = await readJson(req);
    const decision = body.decision;
    if (decision !== 'approve' && decision !== 'reject') throw new HttpError(400, 'החלטה לא תקינה');
    // An approved event, reminder or mail changes what Home shows.
    memo.clear();
    const edited = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : undefined;

    let outcome;
    let stream: ReturnType<typeof openStream> | undefined;
    let owner: string | undefined;
    const stage = { label: '' };
    try {
      outcome = await agent.decide(actionId, decision, edited, device.id, (id, label) => {
        owner = id;
        stage.label = label;
        actionProgress.set(id, stage);
        if (reportProgress) {
          stream ??= openStream(res);
          stream.emit('progress', { label });
        }
      });
    } catch (err) {
      if (err instanceof ToolInputError) throw new HttpError(409, err.message);
      if (stream) {
        stream.emit('error', { message: 'לא התקבל אישור לסיום הפעולה. בדוק ביומן הפעילות.' });
        res.end();
        return;
      }
      throw err;
    } finally {
      if (owner && actionProgress.get(owner) === stage) actionProgress.delete(owner);
    }

    const { emit } = stream ?? openStream(res);
    emit('action', agent.present(outcome.action));
    // What the action brought back for the app to show (a photo from the Mac's camera).
    if (outcome.ran?.display) emit('tool', { tool: outcome.action.tool, ok: true, display: outcome.ran.display });
    if (decision === 'reject') {
      res.end();
      return;
    }
    // Let the model report back on what happened, in the same conversation.
    const s = settings();
    const now = agent.currentEngine(outcome.action.conversation_id);
    emit('meta', { conversationId: outcome.action.conversation_id, model: now === 'cloud' ? cloud.model(cloud.settings().provider) : s.localModel, engine: now, thinking: false });
    await streamAgent(res, emit, outcome.action.conversation_id, device, false);
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (!path.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'שיטה לא נתמכת');
      return serveStatic(req, res, path);
    }

    // ----- public endpoints -----
    if (path === '/api/health' && method === 'GET') {
      const status = await ollama(300);
      return send(res, 200, { ok: true, name: 'brain', version: VERSION, time: Date.now(), ollama: status.ok });
    }
    if (path === '/api/pair' && method === 'POST') {
      const body = await readJson(req);
      const result = auth.pair(String(body.code ?? ''), String(body.deviceName ?? ''));
      if (!result) throw new HttpError(401, 'קוד צימוד שגוי או שפג תוקפו. צור קוד חדש במק.');
      return send(res, 200, { token: result.token, device: result.device });
    }

    // Claude Code and Codex on this Mac report here (hooks.ts). The secret is in their settings files only.
    if (path === HOOK_PATH && method === 'POST') {
      const given = Buffer.from(String(req.headers['x-brain-hook'] ?? ''));
      const want = Buffer.from(hookSecret());
      if (given.length !== want.length || !timingSafeEqual(given, want)) {
        req.resume();
        throw new HttpError(401, 'not allowed');
      }
      const e = parseHook(url.searchParams.get('agent') ?? '', await readJson(req).catch(() => null));
      return send(res, 200, { result: e ? await agentHook(e) : 'ignored' });
    }

    // Download links are the credential themselves: random, short-lived, made only for a paired device.
    const dl = path.match(/^\/api\/files\/([A-Za-z0-9_-]{20,})$/);
    if (dl && method === 'GET') {
      const d = await files.download(dl[1]);
      if (!d) throw new HttpError(404, 'הקישור פג או לא קיים. בקש לשלוח את הקובץ שוב.');
      const type = DOWNLOAD_TYPES[extname(d.name).toLowerCase()] ?? 'application/octet-stream';
      const inline = type !== 'application/octet-stream';
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': type,
        'content-length': String(d.size),
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.name)}`,
        'cache-control': 'no-store',
        // Files are shown as-is, never run as part of the app.
        'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
      });
      db.audit('file.downloaded', { name: d.name, size: d.size });
      const stream = d.handle.createReadStream();
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
      return;
    }

    // ----- everything else requires a paired device -----
    const device = auth.verify(req.headers.authorization);
    if (!device) throw new HttpError(401, 'המכשיר לא מחובר. צריך לצמד אותו מחדש.');

    // The pages of a PDF sent in a conversation, as pictures: the iPhone shows only page 1 of a PDF inside an app.
    const pdf = path.match(new RegExp(`^/api/sent/(${UUID})/pdf(?:/(\\d{1,4}))?$`));
    if (pdf && method === 'GET') {
      const rec = db.getSetting<{ path: string } | null>(`sent:${pdf[1]}`, null);
      if (!rec) throw new HttpError(404, 'הקובץ לא נמצא.');
      try {
        if (pdf[2] === undefined) return send(res, 200, { pages: await files.pdfPageCount(rec.path) });
        const jpeg = await files.pdfPage(rec.path, Number(pdf[2]));
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'image/jpeg', 'content-length': String(jpeg.length), 'cache-control': 'private, no-store' });
        res.end(jpeg);
        return;
      } catch {
        throw new HttpError(422, 'אי אפשר להציג את ה־PDF כתמונות.');
      }
    }

    // A file sent to the phone in a conversation, again (the app keeps a copy for when the Mac is away).
    const sent = path.match(new RegExp(`^/api/sent/(${UUID})$`));
    if (sent && method === 'GET') {
      const rec = db.getSetting<{ path: string; name: string } | null>(`sent:${sent[1]}`, null);
      if (!rec) throw new HttpError(404, 'הקובץ לא נמצא.');
      let opened;
      try {
        opened = await files.openSent(rec.path);
      } catch {
        throw new HttpError(404, 'הקובץ כבר לא נמצא במק (אולי נמחק או הועבר).');
      }
      const type = DOWNLOAD_TYPES[extname(opened.name).toLowerCase()] ?? 'application/octet-stream';
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': type,
        'content-length': String(opened.size),
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(opened.name)}`,
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      });
      db.audit('file.downloaded', { deviceId: device.id, name: opened.name, size: opened.size });
      const stream = opened.handle.createReadStream();
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
      return;
    }

    // The app opened, or a new conversation started: get the model ready while the user types.
    if (path === '/api/warm' && method === 'POST') {
      const body = await readJson(req);
      if (autoWarm) void prepare(body.newConversation === true, body.newConversation === true ? 'שיחה חדשה' : 'האפליקציה נפתחה');
      return send(res, 202, { ok: true });
    }

    if (path === '/api/status' && method === 'GET') {
      const status = await ollama(2000);
      const s = settings();
      return send(res, 200, {
        version: VERSION,
        device: { id: device.id, name: device.name },
        engine: 'local',
        localModel: s.localModel,
        thinking: s.thinking,
        cloud: cloudInfo(),
        ollama: { ok: status.ok, models: status.models, modelInstalled: status.models.includes(s.localModel) },
      });
    }

    if (path === '/api/settings') {
      if (method === 'GET') {
        const status = await ollama(2000);
        return send(res, 200, { ...settings(), models: status.models.filter((m) => !/embed/i.test(m)), cloud: cloudInfo() });
      }
      if (method === 'PUT') {
        const body = await readJson(req);
        const changes: Record<string, unknown> = {};
        if (body.thinking !== undefined && !THINKING_MODES.includes(body.thinking as ThinkingMode)) throw new HttpError(400, 'מצב חשיבה לא תקין');
        if (body.localModel !== undefined) {
          await refreshOllama();
          if (typeof body.localModel !== 'string' || !ollamaStatus.models.includes(body.localModel)) {
            throw new HttpError(400, 'המודל לא מותקן ב־Ollama');
          }
          db.setSetting('localModel', body.localModel);
          changes.localModel = body.localModel;
        }
        if (body.thinking !== undefined) {
          db.setSetting('thinking', body.thinking);
          changes.thinking = body.thinking;
        }
        if (body.cloud !== undefined) {
          const c = body.cloud as Partial<CloudSettings>;
          if (!c || typeof c !== 'object') throw new HttpError(400, 'הגדרת ענן לא תקינה');
          if (c.mode !== undefined && c.mode !== 'local' && c.mode !== 'ask' && c.mode !== 'cloud') throw new HttpError(400, 'מצב ענן לא תקין');
          if (c.provider !== undefined && !PROVIDERS.includes(c.provider)) throw new HttpError(400, 'ספק לא מוכר');
          const allow: Partial<Record<string, boolean>> = {};
          for (const [k, v] of Object.entries(c.allow ?? {})) {
            if (!DATA_CATEGORIES.includes(k as never) || typeof v !== 'boolean') throw new HttpError(400, 'הגדרת פרטיות לא תקינה');
            allow[k] = v;
          }
          const before = cloud.settings();
          const next = cloudSettings({ ...before, ...(c.mode ? { mode: c.mode } : {}), ...(c.provider ? { provider: c.provider } : {}), allow: { ...before.allow, ...allow } });
          db.setSetting('cloud', next);
          changes.cloud = next;
        }
        db.audit('settings.changed', { deviceId: device.id, ...changes });
        return send(res, 200, { ...settings(), cloud: cloudInfo() });
      }
    }

    if (path === '/api/chat' && method === 'POST') return chat(req, res, device);
    if (path === '/api/ask' && method === 'POST') return ask(req, res, device, url);

    // A key for Siri / Shortcuts: a paired "device" of its own, so it can be revoked alone. A new key replaces the old.
    if (path === '/api/shortcut' && method === 'POST') {
      const old = db.getSetting<string | null>('shortcut.device', null);
      if (old) {
        db.revokeDevice(old);
        push.unsubscribe(old);
      }
      const { code } = auth.newPairingCode();
      const paired = auth.pair(code, 'Siri וקיצורי דרך');
      if (!paired) throw new HttpError(500, 'יצירת המפתח נכשלה');
      db.setSetting('shortcut.device', paired.device.id);
      db.audit('shortcut.key', { by: device.id, deviceId: paired.device.id, replaced: Boolean(old) });
      return send(res, 200, { token: paired.token });
    }
    if (path === '/api/shortcut' && method === 'GET') {
      const id = db.getSetting<string | null>('shortcut.device', null);
      const d = id ? db.listDevices().find((x) => x.id === id && !x.revoked) : undefined;
      return send(res, 200, { active: Boolean(d), lastUsed: d?.last_seen ?? null });
    }

    // ----- photos and files from the phone (uploads.ts) -----
    if (path === '/api/uploads' && method === 'POST') {
      const bytes = await readBody(req, MAX_UPLOAD_BYTES, 'הקובץ גדול מדי (עד 15MB).');
      let saved;
      try {
        saved = await uploads.save(device.id, url.searchParams.get('name') ?? '', bytes);
      } catch (err) {
        if (err instanceof UploadError) throw new HttpError(415, err.message);
        throw err;
      }
      db.audit('upload.saved', { deviceId: device.id, uploadId: saved.id, kind: saved.kind, name: saved.name, size: saved.size });
      return send(res, 200, { ...uploads.attachment(saved), hasText: saved.kind === 'file' ? !!saved.text : undefined });
    }
    const up = path.match(new RegExp(`^/api/uploads/(${UUID})$`));
    if (up && method === 'GET') {
      const u = db.getUpload(up[1]);
      if (!u) throw new HttpError(404, 'הקובץ לא נמצא.');
      let bytes: Buffer;
      try {
        bytes = await uploads.read(u);
      } catch {
        throw new HttpError(404, 'הקובץ כבר לא נמצא במק.');
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': u.mime,
        'content-length': String(bytes.length),
        'content-disposition': `${u.kind === 'image' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(u.name)}`,
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      });
      res.end(bytes);
      return;
    }

    // ----- the Mac's camera: live view, only while the phone watches, never longer than liveSeconds -----
    if (path === '/api/camera' && method === 'GET') {
      const ok = !!toolContext.camera && (await toolContext.camera.available().catch(() => false));
      // Sound needs the helper from version 0.19 (npm run apple:setup) and the microphone permission.
      const mic = ok && toolContext.apple ? ((await toolContext.apple.status().catch(() => null))?.microphone ?? 'old-helper') : 'none';
      return send(res, 200, { available: ok, seconds: liveSeconds, microphone: mic === 'full', speaker: ok && mic !== 'old-helper' && mic !== 'none', micState: mic });
    }
    if (path === '/api/camera/live' && method === 'GET') return cameraLive(res, device, url.searchParams);
    // Technical details of the open live view: the helper's measurements and Brain's own.
    if (path === '/api/camera/diag' && method === 'GET') {
      const session = live;
      if (!session || session.deviceId !== device.id) return send(res, 200, { live: false });
      const helper = JSON.parse(await readFile(join(session.dir, 'audio-stats.json'), 'utf8').catch(() => 'null'));
      return send(res, 200, { live: true, seconds: Math.round((Date.now() - session.stats.started) / 1000), server: session.stats, helper });
    }
    if (path === '/api/camera/talk' && method === 'POST') {
      await cameraTalk(req, device);
      return send(res, 200, { ok: true });
    }

    // ----- memory -----
    if (path === '/api/memories') {
      if (method === 'GET') return send(res, 200, db.listMemories());
      if (method === 'POST') {
        const text = memoryText(await readJson(req));
        if (db.findMemory(text)) throw new HttpError(409, 'העובדה הזו כבר בזיכרון');
        if (db.listMemories().length >= MAX_MEMORIES) throw new HttpError(409, 'הזיכרון מלא');
        const m = db.addMemory(text, 'manual');
        db.audit('memory.added', { deviceId: device.id, memoryId: m.id, text, source: 'manual' });
        return send(res, 200, m);
      }
    }
    const mem = path.match(/^\/api\/memories\/(\d+)$/);
    if (mem) {
      const id = Number(mem[1]);
      const before = db.getMemory(id);
      if (!before) throw new HttpError(404, 'העובדה לא נמצאה');
      if (method === 'PUT') {
        const text = memoryText(await readJson(req));
        db.updateMemory(id, text);
        db.audit('memory.edited', { deviceId: device.id, memoryId: id, before: before.text, text });
        return send(res, 200, db.getMemory(id));
      }
      if (method === 'DELETE') {
        db.deleteMemory(id);
        db.audit('memory.deleted', { deviceId: device.id, memoryId: id, text: before.text });
        return send(res, 200, { ok: true });
      }
    }

    if (path === '/api/mac' && method === 'GET') {
      const [metrics, apps] = await Promise.all([
        machineMetrics(exec), platform === 'darwin' ? runningApps(exec).catch(() => null) : null,
      ]);
      return send(res, 200, { ...metrics, apps });
    }
    if (path === '/api/mac/apps/quit' && method === 'POST') {
      const { bundle, pid, started, confirmed } = await readJson(req);
      if (platform !== 'darwin' || confirmed !== true || typeof bundle !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,200}$/i.test(bundle)
        || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0
        || typeof started !== 'string' || !/^\d{1,12}(?:\.\d{1,9})?$/.test(started)) {
        throw new HttpError(400, 'בקשת סגירה לא תקינה');
      }
      const requested = await requestQuit(exec, bundle, pid, started);
      db.audit('mac.quit_requested', { deviceId: device.id, bundle, requested });
      if (!requested) throw new HttpError(409, 'האפליקציה נסגרה, השתנתה או אינה מאפשרת סגירה. רענן את הרשימה.');
      return send(res, 202, { requested });
    }

    // ----- macOS folder permissions -----
    // Mail and calendar connection (Settings). Connecting happens on the Mac: npm run google:connect.
    if (path === '/api/google' && method === 'GET') {
      const g = toolContext.google;
      const s = g ? await g.status() : { configured: false, connected: false, email: null, accounts: [], where: null };
      return send(res, 200, s);
    }
    if (path === '/api/google/disconnect' && method === 'POST') {
      const body = await readJson(req);
      const which = typeof body.account === 'string' && body.account ? body.account : undefined;
      const gone = (await toolContext.google?.disconnect(which)) ?? [];
      db.audit('google.disconnected', { deviceId: device.id, accounts: gone });
      return send(res, 200, { ok: true });
    }

    // Apple (calendar, reminders, contacts, notes, messages). Connecting happens on the Mac: npm run apple:setup.
    if (path === '/api/apple' && method === 'GET') {
      const a = toolContext.apple;
      if (!a) return send(res, 200, { installed: false });
      const st = await a.status(true);
      return send(res, 200, { installed: st.installed, calendar: st.calendar, reminders: st.reminders, contacts: st.contacts, camera: st.camera ?? 'none', microphone: st.microphone ?? 'none', accessibility: st.accessibility ?? 'none', whatsapp: st.whatsapp ?? 'none' });
    }

    if (path === '/api/files/access' && method === 'GET') {
      return send(res, 200, { node: process.execPath, folders: await files.checkAccess() });
    }

    // ----- search in past conversations -----
    if (path === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      return send(
        res,
        200,
        db.searchMessages(q, 30).map((h) => ({
          conversationId: h.conversation_id,
          title: h.title,
          role: h.role,
          createdAt: h.created_at,
          snippet: snippet(h.content, q, 50),
        })),
      );
    }

    const action = path.match(new RegExp(`^/api/actions/(${UUID})$`));
    if (action && method === 'POST') return decideAction(req, res, device, action[1], url.searchParams.get('progress') === '1');

    if (path === '/api/guard') {
      if (method === 'GET') return send(res, 200, guardView());
      if (method === 'PATCH') {
        if (!guard) throw new HttpError(503, 'מצב שמירה צריך את המצלמה של המק דרך Brain Helper (npm run apple:setup).');
        const body = await readJson(req);
        const before = guardSettings(db.getSetting('guard', {}));
        const next = guardSettings({
          on: typeof body.on === 'boolean' ? body.on : before.on,
          mode: body.mode === 'motion' || body.mode === 'person' ? body.mode : before.mode,
        });
        db.setSetting('guard', next);
        db.audit(next.on ? 'guard.on' : 'guard.off', { deviceId: device.id, mode: next.mode });
        if (next.on !== before.on && platform === 'darwin') {
          const text = next.on ? `מצב שמירה הופעל מ־${device.name || 'מכשיר מצומד'}. המצלמה של המק פועלת.` : 'מצב שמירה כובה.';
          void exec('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Brain"', '-e', 'end run', text]).catch(() => {});
        }
        if (next.on !== before.on || next.mode !== before.mode) {
          if (before.on && next.on) await guard.apply().then(() => guard.pause()).then(() => guard.resume());
          else await guard.apply();
        }
        return send(res, 200, guardView());
      }
    }
    const guardPicture = path.match(/^\/api\/guard\/pictures\/(\d{10,16})$/);
    if (guardPicture && method === 'GET') {
      const file = guard?.picture(guardPicture[1]);
      if (!file) throw new HttpError(404, 'התמונה לא נמצאה');
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' });
      res.end(await readFile(file));
      return;
    }
    if (path === '/api/guard/pictures' && method === 'DELETE') {
      await guard?.clear();
      db.setSetting('guard.events', []);
      db.audit('guard.cleared', { deviceId: device.id });
      return send(res, 200, { ok: true });
    }

    if (path === '/api/home' && method === 'GET') return send(res, 200, await homeView());
    if (path === '/api/tasks' && method === 'GET') return send(res, 200, await tasksView());

    if (path === '/api/routines') {
      if (method === 'GET') {
        return send(res, 200, {
          routines: routines(),
          coins: coinList(),
          coinsEnabled: Boolean(coins),
          last: routineState().last ?? {},
          google: Boolean(toolContext.google && (await toolContext.google.status().catch(() => null))?.accounts.length),
          agentsAvailable: Boolean(toolContext.agents),
          hooks: await hookFiles.status(),
          lastHook: db.getSetting('agents.lastHook', null),
        });
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        const current = routines() as unknown as Record<string, Record<string, unknown>>;
        for (const [k, v] of Object.entries(body)) {
          if (!(k in current) || !v || typeof v !== 'object') throw new HttpError(400, 'רוטינה לא מוכרת');
          current[k] = { ...current[k], ...(v as Record<string, unknown>) };
        }
        const next = routineSettings(current);
        db.setSetting('routines', next);
        db.audit('routines.changed', { deviceId: device.id, ...body });
        return send(res, 200, { routines: next });
      }
    }

    // The coin watch list: symbols as the user types them ("btc", "kas").
    if (path === '/api/coins' && method === 'PUT') {
      if (!coins) throw new HttpError(503, 'מחירי מטבעות לא זמינים');
      const body = await readJson(req);
      const raw = Array.isArray(body.symbols) ? body.symbols.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : null;
      if (!raw) throw new HttpError(400, 'רשימה לא תקינה');
      if (raw.length > MAX_COINS) throw new HttpError(400, `עד ${MAX_COINS} מטבעות`);
      const list: Coin[] = [];
      const unknown: string[] = [];
      for (const sym of raw) {
        let c: Coin | null = null;
        try {
          c = await coins.resolve(sym);
        } catch (err) {
          throw new HttpError(502, err instanceof CoinError ? err.message : 'החיפוש נכשל');
        }
        if (!c) unknown.push(sym.trim());
        else if (!list.some((x) => x.id === c!.id)) list.push(c);
      }
      if (unknown.length) throw new HttpError(400, `לא מצאתי: ${unknown.join(', ')}`);
      db.setSetting('coins.list', list);
      db.audit('coins.changed', { deviceId: device.id, coins: list.map((c) => c.symbol) });
      return send(res, 200, { coins: list });
    }

    if (path === '/api/agents/hooks') {
      if (method === 'GET') {
        return send(res, 200, { ...(await hookFiles.status()), last: db.getSetting('agents.lastHook', null) });
      }
      if (method === 'POST') {
        const result = await hookFiles.install();
        db.audit('agent.hooks.installed', { deviceId: device.id, claude: result.claude, codex: result.codex });
        return send(res, 200, { result, status: await hookFiles.status() });
      }
    }

    // A message from the Tasks screen to a Claude Code / Codex conversation: the user's own words and tap.
    if (path === '/api/agents/send' && method === 'POST') {
      const ag = toolContext.agents;
      if (!ag) throw new HttpError(503, 'סוכני קוד לא זמינים');
      const body = await readJson(req);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) throw new HttpError(400, 'ההודעה ריקה');
      if (message.length > 8000) throw new HttpError(413, 'ההודעה ארוכה מדי');
      const session = typeof body.sessionId === 'string' ? ag.sessions(40).find((x) => x.id === body.sessionId) : undefined;
      if (!session) throw new HttpError(404, 'השיחה של הסוכן לא נמצאה');
      try {
        const job = ag.send(session, message);
        db.audit('agent.message', { deviceId: device.id, sessionId: session.id, agent: session.agent, chars: message.length });
        return send(res, 200, { status: job.status, runAt: job.runAt ?? null });
      } catch (err) {
        throw new HttpError(409, (err as Error).message);
      }
    }

    // "Continue" on the Tasks screen: the user's own tap is the approval.
    if (path === '/api/agents/continue' && method === 'POST') {
      const ag = toolContext.agents;
      if (!ag) throw new HttpError(503, 'סוכני קוד לא זמינים');
      const body = await readJson(req);
      const session = typeof body.sessionId === 'string' ? ag.sessions(40).find((x) => x.id === body.sessionId) : undefined;
      if (!session) throw new HttpError(404, 'השיחה של הסוכן לא נמצאה');
      try {
        const job = ag.send(session, 'המשך');
        db.audit('agent.continue', { deviceId: device.id, sessionId: session.id, agent: session.agent });
        return send(res, 200, { status: job.status, runAt: job.runAt ?? null });
      } catch (err) {
        throw new HttpError(409, (err as Error).message);
      }
    }

    if (path === '/api/conversations' && method === 'GET') return send(res, 200, db.listConversations());

    // Local or cloud for a conversation: the switch in the app, or the answer on a suggestion card
    // (run: answer the question that is waiting, with the engine just chosen).
    const eng = path.match(new RegExp(`^/api/conversations/(${UUID})/engine$`));
    if (eng && method === 'POST') {
      const body = await readJson(req);
      if (body.engine !== 'cloud' && body.engine !== 'local') throw new HttpError(400, 'מנוע לא תקין');
      if (!db.getConversation(eng[1])) throw new HttpError(404, 'השיחה לא נמצאה');
      try {
        agent.setEngine(eng[1], body.engine, body.fromCard === true);
      } catch (err) {
        if (err instanceof ToolInputError) throw new HttpError(409, err.message);
        throw err;
      }
      if (body.run !== true || db.lastRole(eng[1]) !== 'user' || runs.has(eng[1])) {
        return send(res, 200, { engine: agent.currentEngine(eng[1]) });
      }
      const { emit } = openStream(res);
      const now = agent.currentEngine(eng[1]);
      emit('meta', { conversationId: eng[1], model: now === 'cloud' ? cloud.model(cloud.settings().provider) : settings().localModel, engine: now, thinking: false });
      await streamAgent(res, emit, eng[1], device, false);
      return;
    }

    const stop = path.match(new RegExp(`^/api/conversations/(${UUID})/stop$`));
    if (stop && method === 'POST') return send(res, 200, { stopped: await stopRun(stop[1]) });

    const conv = path.match(new RegExp(`^/api/conversations/(${UUID})$`));
    if (conv) {
      const id = conv[1];
      if (method === 'GET') {
        const c = db.getConversation(id);
        if (!c) throw new HttpError(404, 'השיחה לא נמצאה');
        if (url.searchParams.get('view') === 'run') return send(res, 200, runStatus(id));
        return send(res, 200, {
          ...c,
          ...runStatus(id),
          engine: agent.currentEngine(id),
          messages: url.searchParams.get('view') === 'chat' ? db.displayMessages(id) : db.listMessages(id),
          actions: db.listActions(id).map((a) => ({ ...agent.present(a), messageId: a.message_id })),
          toolLabels: Object.fromEntries(tools.list().map((t) => [t.name, t.label])),
        });
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        if (typeof body.pinned === 'boolean') {
          if (!db.pinConversation(id, body.pinned)) throw new HttpError(404, 'השיחה לא נמצאה');
          return send(res, 200, { ok: true, pinned: body.pinned });
        }
        const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
        if (!title) throw new HttpError(400, 'השם ריק');
        if (title.length > 80) throw new HttpError(400, 'השם ארוך מדי');
        if (!db.renameConversation(id, title, 'manual')) throw new HttpError(404, 'השיחה לא נמצאה');
        db.audit('conversation.renamed', { deviceId: device.id, conversationId: id });
        return send(res, 200, { ok: true, title });
      }
      if (method === 'DELETE') {
        const attached = db.uploadsOf(id);
        if (!db.deleteConversation(id)) throw new HttpError(404, 'השיחה לא נמצאה');
        for (const u of attached) await uploads.remove(u);
        db.audit('conversation.deleted', { deviceId: device.id, conversationId: id });
        return send(res, 200, { ok: true });
      }
    }

    // Checks for `npm run doctor`: run inside the service itself, because a background service on macOS
    // behaves differently from the Terminal (iCloud files, notifications).
    if (path === '/api/diag' && method === 'POST') {
      const body = await readJson(req);
      db.audit('diag', { deviceId: device.id, action: body.action });
      try {
        if (body.action === 'notify') {
          await tools.get('mac_notification')!.run({ text: 'בדיקה מ־npm run doctor', title: 'בריין' }, toolContext);
          return send(res, 200, { ok: true });
        }
        if (body.action === 'read' && typeof body.path === 'string') {
          const t = Date.now();
          const r = await files.readText(body.path);
          return send(res, 200, { ok: true, chars: r.text.length, preview: r.text.slice(0, 160), downloaded: r.downloaded, ms: Date.now() - t });
        }
        if (body.action === 'warm') return send(res, 200, { ok: true, ...(await agent.warm()) });
        if (body.action === 'apple') {
          const a = toolContext.apple;
          if (!a) return send(res, 200, { ok: false, error: 'לא זמין' });
          const st = await a.status(true);
          if (!st.installed) return send(res, 200, { ok: true, installed: false });
          const checks: Record<string, string> = {};
          const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
          const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
          const attempt = async (key: string, fn: () => Promise<string>) => {
            try {
              checks[key] = `ok: ${await fn()}`;
            } catch (err) {
              checks[key] = `error: ${(err as { userMessage?: string }).userMessage ?? (err as Error).message}`;
            }
          };
          if (st.calendar === 'full') await attempt('calendar', async () => `${(await a.events(today, tomorrow)).length} אירועים היום`);
          if (st.reminders === 'full') await attempt('reminders', async () => `${(await a.reminders()).length} תזכורות פתוחות`);
          if (st.contacts === 'full') await attempt('contacts', async () => `חיפוש עבד (${(await a.contacts('א')).length} תוצאות ל"א")`);
          return send(res, 200, { ok: true, ...st, calendars: st.calendars.length, lists: st.lists.length, checks });
        }
        if (body.action === 'google') {
          const g = toolContext.google;
          if (!g) return send(res, 200, { ok: false, error: 'Google לא זמין' });
          const st = await g.status();
          if (!st.connected) return send(res, 200, { ok: true, ...st });
          // Real calls from inside the service, per account: the token is read from the Keychain the way Brain reads it.
          const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
          const checks = await Promise.all(
            st.accounts.map(async (a) => {
              try {
                const mail = await g.searchMail('in:inbox', 1, a.email);
                const cal = await g.listEvents(today, today, a.email);
                return { ...a, ok: true, inboxSample: mail.mails.length, eventsToday: cal.events.length };
              } catch (err) {
                return { ...a, ok: false, error: (err as { userMessage?: string }).userMessage ?? (err as Error).message };
              }
            }),
          );
          return send(res, 200, { ok: true, ...st, checks });
        }
      } catch (err) {
        return send(res, 200, { ok: false, error: (err as { userMessage?: string }).userMessage ?? (err as Error).message });
      }
      throw new HttpError(400, 'בדיקה לא מוכרת');
    }

    // ----- notifications -----
    if (path === '/api/push') {
      if (method === 'GET') {
        return send(res, 200, { publicKey: push.publicKey(), subscribed: push.has(device.id), preview: db.getSetting<boolean>('push.preview', true) });
      }
      if (method === 'POST') {
        const sub = validSubscription((await readJson(req)).subscription);
        if (!sub) throw new HttpError(400, 'המנוי להתראות לא תקין');
        push.subscribe(device.id, sub);
        db.audit('push.subscribed', { deviceId: device.id, service: new URL(sub.endpoint).hostname });
        return send(res, 200, { subscribed: true });
      }
      if (method === 'PUT') {
        const body = await readJson(req);
        if (typeof body.preview !== 'boolean') throw new HttpError(400, 'הגדרה לא תקינה');
        db.setSetting('push.preview', body.preview);
        db.audit('settings.changed', { deviceId: device.id, pushPreview: body.preview });
        return send(res, 200, { preview: body.preview });
      }
      if (method === 'DELETE') {
        if (push.unsubscribe(device.id)) db.audit('push.unsubscribed', { deviceId: device.id });
        return send(res, 200, { subscribed: false });
      }
    }
    if (path === '/api/push/test' && method === 'POST') {
      const delivered = await notify({ title: 'בריין', body: 'ההתראות עובדות. כך תדע כשתשובה מוכנה, כשמשהו מחכה לאישור, או כשסוכן קוד סיים.', tag: 'test' }, { deviceId: device.id });
      return send(res, 200, { delivered });
    }

    if (path === '/api/devices' && method === 'GET') {
      return send(
        res,
        200,
        db.listDevices().map((d) => ({ ...d, current: d.id === device.id })),
      );
    }
    const dev = path.match(new RegExp(`^/api/devices/(${UUID})$`));
    if (dev && method === 'DELETE') {
      if (!db.revokeDevice(dev[1])) throw new HttpError(404, 'המכשיר לא נמצא');
      push.unsubscribe(dev[1]);
      db.audit('device.revoked', { by: device.id, deviceId: dev[1] });
      return send(res, 200, { ok: true });
    }
    if (path === '/api/audit' && method === 'GET') {
      const devices = new Map(db.listDevices().map((d) => [d.id, d.name]));
      const toolLabels = new Map(tools.list().map((t) => [t.name, t.label]));
      return send(
        res,
        200,
        db.listAudit(200).map((a) => ({
          ...a,
          deviceName: typeof a.detail.deviceId === 'string' ? devices.get(a.detail.deviceId) : undefined,
          toolLabel: typeof a.detail.tool === 'string' ? toolLabels.get(a.detail.tool) : undefined,
        })),
      );
    }

    throw new HttpError(404, 'לא נמצא');
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error('[http]', err);
      send(res, 500, { error: 'שגיאה פנימית בשירות' });
    });
  });

  return { server, auth, googleRenewalReminder };
}
