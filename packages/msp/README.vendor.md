# Vendored msp-ts

- Local source: `mc-demo/bot/msp-ts`
- Vendored commit: `73dc114815bb0d89ce37b4b4bf143a70ad87ae8c`
- License: MIT, Copyright (c) hxh230802 (see `LICENSE`)
- Upstream repository recorded in the original `package.json`:
  `https://github.com/ModelSensingProtocol/msp-ts`

## Local changes

1. `ToolHandler` now receives a `ToolContext` second argument:
   `{ peerId, signal }`. Existing one-argument handlers remain valid.
   This lets FakeBuddy (and future multi-connection nodes) enforce
   per-connection claims.
2. `DirectoryDiscovery.onAdd` skips dialing a peer already present in
   `protocol.connections`. Lease renewals re-fire `onAdd` every 5s; without
   this check, the node redials and churns connections.
3. `src/index.ts` exports `ToolContext`.

## Not changed

- Wire format, framing, handshake, dedupe, signals, content envelopes.
- `package.json` name changed to `@buddy/msp`, `private: true`, version
  `0.0.0-vendored.0`; scripts default to unit tests only (`test:interop`
  requires Python `msp-py`).

## Updating

Re-vendor from the upstream commit, re-apply the two patches above, then run:

```bash
node --test "test/unit/*.test.ts"
```
