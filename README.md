# Buddy

TypeScript brain for Buddy — an external agent runtime for Minecraft companions.

- Architecture: [`docs/architecture.svg`](docs/architecture.svg) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Plan index: [`plan/README.md`](plan/README.md) · [`M0-M1`](plan/M0-M1.md) · [`M2`](plan/M2.md) · [`M3`](plan/M3.md) · [`M4`](plan/M4.md) · [`M5`](plan/M5.md) · [`M6`](plan/M6.md) · [`M7`](plan/M7.md) · [`M8`](plan/M8.md) · [`M9`](plan/M9.md) · [`M10`](plan/M10-blueprints.md) · [`M11`](plan/M11-micro-extensions.md) · [`M12`](plan/M12-star-map.md) · [`M13`](plan/M13-settings.md) · [`M14`](plan/M14-maps-parser.md) · [`M15`](plan/M15-maps-retrieval-budget.md) · [`M16（废弃）`](plan/M16-maps-api-sdk.md) · [`M17`](plan/M17-native-client-hand.md) · [`M18`](plan/M18-machine-menu-events.md) · [`M19`](plan/M19-swim-execution-quality.md) · [`M20`](plan/M20-maps-api-ab-test.md) · [`M21`](plan/M21-sidekick-mode.md)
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
