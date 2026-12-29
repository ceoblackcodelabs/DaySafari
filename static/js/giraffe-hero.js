/* Walking giraffe hero. Built on github.com/phmuz/procedural-giraffe (MIT).

MIT License

Copyright (c) 2026 phmuz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
window.THREE = THREE;
const G = window.G = {};
/* common.js — shared rig definition, terrain, walking path and helpers.
 * Loaded first (after THREE is on window). Classic script, no imports.
 * Coordinate system (giraffe-local / bind space): metres, +Y up, +Z forward
 * (the giraffe faces +Z), +X is the giraffe's LEFT side. Ground at y = 0.
 */
(function () {
  'use strict';
  const G = window.G;
  const THREE = window.THREE;

  /* ------------------------------------------------------------------ */
  /* Math helpers                                                        */
  /* ------------------------------------------------------------------ */
  const U = (G.util = {});
  U.clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  U.lerp = (a, b, t) => a + (b - a) * t;
  U.smoothstep = (a, b, x) => {
    const d = b - a;
    const t = d !== 0 ? U.clamp((x - a) / d, 0, 1) : (x < a ? 0 : 1);
    return t * t * (3 - 2 * t);
  };
  /** Frame-rate independent exponential smoothing toward target. */
  U.damp = (current, target, lambda, dt) => U.lerp(current, target, 1 - Math.exp(-lambda * dt));
  /** Wrap x into [0, 1). */
  U.fract = (x) => x - Math.floor(x);
  /** Seeded PRNG, returns function () -> [0, 1). */
  U.mulberry32 = function (seed) {
    let a = seed | 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  function hash2(ix, iz) {
    let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  /** 2D value noise in [0, 1]. */
  U.noise2 = function (x, z) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz), b = hash2(ix + 1, iz);
    const c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  };
  /** Fractal value noise in ~[0, 1]. */
  U.fbm2 = function (x, z, octaves) {
    let sum = 0, amp = 0.5, norm = 0;
    for (let i = 0; i < (octaves || 4); i++) {
      sum += amp * U.noise2(x, z);
      norm += amp;
      x = x * 2.03 + 17.1;
      z = z * 2.03 - 9.3;
      amp *= 0.5;
    }
    return sum / norm;
  };

  /* ------------------------------------------------------------------ */
  /* Terrain (single source of truth for ground height)                 */
  /* ------------------------------------------------------------------ */
  /** Ground height in metres at world (x, z). Gentle near the origin
   *  (slopes < ~3%), rising into distant hills beyond ~100 m. */
  G.terrainHeight = function (x, z) {
    let h =
      0.45 * Math.sin(x * 0.041 + 1.3) * Math.cos(z * 0.036 - 0.4) +
      0.22 * Math.sin((x + 0.6 * z) * 0.067 + 2.1) +
      0.07 * Math.sin(x * 0.17 + 0.7) * Math.sin(z * 0.21 + 1.9);
    const r = Math.sqrt(x * x + z * z);
    const t = U.smoothstep(85, 330, r);
    if (t > 0) h += t * t * (3 + 26 * U.fbm2(x * 0.006 + 13.1, z * 0.006 - 7.7, 4));
    return h;
  };
  /** Unit ground normal at (x, z); writes into out (THREE.Vector3) if given. */
  G.terrainNormal = function (x, z, out) {
    const e = 0.25;
    const hx = G.terrainHeight(x + e, z) - G.terrainHeight(x - e, z);
    const hz = G.terrainHeight(x, z + e) - G.terrainHeight(x, z - e);
    out = out || new THREE.Vector3();
    return out.set(-hx, 2 * e, -hz).normalize();
  };

  /* ------------------------------------------------------------------ */
  /* Walking path: a smooth closed loop (~200 m) around the origin.     */
  /* ------------------------------------------------------------------ */
  (function buildPath() {
    const N = 4096;
    const xs = new Float32Array(N + 1), zs = new Float32Array(N + 1), cum = new Float32Array(N + 1);
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      const r = 30 + 7 * Math.sin(2 * t + 0.6) + 3.5 * Math.sin(3 * t - 1.1);
      xs[i] = r * Math.cos(t);
      zs[i] = r * Math.sin(t);
      if (i > 0) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    }
    const length = cum[N];
    // locate(s) sets locI (segment index) and locF (fraction along it); no allocation per call.
    let locI = 0, locF = 0;
    function locate(s) {
      s = ((s % length) + length) % length;
      if (!(s >= 0)) s = 0; // NaN guard
      let lo = 0, hi = N;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= s) lo = mid; else hi = mid;
      }
      locI = lo;
      locF = (s - cum[lo]) / Math.max(1e-6, cum[lo + 1] - cum[lo]);
    }
    const path = {
      /** Total loop length in metres. */
      length: length,
      /** Point at arc length s (wraps). out.y = terrain height. */
      pointAt(s, out) {
        locate(s);
        const i = locI, f = locF;
        out = out || new THREE.Vector3();
        out.x = xs[i] + (xs[i + 1] - xs[i]) * f;
        out.z = zs[i] + (zs[i + 1] - zs[i]) * f;
        out.y = G.terrainHeight(out.x, out.z);
        return out;
      },
      /** Unit horizontal tangent (direction of travel, increasing s). */
      tangentAt(s, out) {
        locate(s);
        const i = locI;
        out = out || new THREE.Vector3();
        out.set(xs[i + 1] - xs[i], 0, zs[i + 1] - zs[i]).normalize();
        return out;
      },
      /** Arc length of the closest path point to (x, z). If hintS is given,
       *  searches only +-15 m around it (fast, use per frame). */
      closestS(x, z, hintS) {
        let best = Infinity, bestI = 0;
        if (hintS === undefined) {
          for (let i = 0; i < N; i += 4) {
            const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
            if (d < best) { best = d; bestI = i; }
          }
        } else {
          locate(hintS);
          const c = locI;
          const span = Math.ceil((15 / length) * N);
          for (let k = -span; k <= span; k++) {
            const i = (((c + k) % N) + N) % N;
            const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
            if (d < best) { best = d; bestI = i; }
          }
        }
        return cum[bestI];
      },
      /** Approximate horizontal distance from (x, z) to the path (for placement). */
      distance(x, z) {
        let best = Infinity;
        for (let i = 0; i < N; i += 8) {
          const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
          if (d < best) best = d;
        }
        return Math.sqrt(best);
      },
    };
    G.path = path;
  })();

  /* ------------------------------------------------------------------ */
  /* Rig definition — bind pose, world coordinates (giraffe at origin,  */
  /* facing +Z). Every bone has IDENTITY rest rotation; only positions. */
  /* A bone sits at a joint; its segment runs to its (first) child.     */
  /* ------------------------------------------------------------------ */
  const CENTER = [
    // name,      parent,  [x, y, z]
    ['root', null, [0, 0, 0]],          // ground-level root under the trunk
    ['hips', 'root', [0, 2.30, -0.70]], // lumbosacral / pelvis
    ['spine', 'hips', [0, 2.42, -0.05]], // mid back (thoracolumbar)
    ['chest', 'spine', [0, 2.55, 0.55]], // cranial thorax, under the withers
    ['neck1', 'chest', [0, 2.72, 0.98]], // neck root (C7)
    ['neck2', 'neck1', [0, 3.10, 1.25]],
    ['neck3', 'neck2', [0, 3.48, 1.52]],
    ['neck4', 'neck3', [0, 3.86, 1.79]],
    ['head', 'neck4', [0, 4.22, 2.05]], // atlanto-occipital joint (back/base of skull)
    ['headTip', 'head', [0, 3.86, 2.60]], // leaf: tip of the nose / upper lip
    ['jaw', 'head', [0, 4.11, 2.10]],    // temporomandibular joint
    ['jawTip', 'jaw', [0, 3.81, 2.50]],  // leaf: front of lower lip
    ['tail1', 'hips', [0, 2.45, -1.12]], // tail root, top-rear of rump
    ['tail2', 'tail1', [0, 2.16, -1.21]],
    ['tail3', 'tail2', [0, 1.86, -1.26]],
    ['tail4', 'tail3', [0, 1.56, -1.28]],
    ['tail5', 'tail4', [0, 1.27, -1.29]], // end of tail vertebrae, tuft begins
    ['tailTip', 'tail5', [0, 0.95, -1.29]], // leaf: end of the black tuft
  ];
  // Left side (x > 0). Right side is generated by mirroring x. Parent names
  // without a suffix that are not CENTER bones get the same side suffix.
  const SIDE = [
    // front leg
    ['scapula', 'chest', [0.21, 2.86, 0.46]],      // dorsal tip of shoulder blade
    ['humerus', 'scapula', [0.30, 2.16, 0.88]],    // shoulder joint (point of shoulder)
    ['radius', 'humerus', [0.30, 1.72, 0.66]],     // elbow (at bottom of chest)
    ['metacarpus', 'radius', [0.29, 0.98, 0.70]],  // carpus ("front knee")
    ['pastern', 'metacarpus', [0.29, 0.27, 0.71]], // fetlock
    ['hoof', 'pastern', [0.29, 0.09, 0.81]],       // coffin joint (top of hoof)
    ['toe', 'hoof', [0.29, 0.0, 0.94]],            // leaf: hoof toe tip on ground
    // hind leg
    ['femur', 'hips', [0.27, 2.18, -0.82]],        // hip joint
    ['tibia', 'femur', [0.32, 1.62, -0.55]],       // stifle (knee)
    ['metatarsus', 'tibia', [0.27, 1.02, -0.98]],  // hock (tarsus), apex points back
    ['hpastern', 'metatarsus', [0.27, 0.27, -0.93]], // hind fetlock
    ['hhoof', 'hpastern', [0.27, 0.09, -0.83]],    // hind coffin joint
    ['htoe', 'hhoof', [0.27, 0.0, -0.70]],         // leaf: hind toe tip on ground
    // ear
    ['ear', 'head', [0.085, 4.25, 2.15]],          // ear base
    ['earTip', 'ear', [0.26, 4.29, 2.09]],         // leaf: ear tip (ears point sideways)
  ];

  const centerNames = new Set(CENTER.map((b) => b[0]));
  const BONES = CENTER.map((b) => ({ name: b[0], parent: b[1], pos: b[2] }));
  for (const [side, sx] of [['_L', 1], ['_R', -1]]) {
    for (const [name, parent, p] of SIDE) {
      BONES.push({
        name: name + side,
        parent: centerNames.has(parent) ? parent : parent + side,
        pos: [p[0] * sx, p[1], p[2]],
      });
    }
  }
  /** Ordered bone table: [{name, parent, pos:[x,y,z] (world bind position)}]. */
  G.BONES = BONES;

  /** Surface landmarks (world bind space) to help shape the skin. Not bones. */
  G.LANDMARKS = {
    withersTop: [0, 2.97, 0.60],
    rumpTop: [0, 2.62, -0.80],
    tailRootTop: [0, 2.50, -1.12],
    chestBottom: [0, 1.74, 0.60],   // girth / sternum, lowest point of chest
    bellyBottom: [0, 1.80, 0.00],
    flankBottom: [0, 1.92, -0.45],  // belly line rises toward the stifle fold
    chestFront: [0, 2.20, 1.02],    // prosternum / brisket front
    eye_L: [0.115, 4.15, 2.27], eye_R: [-0.115, 4.15, 2.27],
    ossiconeBase_L: [0.065, 4.28, 2.21], ossiconeTip_L: [0.075, 4.46, 2.20],
    ossiconeBase_R: [-0.065, 4.28, 2.21], ossiconeTip_R: [-0.075, 4.46, 2.20],
    poll: [0, 4.33, 2.13],          // top-back of the skull, between the ears
    nostril_L: [0.035, 3.90, 2.58], nostril_R: [-0.035, 3.90, 2.58],
    chin: [0, 3.78, 2.47],
    // head local frame: origin = head bone, f = toward nose, u = skull "up"
    headForward: [0, -0.548, 0.837],
    headUp: [0, 0.837, 0.548],
  };

  /** Key overall dimensions (metres). */
  G.DIM = { height: 4.46, withers: 2.97, hipHeight: 2.62, hoofSpacingZ: 1.64 };

  /**
   * Build the bone hierarchy. Returns
   * { root, bones: {name: THREE.Bone}, list: [THREE.Bone] (G.BONES order),
   *   skeleton: THREE.Skeleton, index: {name: i},
   *   restWorld: {name: Vector3}, restLocal: {name: Vector3} }.
   * Bones have identity rotation in rest pose. The skeleton's bone inverses
   * are computed here with the root at the origin, so the root must be added
   * to a container that is at the origin when meshes are bound
   * (mesh.bind(rig.skeleton, new THREE.Matrix4())).
   */
  G.buildRig = function () {
    const bones = {}, list = [], restWorld = {}, restLocal = {}, index = {};
    BONES.forEach((def, i) => {
      const b = new THREE.Bone();
      b.name = def.name;
      const w = new THREE.Vector3().fromArray(def.pos);
      restWorld[def.name] = w.clone();
      if (def.parent) {
        b.position.copy(w).sub(restWorld[def.parent]);
        bones[def.parent].add(b);
      } else {
        b.position.copy(w);
      }
      restLocal[def.name] = b.position.clone();
      bones[def.name] = b;
      index[def.name] = i;
      list.push(b);
    });
    bones.root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(list);
    return { root: bones.root, bones, list, skeleton, index, restWorld, restLocal };
  };

  /** Reset every bone of a rig to its rest pose (identity rotation, rest position, unit scale). */
  G.resetRig = function (rig) {
    for (const b of rig.list) {
      b.position.copy(rig.restLocal[b.name]);
      b.quaternion.identity();
      b.scale.set(1, 1, 1);
    }
  };
})();

;
/* coat.js — procedural reticulated-giraffe coat material.
 *
 * G.createCoatMaterial(opts?) -> THREE.MeshPhysicalMaterial patched via onBeforeCompile.
 * G.COAT_COLORS -> { base, patch, patchDark, mane, hoof, tuft, nose, eye } (THREE.Color, linear).
 *
 * The pattern is evaluated per fragment from the BIND-POSE object-space position (the raw
 * `position` attribute, before skinning/morphing), so it sticks to the skin while it deforms.
 * Per-vertex attribute `coat` (vec3, or vec4): x = cell size (typical patch diameter, metres),
 * y = plainness 0..1 (1 = plain cream), z = tint -1..1 (-1 darker/redder, +1 paler; a dark tint
 * also dims the cream), optional w = line tone 0..1 (1 = cream lines, the default when the
 * attribute only has 3 components; 0 = light-tan lines, i.e. a low-contrast tan-brown coat as on
 * the face; plain areas take the same tone, e.g. a cream-tan muzzle; below ~0.6 the line network
 * also varies in width and fades in places, so a low-contrast face does not read as an even net).
 * A missing `coat` attribute reads as (0,0,0) and falls back to cell size 0.2.
 * Tint below -1 (down to -2) blends to bare dark skin (no fur, a little moist), e.g. the eyelid
 * margin; the body never produces it elsewhere.
 *
 * Pattern = domain-warped 3D Voronoi, lines from the (F2 - F1) border distance.
 * Varying cell size without seams: two nested lattice levels (spacing Gc and Gf = Gc/2).
 * Every coarse point also belongs to the fine level, and the fine level's extra points fade
 * in one by one (additively weighted distance) as the target spacing shrinks, while the
 * inherited coarse points glide to their fine-level positions. At the octave switch both
 * descriptions give the same point set, so the cell structure is continuous everywhere on
 * the surface for any smoothly varying cell size. Every site lives in its own fine-lattice
 * cell, so the fine pass only needs a 3x3x3 window; coarse ownership of fine cells is
 * passed from the coarse pass as a 3-bit-per-cell mask.
 *
 * Fur: anisotropic value noise aligned with an approximate hair-flow field (bind space)
 * perturbs the shading normal (screen-space surface-gradient method using the analytic
 * bind-space gradient, so it works on skinned meshes), roughens the cream/patch edge, and
 * tints the sheen lobe. Everything that would alias is faded by the pixel footprint, and
 * sub-pixel cells fade to the area-weighted mean colour of the pattern.
 * All hashes are float-only (fast on every GPU).
 *
 * G.coatSampler(material) -> sample(p, n, coat, footprint?) is a CPU port of the pattern (same
 * uniforms, hashes, warp, nested Voronoi and line logic; fur fuzz omitted) returning
 * { line: cream-line coverage 0..1, e: border distance (m), cell: per-patch randoms [4] }, so
 * hair that grows out of the skin (the mane) can carry the pattern. Keep it in sync with the GLSL.
 */
(function () {
  'use strict';
  const G = window.G;
  const THREE = window.THREE;

  // Colours are authored in sRGB; THREE.Color(hex) converts them to the linear working space.
  const C = (hex) => new THREE.Color(hex);
  G.COAT_COLORS = {
    base: C(0xe9d8b5),      // warm cream lines and plain areas
    patch: C(0x8e4c2a),     // liver-chestnut patch (light end)
    patchDark: C(0x683520), // liver patch (dark end)
    mane: C(0x7a4224),      // chestnut mane hair (tips darker)
    hoof: C(0x675b4d),      // dark grey-brown horn (linear albedo ~0.11; the hooves add dust)
    tuft: C(0x17120e),
    nose: C(0x3e3129),      // dark brown-grey (lip crease, nostril shading)
    eye: C(0x24160d),       // very dark brown iris
  };
  // Extra internal shades.
  const BASE_WARM = C(0xdbc39a);  // cream next to the patches (hair tips mix)
  const PATCH_DEEP = C(0x4e2716); // darkest patch centres
  const SKIN_BARE = C(0x211812);  // bare skin (eyelid margin)

  /* ---------------------------------------------------------------- */
  /* GLSL                                                              */
  /* ---------------------------------------------------------------- */
  const VERT_PARS = /* glsl */ `
attribute vec4 coat; // a 3-component buffer reads w = 1 (default line tone)
varying vec3 vCoatPos;
varying vec4 vCoatData;
varying vec3 vCoatNrm;
`;
  const VERT_MAIN = /* glsl */ `
	vCoatPos = position;   // bind-pose object space (before morph / skinning)
	vCoatData = coat;
	vCoatNrm = normal;
`;

  const FRAG_PARS = /* glsl */ `
uniform vec3 uCoatOffset;    // seed-dependent domain offset (m)
uniform float uCoatG0;       // coarsest lattice spacing (m)
uniform float uCoatSpacing;  // lattice spacing / patch diameter
uniform float uCoatLine;     // line half-width / patch diameter
uniform float uCoatWarp;     // domain-warp strength
uniform float uCoatNormalK;  // Voronoi metric stretch along the surface normal
uniform float uCoatFur;      // fur normal strength
uniform float uCoatEdge;     // ragged hair edge amplitude (m)
uniform float uCoatLod;      // debug: 1 forces the far (averaged) colour
uniform float uCoatWin4;     // debug: 1 uses a 4x4x4 fine window (reference)
uniform float uCoatDebug;    // 0 off, 1 cell colours, 2 border field, 3 normal, 4 albedo
uniform vec3 uCoatBase;
uniform vec3 uCoatBaseWarm;
uniform vec3 uCoatPatchA;
uniform vec3 uCoatPatchB;
uniform vec3 uCoatPatchC;
uniform vec3 uCoatSkin;      // bare skin (tint < -1), e.g. the eyelid margin
varying vec3 vCoatPos;
varying vec4 vCoatData;
varying vec3 vCoatNrm;

// --- float hashes ("hash without sine", D. Hoskins); inputs are integer lattice coordinates
vec4 coatHash4(vec3 c, float salt) {
	vec4 p4 = fract(vec4(c, salt) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
	p4 += dot(p4, p4.wzxy + 33.33);
	return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}
// cheap scalar hash (activation rank of a fine site, tested before the full hash)
float coatHash1(vec3 c, float salt) {
	vec3 p = fract(c * 0.1031 + salt * 0.1379);
	p += dot(p, p.zyx + 31.32);
	return fract((p.x + p.y) * p.z);
}
vec3 coatHash3(vec3 p3) {
	p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
	p3 += dot(p3, p3.yxz + 33.33);
	return fract((p3.xxy + p3.yxx) * p3.zyx);
}
// vec3 value noise in [-1,1]; salt shifts the lattice (integer)
vec3 coatNoise3(vec3 x, float salt) {
	vec3 i = floor(x);
	vec3 f = x - i;
	vec3 u = f * f * (3.0 - 2.0 * f);
	i += salt * vec3(71.0, 113.0, 37.0);
	vec3 n000 = coatHash3(i);
	vec3 n100 = coatHash3(i + vec3(1.0, 0.0, 0.0));
	vec3 n010 = coatHash3(i + vec3(0.0, 1.0, 0.0));
	vec3 n110 = coatHash3(i + vec3(1.0, 1.0, 0.0));
	vec3 n001 = coatHash3(i + vec3(0.0, 0.0, 1.0));
	vec3 n101 = coatHash3(i + vec3(1.0, 0.0, 1.0));
	vec3 n011 = coatHash3(i + vec3(0.0, 1.0, 1.0));
	vec3 n111 = coatHash3(i + vec3(1.0, 1.0, 1.0));
	vec3 r = mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
	             mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
	return r * 2.0 - 1.0;
}
// coordinates scaled by kAlong along unit direction F and by kAcross perpendicular to it
vec3 coatAniso(vec3 p, vec3 F, float kAcross, float kAlong) {
	return p * kAcross + (kAlong - kAcross) * dot(p, F) * F;
}

// --- hair flow (giraffe bind space: +Y up, +Z forward) ---
const vec3 COAT_FLOW_TRUNK = vec3(0.0, -0.3801, -0.9249); // backward, slightly down
const vec3 COAT_FLOW_DOWN = vec3(0.0, -1.0, 0.0);
float coatLegWeight(vec3 p) {
	float legs = 1.0 - smoothstep(1.62, 1.92, p.y);                                 // below the belly
	float tail = (1.0 - smoothstep(-1.18, -1.08, p.z)) * (1.0 - smoothstep(2.35, 2.50, p.y)); // tail
	return clamp(legs + tail, 0.0, 1.0);
}
vec3 coatFlow(vec3 p, float wLeg) {
	float head = smoothstep(1.98, 2.12, p.z) * smoothstep(3.55, 3.75, p.y);
	vec3 f = mix(COAT_FLOW_TRUNK, vec3(0.0, 0.548, -0.837), head); // face: muzzle -> poll
	return mix(f, COAT_FLOW_DOWN, wLeg);
}

// keep the 4 smallest distances (with activation and site position); F1 also records its id
#define COAT_INSERT(d, ac, P, ID, SUB, FINE) \\
	if (d < D.w) { \\
		if (d < D.z) { \\
			D.w = D.z; A.w = A.z; Q4 = Q3; \\
			if (d < D.y) { \\
				D.z = D.y; A.z = A.y; Q3 = Q2; \\
				if (d < D.x) { \\
					D.y = D.x; A.y = A.x; Q2 = Q1; \\
					D.x = d; A.x = ac; Q1 = P; id1 = ID; sub1 = SUB; fine1 = FINE; \\
				} else { D.y = d; A.y = ac; Q2 = P; } \\
			} else { D.z = d; A.z = ac; Q3 = P; } \\
		} else { D.w = d; A.w = ac; Q4 = P; } \\
	}

// --- nested two-level weighted Voronoi (see file header) ---
// x: warped position (m), n: unit surface normal, S: target lattice spacing (m).
// Returns (F1, F2, F3) weighted distances; act = activation (0..1) of those three points;
// opp = cosine of the angle between the directions F1->F2 and F1->F3 in the tangent plane
// (-1: the two borders are on opposite sides); gradE = |tangential gradient of (F2 - F1) / 2|.
// uCoatNormalK > 1 would stretch distances along n (metric anisotropy); measured: K = 1
// (isotropic) gives the cleanest pattern on curved skin, since the normal varies over it.
vec3 coatVoronoi(vec3 x, vec3 n, float S, out vec4 cellRnd, out vec3 act, out float opp, out float gradE) {
	vec3 nk = n * (uCoatNormalK - 1.0);
	float L = max(log2(uCoatG0 / S), 0.0);
	float nf = floor(L);
	float a = (exp2(3.0 * (L - nf)) - 1.0) / 7.0; // fraction of fine-only points switched on
	if (a < 0.002) a = 0.0;
	float sC = nf + 1.0;      // jitter salt of the coarse level (fine level = next level's coarse)
	float sF = nf + 2.0;
	float kC = nf + 41.0;     // colour salts
	float Gc = uCoatG0 * exp2(-nf);
	float Gf = 0.5 * Gc;
	float R = 1.5 * Gc;       // extra distance of a fully inactive point

	vec4 D = vec4(1e9), A = vec4(1.0);
	vec3 Q1 = vec3(0.0), Q2 = vec3(0.0), Q3 = vec3(0.0), Q4 = vec3(0.0);
	vec3 id1 = vec3(0.0), sub1 = vec3(0.0);
	bool fine1 = false;

	vec3 cf = floor(x / Gf);
	vec3 c0 = floor(0.5 * cf); // coarse cell (exactly consistent with cf)
	// coarse pass: all points; each glides (by a) to the fine-level point of its sub-cube.
	// own0..3: owned sub-cube code (4 bits per coarse cell, cell k = x + 3y + 9z of the window).
	// (nested loops + bit ops only: integer div/mod is very slow on GPUs)
	uint own0 = 0u, own1 = 0u, own2 = 0u, own3 = 0u;
	int k = 0;
	for (int iz = -1; iz <= 1; iz++)
	for (int iy = -1; iy <= 1; iy++)
	for (int ix = -1; ix <= 1; ix++) {
		vec3 Cc = c0 + vec3(float(ix), float(iy), float(iz));
		vec3 j = 0.08 + 0.84 * coatHash4(Cc, sC).xyz;
		vec3 sb = floor(2.0 * j);
		uint code = uint(sb.x + 2.0 * sb.y + 4.0 * sb.z) << uint((k & 7) << 2);
		int wi = k >> 3;
		if (wi == 0) own0 |= code; else if (wi == 1) own1 |= code; else if (wi == 2) own2 |= code; else own3 |= code;
		k++;
		vec3 P = (Cc + j) * Gc;
		vec3 sub = 2.0 * Cc + sb;
		if (a > 0.0) P = mix(P, (sub + 0.08 + 0.84 * coatHash4(sub, sF).xyz) * Gf, a);
		vec3 v = x - P;
		float d = length(v + nk * dot(v, n));
		COAT_INSERT(d, 1.0, P, Cc, sub, false)
	}
	// fine pass: points not inherited from the coarse level, faded in by rank
	if (a > 0.0) {
		const float band = 0.04;
		bool win4 = uCoatWin4 > 0.5;
		vec3 org = win4 ? cf - 1.0 - vec3(lessThan(x / Gf - cf, vec3(0.5))) : cf - 1.0;
		int nw = win4 ? 4 : 3;
		for (int iz = 0; iz < 4; iz++) { if (iz >= nw) break;
		for (int iy = 0; iy < 4; iy++) { if (iy >= nw) break;
		for (int ix = 0; ix < 4; ix++) { if (ix >= nw) break;
			vec3 c = org + vec3(float(ix), float(iy), float(iz));
			float r = band + coatHash1(c, sF) * (1.0 - 2.0 * band); // activation rank (cheap test first)
			float ac = smoothstep(r - band, r + band, a);
			if (ac <= 0.0) continue;
			vec3 Cp = floor(0.5 * c);
			vec3 rel = Cp - c0 + 1.0; // 0..2: index of the parent in the coarse window
			int kk = int(rel.x + 3.0 * rel.y + 9.0 * rel.z);
			int wi = kk >> 3;
			uint w = wi == 0 ? own0 : (wi == 1 ? own1 : (wi == 2 ? own2 : own3));
			vec3 lc = c - 2.0 * Cp;
			if (((w >> uint((kk & 7) << 2)) & 7u) == uint(lc.x + 2.0 * lc.y + 4.0 * lc.z)) continue; // coarse-owned
			float pen = (1.0 - ac) * (1.0 - ac) * R;
			vec3 P = (c + 0.08 + 0.84 * coatHash4(c, sF).xyz) * Gf;
			vec3 v = x - P;
			float d = length(v + nk * dot(v, n)) + pen;
			COAT_INSERT(d, ac, P, c, c, true)
		}}}
	}
	// per-cell randoms, continuous across the octave switch
	if (fine1) {
		cellRnd = coatHash4(id1, kC + 1.0);
	} else {
		cellRnd = coatHash4(id1, kC);
		if (a > 0.0) cellRnd = mix(cellRnd, coatHash4(sub1, kC + 1.0), a);
	}
	vec3 t2 = Q2 - Q1, t3 = Q3 - Q1, t4 = Q4 - Q1;
	t2 -= n * dot(t2, n);
	t3 -= n * dot(t3, n);
	t4 -= n * dot(t4, n);
	float o3 = dot(t2, t3) * inversesqrt(max(dot(t2, t2) * dot(t3, t3), 1e-12));
	float o4 = dot(t2, t4) * inversesqrt(max(dot(t2, t2) * dot(t4, t4), 1e-12));
	// blend symmetrically where F3 and F4 swap so F3-based outputs stay continuous
	float w34 = 0.5 - 0.5 * smoothstep(0.0, 0.12 * S, D.w - D.z);
	opp = mix(o3, o4, w34);
	act = vec3(A.x, A.y, mix(A.z, A.w, w34));
	// grad of the metric distance |M v| is M^2 v / |M v|; its tangential part is v_t / d
	vec3 v1 = x - Q1, v2 = x - Q2;
	v1 -= n * dot(v1, n);
	v2 -= n * dot(v2, n);
	gradE = 0.5 * length(v2 / max(D.y, 1e-6) - v1 / max(D.x, 1e-6));
	return D.xyz;
}
`;

  // Runs right after <color_fragment>: computes albedo, roughness offset, fur gradient.
  const FRAG_PATTERN = /* glsl */ `
	// ===== giraffe coat =====
	vec3 cP0 = vCoatPos;               // anatomical bind position
	vec3 cP = vCoatPos + uCoatOffset;  // pattern domain (seeded)
	// derivatives first (uniform control flow)
	vec3 cDx = dFdx(cP0), cDy = dFdy(cP0);
	vec3 cVx = dFdx(-vViewPosition), cVy = dFdy(-vViewPosition);
	float cFw = max(max(length(cDx), length(cDy)), 1e-6); // pixel footprint on the skin (m)

	float cS = vCoatData.x > 0.001 ? clamp(vCoatData.x, 0.03, 1.0) : 0.2;
	float cPlain = clamp(vCoatData.y, 0.0, 1.0);
	float cTint = clamp(vCoatData.z, -1.0, 1.0);
	float cTone = clamp(vCoatData.w, 0.0, 1.0);
	float cBare = clamp(-vCoatData.z - 1.0, 0.0, 1.0); // bare dark skin (eyelid margin)

	// --- fur: anisotropic noise along the hair flow ---
	vec3 cN = vCoatNrm * inversesqrt(max(dot(vCoatNrm, vCoatNrm), 1e-12)); // (never NaN)
	float cLeg = coatLegWeight(cP0);
	vec3 cF = coatFlow(cP0, cLeg);
	cF -= cN * dot(cF, cN);
	cF = dot(cF, cF) > 1e-6 ? normalize(cF) : normalize(cross(cN, vec3(0.267, 0.802, 0.535)));
	vec3 cB = cross(cN, cF); // across the hair
	// two octaves: hair clumps (~5 mm across, ~2 cm long) and hair grain (~1.8 mm / 8 mm), cycles per m
	const float cKA1 = 190.0, cKL1 = 48.0, cKA2 = 560.0, cKL2 = 125.0;
	float cVisF1 = 1.0 - smoothstep(0.16, 0.40, cFw * cKA1);
	float cVisF2 = 1.0 - smoothstep(0.16, 0.40, cFw * cKA2);
	vec3 cFn1 = vec3(0.0), cFn2 = vec3(0.0);
	if (cVisF1 > 0.0) {
		if (cLeg < 0.999) {
			float w = 1.0 - cLeg;
			cFn1 += w * coatNoise3(coatAniso(cP, COAT_FLOW_TRUNK, cKA1, cKL1), 1.0);
			if (cVisF2 > 0.0) cFn2 += w * coatNoise3(coatAniso(cP, COAT_FLOW_TRUNK, cKA2, cKL2), 2.0);
		}
		if (cLeg > 0.001) {
			cFn1 += cLeg * coatNoise3(coatAniso(cP, COAT_FLOW_DOWN, cKA1, cKL1), 3.0);
			if (cVisF2 > 0.0) cFn2 += cLeg * coatNoise3(coatAniso(cP, COAT_FLOW_DOWN, cKA2, cKL2), 4.0);
		}
		// The noise is stretched along a fixed flow axis. Where that axis points into the skin (muzzle
		// front, ear faces, chest front) the stretch is lost and the lattice reads as square blocks:
		// fade the grain there, and a little on plain pale skin (short velvety hair: muzzle, lips).
		vec3 cAx = normalize(mix(COAT_FLOW_TRUNK, COAT_FLOW_DOWN, cLeg));
		float cTan = length(cAx - cN * dot(cAx, cN));    // sin(angle between flow axis and normal)
		float cGrain = smoothstep(0.3, 0.8, cTan) * (1.0 - 0.65 * smoothstep(0.6, 0.95, cPlain));
		cFn1 *= cVisF1 * cGrain;
		cFn2 *= cVisF2 * cGrain;
	}
	// bind-space surface gradient of the fur height field (mostly across the hair)
	vec3 cGrad = uCoatFur * (1.0 - cBare) * (cB * (0.20 * cFn1.x + 0.26 * cFn2.x) + cF * (0.05 * cFn1.y + 0.07 * cFn2.y));

	// --- domain warp (octaves faded by footprint) ---
	float cVisW2 = 1.0 - smoothstep(0.15, 0.40, cFw * 9.7);
	float cVisW3 = 1.0 - smoothstep(0.15, 0.40, cFw * 29.0);
	vec3 cW1 = coatNoise3(cP * 3.1, 5.0);
	vec3 cW2 = cVisW2 > 0.0 ? cVisW2 * coatNoise3(cP * 9.7, 6.0) : vec3(0.0);
	vec3 cW3 = cVisW3 > 0.0 ? cVisW3 * coatNoise3(cP * 29.0, 7.0) : vec3(0.0);
	vec3 cX = cP + uCoatWarp * cS * (0.30 * cW1 + 0.12 * cW2 + 0.045 * cW3);
	// small cells (face, lower legs): extra fine warp so the small patches are irregular, not polygons
	float cSmall = 1.0 - smoothstep(0.05, 0.11, cS);
	cX += uCoatWarp * cS * cSmall * (0.10 * cW2 + 0.16 * cW3);

	// --- colours ---
	// low line tone (face, back of the ears): the buff lines are not an even net; along the network
	// they vary in width and in places fade almost into the patches (merging blotches)
	float cLow = (1.0 - smoothstep(0.2, 0.65, cTone)) * (1.0 - smoothstep(0.3, 0.6, cPlain));
	float cBrk = cLow * smoothstep(-0.1, 0.25, 0.7 * cW2.y + 0.3 * cW3.x);
	// line (cream) half-width, varying along the network; plainness shrinks patches to spots
	float cHW = uCoatLine * cS * (0.85 + (0.30 + 0.45 * cLow) * cW2.x) * mix(0.8, 1.0, cTone) + cPlain * cPlain * 0.42 * cS;
	vec3 cLine = mix(uCoatBase, uCoatBaseWarm, clamp(0.30 + 0.45 * cW1.x, 0.0, 1.0));
	// line tone: low tone turns the cream into a light tan (low-contrast tan-brown face, cream-tan muzzle)
	cLine = mix(mix(uCoatPatchA, cLine, 0.42), cLine, cTone);
	// a dark tint also dims the cream a little (dorsal line, ear tips, ossicone tips, eye ring)
	vec3 cDim = cTint < 0.0 ? mix(vec3(1.0), vec3(0.66, 0.57, 0.50), -cTint) * (1.0 - 0.5 * smoothstep(0.5, 1.0, -cTint)) : vec3(1.0);
	cLine *= cDim;
	// warm cream toward the patch edges: dimmed the same way, and gone under a strong dark tint
	// (otherwise a plain, dark-tinted area such as the eyelids shows pale cracks along the cells)
	float cWarmK = 0.55 * (1.0 - smoothstep(0.4, 0.8, -cTint));
	vec3 cTintDark = vec3(0.74, 0.58, 0.52);
	// measured mean of the detailed patch colour (jitter, centres, mottling included)
	vec3 cPatchMean = mix(mix(uCoatPatchA, uCoatPatchB, 0.5), uCoatPatchC, 0.15);
	float cFade = smoothstep(0.55, 1.0, cPlain);  // patches fade into the base
	vec3 cFaded = cLine * vec3(0.92, 0.86, 0.78);

	float cPatVis = smoothstep(1.8, 5.0, cS / cFw) * (1.0 - step(0.5, uCoatLod)); // cells resolvable (px)
	vec3 cAlbedo;
	float cLineCov;
	vec3 cDebug = vec3(0.0);
	{
		// far: area-weighted mean of the pattern; line area fraction fitted to measurements
		float cov = 1.0 - 0.86 * (1.0 - exp(-cHW / (0.105 * cS))) * (1.0 - 0.3 * cLow);
		vec3 pm = cPatchMean;
		pm = cTint < 0.0 ? mix(pm, pm * cTintDark, -cTint) : mix(pm, mix(pm, uCoatBase, 0.45), cTint);
		pm = mix(pm, cFaded, cFade);
		cLineCov = 1.0 - cov;
		cAlbedo = mix(cLine, pm, cov);
	}
	if (cPatVis > 0.0) {
		vec4 cr;
		float opp;
		vec3 act;
		float gradE;
		float cSp = cS * uCoatSpacing;
		vec3 f123 = coatVoronoi(cX, cN, cSp, cr, act, opp, gradE);
		float e = 0.5 * (f123.y - f123.x);                     // ~ distance to the cell border (m)
		float e3 = 0.5 * (f123.z - f123.x);                    // ... to the border with the 3rd point
		// ragged hair edge (combed along the flow); scaled down with small cells (face) so the thin
		// lines between small patches do not break up into speckles
		float fuzz = uCoatEdge * clamp(cS / 0.16, 0.3, 1.0) * (0.65 * cFn1.z + 0.35 * cFn2.z);
		float softFur = 0.0011 + 0.012 * cS * cPlain * cPlain;  // fading spots get softer
		float soft = sqrt(softFur * softFur + 0.49 * cFw * cFw); // fur softness + pixel filter
		// Line half-width is one-sided: inside a cell that is locally narrow (borders with F2 and
		// F3 facing each other: sliver or tiny / newly grown cell) the line is capped so a dark core
		// survives; the neighbour keeps its full width. Gives dark islands in a cream halo instead
		// of cream blobs, and never hairline cracks.
		float wIn = mix(cHW, min(cHW, 0.3 * (e + e3)), 1.0 - smoothstep(-0.5, 0.3, opp));
		// A border with a cell that is still growing in (fine level) starts as a faint hairline
		// crack and widens to a full cream line as the cell matures, like real patches that split.
		// (with wide plainness lines there is nothing to subdivide: plain borders only)
		float opMin = smoothstep(0.1, 0.35, cPlain);
		float m2 = max(opMin, smoothstep(0.1, 0.9, min(act.x, act.y)));
		float m3 = max(opMin, smoothstep(0.1, 0.9, min(act.x, act.z)));
		// fuzz and softness are lengths on the skin: convert to border-field units via |grad e|
		float gE = max(gradE, 0.2);
		float fz = fuzz * gE, sf = soft * gE;
		float w2 = wIn * m2, w3 = wIn * m3;
		float sh2 = 1.0 - smoothstep(w2 - sf, w2 + sf, e + fz);
		float sh3 = 1.0 - smoothstep(w3 - sf, w3 + sf, e3 + fz);
		float lineCov = max(sh2 * min(1.0, 3.0 * m2), sh3 * min(1.0, 3.0 * m3)) * (1.0 - 0.72 * cBrk);
		// patch colour: per-cell hue/value jitter, darker centre, mottling
		vec3 pc = mix(uCoatPatchA, uCoatPatchB, cr.x);
		pc *= 0.84 + 0.32 * cr.y;
		pc *= vec3(1.0 + 0.12 * (cr.z - 0.5), 1.0, 1.0 - 0.16 * (cr.z - 0.5));
		float centre = smoothstep(0.0, 0.30 * cS, e - wIn);
		pc = mix(pc, uCoatPatchC, centre * (0.15 + 0.60 * cr.w));
		pc *= 1.0 + 0.20 * (0.6 * cW2.z + 0.4 * cW3.z) + 0.10 * cW1.y;
		pc = cTint < 0.0 ? mix(pc, pc * cTintDark, -cTint) : mix(pc, mix(pc, uCoatBase, 0.45), cTint);
		pc = mix(pc, cFaded, cFade);
		// cream gets warmer towards the patch edge
		vec3 lc = mix(cLine, uCoatBaseWarm * 0.96 * cDim, cWarmK * smoothstep(0.2 * cHW, cHW, e));
		vec3 detailed = mix(pc, lc, lineCov);

		cAlbedo = mix(cAlbedo, detailed, cPatVis);
		cLineCov = mix(cLineCov, lineCov, cPatVis);
		if (uCoatDebug > 0.5) cDebug = uCoatDebug < 1.5 ? cr.xyz : vec3(e / cS * 4.0, lineCov, 0.0);
	}
	cAlbedo *= 1.0 + 0.05 * cFn1.z + 0.05 * cFn2.y; // hair brightness variation
	// dust: the pale lower legs get greyer / duskier toward the hooves (bind height)
	float cDust = 1.0 - smoothstep(0.10, 0.62, cP0.y);
	cAlbedo *= mix(vec3(1.0), vec3(0.80, 0.765, 0.72), cDust * (0.85 + 0.3 * cW2.y));
	cAlbedo = mix(cAlbedo, uCoatSkin, cBare);
	diffuseColor.rgb *= cAlbedo;
	float cRoughOfs = mix(-0.05, 0.04, cLineCov) + 0.05 * (1.0 - cVisF1) - 0.3 * cBare; // patches a bit glossier; unresolved fur rougher; bare skin moist
`;

  const FRAG_ROUGH = /* glsl */ `
	roughnessFactor = clamp(roughnessFactor + cRoughOfs, 0.05, 1.0);
`;

  // Runs after <normal_fragment_maps>: surface-gradient bump (Mikkelsen 2010) with the
  // per-pixel height derivatives taken from the analytic bind-space gradient (chain rule).
  const FRAG_NORMAL = /* glsl */ `
	{
		float dHx = dot(cGrad, cDx);
		float dHy = dot(cGrad, cDy);
		vec3 R1 = cross(cVy, normal);
		vec3 R2 = cross(normal, cVx);
		float fDet = dot(cVx, R1) * faceDirection;
		if (abs(fDet) > 1e-14) {
			vec3 vGrad = sign(fDet) * (dHx * R1 + dHy * R2);
			normal = normalize(abs(fDet) * normal - vGrad);
		}
	}
`;

  const FRAG_SHEEN = /* glsl */ `
	#ifdef USE_SHEEN
		material.sheenColor = sheenColor * clamp(sqrt(cAlbedo) * 1.15, 0.0, 1.0);
	#endif
`;

  const FRAG_DEBUG = /* glsl */ `
	if (uCoatDebug > 0.5) gl_FragColor = vec4(uCoatDebug > 3.5 ? cAlbedo : uCoatDebug > 2.5 ? normal * 0.5 + 0.5 : cDebug, 1.0);
`;

  function inject(src, anchor, code, before) {
    if (src.indexOf(anchor) < 0) throw new Error('coat.js: shader anchor not found: ' + anchor);
    return src.replace(anchor, before ? code + '\n' + anchor : anchor + '\n' + code);
  }

  /**
   * Create the coat material.
   * @param {object} [opts] { seed (int, default 1) }
   */
  G.createCoatMaterial = function (opts) {
    opts = opts || {};
    const seed = Math.abs(Math.floor(opts.seed === undefined ? 1 : opts.seed)) || 0;
    const rnd = G.util.mulberry32(seed * 7919 + 13);
    const col = G.COAT_COLORS;
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.8,
      metalness: 0.0,
      sheen: 0.6,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0xffe6c4),
      specularIntensity: 0.25,
      ior: 1.5,
    });
    mat.name = 'giraffeCoat';
    const uniforms = {
      // seed -> domain offset (m); kept moderate so float hashes stay precise
      uCoatOffset: { value: new THREE.Vector3(rnd() * 37 - 18, rnd() * 37 - 18, rnd() * 37 - 18) },
      // coarsest lattice spacing = 8 x 0.235 x spacing (+0.05%): the body's torso cell size (0.235)
      // sits just past an octave boundary, where no fine pass is needed (cheapest).
      uCoatG0: { value: 1.6176 },
      uCoatSpacing: { value: 0.86 }, // calibrated: measured mean patch diameter ~= cell size
      uCoatLine: { value: 0.038 },
      uCoatWarp: { value: 1.0 },
      uCoatNormalK: { value: 1.0 }, // isotropic: any stretch along the (varying) normal creates islands
      uCoatFur: { value: 1.0 },
      uCoatEdge: { value: 0.004 },
      uCoatLod: { value: 0 },
      uCoatWin4: { value: 0 },
      uCoatDebug: { value: 0 },
      uCoatBase: { value: col.base.clone() },
      uCoatBaseWarm: { value: BASE_WARM.clone() },
      uCoatPatchA: { value: col.patch.clone() },
      uCoatPatchB: { value: col.patchDark.clone() },
      uCoatPatchC: { value: PATCH_DEEP.clone() },
      uCoatSkin: { value: SKIN_BARE.clone() },
    };
    mat.userData.coatUniforms = uniforms; // live-tweakable (shared with the compiled program)
    mat.onBeforeCompile = function (shader) {
      Object.assign(shader.uniforms, uniforms);
      let vs = shader.vertexShader, fs = shader.fragmentShader;
      vs = inject(vs, 'void main() {', VERT_PARS, true);
      vs = inject(vs, '#include <begin_vertex>', VERT_MAIN, false);
      fs = inject(fs, 'void main() {', FRAG_PARS, true);
      fs = inject(fs, '#include <color_fragment>', FRAG_PATTERN, false);
      fs = inject(fs, '#include <roughnessmap_fragment>', FRAG_ROUGH, false);
      fs = inject(fs, '#include <normal_fragment_maps>', FRAG_NORMAL, false);
      fs = inject(fs, '#include <lights_physical_fragment>', FRAG_SHEEN, false);
      fs = inject(fs, '#include <dithering_fragment>', FRAG_DEBUG, false);
      shader.vertexShader = vs;
      shader.fragmentShader = fs;
    };
    mat.customProgramCacheKey = function () { return 'giraffe-coat-v4'; };
    return mat;
  };

  /* ---------------------------------------------------------------- */
  /* CPU port of the pattern (see header)                              */
  /* ---------------------------------------------------------------- */
  // The hashes amplify rounding (a 1-ulp change moves a site by up to ~1 cm), so they emulate the
  // shader's float32 arithmetic (Math.fround after every operation, left-to-right dot products).
  const f = Math.fround;
  const fract = (x) => x - Math.floor(x);
  const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const K1 = f(0.1031), K2 = f(0.1030), K3 = f(0.0973), K4 = f(0.1099), KS = f(0.1379), A33 = f(33.33), A31 = f(31.32);
  function hash4(c0, c1, c2, salt) {
    let p0 = fract(f(c0 * K1)), p1 = fract(f(c1 * K2)), p2 = fract(f(c2 * K3)), p3 = fract(f(salt * K4));
    const d = f(f(f(f(p0 * f(p3 + A33)) + f(p1 * f(p2 + A33))) + f(p2 * f(p0 + A33))) + f(p3 * f(p1 + A33)));
    p0 = f(p0 + d); p1 = f(p1 + d); p2 = f(p2 + d); p3 = f(p3 + d);
    return [fract(f(f(p0 + p1) * p2)), fract(f(f(p0 + p2) * p1)), fract(f(f(p1 + p2) * p3)), fract(f(f(p2 + p3) * p0))];
  }
  function hash1(c0, c1, c2, salt) {
    const s = f(salt * KS);
    let p0 = fract(f(f(c0 * K1) + s)), p1 = fract(f(f(c1 * K1) + s)), p2 = fract(f(f(c2 * K1) + s));
    const d = f(f(f(p0 * f(p2 + A31)) + f(p1 * f(p1 + A31))) + f(p2 * f(p0 + A31)));
    p0 = f(p0 + d); p1 = f(p1 + d); p2 = f(p2 + d);
    return fract(f(f(p0 + p1) * p2));
  }
  function hash3(c0, c1, c2) {
    let p0 = fract(f(c0 * K1)), p1 = fract(f(c1 * K2)), p2 = fract(f(c2 * K3));
    const d = f(f(f(p0 * f(p1 + A33)) + f(p1 * f(p0 + A33))) + f(p2 * f(p2 + A33)));
    p0 = f(p0 + d); p1 = f(p1 + d); p2 = f(p2 + d);
    return [fract(f(f(p0 + p1) * p2)), fract(f(f(p0 + p0) * p1)), fract(f(f(p1 + p0) * p0))];
  }
  function noise3(x, y, z, salt) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const bx = ix + salt * 71, by = iy + salt * 113, bz = iz + salt * 37;
    const out = [0, 0, 0];
    for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const w = (dx ? ux : 1 - ux) * (dy ? uy : 1 - uy) * (dz ? uz : 1 - uz);
      const h = hash3(bx + dx, by + dy, bz + dz);
      out[0] += w * h[0]; out[1] += w * h[1]; out[2] += w * h[2];
    }
    return [out[0] * 2 - 1, out[1] * 2 - 1, out[2] * 2 - 1];
  }
  /** coatVoronoi() of the shader (isotropic metric, 3x3x3 fine window). */
  function voronoi(x, n, S, G0) {
    const L = Math.max(Math.log2(G0 / S), 0), nf = Math.floor(L);
    let a = (Math.pow(2, 3 * (L - nf)) - 1) / 7;
    if (a < 0.002) a = 0;
    const sC = nf + 1, sF = nf + 2, kC = nf + 41;
    const Gc = G0 * Math.pow(2, -nf), Gf = 0.5 * Gc, R = 1.5 * Gc;
    const D = [1e9, 1e9, 1e9, 1e9], A = [1, 1, 1, 1], Q = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let id1 = [0, 0, 0], sub1 = [0, 0, 0], fine1 = false;
    const ins = (d, ac, P, ID, SUB, FINE) => {
      if (!(d < D[3])) return;
      let k = 3;
      while (k > 0 && d < D[k - 1]) { D[k] = D[k - 1]; A[k] = A[k - 1]; Q[k] = Q[k - 1]; k--; }
      D[k] = d; A[k] = ac; Q[k] = P;
      if (k === 0) { id1 = ID; sub1 = SUB; fine1 = FINE; }
    };
    const dist = (P) => Math.hypot(x[0] - P[0], x[1] - P[1], x[2] - P[2]);
    const cf = [Math.floor(x[0] / Gf), Math.floor(x[1] / Gf), Math.floor(x[2] / Gf)];
    const c0 = [Math.floor(0.5 * cf[0]), Math.floor(0.5 * cf[1]), Math.floor(0.5 * cf[2])];
    const own = new Array(27);
    let k = 0;
    for (let iz = -1; iz <= 1; iz++) for (let iy = -1; iy <= 1; iy++) for (let ix = -1; ix <= 1; ix++) {
      const Cc = [c0[0] + ix, c0[1] + iy, c0[2] + iz];
      const h = hash4(Cc[0], Cc[1], Cc[2], sC);
      const j = [0.08 + 0.84 * h[0], 0.08 + 0.84 * h[1], 0.08 + 0.84 * h[2]];
      const sb = [Math.floor(2 * j[0]), Math.floor(2 * j[1]), Math.floor(2 * j[2])];
      own[k++] = sb[0] + 2 * sb[1] + 4 * sb[2];
      let P = [(Cc[0] + j[0]) * Gc, (Cc[1] + j[1]) * Gc, (Cc[2] + j[2]) * Gc];
      const sub = [2 * Cc[0] + sb[0], 2 * Cc[1] + sb[1], 2 * Cc[2] + sb[2]];
      if (a > 0) {
        const h2 = hash4(sub[0], sub[1], sub[2], sF);
        P = [0, 1, 2].map((i) => P[i] + ((sub[i] + 0.08 + 0.84 * h2[i]) * Gf - P[i]) * a);
      }
      ins(dist(P), 1, P, Cc, sub, false);
    }
    if (a > 0) {
      const band = 0.04;
      for (let iz = 0; iz < 3; iz++) for (let iy = 0; iy < 3; iy++) for (let ix = 0; ix < 3; ix++) {
        const c = [cf[0] - 1 + ix, cf[1] - 1 + iy, cf[2] - 1 + iz];
        const r = band + hash1(c[0], c[1], c[2], sF) * (1 - 2 * band);
        const ac = sstep(r - band, r + band, a);
        if (ac <= 0) continue;
        const Cp = [Math.floor(0.5 * c[0]), Math.floor(0.5 * c[1]), Math.floor(0.5 * c[2])];
        const kk = (Cp[0] - c0[0] + 1) + 3 * (Cp[1] - c0[1] + 1) + 9 * (Cp[2] - c0[2] + 1);
        if (own[kk] === (c[0] - 2 * Cp[0]) + 2 * (c[1] - 2 * Cp[1]) + 4 * (c[2] - 2 * Cp[2])) continue; // coarse-owned
        const h = hash4(c[0], c[1], c[2], sF);
        const P = [(c[0] + 0.08 + 0.84 * h[0]) * Gf, (c[1] + 0.08 + 0.84 * h[1]) * Gf, (c[2] + 0.08 + 0.84 * h[2]) * Gf];
        ins(dist(P) + (1 - ac) * (1 - ac) * R, ac, P, c, c, true);
      }
    }
    let cell;
    if (fine1) cell = hash4(id1[0], id1[1], id1[2], kC + 1);
    else {
      cell = hash4(id1[0], id1[1], id1[2], kC);
      if (a > 0) { const c2 = hash4(sub1[0], sub1[1], sub1[2], kC + 1); cell = cell.map((v, i) => v + (c2[i] - v) * a); }
    }
    const tan = (P) => { const t = [P[0] - Q[0][0], P[1] - Q[0][1], P[2] - Q[0][2]]; const d = t[0] * n[0] + t[1] * n[1] + t[2] * n[2]; return [t[0] - n[0] * d, t[1] - n[1] * d, t[2] - n[2] * d]; };
    const dt = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const t2 = tan(Q[1]), t3 = tan(Q[2]), t4 = tan(Q[3]);
    const o3 = dt(t2, t3) / Math.sqrt(Math.max(dt(t2, t2) * dt(t3, t3), 1e-12));
    const o4 = dt(t2, t4) / Math.sqrt(Math.max(dt(t2, t2) * dt(t4, t4), 1e-12));
    const w34 = 0.5 - 0.5 * sstep(0, 0.12 * S, D[3] - D[2]);
    const opp = o3 + (o4 - o3) * w34;
    const act = [A[0], A[1], A[2] + (A[3] - A[2]) * w34];
    const proj = (P, d) => { const v = [x[0] - P[0], x[1] - P[1], x[2] - P[2]]; const q = dt(v, n); return [(v[0] - n[0] * q) / d, (v[1] - n[1] * q) / d, (v[2] - n[2] * q) / d]; };
    const v1 = proj(Q[0], Math.max(D[0], 1e-6)), v2 = proj(Q[1], Math.max(D[1], 1e-6));
    const gradE = 0.5 * Math.hypot(v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2]);
    return { F: [D[0], D[1], D[2]], cell, act, opp, gradE };
  }
  /** CPU sampler bound to a coat material's uniforms (see header). */
  G.coatSampler = function (material) {
    const U = material && material.userData && material.userData.coatUniforms;
    if (!U) return null;
    return function sample(p, n, coat, footprint) {
      const off = U.uCoatOffset.value, warp = U.uCoatWarp.value;
      const cS = coat[0] > 0.001 ? Math.min(1, Math.max(0.03, coat[0])) : 0.2;
      const plain = Math.min(1, Math.max(0, coat[1])), tone = coat.length > 3 ? Math.min(1, Math.max(0, coat[3])) : 1;
      const P = [p[0] + off.x, p[1] + off.y, p[2] + off.z];
      const W1 = noise3(P[0] * 3.1, P[1] * 3.1, P[2] * 3.1, 5);
      const fw = footprint || 0;  // pixel footprint (m): fades the fine warp octaves like the shader
      const W2 = noise3(P[0] * 9.7, P[1] * 9.7, P[2] * 9.7, 6).map((v) => v * (1 - sstep(0.15, 0.40, fw * 9.7)));
      const W3 = noise3(P[0] * 29, P[1] * 29, P[2] * 29, 7).map((v) => v * (1 - sstep(0.15, 0.40, fw * 29)));
      const small = 1 - sstep(0.05, 0.11, cS);
      const X = [0, 1, 2].map((i) => P[i] + warp * cS * (0.30 * W1[i] + 0.12 * W2[i] + 0.045 * W3[i]) + warp * cS * small * (0.10 * W2[i] + 0.16 * W3[i]));
      const low = (1 - sstep(0.2, 0.65, tone)) * (1 - sstep(0.3, 0.6, plain));
      const brk = low * sstep(-0.1, 0.25, 0.7 * W2[1] + 0.3 * W3[0]);
      const hw = U.uCoatLine.value * cS * (0.85 + (0.30 + 0.45 * low) * W2[0]) * (0.8 + 0.2 * tone) + plain * plain * 0.42 * cS;
      const V = voronoi(X, n, cS * U.uCoatSpacing.value, U.uCoatG0.value);
      const e = 0.5 * (V.F[1] - V.F[0]), e3 = 0.5 * (V.F[2] - V.F[0]);
      const softFur = 0.0011 + 0.012 * cS * plain * plain;
      const soft = Math.sqrt(softFur * softFur + 0.49 * fw * fw);
      const wIn = hw + (Math.min(hw, 0.3 * (e + e3)) - hw) * (1 - sstep(-0.5, 0.3, V.opp));
      const opMin = sstep(0.1, 0.35, plain);
      const m2 = Math.max(opMin, sstep(0.1, 0.9, Math.min(V.act[0], V.act[1])));
      const m3 = Math.max(opMin, sstep(0.1, 0.9, Math.min(V.act[0], V.act[2])));
      const sf = soft * Math.max(V.gradE, 0.2);
      const w2 = wIn * m2, w3 = wIn * m3;
      const sh2 = 1 - sstep(w2 - sf, w2 + sf, e), sh3 = 1 - sstep(w3 - sf, w3 + sf, e3);
      const line = Math.max(sh2 * Math.min(1, 3 * m2), sh3 * Math.min(1, 3 * m3)) * (1 - 0.72 * brk);
      return { line, e, cell: V.cell };
    };
  };
})();

;
/* body.js — procedural, skinned adult giraffe: G.createGiraffe().
 *
 * Bind space = world space at rest (giraffe at the origin, facing +Z, +X = its left).
 *
 * Construction
 *  - MAIN LOFT (rump -> trunk -> neck -> head -> muzzle): rings swept between two side-profile
 *    rails, a dorsal rail D and a ventral rail V (both in the x = 0 plane). Every ring lies in the
 *    plane spanned by +X and (D - V), so two rings can only intersect if their D–V segments cross
 *    in the side view; the keyframes below are laid out so they never do (the trunk->neck and
 *    neck->head bends are "fans" pivoting about the inner side of the bend). The cross-section is a
 *    two-exponent superellipse with a vertical warp (moves the widest level), ridge/keel narrowing
 *    and gaussian lateral bulges; all keyframe values are interpolated with C1 splines.
 *  - HEAD: the front end of the main loft (rings perpendicular to the head axis, real side-profile
 *    rails: domed forehead, straight nasal bridge, deep jaw angle, slim lower jaw). From the mid-face
 *    on (MZ_F0) each ring's outline is the smooth union, in polar radius about a point inside both,
 *    of two sections (muzzleSec): U = face / upper lip and L = lower jaw / lower lip / chin. Behind
 *    the mouth corner they merge with a wide fillet; in front of it the fillet is ~2.5 mm, so the
 *    squarish upper lip overhangs the separately rounded lower lip and the two meet in a real
 *    concave mouth line (CREASE3, extracted from the union); the lower lip rounds off ~3 cm behind
 *    the blunt front of the upper lip. A HEAD SCULPT layer (headSculpt: a smooth displacement field
 *    in the head frame along the pre-sculpt normals) adds orbits / brows, frontal lump, cheeks,
 *    mandible border, jowls, throatlatch notch, the channel between the rami, a soft groove and a
 *    commissure pit along the mouth line, and the nostril slits with raised margins. Trunk / neck
 *    rings have 64 vertices, from the upper neck on 96 (zipped together); head rings are spaced by
 *    arc length with extra density along the mouth line (one vertex row runs exactly along it) and
 *    at the nostrils.
 *  - LEG LOFTS along each leg's soft-tissue centre line (4-extent cross-sections: front, back,
 *    lateral, medial), starting deep inside the trunk; TAIL loft; EARS; OSSICONES (lofts grafted
 *    onto the skull: their lowest rings follow the skull surface by ray casts, so the base flares
 *    out in a concave fillet that meets the skin tangentially; tapering shaft, domed knob under a
 *    black hair tuft);
 *    cloven HOOVES (matte horn, dusty toward the sole: vertex colours); EYES: eyeball + lashes in an
 *    eye group under the head bone, lids = shells skinned to four small lid bones (their own
 *    Skeleton, mesh 'lids') drawn with the coat material so the lid hair continues the face, with a
 *    thin bare dark margin (coat tint < -1); hair cards / strands for the mane (tinted by the coat
 *    pattern under it via G.coatSampler, ragged top), tail tuft, ossicone tufts; dark decals for the
 *    nostril slits and the lip crease (the shading inside the sculpted grooves).
 *  - SKIN WEIGHTS from the station (parametric position) along each loft: joints are placed at
 *    the station of the ring plane through each bone, and weights blend smoothly across each joint.
 *    Where meshes overlap (leg/tail roots inside the trunk) the weights are the same function of
 *    bind position for both meshes, so the overlapping skins deform identically (no sliding gaps).
 *  - COAT attribute (cellSize, plainness, tint) is one global function of bind position, so the
 *    procedural pattern is continuous wherever two meshes meet.
 */
(function () {
  'use strict';
  const G = window.G;

  /* ===================================================================== */
  /* Math helpers                                                          */
  /* ===================================================================== */
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const s01 = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const sstep = (a, b, x) => s01((x - a) / (b - a));
  const lerp = (a, b, t) => a + (b - a) * t;
  const sq = (x) => x * x;
  const len3 = (v) => Math.hypot(v[0], v[1], v[2]);
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const madd3 = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm3 = (a) => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  function distN(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += sq(a[i] - b[i]); return Math.sqrt(s); }

  /** Centripetal Catmull–Rom between p1 and p2 (arrays of any dimension), u in [0, 1]. */
  function crPoint(p0, p1, p2, p3, u) {
    const t1 = Math.sqrt(Math.max(distN(p0, p1), 1e-7));
    const t2 = t1 + Math.sqrt(Math.max(distN(p1, p2), 1e-7));
    const t3 = t2 + Math.sqrt(Math.max(distN(p2, p3), 1e-7));
    const t = t1 + (t2 - t1) * u;
    const out = new Array(p1.length);
    for (let i = 0; i < p1.length; i++) {
      const a1 = ((t1 - t) * p0[i] + t * p1[i]) / t1;
      const a2 = ((t2 - t) * p1[i] + (t - t1) * p2[i]) / (t2 - t1);
      const a3 = ((t3 - t) * p2[i] + (t - t2) * p3[i]) / (t3 - t2);
      const b1 = ((t2 - t) * a1 + t * a2) / t2;
      const b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1);
      out[i] = ((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1);
    }
    return out;
  }
  /** Point on a centripetal C-R spline through pts at parameter t in [0, n-1]. */
  function splineP(pts, t) {
    const n = pts.length;
    const k = clamp(Math.floor(t), 0, n - 2), u = clamp(t - k, 0, 1);
    const p1 = pts[k], p2 = pts[k + 1];
    const p0 = k > 0 ? pts[k - 1] : p1.map((v, i) => 2 * v - p2[i]);
    const p3 = k + 2 < n ? pts[k + 2] : p2.map((v, i) => 2 * v - p1[i]);
    return crPoint(p0, p1, p2, p3, u);
  }
  /** Monotone cubic Hermite (Fritsch–Carlson) through scalar keys at integer t. No overshoot. */
  function splineS(v, t) {
    const n = v.length;
    const k = clamp(Math.floor(t), 0, n - 2), u = clamp(t - k, 0, 1);
    const p1 = v[k], p2 = v[k + 1];
    const p0 = k > 0 ? v[k - 1] : 2 * p1 - p2;
    const p3 = k + 2 < n ? v[k + 2] : 2 * p2 - p1;
    const d = p2 - p1;
    let m1 = (p2 - p0) * 0.5, m2 = (p3 - p1) * 0.5;
    if ((p1 - p0) * d <= 0) m1 = 0;
    if ((p3 - p2) * d <= 0) m2 = 0;
    if (Math.abs(d) < 1e-12) { m1 = 0; m2 = 0; } else {
      const a = m1 / d, b = m2 / d, s = a * a + b * b;
      if (s > 9) { const tau = 3 / Math.sqrt(s); m1 = tau * a * d; m2 = tau * b * d; }
    }
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
  }

  /* ===================================================================== */
  /* Cross-section                                                          */
  /* ===================================================================== */
  // Shape parameters (all interpolated along a loft):
  //  nT/nB  superellipse exponent of the upper/lower (front/back) half (2 = ellipse, >2 boxier)
  //  bias   vertical warp b' = b + bias(1-b^2): moves the widest level to b' = bias
  //  kt,t0  narrowing of the top (dorsal ridge / front edge) above level t0
  //  kb,b0  narrowing of the bottom (keel / tendon) below level -b0
  //  e1*,e2* lateral gaussian bulges: amplitude a, level v, width s
  const SHAPE_KEYS = ['nT', 'nB', 'bias', 'kt', 't0', 'kb', 'b0', 'e1a', 'e1v', 'e1s', 'e2a', 'e2v', 'e2s'];
  const SHAPE_DEF = { nT: 2.2, nB: 2.1, bias: 0, kt: 0, t0: 0.5, kb: 0, b0: 0.4, e1a: 0, e1v: 0.5, e1s: 0.2, e2a: 0, e2v: -0.5, e2s: 0.2 };

  /** Ring point at angle phi (0 = top/front, +pi/2 = +a side). Returns [a, b]. */
  function ringShape(phi, sp) {
    const c = Math.cos(phi), s = Math.sin(phi);
    const e = 2 / (c >= 0 ? sp.nT : sp.nB);
    let b = Math.sign(c) * Math.pow(Math.abs(c), e);
    let a = Math.sign(s) * Math.pow(Math.abs(s), e);
    b = b + sp.bias * (1 - b * b);
    let m = 1;
    if (sp.kt) m *= 1 - sp.kt * s01((b - sp.t0) / (1 - sp.t0));
    if (sp.kb) m *= 1 - sp.kb * s01((-b - sp.b0) / (1 - sp.b0));
    if (sp.e1a) m *= 1 + sp.e1a * Math.exp(-sq((b - sp.e1v) / sp.e1s));
    if (sp.e2a) m *= 1 + sp.e2a * Math.exp(-sq((b - sp.e2v) / sp.e2s));
    a *= m;
    return [a * (a >= 0 ? sp.lat : sp.med), b * (b >= 0 ? sp.top : sp.bot)];
  }

  /* ===================================================================== */
  /* Geometry accumulation                                                 */
  /* ===================================================================== */
  // coat attribute: (cellSize, plainness, tint, lineTone) — see coat.js
  const CD = 4;
  class Part {
    constructor(name, colDim) { this.name = name; this.pos = []; this.w = []; this.coat = []; this.uv = []; this.col = []; this.nrm = []; this.idx = []; this.colDim = colDim || 3; }
    get count() { return this.w.length; }
    vert(p, w, extra) {
      this.pos.push(p[0], p[1], p[2]);
      this.w.push(w);
      if (extra) {
        if (extra.coat) this.coat.push(extra.coat[0], extra.coat[1], extra.coat[2], extra.coat.length > 3 ? extra.coat[3] : 1);
        if (extra.uv) this.uv.push(extra.uv[0], extra.uv[1]);
        if (extra.col) { for (let k = 0; k < this.colDim; k++) this.col.push(k < extra.col.length ? extra.col[k] : 1); }
        if (extra.nrm) this.nrm.push(extra.nrm[0], extra.nrm[1], extra.nrm[2]);
      }
      return this.count - 1;
    }
    tri(a, b, c) { this.idx.push(a, b, c); }
    p(i) { return [this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]]; }
    c(i) { return this.coat.slice(CD * i, CD * i + CD); }
  }
  // Connect closed rings (arrays of vertex indices, equal length) into a tube; outward winding
  // when ring order runs along +T and vertex order runs from the "top" toward the +a side.
  function tube(part, rings) {
    for (let i = 0; i + 1 < rings.length; i++) {
      const r0 = rings[i], r1 = rings[i + 1], M = r0.length;
      for (let j = 0; j < M; j++) {
        const j1 = (j + 1) % M;
        part.tri(r0[j], r1[j], r0[j1]);
        part.tri(r0[j1], r1[j], r1[j1]);
      }
    }
  }
  /** Connect two closed rings with different vertex counts (angles phiA / phiB in [0, 2pi), both
   *  starting at 0 and increasing), same winding as tube(): advance on whichever ring's next vertex
   *  comes first in angle. */
  function zipRings(part, ra, phiA, rb, phiB) {
    const na = ra.length, nb = rb.length;
    let a = 0, b = 0;
    const ang = (phi, n, k) => (k >= n ? 2 * Math.PI + phi[k - n] : phi[k]);
    while (a < na || b < nb) {
      const nextA = a < na ? ang(phiA, na, a + 1) : Infinity, nextB = b < nb ? ang(phiB, nb, b + 1) : Infinity;
      if (nextA <= nextB) { part.tri(ra[a % na], rb[b % nb], ra[(a + 1) % na]); a++; }
      else { part.tri(ra[a % na], rb[b % nb], rb[(b + 1) % nb]); b++; }
    }
  }
  function fanStart(part, pole, ring) { const M = ring.length; for (let j = 0; j < M; j++) part.tri(pole, ring[j], ring[(j + 1) % M]); }
  function fanEnd(part, ring, pole) { const M = ring.length; for (let j = 0; j < M; j++) part.tri(ring[j], pole, ring[(j + 1) % M]); }

  /** Duplicate vertices [v0, v1) and triangles [i0, i1) mirrored in x (left -> right side). */
  function mirrorRange(part, v0, v1, i0, i1, mirrorBone) {
    const off = part.count - v0;
    const hasCoat = part.coat.length > 0, hasUv = part.uv.length > 0, hasCol = part.col.length > 0, hasN = part.nrm.length > 0;
    const cdim = part.colDim;
    for (let v = v0; v < v1; v++) {
      part.pos.push(-part.pos[3 * v], part.pos[3 * v + 1], part.pos[3 * v + 2]);
      part.w.push(part.w[v].map((e) => [mirrorBone[e[0]], e[1]]));
      if (hasCoat) for (let k = 0; k < CD; k++) part.coat.push(part.coat[CD * v + k]);
      if (hasUv) part.uv.push(part.uv[2 * v], part.uv[2 * v + 1]);
      if (hasCol) for (let k = 0; k < cdim; k++) part.col.push(part.col[cdim * v + k]);
      if (hasN) part.nrm.push(-part.nrm[3 * v], part.nrm[3 * v + 1], part.nrm[3 * v + 2]);
    }
    for (let i = i0; i < i1; i += 3) part.idx.push(part.idx[i] + off, part.idx[i + 2] + off, part.idx[i + 1] + off);
  }

  /** Weight maps ([[bone, w], ...]) -> top-4 normalized skinIndex / skinWeight arrays. */
  function packWeights(list) {
    const n = list.length, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    const acc = new Map();
    for (let i = 0; i < n; i++) {
      acc.clear();
      for (const e of list[i]) if (e[1] > 1e-6) acc.set(e[0], (acc.get(e[0]) || 0) + e[1]);
      const arr = Array.from(acc.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
      let s = 0;
      for (const e of arr) s += e[1];
      if (!(s > 0)) { arr.length = 0; arr.push([0, 1]); s = 1; }
      for (let k = 0; k < arr.length; k++) { si[i * 4 + k] = arr[k][0]; sw[i * 4 + k] = arr[k][1] / s; }
    }
    return { si, sw };
  }
  function mixW(wa, wb, t) {
    if (t <= 0) return wa;
    if (t >= 1) return wb;
    const out = [];
    for (const e of wa) out.push([e[0], e[1] * (1 - t)]);
    for (const e of wb) out.push([e[0], e[1] * t]);
    return out;
  }

  function toGeometry(THREE, part) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(part.pos, 3));
    if (part.coat.length) g.setAttribute('coat', new THREE.Float32BufferAttribute(part.coat, CD));
    if (part.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(part.uv, 2));
    if (part.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(part.col, part.colDim));
    const { si, sw } = packWeights(part.w);
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    g.setIndex(part.count > 65535 ? new THREE.Uint32BufferAttribute(part.idx, 1) : new THREE.Uint16BufferAttribute(part.idx, 1));
    if (part.nrm.length === part.pos.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(part.nrm, 3));
    else g.computeVertexNormals();
    return g;
  }

  /* ===================================================================== */
  /* Lofts: rings with frames + station; weights by station                */
  /* ===================================================================== */
  // A loft is { rings: [{c, T, A, B, st, sp, verts?}], ... } where c = centre, T = unit tangent
  // (direction of increasing station), A/B = side/up axes of the ring plane, st = station (m).

  /** Station of point p along a loft: interpolated between the two ring planes enclosing p. */
  // Candidates: every pair of consecutive ring planes that brackets p, plus extrapolation before
  // the first / after the last ring; the candidate whose interpolated centre is nearest p wins
  // (a curved loft, e.g. the tail, can put p "behind" the first ring plane yet far down the loft).
  function stationOf(loft, p) {
    const R = loft.rings, n = R.length;
    let prev = dot3(sub3(p, R[0].c), R[0].T);
    let best = null, bestD = Infinity;
    if (prev < 0) { bestD = len3(sub3(p, R[0].c)); best = R[0].st + prev; }
    for (let i = 0; i + 1 < n; i++) {
      const cur = dot3(sub3(p, R[i + 1].c), R[i + 1].T);
      if (prev >= 0 && cur < 0) {
        const f = prev / (prev - cur);
        const c = lerp3(R[i].c, R[i + 1].c, f);
        const d = len3(sub3(p, c));
        if (d < bestD) { bestD = d; best = lerp(R[i].st, R[i + 1].st, f); }
      }
      prev = cur;
    }
    if (prev >= 0) {
      const d = len3(sub3(p, R[n - 1].c));
      if (d < bestD) { bestD = d; best = R[n - 1].st + prev; }
    }
    return best;
  }

  /** Chain = weighted bones with joint stations and blend half-widths. */
  function chainWeights(ch, st) {
    const out = [];
    let prevT = 1;
    const n = ch.bones.length;
    for (let k = 1; k <= n; k++) {
      const t = k < n ? sstep(ch.js[k] - ch.win[k], ch.js[k] + ch.win[k], st) : 0;
      const w = prevT - t;
      if (w > 1e-6) out.push([ch.bones[k - 1], w]);
      prevT = t;
    }
    return out;
  }

  /* ===================================================================== */
  /* MAIN LOFT keyframes                                                   */
  /* ===================================================================== */
  // Side-view helpers, coordinates [z, y].
  const HB = [2.05, 4.22], HF = [0.837, -0.548], HU = [0.548, 0.837]; // head bone, head fwd/up
  const hf = (f, u) => [HB[0] + f * HF[0] + u * HU[0], HB[1] + f * HF[1] + u * HU[1]];
  const N1 = [0.98, 2.72], NA = [0.5809, 0.8139], NN = [-0.8139, 0.5809]; // neck1, neck axis, dorsal normal
  const nk = (a, o) => [N1[0] + a * NA[0] + o * NN[0], N1[1] + a * NA[1] + o * NN[1]];

  function K(D, V, w, o) { return Object.assign({ D, V, w, ds: 0.04 }, SHAPE_DEF, o || {}); }
  function neckK(a, od, ov, w, o) { return K(nk(a, od), nk(a, -ov), w, Object.assign({ nT: 2.0, nB: 2.15, bias: -0.14, kt: 0.34, t0: 0.25, e2a: 0.05, e2v: -0.55, e2s: 0.3, ds: 0.032 }, o)); }
  function headK(f, ud, uv, w, o) { return K(hf(f, ud), hf(f, uv), w, Object.assign({ ds: 0.012 }, o)); }

  /* --------------------------------------------------------------------- */
  /* MUZZLE: union of two bodies per ring (head frame f / u / x)            */
  /* --------------------------------------------------------------------- */
  // From f = MZ_F0 on, a head ring's outline is the smooth union (in polar radius about the ring
  // centre) of two cross-sections: U = face / upper lip (top line -> its own bottom) and L = lower
  // jaw / lower lip / chin. Behind the mouth corner the two merge with a wide fillet (one smooth
  // section: rounded-trapezoid face over a narrower lower jaw); in front of it the fillet is only
  // ~2.5 mm, so the upper lip overhangs the separately rounded lower lip and the two meet in a real
  // concave crease (the mouth line). The lower lip rounds off ~3 cm behind the front of the upper
  // lip; the upper lip closes in a blunt, slightly squarish rounded end (no cap, no step).
  const MZ_F0 = 0.38, F_TIP = 0.692, U_TC = -0.018, F_LR = 0.644, F_LF = 0.664, F_TR = 0.612;
  const MZ = {
    // dorsal line: straight / slightly dished nasal bridge, gentle rise over the nostrils
    top: [[0.38, 0.097], [0.42, 0.089], [0.46, 0.0815], [0.50, 0.075], [0.54, 0.0695], [0.57, 0.0662], [0.59, 0.0648], [0.605, 0.0644], [0.612, 0.0643]],
    // ventral line (bottom of the lower jaw): chin bump ~0.60, mentolabial dip ~0.627, lower lip
    V: [[0.38, -0.099], [0.42, -0.0945], [0.45, -0.0918], [0.50, -0.0885], [0.55, -0.0862], [0.585, -0.0858], [0.60, -0.0868], [0.613, -0.0866], [0.627, -0.0836], [0.636, -0.0843], [0.644, -0.0856]],
    gap: [[0.43, 0.0], [0.47, 0.012], [0.49, 0.019], [0.51, 0.0168], [0.53, 0.0145], [0.60, 0.0145], [0.645, 0.0142]], // U bottom above V
    w: [[0.38, 0.078], [0.42, 0.0725], [0.46, 0.068], [0.50, 0.065], [0.54, 0.0642], [0.58, 0.0655], [0.61, 0.0678], [0.635, 0.0694], [0.645, 0.0694]],
    Ltop: [[0.40, -0.062], [0.46, -0.048], [0.49, -0.044], [0.52, -0.048], [0.55, -0.051], [0.60, -0.053], [0.645, -0.0545]],
    Lc: [[0.40, -0.078], [0.46, -0.0645], [0.49, -0.0598], [0.52, -0.0618], [0.55, -0.064], [0.60, -0.0655], [0.625, -0.0665], [0.645, -0.0678]], // widest level of L
    Lw: [[0.38, 0.03], [0.44, 0.041], [0.47, 0.050], [0.49, 0.054], [0.51, 0.0515], [0.55, 0.0475], [0.60, 0.046], [0.63, 0.045], [0.644, 0.043]],
    Lin: [[0.38, 0.008], [0.44, 0.0]],                  // L tucked inside U where it starts
    nT: [[0.38, 2.4], [0.45, 2.4], [0.60, 2.7], [0.64, 2.8]],
    nB: [[0.38, 2.3], [0.45, 2.4], [0.50, 2.8], [0.62, 2.9]],
    bias: [[0.38, -0.12], [0.45, -0.17], [0.52, -0.12], [0.63, -0.06]],
    kt: [[0.38, 0.2], [0.45, 0.24], [0.55, 0.2], [0.62, 0.1]],
    t0: [[0.38, 0.22], [0.45, 0.2], [0.55, 0.25], [0.62, 0.35]],
    kb: [[0.38, 0.34], [0.44, 0.3], [0.48, 0.0]],
    k: [[0.40, 0.02], [0.475, 0.02], [0.50, 0.004], [0.52, 0.0025], [0.66, 0.0025]], // fillet
  };
  /** Monotone cubic (Fritsch–Carlson) through [[x, y], ...], clamped outside. */
  function tabS(T, x) {
    const n = T.length;
    if (x <= T[0][0]) return T[0][1];
    if (x >= T[n - 1][0]) return T[n - 1][1];
    let k = 0;
    while (k < n - 2 && x > T[k + 1][0]) k++;
    const sl = (i) => (T[i + 1][1] - T[i][1]) / (T[i + 1][0] - T[i][0]);
    const tg = (i) => {
      if (i === 0) return sl(0);
      if (i === n - 1) return sl(n - 2);
      const d0 = sl(i - 1), d1 = sl(i);
      if (d0 * d1 <= 0) return 0;
      const h0 = T[i][0] - T[i - 1][0], h1 = T[i + 1][0] - T[i][0];
      return 3 * (h0 + h1) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
    };
    const h = T[k + 1][0] - T[k][0], t = (x - T[k][0]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * T[k][1] + (t3 - 2 * t2 + t) * h * tg(k) + (-2 * t3 + 3 * t2) * T[k + 1][1] + (t3 - t2) * h * tg(k + 1);
  }
  /** Superellipse-style rounding factor: 1 up to f0, -> 0 at f1 (exponent p). */
  const rndF = (f, f0, f1, p) => (f <= f0 ? 1 : Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, (f - f0) / (f1 - f0)), p)), 1 / p));
  /** Muzzle section at head f: U and L as ringShape parameter sets (+ c = centre u), fillet k. */
  function muzzleSec(f) {
    const T = (key) => tabS(MZ[key], f);
    const top = U_TC + (T('top') - U_TC) * rndF(f, F_TR, F_TIP, 2.5);
    const V = T('V');
    const ub = U_TC - (U_TC - (V + T('gap'))) * rndF(f, 0.65, F_TIP, 2.7);
    const w = T('w') * rndF(f, 0.645, F_TIP, 2.8);
    const hU = (top - ub) / 2;
    const U = Object.assign({}, SHAPE_DEF, { nT: T('nT'), nB: T('nB'), bias: T('bias'), kt: T('kt'), t0: T('t0'), kb: T('kb'), b0: 0.12, lat: w, med: w, top: hU, bot: hU, c: (top + ub) / 2 });
    let L = null;
    const rho = rndF(f, F_LR, F_LF, 2.0);
    if (rho > 2e-3) {
      const lin = T('Lin'), lc = T('Lc'), lw = (T('Lw') - lin) * rho;
      L = Object.assign({}, SHAPE_DEF, { nT: 2.2, nB: 2.3, kb: 0.25, b0: 0.3, lat: lw, med: lw, top: T('Ltop') - lc, bot: (lc - V - lin) * rho, c: lc });
    }
    return { f, top, bot: L ? Math.min(ub, L.c - L.bot) : ub, U, L, k: T('k') };
  }
  const NTH = 360;   // polar bins over [0, pi]
  /** Outer envelope r(theta) about (x 0, u uc) of a ringShape outline (theta 0 = up). */
  function polarEnv(sp, uc, out) {
    out.fill(0);
    const NP = 300;
    let t0 = 0, r0 = 0;
    for (let i = 0; i <= NP; i++) {
      const ab = ringShape((i / NP) * Math.PI, sp);
      const x = i === 0 || i === NP ? 0 : Math.abs(ab[0]), u = sp.c + ab[1] - uc;
      const t1 = Math.atan2(x, u), r1 = Math.hypot(x, u);
      if (i > 0) {
        const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
        for (let k = Math.max(0, Math.ceil((lo / Math.PI) * NTH)); k <= Math.min(NTH, Math.floor((hi / Math.PI) * NTH)); k++) {
          const th = (k / NTH) * Math.PI;
          const r = hi - lo < 1e-12 ? Math.max(r0, r1) : lerp(r0, r1, (th - t0) / (t1 - t0));
          if (r > out[k]) out[k] = r;
        }
      }
      t0 = t1; r0 = r1;
    }
    // (a shape that does not contain the centre leaves the bins it does not cover at 0)
    return out;
  }
  /** Polynomial smooth maximum (fillet of width k). */
  function smaxK(a, b, k) { const h = clamp(0.5 + (0.5 * (a - b)) / k, 0, 1); return b + (a - b) * h + k * h * (1 - h); }
  /** Union outline of a muzzle section about the polar origin (x 0, u uc): {r, rU, rL, crease: {th, x, u} | null}. */
  function muzzlePolar(ms, uc) {
    const rU = polarEnv(ms.U, uc, new Float32Array(NTH + 1));
    const r = new Float32Array(NTH + 1);
    let rL = null, crease = null;
    if (ms.L) {
      rL = polarEnv(ms.L, uc, new Float32Array(NTH + 1));
      for (let k = 0; k <= NTH; k++) r[k] = rL[k] > 0 ? smaxK(rU[k], rL[k], ms.k) : rU[k];
      for (let k = 1; k <= NTH; k++) {
        const d0 = rL[k - 1] - rU[k - 1], d1 = rL[k] - rU[k];
        if (rL[k - 1] > 0 && rL[k] > 0 && d0 < 0 && d1 >= 0) {
          const t = -d0 / (d1 - d0), th = ((k - 1 + t) / NTH) * Math.PI, rr = lerp(r[k - 1], r[k], t);
          crease = { th, x: rr * Math.sin(th), u: uc + rr * Math.cos(th) };
          break;
        }
      }
    } else r.set(rU);
    return { r, rU, rL, crease };
  }
  /** Linear lookup in a polar table at theta in [0, pi]. */
  function polarAt(tab, th) {
    const x = clamp(th / Math.PI, 0, 1) * NTH, k = Math.min(NTH - 1, Math.floor(x));
    return lerp(tab[k], tab[k + 1], x - k);
  }

  function mainKeys() {
    const k = [];
    // --- rump & trunk (vertical rings) ---
    k.push(K([-1.222, 2.43], [-1.222, 2.16], 0.10, { nT: 2.1, nB: 2.0, kb: 0.2, ds: 0.03 }));
    k.push(K([-1.175, 2.495], [-1.175, 2.08], 0.185, { kt: 0.04, kb: 0.25, bias: 0.08, ds: 0.035 }));
    k.push(K([-1.085, 2.553], [-1.085, 2.015], 0.265, { kt: 0.06, kb: 0.25, bias: 0.12, e1a: 0.07, e1v: 0.7, e1s: 0.15 }));
    k.push(K([-0.94, 2.59], [-0.94, 1.972], 0.33, { kt: 0.08, kb: 0.2, bias: 0.12, e1a: 0.08, e1v: 0.72, e1s: 0.14 }));
    k.push(K([-0.75, 2.62], [-0.75, 1.938], 0.365, { kt: 0.1, kb: 0.12, bias: 0.04, e1a: 0.04, e1v: 0.75, e1s: 0.15 }));
    k.push(K([-0.45, 2.655], [-0.45, 1.888], 0.395, { kt: 0.12, t0: 0.55, kb: 0.05, bias: -0.06 }));
    k.push(K([-0.15, 2.705], [-0.15, 1.824], 0.415, { kt: 0.12, t0: 0.55, kb: 0.05, bias: -0.13 }));
    k.push(K([0.12, 2.79], [0.12, 1.784], 0.412, { kt: 0.15, t0: 0.5, kb: 0.1, bias: -0.1 }));
    k.push(K([0.37, 2.895], [0.37, 1.754], 0.385, { kt: 0.22, t0: 0.5, kb: 0.2, bias: -0.06 }));
    k.push(K([0.58, 2.965], [0.58, 1.74], 0.352, { kt: 0.3, t0: 0.45, kb: 0.3, bias: -0.02 }));
    // --- trunk -> neck fan (pivots about the dorsal concavity in front of the withers) ---
    const J = { kt: 0.3, t0: 0.42, kb: 0.3, bias: 0.0, ds: 0.04 };
    k.push(K([0.70, 2.968], [0.76, 1.765], 0.328, J));
    k.push(K([0.79, 2.975], [0.905, 1.865], 0.298, J));
    k.push(K([0.865, 2.995], [1.005, 2.02], 0.268, Object.assign({}, J, { kb: 0.26 })));
    k.push(K([0.93, 3.025], [1.065, 2.20], 0.243, Object.assign({}, J, { kb: 0.18, bias: -0.05 })));
    k.push(K([0.99, 3.07], [1.13, 2.37], 0.226, Object.assign({}, J, { kb: 0.08, bias: -0.1, t0: 0.35 })));
    k.push(K([1.02, 3.10], [1.21, 2.52], 0.212, Object.assign({}, J, { kb: 0.02, bias: -0.12, t0: 0.3 })));
    k.push(K([1.035, 3.12], [1.30, 2.66], 0.202, { nT: 2.0, nB: 2.15, kt: 0.32, t0: 0.28, bias: -0.14, e2a: 0.05, e2v: -0.55, e2s: 0.3 }));
    k.push(K([1.047, 3.138], [1.38, 2.77], 0.195, { nT: 2.0, nB: 2.15, kt: 0.34, t0: 0.25, bias: -0.14, e2a: 0.05, e2v: -0.55, e2s: 0.3 }));
    // --- neck (rings perpendicular to the neck axis) ---
    // (neck2..neck4 about 10% deeper and wider than the reference minimum: real necks are muscular)
    k.push(neckK(0.40, 0.196, 0.309, 0.196));
    k.push(neckK(0.62, 0.179, 0.277, 0.180));
    k.push(neckK(0.85, 0.159, 0.236, 0.160));
    k.push(neckK(1.05, 0.144, 0.209, 0.145));
    k.push(neckK(1.22, 0.133, 0.187, 0.135, { e2a: 0.03 }));
    k.push(neckK(1.38, 0.125, 0.173, 0.126, { e2a: 0.02 }));
    // --- neck -> head fan (pivots about the throatlatch) ---
    // The throat narrows into the throatlatch: the fan's ventral rail climbs the throat into a
    // notch behind the jaw angle (f ~0.06, u ~-0.135 in the head frame), from where the head's
    // ventral line drops again around the jowl (see the head keys).
    const H = { nT: 2.1, nB: 2.1, bias: -0.05, kt: 0.25, t0: 0.3, ds: 0.02 };
    k.push(K([1.785, 4.055], [1.962, 3.858], 0.117, H));
    k.push(K([1.885, 4.17], [1.985, 3.95], 0.106, H));
    k.push(K([1.975, 4.262], [1.995, 4.015], 0.101, Object.assign({}, H, { kt: 0.15, bias: 0.0, ds: 0.014 })));
    k.push(K([2.055, 4.315], [2.005, 4.045], 0.099, Object.assign({}, H, { kt: 0.05, bias: 0.05, ds: 0.011 })));
    k.push(K(hf(-0.005, 0.135), hf(0.058, -0.142), 0.1, { nT: 2.4, nB: 2.3, bias: 0.06, kb: 0.1, b0: 0.3, ds: 0.009 }));
    k.push(K(hf(0.05, 0.143), hf(0.074, -0.146), 0.102, { nT: 2.5, nB: 2.5, bias: 0.04, kb: 0.1, b0: 0.3, ds: 0.008 }));
    // --- head (rings perpendicular to the head axis) ---
    // Dorsal line: broad skull top at the ossicones, domed forehead between the eyes (the median
    // frontal lump is sculpted on top), then a long straight-to-slightly-dished nasal bridge that
    // rises gently into the muzzle. Ventral line: deep jaw angle (jowl) below/behind the eye, then a
    // nearly straight jaw line narrowing to a slim chin; the lower lip is set back under the
    // overhanging upper lip (the ventral rail steps up at the mouth, f ~0.62).
    // Cross-sections: square-ish skull with wide-set jaw rami at the back; widest at the orbits
    // (sculpted orbit domes on top of that); a rounded-trapezoid nasal region (narrow ridge, wide
    // at the upper-tooth level, narrower lower jaw); the muzzle widens again (pear from the front).
    const HK = [
      // f      uD      uV      w       shape
      [0.10, 0.146, -0.152, 0.102, { nT: 2.5, nB: 2.5, bias: 0.0, kb: 0.1, b0: 0.4, ds: 0.007 }],
      [0.14, 0.146, -0.153, 0.107, { nT: 2.6, nB: 2.4, bias: 0.04, kb: 0.15, b0: 0.3, e1a: 0.03, e1v: 0.45, e1s: 0.25, ds: 0.007 }],
      [0.18, 0.143, -0.141, 0.110, { nT: 2.7, nB: 2.4, bias: 0.1, kb: 0.2, b0: 0.2, e1a: 0.05, e1v: 0.42, e1s: 0.25, ds: 0.007 }],
      [0.22, 0.138, -0.129, 0.110, { nT: 2.8, nB: 2.3, bias: 0.15, kb: 0.28, b0: 0.08, e1a: 0.05, e1v: 0.42, e1s: 0.25, ds: 0.007 }],
      [0.265, 0.128, -0.119, 0.099, { nT: 2.7, nB: 2.3, bias: 0.1, kb: 0.3, b0: 0.05, e1a: 0.02, e1v: 0.42, e1s: 0.25, ds: 0.007 }],
      [0.315, 0.1135, -0.109, 0.085, { nT: 2.5, nB: 2.3, bias: 0.0, kt: 0.1, t0: 0.35, kb: 0.3, b0: 0.08, ds: 0.007 }],
    ];
    for (const [f, ud, uv, w, o] of HK) k.push(headK(f, ud, uv, w, o));
    // muzzle region (union rings, see muzzleSec): keys only carry the rails (dorsal line, union
    // bottom), ring spacing and U's shape (the union replaces the keyed section from MZ_F0 on)
    const mzKey = (f, ds) => {
      const m = muzzleSec(f), U = m.U;
      k.push(headK(f, m.top, m.bot, U.lat, { nT: U.nT, nB: U.nB, bias: U.bias, kt: U.kt, t0: U.t0, kb: U.kb, b0: U.b0, ds }));
    };
    const dsAt = (f) => tabS([[0.38, 0.007], [0.45, 0.006], [0.50, 0.005], [0.55, 0.0045], [0.585, 0.004], [0.61, 0.0035], [0.63, 0.003]], f);
    for (let f = MZ_F0; f < 0.6375; f += 0.0125) mzKey(f, dsAt(f));
    for (let f = 0.64; f < 0.6555; f += 0.004) mzKey(f, 0.003);
    // tip: keys spaced by the angle of the dorsal rounding (all three roundings close at F_TIP)
    for (let i = 0; i <= 16; i++) {
      const th = 0.25 + (i / 16) * 1.25;
      const f = F_TR + (F_TIP - F_TR) * Math.pow(Math.sin(th), 2 / 2.5);
      if (f > 0.6575) mzKey(f, 0.003);
    }
    return k;
  }

  /** Build main-loft rings (side-view rails D/V -> planar rings containing +X). */
  function buildMainRings(M) {
    const keys = mainKeys();
    const nK = keys.length;
    const Dp = keys.map((k) => k.D), Vp = keys.map((k) => k.V);
    const S = {};
    for (const nm of SHAPE_KEYS.concat(['w', 'ds'])) S[nm] = keys.map((k) => k[nm]);
    // Dense sampling -> cumulative "ring budget" (outer side of bends gets enough rings).
    const SUB = 48, NS = (nK - 1) * SUB;
    const ts = [0], cum = [0];
    let pD = splineP(Dp, 0), pV = splineP(Vp, 0);
    for (let i = 1; i <= NS; i++) {
      const t = i / SUB;
      const D = splineP(Dp, t), V = splineP(Vp, t);
      const step = Math.max(distN(D, pD), distN(V, pV));
      cum.push(cum[i - 1] + step / splineS(S.ds, t - 0.5 / SUB));
      ts.push(t);
      pD = D; pV = V;
    }
    const nR = Math.max(4, Math.round(cum[NS]));
    const rings = [];
    let seg = 0, st = 0, prevC = null;
    for (let r = 0; r <= nR; r++) {
      const target = (r / nR) * cum[NS];
      while (seg < NS - 1 && cum[seg + 1] < target) seg++;
      const f = (target - cum[seg]) / Math.max(1e-9, cum[seg + 1] - cum[seg]);
      const t = lerp(ts[seg], ts[seg + 1], clamp(f, 0, 1));
      const D = splineP(Dp, t), V = splineP(Vp, t);
      const sp = {};
      for (const nm of SHAPE_KEYS) sp[nm] = splineS(S[nm], t);
      const w = splineS(S.w, t);
      const dz = D[0] - V[0], dy = D[1] - V[1], dl = Math.hypot(dz, dy);
      const h = dl / 2;
      sp.top = sp.bot = h; sp.lat = sp.med = w;
      const c = [0, (D[1] + V[1]) / 2, (D[0] + V[0]) / 2];
      const B = [0, dy / dl, dz / dl];        // ring up axis (towards D)
      const A = [1, 0, 0];                    // side axis
      const T = [0, -B[2], B[1]];             // = A x B (forward along the loft)
      if (prevC) st += 0.5 * (distN(D, rings[r - 1].D) + distN(V, rings[r - 1].V));
      const ring = { t, D, V, c, A, B, T, sp, st, w, h };
      // muzzle rings: outline = union of U and L about the ring centre (head frame)
      const hz = c[2] - HB[0], hy = c[1] - HB[1];
      const fh = (hz * HF[0] + hy * HF[1]) / (HF[0] * HF[0] + HF[1] * HF[1]), uh = (hz * HU[0] + hy * HU[1]) / (HU[0] * HU[0] + HU[1] * HU[1]);
      if (fh >= MZ_F0 && fh < 1) {
        // (polar origin inside both bodies, on L's widest level: the union of two star-shaped
        // sections about a common point is star-shaped, so the crease is a clean concave corner
        // even where the lower lip tucks in under the overhanging upper lip)
        const ms = muzzleSec(fh), uo = ms.L ? clamp(ms.L.c, ms.U.c - 0.8 * ms.U.bot, ms.U.c + 0.5 * ms.U.top) : ms.U.c;
        ring.fh = fh; ring.ms = ms; ring.mz = muzzlePolar(ms, uo); ring.mzOff = uo - uh;
      }
      rings.push(ring);
      prevC = c;
    }
    return { rings, keys };
  }

  /* ===================================================================== */
  /* HEAD SCULPT: smooth displacement field in the head frame               */
  /* ===================================================================== */
  // The main loft gives the head its overall profile and cross-sections; this layer adds the local
  // anatomy: orbit domes and brows, frontal lump, cheek (masseter), the mandible's posterior border
  // with the hollow behind it, the jowl at the jaw angle, the throatlatch notch, the channel between
  // the mandible rami, the mouth crease with the upper-lip roll over it, lower lip and chin, and the
  // nostril slits with their raised margins. Every term is a smooth bump / crease applied along the
  // pre-sculpt surface normal, small against its own width and the local curvature radius, so the
  // surface stays manifold and free of self-intersection. Coordinates: f (head forward), u (head
  // up), ax = |x|; the normal in the head frame (nf, nu, nx), nx > 0 = outward on the own side.
  const H3m = [0, HB[1], HB[0]], F3m = [0, HF[1], HF[0]], U3m = [0, HU[1], HU[0]];
  const toHead = (p) => { const d = sub3(p, H3m); return [dot3(d, F3m), dot3(d, U3m), p[0]]; };
  const fromHead = (f, u, x) => [x, H3m[1] + f * F3m[1] + u * U3m[1], H3m[2] + f * F3m[2] + u * U3m[2]];
  const gau = (z) => Math.exp(-z * z);
  /** Distance from point q to a polyline (arrays of equal dimension). */
  function polyDist(pts, q) {
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      let ab = 0, aq = 0;
      for (let k = 0; k < q.length; k++) { ab += sq(b[k] - a[k]); aq += (q[k] - a[k]) * (b[k] - a[k]); }
      const t = clamp(aq / Math.max(ab, 1e-12), 0, 1);
      let d = 0;
      for (let k = 0; k < q.length; k++) d += sq(q[k] - (a[k] + (b[k] - a[k]) * t));
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }
  // Mouth corner (the mouth line itself comes from the muzzle union: CREASE3 in createGiraffe)
  const CREASE_F0 = 0.488;
  // Mandible: posterior border of the ramus (angle -> condyle) and the hollow behind it.
  const JAWBORDER = [[0.128, -0.163], [0.104, -0.145], [0.09, -0.115], [0.084, -0.08], [0.086, -0.045], [0.094, -0.02]];
  const JAWHOLLOW = JAWBORDER.map(([f, u], i) => [f - 0.03 + 0.006 * (i / 5), u - 0.004]);

  /** Displacement (m, along the outward normal) at head-frame point (f, u, ax), normal (nf, nu, nx). */
  function headSculpt(f, u, ax, nf, nu, nx, ctx) {
    if (f < -0.12 || f > 0.72 || u < -0.32) return 0;
    const side = sstep(0.15, 0.55, nx);                 // lateral surfaces
    const top = sstep(0.25, 0.7, nu), bottom = sstep(0.2, 0.65, -nu);
    const E = ctx.eye;                                   // eye (f, u)
    let d = 0;
    // --- orbit: rounded bulge carrying the eye, a soft brow above it, hollows around ---
    d += 0.010 * gau((f - E[0]) / 0.048) * gau((u - E[1]) / 0.042) * side;
    d += 0.005 * gau((f - E[0] + 0.012) / 0.05) * gau((u - E[1] - 0.05) / 0.02) * sstep(-0.1, 0.35, nx);
    d -= 0.004 * gau((f - E[0] + 0.075) / 0.03) * gau((u - E[1] - 0.02) / 0.035) * side;   // temporal hollow
    d -= 0.006 * gau((f - E[0] - 0.09) / 0.035) * gau((u - E[1] + 0.03) / 0.05) * side;    // face narrows in front
    d -= 0.003 * gau((f - E[0] - 0.035) / 0.03) * gau((u - E[1] + 0.065) / 0.02) * side;   // below the eye
    // --- frontal (median) lump between / just in front of the eyes ---
    d += 0.008 * gau((f - 0.255) / 0.035) * gau(ax / 0.028) * top;
    // --- cheek (masseter) below the eye ---
    d += 0.008 * gau((f - 0.175) / 0.055) * gau((u + 0.068) / 0.04) * side;
    // --- mandible: posterior border ridge, hollow behind it, jowl at the angle ---
    const jb = polyDist(JAWBORDER, [f, u]), jh = polyDist(JAWHOLLOW, [f, u]);
    d += 0.0035 * gau(jb / 0.012) * side;
    d -= 0.007 * gau(jh / 0.016) * sstep(-0.2, 0.4, nx);
    d += 0.005 * gau((f - 0.12) / 0.035) * gau((u + 0.155) / 0.025) * sstep(0.0, 0.5, 0.5 * nx - 0.85 * nu);
    // --- throatlatch notch: the throat meets the head behind the jaw angle ---
    d -= 0.008 * gau((f - 0.058) / 0.022) * gau((u + 0.14) / 0.024) * sstep(-0.3, 0.2, -nu - 0.3 * nf);
    // --- channel between the mandible rami (seen from below), the rami a little rounded out ---
    d -= 0.0075 * gau(ax / 0.024) * sstep(0.1, 0.19, f) * sstep(0.5, 0.34, f) * bottom;
    d += 0.002 * gau((ax - 0.045) / 0.014) * sstep(0.12, 0.2, f) * sstep(0.48, 0.34, f) * bottom;
    // --- mouth: a soft groove along the mouth line (the concave crease itself is the union of the
    // two muzzle bodies), a small commissure pit at the corner ---
    if (f > 0.42 && ctx.crease) {
      const dc = polyDist(ctx.crease, [f, u, ax]);
      d -= 0.0016 * gau(dc / 0.0032) * sstep(CREASE_F0 - 0.006, CREASE_F0 + 0.012, f);
      const C0 = ctx.corner;
      d -= 0.0028 * gau(Math.hypot(f - C0[0] + 0.004, u - C0[1] + 0.0025) / 0.0065) * side;
      // nostrils: indented slit with a raised muscular margin (difference of gaussians)
      if (ctx.nostril) {
        const dn = polyDist(ctx.nostril, [f, u, ax]);
        d += 0.0048 * gau(dn / 0.0105) - 0.0085 * gau(dn / 0.0048);
      }
    }
    return d;
  }

  /* ===================================================================== */
  /* LEG / TAIL / small lofts (3D centre line + 4-extent sections)         */
  /* ===================================================================== */
  // station: { c:[x,y,z], fr, bk, lat, med, (shape keys), ds, att }
  function LS(c, fr, bk, lat, med, o) { return Object.assign({ c, fr, bk, lat, med, ds: 0.03, att: 1 }, SHAPE_DEF, { nT: 2.2, nB: 2.2 }, o || {}); }

  function frontLegStations() {
    return [
      LS([0.215, 2.78, 0.53], 0.09, 0.09, 0.05, 0.05, { ds: 0.05, att: 0.25 }),
      LS([0.250, 2.56, 0.63], 0.19, 0.17, 0.085, 0.08, { ds: 0.05, att: 0.55 }),
      LS([0.278, 2.25, 0.73], 0.215, 0.235, 0.10, 0.09, { ds: 0.045, att: 0.9 }),
      LS([0.292, 1.98, 0.715], 0.17, 0.215, 0.098, 0.09, { ds: 0.04 }),
      LS([0.298, 1.79, 0.68], 0.125, 0.15, 0.088, 0.08, { ds: 0.032 }),
      LS([0.300, 1.63, 0.665], 0.097, 0.115, 0.08, 0.072, { ds: 0.03, kb: 0.15, b0: 0.3 }),
      LS([0.300, 1.40, 0.675], 0.074, 0.068, 0.065, 0.059, { ds: 0.035, nB: 2.1 }),
      LS([0.295, 1.13, 0.690], 0.055, 0.054, 0.053, 0.049, { ds: 0.03, kb: 0.1 }),
      LS([0.290, 0.99, 0.700], 0.062, 0.067, 0.066, 0.06, { ds: 0.014, nT: 2.7, nB: 2.6 }),
      LS([0.290, 0.88, 0.703], 0.049, 0.055, 0.048, 0.045, { ds: 0.02, nT: 2.4, kb: 0.15 }),
      LS([0.290, 0.62, 0.705], 0.046, 0.052, 0.042, 0.041, { ds: 0.035, nT: 2.5, kb: 0.25, b0: 0.2 }),
      LS([0.290, 0.37, 0.705], 0.047, 0.055, 0.044, 0.043, { ds: 0.025, nT: 2.4, kb: 0.2, b0: 0.2 }),
      LS([0.290, 0.275, 0.700], 0.054, 0.067, 0.059, 0.057, { ds: 0.014, nT: 2.3 }),
      LS([0.290, 0.18, 0.745], 0.043, 0.046, 0.043, 0.043, { ds: 0.014 }),
      LS([0.290, 0.105, 0.795], 0.051, 0.05, 0.055, 0.055, { ds: 0.014 }),
      LS([0.290, 0.06, 0.805], 0.048, 0.044, 0.05, 0.05, { ds: 0.014 }),
    ];
  }
  function hindLegStations() {
    return [
      LS([0.17, 2.50, -0.86], 0.15, 0.15, 0.07, 0.07, { ds: 0.05, att: 0.3 }),
      LS([0.235, 2.30, -0.875], 0.24, 0.28, 0.112, 0.10, { ds: 0.045, att: 0.7 }),
      LS([0.272, 2.05, -0.85], 0.27, 0.315, 0.118, 0.10, { ds: 0.04, nT: 2.3, nB: 2.3 }),
      LS([0.292, 1.83, -0.80], 0.258, 0.27, 0.108, 0.095, { ds: 0.035, nT: 2.3, nB: 2.3 }),
      LS([0.302, 1.64, -0.78], 0.232, 0.21, 0.094, 0.085, { ds: 0.03, kt: 0.1, t0: 0.5, kb: 0.1 }),
      LS([0.298, 1.47, -0.80], 0.14, 0.17, 0.079, 0.071, { ds: 0.03, kb: 0.3, b0: 0.2 }),
      LS([0.290, 1.30, -0.86], 0.085, 0.105, 0.06, 0.055, { ds: 0.03, kb: 0.5, b0: 0.15 }),
      // lower gaskin: tibia in front, the Achilles tendon a narrow cord behind (concave back line)
      LS([0.280, 1.15, -0.925], 0.066, 0.078, 0.047, 0.044, { ds: 0.024, kb: 0.62, b0: 0.05 }),
      // point of hock (calcaneal tuber): sharp rear prominence, then the back steps in
      LS([0.272, 1.05, -0.958], 0.06, 0.11, 0.057, 0.055, { ds: 0.012, nT: 2.5, nB: 1.75, kb: 0.5, b0: 0.25 }),
      LS([0.271, 0.99, -0.964], 0.058, 0.08, 0.056, 0.054, { ds: 0.012, nT: 2.5, nB: 2.2, kb: 0.3, b0: 0.2 }),
      LS([0.270, 0.93, -0.966], 0.05, 0.062, 0.048, 0.046, { ds: 0.02, nT: 2.4, kb: 0.15 }),
      LS([0.270, 0.62, -0.955], 0.045, 0.05, 0.04, 0.04, { ds: 0.035, nT: 2.5, kb: 0.25, b0: 0.2 }),
      LS([0.270, 0.37, -0.940], 0.046, 0.053, 0.042, 0.042, { ds: 0.025, nT: 2.4, kb: 0.2, b0: 0.2 }),
      LS([0.270, 0.275, -0.935], 0.053, 0.066, 0.058, 0.056, { ds: 0.014, nT: 2.3 }),
      LS([0.270, 0.18, -0.890], 0.042, 0.045, 0.042, 0.042, { ds: 0.014 }),
      LS([0.270, 0.105, -0.845], 0.05, 0.05, 0.055, 0.055, { ds: 0.014 }),
      LS([0.270, 0.06, -0.835], 0.047, 0.044, 0.05, 0.05, { ds: 0.014 }),
    ];
  }
  function tailStations() {
    const r = (c, rad, o) => LS(c, rad, rad, rad, rad, Object.assign({ nT: 2, nB: 2, ds: 0.03 }, o));
    return [
      r([0, 2.37, -1.00], 0.06, { att: 0 }),
      r([0, 2.445, -1.095], 0.048, { att: 0.4 }),
      r([0, 2.415, -1.16], 0.038, { att: 1 }),
      r([0, 2.31, -1.195], 0.031),
      r([0, 2.16, -1.21], 0.027),
      r([0, 1.86, -1.255], 0.022),
      r([0, 1.56, -1.278], 0.018),
      r([0, 1.30, -1.289], 0.015),
      r([0, 1.20, -1.29], 0.012),
    ];
  }

  /** Sample a 3D-centre-line loft into rings with rotation-minimizing-ish frames. */
  function buildLoftRings(stations, sideRef, dsScale) {
    dsScale = dsScale || 1;   // >1 = coarser ring spacing (triangle budget)
    const n = stations.length;
    const cs = stations.map((s) => s.c);
    const scal = {};
    const names = SHAPE_KEYS.concat(['fr', 'bk', 'lat', 'med', 'ds', 'att']);
    for (const nm of names) scal[nm] = stations.map((s) => s[nm]);
    const SUB = 40, NS = (n - 1) * SUB;
    const ts = [0], cum = [0], arc = [0];
    let prev = splineP(cs, 0);
    for (let i = 1; i <= NS; i++) {
      const t = i / SUB, c = splineP(cs, t);
      const d = distN(c, prev);
      cum.push(cum[i - 1] + d / (dsScale * splineS(scal.ds, t - 0.5 / SUB)));
      arc.push(arc[i - 1] + d);
      ts.push(t);
      prev = c;
    }
    const nR = Math.max(3, Math.round(cum[NS]));
    const rings = [];
    let seg = 0;
    for (let r = 0; r <= nR; r++) {
      const target = (r / nR) * cum[NS];
      while (seg < NS - 1 && cum[seg + 1] < target) seg++;
      const f = clamp((target - cum[seg]) / Math.max(1e-9, cum[seg + 1] - cum[seg]), 0, 1);
      const t = lerp(ts[seg], ts[seg + 1], f);
      const st = lerp(arc[seg], arc[seg + 1], f);
      const c = splineP(cs, t);
      const e = 1e-3;
      const T = norm3(sub3(splineP(cs, Math.min(n - 1, t + e)), splineP(cs, Math.max(0, t - e))));
      let B = cross3(T, sideRef);                // front axis (T x side)
      if (len3(B) < 1e-4) B = cross3(T, [0, 0, 1]);
      B = norm3(B);
      const A = cross3(B, T);                     // side axis
      const sp = {};
      for (const nm of SHAPE_KEYS) sp[nm] = splineS(scal[nm], t);
      sp.top = splineS(scal.fr, t); sp.bot = splineS(scal.bk, t);
      sp.lat = splineS(scal.lat, t); sp.med = splineS(scal.med, t);
      rings.push({ t, c, T, A, B, sp, st, att: clamp(splineS(scal.att, t), 0, 1), ds: splineS(scal.ds, t) });
    }
    return { rings };
  }

  /** Ring vertex positions for a loft ring (M around). */
  function ringVerts(ring, M) {
    const out = [];
    for (let j = 0; j < M; j++) {
      const ab = ringShape((j / M) * Math.PI * 2, ring.sp);
      out.push(add3(ring.c, add3(mul3(ring.A, ab[0]), mul3(ring.B, ab[1]))));
    }
    return out;
  }
  /** Rounded end cap rings: scale the end ring towards its centre while advancing along dir. */
  function capRings(ring, verts, dir, len, steps, lift) {
    const out = [];
    for (let k = 1; k <= steps; k++) {
      const a = (k / (steps + 0.6)) * Math.PI * 0.5;
      const s = Math.cos(a), d = Math.sin(a) * len;
      const shift = add3(mul3(dir, d), lift ? mul3(lift, Math.sin(a) * Math.sin(a)) : [0, 0, 0]);
      out.push(verts.map((v) => add3(add3(ring.c, mul3(sub3(v, ring.c), s)), shift)));
    }
    const pole = add3(add3(ring.c, mul3(dir, len)), lift || [0, 0, 0]);
    return { rings: out, pole };
  }

  /* ===================================================================== */
  /* Hair textures (procedural canvas)                                     */
  /* ===================================================================== */
  function hairTexture(THREE, kind) {
    const W = 128, H = 256;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.clearRect(0, 0, W, H);
    const rnd = G.util.mulberry32(kind === 'tuft' ? 913 : 271);
    g.lineCap = 'round';
    if (kind === 'tuft') {
      // long strands of varied length (thinning towards the tip)
      for (let i = 0; i < 420; i++) {
        const x0 = rnd() * W;
        const L = H * (0.45 + 0.55 * Math.pow(rnd(), 0.6));
        const wv = (rnd() - 0.5) * 16;
        const grey = Math.floor(180 + 75 * rnd());
        g.strokeStyle = 'rgba(' + grey + ',' + grey + ',' + grey + ',' + (0.55 + 0.45 * rnd()).toFixed(2) + ')';
        g.lineWidth = 0.8 + 1.4 * rnd();
        g.beginPath();
        g.moveTo(x0, 0);
        g.bezierCurveTo(x0 + wv * 0.3, L * 0.35, x0 + wv, L * 0.7, x0 + wv * 1.4, L);
        g.stroke();
      }
    } else {
      // stiff brush (mane): dense fine hairs of nearly even length; the last 15% of each hair is
      // fainter, so the top edge is a soft fringe instead of a sawtooth
      for (let i = 0; i < 1500; i++) {
        const x0 = rnd() * W;
        const L = H * (0.68 + 0.32 * Math.sqrt(rnd()));
        const wv = (rnd() - 0.5) * 5;
        const grey = Math.floor(125 + 130 * Math.pow(rnd(), 0.7));
        const c = 'rgba(' + grey + ',' + grey + ',' + grey + ',';
        g.lineWidth = 0.7 + 1.0 * rnd();
        g.strokeStyle = c + (0.7 + 0.3 * rnd()).toFixed(2) + ')';
        g.beginPath(); g.moveTo(x0, 0); g.quadraticCurveTo(x0 + wv * 0.3, L * 0.45, x0 + wv * 0.8, L * 0.85); g.stroke();
        g.strokeStyle = c + '0.45)';
        g.beginPath(); g.moveTo(x0 + wv * 0.8, L * 0.85); g.lineTo(x0 + wv, L); g.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  /** Eyeball texture (equirectangular, SphereGeometry UVs; the eye axis +Z is at u = 0.25, v = 0.5):
   *  a large, very dark brown iris with radial fibres, a warmer ring around the pupil and a darker
   *  limbus, and a near-black horizontal oval pupil; dark brown conjunctiva in the corners. */
  function eyeTexture(THREE) {
    const W = 256, H = 128;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const img = g.createImageData(W, H), d = img.data;
    const rnd = G.util.mulberry32(17);
    const NF = 90, fib = [];
    for (let i = 0; i < NF; i++) fib.push(rnd());
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const phi = ((x + 0.5) / W) * Math.PI * 2, th = ((y + 0.5) / H) * Math.PI;
        const dx = -Math.cos(phi) * Math.sin(th), dy = Math.cos(th), dz = Math.sin(phi) * Math.sin(th);
        const ang = Math.acos(clamp(dz, -1, 1));
        let r = 30, gg = 21, b = 16;                       // sclera (hardly ever visible): dark
        if (ang < 1.25) {                                   // the iris fills the whole lid aperture
          const t = ang / 1.25;
          const az = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) * NF;
          const k0 = Math.floor(az) % NF, k1 = (k0 + 1) % NF, fa = az - Math.floor(az);
          const fibre = 0.8 + 0.4 * lerp(fib[k0], fib[k1], fa);
          let v = fibre * (0.78 + 0.42 * Math.exp(-sq((t - 0.33) / 0.13)));
          v *= 1 - 0.5 * sstep(0.85, 1.0, t);              // limbal ring (hidden under the lids)
          r = 82 * v; gg = 53 * v; b = 32 * v;
          const pe = Math.hypot(dx / 0.42, dy / 0.17);       // horizontal oval pupil
          const pp = sstep(1.0, 0.84, pe);
          r = lerp(r, 4, pp); gg = lerp(gg, 3, pp); b = lerp(b, 3, pp);
        }
        const o = 4 * (y * W + x);
        d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  /* ===================================================================== */
  /* G.createGiraffe                                                       */
  /* ===================================================================== */
  G.createGiraffe = function (opts) {
    opts = opts || {};
    const THREE = window.THREE;
    const rig = G.buildRig();
    const BI = rig.index;
    const RW = (n) => rig.restWorld[n].toArray();
    const LM = G.LANDMARKS;
    const mirrorBone = rig.list.map((b, i) => {
      const nm = b.name;
      if (nm.endsWith('_L')) return BI[nm.slice(0, -2) + '_R'];
      if (nm.endsWith('_R')) return BI[nm.slice(0, -2) + '_L'];
      return i;
    });
    const one = (name) => [[BI[name], 1]];
    const H3 = [0, HB[1], HB[0]], F3 = [0, HF[1], HF[0]], U3 = [0, HU[1], HU[0]];
    const headFU = (p) => { const d = sub3(p, H3); return [dot3(d, F3), dot3(d, U3)]; };
    const headDbg = {};

    /* ---------------- main loft rings & spine chain ---------------- */
    // Trunk and neck rings have MT vertices; from the upper neck on (within RING_SPLIT m of the head
    // bone) MM, so the head is tessellated finely; the two counts are zipped together (zipRings).
    const MT = 64, MM = 96, RING_SPLIT = 0.55;
    const main = buildMainRings(MM);
    const mainLoft = { rings: main.rings };
    const ringSplit = main.rings.findIndex((r) => len3(sub3(r.c, H3m)) < RING_SPLIT);
    const mainPhi = [];
    // Head ring vertices are spaced by arc length (weighted by a density that is higher along the
    // mouth crease and around the nostrils, so those small features are resolved without
    // aliasing), symmetric about the midline (j and M - j mirror each other).
    const ringPt = (r, phi) => {
      if (r.mz) {
        // muzzle ring: polar union outline (head up = ring B for head rings)
        const th = phi <= Math.PI ? phi : 2 * Math.PI - phi, rr = polarAt(r.mz.r, th);
        return add3(r.c, add3(mul3(r.A, (phi <= Math.PI ? 1 : -1) * rr * Math.sin(th)), mul3(r.B, r.mzOff + rr * Math.cos(th))));
      }
      const ab = ringShape(phi, r.sp);
      return add3(r.c, add3(mul3(r.A, ab[0]), mul3(r.B, ab[1])));
    };
    // crease (mouth line) point of a muzzle ring, head frame (f, u, x)
    const creaseOf = (r) => (r.mz && r.mz.crease ? [r.fh, r.mz.crease.u, r.mz.crease.x] : null);
    const ringDensity = (p, r) => {
      const h = toHead(p), f = h[0], u = h[1], ax = Math.abs(h[2]);
      if (f < 0.4) return 1;
      let rho = 1;
      const cr = creaseOf(r);
      if (cr) rho += 1.3 * gau(Math.hypot(u - cr[1], ax - cr[2]) / 0.011) * sstep(0.455, 0.475, f) * (1 - sstep(0.652, F_LF, f));
      rho += 0.7 * sstep(0.575, 0.6, f) * (1 - sstep(0.655, 0.67, f)) * sstep(0.0, 0.03, u) * gau((ax - 0.03) / 0.025);
      return rho;
    };
    const NSAMP = 480;
    /** Weighted arc length over the half ring (phi 0..pi) and where the side passes the crease. */
    const ringArc = (r) => {
      const cum = [0];
      let prev = ringPt(r, 0);
      for (let k = 1; k <= NSAMP; k++) {
        const p = ringPt(r, (k / NSAMP) * Math.PI);
        cum.push(cum[k - 1] + len3(sub3(p, prev)) * ringDensity(lerp3(p, prev, 0.5), r));
        prev = p;
      }
      let sc = -1;
      if (r.mz && r.mz.crease) {
        const x = (r.mz.crease.th / Math.PI) * NSAMP, k = Math.min(NSAMP - 1, Math.floor(x));
        sc = lerp(cum[k], cum[k + 1], x - k);
      }
      return { cum, sc, f: toHead(r.c)[0] };
    };
    // The vertex row CJ runs exactly along the mouth crease (so the dark crease and the lips'
    // parting are the same on every ring: no stair-stepping)
    const CJ = (() => {
      let best = null;
      for (const r of main.rings) { const f = toHead(r.c)[0]; if (r.mz && r.mz.crease && (!best || Math.abs(f - 0.56) < Math.abs(best.f - 0.56))) best = { r, f }; }
      const a = ringArc(best.r);
      return Math.round((a.sc / a.cum[NSAMP]) * (MM / 2));
    })();
    const mainPts = main.rings.map((r, i) => {
      const M = i >= ringSplit ? MM : MT;
      const wB = i < ringSplit ? 0 : toHead(r.c)[0] > 0.12 ? 1 : sstep(RING_SPLIT, 0.3, len3(sub3(r.c, H3m)));
      const phis = [];
      for (let j = 0; j < M; j++) phis.push((j / M) * Math.PI * 2);
      if (wB > 0) {
        const { cum, sc, f } = ringArc(r);
        const half = M / 2, tot = cum[NSAMP];
        const al = sc > 0 ? sstep(0.476, 0.492, f) * (1 - sstep(0.638, 0.65, f)) : 0;
        let k = 0;
        for (let j = 0; j <= half; j++) {
          let tgt = (j / half) * tot;
          if (al > 0) tgt = lerp(tgt, j <= CJ ? (j / CJ) * sc : sc + ((j - CJ) / (half - CJ)) * (tot - sc), al);
          while (k < NSAMP - 1 && cum[k + 1] < tgt) k++;
          const fr = clamp((tgt - cum[k]) / Math.max(1e-12, cum[k + 1] - cum[k]), 0, 1);
          phis[j] = lerp(phis[j], ((k + fr) / NSAMP) * Math.PI, wB);
        }
        for (let j = half + 1; j < M; j++) phis[j] = 2 * Math.PI - phis[M - j];
      }
      mainPhi.push(phis);
      return phis.map((phi) => ringPt(r, phi));
    });
    /** Ray vs the main-loft grid (rings i0..i1 of the point array P): nearest hit point or null. */
    function rayGrid(P, i0, i1, o, d) {
      let bt = Infinity;
      for (let i = Math.max(0, i0); i < Math.min(P.length - 1, i1); i++) {
        const r0 = P[i], r1 = P[i + 1], M = r0.length;
        if (r1.length !== M) continue;
        for (let j = 0; j < M; j++) {
          const j1 = (j + 1) % M;
          for (const [A, B, C] of [[r0[j], r1[j], r0[j1]], [r0[j1], r1[j], r1[j1]]]) {
            const e1 = sub3(B, A), e2 = sub3(C, A), pv = cross3(d, e2), det = dot3(e1, pv);
            if (Math.abs(det) < 1e-12) continue;
            const inv = 1 / det, tv = sub3(o, A), uu = dot3(tv, pv) * inv;
            if (uu < 0 || uu > 1) continue;
            const qv = cross3(tv, e1), vv = dot3(d, qv) * inv;
            if (vv < 0 || uu + vv > 1) continue;
            const t = dot3(e2, qv) * inv;
            if (t > 0 && t < bt) bt = t;
          }
        }
      }
      return bt < Infinity ? madd3(o, d, bt) : null;
    }

    /* ---------------- mouth line (crease between the two muzzle bodies) ---------------- */
    // CREASE3: the crease on the left side in the head frame (f, u, |x|), from the mouth corner
    // forward and around the front of the lower lip to the midline. lipSide[i][j] = rL - rU at a
    // muzzle-ring vertex (> 0: on the lower lip / jaw body; used by the jaw weights).
    const CREASE3 = [];
    for (const r of main.rings) {
      const cr = creaseOf(r);
      if (cr && r.fh >= CREASE_F0 && r.fh <= F_LF) CREASE3.push(cr);
    }
    if (CREASE3.length) { const e = CREASE3[CREASE3.length - 1]; CREASE3.push([e[0] + 0.0015, e[1], 0]); }
    const lipSide = main.rings.map((r, i) => (r.mz && r.mz.rL ? mainPhi[i].map((phi) => {
      const th = phi <= Math.PI ? phi : 2 * Math.PI - phi, rl = polarAt(r.mz.rL, th);
      return rl > 0 ? rl - polarAt(r.mz.rU, th) : -1;
    }) : null));
    /** Distance (m) from head-frame point (f, u, ax) to the mouth line. */
    const creaseDist = (f, u, ax) => polyDist(CREASE3, [f, u, ax]);
    /** Mouth-line height u at f (flat past the ends). */
    const creaseU = (f) => {
      const C = CREASE3;
      if (f <= C[0][0]) return C[0][1];
      for (let i = 0; i + 1 < C.length; i++) if (f <= C[i + 1][0]) return lerp(C[i][1], C[i + 1][1], (f - C[i][0]) / Math.max(1e-9, C[i + 1][0] - C[i][0]));
      return C[C.length - 1][1];
    };
    /* ---------------- head sculpt (see headSculpt) ---------------- */
    const headRing0 = ringSplit;
    const muzzleRing0 = main.rings.findIndex((r, i) => i >= headRing0 && toHead(r.c)[0] > 0.5);
    {
      const nR = main.rings.length;
      // outward normals of the pre-sculpt grid (central differences along the ring and the loft)
      const nrm = [];
      for (let i = headRing0; i < nR; i++) {
        const row = [];
        for (let j = 0; j < MM; j++) {
          const ta = sub3(mainPts[Math.min(nR - 1, i + 1)][j], mainPts[i > headRing0 ? i - 1 : i][j]);
          const tb = sub3(mainPts[i][(j + 1) % MM], mainPts[i][(j + MM - 1) % MM]);
          row.push(norm3(cross3(ta, tb)));
        }
        nrm.push(row);
      }
      // nostril slits on the top-front of the muzzle, diverging backward / outward / upward: cast
      // from above-in-front onto the pre-sculpt surface (head frame points)
      const nostril = [];
      const nd = norm3(add3(mul3(U3m, -0.92), mul3(F3m, -0.4)));
      // (~6 cm long: from ~4.5 cm behind the front of the upper lip, 3 cm apart, back to ~8 cm apart)
      for (let k = 0; k <= 10; k++) {
        const t = k / 10;
        const f = lerp(0.647, 0.59, t), ax = lerp(0.015, 0.042, t) + 0.005 * Math.sin(Math.PI * t);
        const hit = rayGrid(mainPts, muzzleRing0, nR, madd3(fromHead(f, 0.0, ax), nd, -0.25), nd);
        if (hit) nostril.push(toHead(hit).map((v, q) => (q === 2 ? Math.abs(v) : v)));
      }
      const eyeH = toHead(LM.eye_L);
      const ctx = { eye: [eyeH[0], eyeH[1]], nostril: nostril.length > 4 ? nostril : null, crease: CREASE3, corner: CREASE3[0] };
      // Where the rings crowd together (the neck->head fan pivots about the throatlatch) the
      // displacement keeps only its in-plane part, so neighbouring rings can never cross.
      const disp = [];
      for (let i = headRing0; i < nR; i++) {
        const row = [], T = main.rings[i].T;
        for (let j = 0; j < MM; j++) {
          const p = mainPts[i][j], n = nrm[i - headRing0][j];
          const h = toHead(p);
          const sx = p[0] >= 0 ? 1 : -1;
          const dd = headSculpt(h[0], h[1], Math.abs(h[2]), dot3(n, F3m), dot3(n, U3m), n[0] * sx, ctx);
          if (!dd) { row.push(null); continue; }
          let gap = Infinity;
          if (i + 1 < nR) gap = Math.min(gap, dot3(sub3(mainPts[i + 1][j], p), T));
          if (i > headRing0) gap = Math.min(gap, dot3(sub3(p, mainPts[i - 1][j]), main.rings[i - 1].T));
          const v = mul3(n, dd);
          row.push(madd3(v, T, -dot3(v, T) * (1 - sstep(0.0015, 0.0045, gap))));
        }
        disp.push(row);
      }
      for (let i = headRing0; i < nR; i++) for (let j = 0; j < MM; j++) { const v = disp[i - headRing0][j]; if (v) mainPts[i][j] = add3(mainPts[i][j], v); }
      headDbg.nostril = nostril;
    }

    /* ---------------- eye placement (needed by the coat field) ---------------- */
    // Eye axis o (lateral, a little forward / up). The skin point lateral to the eye landmark is
    // found by a ray from the head midline; the eyeball centre sits EYE_SINK radii inside it along
    // o, so the large ball bulges well out of the side of the head (visible from the front too).
    const EYE_R = 0.029, EYE_SINK = 0.45;
    const eyeFrame = (() => {
      const o = norm3([0.82, 0.1, 0.56]);
      const up = norm3(sub3(U3, mul3(o, dot3(U3, o))));
      const hx = cross3(up, o);
      const eyeW = LM.eye_L;
      const inner = [0, eyeW[1], eyeW[2]], dRay = [1, 0, 0];
      let bt = Infinity;
      for (let i = 0; i + 1 < mainPts.length; i++) {
        const r0 = mainPts[i], r1 = mainPts[i + 1], M = r0.length;
        if (Math.abs(r0[0][1] - eyeW[1]) > 0.2 || Math.abs(r0[0][2] - eyeW[2]) > 0.2 || r1.length !== M) continue;
        for (let j = 0; j < M; j++) {
          const j1 = (j + 1) % M;
          for (const [A, B, C] of [[r0[j], r1[j], r0[j1]], [r0[j1], r1[j], r1[j1]]]) {
            const e1 = sub3(B, A), e2 = sub3(C, A), pv = cross3(dRay, e2), det = dot3(e1, pv);
            if (Math.abs(det) < 1e-12) continue;
            const inv = 1 / det, tv = sub3(inner, A), u = dot3(tv, pv) * inv;
            if (u < 0 || u > 1) continue;
            const qv = cross3(tv, e1), v = dot3(dRay, qv) * inv;
            if (v < 0 || u + v > 1) continue;
            const t = dot3(e2, qv) * inv;
            if (t > 0 && t < bt) bt = t;
          }
        }
      }
      const skinP = bt < Infinity ? madd3(inner, dRay, bt) : eyeW;
      return { o, up, hx, skinP, centre: madd3(skinP, o, -EYE_SINK * EYE_R) };
    })();
    const EYE_C = eyeFrame.centre;
    const spineNames = ['hips', 'spine', 'chest', 'neck1', 'neck2', 'neck3', 'neck4', 'head'];
    const spineWin = [0, 0.28, 0.26, 0.2, 0.15, 0.14, 0.13, 0.085];
    const spine = { bones: spineNames.map((n) => BI[n]), js: spineNames.map((n) => stationOf(mainLoft, RW(n))), win: spineWin };
    const spineW = (st) => chainWeights(spine, st);

    /* ---------------- appendage lofts ---------------- */
    const legDefs = [
      { name: 'frontL', st: frontLegStations(), bones: ['scapula_L', 'humerus_L', 'radius_L', 'metacarpus_L', 'pastern_L', 'hoof_L'], win: [0, 0.14, 0.09, 0.04, 0.035, 0.02] },
      { name: 'hindL', st: hindLegStations(), bones: ['femur_L', 'tibia_L', 'metatarsus_L', 'hpastern_L', 'hhoof_L'], win: [0, 0.11, 0.045, 0.035, 0.02] },
    ];
    const apps = [];
    for (const d of legDefs) {
      const loft = buildLoftRings(d.st, [1, 0, 0], 1.2);
      const ch = { bones: d.bones.map((n) => BI[n]), js: d.bones.map((n) => stationOf(loft, RW(n))), win: d.win };
      // the trunk follows the leg only around its root: fade out before the elbow / at the stifle
      const inflCut = d.name === 'frontL' ? ch.js[2] - 0.04 : ch.js[1] + 0.02;
      // The back of the limb next to the trunk (triceps behind the elbow / hamstrings under the
      // point of the buttock) is partly anchored to the trunk: share k of its weight with the body
      // chain on the rear side (normalized back coordinate n0..n1) above station s0, fading out by
      // s1. Spreads the shear of a strongly protracted (fore) / retracted (hind) limb over the
      // muscle instead of folding the skin at the limb-trunk junction.
      const rear = d.name === 'frontL'
        ? { k: 0.7, n0: 0.0, n1: 0.7, s0: ch.js[2] - 0.3, s1: ch.js[2] - 0.06 }
        : { k: 0.65, n0: 0.0, n1: 0.7, s0: ch.js[1] - 0.4, s1: ch.js[1] - 0.12 };
      apps.push({ name: d.name, loft, ch, mirror: true, M: 32, inflCut, rear: opts.rearAttach === false ? null : rear });
    }
    {
      const loft = buildLoftRings(tailStations(), [1, 0, 0]);
      const names = ['hips', 'tail1', 'tail2', 'tail3', 'tail4', 'tail5'];
      const ch = { bones: names.map((n) => BI[n]), js: names.map((n) => stationOf(loft, RW(n))), win: [0, 0.05, 0.07, 0.07, 0.07, 0.07] };
      // only the tail root drags the rump skin (the hanging tail lies against the buttocks)
      apps.push({ name: 'tail', loft, ch, mirror: false, M: 14, inflCut: ch.js[1] + 0.07 });
    }

    /** Attachment of a limb ring point to the limb (1) vs the trunk, from its front/back offset qb. */
    function rearAtt(app, r, qb) {
      const R = app.rear;
      if (!R || qb >= 0 || r.st >= R.s1) return r.att;
      return r.att * (1 - R.k * sstep(R.n0, R.n1, -qb / r.sp.bot) * sstep(R.s1, R.s0, r.st));
    }
    /** Influence of an appendage on a point near its root: returns {alpha, w} or null. */
    function appInfluence(app, p) {
      const R = app.loft.rings;
      let best = null, bestRho = 1.6;
      for (let i = 0; i < R.length; i++) {
        const r = R[i];
        if (r.att <= 0.001) continue;
        const d = sub3(p, r.c);
        const s = dot3(d, r.T);
        if (Math.abs(s) > r.ds * 0.75 + 0.01) continue;
        const qa = dot3(d, r.A), qb = dot3(d, r.B);
        const ea = qa >= 0 ? r.sp.lat : r.sp.med, eb = qb >= 0 ? r.sp.top : r.sp.bot;
        const rho = Math.sqrt(sq(qa / ea) + sq(qb / eb));
        if (rho < bestRho) { bestRho = rho; best = { r, s, qb }; }
      }
      if (!best) return null;
      const alpha = rearAtt(app, best.r, best.qb) * (1 - sstep(1.05, 1.6, bestRho)) * (1 - sstep(app.inflCut - 0.1, app.inflCut, best.r.st));
      if (alpha <= 0.001) return null;
      return { alpha, w: chainWeights(app.ch, best.r.st + best.s) };
    }
    /** Trunk-region weights for any point (main chain + leg/tail root influences). */
    function bodyWeights(p, stMain, skipApp) {
      let w = spineW(stMain);
      for (const app of apps) {
        if (app === skipApp) continue;
        const sides = app.mirror ? [1, -1] : [1];
        for (const sx of sides) {
          const q = sx > 0 ? p : [-p[0], p[1], p[2]];
          const inf = appInfluence(app, q);
          if (!inf) continue;
          const lw = sx > 0 ? inf.w : inf.w.map((e) => [mirrorBone[e[0]], e[1]]);
          w = mixW(w, lw, inf.alpha);
        }
      }
      return w;
    }
    /** Jaw share of the head weight (lower jaw below the lip line; soft over the cheek). */
    // Behind the mouth corner a soft split runs back over the cheek toward the jaw joint (the cheek
    // stretches over ~2-4 cm). In front of the corner the lips part along the mouth line: lipS (rL - rU
    // of the muzzle union at a loft vertex; > 0 = lower lip / jaw body) picks the side; the lips'
    // own soft tissue follows only partly near the line (the upper lip's edge droops with the jaw,
    // the lower lip lags), so the visible gap is a lens that grows from nothing at the corner to
    // LIP_GAP of the jaw's motion at the front, and the stretch is spread over ~2 cm of lip.
    const LIP_GAP = 0.3, LIP_W = 0.022;
    function jawShare(p, lipS) {
      const fu = headFU(p), f = fu[0], u = fu[1];
      if (f < -0.02) return 0;
      const u0 = CREASE3[0][1];
      const ubB = lerp(u0, -0.078, sstep(CREASE_F0, 0.15, f));
      const W = lerp(LIP_W, 0.045, sstep(CREASE_F0, 0.3, f));
      let j = sstep(ubB + W, ubB - W, u);
      if (f > CREASE_F0 - 0.02) {
        const ax = Math.abs(p[0]);
        const dc = creaseDist(f, u, ax);
        const eps = lerp(0.0012, 0.003, sstep(0.636, 0.656, f));  // (softer where the line wraps round the lower lip)
        const side = lipS === undefined || lipS === null ? 0 : sstep(-eps, eps, lipS);
        const base = 0.5 - 0.5 * LIP_GAP * sstep(CREASE_F0, CREASE_F0 + 0.06, f);
        const ramp = sstep(LIP_W, 0, dc);
        const jU = base * ramp * (1 - sstep(F_LF - 0.008, F_LF + 0.02, f));
        const jF = lerp(jU, 1 - base * ramp, side);
        j = lerp(j, jF, sstep(CREASE_F0 - 0.02, CREASE_F0, f));
      }
      return j * sstep(0.0, 0.13, f);
    }
    function withJaw(w, p, lipS) {
      const j = jawShare(p, lipS);
      if (j <= 0) return w;
      const hb = BI.head, out = [];
      for (const e of w) {
        if (e[0] === hb) { out.push([hb, e[1] * (1 - j)]); out.push([BI.jaw, e[1] * j]); } else out.push(e);
      }
      return out;
    }

    /* ---------------- coat field (global function of bind position) ---------------- */
    const stNeck1 = spine.js[3], stHead = spine.js[7];
    /** Head coat [cell, plain, tint, tone] in the head frame: small irregular low-contrast patches on
     *  the face, pale areas around the eyes / cheeks / lower jaw, muzzle fading to cream-tan. */
    function headCoat(p) {
      const fu = headFU(p), f = fu[0], u = fu[1];
      // cell size: ~6.5 cm behind the skull -> ~5 cm forehead -> ~4 cm on the nose
      let cell = lerp(0.068, 0.05, sstep(-0.04, 0.14, f));
      cell = lerp(cell, 0.041, sstep(0.24, 0.48, f));
      // face: buff/tan lines (low contrast), paler chestnut patches, slightly separated (irregular)
      const face = sstep(-0.02, 0.16, f);
      const nz = G.util.noise2(p[1] * 31 + p[0] * 17, p[2] * 31 - p[0] * 11) - 0.5;
      let tone = lerp(1.0, 0.25, face);
      let tint = lerp(0.1, 0.4, face);
      let plain = face * (0.14 + 0.2 * nz);
      // nose bridge: a little darker, very low contrast (uniform tan-brown)
      const bridge = sstep(0.24, 0.4, f) * (1 - sstep(0.5, 0.6, f)) * sstep(-0.02, 0.06, u);
      tone = lerp(tone, 0.14, bridge);
      tint = lerp(tint, 0.15, bridge);
      // cheeks / side of the face below the eye line: paler, patches fading
      const cheek = sstep(0.03, -0.06, u) * sstep(0.06, 0.18, f);
      plain = lerp(plain, 0.5 + 0.15 * nz, cheek);
      tint = lerp(tint, 0.5, cheek);
      tone = lerp(tone, 0.62, cheek);
      // lower jaw / chin: pale
      const jawp = sstep(-0.07, -0.11, u) * sstep(-0.02, 0.1, f);
      plain = lerp(plain, 0.74, jawp);
      tint = lerp(tint, 0.55, jawp);
      tone = lerp(tone, 0.72, jawp);
      // around the eye (lids included): soft tan, patches faded to low-contrast spots
      const de = Math.hypot(Math.abs(p[0]) - EYE_C[0], p[1] - EYE_C[1], p[2] - EYE_C[2]);
      const er = 1 - sstep(0.04, 0.075, de);
      plain = lerp(plain, 0.3, er);
      tint = lerp(tint, 0.1, er);
      tone = lerp(tone, 0.42, er);
      // eye ring + lids: an even mid-brown (no cream lines) right at the lid line, fading back into
      // the face within ~2 cm, so a lid (open or shut) reads as a soft brown skin fold and the dark
      // eyeball does not sit in a hard pale outline. (The lids lie at de ~ 29-31 mm.) The dark tint
      // reaches further out than the plainness, so the blend never passes through a pale, plain
      // but still light-tinted halo.
      const eiT = 1 - sstep(0.032, 0.06, de), eiP = 1 - sstep(0.03, 0.04, de);
      plain = lerp(plain, 0.95, eiP);
      tint = lerp(tint, -0.85, eiT);
      tone = lerp(tone, 0.0, eiP);
      // muzzle: patches fade out gradually into a pale cream-tan (top a little darker, lips paler)
      const mz = sstep(0.42, 0.6, f);
      const lips = sstep(0.0, -0.05, u);
      plain = lerp(plain, lerp(0.88, 0.97, lips), mz);
      tone = lerp(tone, lerp(0.34, 0.5, lips), mz);
      tint = lerp(tint, lerp(0.45, 0.55, lips), mz);
      return [cell, plain, tint, tone];
    }
    function coatAt(p, stMain) {
      const x = p[0], y = p[1], ax = Math.abs(x);
      // along the main chain
      let cell = 0.235;
      if (stMain > stNeck1 - 0.35) cell = lerp(0.235, 0.205, sstep(stNeck1 - 0.35, stNeck1 + 0.1, stMain));
      if (stMain > stNeck1 + 0.1) cell = lerp(0.205, 0.12, sstep(stNeck1 + 0.1, stHead - 0.1, stMain));
      let plain = 0, tint = 0, tone = 1;
      // trunk: slightly darker top line, paler lower flanks, plain-ish belly midline
      if (stMain < stNeck1) {
        tint = 0.14 * sstep(2.55, 1.95, y) - 0.12 * sstep(2.6, 2.95, y);
        plain = 0.65 * (1 - sstep(0.05, 0.2, ax)) * sstep(2.08, 1.86, y);
      }
      // head: blend in the head coat over the upper throat / poll
      if (stMain > stHead - 0.3) {
        const hw = sstep(stHead - 0.3, stHead + 0.02, stMain);
        const hc = headCoat(p);
        cell = lerp(cell, hc[0], hw);
        plain = lerp(plain, hc[1], hw);
        tint = lerp(tint, hc[2], hw);
        tone = lerp(tone, hc[3], hw);
      }
      // legs (only exist below the trunk): smaller patches downwards; below the carpus / hock the
      // spots shrink and fade gradually down the cannon into a warm, dusty off-white
      let legCell = lerp(0.235, 0.115, sstep(1.85, 1.02, y));
      legCell = lerp(legCell, 0.068, sstep(1.0, 0.45, y));
      if (legCell < cell) cell = legCell;
      plain = Math.max(plain, sstep(1.24, 0.3, y));
      tint = lerp(tint, 0.42, sstep(1.0, 0.45, y));
      tone = lerp(tone, 0.8, sstep(0.95, 0.4, y));
      tint = clamp(tint, -1, 1);
      // mouth crease: bare dark skin in the groove (tint < -1); it is also what fills the gap
      // between the lips when the jaw opens
      if (stMain > stHead - 0.3) {
        const fu = headFU(p);
        if (fu[0] > 0.44) {
          const kc = sstep(0.0036, 0.0016, creaseDist(fu[0], fu[1], Math.abs(p[0]))) * sstep(CREASE_F0 - 0.01, CREASE_F0 + 0.008, fu[0]);
          tint = lerp(tint, -2, kc);
          plain = lerp(plain, 1, kc);
        }
      }
      return [cell, clamp(plain, 0, 1), tint, clamp(tone, 0, 1)];
    }

    /* ================================================================== */
    /* Build the coat-covered skin (one merged SkinnedMesh)                */
    /* ================================================================== */
    const skin = new Part('skin');
    // --- main loft vertices ---
    const mainRingIdx = [];
    for (const r of main.rings) {
      const ids = [];
      const vw = spineW(r.st);
      for (let j = 0; j < mainPts[mainRingIdx.length].length; j++) {
        const p = mainPts[mainRingIdx.length][j];
        let w = bodyWeights(p, r.st, null);
        if (vw.some((e) => e[0] === BI.head)) w = withJaw(w, p, lipSide[mainRingIdx.length] ? lipSide[mainRingIdx.length][j] : undefined);
        ids.push(skin.vert(p, w, { coat: coatAt(p, r.st) }));
      }
      mainRingIdx.push(ids);
    }
    const mainV0 = 0;
    tube(skin, mainRingIdx.slice(0, ringSplit));
    zipRings(skin, mainRingIdx[ringSplit - 1], mainPhi[ringSplit - 1], mainRingIdx[ringSplit], mainPhi[ringSplit]);
    tube(skin, mainRingIdx.slice(ringSplit));
    // rounded caps (rump end and muzzle tip)
    function addCap(ringIdxArr, ring, dir, len, steps, isStart, lift) {
      const verts = ringIdxArr.map((i) => skin.p(i));
      const cap = capRings(ring, verts, dir, len, steps, lift);
      const rows = [];
      for (const rv of cap.rings) rows.push(rv.map((p, j) => skin.vert(p, skin.w[ringIdxArr[j]], { coat: skin.c(ringIdxArr[j]) })));
      const pw = skin.w[ringIdxArr[0]];
      const pole = skin.vert(cap.pole, isStart ? pw : withJaw(spineW(ring.st), cap.pole), { coat: coatAt(cap.pole, ring.st) });
      if (isStart) { tube(skin, rows.slice().reverse().concat([ringIdxArr])); fanStart(skin, pole, rows[rows.length - 1]); }
      else { tube(skin, [ringIdxArr].concat(rows)); fanEnd(skin, rows[rows.length - 1], pole); }
    }
    const r0 = main.rings[0], rN = main.rings[main.rings.length - 1];
    addCap(mainRingIdx[0], r0, mul3(r0.T, -1), 0.045, 4, true);
    addCap(mainRingIdx[mainRingIdx.length - 1], rN, rN.T, 0.0004, 2, false);
    const mainV1 = skin.count;

    // --- appendage lofts (legs mirrored, tail) ---
    const appRings = {};
    for (const app of apps) {
      const v0 = skin.count, i0 = skin.idx.length;
      const R = app.loft.rings, M = app.M;
      const rowsIdx = [];
      for (const r of R) {
        const ids = [];
        const lw = chainWeights(app.ch, r.st);
        for (const p of ringVerts(r, M)) {
          let w = lw;
          const att = rearAtt(app, r, dot3(sub3(p, r.c), r.B));
          if (att < 1) w = mixW(bodyWeights(p, stationOf(mainLoft, p), app), lw, att);
          let coat = coatAt(p, stationOf(mainLoft, p));
          if (app.name === 'tail') {
            const tl = clamp((2.42 - p[1]) / 1.1, 0, 1);
            coat = [lerp(0.14, 0.07, tl), lerp(coat[1], 0.35, sstep(0.1, 0.8, tl)), lerp(coat[2], -0.35, sstep(0.3, 1, tl)), lerp(coat[3], 0.55, sstep(0.3, 1, tl))];
          }
          ids.push(skin.vert(p, w, { coat }));
        }
        rowsIdx.push(ids);
      }
      tube(skin, rowsIdx);
      // caps at both ends (top buried in the trunk, bottom inside the hoof / tuft)
      const first = R[0], last = R[R.length - 1];
      const cs = capRings(first, rowsIdx[0].map((i) => skin.p(i)), mul3(first.T, -1), 0.03, 2);
      const ps = skin.vert(cs.pole, skin.w[rowsIdx[0][0]], { coat: skin.c(rowsIdx[0][0]) });
      const csRows = cs.rings.map((rv, k) => rv.map((p, j) => skin.vert(p, skin.w[rowsIdx[0][j]], { coat: skin.c(rowsIdx[0][j]) })));
      tube(skin, csRows.slice().reverse().concat([rowsIdx[0]]));
      fanStart(skin, ps, csRows[csRows.length - 1]);
      const ce = capRings(last, rowsIdx[rowsIdx.length - 1].map((i) => skin.p(i)), last.T, app.name === 'tail' ? 0.02 : 0.025, 2);
      const lastRow = rowsIdx[rowsIdx.length - 1];
      const ceRows = ce.rings.map((rv) => rv.map((p, j) => skin.vert(p, skin.w[lastRow[j]], { coat: skin.c(lastRow[j]) })));
      tube(skin, [lastRow].concat(ceRows));
      const pe = skin.vert(ce.pole, skin.w[lastRow[0]], { coat: skin.c(lastRow[0]) });
      fanEnd(skin, ceRows[ceRows.length - 1], pe);
      appRings[app.name] = rowsIdx;
      if (app.mirror) mirrorRange(skin, v0, skin.count, i0, skin.idx.length, mirrorBone);
    }

    /* ---------------- ears (left, mirrored) ---------------- */
    // Cupped leaf with some thickness, held sideways and drooping slightly: the back is
    // coat-coloured (tan, small faint patches), the inside pale cream with darker shading deep in
    // the cup and whiter hair along the rims, the tip a little darker.
    const earRim = [];   // left-ear rim samples for the inner hair fringe: {p, d (inward), uu}
    {
      const v0 = skin.count, i0 = skin.idx.length;
      const Bp = RW('ear_L'), Tp = RW('earTip_L');
      const eb = norm3(sub3(Tp, Bp));
      const e1 = norm3([eb[0], eb[1] - 0.32, eb[2]]);       // ~6 deg below horizontal
      const L = len3(sub3(Tp, Bp)) * 1.1;
      const fw = [0, -0.3, 1];
      const e2 = norm3(sub3(fw, mul3(e1, dot3(fw, e1))));   // concave (inner) side faces forward-down
      const e3 = cross3(e1, e2);
      const M = 24, NR = 24, rows = [];
      const ew = one('ear_L');
      const lerp4 = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
      const earCoat = (p, uu, ca, sa) => {
        const hc = coatAt(p, stHead + 0.05), kb = sstep(0.0, 0.3, uu);  // skull coat at the ear root
        const inner = s01((sa + 0.25) / 0.5) * sstep(0.02, 0.15, uu);
        const rim = Math.pow(Math.abs(ca), 1.6);
        const deep = Math.pow(1 - rim, 1.5) * (1 - 0.35 * sstep(0.4, 0.95, uu));
        const cO = [0.04, 0.74, 0.35, 0.25];  // back: buff-tan, a few small faint spots
        // inside: whitish hair along the rims, darker grey-brown skin / shading down the middle
        const cI = [0.042, 1.0, lerp(0.6, -0.6, deep), lerp(1.0, 0.3, deep)];
        let ce = lerp4(cO, cI, inner);
        const tip = sstep(0.76, 0.97, uu);
        ce = [ce[0], lerp(ce[1], 0.8, tip), lerp(ce[2], -0.6, tip), lerp(ce[3], 0.25, tip)];
        return lerp4(hc, ce, kb);
      };
      for (let k = 0; k <= NR; k++) {
        const u = lerp(-0.18, 0.985, k / NR);
        const uu = clamp(u, 0, 1);
        const W = u <= 0 ? 0.016 : 0.016 * sq(1 - uu) + 0.047 * Math.pow(Math.sin(Math.PI * Math.pow(uu, 0.8)), 0.85) * (1 - 0.15 * uu);
        const th = u <= 0 ? 0.018 : lerp(0.018, 0.0078, sstep(0.0, 0.35, uu)) * (1 - 0.45 * sstep(0.7, 1, uu));
        // rolled into a funnel at the base, opening into a cupped leaf toward the tip
        const cup = W * lerp(1.05, 0.44, sstep(0.05, 0.95, uu)) * sstep(-0.02, 0.1, uu);
        const c = add3(add3(add3(Bp, mul3(e1, u * L)), [0, -0.032 * uu * uu, 0]), mul3(e2, -0.45 * cup));
        const ids = [];
        for (let j = 0; j < M; j++) {
          const ps = (j / M) * Math.PI * 2;
          const ca = Math.cos(ps), sa = Math.sin(ps);
          const a = W * ca, b = th * sa + cup * ca * ca;
          const p = add3(c, add3(mul3(e3, a), mul3(e2, b)));
          ids.push(skin.vert(p, ew, { coat: earCoat(p, uu, ca, sa) }));
          if ((j === 0 || j === M / 2) && uu > 0.12 && uu < 0.9) {
            // inward = toward the leaf centre line and into the cup
            earRim.push({ p, d: norm3(add3(mul3(e3, -ca), mul3(e2, 0.6))), uu });
          }
        }
        rows.push(ids);
      }
      // vertex order runs from +e3 towards +e2; tube normal at psi=0 is T x e2 = e1 x e2 = e3 (outward).
      tube(skin, rows);
      const tipP = add3(add3(Bp, mul3(e1, 1.0 * L)), [0, -0.032, 0]);
      fanEnd(skin, rows[rows.length - 1], skin.vert(tipP, ew, { coat: [0.042, 0.8, -0.6, 0.25] }));
      const baseP = add3(Bp, mul3(e1, -0.22 * L));
      fanStart(skin, skin.vert(baseP, ew, { coat: coatAt(baseP, stHead + 0.05) }), rows[0]);
      mirrorRange(skin, v0, skin.count, i0, skin.idx.length, mirrorBone);
    }

    /* ---------------- ossicones (left, mirrored) ---------------- */
    // Skin-covered bony horns grafted onto the skull: the lowest rings follow the sculpted skull
    // surface (ray casts along the ossicone axis), so the base flares out in a concave fillet that
    // meets the skull tangentially (no intersection line); a short skirt continues just under the
    // skin and closes inside the head. Above the fillet the rings turn perpendicular to the axis;
    // the shaft tapers slightly, curves a little back, swells into a knob and closes in a dome. The
    // black hair tuft is built over the knob further down (ossicone tufts).
    const ossTips = [];
    {
      const v0 = skin.count, i0 = skin.idx.length;
      const Bp = LM.ossiconeBase_L, Tp = LM.ossiconeTip_L;
      const ax = norm3(sub3(Tp, Bp)), L = len3(sub3(Tp, Bp));
      const back = norm3(cross3([1, 0, 0], ax)); // points backward-ish (perpendicular to ax in sagittal plane)
      const side = norm3(cross3(ax, back));
      const M = 28, hw = one('head');
      const radial = (ps) => add3(mul3(side, Math.sin(ps)), mul3(back, -Math.cos(ps)));
      // shaft radius along the axis (fraction u = s / L): slight taper, swelling into the knob
      const SH = [[-0.3, 0.0236], [0.25, 0.0232], [0.45, 0.0219], [0.66, 0.0207], [0.78, 0.0212], [0.86, 0.0226], [0.9, 0.0231]];
      const UD = 0.9, RD = 0.0231, UT = UD + RD / L;          // dome start, radius, top (fractions)
      const rad = (u) => (u >= UD ? RD * Math.sqrt(Math.max(0, 1 - sq(((u - UD) * L) / RD))) : tabS(SH, u));
      const cen = (u) => add3(add3(Bp, mul3(ax, u * L)), mul3(back, -0.012 * sq(Math.max(0, u))));
      // skull height (axial coordinate s, m from Bp) under the point at distance rho in direction ps
      const iA = main.rings.findIndex((r) => len3(sub3(r.c, H3m)) < 0.3);
      let iB = iA;
      while (iB + 1 < main.rings.length && toHead(main.rings[iB + 1].c)[0] < 0.28) iB++;
      const skullS = (ps, rho) => {
        const o = add3(add3(Bp, mul3(ax, 0.12)), mul3(radial(ps), rho));
        const hit = rayGrid(mainPts, iA, iB + 1, o, mul3(ax, -1));
        return hit ? dot3(sub3(hit, Bp), ax) : null;
      };
      const R0 = 0.0236, RF = 0.019, HF = 0.03;               // shaft radius at the base, fillet extents
      const flare = (h) => R0 + RF * (1 - Math.sqrt(Math.max(0, 1 - sq(1 - clamp(h / HF, 0, 1)))));
      // ring specs: [height above the skull h (m) | null for flat rings, radius, flat axial s]
      const HS = [0, 0.0006, 0.0018, 0.0038, 0.0068, 0.011, 0.0165, 0.023, 0.03, 0.038, 0.047, 0.057];
      const psAt = (j) => (j / M) * Math.PI * 2;
      // skull heights per direction for every skull-following ring (and the skirt below it)
      const sk = HS.map((h) => { const r = flare(h); return Array.from({ length: M }, (_, j) => skullS(psAt(j), r)); });
      const skirtR = flare(0) + 0.0015, skS = Array.from({ length: M }, (_, j) => skullS(psAt(j), skirtR));
      for (const row of sk.concat([skS])) for (let j = 0; j < M; j++) if (row[j] === null) row[j] = row[(j + M - 1) % M] !== null ? row[(j + M - 1) % M] : 0;
      const S0 = Math.max(...sk[sk.length - 1]);              // the shaft above runs on flat rings
      const H1 = HS[HS.length - 1];
      const rowsP = [];                                       // ring point lists, bottom -> top
      // buried: a closing ring deep in the head, a wall, a skirt ~4 mm under the skin
      rowsP.push(Array.from({ length: M }, (_, j) => add3(add3(Bp, mul3(ax, sk[0][j] - 0.03)), mul3(radial(psAt(j)), R0 * 0.6))));
      rowsP.push(Array.from({ length: M }, (_, j) => add3(add3(Bp, mul3(ax, sk[0][j] - 0.012)), mul3(radial(psAt(j)), flare(0) - 0.002))));
      rowsP.push(Array.from({ length: M }, (_, j) => add3(add3(Bp, mul3(ax, skS[j] - 0.004)), mul3(radial(psAt(j)), skirtR))));
      // fillet + transition to flat rings
      HS.forEach((h, k) => {
        const wF = sstep(0.022, H1, h);
        rowsP.push(Array.from({ length: M }, (_, j) => {
          const sAx = lerp(sk[k][j] + h, S0 + h, wF);
          const r = lerp(flare(h), rad(sAx / L), sstep(HF, H1, h));
          return add3(add3(Bp, mul3(ax, sAx)), add3(mul3(back, -0.012 * sq(Math.max(0, sAx / L))), mul3(radial(psAt(j)), r)));
        }));
      });
      // shaft and knob (flat rings), dome
      const uS = [];
      for (const u of [0.36, 0.44, 0.52, 0.6, 0.67, 0.73, 0.79, 0.845, UD]) if (u * L > S0 + H1 + 0.006) uS.push(u);
      for (let k = 1; k <= 7; k++) uS.push(UD + (RD / L) * Math.sin((k / 8) * Math.PI * 0.5));
      for (const u of uS) rowsP.push(Array.from({ length: M }, (_, j) => add3(cen(u), mul3(radial(psAt(j)), rad(u)))));
      const ossCoat = (p, u) => {
        // match the skull's coat at the base, small patches up the shaft (darker, plain under the
        // black hair at the top)
        const ca = coatAt(p, stHead + 0.05), kb = sstep(0.05, 0.5, u), kt = sstep(0.46, 0.74, u);
        return [lerp(ca[0], 0.045, kb), lerp(lerp(ca[1], 0.1, kb), 0.85, kt), lerp(lerp(ca[2], 0.05, kb), -1, kt), lerp(lerp(ca[3], 0.55, kb), 0.0, kt)];
      };
      const rows = rowsP.map((rp) => rp.map((p) => skin.vert(p, hw, { coat: ossCoat(p, dot3(sub3(p, Bp), ax) / L) })));
      // winding: A = side, B = -back, T = ax
      const AxB = cross3(side, mul3(back, -1));
      const rr = dot3(AxB, ax) > 0 ? rows : rows.map((r) => r.slice().reverse());
      tube(skin, rr);
      fanEnd(skin, rr[rr.length - 1], skin.vert(cen(UT), hw, { coat: ossCoat(cen(UT), 1) }));
      const botC = add3(Bp, mul3(ax, Math.min(...sk[0]) - 0.035));
      fanStart(skin, skin.vert(botC, hw, { coat: coatAt(botC, stHead + 0.05) }), rr[0]);
      ossTips.push({ ax, rad, cen, side, back, L, UD, RD, UT });
      mirrorRange(skin, v0, skin.count, i0, skin.idx.length, mirrorBone);
    }

    /* ================================================================== */
    /* Hooves (cloven, two claws each)                                     */
    /* ================================================================== */
    const hoofPart = new Part('hooves');
    const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
    const CC = G.COAT_COLORS || {};
    const hoofBase = CC.hoof ? [CC.hoof.r, CC.hoof.g, CC.hoof.b] : lin(0x675b4d);
    const hoofDark = mul3(hoofBase, 0.72), hoofDust = lin(0x987f63);  // (dust: warm dry earth)
    {
      const v0 = hoofPart.count, i0 = hoofPart.idx.length;
      for (const [toeName, boneName] of [['toe_L', 'hoof_L'], ['htoe_L', 'hhoof_L']]) {
        const toe = RW(toeName);
        const Lh = 0.215, zMid = toe[2] - Lh / 2, cx = toe[0];
        const hw = one(boneName);
        // dark grey-brown horn (albedo ~0.11, not black), a little darker / fresher at the coronet,
        // dusty over the lower ~40% of the wall (relative to the local wall height) and toward the
        // toe, faint vertical growth streaks
        const hoofCol = (p) => {
          const f = clamp((p[2] - zMid) / (Lh / 2), -1, 1), y = p[1];
          const rel = y / lerp(0.042, 0.1, sq(s01((f + 1) / 2)));
          const streak = G.util.noise2(p[0] * 220 + p[2] * 140, y * 9);
          let c = lerp3(hoofBase, hoofDark, 0.45 * sstep(0.055, 0.1, y));
          c = mul3(c, 0.9 + 0.2 * streak);
          const dust = 0.72 * (1 - sstep(0.0, 0.42, rel)) + 0.3 * sstep(0.1, 1, f) * (1 - sstep(0.0, 0.075, y));
          return lerp3(c, hoofDust, clamp(dust * (0.75 + 0.5 * G.util.noise2(p[0] * 90, p[2] * 90)), 0, 0.85));
        };
        for (const side of [-1, 1]) {
          const ccx = cx + side * 0.037, Wc = 0.036, M = 24;
          const sole = [], top = [];
          for (let j = 0; j < M; j++) {
            const ps = (j / M) * Math.PI * 2;      // 0 = toe, +pi/2 = abaxial
            const c = Math.cos(ps), s = Math.sin(ps);
            const e = 2 / 2.5;
            let f = Math.sign(c) * Math.pow(Math.abs(c), e);
            let a = Math.sign(s) * Math.pow(Math.abs(s), e);
            a *= 1 - 0.5 * s01(f);                  // pointed toe
            if (a < 0) a *= 0.88;                   // straighter axial (cleft) side
            const x = ccx + side * (a * Wc) - side * 0.005 * sq(s01(f));
            const z = zMid + f * Lh / 2;
            sole.push([x, 0, z]);
            const hgt = lerp(0.042, 0.1, s01((f + 1) / 2) * s01((f + 1) / 2));
            const zt = z - Math.max(0, f + 0.2) * 0.058;
            top.push([ccx + (x - ccx) * 0.86, hgt, zt]);
          }
          const rows = [];
          // sole inset ring, rim, wall rings
          const solC = [ccx, 0, zMid];
          const ringsP = [];
          ringsP.push(sole.map((p) => [lerp(solC[0], p[0], 0.86), 0, lerp(solC[2], p[2], 0.86)]));
          ringsP.push(sole.map((p) => [p[0], 0.0, p[2]]));
          ringsP.push(sole.map((p) => [lerp(solC[0], p[0], 1.0) + side * 0.0, 0.004, p[2]]));
          const KW = 5;
          for (let k = 1; k <= KW; k++) {
            const t = k / KW;
            ringsP.push(sole.map((p, j) => {
              const q = lerp3(p, top[j], t);
              const out = norm3([q[0] - ccx, 0, (q[2] - zMid) * 0.4]);
              return add3(q, mul3(out, 0.003 * Math.sin(Math.PI * t)));
            }));
          }
          for (const rp of ringsP) rows.push(rp.map((p) => hoofPart.vert(p, hw, { col: hoofCol(p) })));
          // ring basis: vertex order toe -> abaxial(+side x); rings go upward (T = +y).
          // A x B with A = side*x, B = +z: side*(x cross z) = side*(-y). Outward needs A x B = T(+y) => reverse when side>0.
          const rr = side > 0 ? rows.map((r) => r.slice().reverse()) : rows;
          fanStart(hoofPart, hoofPart.vert([ccx, 0, zMid], hw, { col: hoofCol([ccx, 0, zMid]) }), rr[0]);
          tube(hoofPart, rr);
          const tc = top.reduce((s, p) => add3(s, p), [0, 0, 0]).map((v) => v / M);
          fanEnd(hoofPart, rr[rr.length - 1], hoofPart.vert(add3(tc, [0, 0.01, 0]), hw, { col: hoofCol(add3(tc, [0, 0.01, 0])) }));
        }
      }
      mirrorRange(hoofPart, v0, hoofPart.count, i0, hoofPart.idx.length, mirrorBone);
    }

    /* ================================================================== */
    /* Hair: mane + tail tuft (alpha cards), ossicone tufts (strands)      */
    /* ================================================================== */
    // coat material first: the mane samples its pattern (G.coatSampler)
    const maneDebug = [];
    const coatMat = typeof G.createCoatMaterial === 'function' ? G.createCoatMaterial({ seed: opts.seed }) : null;
    const cards = new Part('maneCards');
    const tuftCards = new Part('tuftCards');
    const strands = new Part('hairStrands');
    const tuftCol = lin(0x161210);
    // --- mane: a short, stiff, dense brush of hair (5-7 cm) along the dorsal midline (ring vertex
    // j = 0) from the poll to the withers. Like a real giraffe's, the hair carries the coat pattern:
    // chestnut tufts over the patches, pale buff over the cream lines (CPU port of the coat shader,
    // box-filtered over each card column, then tent-averaged over +-3 cm along the crest so the
    // bands have soft edges), pale parts a dull buff (not cream), tips darker; ragged top edge (+-30% height noise at a
    // few-cm wavelength, independent per card). Four parallel alpha cards, the outer ones splayed;
    // each card has a front and a back copy whose normals lean toward the skin normal, so the brush
    // is lit like the neck under it (no black fin).
    {
      const patchRoot = [lin(0x8a4c2a), lin(0x66321d)], lineRoot = lin(0xa8957b), lineTip = lin(0x6f5a45);
      const sampler = coatMat && typeof G.coatSampler === 'function' ? G.coatSampler(coatMat) : null;
      const stA = stationOf(mainLoft, [0, 2.97, 0.62]), stB = stationOf(mainLoft, RW('head')) - 0.05;
      const pts = [];
      for (let i = 0; i < main.rings.length; i++) {
        const r = main.rings[i];
        if (r.st < stA || r.st > stB) continue;
        const vi = mainRingIdx[i][0];
        pts.push({ p: skin.p(vi), w: skin.w[vi], up: r.B, T: r.T, st: r.st, cv: skin.c(vi) });
      }
      let arc = 0;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[i];
        if (i > 0) arc += len3(sub3(q.p, pts[i - 1].p));
        q.arc = arc;
        let line = 0, cell = [0.5, 0.5, 0.5, 0.5];
        if (sampler) {
          const dA = i > 0 ? len3(sub3(q.p, pts[i - 1].p)) : 0.03, dB = i + 1 < pts.length ? len3(sub3(pts[i + 1].p, q.p)) : 0.03;
          const NS = 4;
          for (let k = 0; k < NS; k++) {
            const d = lerp(-0.5 * dA, 0.5 * dB, (k + 0.5) / NS);
            const r = sampler(madd3(q.p, q.T, d), q.up, q.cv);
            line += r.line / NS;
            if (k === 1) cell = r.cell;
          }
        }
        q.pr = mul3(lerp3(patchRoot[0], patchRoot[1], cell[0]), 0.86 + 0.28 * cell[1]);
        q.line0 = line;
      }
      // soften the band edges: tent average of the column coverage over +-3 cm along the crest
      for (const q of pts) {
        let sw = 0, sl = 0;
        for (const o of pts) {
          const wgt = 1 - Math.abs(o.arc - q.arc) / 0.03;
          if (wgt > 0) { sw += wgt; sl += wgt * o.line0; }
        }
        q.line = sl / sw;
        // (a column only partly over a line stays mostly dark: pale hair where the line really is)
        const lw = sstep(0.15, 0.8, q.line);
        q.root = lerp3(q.pr, lineRoot, lw);
        q.tip = lerp3(mul3(q.pr, 0.36), lineTip, lw);
      }
      maneDebug.push(...pts.map((q) => +q.line.toFixed(2)));
      for (const [ci, off] of [-0.0095, -0.0032, 0.0032, 0.0095].entries()) {
        const outer = Math.abs(off) > 0.006;
        const B = [], Tp = [], U = [], Wt = [], Nup = [], CR = [], CT = [];
        let u = ci * 0.31;
        for (let i = 0; i < pts.length; i++) {
          const q = pts[i];
          const t = (q.st - stA) / (stB - stA);
          if (i > 0) u += len3(sub3(q.p, pts[i - 1].p)) / 0.12;
          // smooth profile: short at the withers, ~6.5 cm along the neck, shorter toward the poll;
          // slow wobble only (no per-card sawtooth)
          const wob = 0.94 + 0.12 * G.util.noise2(q.st * 9.0 + ci * 5.3, 1.7);
          const rag = 1 + 0.3 * clamp((2 * G.util.noise2(q.st / 0.05 + ci * 17.3, ci * 5.1 + 3.3) - 1) / 0.7, -1, 1);
          const hgt = 0.06 * lerp(0.3, 1, sstep(0.0, 0.16, t)) * lerp(1, 0.6, sstep(0.8, 1.0, t)) * (outer ? 0.8 : 1) * wob * rag;
          const tilt = norm3(add3(q.up, mul3(q.T, 0.1)));
          const base = add3(add3(q.p, mul3(q.up, -0.012)), [off, 0, 0]);
          const tip = add3(add3(base, mul3(tilt, hgt + 0.012)), [off * (outer ? 1.9 : 1.4), 0, 0]);
          B.push(base); Tp.push(tip); U.push(u); Wt.push(q.w); Nup.push(q.up); CR.push(q.root); CT.push(q.tip);
        }
        for (const face of [1, -1]) {
          let prev = null;
          for (let i = 0; i < B.length; i++) {
            const n = norm3(add3(mul3(Nup[i], 0.8), [0.6 * face, 0, 0]));
            const a = cards.vert(B[i], Wt[i], { uv: [U[i], 1], col: CR[i], nrm: n });
            const b = cards.vert(Tp[i], Wt[i], { uv: [U[i], 0.02], col: CT[i], nrm: n });
            if (prev) {
              // front face toward +x for face = 1 (base->tip = up, prev->cur = forward: up x fwd = +x)
              if (face > 0) { cards.tri(prev[0], prev[1], a); cards.tri(prev[1], b, a); }
              else { cards.tri(prev[0], a, prev[1]); cards.tri(prev[1], a, b); }
            }
            prev = [a, b];
          }
        }
      }
    }
    // --- tail tuft: cards hanging from the end of the tail ---
    {
      const rnd = G.util.mulberry32(77);
      const tw = (y) => (y > 1.27 ? mixW(one('tail4'), one('tail5'), sstep(1.42, 1.27, y)) : one('tail5'));
      const tailAt = (y) => [0, y, lerp(-1.278, -1.29, clamp((1.56 - y) / 0.3, 0, 1))];
      const NC = 26;
      for (let i = 0; i < NC; i++) {
        const ang = (i / NC) * Math.PI * 2 + rnd() * 0.3;
        const dir = [Math.sin(ang), 0, Math.cos(ang)];
        const tan = [Math.cos(ang), 0, -Math.sin(ang)];
        const y0 = lerp(1.43, 1.24, rnd());
        const Lc = lerp(0.24, 0.40, rnd()) * (y0 > 1.34 ? 1.0 : 0.85);
        const wd = lerp(0.03, 0.05, rnd());
        const spread = lerp(0.025, 0.05, rnd());
        const root = add3(tailAt(y0), mul3(dir, 0.012));
        const SEG = 5;
        let prev = null;
        for (let s = 0; s <= SEG; s++) {
          const t = s / SEG;
          const bulge = Math.sin(Math.PI * Math.pow(t, 0.8)) * spread + 0.01 * t;
          const c = add3(add3(root, [0, -Lc * t, 0]), mul3(dir, bulge));
          const wdt = wd * (0.6 + 0.6 * Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.1)));
          const wv = tw(c[1]);
          const a = tuftCards.vert(add3(c, mul3(tan, -wdt / 2)), wv, { uv: [i * 0.37, 1 - t], col: tuftCol });
          const b = tuftCards.vert(add3(c, mul3(tan, wdt / 2)), wv, { uv: [i * 0.37 + 0.35, 1 - t], col: tuftCol });
          if (prev) { tuftCards.tri(prev[0], a, prev[1]); tuftCards.tri(prev[1], a, b); }
          prev = [a, b];
        }
      }
      // stray strands
      for (let i = 0; i < 70; i++) {
        const ang = rnd() * Math.PI * 2;
        const dir = [Math.sin(ang), 0, Math.cos(ang)];
        const y0 = lerp(1.42, 1.22, rnd());
        const Lc = lerp(0.2, 0.42, rnd());
        const root = add3(tailAt(y0), mul3(dir, 0.01));
        addStrand(strands, root, [dir[0] * 0.25, -1, dir[2] * 0.25], Lc, 0.0025, tuftCol, tw, 0.04 * rnd(), dir);
      }
    }
    /** Thin tapered ribbon strand (3 segments), bending along `bend` by `curl`. */
    function addStrand(part, root, dir, L, width, col, wfun, curl, bend) {
      dir = norm3(dir);
      let side = cross3(dir, [0, 1, 0.3]);
      if (len3(side) < 1e-3) side = [1, 0, 0];
      side = norm3(side);
      let prev = null;
      const SEG = 3;
      for (let s = 0; s <= SEG; s++) {
        const t = s / SEG;
        const c = add3(add3(root, mul3(dir, L * t)), mul3(bend || [0, 0, 0], curl * t * t));
        const wd = width * (1 - 0.85 * t);
        const w = wfun(c[1]);
        const a = part.vert(add3(c, mul3(side, -wd)), w, { col });
        const b = part.vert(add3(c, mul3(side, wd)), w, { col });
        if (prev) { part.tri(prev[0], a, prev[1]); part.tri(prev[1], a, b); }
        prev = [a, b];
      }
    }
    // --- ossicone tufts: a rounded brush of black hair over the knob ---
    // A thin clumpy hair shell offset from the ossicone surface (thickening from nothing on the
    // upper shaft to ~5 mm over the dome, so the outline is never a cut-off cap), then many longer
    // strands standing up out of it (a brush that closes in a rounded point, not a pompom) and a
    // fringe lying down over the shaft below it.
    {
      const rnd = G.util.mulberry32(31);
      const o = ossTips[0];
      const capDark = lin(0x120d0a), capBrown = lin(0x2c1d13);
      const L = o.L;
      // surface point / outward normal of the ossicone at (u, psi), left side
      const radial = (ps) => add3(mul3(o.side, Math.sin(ps)), mul3(o.back, -Math.cos(ps)));
      const surf = (u, ps) => {
        const rd = radial(ps), r = o.rad(u);
        let n;
        if (u >= o.UD) { const z = clamp((u - o.UD) / (o.RD / L), 0, 1); n = norm3(add3(mul3(rd, Math.sqrt(1 - z * z)), mul3(o.ax, z))); }
        else { const dr = (o.rad(u + 0.01) - o.rad(u - 0.01)) / (0.02 * L); n = norm3(madd3(rd, o.ax, -dr)); }
        return { p: add3(o.cen(Math.min(u, o.UT)), mul3(rd, r)), n };
      };
      const thick = (u, ps) => lerp(-0.0012, 0.0024, sstep(0.7, 0.83, u + 0.025 * Math.sin(3 * (ps || 0) + 1) + 0.018 * Math.sin(5 * (ps || 0) + 2))) + 0.0022 * sstep(0.86, o.UT, u);
      const clump = (u, ps, k) => 1 + 0.18 * Math.sin(3 * ps + 1.3 + k) * Math.sin(5 * u + 2 * ps) + 0.1 * Math.sin(7 * ps - 3 * u + k);
      const MS = 22, uS = [0.66, 0.7, 0.74, 0.78, 0.82, 0.86, 0.9];
      for (let k = 1; k <= 6; k++) uS.push(o.UD + (o.RD / L) * Math.sin((k / 7) * Math.PI * 0.5));
      for (const sx of [1, -1]) {
        const hw = () => one('head');
        const mir = (p) => [p[0] * sx, p[1], p[2]];
        const rows = [];
        for (let k = 0; k < uS.length; k++) {
          const u = uS[k], ids = [];
          for (let j = 0; j < MS; j++) {
            const ps = (j / MS) * Math.PI * 2;
            const q = surf(u, ps);
            const t = thick(u, ps) * (thick(u, ps) > 0 ? clump(u, ps, sx) : 1);
            const c = lerp3(capBrown, capDark, clamp(0.4 + 0.6 * (u - 0.64) / 0.3 + 0.15 * Math.sin(5 * ps), 0, 1));
            ids.push(strands.vert(mir(madd3(q.p, q.n, t)), one('head'), { col: c }));
          }
          rows.push(sx > 0 ? ids : ids.slice().reverse());
        }
        // (vertex order runs from the front toward +side: outward for the left tuft; the mirrored
        // copy is reversed)
        const AxB = cross3(o.side, mul3(o.back, -1));
        tube(strands, dot3(AxB, o.ax) > 0 ? rows : rows.map((r) => r.slice().reverse()));
        const topC = mir(madd3(o.cen(o.UT), o.ax, thick(o.UT) * 1.05));
        const lastRow = rows[rows.length - 1];
        fanEnd(strands, dot3(AxB, o.ax) > 0 ? lastRow : lastRow.slice().reverse(), strands.vert(topC, one('head'), { col: capDark }));
        // strands standing out of the tuft: up and out, longer toward the top, curling inward
        for (let i = 0; i < 340; i++) {
          const u = lerp(0.74, o.UT - 0.004, Math.pow(rnd(), 0.55));
          const ps = rnd() * Math.PI * 2;
          const q = surf(u, ps);
          const root = madd3(q.p, q.n, Math.max(0, thick(u, ps)) * 0.8);
          const upw = lerp(1.8, 3.2, sstep(0.74, o.UT, u));
          const dir = add3(add3(mul3(q.n, 0.55), mul3(o.ax, upw)), [(rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6]);
          const len = lerp(0.008, 0.017, rnd()) * lerp(0.7, 1.15, sstep(0.76, o.UT, u));
          addStrand(strands, mir(root), mir(dir), len, 0.001, rnd() < 0.3 ? capBrown : capDark, hw, 0.004, mir(mul3(q.n, -1)));
        }
        // fringe: hairs lying down over the shaft below the tuft (no hard lower edge)
        for (let i = 0; i < 40; i++) {
          const u = lerp(0.72, 0.8, rnd()), ps = rnd() * Math.PI * 2;
          const q = surf(u, ps);
          const root = madd3(q.p, q.n, Math.max(0.001, thick(u, ps)) * 0.7);
          const dir = add3(mul3(o.ax, -1), mul3(q.n, 0.12 + 0.12 * rnd()));
          addStrand(strands, mir(root), mir(dir), lerp(0.006, 0.011, rnd()), 0.001, capBrown, hw, 0.001, mir(q.n));
        }
      }
    }
    // --- ear fringe: a few short pale hairs along the inner rims, combed into the cup ---
    {
      const rnd = G.util.mulberry32(43);
      const fringe = lin(0xe6dac2);
      for (const sx of [1, -1]) {
        const ew = () => one(sx > 0 ? 'ear_L' : 'ear_R');
        for (const e of earRim) {
          if (rnd() < 0.35) continue;
          const root = [e.p[0] * sx + (rnd() - 0.5) * 0.004, e.p[1] + (rnd() - 0.5) * 0.004, e.p[2] + (rnd() - 0.5) * 0.004];
          const d = [e.d[0] * sx + (rnd() - 0.5) * 0.7, e.d[1] + (rnd() - 0.5) * 0.7, e.d[2] + (rnd() - 0.5) * 0.7];
          addStrand(strands, root, d, lerp(0.006, 0.013, rnd()) * (1 - 0.35 * e.uu), 0.0008, fringe, ew, 0.002, [0, -1, 0]);
        }
      }
    }

    /* ================================================================== */
    /* Nostril slits and lip crease: soft vertex-alpha decals on the muzzle */
    /* ================================================================== */
    // The slits and the crease are sculpted into the skin (headSculpt); these decals only add the
    // dark shading inside them: a thin shell over the skin triangles around each feature, lifted
    // ~0.7 mm along the skin normal (same skin weights, so they open with the mouth), whose
    // vertex alpha falls off with the distance to the slit / crease line.
    const nose = new Part('nose', 4);   // RGBA vertex colours (alpha = decal opacity)
    const rgba = (c, a) => [c[0], c[1], c[2], a];
    const decalCore = lin(0x2a1f19), decalShade = lin(0x5a4535);
    {
      const nV = mainV1, P = skin.pos, I = skin.idx;
      const N = new Float32Array(nV * 3);
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        if (a >= nV || b >= nV || c >= nV) continue;
        const n = cross3(sub3(skin.p(b), skin.p(a)), sub3(skin.p(c), skin.p(a)));
        for (const v of [a, b, c]) { N[3 * v] += n[0]; N[3 * v + 1] += n[1]; N[3 * v + 2] += n[2]; }
      }
      const nost = headDbg.nostril;
      // [alpha, shade(0) .. core(1)] at a skin vertex
      const dec = new Map();
      const decalAt = (v) => {
        if (dec.has(v)) return dec.get(v);
        const p = [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
        const h = toHead(p), f = h[0], u = h[1], ax = Math.abs(h[2]);
        let al = 0, core = 0;
        if (f > 0.45 && f < 0.72) {
          // lip crease: a thin dark line with a faint shadow under the upper lip
          // (thinner and fainter toward the corner)
          const dc = creaseDist(f, u, ax), cf = sstep(CREASE_F0 - 0.004, CREASE_F0 + 0.02, f) * lerp(0.55, 1, sstep(CREASE_F0, 0.56, f));
          const aC = cf * (0.5 * gau(dc / 0.0019) + 0.12 * gau(dc / 0.0045));
          // nostril surroundings: a faint darker halo over the indentation
          const aN = nost ? 0.16 * gau(polyDist(nost, [f, u, ax]) / 0.008) : 0;
          al = Math.max(aC, aN);
          core = aC >= aN ? gau(dc / 0.0032) : 0;
        }
        const r = [al, core];
        dec.set(v, r);
        return r;
      };
      const remap = new Map();
      const dv = (v) => {
        if (remap.has(v)) return remap.get(v);
        const [al, core] = decalAt(v);
        const n = norm3([N[3 * v], N[3 * v + 1], N[3 * v + 2]]);
        const id = nose.vert(madd3(skin.p(v), n, 0.0007), skin.w[v], { col: rgba(lerp3(decalShade, decalCore, core), al) });
        remap.set(v, id);
        return id;
      };
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        if (a >= nV || b >= nV || c >= nV) continue;
        if (Math.abs(P[3 * a + 1] - 3.9) > 0.15) continue;
        if (decalAt(a)[0] < 0.01 && decalAt(b)[0] < 0.01 && decalAt(c)[0] < 0.01) continue;
        nose.tri(dv(a), dv(b), dv(c));
      }
      // nostril slits: crisp dark comma-shaped openings (wider at the front-lower end), ray-cast
      // onto the sculpted skin along the slit (same direction as the sculpt's slit placement)
      if (nost) {
        const tris = [];
        for (let t = 0; t < I.length; t += 3) {
          const a = I[t], b = I[t + 1], c = I[t + 2];
          if (a >= nV || b >= nV || c >= nV) continue;
          const h = toHead(skin.p(a));
          if (h[0] > 0.56 && h[1] > -0.02) tris.push([a, b, c]);
        }
        const ray = (o, d) => {
          let best = null, bt = Infinity;
          for (const tr of tris) {
            const A = skin.p(tr[0]), B = skin.p(tr[1]), C = skin.p(tr[2]);
            const e1 = sub3(B, A), e2 = sub3(C, A), pv = cross3(d, e2), det = dot3(e1, pv);
            if (Math.abs(det) < 1e-12) continue;
            const inv = 1 / det, tv = sub3(o, A), uu = dot3(tv, pv) * inv;
            if (uu < 0 || uu > 1) continue;
            const qv = cross3(tv, e1), vv = dot3(d, qv) * inv;
            if (vv < 0 || uu + vv > 1) continue;
            const tt = dot3(e2, qv) * inv;
            if (tt > 1e-5 && tt < bt) {
              bt = tt;
              const w = [];
              for (const e of skin.w[tr[0]]) w.push([e[0], e[1] * (1 - uu - vv)]);
              for (const e of skin.w[tr[1]]) w.push([e[0], e[1] * uu]);
              for (const e of skin.w[tr[2]]) w.push([e[0], e[1] * vv]);
              best = { p: add3(o, mul3(d, tt)), n: norm3(cross3(e1, e2)), w };
            }
          }
          return best;
        };
        const nd = norm3(add3(mul3(U3, -0.92), mul3(F3, -0.4)));
        const nn = nost.length - 1;
        const slitAt = (t, sx) => { const x = clamp(t, 0, 1) * nn, k = Math.min(nn - 1, Math.floor(x)), fr = x - k; const h = lerp3(nost[k], nost[k + 1], fr); return fromHead(h[0], h[1], h[2] * sx); };
        for (const sx of [1, -1]) {
          const dirW = norm3(sub3(slitAt(1, sx), slitAt(0, sx)));
          const perp = norm3(cross3(dirW, mul3(nd, -1)));
          // rings: [extent along (fraction of the half length), half width (m), alpha, colour]
          const RINGS = [[0.55, 0.0011, 0.92, decalCore], [0.86, 0.0024, 0.85, decalCore], [0.95, 0.0042, 0.3, decalShade], [1.0, 0.0068, 0.0, decalShade]];
          const NRr = 24, rings = [];
          let ok = true;
          for (const [ra, rb, al, cl] of RINGS) {
            const ring = [];
            for (let j = 0; j < NRr && ok; j++) {
              const an = (j / NRr) * Math.PI * 2;
              const t = 0.5 - 0.5 * Math.cos(an) * ra;                  // 0 = front-lower end
              const q = Math.sin(an) * rb * (1.35 - 0.7 * t);           // comma: wider at the front
              const P0 = madd3(slitAt(t, sx), perp, q);
              const hit = ray(madd3(P0, nd, -0.06), nd);
              if (!hit) { ok = false; break; }
              ring.push(nose.vert(madd3(hit.p, hit.n, 0.0008), hit.w, { col: rgba(cl, al) }));
            }
            rings.push(ring);
          }
          if (!ok) continue;
          const ctr = ray(madd3(slitAt(0.45, sx), nd, -0.06), nd);
          if (!ctr) continue;
          fanStart(nose, nose.vert(madd3(ctr.p, ctr.n, 0.0008), ctr.w, { col: rgba(decalCore, 0.92) }), rings[0]);
          tube(nose, rings);
        }
      }
    }

    /* ================================================================== */
    /* Materials                                                           */
    /* ================================================================== */
    const materials = {};
    materials.coat = coatMat || new THREE.MeshStandardMaterial({ color: new THREE.Color(0xa8693a), roughness: 0.85 });
    materials.hoof = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    // (each mane card has a front and a back copy with their own normals -> single-sided)
    materials.mane = new THREE.MeshStandardMaterial({ map: hairTexture(THREE, 'brush'), vertexColors: true, roughness: 0.85, side: THREE.FrontSide, alphaTest: 0.5 });
    materials.tuft = new THREE.MeshStandardMaterial({ map: hairTexture(THREE, 'tuft'), vertexColors: true, roughness: 0.75, side: THREE.DoubleSide, alphaTest: 0.4 });
    materials.hairStrands = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide });
    // eyelashes: fully rough, weak sky reflection, so thin lashes seen edge-on never turn pale grey
    materials.lash = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1.0, envMapIntensity: 0.3, side: THREE.DoubleSide });
    // soft decals (nostrils, lip crease): RGBA vertex colours, blended over the skin
    materials.nose = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false, roughness: 0.7, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // eye: soft, very dark brown iris (texture) under a thin wet clear coat (not glassy)
    materials.eye = new THREE.MeshPhysicalMaterial({ map: eyeTexture(THREE), roughness: 0.6, clearcoat: 0.3, clearcoatRoughness: 0.15, specularIntensity: 0.25, envMapIntensity: 0.7 });
    // (the eyelids use materials.coat: see the eyes section)

    /* ================================================================== */
    /* Assemble                                                            */
    /* ================================================================== */
    const group = new THREE.Group();
    group.name = 'giraffe';
    group.add(rig.root);
    rig.root.updateMatrixWorld(true);
    const meshes = [];
    const geoms = {};
    function addMesh(part, mat, name) {
      if (!part.count) return null;
      const g = toGeometry(THREE, part);
      geoms[name] = g;
      const m = new THREE.SkinnedMesh(g, mat);
      m.name = name;
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
      m.bind(rig.skeleton, new THREE.Matrix4());
      meshes.push(m);
      return m;
    }
    const skinMesh = addMesh(skin, materials.coat, 'skin');
    addMesh(hoofPart, materials.hoof, 'hooves');
    addMesh(cards, materials.mane, 'mane');
    addMesh(tuftCards, materials.tuft, 'tuft');
    addMesh(strands, materials.hairStrands, 'hairStrands');
    const noseMesh = addMesh(nose, materials.nose, 'nose');
    if (noseMesh) noseMesh.castShadow = false;

    /* ---------------- eyes: eyeball, blinking lids, lashes ---------------- */
    // Eyeball: a plain mesh in an eye group (child of the head bone) at the eye centre, axes
    // (hx, up, o). Lids: spherical shells around the ball (a little larger, so they never touch it)
    // skinned 100% to two small bones per eye at the eye centre and drawn with the COAT material,
    // so the lid hair continues the surrounding coat; the shell's rim rolls over onto the ball as a
    // thin lip of bare dark skin (coat tint < -1). setBlink rotates the lid bones about hx.
    // Upper lashes: long dark strands on each upper-lid bone, curving up and out.
    const headBone = rig.bones.head;
    const headRest = rig.restWorld.head;
    const lids = [];
    const lidBones = [];                                    // [up_L, lo_L, up_R, lo_R]
    const D2R = Math.PI / 180;
    // Aperture (almond). Each lid shell is a hemisphere (margin = great circle through +-hx, the
    // lid rotation axis) whose pole is tilted back by beta: upper margin 53 deg from "up" on the eye
    // axis, lower margin 123 deg. Toward the corners each margin bends (lidTh) onto the horizontal
    // plane through the eye axis, so the two margins meet in pointed canthi well inside the visible
    // part of the ball and run on together as one closed slit out to the skin. Because both margins
    // pass through the rotation axis, the shut lids (upper swung down past the raised lower one)
    // cover the whole ball: no corner gaps at any shut angle >= ~1.1 rad.
    const betaU = 37 * D2R, thU = 90 * D2R, betaL = 33 * D2R, thL = 90 * D2R;
    const BLINK_UP = 1.2, BLINK_LO = 0.16;                  // lid rotations (rad) when shut (closed from v ~ 0.92)
    const CANTH = Math.sin(0.19 * Math.PI);                 // margin azimuth of the canthi (sin ph)
    /** Margin polar angle at shell azimuth ph (ph = pi/2: front of the eye; 0, pi: the corners).
     *  The hidden back half (sin ph < 0) stays a plain hemisphere: bent up to the horizontal it
     *  would swing its lip out over the top of the ball when the upper lid shuts. */
    const lidTh = (ph, beta) => {
      const s = Math.max(0, Math.sin(ph));
      const w = Math.pow(clamp((1 - s) / (1 - CANTH), 0, 1), 1.5);
      const thH = Math.PI / 2 + Math.atan(s * Math.tan(beta)) + 1 * D2R; // 1 deg past the horizontal
      return Math.PI / 2 + w * (thH - Math.PI / 2);
    };
    const lidPart = new Part('lids');
    {
      // The lower shell is smaller than every part of the upper one (incl. its flatter cap), so the
      // shut upper lid slides over it and no lower-lid vertex pokes through the upper's flat facets;
      // both stay clear of the eyeball's vertices (checked numerically, open and shut).
      const rEye = EYE_R, rLid = rEye * 1.05, rLo = rEye * 1.028, rIn = rEye * 1.008, rCap = rEye * 1.03;
      // shell profile [polar angle from the cap pole, radius, bare-skin amount, extra darkening]
      // for the base margin angle thM; the rows are bent toward the corners per vertex (lidTh)
      const profile = (thM, upper) => {
        const rO = upper ? rLid : rLo;
        const rho = (rO - rIn) / 2, rm = (rO + rIn) / 2;
        const te = thM - rho / rm;
        const rows = upper
          // upper lid: the cap (only seen when shut) is flatter and a little darker toward its top
          // (the fold under the brow); a ~2.5 mm darkening band in front of the bare lip
          // (rows <= ~0.3 rad apart even where bent, so the flat facets never dip into the ball)
          ? [[0.35, rCap, 0, 0.1], [0.65, lerp(rCap, rLid, 0.3), 0, 0.05], [0.95, lerp(rCap, rLid, 0.75), 0, 0], [1.2, rLid, 0, 0],
            [thM - 0.19, rLid, 0, 0], [thM - 0.11, rLid, 0.35, 0], [thM - 0.07, rLid, 1, 0]]
          // (coat -> bare over one ~1 mm band, so no darkened-coat zone shows in between)
          : [[0.4, rLo, 0, 0], [0.72, rLo, 0, 0], [1.0, rLo, 0, 0], [1.22, rLo, 0, 0], [thM - 0.19, rLo, 0, 0], [thM - 0.1, rLo, 0, 0], [thM - 0.068, rLo, 1, 0]];
        for (const k of [0, 1, 2, 3]) { const ps = k * Math.PI / 3; rows.push([te + (rho / rm) * Math.sin(ps), rm + rho * Math.cos(ps), 1, 0]); }
        rows.push([te - 0.14, rIn, 1, 0]);                  // inner face, against the eyeball
        return rows;
      };
      const { o, up, hx } = eyeFrame;
      const toW = (q) => add3(add3(add3(EYE_C, mul3(hx, q[0])), mul3(up, q[1])), mul3(o, q[2]));
      // lid coat: the even brown eye ring of the coat field (headCoat), so the whole shell (also
      // the cap that only shows when shut) is a plain skin fold, not a sample of the pattern
      const lidCoat = (pw, bare, dk) => {
        const c = coatAt(pw, stationOf(mainLoft, pw));
        c[2] -= dk;
        if (bare > 0) c[2] = lerp(c[2], -2, bare);
        return c;
      };
      // azimuths: 16 segments over the front half (ph 0..pi, the part that shows when open); the back
      // half is mostly hidden: fine next to the corners (where the lip, rolled in to 1.008 R, would
      // otherwise let the ball show through its flat facets), coarse at the very back; the upper
      // one a little finer there, as its pole region swings out under the brow when shut
      const MF = 16;
      const BACK = { up: [0, 8, 20, 38, 60, 90, 120, 142, 160, 172, 180], lo: [0, 8, 20, 40, 90, 140, 160, 172, 180] }; // deg
      for (const [bi, upper] of [[0, true], [1, false]]) {
        const beta = upper ? betaU : betaL, sy = upper ? 1 : -1;
        const back = upper ? BACK.up : BACK.lo, M = MF + back.length - 1;
        const phOf = (j) => (j <= MF ? (j / MF) * Math.PI : Math.PI + back[j - MF] * D2R);
        const rows = [];
        const thM = upper ? thU : thL;
        for (const [th0, r, bare, dk] of profile(thM, upper)) {
          const ids = [];
          for (let j = 0; j < M; j++) {
            const ph = phOf(j);
            const th = th0 + (lidTh(ph, beta) - thM) * Math.min(1, th0 / thM); // bend toward the canthi
            const q = [-r * Math.cos(ph) * Math.sin(th), sy * r * Math.cos(th), r * Math.sin(ph) * Math.sin(th)];
            // tilt the cap pole back (toward -o) by beta
            const qt = [q[0], q[1] * Math.cos(beta) + sy * q[2] * Math.sin(beta), -sy * q[1] * Math.sin(beta) + q[2] * Math.cos(beta)];
            const pw = toW(qt);
            // (past the canthi the closed slit out to the skin is a furred crease, not a dark lip)
            const bareC = bare * lerp(0.15, 1, sstep(CANTH - 0.1, CANTH, Math.sin(ph)));
            ids.push(lidPart.vert(pw, [[bi, 1]], { coat: lidCoat(pw, bareC, dk) }));
          }
          rows.push(ids);
        }
        // outward winding: check one outer-surface triangle against the radial direction
        const a = lidPart.p(rows[1][4]), b = lidPart.p(rows[2][4]), c2 = lidPart.p(rows[1][5]);
        const nrm = cross3(sub3(b, a), sub3(c2, a));
        const rr = dot3(nrm, sub3(a, EYE_C)) > 0 ? rows : rows.map((r) => r.slice().reverse());
        tube(lidPart, rr);
        // close the shell at its pole (a shut upper lid swings the pole region out of the skin)
        const rp = upper ? rCap : rLo;
        const qp = [0, sy * rp * Math.cos(beta), -rp * Math.sin(beta)];
        const pp = toW(qp);
        fanStart(lidPart, lidPart.vert(pp, [[bi, 1]], { coat: lidCoat(pp, 0, upper ? 0.1 : 0) }), rr[0]);
      }
      mirrorRange(lidPart, 0, lidPart.count, 0, lidPart.idx.length, [2, 3, 0, 1]);

      // lashes (upper-cap frame: pole = +Y before the tilt; a mesh under each upper-lid bone).
      // ~45 lashes in small clumps along the open margin. They leave the lid edge outward along
      // the eye axis and forward (a little down), then curl up late: an arc, not upright spikes.
      // Longest a little in front of the middle, shorter toward both corners, shortest and least
      // curled at the back corner (so the far eye's lashes stay inside the head's outline).
      const lashPart = new Part('lashes');
      const lashCol = lin(0x110b08);
      const lr = G.util.mulberry32(29);
      const NL = 46;
      const cbU = Math.cos(betaU), sbU = Math.sin(betaU);
      const oC = [0, -sbU, cbU], upC = [0, cbU, sbU], fwdC = [-1, 0, 0]; // eye axis, up, forward (cap frame)
      let clump = null;
      for (let i = 0; i < NL; i++) {
        // lashes come in small clumps (shared root region and direction)
        if (!clump || lr() < 0.4) clump = { t: (i + 0.5) / NL, d: [(lr() - 0.5) * 0.25, (lr() - 0.5) * 0.2], L: 0.88 + 0.24 * lr() };
        const t = clamp(clump.t + (lr() - 0.5) * 0.6 / NL, 0.01, 0.99);
        const ph = lerp(0.2, 0.8, t) * Math.PI;          // along the open margin, canthus to canthus
        const thm = lidTh(ph, betaU);
        const m = [-Math.cos(ph) * Math.sin(thm), Math.cos(thm), Math.sin(ph) * Math.sin(thm)];
        const root = add3(mul3(m, rLid * 0.995), mul3(upC, 0.0006));
        let dir = add3(add3(mul3(m, 0.65), mul3(oC, 0.5)), add3(mul3(fwdC, lerp(1.0, 0.15, t)), mul3(upC, -0.45)));
        dir = norm3(add3(dir, [clump.d[0] + (lr() - 0.5) * 0.08, clump.d[1] + (lr() - 0.5) * 0.08, 0]));
        const prof = Math.pow(Math.sin(Math.PI * clamp(t * 1.08, 0, 1)), 0.8);
        const L = (0.008 + 0.012 * prof) * (1 - 0.35 * sstep(0.55, 1.0, t)) * clump.L * (0.9 + 0.2 * lr());
        const curl = (0.35 + 0.2 * lr()) * (1 - 0.5 * sstep(0.55, 1.0, t));
        const w0 = 0.0005 * (0.8 + 0.4 * lr());
        // two crossed ribbons so a lash reads from any side; the curl (toward up) comes late (u^3)
        const s1 = norm3(cross3(dir, [0, 1, 0.3])), s2 = norm3(cross3(dir, s1));
        for (const sd of [s1, s2]) {
          let prev = null;
          for (let k = 0; k <= 3; k++) {
            const u = k / 3;
            const c = add3(add3(root, mul3(dir, L * u)), mul3(upC, curl * L * u * u * u));
            const wd = w0 * (1 - 0.85 * u);
            const va = lashPart.vert(add3(c, mul3(sd, -wd)), [[0, 1]], { col: lashCol });
            const vb = lashPart.vert(add3(c, mul3(sd, wd)), [[0, 1]], { col: lashCol });
            if (prev) { lashPart.tri(prev[0], va, prev[1]); lashPart.tri(prev[1], va, vb); }
            prev = [va, vb];
          }
        }
      }
      const lashGeo = new THREE.BufferGeometry();
      lashGeo.setAttribute('position', new THREE.Float32BufferAttribute(lashPart.pos, 3));
      lashGeo.setAttribute('color', new THREE.Float32BufferAttribute(lashPart.col, 3));
      lashGeo.setIndex(lashPart.idx);
      lashGeo.computeVertexNormals();

      const eyeGeo = new THREE.SphereGeometry(rEye, 22, 16);
      for (const sx of [1, -1]) {
        const ctr = [EYE_C[0] * sx, EYE_C[1], EYE_C[2]];
        const oS = [o[0] * sx, o[1], o[2]], upS = [up[0] * sx, up[1], up[2]];
        const hxS = cross3(upS, oS);
        const eg = new THREE.Group();
        eg.name = sx > 0 ? 'eye_L' : 'eye_R';
        eg.position.set(ctr[0] - headRest.x, ctr[1] - headRest.y, ctr[2] - headRest.z);
        eg.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
          new THREE.Vector3().fromArray(hxS), new THREE.Vector3().fromArray(upS), new THREE.Vector3().fromArray(oS)));
        const ball = new THREE.Mesh(eyeGeo, materials.eye);
        ball.castShadow = false; ball.receiveShadow = true;
        eg.add(ball);
        const upB = new THREE.Bone(), loB = new THREE.Bone();
        upB.name = sx > 0 ? 'lidUp_L' : 'lidUp_R';
        loB.name = sx > 0 ? 'lidLo_L' : 'lidLo_R';
        const lashFrame = new THREE.Object3D();
        lashFrame.rotation.x = -betaU;
        const lash = new THREE.Mesh(lashGeo, materials.lash);
        lash.castShadow = false;
        lashFrame.add(lash);
        upB.add(lashFrame);
        eg.add(upB, loB);
        headBone.add(eg);
        lidBones.push(upB, loB);
        lids.push({ up: upB, lo: loB });
      }
    }
    // bind the lid shells to their own small skeleton (group at the origin = bind pose)
    group.updateMatrixWorld(true);
    {
      const lidSkel = new THREE.Skeleton(lidBones);
      const g = toGeometry(THREE, lidPart);
      geoms.lids = g;
      const m = new THREE.SkinnedMesh(g, materials.coat);
      m.name = 'lids';
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
      m.bind(lidSkel, new THREE.Matrix4());
      meshes.push(m);
    }
    function setBlink(t) {
      t = clamp(t, 0, 1);
      for (const l of lids) {
        l.up.rotation.x = t * BLINK_UP;   // upper lid sweeps down over the eye
        l.lo.rotation.x = -t * BLINK_LO;  // lower lid rises a little
      }
    }

    group.updateMatrixWorld(true);

    // Debug data: construction internals, for inspection from the console
    const debug = {
      mainRings: main.rings.map((r) => ({ D: r.D, V: r.V, st: r.st, c: r.c, T: r.T })),
      mainRingIdx, MM, ringSplit, creaseRow: CJ, crease: CREASE3,
      spineJoints: spine.js,
      apps: apps.map((a) => ({ name: a.name, rings: a.loft.rings.map((r) => ({ c: r.c, T: r.T, st: r.st })), joints: a.ch.js })),
      geoms,
      maneLine: maneDebug,
      eye: { centre: EYE_C, skin: eyeFrame.skinP, o: eyeFrame.o },
    };

    return { group, rig, meshes, materials, setBlink, skinMesh, debug };
  };
})();

;
/* gait.js — G.createGait(giraffe): procedural locomotion for the giraffe rig.
 *
 * Owns all motion: moves giraffe.group along G.path (pure pursuit steering) and
 * poses every bone each frame. Lateral-sequence, lateral-couplet walk (LH → LF → RH → RF,
 * limb phase 0.14) driven by a global phase, with the slow, nearly constant cadence and long
 * strides measured in walking giraffes (Bernstein-Kurtycz et al. 2023; Basu et al. 2019):
 *     v (m/s)      0.5    1.1    1.2    2.0    2.2
 *     stride (s)   2.37   2.22   2.09   1.36   1.26      f = max(0.40 + 0.045 v, v·duty / 1.6 m)
 *     duty         0.68   0.64   0.64   0.59   0.58      duty = 0.71 − 0.06 v
 *     stride (m)   1.18   2.45   2.51   2.71   2.77      (≈ 1.13 × shoulder height at 1.1 m/s)
 * Planted hooves are locked in world space and solved
 * with an analytic swing-plane IK (front: shoulder → fetlock with a carpus-dependent
 * virtual segment, hind: hip → fetlock with a hock-dependent virtual segment).
 * Swinging legs are animated in JOINT space: every joint blends from its lift-off angle
 * and angular velocity (no pops) to the IK solution of the predicted touchdown (arriving
 * with most of the joint velocity the stance will start with, so the hoof settles onto the
 * ground instead of slapping or sliding), plus flexion profiles (carpus/elbow, hock/stifle,
 * fetlock, coffin); a clearance pass scales the flexion if a hoof would scuff (now or ~0.1 s
 * ahead; the gain follows a critically damped spring, so it never kinks a joint), and in the
 * final approach the hoof is tilted about the coffin joint if toe or heel would dip. Fore swing:
 * the carpus folds to ≈ 65–75° and stays flexed while the forearm protracts, then extends as the
 * limb reaches forward; peak hoof clearance ≈ 0.2 m at 1.1 m/s, ≈ 0.25 m at 2.2 m/s, the sole
 * turns at most ≈ 100° from the ground (no high "hackney" lift). The curled fore hoof turns to its
 * landing pitch (flat + heel-first toe-up) over s ≈ 0.1–0.68 of the swing (fetlock / coffin then
 * hold that pitch while the carpus finishes extending), and the limb carries a joint offset that
 * raises the landing fetlock LIFT_H straight up (eased in over s 0.12–0.48, out over s 0.74–1,
 * quintic ramps), so at 1.1 m/s the toe stays ≈ 0.1–0.16 m up from s ≈ 0.4 to 0.8 (the uncurl
 * passes ≈ 9 cm at s ≈ 0.36) and the last ≈ 0.2 s is an almost vertical set-down (no low, sliding
 * skim over the grass). Hind hoof clearance ≈ 0.1 m
 * mid-swing; ipsilateral hind and fore hooves stay ≥ 0.2 m apart in a steady walk. Hooves land
 * heel first (pitched 6–9° toe-up about the coffin joint, Muirhead et al. 2024) and roll flat
 * over the first 8 % of the stance (the toe's ground position never moves). Touchdown
 * spots are predicted for mid-stance, so hooves stay under the body on curves and while
 * speeding up / stopping. The neck pumps twice per stride in the phase measured on walking
 * giraffes (most extended in early fore stance, most flexed at fore mid-stance; ≈ 10–12° range
 * at 1.2 m/s). Standing, the head drifts 1–2° (0.1–0.3 Hz) between look-around turns and the
 * ears drift slowly.
 *
 * Conventions (see common.js): metres, +Y up, +Z forward, +X = left.
 * Rotation about +X by a positive angle swings a downward-pointing segment backward
 * (flexion of carpus / fetlock / break-over); all 2-D leg maths below is done in the
 * (y, z) plane of a "leg plane" frame whose x axis is the leg's lateral axis.
 * Assumes giraffe.group's parent has an identity world transform (e.g. the scene).
 *
 * Robustness: update(dt) accepts any dt (clamped to 0.25 s, sub-stepped at ≤ 1/30 s; rates and
 * filters are per second, so tiny or irregular steps give the same motion); targetSpeed may
 * change at any moment; nothing grows without bound over long sessions (phase, yaw and the
 * breathing / chewing phases are wrapped); gait.js allocates nothing per frame; reset() restores
 * the complete fresh state (every leg's state is snapshotted at creation) and replays exactly,
 * whatever ran before and whatever targetSpeed is set (the giraffe always restarts standing);
 * a non-finite state (never observed) restarts the walk on the path instead of sticking.
 * debug.feet[i]: name, target (planted toe spot / predicted touchdown spot), planted (stance, from
 * the heel-first touchdown on: the toe may still be up to ≈ 3.5 cm above the terrain while the hoof
 * rolls flat) and flat (planted AND that roll has finished: the toe is on the terrain; stays true
 * through break-over, which pivots about the toe). Terrain / hover checks should use flat.
 */
(function () {
  'use strict';
  const G = window.G;
  const THREE = window.THREE;
  const U = G.util;
  const clamp = U.clamp, lerp = U.lerp, smoothstep = U.smoothstep, damp = U.damp, fract = U.fract;
  const DEG = Math.PI / 180, TAU = Math.PI * 2;

  /* ------------------------------ tunables ------------------------------ */
  const MAX_SPEED = 2.2;
  const SPEED_W = 2.2;          // speed filter: critically damped, natural freq (rad/s) → ~1.5 s ramps
  const ACC_MAX = 0.9;          // m/s²
  const LOOKAHEAD = 6;          // pure-pursuit look-ahead (m)
  const YAW_RATE_MAX = 0.35;    // rad/s
  const IK_MAX = 0.9995;        // 2-bone reach clamp (never fully straight)
  const R_SOFT = 0.985;         // reach ratio the smoothed trunk drop aims for
  const R_HARD = 0.995;         // reach ratio enforced immediately for planted legs
  const MAX_DROP = 0.25;        // m
  const DROP_W_IN = 9, DROP_W_OUT = 4; // rad/s, trunk drop spring (lowering / recovering)
  const STOP_SPEED = 0.45;      // below this (with target 0) legs may skip steps
  const STEP_TOL = 0.12;        // corrective step if a hoof is farther than this from neutral
  const IDLE_STEP_T = 0.95;     // s, duration of an idle corrective swing
  const SUBSTEP = 1 / 30;
  const VTP_W = 4;              // rad/s, critically damped filter of the target speed seen by footstep planning
                                // (slow enough that a slider change re-plans swinging legs without jerks)
  const TD_DT = 0.04;           // s, finite-difference step for the landing joint velocity
  const TD_VEL = 0.7;           // fraction of the stance joint velocity reached at touchdown (the rest
                                // is the contact impact; full matching over-retracts the hoof)
  const LIMB_PHASE = 0.14;      // hind → ipsilateral fore touchdown lag (fraction of a stride)
  const BO_START = 0.75;        // fraction of stance at which the heel starts to rise
  const FRONT_TD_DZ = -0.07;    // fore hoof lands this much (× speed, m) behind neutral-at-midstance
  const HIND_TD_DZ = 0.0;       // ... hind hoof
  const SIG_BIAS = 6, SIG_AMP = 7;  // scapula: mean retraction / swing amplitude (deg); the
                                    // sloping blade rises when protracted, so it mostly retracts
  const BO_FAST = 0.05;         // fore heel-off starts this much earlier (stance fraction) in a fast
                                // walk, where the limb is at full reach late in the stance
  const STANCE_SWEEP = 1.6;     // m, longest stance sweep (v · duty / f) the legs reach comfortably
  const HEEL_PITCH = 6, HEEL_PITCH_FAST = 9, HEEL_PITCH_IDLE = 4; // deg, toe-up hoof pitch at touchdown
  const HEEL_ROLL = 0.08;       // fraction of the stance over which a heel-first landing rolls flat
  const GAIN_W = 8;             // rad/s, critically damped follower of the swing clearance gain
  const GAIN_LOOK = 0.12;       // s, the clearance pass also checks the swing pose this far ahead
  const LIFT_H = 0.05;          // m, fore swing: joint offset that would raise the landing fetlock this much ...
  const LIFT_IN = [0.12, 0.48], LIFT_OUT = 0.74;  // ... eased in over these swing fractions, set down from LIFT_OUT
  const LEVEL_S = [0.1, 0.68];  // fore swing: the hoof turns from its curl to the landing pitch over these fractions

  /** Stride frequency (Hz) and duty factor from speed. Walking giraffes keep a slow, nearly
   *  constant cadence and lengthen the stride with speed (field data: strides ≈ 2.2–2.3 s,
   *  relative stride ≈ 1.1–1.25 × shoulder height, duty 0.64–0.70, limb phase 0.13–0.15 at
   *  1.1–1.2 m/s); above ≈ 1.1 m/s the stance sweep (v · duty / f ≤ 1.6 m) bounds the stride
   *  length so the hoof stays within the legs' reach, and the frequency rises with speed. */
  function strideFreq(v) { v = clamp(v, 0, 2.4); return Math.max(0.40 + 0.045 * v, (v * dutyFactor(v)) / STANCE_SWEEP); }
  function dutyFactor(v) { return clamp(0.71 - 0.06 * v, 0.57, 0.70); }

  /* ------------------------------ helpers ------------------------------- */
  function setQx(q, a) { const h = 0.5 * a; return q.set(Math.sin(h), 0, 0, Math.cos(h)); }
  function setQy(q, a) { const h = 0.5 * a; return q.set(0, Math.sin(h), 0, Math.cos(h)); }
  function setQz(q, a) { const h = 0.5 * a; return q.set(0, 0, Math.sin(h), Math.cos(h)); }
  const _eul = new THREE.Euler();
  /** q = Ry(yaw) · Rx(pitch) · Rz(roll) */
  function setQypr(q, yaw, pitch, roll) { _eul.set(pitch, yaw, roll, 'YXZ'); return q.setFromEuler(_eul); }
  /** Signed angle (rotation about +X) taking 2-D vector a=(y,z) to b. */
  function angle2(ay, az, by, bz) { return Math.atan2(ay * bz - az * by, ay * by + az * bz); }
  function wrapPi(a) { return a - TAU * Math.floor((a + Math.PI) / TAU); }
  function minJerk(s) { s = clamp(s, 0, 1); return s * s * s * (10 + s * (-15 + 6 * s)); }
  /** Quintic with p(0)=0, p'(0)=1 and p(1)=p'(1)=p''(0)=p''(1)=0: carries a start velocity. */
  function vel5(s) { s = clamp(s, 0, 1); const s2 = s * s; return s - 6 * s2 * s + 8 * s2 * s2 - 3 * s2 * s2 * s; }
  /** Mirror of vel5: carries an END velocity (q(1)=0, q'(1)=1, all else zero). */
  function vel5e(s) { return -vel5(1 - s); }
  /** Smooth bump: 0 at s ≤ a and s ≥ e, 1 at s = p, zero slope at a, p and e (raised cosines). */
  function bump3(s, a, p, e) {
    if (s <= a || s >= e) return 0;
    if (s < p) return 0.5 - 0.5 * Math.cos((Math.PI * (s - a)) / (p - a));
    return 0.5 + 0.5 * Math.cos((Math.PI * (s - p)) / (e - p));
  }
  /** Smooth upper limit: x below lim − k untouched, then eases into lim (C1). */
  function softMax(x, lim, k) {
    const a = lim - k;
    if (x <= a) return x;
    return a + k * Math.tanh((x - a) / k);
  }
  /** Signed rotation angle about +X of the twist part of q. */
  function twistX(q) { return wrapPi(2 * Math.atan2(q.x, q.w)); }
  /** Rotate local (lx, lz) by yaw and translate: group-local → world (x, z). */
  function toWorldXZ(lx, lz, px, pz, yw, out) {
    const c = Math.cos(yw), s = Math.sin(yw);
    out.x = px + lx * c + lz * s;
    out.z = pz - lx * s + lz * c;
    return out;
  }
  function isBad(x) { return !(x === x) || x === Infinity || x === -Infinity; }

  /* ===================================================================== */
  G.createGait = function (giraffe) {
    const group = giraffe.group;
    const rig = giraffe.rig;
    const B = rig.bones, RL = rig.restLocal, RW = rig.restWorld;
    let rand = null;                        // seeded in resetSecondary()
    const UP = new THREE.Vector3(0, 1, 0);
    const V = () => new THREE.Vector3();
    const Qn = () => new THREE.Quaternion();

    const P0 = new THREE.Vector3(0, 2.4, 0.0);       // trunk pitch/roll pivot (group-local)
    const Z_F = RW.humerus_L.z, Z_H = RW.femur_L.z;  // fore / hind ends of the trunk lever

    // temporaries (no per-frame allocation)
    const _v1 = V(), _v2 = V(), _v3 = V(), _la = V();
    const _q1 = Qn(), _q2 = Qn(), _qa = Qn(), _qb = Qn(), _qi = Qn(), _qh = Qn();
    const _w = { y: 0, z: 0 };
    const _pred = { x: 0, z: 0, yaw: 0, v: 0 };
    const _sp = { flex: 0, el: 0, phi: 0, psi: 0, pro: 0, T: null };

    // world frames of the trunk chain (filled by poseTrunk)
    const Pg = V(), Qg = Qn(), Proot = V(), Qroot = Qn(), Phips = V(), Qhips = Qn();
    const Pspine = V(), Qspine = Qn(), Pchest = V(), Qchest = Qn();
    const qRootL = Qn(), qHipsL = Qn(), qSpineL = Qn(), qChestL = Qn();

    /* ------------------------------- legs ------------------------------- */
    // Joint state of a leg (radians): abduction, upper (humerus/femur, rel. trunk), mid joint
    // (elbow/stifle: radius/tibia rel. upper), carpus/hock flexion, fetlock (pastern rel.
    // cannon), coffin (hoof rel. pastern), scapula rotation (front only).
    const JK = ['beta', 'th1', 'el', 'flex', 'phi', 'psi', 'sig'];
    const Jn = () => ({ beta: 0, th1: 0, el: 0, flex: 0, phi: 0, psi: 0, sig: 0, ratio: 0 });
    function jCopy(a, b) { for (let i = 0; i < 7; i++) a[JK[i]] = b[JK[i]]; return a; }

    function makeLeg(name, side, front, offset) {
      const sx = side > 0 ? '_L' : '_R';
      const names = front ? ['scapula', 'humerus', 'radius', 'metacarpus', 'pastern', 'hoof', 'toe']
        : [null, 'femur', 'tibia', 'metatarsus', 'hpastern', 'hhoof', 'htoe'];
      const bn = names.map((n) => (n ? n + sx : null));
      const w = bn.map((n) => (n ? RW[n] : null));
      const seg1 = w[2].clone().sub(w[1]);   // humerus / femur
      const segA = w[3].clone().sub(w[2]);   // radius / tibia
      const segB = w[4].clone().sub(w[3]);   // cannon (metacarpus / metatarsus)
      const heel = new THREE.Vector3(w[6].x, 0.004, w[6].z - 0.21); // back of the sole
      return {
        name, side, front, offset,
        bScap: front ? B[bn[0]] : null, bUpper: B[bn[1]], bMid: B[bn[2]], bLower: B[bn[3]],
        bPast: B[bn[4]], bHoof: B[bn[5]], bToe: B[bn[6]],
        scapRest: front ? RL[bn[0]].clone() : null, upperRest: RL[bn[1]].clone(),
        // lateral (x) parts are kept constant; IK works on the sagittal (y, z) parts
        l1: seg1.x, l2: segA.x + segB.x, s1y: seg1.y, s1z: seg1.z, L1: Math.hypot(seg1.y, seg1.z),
        aY: segA.y, aZ: segA.z, bY: segB.y, bZ: segB.z,
        FC: w[5].clone().sub(w[4]),            // fetlock → coffin (rest)
        CT: w[6].clone().sub(w[5]),            // coffin → toe tip (rest)
        CH: heel.sub(w[5]),                    // coffin → heel (rest)
        nToe: w[6].clone(), nF: w[4].clone(),  // neutral toe / fetlock (group-local)
        // gait state
        stance: true, T: V(), yawF: 0, nrm: new THREE.Vector3(0, 1, 0),
        bo: 0, u: 0, skip: false, decided: false, willLift: true, pPrev: 0, prelift: false, idleLoad: 0, c0: 0, early: false, resumeT: 1e3,
        s: 0, swPhase: 0, swLen: 0.4, swDur: 0.6, idleStep: false, kc: 1, kcV: 0,
        hs: 0, hs0: 0, hsTd: 0, tSt: 1e3, hsDur: 0.1, tdNow: false,   // heel-first contact: toe-up hoof pitch (rad), its roll-out
        Ttd: V(), Ftd: V(), yawTd: 0, nTd: new THREE.Vector3(0, 1, 0), qTd: Qn(),
        pTd: V(), pTdYaw: 0, pTd2: V(), pTd2Yaw: 0,     // predicted body pose at touchdown (and TD_DT later)
        Frel: V(), qTdRel: Qn(), j1b: Jn(), j1d: Jn(), jl: Jn(),  // landing target seen from it; landing state + velocity; fore lift offset
        // joint-space swing: lift-off state, its angular velocity (rad/s), touchdown state
        j: Jn(), jLast: Jn(), jPrev: Jn(), dtLast: 0, nHist: 0, j0: Jn(), v0: Jn(), j1: Jn(), jt: Jn(),
        R0: Qn(), R1: Qn(),                    // non-twist residuals of the pastern (lift-off / touchdown)
        // per-frame working values
        F: V(), Fact: V(), C: V(), toeW: V(), heelW: V(),
        flex: 0, thBo: 0, thPs: 0, sigma: 0, dz: 0, hN: 0,
        S: V(), Std: V(), sigmaTd: 0, qTrunk: Qn(), qParent: Qn(), qPlane: Qn(), qLowerW: Qn(), thLower: 0,
        qP: Qn(), qH: Qn(), ratio: 0, beta: 0, ikErr: 0, Lsum: 0,
      };
    }
    // offsets = touchdown times in the stride (lateral sequence LH → LF → RH → RF)
    const legs = [makeLeg('LH', 1, false, 0.0), makeLeg('LF', 1, true, LIMB_PHASE),
      makeLeg('RH', -1, false, 0.5), makeLeg('RF', -1, true, 0.5 + LIMB_PHASE)];
    /** Fresh-state snapshot of a leg (numbers, flags, vectors, quaternions, joint states);
     *  reset() restores it, so no swing / history value of an earlier run survives a reset. */
    function snapLeg(leg) {
      const s = {};
      for (const k of Object.keys(leg)) {
        const v = leg[k];
        if (typeof v === 'number' || typeof v === 'boolean') s[k] = v;
        else if (v && (v.isVector3 || v.isQuaternion)) s[k] = v.clone();
        else if (v && typeof v === 'object' && !v.isObject3D && 'th1' in v && 'psi' in v) s[k] = Object.assign({}, v);
      }
      return s;
    }
    function restoreLeg(leg, s) {
      for (const k in s) {
        const v = s[k];
        if (v && (v.isVector3 || v.isQuaternion)) leg[k].copy(v);
        else if (v && typeof v === 'object') Object.assign(leg[k], v);
        else leg[k] = v;
      }
    }
    const legFresh = legs.map(snapLeg);

    /** Sagittal virtual segment (radius+cannon or tibia+cannon) for a joint flex angle. */
    function virt(leg, flex, out) {
      const a = leg.front ? flex : -flex; // carpus folds the cannon back (+X); hock flexion brings it forward
      const c = Math.cos(a), s = Math.sin(a);
      out.y = leg.aY + leg.bY * c - leg.bZ * s;
      out.z = leg.aZ + leg.bY * s + leg.bZ * c;
      return out;
    }
    function legLen(leg, flex) { virt(leg, flex, _w); return leg.L1 + Math.hypot(_w.y, _w.z); }
    /** Scapula rotation (rad) for a fetlock that is dz metres ahead of its neutral spot:
     *  protraction (−) when the limb reaches forward, retraction (+) when it trails. */
    function sigmaOf(dz) { return (SIG_BIAS * walkF - SIG_AMP * Math.tanh(dz / 0.55)) * DEG; }

    /* --------------------------- gait state ---------------------------- */
    const pos = V();
    let yaw = 0, yawRate = 0, speed = 0, accel = 0, sPath = 0, phase = 0, mode = 'idle', clock = 0;
    let walkF = 0, ampF = 0, idleCooldown = 0, stepShift = 0, breathPh = 0;
    let startT = 1e3; // time since the walk started (eases the first heel-off in; capped)
    let vtPred = 0, vtPredV = 0; // target speed as seen by footstep planning (critically damped,
                      // so a changed slider re-plans swinging legs smoothly instead of making them jump)
    const trunk = { hF: 0, hH: 0, hL: 0, hR: 0, yF0: 0, yH0: 0, sway: 0, surge: 0, roll: 0, slope: 0, dF: 0, dH: 0, vF: 0, vH: 0, useF: 0, useH: 0 };
    const look = {}, tail = { lat: [0, 0, 0, 0, 0], fa: [0, 0, 0, 0, 0], prevP: V(), prevV: V(), acc: V() };
    const ears = [{}, {}], jaw = {}, blink = {};
    /** (Re)initialise the secondary motion (look-around, tail, ears, jaw, blinks) and its RNG,
     *  so reset() replays exactly the same animation whatever ran before. */
    function resetSecondary() {
      rand = U.mulberry32(0x6a1f2e);
      Object.assign(look, { yaw: 0, pitch: 0, vy: 0, vp: 0, tYaw: 0, tPitch: 0, timer: 2, glance: 0 });
      Object.assign(tail, { a: 0, va: 0, b: 0, vb: 0, swishT: -1, swishTimer: 4, init: false, nHist: 0 });
      tail.lat.fill(0); tail.fa.fill(0); tail.prevP.set(0, 0, 0); tail.prevV.set(0, 0, 0); tail.acc.set(0, 0, 0);
      Object.assign(ears[0], { sw: 0, tsw: 0, raise: 0, timer: 1.3, flickT: -1, swTimer: 2 });
      Object.assign(ears[1], { sw: 0, tsw: 0, raise: 0, timer: 2.9, flickT: -1, swTimer: 3 });
      Object.assign(jaw, { env: 0, on: false, timer: 3, ph: 0 });
      Object.assign(blink, { timer: 2.5, t: -1 });
    }

    const targetV = () => clamp(+gait.targetSpeed || 0, 0, MAX_SPEED);

    /** Predicted group pose after dtA seconds (closed-form speed filter, constant yaw rate). */
    function predict(dtA, out, vtNow) {
      const T = Math.max(0, dtA), w = SPEED_W, vt = vtNow ? targetV() : clamp(vtPred, 0, MAX_SPEED);
      const e = speed - vt, b = accel + w * e, ex = Math.exp(-w * T);
      let dist = vt * T + (e * (1 - ex)) / w + (b * (1 - ex * (1 + w * T))) / (w * w);
      let vEnd = vt + (e + b * T) * ex;
      if (mode !== 'walk') { dist = 0; vEnd = 0; }
      dist = Math.max(0, dist); vEnd = clamp(vEnd, 0, MAX_SPEED);
      const dpsi = mode === 'walk' ? yawRate * T : 0, ch = yaw + 0.5 * dpsi;
      out.x = pos.x + dist * Math.sin(ch);
      out.z = pos.z + dist * Math.cos(ch);
      out.yaw = yaw + dpsi;
      out.v = vEnd;
      return out;
    }

    /** Foot frame: terrain alignment · heading · pitch about the toe (break-over). */
    function footFrame(n, yw, pitch, out) {
      out.setFromUnitVectors(UP, n);
      out.multiply(setQy(_q1, yw));
      if (pitch) out.multiply(setQx(_q1, pitch));
      return out;
    }

    /** Touchdown target for a swinging leg: the hoof is put where its neutral spot will be
     *  at the predicted MID-STANCE pose (so the stance sweep is centred under the girdle, also
     *  on curves and while accelerating / stopping). The hoof lands heel first: pitched toe-up about the coffin joint
     *  with the heel on the terrain (the toe tip lands on the spot as the hoof rolls flat). */
    function computeTouchdown(leg, dtA, idleStep) {
      let lz = leg.nToe.z;
      if (idleStep) { predict(0, _pred); leg.pTd.copy(pos); leg.pTdYaw = yaw; leg.pTd2.copy(pos); leg.pTd2Yaw = yaw; }
      else {
        // body pose at touchdown and a moment later (for the landing joint velocity)
        predict(dtA + TD_DT, _pred);
        leg.pTd2.set(_pred.x, G.terrainHeight(_pred.x, _pred.z), _pred.z); leg.pTd2Yaw = _pred.yaw;
        predict(dtA, _pred);
        leg.pTd.set(_pred.x, G.terrainHeight(_pred.x, _pred.z), _pred.z); leg.pTdYaw = _pred.yaw;
        const v = _pred.v;
        predict(dtA + (0.5 * dutyFactor(v)) / strideFreq(v), _pred);
        lz += (leg.front ? FRONT_TD_DZ : HIND_TD_DZ) * v;
      }
      toWorldXZ(leg.nToe.x, lz, _pred.x, _pred.z, _pred.yaw, leg.Ttd);
      leg.Ttd.y = G.terrainHeight(leg.Ttd.x, leg.Ttd.z);
      G.terrainNormal(leg.Ttd.x, leg.Ttd.z, leg.nTd);
      leg.yawTd = _pred.yaw;
      footFrame(leg.nTd, leg.yawTd, 0, leg.qTd);                  // pastern frame at touchdown
      leg.hsTd = (idleStep ? HEEL_PITCH_IDLE : lerp(HEEL_PITCH, HEEL_PITCH_FAST, smoothstep(0.15, 1.9, speed))) * DEG;
      _qh.copy(leg.qTd).multiply(setQx(_q1, -leg.hsTd));          // hoof: toe up about the coffin
      const lift = heelLift(leg, leg.qTd, _qh, leg.nTd);
      _v1.copy(leg.CT).applyQuaternion(_qh);
      leg.Ftd.copy(leg.Ttd).sub(_v1);
      leg.Ftd.y += lift;
      _v1.copy(leg.FC).applyQuaternion(leg.qTd);
      leg.Ftd.sub(_v1);
    }
    /** Toe lift (m, along world up) that keeps the heel on the ground plane when the hoof frame
     *  qHf is pitched toe-up relative to the flat frame qFlat (the toe's x, z do not change). */
    function heelLift(leg, qFlat, qHf, n) {
      _v2.copy(leg.CT).sub(leg.CH).applyQuaternion(qHf);        // heel → toe, pitched
      _v3.copy(leg.CT).sub(leg.CH).applyQuaternion(qFlat);      // ... flat
      return Math.max(0, _v2.sub(_v3).dot(n) / Math.max(n.y, 0.5));
    }

    /** Planted leg: hoof frame from the toe anchor (break-over pitches it about the toe; right
     *  after a heel-first landing it is still pitched toe-up about the coffin joint with the heel
     *  on the ground and the toe straight above its anchor); fetlock target derived from it. */
    function stanceTargets(leg) {
      footFrame(leg.nrm, leg.yawF, leg.thBo, leg.qP);
      let lift = 0;
      leg.qH.copy(leg.qP);
      if (leg.hs > 1e-7) {
        leg.qH.multiply(setQx(_q1, -leg.hs));
        lift = heelLift(leg, leg.qP, leg.qH, leg.nrm);
      }
      leg.qP.multiply(setQx(_q1, leg.thPs));
      _v1.copy(leg.CT).applyQuaternion(leg.qH);
      leg.C.copy(leg.T).sub(_v1);
      leg.C.y += lift;
      _v1.copy(leg.FC).applyQuaternion(leg.qP);
      leg.F.copy(leg.C).sub(_v1);
    }

    function neutralToeWorld(leg, px, pz, yw, out) {
      toWorldXZ(leg.nToe.x, leg.nToe.z, px, pz, yw, out);
      out.y = G.terrainHeight(out.x, out.z);
      return out;
    }
    /** Horizontal distance of the planted hoof from its neutral spot (optionally at the predicted stop pose). */
    function distToNeutral(leg, predicted) {
      if (predicted) predict(4, _pred, true); else { _pred.x = pos.x; _pred.z = pos.z; _pred.yaw = yaw; }
      toWorldXZ(leg.nToe.x, leg.nToe.z, _pred.x, _pred.z, _pred.yaw, _v2);
      return Math.hypot(leg.T.x - _v2.x, leg.T.z - _v2.z);
    }

    /** Swing flexion profiles added on top of the lift-off → touchdown joint blend:
     *  amplitude (rad) and timing [start, peak, end] in swing fractions.
     *  Front: the carpus folds the cannon back right after lift-off and stays well flexed while
     *  the forearm protracts (elbow lifting it), then extends late as the limb reaches forward,
     *  so the hoof travels forward in one low arc (≈ 0.2 m clearance at 1.1 m/s, the sole turned
     *  ≤ ≈ 100°, no high-stepping "hackney" lift); the straight limb finally sets down. Hind: hock
     *  and stifle flex together, the hip protracts past its landing angle and the limb sets
     *  down from above. Fetlock and coffin curl the hoof under (moderately). */
    const SWP = {
      front: { flex: [0, 0.34, 0.9], el: [0.02, 0.46, 0.93], pro: [0.3, 0.62, 1], phi: [0, 0.27, 0.62] },
      hind: { flex: [0, 0.44, 1], el: [0, 0.5, 1], pro: [0.12, 0.5, 1], phi: [0, 0.32, 0.8] },
    };
    function swingParams(leg, idleStep, out) {
      const k = idleStep ? 0 : smoothstep(0.15, 1.9, speed);
      if (leg.front) {
        out.flex = (idleStep ? 38 : lerp(54, 56, k)) * DEG;   // carpus
        out.el = -(idleStep ? 16 : 14) * DEG;                 // elbow
        out.pro = -(idleStep ? 1 : lerp(1, 2, k)) * DEG;      // humerus protraction overshoot
        out.phi = (idleStep ? 22 : lerp(16, 14, k)) * DEG;    // fetlock
        out.psi = (idleStep ? 8 : 10) * DEG;                  // coffin
        out.T = SWP.front;
      } else {
        out.flex = (idleStep ? 20 : lerp(34, 44, k)) * DEG;   // hock
        out.el = (idleStep ? 10 : lerp(18, 26, k)) * DEG;     // stifle
        out.pro = -(idleStep ? 2 : lerp(3, 5, k)) * DEG;      // femur protraction overshoot
        out.phi = (idleStep ? 22 : lerp(16, 24, k)) * DEG;
        out.psi = (idleStep ? 6 : lerp(8, 14, k)) * DEG;
        out.T = SWP.hind;
      }
      return out;
    }

    /* ---------------------------- events ------------------------------- */
    /** ds = swing progress already made in this step (so the first swing frame moves on). */
    function liftOff(leg, p, idleStep, ds) {
      leg.stance = false;
      leg.idleStep = idleStep;
      if (idleStep) { leg.swLen = 1; leg.swDur = IDLE_STEP_T; leg.swPhase = 0; leg.s = ds; }
      else {
        leg.swLen = Math.max(0.18, 1 - p);   // phase units until scheduled touchdown (p = 1)
        leg.swDur = leg.swLen / Math.max(strideFreq(speed), 0.05);
        leg.swPhase = ds; leg.s = ds / leg.swLen;
      }
      // joint state and angular velocity at lift-off (from the last two stance frames)
      jCopy(leg.j0, leg.jLast);
      const ok = leg.nHist >= 2 && leg.dtLast > 1e-5;
      for (let i = 0; i < 7; i++) {
        const k = JK[i];
        leg.v0[k] = ok ? clamp((leg.jLast[k] - leg.jPrev[k]) / leg.dtLast, -6, 6) : 0;
      }
      leg.bo = 0; leg.prelift = false; leg.kc = 1; leg.kcV = 0;
      if (gait.onEvent) gait.onEvent(leg.name, 'liftoff', clock);
    }
    function touchDown(leg) {
      leg.stance = true; leg.s = 1;
      leg.T.copy(leg.Ttd); leg.yawF = leg.yawTd; leg.nrm.copy(leg.nTd);
      leg.bo = 0; leg.skip = false; leg.decided = false; leg.prelift = false; leg.nHist = 0; leg.idleLoad = 0;
      leg.pPrev = mode === 'walk' ? fract(phase - leg.offset) : 0;
      leg.early = leg.pPrev >= 0.5;
      leg.c0 = leg.early ? leg.pPrev - 1 : leg.pPrev;
      leg.u = 0;
      leg.hs0 = leg.hsTd; leg.tSt = 0; leg.tdNow = true;   // heel-first landing: roll flat over ~8 % of the stance
      leg.hsDur = mode === 'walk' ? clamp((HEEL_ROLL * dutyFactor(speed)) / strideFreq(speed), 0.06, 0.16) : 0.12;
      if (mode === 'idle') idleCooldown = 0.35;
      if (gait.onEvent) gait.onEvent(leg.name, 'touchdown', clock);
    }
    function startWalk() {
      mode = 'walk'; startT = 0;
      // all four planted with LH at the end of its stance (LF follows a little later); the
      // heel-off of legs that are already late in their stance is eased in (boCap)
      phase = dutyFactor(0) - 0.0005;
      for (const leg of legs) {
        leg.pPrev = fract(phase - leg.offset);
        leg.decided = false; leg.willLift = true; leg.c0 = 0; leg.early = false; leg.skip = false;
      }
    }

    /* ----------------------- state machines ---------------------------- */
    function walkStates(dt, f, duty, vt) {
      const dphi = f * dt;
      phase = fract(phase + dphi);
      startT = Math.min(startT + dt, 1e3);
      const boCap = smoothstep(0, 0.25, startT);   // never jump into a heel-off at the start
      const stopping = vt < 0.01 && speed < STOP_SPEED;
      for (const leg of legs) {
        const p = fract(phase - leg.offset);
        const wrapped = p < leg.pPrev - 0.5;
        leg.pPrev = p;
        if (leg.stance) {
          if (wrapped) { leg.skip = false; leg.decided = false; if (!leg.early) leg.c0 = 0; leg.early = false; }
          // stance progress 0 → 1 from the actual touchdown (a late touchdown compresses the
          // stance, one landing just before the scheduled instant stretches it slightly)
          const pS = leg.early ? p - 1 : p;
          const u = clamp((pS - leg.c0) / Math.max(duty - leg.c0, 0.05), 0, 1);
          leg.u = u;
          // walking again (or never stopping): a leg that had decided to skip its step during a
          // stop steps now, instead of staying planted until its next cycle while the body
          // accelerates away from it (over-stretched stance, trunk drop, joint pops)
          if (!stopping) {
            if (leg.skip || !leg.willLift) leg.resumeT = 0;   // its heel-off is eased in again (no kink)
            leg.willLift = true; leg.decided = false; leg.skip = false;
          }
          else if (!leg.decided && u >= 0.7) { leg.willLift = distToNeutral(leg, true) > STEP_TOL; leg.decided = true; }
          leg.resumeT = Math.min(leg.resumeT + dt, 1e3);
          // break-over: the heel rises and the hoof rolls over the toe, accelerating into
          // lift-off (ease-in, so the hoof is still rotating when it leaves the ground);
          // rate limited for late starts
          let boT = 0;
          const boS = BO_START - (leg.front ? BO_FAST * smoothstep(0.8, 2.0, speed) : 0);
          if (leg.willLift && !leg.skip && u > boS) { const x = (u - boS) / (1 - boS); boT = Math.min(x * x, boCap, smoothstep(0, 0.3, leg.resumeT)); }
          if (boT > leg.bo) leg.bo = Math.min(boT, leg.bo + (dt * f) / (0.09 * duty));
          else leg.bo = Math.max(boT, leg.bo - dt * 4);
          if (p >= duty && !leg.skip) {
            if (leg.willLift) { if (leg.bo >= 0.999) liftOff(leg, p, false, dphi); }
            else leg.skip = true;
          }
        } else {
          leg.swPhase += dphi;
          leg.s = leg.swPhase / leg.swLen;
          // current swing duration (stride frequency follows speed changes), so the blended
          // joint velocities stay right while accelerating / stopping
          leg.swDur = leg.swLen / Math.max(f, 0.05);
          if (leg.s >= 1) touchDown(leg);
        }
      }
      if (vt < 0.01 && speed < 0.03 && allSettled()) {
        mode = 'idle'; speed = 0; accel = 0; idleCooldown = 0.6;
      }
    }
    function allSettled() {
      for (let i = 0; i < 4; i++) if (!legs[i].stance || legs[i].bo >= 0.02) return false;
      return true;
    }

    function idleStates(dt, vt) {
      let busy = false;
      for (const leg of legs) {
        leg.u = 0;
        if (!leg.stance) {
          busy = true;
          leg.s += dt / IDLE_STEP_T;
          if (leg.s >= 1) touchDown(leg);
        } else if (leg.prelift) {
          busy = true;
          leg.bo = Math.min(1, leg.bo + dt / 0.3);
          if (leg.bo >= 0.999) liftOff(leg, 0, true, dt / IDLE_STEP_T);
        } else {
          leg.bo = Math.max(0, leg.bo - dt * 4);
        }
      }
      if (busy) return;
      if (vt > 0.01 && !inReset) { startWalk(); return; }   // (reset() itself always leaves the giraffe standing)
      idleCooldown -= dt;
      if (idleCooldown > 0) return;
      let worst = null, wd = STEP_TOL;
      for (const leg of legs) { const d = distToNeutral(leg, false); if (d > wd) { wd = d; worst = leg; } }
      if (worst) { worst.prelift = true; idleCooldown = 0.35; }
    }

    /* --------------------------- leg targets --------------------------- */
    /** Joint-space swing blend of one coordinate: lift-off value + velocity → touchdown value. */
    function hermJ(leg, key, target, sAt) {
      // progress is front-loaded: the fore limb protracts early (out of the way of the hind hoof
      // coming in behind it; its distal joints follow a little less eagerly), the hind limb
      // protracts evenly (its hoof passes under the fore hoof late in its swing)
      const s = sAt === undefined ? leg.s : sAt;
      const pw = leg.front ? (key === 'th1' || key === 'sig' || key === 'beta' ? 2.0 : 1.8)
        : (key === 'th1' || key === 'sig' || key === 'beta' ? 1.0 : 1.1);
      const sw = 1 - Math.pow(1 - s, pw);
      // lift-off velocity carried into the swing (continuous, no kink at lift-off); the fore carpus /
      // fetlock / coffin spend it within the first half of the swing (the full break-over rate
      // would flick the hoof up and over, sole to the sky)
      const c = leg.front && (key === 'flex' || key === 'phi' || key === 'psi') ? 0.5 : 1;
      return leg.j0[key] + (target - leg.j0[key]) * minJerk(sw) + leg.v0[key] * leg.swDur * c * vel5(s / c);
    }

    function legTargets(f, dt) {
      const k = smoothstep(0.15, 1.9, speed);
      for (const leg of legs) {
        if (leg.stance) {
          const u = leg.u;
          if (leg.tdNow) leg.tdNow = false; else leg.tSt = Math.min(leg.tSt + dt, 1e3);   // time since touchdown
          leg.hs = leg.hs0 * (1 - smoothstep(0, leg.hsDur, leg.tSt));   // heel-first landing rolls flat
          const boMax = leg.prelift || mode === 'idle' ? 26 * DEG : (leg.front ? lerp(28, 42, k) : lerp(26, 38, k)) * DEG;
          leg.thBo = leg.bo * boMax;
          leg.thPs = -lerp(4, 8, k) * DEG * walkF * Math.sin(Math.PI * u) * (1 - leg.bo); // fetlock sinks under load
          // standing: fetlocks of the legs carrying more weight (side the trunk leans to) sink
          // more; eased in after each touchdown so the landing pose stays exact
          const load = clamp(0.5 + leg.side * trunk.sway / 0.04, 0, 1);
          leg.idleLoad = damp(leg.idleLoad, (1 - walkF) * (1 + 3 * load) * DEG, 3, dt);
          leg.thPs -= leg.idleLoad * (1 - leg.bo);
          // carpus starts to fold during break-over; the hock yields under load in early stance
          // (shock absorption, keeps the hind limb out of the fully stretched IK range), then
          // extends in push-off
          leg.flex = leg.front ? 18 * DEG * leg.bo
            : walkF * lerp(5, 9, k) * DEG * bump3(u, 0, 0.3, 0.92) - 5 * DEG * leg.bo;
          stanceTargets(leg);
          toWorldXZ(leg.nF.x, leg.nF.z, pos.x, pos.z, yaw, _v1);
          leg.dz = (leg.F.x - _v1.x) * Math.sin(yaw) + (leg.F.z - _v1.z) * Math.cos(yaw);
          leg.sigma = leg.sigmaTd = leg.front ? sigmaOf(leg.dz) : 0;
        } else {
          const dtA = leg.idleStep ? 0 : ((1 - leg.s) * leg.swLen) / Math.max(f, 1e-3);
          computeTouchdown(leg, dtA, leg.idleStep);
          // landing fetlock as seen from the body pose predicted for touchdown (body frame → now)
          setQy(_q2, yaw - leg.pTdYaw);
          leg.Frel.copy(leg.Ftd).sub(leg.pTd).applyQuaternion(_q2).add(pos);
          if (leg.front) {
            // scapula angle the limb will have at touchdown (relative to the body then)
            toWorldXZ(leg.nF.x, leg.nF.z, pos.x, pos.z, yaw, _v1);
            const dzTd = (leg.Ftd.x - _v1.x) * Math.sin(yaw) + (leg.Ftd.z - _v1.z) * Math.cos(yaw) - speed * dtA;
            leg.sigmaTd = sigmaOf(dzTd);
            leg.sigma = hermJ(leg, 'sig', leg.sigmaTd);
          } else leg.sigma = leg.sigmaTd = 0;
        }
      }
    }

    /* ----------------------------- trunk ------------------------------- */
    function trunkTargets(dt, duty) {
      const gy = pos.y;
      for (const leg of legs) {
        toWorldXZ(leg.nToe.x, leg.nToe.z, pos.x, pos.z, yaw, _v1);
        leg.hN = G.terrainHeight(_v1.x, _v1.z) - gy;
      }
      const hF = 0.5 * (legs[1].hN + legs[3].hN), hH = 0.5 * (legs[0].hN + legs[2].hN);
      const hL = 0.5 * (legs[0].hN + legs[1].hN), hR = 0.5 * (legs[2].hN + legs[3].hN);
      trunk.hF = damp(trunk.hF, hF, 6, dt); trunk.hH = damp(trunk.hH, hH, 6, dt);
      trunk.hL = damp(trunk.hL, hL, 6, dt); trunk.hR = damp(trunk.hR, hR, 6, dt);

      const A = ampF, wf = walkF;
      // vertical bob twice per stride: each end highest early in the stance of its legs
      // (vaulting over the leg while it is still in front of / under its girdle)
      const bobF = 0.010 * A * Math.cos(2 * TAU * (phase - (0.15 + 0.33 * duty)));
      const bobH = 0.010 * A * Math.cos(2 * TAU * (phase - 0.33 * duty));
      trunk.yF0 = trunk.hF + bobF;
      trunk.yH0 = trunk.hH + bobH;
      trunk.slope = Math.atan2(trunk.hF - trunk.hH, Z_F - Z_H);

      // lateral sway toward the supporting (left/right) side once per stride
      const cL = Math.cos(TAU * (phase - (0.075 + 0.5 * duty)));
      let stepTarget = 0;
      for (const leg of legs) if (mode === 'idle' && (leg.prelift || !leg.stance)) stepTarget = -0.022 * leg.side;
      stepShift = damp(stepShift, stepTarget, 3, dt);
      const idleW = 1 - wf;
      trunk.sway = 0.015 * wf * cL + idleW * 0.022 * (2 * U.noise2(clock * 0.09, 3.7) - 1) + stepShift;
      trunk.surge = idleW * 0.014 * (2 * U.noise2(clock * 0.07, 11.3) - 1);
      // idle: shifting the weight onto one side compresses those legs a little (roll toward it)
      const idleLean = idleW * (trunk.sway - stepShift);
      trunk.roll = 0.6 * Math.atan2(trunk.hL - trunk.hR, 0.56) + 0.8 * DEG * wf * cL + idleW * 6 * stepShift * DEG
        - 12 * DEG * idleLean;

      // pelvis / thorax yaw & roll (ipsilateral pairs move nearly together in this pace-like walk)
      const bend = clamp(yawRate / Math.max(speed, 0.5), -0.06, 0.06) * 1.2;
      const ay = 1.4 * DEG * wf, ar = 0.6 * DEG * wf;
      const pelYaw = -ay * Math.cos(TAU * phase) - 0.5 * bend;
      const chYaw = -ay * Math.cos(TAU * (phase - 0.15)) + 0.5 * bend;
      const pelRoll = ar * Math.cos(TAU * (phase - 0.5 * duty));
      const chRoll = ar * Math.cos(TAU * (phase - 0.15 - 0.5 * duty));
      breathPh = (breathPh + dt * TAU * (0.22 + 0.2 * wf)) % TAU;
      const breath = 0.35 * DEG * Math.sin(breathPh);
      setQypr(qHipsL, pelYaw, 0, pelRoll);
      setQypr(qSpineL, 0.5 * (chYaw - pelYaw), 0.5 * breath, 0.5 * (chRoll - pelRoll));
      qChestL.copy(qSpineL);
    }

    /** Pose root/hips/spine/chest for given end drops and compute world frames + leg roots. */
    function poseTrunk(dF, dH) {
      const yF = trunk.yF0 - dF, yH = trunk.yH0 - dH;
      const pitch = -Math.atan2(yF - yH, Z_F - Z_H);          // front higher → nose up (−X)
      const yMid = yH + ((0 - Z_H) / (Z_F - Z_H)) * (yF - yH);
      setQypr(qRootL, 0, pitch, trunk.roll);
      _v1.copy(P0).applyQuaternion(qRootL);
      B.root.position.set(P0.x + trunk.sway - _v1.x, P0.y + yMid - _v1.y, P0.z + trunk.surge - _v1.z);
      B.root.quaternion.copy(qRootL);
      B.hips.quaternion.copy(qHipsL);
      B.spine.quaternion.copy(qSpineL);
      B.chest.quaternion.copy(qChestL);
      Pg.copy(group.position); Qg.copy(group.quaternion);
      Qroot.copy(Qg).multiply(qRootL); Proot.copy(B.root.position).applyQuaternion(Qg).add(Pg);
      Qhips.copy(Qroot).multiply(qHipsL); Phips.copy(RL.hips).applyQuaternion(Qroot).add(Proot);
      Qspine.copy(Qhips).multiply(qSpineL); Pspine.copy(RL.spine).applyQuaternion(Qhips).add(Phips);
      Qchest.copy(Qspine).multiply(qChestL); Pchest.copy(RL.chest).applyQuaternion(Qspine).add(Pspine);
      for (const leg of legs) {
        if (leg.front) {
          leg.qTrunk.copy(Qchest);
          _v1.copy(leg.scapRest).applyQuaternion(Qchest).add(Pchest);          // scapula (dorsal tip)
          leg.qParent.copy(Qchest).multiply(setQx(_q1, leg.sigma));
          leg.S.copy(leg.upperRest).applyQuaternion(leg.qParent).add(_v1);    // shoulder joint
          _q2.copy(Qchest).multiply(setQx(_q1, leg.sigmaTd));                 // ... at touchdown scapula angle
          leg.Std.copy(leg.upperRest).applyQuaternion(_q2).add(_v1);
        } else {
          leg.qTrunk.copy(Qhips);
          leg.qParent.copy(Qhips);
          leg.S.copy(leg.upperRest).applyQuaternion(Qhips).add(Phips);         // hip joint
          leg.Std.copy(leg.S);
        }
      }
    }

    /** Vertical drop of the leg root needed so |S − F| ≤ R. */
    function neededDrop(S, F, R) {
      const dx = S.x - F.x, dy = S.y - F.y, dz = S.z - F.z, h2 = dx * dx + dz * dz;
      if (h2 >= R * R) return dy;
      return dy - Math.sqrt(R * R - h2);
    }

    function solveTrunk(dt) {
      poseTrunk(0, 0);
      let softF = 0, softH = 0, hardF = 0, hardH = 0;
      for (const leg of legs) {
        let soft = 0, hard = 0;
        if (leg.stance) {
          const L = legLen(leg, leg.flex);
          soft = neededDrop(leg.S, leg.F, R_SOFT * L);
          hard = neededDrop(leg.S, leg.F, R_HARD * L);
        } else if (!leg.idleStep && leg.s > 0.3) {
          // anticipate the reach needed at touchdown (landing posture relative to the body)
          soft = smoothstep(0.3, 0.8, leg.s) * neededDrop(leg.Std, leg.Frel, R_SOFT * legLen(leg, 0));
          // final approach: a landing beyond the hard reach (target re-planned late, e.g. a sudden
          // speed-up) lowers the trunk during the last fifth of the swing instead of all at once
          // on contact (no-op in a normal walk)
          hard = smoothstep(0.8, 1, leg.s) * neededDrop(leg.Std, leg.Frel, R_HARD * legLen(leg, 0));
        }
        if (leg.front) { softF = Math.max(softF, soft); hardF = Math.max(hardF, hard); }
        else { softH = Math.max(softH, soft); hardH = Math.max(hardH, hard); }
      }
      softF = Math.min(softF, MAX_DROP); softH = Math.min(softH, MAX_DROP);
      // critically damped springs (fast to drop, slow to recover): no acceleration spikes
      // in the trunk height; the hard limit below still guarantees reach every frame
      const wF = softF > trunk.dF ? DROP_W_IN : DROP_W_OUT, wH = softH > trunk.dH ? DROP_W_IN : DROP_W_OUT;
      trunk.vF += (wF * wF * (softF - trunk.dF) - 2 * wF * trunk.vF) * dt; trunk.dF += trunk.vF * dt;
      trunk.vH += (wH * wH * (softH - trunk.dH) - 2 * wH * trunk.vH) * dt; trunk.dH += trunk.vH * dt;
      trunk.useF = clamp(Math.max(trunk.dF, hardF), 0, MAX_DROP);
      trunk.useH = clamp(Math.max(trunk.dH, hardH), 0, MAX_DROP);
      const nd = gait.debug.need;
      nd.softF = softF; nd.softH = softH; nd.hardF = hardF; nd.hardH = hardH; nd.smoothF = trunk.dF; nd.smoothH = trunk.dH;
      poseTrunk(trunk.useF, trunk.useH);
      // exact residual: pure vertical translation if any planted leg is still beyond reach
      let extra = 0;
      for (const leg of legs) if (leg.stance) extra = Math.max(extra, neededDrop(leg.S, leg.F, (IK_MAX - 0.002) * legLen(leg, leg.flex)));
      if (extra > 1e-6) {
        extra = Math.min(extra, MAX_DROP);
        trunk.useF += extra; trunk.useH += extra;
        poseTrunk(trunk.useF, trunk.useH);
      }
    }

    /* ------------------------------ leg IK ------------------------------ */
    /** Analytic swing-plane 2-bone IK from S to F for a given carpus/hock flexion, relative to
     *  the leg's trunk frame (leg.qTrunk). Writes beta, th1, el, flex, ratio into out. */
    function ikSolve(leg, S, F, flex, out) {
      _qi.copy(leg.qTrunk).invert();
      _v1.copy(F).sub(S).applyQuaternion(_qi);
      const a = _v1.x, b = _v1.y, cz = _v1.z;
      const c = leg.l1 + leg.l2;
      // abduction β about the trunk's forward axis so the plane-local x of the target equals c
      const R = Math.hypot(a, b);
      let beta = R > 1e-6 ? Math.atan2(b, a) + Math.acos(clamp(c / R, -1, 1)) : 0;
      beta = clamp(wrapPi(beta), -0.4, 0.4);
      const cb = Math.cos(beta), sb = Math.sin(beta);
      const y2 = -a * sb + b * cb, z2 = cz;
      virt(leg, flex, _w);
      const L1 = leg.L1, L2 = Math.hypot(_w.y, _w.z);
      const D = Math.hypot(y2, z2);
      let uy = -1, uz = 0;
      if (D > 1e-6) { uy = y2 / D; uz = z2 / D; }
      const Dc = clamp(D, Math.abs(L1 - L2) + 1e-4, (L1 + L2) * IK_MAX);
      const cosA = clamp((L1 * L1 + Dc * Dc - L2 * L2) / (2 * L1 * Dc), -1, 1);
      const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
      // pole: elbow bends backward (front), stifle forward (hind)
      const py = leg.front ? -uz : uz, pz = leg.front ? uy : -uy;
      const s1y = L1 * (cosA * uy + sinA * py), s1z = L1 * (cosA * uz + sinA * pz);
      const s2y = Dc * uy - s1y, s2z = Dc * uz - s1z;
      const th1 = angle2(leg.s1y, leg.s1z, s1y, s1z);
      const th2 = angle2(_w.y, _w.z, s2y, s2z);
      out.beta = beta; out.th1 = th1; out.el = wrapPi(th2 - th1); out.flex = flex;
      out.ratio = D / (L1 + L2);
      return out;
    }

    /** Forward kinematics of the proximal chain for a joint state: sets the upper / mid /
     *  lower (and scapula) bones and leg.qPlane, qLowerW, thLower, Fact (fetlock, world).
     *  leg.S / leg.qParent must correspond to st.sig (poseTrunk). */
    function fkApply(leg, st) {
      leg.qPlane.copy(leg.qTrunk).multiply(setQz(_q1, st.beta));
      const th1 = st.th1, th2 = st.th1 + st.el;
      const lowerRel = leg.front ? st.flex : -st.flex;
      leg.thLower = th2 + lowerRel;
      leg.qLowerW.copy(leg.qPlane).multiply(setQx(_q1, leg.thLower));
      virt(leg, st.flex, _w);
      const c1 = Math.cos(th1), s1 = Math.sin(th1), c2 = Math.cos(th2), s2 = Math.sin(th2);
      const y = leg.s1y * c1 - leg.s1z * s1 + _w.y * c2 - _w.z * s2;
      const z = leg.s1y * s1 + leg.s1z * c1 + _w.y * s2 + _w.z * c2;
      leg.Fact.set(leg.l1 + leg.l2, y, z).applyQuaternion(leg.qPlane).add(leg.S);
      _q2.copy(leg.qPlane).multiply(setQx(_q1, th1));                 // upper, world
      leg.bUpper.quaternion.copy(_qi.copy(leg.qParent).invert()).multiply(_q2);
      setQx(leg.bMid.quaternion, st.el);
      setQx(leg.bLower.quaternion, lowerRel);
      if (leg.front) setQx(leg.bScap.quaternion, st.sig);
      leg.beta = st.beta; leg.ratio = st.ratio;
    }

    function distalFK(leg) {
      leg.C.copy(leg.FC).applyQuaternion(leg.qP).add(leg.Fact);
      leg.toeW.copy(leg.CT).applyQuaternion(leg.qH).add(leg.C);
      leg.heelW.copy(leg.CH).applyQuaternion(leg.qH).add(leg.C);
    }

    /** Planted leg: IK to the fetlock target, distal segments from the hoof frame; records the
     *  joint state (and its history, for the lift-off velocity). */
    function stanceLeg(leg, dt) {
      const J = leg.j;
      ikSolve(leg, leg.S, leg.F, leg.flex, J);
      J.sig = leg.sigma;
      fkApply(leg, J);
      _qa.copy(leg.qLowerW).invert().multiply(leg.qP);          // pastern rel. cannon
      J.phi = twistX(_qa);
      leg.R0.copy(setQx(_q1, -J.phi)).multiply(_qa);            // non-twist residual
      _qb.copy(leg.qP).invert().multiply(leg.qH);
      J.psi = twistX(_qb);
      if (dt > 0) { jCopy(leg.jPrev, leg.jLast); jCopy(leg.jLast, J); leg.dtLast = dt; leg.nHist++; }
    }

    /** Joint state that puts the hoof flat on its touchdown spot, with the body at pose (P, yw)
     *  (translated into the current body frame); keepR stores the out-of-plane residual. */
    function landingState(leg, P, yw, out, keepR, dLow, raise) {
      setQy(_q2, yaw - yw);
      _v3.copy(leg.Ftd).sub(P).applyQuaternion(_q2).add(pos);
      if (raise) _v3.y += raise;                                  // (lift offset: same landing, fetlock raised)
      leg.qTdRel.copy(_q2).multiply(leg.qTd);
      _v2.copy(leg.Std); _v2.y -= dLow;
      ikSolve(leg, _v2, _v3, 0, out);
      out.sig = leg.sigmaTd;
      _qa.copy(leg.qTrunk).multiply(setQz(_q1, out.beta)).multiply(setQx(_q2, out.th1 + out.el));
      _qa.invert().multiply(leg.qTdRel);                          // landing pastern rel. cannon
      out.phi = twistX(_qa);
      if (keepR) leg.R1.copy(setQx(_q1, -out.phi)).multiply(_qa);
      out.psi = -leg.hsTd;                                        // hoof toe-up about the coffin (heel first)
      return out;
    }

    /** Swinging leg, animated in joint space: lift-off state + velocity → touchdown IK state,
     *  plus flexion bumps; a clearance pass scales the flexion if toe or heel would scuff. */
    function swingLeg(leg, dt) {
      const s = leg.s, j1 = leg.j1, jt = leg.jt;
      // landing state: the predicted touchdown fetlock / hoof frame as seen from the body pose
      // predicted for that instant (so the target posture does not depend on how far the body
      // still has to travel), solved with the current trunk posture. Its rate of change (same
      // target seen TD_DT later) is the joint velocity the stance phase will start with; the
      // swing ends with TD_VEL of that velocity, so the hoof decelerates to (almost) rest in the
      // world as it lands (swing-phase retraction) and joint motion stays smooth through it.
      // (solved as if the trunk had already sunk as far as this landing needs, so the target
      // posture never sits in the singular, fully stretched IK range; faded out before landing)
      const dLow = Math.max(0, neededDrop(leg.Std, leg.Frel, R_SOFT * legLen(leg, 0))) * (1 - smoothstep(0.75, 1, s));
      landingState(leg, leg.pTd, leg.pTdYaw, j1, true, dLow);
      landingState(leg, leg.pTd2, leg.pTd2Yaw, leg.j1b, false, dLow);
      // fore lift offset: joint change that raises the landing fetlock LIFT_H straight up (same
      // carpus); it varies only as slowly as the landing target, so weighting it in / out adds no
      // jerk, and away from the landing pose it still lifts the hoof (evalPose)
      if (leg.front && !leg.idleStep) {
        landingState(leg, leg.pTd, leg.pTdYaw, _jr, false, dLow, LIFT_H);
        leg.jl.beta = _jr.beta - j1.beta; leg.jl.th1 = _jr.th1 - j1.th1; leg.jl.el = _jr.el - j1.el;
      }
      for (let i = 0; i < 6; i++) {
        const key = JK[i];
        leg.j1d[key] = TD_VEL * clamp((leg.j1b[key] - j1[key]) / TD_DT, -3, 3);
      }
      const sp = swingParams(leg, leg.idleStep, _sp);
      swingBlend(leg, s, jt, _ev, sp);
      // clearance gain: the smallest flexion scale that keeps toe and heel above the margin now
      // and GAIN_LOOK seconds ahead (short / decelerating steps: the cannon swings through under
      // a forearm that is barely protracted), followed by a critically damped spring, so the
      // gain rises early enough and never kinks a joint trajectory (frame-rate independent)
      const dtc = Math.max(dt, 0);
      let kT = 1;
      if (s > 0.06 && s < 0.9) {
        if (s < 0.8) {
          swingBlend(leg, Math.min(0.88, s + GAIN_LOOK / Math.max(leg.swDur, 0.2)), _jtF, _evF, sp);
          kT = gainFor(leg, sp, _jtF, _evF);
        }
        if (s > 0.1) kT = Math.max(kT, gainFor(leg, sp, jt, _ev));
      }
      leg.kcV += (GAIN_W * GAIN_W * (kT - leg.kc) - 2 * GAIN_W * leg.kcV) * dtc;
      leg.kc = clamp(leg.kc + leg.kcV * dtc, 1, 2.5);
      if (leg.kc <= 1 && leg.kcV < 0) leg.kcV = 0;
      evalPose(leg, sp, leg.kc, jt, _ev);
      // final approach: the blend into the landing posture (which carries part of the stance
      // joint velocity) can tip the toe a few mm into the ground just before contact (fast walk
      // on tight bends) where no flexion bump is left to lift it; tilt the hoof about the coffin
      // joint just enough to keep toe and heel out of the ground (no-op without penetration)
      if (s > 0.6) hoofGuard(leg, smoothstep(0.6, 0.75, s));
      leg.flex = leg.j.flex;
      leg.F.copy(leg.Fact);
    }
    /** Joint blend (lift-off state + velocity → landing state + velocity) and flexion-bump
     *  weights / clearance margin at swing progress s. */
    function swingBlend(leg, s, jt, E, sp) {
      for (let i = 0; i < 6; i++) { const key = JK[i]; jt[key] = hermJ(leg, key, leg.j1[key], s) + leg.j1d[key] * leg.swDur * vel5e(s); }
      jt.sig = leg.sigma;
      jt.ratio = leg.j1.ratio;
      // fore (walking) swing: terminal-swing lift weight and hoof-levelling weight (see evalPose)
      const fw = leg.front && !leg.idleStep;
      // (quintic ramps: no acceleration step where they start / end, none at touchdown)
      E.wl = fw ? minJerk((s - LIFT_IN[0]) / (LIFT_IN[1] - LIFT_IN[0])) * (1 - minJerk((s - LIFT_OUT) / (1 - LIFT_OUT))) : 0;
      E.wLev = fw ? minJerk((s - LEVEL_S[0]) / (LEVEL_S[1] - LEVEL_S[0])) : 0;
      const TT = sp.T;
      E.bFlex = bump3(s, TT.flex[0], TT.flex[1], TT.flex[2]); E.bEl = bump3(s, TT.el[0], TT.el[1], TT.el[2]);
      E.bPhi = bump3(s, TT.phi[0], TT.phi[1], TT.phi[2]); E.bPro = bump3(s, TT.pro[0], TT.pro[1], TT.pro[2]);
      E.w0 = 1 - smoothstep(0, 0.4, s); E.w1 = smoothstep(0.55, 1, s);
      // clearance margin (lowest of toe / heel above the terrain): hind hooves are kept ≈ 8 cm up
      E.margin = (leg.front ? 0.045 : 0.08) * smoothstep(0.04, 0.25, s) * (1 - smoothstep(0.7, 0.95, s));
    }
    /** Smallest clearance gain in [1, 2.5] that keeps toe and heel above the margin (secant). */
    function gainFor(leg, sp, jt, E) {
      const d = evalPose(leg, sp, 1, jt, E);
      if (d <= 1e-4) return 1;
      let k0 = 1, d0 = d, k1 = 1.1, d1 = evalPose(leg, sp, k1, jt, E);
      for (let it = 0; it < 5 && d1 > 1e-4 && k1 < 2.5; it++) {
        const slope = (d1 - d0) / (k1 - k0);
        const k2 = clamp(slope < -1e-3 ? k1 - d1 / slope : k1 + 0.3, k1 + 0.005, 2.5);
        k0 = k1; d0 = d1; k1 = k2; d1 = evalPose(leg, sp, k1, jt, E);
      }
      return k1;
    }
    function hoofGuard(leg, w) {
      const dT = leg.toeW.y - G.terrainHeight(leg.toeW.x, leg.toeW.z);
      const dH = leg.heelW.y - G.terrainHeight(leg.heelW.x, leg.heelW.z);
      if ((dT >= 0 && dH >= 0) || w <= 0) return;
      // height change of toe / heel per radian of hoof rotation about its lateral axis: (a × r).y
      _v1.set(1, 0, 0).applyQuaternion(leg.qH);
      const kT = _v1.z * (leg.toeW.x - leg.C.x) - _v1.x * (leg.toeW.z - leg.C.z);
      const kH = _v1.z * (leg.heelW.x - leg.C.x) - _v1.x * (leg.heelW.z - leg.C.z);
      if (Math.abs(kT - kH) < 1e-4) return;
      // lift the lower point to the ground (eased in: pen²/(pen+ε) has zero slope at contact, so
      // the hoof does not flick at small time steps; leaves < ε); if that would sink the other
      // point, level them instead
      const lowT = dT < dH, d = lowT ? dT : dH, k = lowT ? kT : kH, dO = lowT ? dH : dT, kO = lowT ? kH : kT;
      const pen = -d, lift = (pen * pen) / (pen + 0.0015);
      let a = Math.abs(k) > 1e-4 ? lift / k : 0;
      if (dO + kO * a < 0 || Math.abs(k) <= 1e-4) a = (dH - dT) / (kT - kH);
      a = clamp(a, -5 * DEG, 5 * DEG) * w;
      if (Math.abs(a) < 1e-6) return;
      leg.qH.multiply(setQx(_q1, a));
      distalFK(leg);
    }
    /** Swing pose for clearance gain kc from the joint blend jt and bump weights E (swingBlend);
     *  returns how far toe or heel is below the clearance margin (m, > 0 = scuffing). */
    const _ev = { bFlex: 0, bEl: 0, bPhi: 0, bPro: 0, w0: 0, w1: 0, margin: 0, wl: 0, wLev: 0 };
    const _evF = { bFlex: 0, bEl: 0, bPhi: 0, bPro: 0, w0: 0, w1: 0, margin: 0, wl: 0, wLev: 0 }, _jtF = Jn();   // look-ahead
    const _jr = Jn();   // raised landing state (lift offset)
    function evalPose(leg, sp, kc, jt, E) {
      const J = leg.j;
      jCopy(J, jt);
      J.th1 = jt.th1 + sp.pro * E.bPro;
      J.flex = softMax(jt.flex + kc * sp.flex * E.bFlex, (leg.front ? 105 : 75) * DEG, 18 * DEG);
      J.el = jt.el + kc * sp.el * E.bEl;
      J.phi = softMax(jt.phi + kc * sp.phi * E.bPhi, 86 * DEG, 22 * DEG);
      J.psi = jt.psi + sp.psi * E.bPhi;
      J.ratio = jt.ratio;
      if (E.wl > 0) {
        // lift (fore swing): the hoof rides higher through terminal swing and is set down almost
        // vertically; the weight is 0 (zero slope / curvature) at touchdown, so the landing is unchanged
        const jl = leg.jl;
        J.beta += E.wl * jl.beta; J.th1 += E.wl * jl.th1; J.el += E.wl * jl.el;
      }
      if (E.wLev > 0) {
        // levelling: the fetlock / coffin take the angles that give the pastern and hoof their
        // landing pitch with the CURRENT proximal joints (the hoof is presented flat, heel first,
        // while the carpus is still extending); at touchdown this equals the landing state
        const lr = leg.front ? 1 : -1, j1 = leg.j1;
        const dProx = J.th1 + J.el + lr * J.flex - (j1.th1 + j1.el + lr * j1.flex);
        J.phi = lerp(J.phi, j1.phi - dProx, E.wLev);
        J.psi = lerp(J.psi, j1.psi, E.wLev);
      }
      fkApply(leg, J);
      // distal: pure flexion about the joint axes, plus the small out-of-plane residual
      // (hoof yaw / terrain tilt) blended out after lift-off and in before touchdown
      leg.qP.copy(leg.qLowerW).multiply(setQx(_q1, J.phi));
      if (E.w0 > 0) leg.qP.multiply(_q2.identity().slerp(leg.R0, E.w0));
      if (E.w1 > 0) leg.qP.multiply(_q2.identity().slerp(leg.R1, E.w1));
      leg.qH.copy(leg.qP).multiply(setQx(_q1, J.psi));
      distalFK(leg);
      const d1 = G.terrainHeight(leg.toeW.x, leg.toeW.z) + E.margin - leg.toeW.y;
      const d2 = G.terrainHeight(leg.heelW.x, leg.heelW.z) + E.margin - leg.heelW.y;
      return Math.max(d1, d2);
    }

    function legsIK(dt) {
      for (const leg of legs) {
        if (leg.stance) stanceLeg(leg, dt); else swingLeg(leg, dt);
        leg.bPast.quaternion.copy(_qi.copy(leg.qLowerW).invert()).multiply(leg.qP);
        leg.bHoof.quaternion.copy(_qi.copy(leg.qP).invert()).multiply(leg.qH);
        distalFK(leg);
        leg.ikErr = leg.Fact.distanceTo(leg.F);
      }
    }

    /* ---------------------- neck, head, ears, jaw, tail ----------------- */
    const NECK = [B.neck1, B.neck2, B.neck3, B.neck4];
    const TAIL = [B.tail1, B.tail2, B.tail3, B.tail4, B.tail5];
    const NY = [0.22, 0.22, 0.2, 0.16], NP = [0.32, 0.26, 0.2, 0.1], NO = [1, 0.6, 0.35, 0.18];
    const TAIL_LAG = [30, 14, 10, 7, 5];   // rad/s, follow rate of each tail segment
    const _qn = Qn(), _qd = Qn(), _qf = Qn();

    function lookTargets(dt) {
      look.timer -= dt;
      if (mode === 'idle' || speed < 0.1) {
        if (look.timer <= 0) {
          const r = rand();
          if (r < 0.3) { look.tYaw = 0; look.tPitch = 0; }
          else { look.tYaw = (rand() * 2 - 1) * 0.75; look.tPitch = -0.22 + rand() * 0.4; }
          look.timer = 2.5 + rand() * 6;
        }
      } else {
        // anticipate turns: look toward a point further along the path
        G.path.pointAt(sPath + 12, _la);
        const ang = wrapPi(Math.atan2(_la.x - pos.x, _la.z - pos.z) - yaw);
        if (look.timer <= 0) { look.glance = rand() < 0.5 ? (rand() * 2 - 1) * 0.3 : 0; look.timer = 3 + rand() * 7; }
        look.tYaw = clamp(ang * 0.9, -0.45, 0.45) + look.glance;
        look.tPitch = -0.04 + 0.03 * Math.sin(clock * 0.31);
      }
      // critically damped springs → eased head turns
      const w = 2.6;
      look.vy += (w * w * (look.tYaw - look.yaw) - 2 * w * look.vy) * dt; look.yaw += look.vy * dt;
      look.vp += (w * w * (look.tPitch - look.pitch) - 2 * w * look.vp) * dt; look.pitch += look.vp * dt;
    }

    function poseNeckHead(dt) {
      lookTargets(dt);
      // fore-aft neck oscillation twice per stride, locked to the fore footfalls (LF 0.14, RF 0.64)
      // giraffe neck pump (field data): most extended in early fore stance, most flexed
      // (forward / down) at fore mid-stance, twice per stride; larger at faster walks
      const osc = 3.5 * DEG * ampF * Math.cos(2 * TAU * (phase - (LIMB_PHASE + 0.5 * dutyFactor(speed))));
      const breath = 0.4 * DEG * Math.sin(breathPh - 0.6);
      const mean = 4 * DEG * walkF;     // neck carried a little more forward when walking
      // standing, the head is never statue-still between look-around turns: slow 0.1–0.3 Hz drift
      // of ≈ 1–2° in yaw and pitch (smooth value noise of the clock, so reset() replays it)
      const idleW = 1 - walkF;
      const lYaw = look.yaw + idleW * 2.4 * DEG * (2 * U.noise2(clock * 0.17, 3.3) - 1 + 0.5 * (2 * U.noise2(clock * 0.29, 8.1) - 1));
      const lPitch = look.pitch + idleW * 1.8 * DEG * (2 * U.noise2(clock * 0.13, 5.7) - 1 + 0.5 * (2 * U.noise2(clock * 0.27, 1.9) - 1));
      _qn.copy(Qchest);
      for (let k = 0; k < 4; k++) {
        const p = NP[k] * lPitch + NO[k] * osc + (k === 0 ? mean + breath : 0);
        setQypr(NECK[k].quaternion, NY[k] * lYaw, p, 0);
        _qn.multiply(NECK[k].quaternion);
      }
      // gaze stabilisation: head keeps a steady world orientation (80 %) relative to heading
      setQypr(_qd, lYaw, 0.12 * lPitch - 0.5 * trunk.slope, 0);
      _qd.premultiply(Qg);
      _qi.copy(_qn).invert();
      _qd.premultiply(_qi);                                  // stabilised local
      setQypr(_qf, 0.18 * lYaw, 0.12 * lPitch, 0);           // free local
      B.head.quaternion.copy(_qf).slerp(_qd, 0.8);
    }

    function poseJawEarsBlink(dt) {
      // chewing (rumination) bouts, mostly when standing
      jaw.timer -= dt;
      if (jaw.timer <= 0) {
        const idle = mode === 'idle' || speed < 0.1;
        jaw.on = rand() < (idle ? 0.7 : 0.2);
        jaw.timer = jaw.on ? 6 + rand() * 14 : 4 + rand() * 10;
      }
      jaw.env = damp(jaw.env, jaw.on ? 1 : 0, 2.5, dt);
      jaw.ph = (jaw.ph + dt * TAU * 1.35) % TAU;
      // ruminants grind sideways with the lips nearly closed: small gape, larger lateral swing
      const open = jaw.env * (0.5 + 2.5 * (0.5 - 0.5 * Math.cos(jaw.ph))) * DEG;
      setQypr(B.jaw.quaternion, jaw.env * 3.5 * DEG * Math.sin(jaw.ph + 0.9), open, 0);

      for (let i = 0; i < 2; i++) {
        const e = ears[i];
        e.swTimer -= dt;
        if (e.swTimer <= 0) { e.tsw = (rand() * 2 - 1) * 0.35 - 0.1 * walkF; e.swTimer = 1.5 + rand() * 5; }
        e.sw = damp(e.sw, e.tsw, 3, dt);
        e.timer -= dt;
        if (e.timer <= 0) { e.flickT = 0; e.timer = 2 + rand() * 6; }
        let fl = 0;
        if (e.flickT >= 0) {
          e.flickT += dt;
          const x = e.flickT / 0.32;
          fl = x < 1 ? Math.sin(Math.PI * x) : 0;
          if (x >= 1) e.flickT = -1;
        }
        const drift = (1 - 0.6 * walkF) * 0.07 * (2 * U.noise2(clock * 0.21, 13.7 + 5 * i) - 1);   // slow ear drift
        const sw = e.sw + 0.55 * fl + drift, raise = 0.06 + 0.04 * Math.sin(clock * 0.7 + i * 2) - 0.25 * fl + 0.4 * drift;
        const bone = i === 0 ? B.ear_L : B.ear_R, sg = i === 0 ? 1 : -1;
        setQypr(bone.quaternion, sg * sw, 0, sg * raise);
      }

      if (giraffe.setBlink) {
        blink.timer -= dt;
        if (blink.timer <= 0) { blink.t = 0; blink.timer = 3 + rand() * 5; if (rand() < 0.15) blink.timer = 0.35; }
        let v = 0;
        if (blink.t >= 0) {
          blink.t += dt;
          const t = blink.t;
          v = t < 0.07 ? smoothstep(0, 0.07, t) : 1 - smoothstep(0.07, 0.2, t);
          if (t >= 0.2) { blink.t = -1; v = 0; }
        }
        giraffe.setBlink(v);
      }
    }

    function poseTail(dt) {
      // hips acceleration in the hips frame drives a damped pendulum; distal segments lag.
      // (finite differences: a zero / sub-0.1 ms step is skipped rather than divided by, and
      // the first velocity after a reset seeds the history instead of reading as a jolt)
      if (!tail.init) { tail.prevP.copy(Phips); tail.prevV.set(0, 0, 0); tail.acc.set(0, 0, 0); tail.nHist = 0; tail.init = true; }
      else if (dt > 1e-4) {
        _v1.copy(Phips).sub(tail.prevP).divideScalar(dt);
        if (tail.nHist > 0) {
          _v2.copy(_v1).sub(tail.prevV).divideScalar(dt);
          tail.acc.lerp(_v2, 1 - Math.exp(-12 * dt));
        }
        tail.prevP.copy(Phips); tail.prevV.copy(_v1); tail.nHist = 1;
      }
      _qi.copy(Qhips).invert();
      _v2.copy(tail.acc).applyQuaternion(_qi);
      const accLat = clamp(_v2.x, -4, 4), accFwd = clamp(_v2.z, -4, 4);
      // swish events
      tail.swishTimer -= dt;
      if (tail.swishTimer <= 0 && tail.swishT < 0) { tail.swishT = 0; tail.swishTimer = (mode === 'idle' ? 4 : 7) + rand() * 9; }
      let env = 0;
      if (tail.swishT >= 0) { tail.swishT += dt; const x = tail.swishT / 1.8; env = x < 1 ? Math.sin(Math.PI * x) : 0; if (x >= 1) tail.swishT = -1; }
      const w0 = TAU * 0.85, z = 0.22;
      const tgtA = -0.8 * trunk.roll, tgtB = 0.8 * trunk.slope + 0.04 * walkF;
      tail.va += (-w0 * w0 * (tail.a - tgtA) - 2 * z * w0 * tail.va - 1.4 * accLat) * dt; tail.a += tail.va * dt;
      tail.vb += (-w0 * w0 * (tail.b - tgtB) - 2 * z * w0 * tail.vb - 1.0 * accFwd) * dt; tail.b += tail.vb * dt;
      tail.a = clamp(tail.a, -0.6, 0.6); tail.b = clamp(tail.b, -0.4, 0.6);
      const walkSway = 3 * DEG * ampF * Math.cos(TAU * (phase - 0.3));
      let prevA = 0, prevB = 0;
      for (let k = 0; k < 5; k++) {
        const lam = TAIL_LAG[k];
        const srcA = k === 0 ? tail.a + walkSway : tail.lat[k - 1];
        const srcB = k === 0 ? tail.b : tail.fa[k - 1];
        tail.lat[k] = damp(tail.lat[k], srcA, lam, dt);
        tail.fa[k] = damp(tail.fa[k], srcB, lam, dt);
        const wave = 0.42 * env * Math.sin(TAU * 1.15 * clock - 0.75 * k);
        const lift = k === 0 ? 0.25 * env : 0;
        setQypr(TAIL[k].quaternion, 0, tail.fa[k] - prevB + lift, tail.lat[k] - prevA + wave);
        prevA = tail.lat[k]; prevB = tail.fa[k];
      }
    }

    /* ------------------------------ step ------------------------------- */
    function step(dt) {
      clock += dt;
      const vt = targetV();
      // footstep planning follows the slider through a critically damped filter (continuous
      // rate of change, so re-planned swings do not kink when the slider moves)
      if (dt > 0) {
        vtPredV += (VTP_W * VTP_W * (vt - vtPred) - 2 * VTP_W * vtPredV) * dt;
        vtPred += vtPredV * dt;
      }                                   // (a zero step leaves the filter as it is)
      // 1. speed (critically damped, acceleration limited)
      if (mode === 'walk') {
        accel += (SPEED_W * SPEED_W * (vt - speed) - 2 * SPEED_W * accel) * dt;
        accel = clamp(accel, -ACC_MAX, ACC_MAX);
        speed += accel * dt;
        if (speed < 0) { speed = 0; if (accel < 0) accel = 0; }
        if (speed > MAX_SPEED) { speed = MAX_SPEED; if (accel > 0) accel = 0; }
      }
      // 2. steering: pure pursuit on G.path, yaw rate limited & smoothed
      if (speed > 1e-4) {
        sPath = G.path.closestS(pos.x, pos.z, sPath);
        G.path.pointAt(sPath + LOOKAHEAD, _la);
        const alpha = wrapPi(Math.atan2(_la.x - pos.x, _la.z - pos.z) - yaw);
        const wCmd = clamp((speed * 2 * Math.sin(alpha)) / LOOKAHEAD, -YAW_RATE_MAX, YAW_RATE_MAX);
        yawRate = damp(yawRate, wCmd, 2.5, dt);
      } else yawRate = damp(yawRate, 0, 4, dt);
      yaw = wrapPi(yaw + yawRate * dt);   // every use of yaw is periodic (sin/cos/quaternions)
      pos.x += speed * Math.sin(yaw) * dt;
      pos.z += speed * Math.cos(yaw) * dt;
      pos.y = G.terrainHeight(pos.x, pos.z);
      group.position.copy(pos);
      setQy(group.quaternion, yaw);

      walkF = smoothstep(0.05, 0.8, speed);
      ampF = clamp(speed / 1.2, 0, 1.4) * walkF;
      const f = strideFreq(speed), duty = dutyFactor(speed);

      // 3. footfall state machine
      if (mode === 'walk') walkStates(dt, f, duty, vt); else idleStates(dt, vt);

      // 4. pose
      G.resetRig(rig);
      trunkTargets(dt, duty);
      legTargets(f, dt);
      solveTrunk(dt);
      legsIK(dt);
      poseNeckHead(dt);
      poseJawEarsBlink(dt);
      poseTail(dt);

      // NaN guard: never let a bad value reach the skeleton
      let bad = false;
      for (const b of rig.list) { const q = b.quaternion; if (isBad(q.x + q.y + q.z + q.w) || isBad(b.position.x + b.position.y + b.position.z)) { bad = true; break; } }
      if (bad) { gait.debug.nanCount++; G.resetRig(rig); }
      nanStreak = bad ? nanStreak + 1 : 0;
      // a non-finite core state (or a pose that stays broken) would never recover by itself:
      // start over on the path (never observed; last-resort safety for hours-long sessions)
      if (!inReset && (nanStreak > 10 || isBad(pos.x + pos.z + yaw + yawRate + speed + accel + phase + trunk.dF + trunk.dH))) {
        gait.debug.nanCount++; nanStreak = 0; reset();
      }

      gait.speed = speed; gait.phase = phase; gait.mode = mode;
      const feet = gait.debug.feet;
      for (let i = 0; i < 4; i++) {
        const leg = legs[i];
        feet[i].planted = leg.stance;
        feet[i].flat = leg.stance && !(leg.hs > 1e-7);   // heel-first roll finished (toe on the terrain)
        feet[i].target.copy(leg.stance ? leg.T : leg.Ttd);
      }
      gait.debug.mode = mode;
      gait.debug.dropFront = trunk.useF; gait.debug.dropHind = trunk.useH;
    }

    /* ------------------------------ reset ------------------------------ */
    let inReset = false, nanStreak = 0;
    function reset() {
      inReset = true;
      G.path.pointAt(0, pos);
      G.path.tangentAt(0, _v1);
      yaw = Math.atan2(_v1.x, _v1.z);
      yawRate = 0; speed = 0; accel = 0; sPath = 0; phase = 0; mode = 'idle'; idleCooldown = 0.5;
      stepShift = 0; clock = 0; breathPh = 0; startT = 1e3; vtPred = 0; vtPredV = 0;
      group.position.copy(pos);
      setQy(group.quaternion, yaw);
      legs.forEach((leg, i) => restoreLeg(leg, legFresh[i]));   // complete fresh leg state
      for (const leg of legs) {
        neutralToeWorld(leg, pos.x, pos.z, yaw, leg.T);
        G.terrainNormal(leg.T.x, leg.T.z, leg.nrm);
        leg.yawF = yaw;
        leg.stance = true; leg.bo = 0; leg.u = 0; leg.skip = false; leg.decided = false; leg.willLift = true; leg.prelift = false;
        leg.s = 0; leg.swPhase = 0; leg.idleStep = false; leg.kc = 1; leg.pPrev = 0; leg.c0 = 0; leg.early = false; leg.idleLoad = 0;
        leg.nHist = 0; leg.dtLast = 0; leg.resumeT = 1e3;
        leg.Ttd.copy(leg.T); leg.yawTd = yaw; leg.nTd.copy(leg.nrm);
      }
      // snap smoothed terrain offsets
      for (const leg of legs) { toWorldXZ(leg.nToe.x, leg.nToe.z, pos.x, pos.z, yaw, _v1); leg.hN = G.terrainHeight(_v1.x, _v1.z) - pos.y; }
      trunk.hF = 0.5 * (legs[1].hN + legs[3].hN); trunk.hH = 0.5 * (legs[0].hN + legs[2].hN);
      trunk.hL = 0.5 * (legs[0].hN + legs[1].hN); trunk.hR = 0.5 * (legs[2].hN + legs[3].hN);
      trunk.dF = trunk.dH = trunk.vF = trunk.vH = 0;
      resetSecondary();
      step(0);
      inReset = false;
    }

    const gait = {
      /** Desired speed in m/s (0..2.2); 0 = stand idle. */
      targetSpeed: 1.1,
      /** Current smoothed speed (m/s), read-only. */
      speed: 0,
      /** Global stride phase [0, 1): LH touchdown at 0, LF 0.14, RH 0.5, RF 0.64. Read-only. */
      phase: 0,
      /** 'walk' or 'idle', read-only. */
      mode: 'idle',
      debug: {
        feet: legs.map((l) => ({ name: l.name, planted: true, flat: true, target: new THREE.Vector3() })),
        mode: 'idle', dropFront: 0, dropHind: 0, nanCount: 0,
        need: { softF: 0, softH: 0, hardF: 0, hardH: 0, smoothF: 0, smoothH: 0 },
        legs: legs,                       // internal leg state (read-only, for inspection and overlays)
        strideFreq: strideFreq, dutyFactor: dutyFactor,
      },
      /** Optional callback (legName, 'touchdown'|'liftoff', time). */
      onEvent: null,
      update(dt) {
        dt = Math.min(Math.max(+dt || 0, 0), 0.25);
        const n = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
        for (let i = 0; i < n; i++) step(dt / n);
      },
      reset: reset,
    };
    reset();
    return gait;
  };
})();

;
/* hero: transparent, side-on walking giraffe that loops across its container */
G.terrainHeight = () => 0;
G.terrainNormal = (x, z, out) => (out || new THREE.Vector3()).set(0, 1, 0);
G.path = { pointAt: (s, o) => (o || new THREE.Vector3()).set(0, 0, s),
  tangentAt: (s, o) => (o || new THREE.Vector3()).set(0, 0, 1), closestS: (x, z) => z, distance: (x) => Math.abs(x) };
Object.assign(G.COAT_COLORS, { base: new THREE.Color(0xf1e3c4), patch: new THREE.Color(0xa3602f), patchDark: new THREE.Color(0x7a4020) });

function mount(el) {
  const speed = parseFloat(el.dataset.speed || '0.9');
  const side = el.dataset.direction === 'right' ? -1 : 1;
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }); } catch (e) { return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const sky = new THREE.Scene();
  sky.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide,
    vertexShader: 'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: 'varying vec3 p;void main(){float h=normalize(p).y;vec3 c=h>0.?mix(vec3(.85,.82,.78),vec3(.45,.6,.9),h):mix(vec3(.5,.33,.2),vec3(.25,.13,.07),-h);gl_FragColor=vec4(c,1.);}' })));
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(sky).texture;
  scene.add(new THREE.HemisphereLight(0xcfdcf5, 0x8a6040, 0.5));
  const sun = new THREE.DirectionalLight(0xfff0d8, 3.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 6, bottom: -5, near: 1, far: 30 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.22 }));
  floor.receiveShadow = true;
  scene.add(floor);

  const giraffe = G.createGiraffe();
  scene.add(giraffe.group);
  const gait = G.createGait(giraffe);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  gait.targetSpeed = calm ? 0 : speed;

  const camera = new THREE.PerspectiveCamera(14, 1, 1, 200);
  let TALL = 5.1, MID = 2.3, dist = 20;
  let width = 10, span = 16, offset = 0, screenX = 0, first = true;
  function resize() {
    const w = el.clientWidth || 1, h = el.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    TALL = Math.max(5.1, 4.8 / camera.aspect);   // the whole giraffe fits on narrow screens
    MID = TALL / 2 - 0.25;
    dist = TALL / 2 / Math.tan(THREE.MathUtils.degToRad(7));
    width = TALL * camera.aspect;
    span = width + 5.5;
    if (first) { offset = span / 2 - (calm ? 0 : width * 0.05); first = false; }
  }
  new ResizeObserver(resize).observe(el);
  resize();

  let held = false, hover = false;
  function over(e) {
    const r = el.getBoundingClientRect();
    const gx = r.left + r.width * (0.5 + screenX / width);
    return e.clientY > r.top && e.clientY < r.bottom && Math.abs(e.clientX - gx) < r.height * 0.33;
  }
  window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') hover = over(e); });
  window.addEventListener('click', (e) => { if (over(e)) held = !held; });

  let visible = true, last = 0;
  new IntersectionObserver((en) => { visible = en[0].isIntersecting; }).observe(el);
  function draw() {
    const z = giraffe.group.position.z;
    const m = (((z + offset) % span) + span) % span;
    screenX = side * (span / 2 - m);
    const cz = z + side * screenX;
    camera.position.set(side * dist, MID + 0.5, cz);
    camera.lookAt(0, MID, cz);
    sun.position.set(side * 7, 10, z + 5);
    sun.target.position.set(0, 1.5, z);
    floor.position.z = z;
    renderer.render(scene, camera);
  }
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000 || 0, 0.05);
    last = now;
    if (!visible) return;
    gait.targetSpeed = held || hover || calm ? 0 : speed;
    gait.update(dt);
    draw();
  }
  gait.update(1 / 60);
  draw();
  requestAnimationFrame(frame);
  el.giraffe = { gait, draw, get x() { return screenX / width; }, step: (s) => { for (let i = 0; i < s * 60; i++) gait.update(1 / 60); draw(); } };
}
/* Site integration (the giraffe itself is unchanged): mount each walker only when it is about to be seen, so the page
   paints first; the hero walker is skipped on small screens (battery / CPU); data-min-width sets that limit. */
document.querySelectorAll('[data-giraffe]').forEach((el) => {
  const minW = parseInt(el.dataset.minWidth || '0', 10);
  const go = () => { if (el.dataset.mounted) return; el.dataset.mounted = '1'; mount(el); el.classList.add('is-ready'); };
  const ok = () => window.innerWidth >= minW && !(navigator.connection && navigator.connection.saveData);
  if (!ok()) return;
  if (el.dataset.eager) { (window.requestIdleCallback || ((f) => setTimeout(f, 600)))(go, { timeout: 2500 }); return; }
  new IntersectionObserver((en, ob) => { if (en.some((e) => e.isIntersecting)) { ob.disconnect(); go(); } }, { rootMargin: '300px' }).observe(el);
});
