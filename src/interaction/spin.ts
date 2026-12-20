import { Object3D, PerspectiveCamera, Plane, Quaternion, Ray, Raycaster, Sphere, Vector2, Vector3 } from 'three';
import { GRAB_SLOTS } from '../visualizers/sphere/material';

const MAX_SPEED = 14; // rad/s
const FRICTION = 0.55; // how quickly a flick eases back to the idle spin (1/s)
const FOLLOW = 7; // how hard the grabbed point is pulled toward the cursor
const MAX_STRETCH = 1.6; // safety cap (object-space units) when there's nowhere to move to
const PINNED_MAX_STRETCH = 1.25; // pinned: lines reach toward the cursor up to here (stays inside the widget window)
const SPRING_K = 190; // snap-back stiffness
const SPRING_C = 9; // snap-back damping (low = more jiggle)
// Pull the surface this far past the sphere (object-space units, radius = 1)
// and it breaks loose: the sphere's center jumps to the cursor and follows it.
// Up to that point the stretched lines reach right to the cursor.
const DETACH_PULL = 1.1;
const MOVE_EASE = 22; // how quickly the sphere catches up to the cursor once loose
const HOLD_MS = 650; // alternatively: press-and-hold this long without moving
const HOLD_SLOP_PX = 6;
const MIN_ZOOM = 2.2;
const MAX_ZOOM = 10;
const IDLE_SPIN = new Vector3(0.04, 0.2, 0);

// Music gestures (pinned, one pointer). Pulls are in sphere radii.
const TAP_MAX_MS = 250; // a tap is a short press...
const TAP_SLOP_PX = 10; // ...that barely moves
const DOUBLE_TAP_GAP_MS = 320; // from the first tap's release to the second press
const GESTURE_ARM_PULL = 0.5; // pull this far and hold still to start pulsing
const GESTURE_DISARM_PULL = 0.35;
const GESTURE_ANGLE = (35 * Math.PI) / 180; // how close to straight left/right/up/down
const GESTURE_STILL_PX = 12; // "holding still" tolerance
const GESTURE_STILL_MS = 300;
const GESTURE_FIRST_PULSE_MS = 350;
const GESTURE_PULSE_MS = 450;
const HOLD_STILL_PULL = 0.15; // hold the sphere with (almost) no pull...
const HOLD_STILL_MS = 600; // ...this long: song card

export type PullDir = 'left' | 'right' | 'up' | 'down';

export interface SpinCallbacks {
  /** Replaces wheel-zoom (the widget resizes its window instead). */
  onWheel?: (deltaY: number) => void;
  /** Pulling past the stretch (or press-and-hold) started a move. */
  onMoveStart?: () => void;
  /** Offset from where the move started, in screen pixels (eased). */
  onMove?: (dx: number, dy: number) => void;
  onMoveEnd?: () => void;
  /** Double-click / double-tap on empty space around the sphere. */
  onDoubleClick?: () => void;
  /** Two quick taps on the sphere itself (music gestures). */
  onDoubleTap?: () => void;
  /**
   * Pulled hard in one direction and held still: called on every pulse
   * (count = 1, 2, …). Return true to end the grab (the stretch snaps back).
   */
  onPullPulse?: (dir: PullDir, count: number) => boolean | void;
  /** Let go after at least one pulse (count = pulses reached). */
  onPullRelease?: (dir: PullDir, count: number) => void;
  /** Held the sphere still without pulling. */
  onHoldStill?: () => void;
}

/** 'done' = a gesture fired: ignore this press until the pointer comes up. */
type State = 'idle' | 'grab' | 'spin' | 'move' | 'done';

/**
 * Click the sphere to grab its surface: the grabbed point is pulled toward the
 * cursor, which spins the sphere, and whatever the rotation can't catch up
 * with stretches the lines (springing back on release). Flick to throw it.
 * Keep pulling past the stretch and it breaks loose and follows the cursor
 * (moving the widget window / the sphere). Clicking off the sphere rotates.
 *
 * Touch: every extra finger on the sphere grabs its own point and stretches it
 * toward that finger. While several fingers hold on, the sphere stays put
 * (no spin, no breaking loose) so each one stretches its own spot.
 */
export class SpinController {
  /** Multiplier for the slow idle spin (settings). */
  idleSpeed = 1;
  /** Multiplier for how far lines stretch (settings). */
  stretchiness = 1;
  /** False = pinned: pulling stretches and spins but never moves the sphere. */
  canMove = true;
  /** False = pinned: scrolling neither zooms nor resizes the widget. */
  canZoom = true;
  /** Music gestures on (settings). Pull/hold gestures also need pinned (!canMove). */
  gestures = true;
  /**
   * Grabbed surface directions and current pulls, in the target's object space.
   * Slot 0 is the main pointer; the others are extra fingers.
   */
  readonly grabDirs = Array.from({ length: GRAB_SLOTS }, () => new Vector3(0, 0, 1));
  readonly grabPulls = Array.from({ length: GRAB_SLOTS }, () => new Vector3());
  private readonly pullVels = Array.from({ length: GRAB_SLOTS }, () => new Vector3());
  /** Extra fingers holding the sphere: pointerId → its slot and position. */
  private readonly extras = new Map<number, { slot: number; ndc: Vector2 }>();
  private get grabDir() {
    return this.grabDirs[0];
  }
  private get grabPull() {
    return this.grabPulls[0];
  }
  private get pullVel() {
    return this.pullVels[0];
  }

  private state: State = 'idle';
  private pointerId = -1;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private lastT = 0;
  private holdTimer: number | undefined;
  // Gesture tracking for the current press.
  private downT = 0;
  private downOnSphere = false;
  // Window-relative position at press (gesture tracking; the window doesn't move then).
  private downCX = 0;
  private downCY = 0;
  private maxMovePx = 0;
  private hadExtras = false;
  private lastTapUpT = -1e9;
  private lastTapX = 0;
  private lastTapY = 0;
  private stillX = 0;
  private stillY = 0;
  private stillSince = 0;
  private gestureDir: PullDir | null = null;
  private gestureArmedAt = 0;
  private pulseCount = 0;
  private nextPulseAt = 0;
  private holdStillFired = false;
  private screenOffX = 0; // screenX - clientX, to convert projected points to screen px
  private screenOffY = 0;
  private anchorX = 0; // screen point that should end up under the cursor while moving
  private anchorY = 0;
  private readonly moveCur = new Vector2();
  private readonly moveTarget = new Vector2();
  private readonly ndc = new Vector2();
  private readonly velocity = new Vector3(); // axis * rad/s, world space
  private zoomTarget: number;

  private readonly raycaster = new Raycaster();
  private readonly q = new Quaternion();
  private readonly qInv = new Quaternion();
  private readonly axis = new Vector3();
  private readonly instant = new Vector3();
  private readonly center = new Vector3();
  private readonly grabWorld = new Vector3();
  private readonly cursorWorld = new Vector3();
  private readonly pullWorld = new Vector3();
  private readonly camDir = new Vector3();
  private readonly plane = new Plane();
  private readonly sphere = new Sphere();
  private readonly hit = new Vector3();

  constructor(
    private readonly el: HTMLElement,
    private readonly target: Object3D,
    private readonly camera: PerspectiveCamera,
    private readonly callbacks: SpinCallbacks = {},
  ) {
    this.velocity.copy(IDLE_SPIN);
    this.zoomTarget = camera.position.z;
    el.style.touchAction = 'none';
    el.style.cursor = 'grab';
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
  }

  get isDragging(): boolean {
    return this.state !== 'idle';
  }

  get isMoving(): boolean {
    return this.state === 'move';
  }

  /** Change the zoom level (camera distance) without animating. */
  setZoom(z: number): void {
    this.zoomTarget = z;
    this.camera.position.z = z;
  }

  /** Switch to moving; (anchorX, anchorY) is the screen point that should follow the cursor. */
  private startMove(anchorX: number, anchorY: number) {
    clearTimeout(this.holdTimer);
    this.state = 'move';
    this.el.style.cursor = 'move';
    this.anchorX = anchorX;
    this.anchorY = anchorY;
    this.moveCur.set(0, 0);
    this.moveTarget.set(this.lastX - anchorX, this.lastY - anchorY);
    this.pullVel.set(0, 0, 0); // the stretch springs back as it pops loose
    this.callbacks.onMoveStart?.();
  }

  /** Test hook: hold the surface stretched by a fixed object-space pull. */
  holdPull(pull: Vector3): void {
    this.grabPull.copy(pull);
    this.pullVel.set(0, 0, 0);
  }

  private rotate(axis: Vector3, angle: number) {
    this.q.setFromAxisAngle(axis, angle);
    this.target.quaternion.premultiply(this.q);
  }

  private setNdc(e: PointerEvent, out = this.ndc) {
    const r = this.el.getBoundingClientRect();
    out.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Where the pointer ray hits the (undisplaced) sphere, or null. */
  private raycastSphere(ndc = this.ndc): Vector3 | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    this.target.getWorldPosition(this.sphere.center);
    this.sphere.radius = this.target.getWorldScale(this.instant).x * 1.02;
    return (this.raycaster.ray as Ray).intersectSphere(this.sphere, this.hit);
  }

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (this.state !== 'idle') {
      this.addFinger(e);
      return;
    }
    this.pointerId = e.pointerId;
    this.el.setPointerCapture(e.pointerId);
    this.el.style.cursor = 'grabbing';
    this.downX = this.lastX = e.screenX;
    this.downY = this.lastY = e.screenY;
    this.lastT = performance.now();
    this.screenOffX = e.screenX - e.clientX;
    this.screenOffY = e.screenY - e.clientY;
    this.setNdc(e);
    this.downT = this.stillSince = this.lastT;
    this.downCX = this.stillX = e.clientX;
    this.downCY = this.stillY = e.clientY;
    this.maxMovePx = 0;
    this.hadExtras = false;
    this.gestureDir = null;
    this.pulseCount = 0;
    this.holdStillFired = false;

    const hit = this.raycastSphere();
    this.downOnSphere = hit !== null;
    if (hit) {
      this.state = 'grab';
      this.grabDir.copy(this.target.worldToLocal(hit.clone())).normalize();
      this.grabPull.set(0, 0, 0);
      this.pullVel.set(0, 0, 0);
    } else {
      this.state = 'spin';
    }
    this.velocity.set(0, 0, 0); // grabbing stops the spin

    clearTimeout(this.holdTimer);
    if (this.callbacks.onMove && this.canMove) {
      this.holdTimer = window.setTimeout(() => {
        if (this.state !== 'idle') this.startMove(this.lastX, this.lastY);
      }, HOLD_MS);
    }
  };

  /** Another finger touched down while the first is still holding on. */
  private addFinger(e: PointerEvent) {
    if (this.state === 'move' || this.extras.size >= GRAB_SLOTS - 1) return;
    const ndc = new Vector2();
    this.setNdc(e, ndc);
    const hit = this.raycastSphere(ndc);
    if (!hit) return;
    const used = new Set([...this.extras.values()].map((x) => x.slot));
    let slot = 1;
    while (used.has(slot)) slot++;
    this.grabDirs[slot].copy(this.target.worldToLocal(hit.clone())).normalize();
    this.grabPulls[slot].set(0, 0, 0);
    this.pullVels[slot].set(0, 0, 0);
    this.extras.set(e.pointerId, { slot, ndc });
    this.el.setPointerCapture(e.pointerId);
    this.hadExtras = true; // several fingers: pure fidget, no gestures
    this.gestureDir = null;
    clearTimeout(this.holdTimer); // two fingers down: stretching, not moving
    this.velocity.set(0, 0, 0);
  }

  private onMove = (e: PointerEvent) => {
    const extra = this.extras.get(e.pointerId);
    if (extra) {
      this.setNdc(e, extra.ndc);
      return;
    }
    if (this.state === 'idle' || e.pointerId !== this.pointerId) return;
    const now = performance.now();
    if (Math.hypot(e.screenX - this.downX, e.screenY - this.downY) > HOLD_SLOP_PX) clearTimeout(this.holdTimer);
    this.maxMovePx = Math.max(this.maxMovePx, Math.hypot(e.clientX - this.downCX, e.clientY - this.downCY));
    if (Math.hypot(e.clientX - this.stillX, e.clientY - this.stillY) > GESTURE_STILL_PX) {
      this.stillX = e.clientX;
      this.stillY = e.clientY;
      this.stillSince = now;
    }
    if (this.state === 'done') return;
    this.screenOffX = e.screenX - e.clientX;
    this.screenOffY = e.screenY - e.clientY;
    this.setNdc(e);

    if (this.state === 'move') {
      this.moveTarget.set(e.screenX - this.anchorX, e.screenY - this.anchorY);
    } else if (this.state === 'spin') {
      // Off-sphere drag: plain screen-space rotation.
      const dx = e.screenX - this.lastX;
      const dy = e.screenY - this.lastY;
      const dt = Math.max((now - this.lastT) / 1000, 1 / 240);
      const dist = Math.hypot(dx, dy);
      if (dist > 0) {
        const angle = (dist / this.el.clientHeight) * Math.PI * 1.3;
        this.axis.set(dy, dx, 0).normalize();
        this.rotate(this.axis, angle);
        this.instant.copy(this.axis).multiplyScalar(angle / dt);
        this.velocity.lerp(this.instant, 0.45);
      }
    }
    this.lastX = e.screenX;
    this.lastY = e.screenY;
    this.lastT = now;
  };

  private onUp = (e: PointerEvent) => {
    if (this.extras.delete(e.pointerId)) {
      // That finger's stretch springs back on its own.
      if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
      return;
    }
    if (e.pointerId !== this.pointerId) return;
    clearTimeout(this.holdTimer);
    const was = this.state;
    this.state = 'idle';
    this.pointerId = -1;
    this.el.style.cursor = 'grab';
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);

    if (was === 'grab' && this.gestureDir && this.pulseCount > 0) {
      this.callbacks.onPullRelease?.(this.gestureDir, this.pulseCount);
    }
    this.gestureDir = null;
    this.pulseCount = 0;
    this.detectTap(e, was);

    if (was === 'move') {
      this.velocity.copy(IDLE_SPIN).multiplyScalar(this.idleSpeed);
      this.callbacks.onMove?.(this.moveTarget.x, this.moveTarget.y); // land exactly under the cursor
      this.callbacks.onMoveEnd?.();
      return;
    }
    // Held still before letting go -> no flick.
    if (performance.now() - this.lastT > 90 && was === 'spin') this.velocity.set(0, 0, 0);
    if (this.velocity.length() > MAX_SPEED) this.velocity.setLength(MAX_SPEED);
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!this.canZoom) return;
    if (this.callbacks.onWheel) {
      this.callbacks.onWheel(e.deltaY);
      return;
    }
    this.zoomTarget = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoomTarget * (1 + e.deltaY * 0.0012)));
  };

  /** Short, still presses: two on the sphere = double-tap, two off it = double-click. */
  private detectTap(e: PointerEvent, was: State) {
    const now = performance.now();
    const isTap =
      (was === 'grab' || was === 'spin') &&
      !this.hadExtras &&
      now - this.downT < TAP_MAX_MS &&
      this.maxMovePx < TAP_SLOP_PX;
    if (!isTap) {
      this.lastTapUpT = -1e9;
      return;
    }
    const second =
      this.downT - this.lastTapUpT < DOUBLE_TAP_GAP_MS &&
      Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY) < 40;
    if (second) {
      this.lastTapUpT = -1e9;
      if (this.downOnSphere && this.gestures && this.callbacks.onDoubleTap) {
        this.velocity.copy(IDLE_SPIN).multiplyScalar(this.idleSpeed);
        this.callbacks.onDoubleTap();
      } else if (!this.downOnSphere) this.callbacks.onDoubleClick?.();
      return;
    }
    this.lastTapUpT = now;
    this.lastTapX = e.clientX;
    this.lastTapY = e.clientY;
  }

  /** Pull-and-hold and hold-still gestures (pinned, one pointer). */
  private updateGestures() {
    if (!this.gestures || this.canMove || this.extras.size > 0 || this.hadExtras) {
      this.gestureDir = null;
      return;
    }
    const now = performance.now();
    const scale = this.target.getWorldScale(this.hit).x;
    const pull = this.pullWorld.length() / scale;

    if (!this.holdStillFired && this.callbacks.onHoldStill && pull < HOLD_STILL_PULL &&
        this.maxMovePx < GESTURE_STILL_PX && now - this.downT >= HOLD_STILL_MS) {
      this.holdStillFired = true;
      this.callbacks.onHoldStill();
    }
    if (!this.callbacks.onPullPulse) return;

    // The camera never rotates: world x is screen right, y is screen up.
    const ang = Math.atan2(this.pullWorld.y, this.pullWorld.x);
    const near = (a: number) => Math.abs(Math.atan2(Math.sin(ang - a), Math.cos(ang - a))) < GESTURE_ANGLE;
    const dir: PullDir | null = near(0) ? 'right' : near(Math.PI) ? 'left' : near(Math.PI / 2) ? 'up' : near(-Math.PI / 2) ? 'down' : null;
    const still = now - this.stillSince >= GESTURE_STILL_MS;

    if (this.gestureDir) {
      // Let go of the pull, swung to another direction, or moved again: cancel.
      if (pull < GESTURE_DISARM_PULL || dir !== this.gestureDir || this.stillSince > this.gestureArmedAt) {
        this.gestureDir = null;
        this.pulseCount = 0;
      }
    }
    if (!this.gestureDir) {
      if (dir && pull >= GESTURE_ARM_PULL && still) {
        this.gestureDir = dir;
        this.gestureArmedAt = now;
        this.pulseCount = 0;
        this.nextPulseAt = now + GESTURE_FIRST_PULSE_MS;
      }
      return;
    }
    if (now >= this.nextPulseAt) {
      this.pulseCount++;
      this.nextPulseAt = now + GESTURE_PULSE_MS;
      if (this.callbacks.onPullPulse(this.gestureDir, this.pulseCount) === true) {
        // Done: let the stretch snap back, ignore the rest of this press.
        this.state = 'done';
        this.gestureDir = null;
        this.pulseCount = 0;
        this.velocity.copy(IDLE_SPIN).multiplyScalar(this.idleSpeed);
      }
    }
  }

  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    if (dt === 0) return;
    if (this.state === 'move') {
      // Ease toward the cursor, so breaking loose zips over rather than jumps.
      const before = this.moveCur.clone();
      this.moveCur.lerp(this.moveTarget, 1 - Math.exp(-dt * MOVE_EASE));
      if (before.distanceToSquared(this.moveCur) > 0.01) this.callbacks.onMove?.(this.moveCur.x, this.moveCur.y);
    }
    if (this.state === 'grab') this.updateGrab(dt);
    const held = new Set([...this.extras.values()].map((x) => x.slot));
    if (this.state === 'grab') held.add(0);
    for (const [, x] of this.extras) {
      if (this.pullToward(x.slot, x.ndc)) this.stretch(x.slot, dt);
    }
    for (let i = 0; i < GRAB_SLOTS; i++) {
      if (held.has(i)) continue;
      // Let go: the stretch springs back with a little jiggle.
      const pull = this.grabPulls[i];
      const vel = this.pullVels[i];
      vel.addScaledVector(pull, -SPRING_K * dt).multiplyScalar(Math.exp(-SPRING_C * dt));
      pull.addScaledVector(vel, dt);
      if (pull.lengthSq() < 1e-8 && vel.lengthSq() < 1e-6) {
        pull.set(0, 0, 0);
        vel.set(0, 0, 0);
      }
    }

    if (this.extras.size > 0) {
      // Fingers are holding the sphere still.
      this.velocity.set(0, 0, 0);
    } else if (this.state === 'idle' || this.state === 'move') {
      // Momentum decays toward the slow idle spin.
      this.instant.copy(IDLE_SPIN).multiplyScalar(this.idleSpeed);
      this.velocity.lerp(this.instant, 1 - Math.exp(-dt * FRICTION));
    }
    if (this.state !== 'spin') {
      const speed = this.velocity.length();
      if (speed > 1e-5 && this.state !== 'grab') {
        this.axis.copy(this.velocity).divideScalar(speed);
        this.rotate(this.axis, speed * dt);
      }
    }

    const z = this.camera.position.z;
    this.camera.position.z = z + (this.zoomTarget - z) * (1 - Math.exp(-dt * 8));
  }

  /**
   * World-space pull from grabbed point `slot` to the pointer at `ndc`, into
   * this.pullWorld (and the grabbed point into this.grabWorld). False if the
   * pointer ray misses the drag plane.
   */
  private pullToward(slot: number, ndc: Vector2): boolean {
    this.target.getWorldPosition(this.center);
    this.grabWorld.copy(this.grabDirs[slot]);
    this.target.localToWorld(this.grabWorld);
    this.camera.getWorldDirection(this.camDir).negate();
    this.plane.setFromNormalAndCoplanarPoint(this.camDir, this.grabWorld);
    this.raycaster.setFromCamera(ndc, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.plane, this.cursorWorld)) return false;
    this.pullWorld.subVectors(this.cursorWorld, this.grabWorld);
    return true;
  }

  /** Stretch slot's surface along this.pullWorld so its lines reach the pointer (object space, capped). */
  private stretch(slot: number, dt: number) {
    const scale = this.target.getWorldScale(this.hit).x;
    this.target.getWorldQuaternion(this.qInv).invert();
    this.instant.copy(this.pullWorld).applyQuaternion(this.qInv).divideScalar(scale);
    const len = this.instant.length();
    const cap = this.canMove ? MAX_STRETCH : PINNED_MAX_STRETCH;
    if (len > 1e-6) this.instant.multiplyScalar(Math.min(len * this.stretchiness, cap) / len);
    this.grabPulls[slot].lerp(this.instant, 1 - Math.exp(-dt * 40));
    // Release velocity for the spring = how the stretch was moving.
    this.pullVels[slot].set(0, 0, 0);
  }

  private updateGrab(dt: number) {
    if (!this.pullToward(0, this.ndc)) return;

    // Several fingers on it: no spinning or breaking loose, just stretching.
    if (this.extras.size > 0) {
      this.stretch(0, dt);
      return;
    }

    // Pulled past the threshold: break loose. The sphere's center is the
    // handle, so the whole sphere zips over and settles under the cursor.
    const scale = this.target.getWorldScale(this.hit).x;
    if (this.callbacks.onMove && this.canMove && this.pullWorld.length() / scale > DETACH_PULL) {
      const p = this.hit.copy(this.center).project(this.camera);
      const r = this.el.getBoundingClientRect();
      this.startMove(
        r.left + ((p.x + 1) / 2) * r.width + this.screenOffX,
        r.top + ((1 - p.y) / 2) * r.height + this.screenOffY,
      );
      return;
    }

    // Spin so the grabbed point chases the cursor: ω = r × pull.
    this.instant.subVectors(this.grabWorld, this.center);
    const r2 = Math.max(this.instant.lengthSq(), 1e-4);
    this.velocity.crossVectors(this.instant, this.pullWorld).multiplyScalar(FOLLOW / r2);
    if (this.velocity.length() > MAX_SPEED) this.velocity.setLength(MAX_SPEED);
    const speed = this.velocity.length();
    if (speed > 1e-5) {
      this.axis.copy(this.velocity).divideScalar(speed);
      this.rotate(this.axis, speed * dt);
    }
    // What's left over stretches the surface so the grabbed lines reach the cursor.
    this.stretch(0, dt);
    this.updateGestures();
  }

  dispose(): void {
    clearTimeout(this.holdTimer);
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
    this.el.removeEventListener('wheel', this.onWheel);
  }
}
