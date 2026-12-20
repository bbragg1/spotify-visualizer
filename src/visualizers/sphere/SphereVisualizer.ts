import { Color, Group, InstancedBufferGeometry, Mesh, Points, Quaternion, ShaderMaterial, Vector3 } from 'three';
import type { AudioFrame } from '../../audio/bands';
import type { LineStyle, VisualSettings } from '../../settings/store';
import type { Visualizer } from '../types';
import { dustGeometry, ringsGeometry, spiralGeometry } from './geometry';
import { createDustMaterial, createLineMaterial, createSharedUniforms } from './material';

interface Style {
  id: LineStyle;
  label: string;
  mesh: Mesh;
  material: ShaderMaterial;
  opacity: number;
}

const FADE_SECONDS = 0.35;

export class SphereVisualizer implements Visualizer {
  readonly name = 'sphere';
  readonly object = new Group();

  private readonly uniforms = createSharedUniforms();
  private readonly styles: Style[];
  private styleIndex = 0;
  private readonly dust: Points;
  private readonly dustMaterial: ShaderMaterial;
  private dustOpacity = 1;
  private dustOn = true;
  private lineWidthCss = 1.5;
  private activity = 1;
  private pixelRatio = 1;
  private ringCount = 38;

  constructor() {
    const spiral = this.makeStyle('spiral', 'Spiral', spiralGeometry());
    spiral.mesh.rotation.set(0.55, 0, 0.45); // tilted coil axis, like reference image 1
    const rings = this.makeStyle('rings', 'Rings', ringsGeometry(this.ringCount));
    rings.mesh.rotation.set(0.28, 0, 0); // top rings read as ellipses, like reference image 2

    this.styles = [spiral, rings];
    for (const s of this.styles) this.object.add(s.mesh);
    rings.opacity = 0;
    rings.mesh.visible = false;

    this.dustMaterial = createDustMaterial(this.uniforms);
    this.dust = new Points(dustGeometry(), this.dustMaterial);
    this.object.add(this.dust);
  }

  private makeStyle(id: LineStyle, label: string, geometry: InstancedBufferGeometry): Style {
    const material = createLineMaterial(this.uniforms);
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false; // vertices move in the shader
    return { id, label, mesh, material, opacity: 1 };
  }

  /** Music-gesture feedback swell (0..1, decays in the stage). */
  setPulse(v: number): void {
    this.uniforms.uPulse.value = v;
  }

  update(frame: AudioFrame, dt: number, time: number): void {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uBeat.value = frame.beat;
    u.uEnergy.value = frame.energy;
    u.uBands.value.set(frame.bands);
    u.uSpectrum.value.set(frame.spectrum);

    // Crossfade line styles and particles.
    const k = Math.min(1, dt / FADE_SECONDS);
    const approach = (v: number, target: number) => v + Math.sign(target - v) * Math.min(Math.abs(target - v), k);
    this.styles.forEach((s, i) => {
      s.opacity = approach(s.opacity, i === this.styleIndex ? 1 : 0);
      s.material.uniforms.uOpacity.value = s.opacity;
      s.mesh.visible = s.opacity > 0.001;
    });
    this.dustOpacity = approach(this.dustOpacity, this.dustOn ? 1 : 0);
    this.dustMaterial.uniforms.uOpacity.value = this.dustOpacity * this.activity;
    this.dust.visible = this.dustOpacity * this.activity > 0.001;
  }

  setColors(colors: readonly Color[], weights: ArrayLike<number>): void {
    const u = this.uniforms;
    for (let i = 0; i < u.uPalette.value.length; i++) {
      u.uPalette.value[i].copy(colors[i % colors.length]);
      u.uPaletteW.value[i] = weights[i] ?? 0;
    }
  }

  applySettings(s: VisualSettings): void {
    const u = this.uniforms;
    u.uBassGain.value = s.bass;
    u.uMidGain.value = s.mids;
    u.uTrebleGain.value = s.treble;
    u.uBeatGain.value = s.beat;
    u.uWobbleGain.value = s.wobble;
    this.lineWidthCss = s.lineWidth;
    u.uLineWidth.value = this.lineWidthCss * this.pixelRatio;
    this.dustOn = s.particles;
    if (s.rings !== this.ringCount) {
      // Rebuild the rings style with the new line count.
      this.ringCount = s.rings;
      const mesh = this.styles.find((st) => st.id === 'rings')!.mesh;
      const old = mesh.geometry;
      mesh.geometry = ringsGeometry(this.ringCount);
      old.dispose();
    }
    const idx = this.styles.findIndex((st) => st.id === s.style);
    if (idx >= 0) this.styleIndex = idx;
  }

  /** 1 = normal, 0 = calm (while moving): music, wobble and particles paused. */
  setActivity(a: number): void {
    this.activity = a;
    this.uniforms.uActivity.value = a;
  }

  /** Drawing-buffer size, needed to extrude lines in pixels. */
  setResolution(width: number, height: number, pixelRatio: number): void {
    this.pixelRatio = pixelRatio;
    this.uniforms.uResolution.value.set(width * pixelRatio, height * pixelRatio);
    this.uniforms.uLineWidth.value = this.lineWidthCss * pixelRatio;
    this.dustMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }

  /** Grabbed surface directions and pulls (one per finger), in object space. */
  setGrab(dirs: readonly Vector3[], pulls: readonly Vector3[]): void {
    for (const s of this.styles) {
      // Into the mesh's own (tilted) space.
      this.inv.copy(s.mesh.quaternion).invert();
      const u = s.material.uniforms;
      for (let i = 0; i < dirs.length; i++) {
        (u.uGrabDir.value as Vector3[])[i].copy(dirs[i]).applyQuaternion(this.inv);
        (u.uGrabPull.value as Vector3[])[i].copy(pulls[i]).applyQuaternion(this.inv);
      }
    }
  }
  private readonly inv = new Quaternion();

  describe(): string {
    return this.styles[this.styleIndex].label;
  }

  dispose(): void {
    for (const s of this.styles) {
      s.mesh.geometry.dispose();
      s.material.dispose();
    }
    this.dust.geometry.dispose();
    this.dustMaterial.dispose();
  }
}
