import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
} from 'three';

/**
 * Lines are drawn as screen-space quads (so they can be thicker than 1px):
 * one instance per segment, with the segment's two unit-sphere endpoints as
 * instance attributes. The base quad's position.x picks the end (0 = start,
 * 1 = end) and position.y the side (-1 / +1); the vertex shader displaces both
 * endpoints and extrudes the quad sideways in pixels.
 *   iStart, iEnd – unit-sphere endpoints (y is the style's own latitude)
 *   iLine        – which line/strand this segment belongs to (0..1)
 */
function segmentsGeometry(starts: number[], ends: number[], lines: number[]): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('iStart', new InstancedBufferAttribute(new Float32Array(starts), 3));
  g.setAttribute('iEnd', new InstancedBufferAttribute(new Float32Array(ends), 3));
  g.setAttribute('iLine', new InstancedBufferAttribute(new Float32Array(lines), 1));
  g.instanceCount = lines.length;
  return g;
}

/** Stacked latitude rings, like a wireframe globe (reference image 2). */
export function ringsGeometry(rings = 38, segments = 300): InstancedBufferGeometry {
  const starts: number[] = [], ends: number[] = [], lines: number[] = [];
  for (let r = 0; r < rings; r++) {
    // Evenly spaced in polar angle, skipping the exact poles.
    const phi = (Math.PI * (r + 0.5)) / rings;
    const y = Math.cos(phi);
    const radius = Math.sin(phi);
    const point = (s: number) => {
      const theta = (s / segments) * Math.PI * 2;
      return [radius * Math.cos(theta), y, radius * Math.sin(theta)];
    };
    for (let s = 0; s < segments; s++) {
      starts.push(...point(s));
      ends.push(...point(s + 1));
      lines.push(r / (rings - 1));
    }
  }
  return segmentsGeometry(starts, ends, lines);
}

/**
 * A few long strands that coil pole-to-pole around the sphere like a ball of
 * yarn (reference images 1 and 3). A small static wobble keeps them organic.
 */
export function spiralGeometry(strands = 3, turns = 7, segments = 2200): InstancedBufferGeometry {
  const starts: number[] = [], ends: number[] = [], lines: number[] = [];
  for (let k = 0; k < strands; k++) {
    const offset = (k / strands) * Math.PI * 2;
    const point = (s: number) => {
      const u = s / segments;
      const theta = u * turns * Math.PI * 2 + offset;
      const phi = 0.06 + (Math.PI - 0.12) * u + 0.09 * Math.sin(theta * 2 + k * 1.3) * Math.sin(Math.PI * u);
      return [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
    };
    for (let s = 0; s < segments; s++) {
      starts.push(...point(s));
      ends.push(...point(s + 1));
      lines.push(strands > 1 ? k / (strands - 1) : 0);
    }
  }
  return segmentsGeometry(starts, ends, lines);
}

/** Soft "dust" scattered inside the shell (reference image 3). */
export function dustGeometry(count = 1800): BufferGeometry {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    // Random direction, radius biased toward the shell.
    const u = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const r = 0.35 + 0.6 * Math.sqrt(Math.random());
    const s = Math.sqrt(1 - u * u);
    pos.set([r * s * Math.cos(a), r * u, r * s * Math.sin(a)], i * 3);
    seed[i] = Math.random();
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new BufferAttribute(seed, 1));
  return g;
}
