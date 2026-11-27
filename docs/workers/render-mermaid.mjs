#!/usr/bin/env node
// Render a .mmd file to .svg + .png using Edge headless + Mermaid (CDN).
// Usage: node render-mermaid.mjs input.mmd [out.svg] [out.png]
// Env: EDGE_PATH (default: Windows Edge path).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [input, svgArg, pngArg] = process.argv.slice(2);
if (!input) {
  console.error("usage: node render-mermaid.mjs input.mmd [out.svg] [out.png]");
  process.exit(1);
}

const mmdPath = path.resolve(input);
if (!fs.existsSync(mmdPath)) {
  console.error(`missing: ${mmdPath}`);
  process.exit(1);
}
const base = mmdPath.replace(/\.mmd$/i, "");
const svgPath = path.resolve(svgArg || `${base}.svg`);
const pngPath = path.resolve(pngArg || `${base}.png`);
const edge =
  process.env.EDGE_PATH ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
if (!fs.existsSync(edge)) {
  console.error(`Edge not found: ${edge}\nSet EDGE_PATH or install Edge.`);
  process.exit(1);
}

const source = fs.readFileSync(mmdPath, "utf8");
const theme = {
  background: "#0b1110",
  primaryColor: "#12211b",
  primaryBorderColor: "#2f5446",
  primaryTextColor: "#dcebe1",
  secondaryColor: "#122a20",
  tertiaryColor: "#0f1c17",
  lineColor: "#5fd08a",
  textColor: "#dcebe1",
  mainBkg: "#12211b",
  nodeBorder: "#2f5446",
  clusterBkg: "#0f1c17",
  clusterBorder: "#315a49",
  edgeLabelBackground: "#0b1110",
  actorBkg: "#12211b",
  actorBorder: "#2f5446",
  actorTextColor: "#dcebe1",
  signalColor: "#5fd08a",
  signalTextColor: "#9fc4b2",
  labelBoxBkgColor: "#12211b",
  labelBoxBorderColor: "#315a49",
  labelTextColor: "#dcebe1",
  loopTextColor: "#9fc4b2",
  noteBkgColor: "#122a20",
  noteBorderColor: "#3d7a5b",
  noteTextColor: "#dcebe1",
  fontFamily:
    "'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','Segoe UI',sans-serif",
  fontSize: "13px",
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-mmd-"));
const htmlPath = path.join(dir, "render.html");
const domPath = path.join(dir, "dom.html");
const shotPath = path.join(dir, "shot.html");

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;background:#0b1110}</style></head>
<body><div id="out"></div>
<script type="module">
import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
mermaid.initialize({
  startOnLoad: false,
  theme: "base",
  themeVariables: ${JSON.stringify(theme)},
  flowchart: { htmlLabels: true, curve: "basis" },
  sequence: { mirrorActors: false, messageAlign: "center" }
});
const src = ${JSON.stringify(source)};
mermaid.render("diagram", src).then(({ svg }) => {
  document.getElementById("out").innerHTML = svg;
  document.body.setAttribute("data-done", "1");
}).catch((err) => {
  document.body.setAttribute("data-error", String(err && err.stack || err));
});
</script></body></html>`;
fs.writeFileSync(htmlPath, html, "utf8");

function runEdge(args, opts = {}) {
  return execFileSync(edge, args, {
    encoding: "utf8",
    timeout: 90_000,
    maxBuffer: 128 * 1024 * 1024,
    ...opts,
  });
}

const dump = runEdge([
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--run-all-compositor-stages-before-draw",
  "--virtual-time-budget=15000",
  "--dump-dom",
  pathToFileURL(htmlPath).href,
]);
fs.writeFileSync(domPath, dump, "utf8");

if (/data-error=/i.test(dump)) {
  const i = dump.search(/data-error=/i);
  console.error("mermaid error:\n", dump.slice(i, i + 2000));
  console.error("dom:", domPath);
  process.exit(1);
}
const svgs = [...dump.matchAll(/<svg[\s\S]*?<\/svg>/gi)].map((m) => m[0]);
const picked =
  svgs.find((s) => /aria-roledescription="(flowchart|sequence)/i.test(s)) ||
  svgs[svgs.length - 1];
if (!picked) {
  console.error("no <svg> rendered; open the DOM for details:", domPath);
  process.exit(1);
}
let svg = picked;
// Mermaid emits HTML <br> inside foreignObject; a standalone .svg must be XML-valid.
svg = svg.replace(/<\/br>/gi, "").replace(/<br>/gi, "<br/>");
const vb = svg.match(/viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/i);
const width = vb ? Math.ceil(Number(vb[3])) : 1200;
const height = vb ? Math.ceil(Number(vb[4])) : 800;
if (width <= 20 || height <= 20) {
  const err = dump.match(/Syntax error[\s\S]{0,800}/i) ||
    dump.match(/data-error=[\s\S]{0,800}/i);
  console.error(`render too small (${width}x${height})`);
  if (err) console.error(err[0]);
  console.error("dom:", domPath);
  process.exit(1);
}

svg = svg.replace(/<svg([^>]*)>/i, (_tag, attrs) => {
  const cleaned = attrs
    .replace(/\swidth="[^"]*"/i, "")
    .replace(/\sheight="[^"]*"/i, "");
  return `<svg${cleaned} width="${width}" height="${height}">`;
});
svg = svg.replace(
  /(<svg[^>]*>)/i,
  `$1\n<rect width="100%" height="100%" fill="#0b1110"/>`,
);
fs.writeFileSync(svgPath, svg, "utf8");

runEdge(
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--run-all-compositor-stages-before-draw",
    "--virtual-time-budget=5000",
    `--screenshot=${pngPath}`,
    `--window-size=${width},${height}`,
    pathToFileURL(svgPath).href,
  ],
  { stdio: "ignore" },
);

console.log(`rendered ${path.relative(process.cwd(), svgPath)} (${width}x${height})`);
console.log(`rendered ${path.relative(process.cwd(), pngPath)}`);
