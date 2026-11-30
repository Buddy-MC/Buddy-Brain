# Buddy

TypeScript brain for Buddy — an external agent runtime for Minecraft companions.

- Architecture: [`docs/architecture.svg`](docs/architecture.svg) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Plan: [`plan/M0-M1.md`](plan/M0-M1.md) · [`plan/M2.md`](plan/M2.md) · [`plan/M3.md`](plan/M3.md) · [`plan/M4.md`](plan/M4.md) · [`plan/M5.md`](plan/M5.md) · [`plan/M6.md`](plan/M6.md) · [`plan/M7.md`](plan/M7.md) · [`plan/M8.md`](plan/M8.md) · [`plan/M9.md`](plan/M9.md) · [`plan/M10-blueprints.md`](plan/M10-blueprints.md) · [`plan/M11-micro-extensions.md`](plan/M11-micro-extensions.md) · [`plan/M12-star-map.md`](plan/M12-star-map.md)
- Work log: [`docs/journal/2026-11-27.md`](docs/journal/2026-11-27.md) · Living design log: [`docs/DESIGN-LOG.md`](docs/DESIGN-LOG.md)
- Screenshot gallery: [`docs/gallery/index.html`](docs/gallery/index.html) · [PNG poster](docs/gallery/buddy-gallery.png)
- Worker diagrams: [`docs/workers/`](docs/workers/)
- UI style: [`design.md`](design.md)
- UI preview: [`docs/ui-preview.png`](docs/ui-preview.png) · light theme: [`docs/ui-preview-light.png`](docs/ui-preview-light.png)

The Minecraft body stays in the Java/NeoForge `buddy-work` mod; this repo drives it over MSP.

## Quickstart

```bash
# 1) demo runtime: FakeBuddy + demo provider, no Minecraft / no API key
pnpm --filter @buddy/runtime dev:demo

# 2) UI (browser)
pnpm --filter @buddy/desktop dev
# or Tauri window (Rust + WebView2)
pnpm --filter @buddy/desktop tauri dev
```

Real mode: start Minecraft + the Buddy mod, set `DEEPSEEK_API_KEY`, then
`pnpm --filter @buddy/runtime start`. See [`apps/runtime/README.md`](apps/runtime/README.md)
and [`apps/desktop/README.md`](apps/desktop/README.md).
