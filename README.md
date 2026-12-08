# PXB Duel

1v1 speedball paintball, first person, built for phones in the browser.

**Stack:** TypeScript · Three.js · Vite. Game rules live in `src/shared/` so the online server can run the exact same simulation (authoritative server, client prediction, lag compensation — next milestone).

## Run locally
```
npm install
npm run dev      # open the printed Network URL on your phone (same Wi-Fi)
```

## Controls
- **Phone:** left thumb moves (push to the edge to sprint) · drag right side to look · hold PEEK and slide left/right to lean, up to rise over cover · KNEEL (while sprinting: slide)
- **Keyboard:** WASD · mouse · Q/E lean · Space rise · Shift sprint · C kneel/slide · click or F to fire · R reset
- **Controller:** sticks · R2 fire · L1/R1 lean · Y rise · L3 sprint · B kneel/slide

## Viewmodel tuning
Tap ⚙ in game to move/rotate/scale the arms and marker. Values save on the device; "Copy values" gives the numbers to bake in.

## Layout
- `src/shared/field.ts` — field + bunker layout and collision (shared with server)
- `src/shared/player.ts` — movement, sprint/slide, lean with cover clamp (shared with server)
- `src/client/` — rendering, input, paint, practice bot, viewmodel, sound
- `public/models/viewmodel.glb` — arms + marker + hopper, `hold_two_hand` clip
