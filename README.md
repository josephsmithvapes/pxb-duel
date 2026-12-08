# PXB Duel

1v1 speedball paintball, first person, built for phones in the browser.

**Stack:** TypeScript · Three.js · Vite. Game rules live in `src/shared/` so the online server can run the exact same simulation (authoritative server, client prediction, lag compensation — next milestone).

## Run locally
```
npm install
npm run dev      # open the printed Network URL on your phone (same Wi-Fi)
```

## Controls
**Cover system:** aim at a bunker (it highlights, a marker shows where you'll tuck in on the side away from your opponent) and press MOUNT. You sprint and slide in, committed. In cover the move stick peeks: sideways = out that edge (push further = show more), up = over the top on low bunkers, let go = snap back, hold back = step off. Peeking out your weak (left) side costs a short hand switch before you can fire.

- **Phone:** left thumb moves / peeks · drag right side to look · MOUNT above FIRE · KNEEL (while sprinting: slide)
- **Keyboard:** WASD move / peek · mouse look · Space mount · Shift sprint · C kneel/slide · click or F fire · R reset
- **Controller:** left stick move / peek · R2 fire · A mount · L3 sprint · B kneel/slide

## Hand anchors
Open `anchors.html` (link: `/pxb-duel/anchors.html`). The hands are locked to anchor points on the marker and the arms reach them with IK, so every animation moves the marker and the hands stay on the grips. Drag or rotate each anchor, adjust grip / trigger finger / thumb curl, then **Save for game** — the game on the same device uses them. **Download** gives `anchors.json` to bake in as the default.

### Marker poses
In the editor choose **MARKER**, pick a bunker (ANY / TEMPLE / DORITO / HOME / TUBE) and a moment (REST / PEEK R / PEEK L / TOP), then move or rotate the marker. In FIRST PERSON the bunker appears beside you where it sits in game. The game blends between these poses; a bunker without its own pose uses the ANY pose. The default REST pitches the barrel onto the paint's launch line (crosshair 18 m out).

## Viewmodel tuning
Tap ⚙ in game to move/rotate/scale the arms and marker. Values save on the device; "Copy values" gives the numbers to bake in.

## Layout
- `src/shared/field.ts` — field + bunker layout and collision (shared with server)
- `src/shared/player.ts` — movement, sprint/slide, lean with cover clamp (shared with server)
- `src/client/` — rendering, input, paint, practice bot, viewmodel, sound
- `public/models/viewmodel.glb` — arms + marker + hopper, `hold_two_hand` clip
