import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const HERE = resolve(new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const HTML = process.env.HTML ?? join(HERE, "brain-hands-light.html");
const OUT = process.env.OUT ?? join(HERE, "brain-hands-light.mp4");
const FRAMES = process.env.FRAMES ?? join(HERE, "frames");
const FPS = Number(process.env.FPS ?? 24);
const DURATION = Number(process.env.DURATION ?? 42);
const ALPHA = process.env.ALPHA === "1";
const QUERY = process.env.QUERY ? `&${process.env.QUERY}` : "";

const EDGE =
  process.env.EDGE ??
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = Number(process.env.CDP_PORT ?? 9333);
const userDir = mkdtempSync(join(tmpdir(), "buddy-edge-"));

mkdirSync(FRAMES, { recursive: true });
for (const f of ["brain-hands-light.mp4"]) {
  try { rmSync(join(HERE, f)); } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pageUrl = `${pathToFileURL(HTML).href}?capture=1${QUERY}`;

const edge = spawn(
  EDGE,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--disable-background-networking",
    "--disable-component-update",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDir}`,
    "--window-size=1920,1080",
    pageUrl,
  ],
  { stdio: ["ignore", "ignore", "ignore"] },
);

async function targets() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page;
    } catch {}
    await sleep(100);
  }
  throw new Error("Edge CDP page did not start");
}

const page = await targets();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();

await new Promise((resolveOpen, rejectOpen) => {
  ws.onopen = resolveOpen;
  ws.onerror = rejectOpen;
});

ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.id && pending.has(msg.id)) {
    const { resolve: done, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else done(msg.result);
  }
};

function cmd(method, params = {}) {
  const id = ++seq;
  return new Promise((resolveCmd, reject) => {
    pending.set(id, { resolve: resolveCmd, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

try {
  await cmd("Page.enable");
  await cmd("Runtime.enable");
  await cmd("Emulation.setDeviceMetricsOverride", {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  });
  if (ALPHA) {
    await cmd("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });
  }
  await cmd("Page.navigate", { url: pageUrl });
  await sleep(1200);

  const total = Math.round(FPS * DURATION);
  for (let i = 0; i < total; i += 1) {
    const t = i / FPS;
    await cmd("Runtime.evaluate", {
      expression: `(async () => { window.__render(${t}); if (window.__seekBg) await window.__seekBg(${t}); return true; })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const shot = await cmd("Page.captureScreenshot", ALPHA
      ? { format: "png", fromSurface: true, captureBeyondViewport: false }
      : { format: "jpeg", quality: 92, fromSurface: true });
    const ext = ALPHA ? "png" : "jpg";
    writeFileSync(
      join(FRAMES, `${String(i).padStart(5, "0")}.${ext}`),
      Buffer.from(shot.data, "base64"),
    );
    if (i % FPS === 0) process.stdout.write(`frame ${i}/${total}\n`);
  }

  await new Promise((resolveFfmpeg, rejectFfmpeg) => {
    const ff = spawn(
      "ffmpeg",
      [
        "-y",
        "-framerate", String(FPS),
        "-i", join(FRAMES, `%05d.${ALPHA ? "png" : "jpg"}`),
        ...(ALPHA ? ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "24"] : ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]),
        OUT,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    ff.on("exit", (code) =>
      code === 0 ? resolveFfmpeg() : rejectFfmpeg(new Error(`ffmpeg exit ${code}`)),
    );
  });
  console.log(`wrote ${OUT}`);
} finally {
  ws.close();
  edge.kill();
  try { rmSync(userDir, { recursive: true, force: true }); } catch {}
}
