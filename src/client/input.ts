// Unified input: touch (primary), keyboard + mouse, and gamepad (Backbone / standard layout).
// Every frame the game reads one InputState, so mechanics never care which device is used.

export interface InputState {
  moveX: number; // -1 left .. 1 right
  moveY: number; // -1 back .. 1 forward
  lookX: number; // radians this frame (yaw delta, + = turn right)
  lookY: number; // radians this frame (pitch delta, + = look up)
  fire: boolean;
  sprint: boolean;
  lean: number; // -1 left .. 1 right (analog depth)
  popUp: number; // 0..1, rise up over cover
  stance: boolean; // pressed this frame (cycle stand/kneel, or slide while sprinting)
  mount: boolean; // pressed this frame
}

const LOOK_TOUCH = 0.0055; // rad per px
const LOOK_MOUSE = 0.0022;
const LOOK_PAD = 2.6; // rad/s at full stick

export class Input {
  private keys = new Set<string>();
  private mouseDX = 0; private mouseDY = 0; private mouseFire = false;
  private touchLookDX = 0; private touchLookDY = 0;
  private stick: { id: number | null; ox: number; oy: number; x: number; y: number } = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
  private stickT = 0;
  private lookTouchId: number | null = null; private lookLast = { x: 0, y: 0 };
  private peek: { id: number | null; ox: number; oy: number; lean: number; up: number } = { id: null, ox: 0, oy: 0, lean: 0, up: 0 };
  private fireTouch: number | null = null; private fireLast = { x: 0, y: 0 };
  private stancePressed = false;
  private mountPressed = false;
  private lastSpace = 0;
  private padStancePrev = false;
  private padMountPrev = false;
  touchActive = false;
  private fireLatch = false;
  /** for the on-screen debug readout (?debug) */
  dbg = { starts: 0, moves: 0, ends: 0, ui: 0, last: '', stick: 0, look: 0, fire: 0, stale: 0, maxStick: 0, maxLook: 0, cancels: 0, stickFrames: 0, readMax: 0, stickEnds: 0, down: 0, touchFrames: 0, stickId: 0, stickLost: '' };
  get dbgState() { return `stick ${this.stick.id !== null ? this.stick.x.toFixed(2) + ',' + this.stick.y.toFixed(2) : 'off'} look ${this.lookTouchId !== null ? 'on' : 'off'} fire ${this.fireTouch !== null ? 'ON' : 'off'}`; }
  sensitivity = 1;

  constructor(canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if (!this.keys.has(e.code) && e.code === 'KeyC') this.stancePressed = true;
      // double-tap Space: run to the bunker you're looking at (a single tap does nothing)
      if (!this.keys.has(e.code) && e.code === 'Space') { const now = performance.now(); if (now - this.lastSpace < 400) { this.mountPressed = true; this.lastSpace = 0; } else this.lastSpace = now; }
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    canvas.addEventListener('click', () => { if (!this.touchActive) canvas.requestPointerLock?.(); });
    addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === canvas) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; }
    });
    addEventListener('mousedown', (e) => { if (e.button === 0 && document.pointerLockElement === canvas) this.mouseFire = true; });
    addEventListener('mouseup', (e) => { if (e.button === 0) this.mouseFire = false; });
    this.bindTouch();
  }

  private bindTouch() {
    const stickEl = document.getElementById('stick')!;
    const knob = document.getElementById('knob')!;
    const fireEl = document.getElementById('fire')!;
    const peekEl = document.getElementById('peek') ?? document.createElement('div');
    const peekKnob = document.getElementById('peekKnob') ?? document.createElement('div');
    const stanceEl = document.getElementById('stance')!;
    const mountEl = document.getElementById('mount')!;
    const opts = { passive: false } as AddEventListenerOptions;

    const isUI = (e: TouchEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t?.closest?.('button, input, select, label, a, #start, #tune, #tuneBtn, #roundOver, #howTo');
    };
    if (matchMedia('(pointer: coarse)').matches) { this.touchActive = true; document.body.classList.add('touch'); }
    const onStart = (e: TouchEvent) => {
      this.dbg.down = e.touches.length; this.dbg.starts++; this.dbg.last = (e.target as HTMLElement)?.id || (e.target as HTMLElement)?.tagName || '?';
      if (isUI(e)) { this.dbg.ui++; return; }
      this.touchActive = true;
      document.body.classList.add('touch');
      // iOS can drop a touchend: release anything held by a finger that is no longer down
      const down = new Set(Array.from(e.touches).map((t) => t.identifier));
      const gone = (id: number | null) => id !== null && !down.has(id);
      if (gone(this.stick.id)) { this.stick.id = null; this.stick.x = this.stick.y = 0; stickEl.style.display = 'none'; this.dbg.stale++; }
      if (gone(this.lookTouchId)) { this.lookTouchId = null; this.dbg.stale++; }
      if (gone(this.fireTouch)) { this.fireTouch = null; fireEl.classList.remove('on'); this.dbg.stale++; }
      if (gone(this.peek.id)) { this.peek.id = null; this.peek.lean = 0; this.peek.up = 0; this.dbg.stale++; }
      for (const t of Array.from(e.changedTouches)) {
        const at = document.elementFromPoint(t.clientX, t.clientY);
        const hit = t.target as Element | null;
        // the element the browser says was touched wins; coordinates are the fallback (they can be off on iOS)
        const el = hit && hit !== document.body && hit !== document.documentElement && hit.id !== 'c' && hit.tagName !== 'CANVAS' ? hit : at;
        if (el && (el === fireEl || fireEl.contains(el))) { this.dbg.fire++; this.fireLatch = true; this.fireTouch = t.identifier; this.fireLast = { x: t.clientX, y: t.clientY }; fireEl.classList.add('on'); }
        else if (el && (el === peekEl || peekEl.contains(el))) {
          this.peek.id = t.identifier;
          const r = peekEl.getBoundingClientRect();
          this.peek.ox = r.left + r.width / 2; this.peek.oy = r.top + r.height / 2;
          this.updatePeek(t.clientX, t.clientY, peekKnob);
        }
        else if (el && (el === stanceEl || stanceEl.contains(el))) { this.stancePressed = true; }
        else if (el && (el === mountEl || mountEl.contains(el))) { this.mountPressed = true; mountEl.classList.add('on'); setTimeout(() => mountEl.classList.remove('on'), 140); }
        else if (t.clientX < innerWidth * 0.45 && this.stick.id === null) {
          this.dbg.stick++; this.dbg.stickId = t.identifier; this.stick = { id: t.identifier, ox: t.clientX, oy: t.clientY, x: 0, y: 0 };
          stickEl.style.display = 'block'; this.stickT = performance.now();
          stickEl.style.left = t.clientX - 62 + 'px'; stickEl.style.top = t.clientY - 62 + 'px';
          knob.style.transform = 'translate(0px,0px)';
        } else if (this.lookTouchId === null) {
          this.dbg.look++; this.lookTouchId = t.identifier; this.lookLast = { x: t.clientX, y: t.clientY };
        }
      }
      e.preventDefault();
    };
    const onMove = (e: TouchEvent) => {
      this.dbg.moves++; this.dbg.down = e.touches.length;
      if (isUI(e)) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.stick.id) {
          let dx = t.clientX - this.stick.ox, dy = t.clientY - this.stick.oy;
          const d = Math.hypot(dx, dy), max = 60;
          if (d > max) { dx *= max / d; dy *= max / d; }
          this.stick.x = dx / max; this.stick.y = -dy / max; this.dbg.maxStick = Math.max(this.dbg.maxStick, d / max);
          knob.style.transform = `translate(${dx}px,${dy}px)`;
        } else if (t.identifier === this.lookTouchId) {
          this.dbg.maxLook += Math.abs(t.clientX - this.lookLast.x) + Math.abs(t.clientY - this.lookLast.y); this.touchLookDX += t.clientX - this.lookLast.x; this.touchLookDY += t.clientY - this.lookLast.y;
          this.lookLast = { x: t.clientX, y: t.clientY };
        } else if (t.identifier === this.fireTouch) {
          // the fire button is also a look surface: hold to shoot, drag to track
          this.touchLookDX += t.clientX - this.fireLast.x; this.touchLookDY += t.clientY - this.fireLast.y;
          this.fireLast = { x: t.clientX, y: t.clientY };
        } else if (t.identifier === this.peek.id) {
          this.updatePeek(t.clientX, t.clientY, peekKnob);
        }
      }
      e.preventDefault();
    };
    const onEnd = (e: TouchEvent) => {
      this.dbg.ends++; this.dbg.down = e.touches.length; if (e.type === 'touchcancel') this.dbg.cancels++;
      for (const t of Array.from(e.changedTouches)) if (t.identifier === this.stick.id) this.dbg.stickEnds++;
      // let go wherever the touch ends (on a button too), so nothing stays held down
      const ui = isUI(e);
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === this.stick.id) { this.dbg.stickLost = e.type + '@' + Math.round(performance.now() - this.stickT) + 'ms'; this.stick.id = null; this.stick.x = this.stick.y = 0; stickEl.style.display = 'none'; }
        if (t.identifier === this.lookTouchId) this.lookTouchId = null;
        if (t.identifier === this.fireTouch) { this.fireTouch = null; fireEl.classList.remove('on'); }
        if (t.identifier === this.peek.id) { this.peek.id = null; this.peek.lean = 0; this.peek.up = 0; peekKnob.style.transform = 'translate(0px,0px)'; }
      }
      if (!ui) e.preventDefault();
    };
    // iPhone: stop two-finger touches turning into a page pinch / zoom (which cancels the touches)
    for (const g of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(g, (e) => e.preventDefault(), opts);
    for (const [n, f] of [['touchstart', onStart], ['touchmove', onMove], ['touchend', onEnd], ['touchcancel', onEnd]] as const) {
      document.addEventListener(n, f as EventListener, opts);
    }
  }

  private updatePeek(x: number, y: number, knob: HTMLElement) {
    const max = 46;
    const dx = Math.max(-max, Math.min(max, x - this.peek.ox));
    const dy = Math.max(-max, Math.min(0, y - this.peek.oy));
    // a small dead zone, then full lean quickly: peeking must be one fast thumb motion
    const lean = Math.abs(dx) < 6 ? 0 : Math.sign(dx) * Math.min(1, (Math.abs(dx) - 6) / 30);
    this.peek.lean = lean; this.peek.up = Math.min(1, -dy / 30);
    knob.style.transform = `translate(${dx}px,${dy}px)`;
  }

  read(dt: number): InputState {
    const k = (c: string) => this.keys.has(c);
    let moveX = (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0);
    let moveY = (k('KeyW') ? 1 : 0) - (k('KeyS') ? 1 : 0);
    let lookX = this.mouseDX * LOOK_MOUSE + this.touchLookDX * LOOK_TOUCH;
    let lookY = -(this.mouseDY * LOOK_MOUSE + this.touchLookDY * LOOK_TOUCH);
    let fire = this.mouseFire || k('KeyF') || this.fireTouch !== null || this.fireLatch;
    this.fireLatch = false;
    let sprint = k('ShiftLeft') || k('ShiftRight');
    let lean = (k('KeyE') ? 1 : 0) - (k('KeyQ') ? 1 : 0);
    let popUp = 0;
    let stance = this.stancePressed;
    let mount = this.mountPressed;

    if (this.dbg.down > 0) this.dbg.touchFrames++;
    if (this.stick.id !== null) {
      moveX = this.stick.x; moveY = this.stick.y; this.dbg.stickFrames++; this.dbg.readMax = Math.max(this.dbg.readMax, Math.hypot(moveX, moveY));
      if (Math.hypot(moveX, moveY) > 0.92 && moveY > 0.5) sprint = true; // push stick to the edge to sprint
    }
    if (this.peek.id !== null) { lean = this.peek.lean; popUp = this.peek.up; }

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
      const lx = dz(p.axes[0] ?? 0), ly = dz(p.axes[1] ?? 0), rx = dz(p.axes[2] ?? 0), ry = dz(p.axes[3] ?? 0);
      if (lx || ly) { moveX = lx; moveY = -ly; }
      if (rx || ry) { lookX += Math.sign(rx) * rx * rx * LOOK_PAD * dt; lookY += -Math.sign(ry) * ry * ry * LOOK_PAD * dt; }
      const b = (i: number) => !!p.buttons[i]?.pressed;
      if (b(7)) fire = true; // R2
      if (b(10)) sprint = true; // L3
      if (b(4)) lean = -1; // L1
      if (b(5)) lean = 1; // R1
      if (b(3)) popUp = 1; // Y: rise over cover
      const st = b(1); // B
      if (st && !this.padStancePrev) stance = true;
      this.padStancePrev = st;
      const mt = b(0); // A
      if (mt && !this.padMountPrev) mount = true;
      this.padMountPrev = mt;
    }

    this.mouseDX = this.mouseDY = 0; this.touchLookDX = this.touchLookDY = 0; this.stancePressed = false; this.mountPressed = false;
    return { moveX, moveY, lookX: lookX * this.sensitivity, lookY: lookY * this.sensitivity, fire, sprint, lean, popUp, stance, mount };
  }
}
