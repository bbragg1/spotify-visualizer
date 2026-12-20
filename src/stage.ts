import { PerspectiveCamera, Scene, Vector2, Vector3, WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SavePass } from 'three/examples/jsm/postprocessing/SavePass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { AudioFrame } from './audio/bands';
import type { PaletteTween } from './color/palette';
import { SpinController, type SpinCallbacks } from './interaction/spin';
import type { VisualSettings } from './settings/store';
import { SphereVisualizer } from './visualizers/sphere/SphereVisualizer';

/** Vertical field of view in landscape; portrait widens it so the sphere fits the width. */
const BASE_FOV = 45;

export interface StageOptions {
  /** Camera distance; smaller = bigger sphere. */
  zoom?: number;
  /** Fade to transparent at a circle before the canvas edge (desktop widget). */
  edgeFade?: boolean;
  callbacks?: SpinCallbacks;
}

/**
 * Renderer + bloom + the sphere + interaction, sized to a container element.
 * Used full-screen by the main page and as the live preview in settings.
 */
export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly sphere = new SphereVisualizer();
  readonly spin: SpinController;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private glow = 1;
  private activity = 1;
  private readonly finalPass: ShaderPass;
  private readonly glowMask: ShaderPass;
  private readonly centerNdc = new Vector3();
  private beatGain = 1;
  private readonly home = new Vector3();
  private readonly moveFrom = new Vector3();
  private recentering = false;
  /** 1 = full music reaction, 0 = calm (eased down while the sphere is being moved). */
  get activityLevel(): number {
    return this.activity;
  }

  /** Test hook (?pull=): hold a fixed stretch. */
  testPull: Vector3 | null = null;
  private pulseLevel = 0;

  /** A quick swell + glow, as feedback for music gestures (1 = normal, bigger = commit). */
  pulse(strength = 1): void {
    this.pulseLevel = Math.max(this.pulseLevel, strength);
  }

  constructor(
    private readonly container: HTMLElement,
    options: StageOptions = {},
  ) {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const pixelRatio = Math.min(window.devicePixelRatio, 2);

    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    this.camera = new PerspectiveCamera(BASE_FOV, w / h, 0.1, 100);
    this.camera.position.set(0, 0, options.zoom ?? 4.4);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Keep the un-bloomed scene so the glow alone can be faded out past the sphere.
    const sceneCopy = new SavePass();
    this.composer.addPass(sceneCopy);
    this.bloom = new UnrealBloomPass(new Vector2(w, h), 0.6, 0.35, 0.05);
    this.composer.addPass(this.bloom);
    // Glow fades to zero just past the sphere's edge (the lines themselves,
    // including stretched ones, are untouched).
    this.glowMask = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        tScene: { value: null }, // set below: ShaderPass clones uniform values
        uCenter: { value: new Vector2() }, // drawing-buffer px
        uRadius: { value: 100 }, // drawing-buffer px
        uRes: { value: new Vector2(1, 1) },
        // Widget (drawn over the desktop): faint glow shows up as a tint on light
        // backgrounds, so there it ends sooner and its faint tail is squashed.
        uFadeEnd: { value: options.edgeFade ? 1.6 : 2.0 },
        uKnee: { value: options.edgeFade ? 0.08 : 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tScene;
        uniform vec2 uCenter;
        uniform float uRadius;
        uniform vec2 uRes;
        uniform float uFadeEnd;
        uniform float uKnee;
        varying vec2 vUv;
        void main() {
          vec4 lit = texture2D(tDiffuse, vUv);
          vec4 base = texture2D(tScene, vUv);
          float d = length(vUv * uRes - uCenter) / uRadius;
          // Long, smooth falloff (flat start, flat end) so there's no visible ring
          // where the glow ends.
          float keep = 1.0 - smoothstep(0.95, uFadeEnd, d);
          keep *= keep;
          vec4 glow = max(lit - base, 0.0) * keep;
          // Soft knee: the faintest glow eases to zero instead of lingering.
          glow = glow * glow / (glow + uKnee + 1e-6);
          gl_FragColor = base + glow;
        }`,
    });
    this.glowMask.uniforms.tScene.value = sceneCopy.renderTarget.texture;
    this.composer.addPass(this.glowMask);
    this.composer.addPass(new OutputPass());
    // Alpha = brightness, so the glow blends correctly over whatever is behind
    // the canvas: the page background, or the desktop itself in widget mode.
    this.finalPass = new ShaderPass({
        uniforms: { tDiffuse: { value: null }, uEdgeFade: { value: options.edgeFade ? 1 : 0 }, uOpacity: { value: 1 } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse;
          uniform float uEdgeFade;
          uniform float uOpacity;
          varying vec2 vUv;
          void main() {
            vec3 c = clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0);
            // Ease the faintest haze down to exactly zero (soft knee, no hard edge)
            // so the background is truly clear.
            c = c * c / (c + 0.012);
            // Widget: fade to fully transparent before the window edge (no visible square).
            c *= mix(1.0, 1.0 - smoothstep(0.46, 0.5, length(vUv - 0.5)), uEdgeFade);
            c *= uOpacity;
            gl_FragColor = vec4(c, max(max(c.r, c.g), c.b));
          }`,
      });
    this.composer.addPass(this.finalPass);

    this.scene.add(this.sphere.object);
    this.sphere.object.rotation.set(0.25, 0, 0);
    this.sphere.setResolution(w, h, pixelRatio);

    this.spin = new SpinController(this.renderer.domElement, this.sphere.object, this.camera, options.callbacks);

    new ResizeObserver(() => this.resize()).observe(container);
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    // Portrait (phones): fit the sphere to the width instead of the height.
    this.camera.fov = w < h ? (2 * Math.atan(Math.tan((BASE_FOV * Math.PI) / 360) / (w / h)) * 180) / Math.PI : BASE_FOV;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w, h);
    this.sphere.setResolution(w, h, this.renderer.getPixelRatio());
  }

  applySettings(s: VisualSettings): void {
    this.sphere.applySettings(s);
    this.spin.idleSpeed = s.spinSpeed;
    this.spin.stretchiness = s.stretch;
    this.spin.canMove = !s.pinned;
    this.spin.canZoom = !s.pinned;
    this.spin.gestures = s.musicGestures;
    // Response curve: gentle at the low end (0 → a few % is subtle), the default
    // (35 %) unchanged, up to about 1.7× at 100 %.
    this.glow = 0.35 * (s.glow / 0.35) ** 1.5;
    this.finalPass.uniforms.uOpacity.value = s.opacity;
    this.beatGain = s.beat;
  }

  /** Where the sphere is on screen, for fading its glow out just past the edge. */
  private updateGlowMask() {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const u = this.glowMask.uniforms;
    this.centerNdc.copy(this.sphere.object.position).project(this.camera);
    u.uCenter.value.set(((this.centerNdc.x + 1) / 2) * size.x, ((this.centerNdc.y + 1) / 2) * size.y);
    u.uRes.value.copy(size);
    u.uRadius.value = this.sphereRadiusPx(1) * this.renderer.getPixelRatio();
  }

  /** On-screen radius of the sphere in CSS pixels, with room for it to swell. */
  sphereRadiusPx(margin = 1.22): number {
    const dist = this.camera.position.distanceTo(this.sphere.object.position);
    return (margin / (dist * Math.tan((this.camera.fov * Math.PI) / 360))) * (this.container.clientHeight / 2);
  }

  // ----- moving the sphere around inside the view (full window) -----

  beginMove(): void {
    this.recentering = false;
    this.moveFrom.copy(this.sphere.object.position);
  }

  /** dx, dy: screen pixels since beginMove. */
  moveBy(dx: number, dy: number): void {
    const dist = this.camera.position.z - this.moveFrom.z;
    const worldPerPx = (2 * dist * Math.tan((this.camera.fov * Math.PI) / 360)) / this.container.clientHeight;
    this.sphere.object.position.set(this.moveFrom.x + dx * worldPerPx, this.moveFrom.y - dy * worldPerPx, this.moveFrom.z);
  }

  recenter(): void {
    this.recentering = true;
  }

  render(audio: AudioFrame, dt: number, time: number, palette: PaletteTween): void {
    if (this.recentering) {
      this.sphere.object.position.lerp(this.home, 1 - Math.exp(-dt * 6));
      if (this.sphere.object.position.distanceTo(this.home) < 1e-3) this.recentering = false;
    }
    // While the sphere is being moved, pause everything but the spin and stretch.
    const targetActivity = this.spin.isMoving ? 0 : 1;
    this.activity += (targetActivity - this.activity) * (1 - Math.exp(-dt * 10));
    if (Math.abs(this.activity - targetActivity) < 0.002) this.activity = targetActivity;
    this.sphere.setActivity(this.activity);
    this.sphere.setColors(palette.colors, palette.weights);
    this.sphere.update(audio, dt, time);
    this.spin.update(dt);
    if (this.testPull) this.spin.holdPull(this.testPull);
    this.pulseLevel *= Math.exp(-dt / 0.12);
    if (this.pulseLevel < 0.002) this.pulseLevel = 0;
    this.sphere.setPulse(this.pulseLevel);
    this.sphere.setGrab(this.spin.grabDirs, this.spin.grabPulls);
    this.updateGlowMask();
    this.bloom.strength = (0.55 + (0.25 * audio.energy + 0.2 * audio.beat * this.beatGain) * this.activity) * this.glow;
    this.composer.render(dt);
  }
}
