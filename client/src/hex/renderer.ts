import type { BattleHexSurface, HexInteractionEvent, JuiceEvent } from "../contracts";
import type {
  BattleSnapshotView,
  BattleUnitView,
  Direction,
  Element,
  HexDto,
  PlyAction,
  StoneDto,
  TileView,
  WeaponKind,
} from "../generated/equanimity_wire";
import { getActiveUnitId, resolveBowTargetClick } from "../ui/preview";
import {
  HEX_RADIUS,
  MAX_STONE_WEIGHT,
  directionStep,
  directionToHex,
  hexKey,
  hexToPixel,
  nescientFootprintHexes,
  pixelToHex,
  stoneWeight,
} from "./geometry";

export type HighlightKind = "move" | "attack" | "sextant";
export type CameraPreset = "flat" | "iso" | "horizon";
export type SunPreset = "horizon" | "front" | "zenith";
export type RetroMode = "hd" | "n64_240" | "snes_224" | "snes_hi";

export interface WebGLHexSurfaceOptions {
  readonly container: HTMLElement;
  readonly localPlayerId?: number;
  readonly baseAssetUrl?: string;
}

interface LoadedMesh {
  readonly vao: WebGLVertexArrayObject;
  readonly vertCount: number;
  readonly worldScale: boolean;
  readonly saddleY: number;
  readonly bMin: readonly [number, number, number];
  readonly bSize: readonly [number, number, number];
}

export interface ProjectedUnitAnchor {
  readonly unit: BattleUnitView;
  readonly screenX: number;
  readonly screenY: number;
  readonly visible: boolean;
}

interface UnitAnimState {
  wx: number;
  wy: number;
  wz: number;
  facingRad: number;
  offX: number;
  offZ: number;
  flash: number;
  flashR: number;
  flashG: number;
  flashB: number;
}

interface ActiveVfx {
  readonly kind: "arc" | "beam" | "ring" | "slash" | "shield" | "shatter";
  readonly points: readonly (readonly [number, number, number])[];
  readonly color: readonly [number, number, number];
  readonly startMs: number;
  readonly durationMs: number;
  readonly width?: number;
}

const SQRT3 = Math.sqrt(3);

const ELEM_RGB: Readonly<Record<Element, readonly [number, number, number]>> = {
  earth: [1.00, 0.78, 0.16],
  fire:  [1.00, 0.20, 0.54],
  wind:  [0.18, 0.96, 0.62],
  ice:   [0.14, 0.80, 1.00],
};

const EATON_PLATES: Readonly<Record<Element, readonly [number, number, number]>> = {
  earth: [0.80, 0.58, 0.02],
  fire:  [0.84, 0.08, 0.44],
  wind:  [0.06, 0.80, 0.38],
  ice:   [0.04, 0.54, 0.88],
};

const NESCIENT_MESH_BY_ELEM: Readonly<Record<Element, string>> = {
  earth: "09_earth_bear",
  fire:  "10_fire_panther",
  wind:  "11_wind_hawk",
  ice:   "12_ice_stag",
};

const ALL_MESH_IDS: readonly string[] = [
  "01_sword_female", "02_sword_male",
  "03_bow_female",   "04_bow_male",
  "05_glove_female", "06_glove_male",
  "07_wand_female",  "08_wand_male",
  "09_earth_bear",   "10_fire_panther",
  "11_wind_hawk",    "12_ice_stag",
  "nescient_pad",
];

function scientMeshId(weapon: WeaponKind, unitId: number): string {
  const female = (unitId % 2) === 0;
  switch (weapon) {
    case "sword": return female ? "01_sword_female" : "02_sword_male";
    case "bow":   return female ? "03_bow_female"   : "04_bow_male";
    case "glove": return female ? "05_glove_female" : "06_glove_male";
    case "wand":  return female ? "07_wand_female"  : "08_wand_male";
  }
}

function elemIndex(e: Element): number {
  return e === "earth" ? 0 : e === "fire" ? 1 : e === "wind" ? 2 : 3;
}

function dirFacingRad(dir: Direction): number {
  const s = directionStep(dir);
  const p = hexToPixel(s, 1.0);
  return Math.atan2(p.x, p.y);
}

function tileHeightFromComp(comp: StoneDto, heightScale = 1.2): number {
  const w = stoneWeight(comp);
  if (w <= 0) return 0.04;
  return 0.14 + Math.pow(w / MAX_STONE_WEIGHT, 1.22) * 1.95 * heightScale;
}

function tileBounceRGB(comp: StoneDto): [number, number, number] {
  const e = Math.pow(comp.earth / 255, 0.88);
  const f = Math.pow(comp.fire / 255, 0.88);
  const w = Math.pow(comp.wind / 255, 0.88);
  const i = Math.pow(comp.ice / 255, 0.88);
  return [
    Math.min(1, EATON_PLATES.earth[0] * e + EATON_PLATES.fire[0] * f + EATON_PLATES.wind[0] * w + EATON_PLATES.ice[0] * i),
    Math.min(1, EATON_PLATES.earth[1] * e + EATON_PLATES.fire[1] * f + EATON_PLATES.wind[1] * w + EATON_PLATES.ice[1] * i),
    Math.min(1, EATON_PLATES.earth[2] * e + EATON_PLATES.fire[2] * f + EATON_PLATES.wind[2] * w + EATON_PLATES.ice[2] * i),
  ];
}

function hexWorldXZ(hex: HexDto): [number, number] {
  const p = hexToPixel(hex, 1.0);
  return [p.x, p.y];
}

function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ============================================================================
// GLSL ES 3.00 Shaders (Locked Full HD Optical-Monolith + Dark Hex Globe)
// ============================================================================
const HEX_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aLocal;
layout(location=3) in float aIsTop;
layout(location=4) in vec3 aInstPosH;
layout(location=5) in vec4 aInstComp;
layout(location=6) in vec4 aInstFlags; // x=select/hover/preview, y=highlight bitmask (1=move, 2=attackTarget, 4=weaponRange), z=teamRel, w=unitElem(0..3)

uniform mat4 uViewProj;
uniform float uRadius;

out vec3 vWorld;
out vec3 vNorm;
out vec2 vLocal;
out float vIsTop;
out float vYNorm;
out vec4 vComp;
out vec4 vFlags;

void main() {
  vec3 world = vec3(
    aInstPosH.x + aPos.x * uRadius,
    aPos.y * aInstPosH.z,
    aInstPosH.y + aPos.z * uRadius
  );
  vWorld = world;
  vNorm = aNorm;
  vLocal = aLocal;
  vIsTop = aIsTop;
  vYNorm = aPos.y;
  vComp = aInstComp;
  vFlags = aInstFlags;
  gl_Position = uViewProj * vec4(world, 1.0);
}`;

const HEX_FS = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNorm;
in vec2 vLocal;
in float vIsTop;
in float vYNorm;
in vec4 vComp;
in vec4 vFlags;

uniform vec3 uColE;
uniform vec3 uColF;
uniform vec3 uColW;
uniform vec3 uColI;
uniform float uBoardDim;
uniform float uDistFactor;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uEyePos;

out vec4 fragColor;

float hexNormDist(vec2 p) {
  vec2 a = abs(p);
  return max(a.x, 0.5 * a.x + 0.8660254 * a.y) / 0.8660254;
}

void main() {
  vec3 rawAdd =
    uColE * pow(vComp.x, 0.78) +
    uColF * pow(vComp.y, 0.78) +
    uColW * pow(vComp.z, 0.78) +
    uColI * pow(vComp.w, 0.78);
  // Soft additive shoulder: pure elements stay blazingly vivid; 3-4 stacked elements bloom cleanly toward white!
  vec3 baseAdd = rawAdd / (vec3(1.0) + rawAdd * 0.42);

  vec3 color;
  if (vIsTop > 0.5) {
    float off = 0.115;
    vec2 dirs[4];
    dirs[0] = vec2(-0.7071,  0.7071);
    dirs[1] = vec2(-0.7071, -0.7071);
    dirs[2] = vec2( 0.7071, -0.7071);
    dirs[3] = vec2( 0.7071,  0.7071);
    vec3 cols[4]; cols[0] = uColE; cols[1] = uColF; cols[2] = uColW; cols[3] = uColI;
    float vals[4]; vals[0] = vComp.x; vals[1] = vComp.y; vals[2] = vComp.z; vals[3] = vComp.w;

    vec3 accRaw = vec3(0.022, 0.024, 0.032);
    for (int k = 0; k < 4; k++) {
      if (vals[k] <= 0.01) continue;
      float d = hexNormDist(vLocal - dirs[k] * off * (0.35 + 0.65 * vals[k]));
      float inside = 1.0 - smoothstep(0.915, 0.948, d);
      accRaw += cols[k] * pow(vals[k], 0.78) * inside;
    }
    vec3 acc = accRaw / (vec3(1.0) + accRaw * 0.42);

    float ang = atan(vLocal.y, vLocal.x) + 0.52359877;
    float parity = mod(floor(mod(ang, 6.2831853) / 1.04719755), 2.0);
    acc *= mix(0.88, 1.06, parity);

    float dHex = hexNormDist(vLocal);
    float rim = smoothstep(0.945, 0.988, dHex);
    color = mix(acc, mix(acc * 1.35 + vec3(0.18), vec3(0.92, 0.91, 0.88), 0.35), rim * 0.58);

    vec3 viewV = normalize(uEyePos - vWorld);
    vec3 halfH = normalize(uSunDir + viewV);
    float topSpec = pow(max(0.0, dot(vec3(0.0, 1.0, 0.0), halfH)), 22.0);
    color = color * (0.92 + 0.18 * clamp(uSunDir.y * 1.4, 0.0, 1.0)) + uSunCol * topSpec * 0.14;
    color *= mix(uBoardDim, 1.0, 0.48);

    // Tactical highlight bitmask: bit0(1)=legalMove (Cyan outer), bit1(2)=legalTarget (Gold lock-on), bit2(4)=weaponRange (Amber inner donut)
    int hBits = int(floor(vFlags.y + 0.5));
    if ((hBits & 4) != 0) {
      float rngRim = smoothstep(0.68, 0.74, dHex) * (1.0 - smoothstep(0.76, 0.81, dHex));
      color = mix(color, vec3(1.00, 0.62, 0.14), 0.12 + rngRim * 0.68);
    }
    if ((hBits & 1) != 0) {
      float lr = smoothstep(0.82, 0.91, dHex);
      color = mix(color, vec3(0.00, 0.90, 1.00), 0.14 + lr * 0.82);
    }

    // Occupied-tile Contact Moat + directional sun cast shadow + unmistakable TEAM ring
    // vFlags.z: +2.0 = ACTIVE ALLY, +1.0 = ALLY (YOU), -1.0 = ENEMY (FOE), +0.4 = WILD
    if (abs(vFlags.z) > 0.2) {
      vec3 uCol = (vFlags.w < 0.5) ? vec3(1.00, 0.78, 0.16)
                : (vFlags.w < 1.5) ? vec3(1.00, 0.22, 0.54)
                : (vFlags.w < 2.5) ? vec3(0.18, 0.96, 0.62)
                :                    vec3(0.14, 0.82, 1.00);
      vec2 sunXZ = normalize(uSunDir.xz + vec2(1e-4, 0.0));
      float shadOff = clamp(0.28 * (1.0 - uSunDir.y * 0.6), 0.06, 0.30);
      float castShad = 1.0 - smoothstep(0.32, 0.76, hexNormDist(vLocal + sunXZ * shadOff));
      float baseAO = 1.0 - smoothstep(0.36, 0.76, dHex);
      float darkMoat = max(baseAO * 0.80, castShad * 0.84);
      color = mix(color, vec3(0.015, 0.017, 0.025), darkMoat * (0.88 + 0.10 * uDistFactor));

      // Element crystal spill directly under the levitation gap
      float spill = 1.0 - smoothstep(0.10, 0.46, length(vLocal));
      color += uCol * spill * 0.24;

      // High-contrast dark separator halo so team rings pop off blazing White 1020 peaks too
      float sepBand = smoothstep(0.66, 0.70, dHex) * (1.0 - smoothstep(0.92, 0.96, dHex));
      color = mix(color, vec3(0.018, 0.018, 0.024), sepBand * 0.90);

      // Shape + Color Team Ring (orthogonal to element!):
      //   ALLY (YOU): Continuous unbroken CHALK-WHITE ring (+ electric CRT Cyan when Active Turn!)
      //   ENEMY (FOE): 6-segment notched AKIRA VERMILION (#FF2A2A) hazard ring
      //   WILD: 6 corner-tick SOLAR AMBER (#FF9E1B) ring
      float rw = 0.075 + 0.040 * uDistFactor;
      float ringBand = smoothstep(0.75 - rw, 0.78 - rw, dHex) * (1.0 - smoothstep(0.86, 0.89, dHex));
      float segPhase = fract((atan(vLocal.y, vLocal.x) + 3.14159265) / 1.04719755);

      if (vFlags.z > 0.75) {
        // ALLY (YOU): unbroken solid pure chalk-white (or blazing CRT Cyan on active turn)
        vec3 allyCol = (vFlags.z > 1.5) ? vec3(0.00, 0.94, 1.00) : vec3(0.96, 0.95, 0.92);
        color = mix(color, allyCol, ringBand);
      } else if (vFlags.z < -0.5) {
        // ENEMY (FOE): segmented/notched Akira Vermilion ring
        float dash = step(0.16, segPhase) * step(segPhase, 0.84);
        color = mix(color, vec3(1.00, 0.16, 0.14), ringBand * dash);
      } else {
        // WILD NESCIENT: corner-tick Solar Amber ring
        float tick = step(0.32, segPhase) * step(segPhase, 0.68);
        color = mix(color, vec3(1.00, 0.64, 0.12), ringBand * tick);
      }
    }

    // AUTHORITATIVE LEGAL ATTACK TARGET LOCK-ON (drawn ON TOP of moat/team ring so it is unmistakable!)
    if ((hBits & 2) != 0) {
      float outerLock = smoothstep(0.86, 0.92, dHex);
      float innerFill = 1.0 - smoothstep(0.65, 0.85, dHex);
      vec3 lockGold = vec3(1.00, 0.82, 0.22);
      color = mix(color, lockGold, outerLock * 0.98 + innerFill * 0.26);
    }

    // AUTHORITATIVE LEGAL MOUNT (bit4 = 16): emerald-gold outer frame/halo on mountable Wild Nescients!
    if ((hBits & 16) != 0) {
      float mountOuter = smoothstep(0.84, 0.92, dHex);
      float mountInner = 1.0 - smoothstep(0.62, 0.84, dHex);
      vec3 emeraldGold = mix(vec3(0.20, 0.98, 0.62), vec3(1.00, 0.84, 0.24), 0.45);
      color = mix(color, emeraldGold, mountOuter * 0.98 + mountInner * 0.24);
    }

    // LIVE ATTACK IMPACT BLAST ZONE (bit3 = 8): EVERY tile that WILL BE HIT by the previewed/hovered attack!
    if ((hBits & 8) != 0) {
      float blastEdge = smoothstep(0.78, 0.90, dHex);
      float crossHair = (1.0 - smoothstep(0.03, 0.08, abs(vLocal.x))) * step(abs(vLocal.y), 0.42)
                      + (1.0 - smoothstep(0.03, 0.08, abs(vLocal.y))) * step(abs(vLocal.x), 0.42);
      vec3 blastCol = vec3(1.00, 0.16, 0.42);
      vec3 hotCore  = vec3(1.00, 0.82, 0.90);
      color = mix(color, blastCol, 0.42 + blastEdge * 0.56);
      color = mix(color, hotCore, clamp(crossHair, 0.0, 1.0) * 0.65);
    }

    // Hover / Selected / Preview crisp signal frame (x: 1=hover, 2=selected/active, 3=pending confirm)
    if (vFlags.x > 0.5) {
      float sel = smoothstep(0.88, 0.95, dHex);
      vec3 sCol = (vFlags.x > 2.5) ? vec3(0.22, 1.00, 0.54)
                : (vFlags.x > 1.5) ? vec3(0.94, 0.96, 1.00)
                :                    vec3(0.00, 0.90, 1.00);
      color = mix(color, sCol, sel * (vFlags.x > 1.5 ? 0.98 : 0.70));
    }
  } else {
    vec3 wn = normalize(vNorm);
    float ndl = max(0.0, dot(wn, uSunDir));
    float ndAnti = max(0.0, dot(wn, normalize(vec3(-uSunDir.x, 0.35, -uSunDir.z))));
    vec3 wallBase = baseAdd * 0.72 + vec3(0.035);
    vec3 litWall = wallBase * (uSkyCol * (0.42 + 0.34 * ndAnti) + uSunCol * (0.98 * ndl));
    color = litWall * (0.42 + 0.58 * vYNorm);
    color += (baseAdd * 0.34 + uSunCol * ndl * 0.16) * smoothstep(0.90, 1.0, vYNorm);
    color *= mix(1.0, uBoardDim, 0.35);
  }

  float camD = length(uEyePos - vWorld);
  float haze = smoothstep(32.0, 135.0, camD) * (vIsTop > 0.5 ? 0.22 : 0.34);
  vec3 hazeCol = mix(vec3(0.04, 0.07, 0.13), uSunCol * 0.28 + vec3(0.05, 0.06, 0.10), clamp(dot(normalize(vWorld - uEyePos), uSunDir) * 0.5 + 0.5, 0.0, 1.0));
  color = mix(color, hazeCol, haze);

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

const SKY_VS = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vNdc = p;
  gl_Position = vec4(p, 0.9999, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec4 hexTile(vec2 p) {
  float qf = 0.57735027 * p.x - 0.33333333 * p.y;
  float rf = 0.66666667 * p.y;
  float sf = -qf - rf;
  float q = round(qf), r = round(rf), s = round(sf);
  float dq = abs(q - qf), dr = abs(r - rf), ds = abs(s - sf);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds)       r = -q - s;
  vec2 center = vec2(1.7320508 * q + 0.8660254 * r, 1.5 * r);
  return vec4(p - center, q, r);
}

float hexEdgeDist(vec2 p) {
  vec2 a = abs(p);
  return max(a.x, 0.5 * a.x + 0.8660254 * a.y) / 0.8660254;
}

void main() {
  vec4 pNear = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 pFar  = uInvVP * vec4(vNdc,  1.0, 1.0);
  vec3 ro = pNear.xyz / pNear.w;
  vec3 rd = normalize((pFar.xyz / pFar.w) - ro);

  const float R = 54.0;
  vec3 cPlanet = vec3(0.0, -R - 0.12, 0.0);
  vec3 oc = ro - cPlanet;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - R * R;
  float disc = b * b - c;

  float sunDot = max(0.0, dot(rd, uSunDir));
  vec3 limbWarm = mix(vec3(0.08, 0.28, 0.48), uSunCol * 0.88 + vec3(0.20, 0.08, 0.16), pow(sunDot, 2.0));

  if (disc >= 0.0) {
    float t = -b - sqrt(disc);
    if (t > 0.0) {
      vec3 hitP = ro + rd * t;
      vec3 nG = normalize(hitP - cPlanet);
      float ndl = max(0.0, dot(nG, uSunDir));
      float ndv = max(0.0, dot(nG, -rd));
      float limb = pow(1.0 - ndv, 2.6);

      vec3 qCol = (nG.x >= 0.0 && nG.z >= 0.0) ? vec3(0.05, 0.16, 0.26)
                : (nG.x <  0.0 && nG.z >= 0.0) ? vec3(0.22, 0.16, 0.04)
                : (nG.x >= 0.0 && nG.z <  0.0) ? vec3(0.22, 0.04, 0.15)
                :                                 vec3(0.04, 0.20, 0.12);

      float lat = acos(clamp(nG.y, -1.0, 1.0));
      float hLen = length(nG.xz);
      vec2 dirXZ = (hLen > 1e-5) ? (nG.xz / hLen) : vec2(1.0, 0.0);
      vec2 gPos = dirXZ * (lat * R);

      vec4 ht = hexTile(gPos);
      float dHex = hexEdgeDist(ht.xy);
      float cellRand = hash21(ht.zw);
      float cellRand2 = hash21(ht.zw + vec2(37.1, 91.7));

      float tileVis = smoothstep(0.10, 0.34, ndv);
      float fw = clamp(fwidth(dHex) * 1.15, 0.02, 0.24);
      float tileFace = 1.0 - smoothstep(0.90 - fw, 0.90 + fw, dHex);
      float tileRim  = smoothstep(0.76, 0.87, dHex) * tileFace;

      float ang = atan(ht.y, ht.x) + 0.52359877;
      float parity = mod(floor(mod(ang, 6.2831853) / 1.04719755), 2.0);
      float facet = mix(0.88, 1.08, parity);

      vec3 darkTile = mix(vec3(0.036, 0.042, 0.060), qCol * 0.55 + vec3(0.025, 0.030, 0.042), 0.38 + 0.32 * cellRand2);
      darkTile *= (0.72 + 0.54 * cellRand) * facet;
      vec3 bevelLit = darkTile + (vec3(0.08, 0.10, 0.14) + qCol * 0.32) * tileRim * (0.45 + 0.85 * ndl);
      vec3 trench = vec3(0.008, 0.010, 0.016);
      vec3 tileSurf = mix(trench, bevelLit, tileFace);
      vec3 farAvg = mix(vec3(0.026, 0.030, 0.044), qCol * 0.38 + vec3(0.020, 0.024, 0.036), 0.45);
      vec3 surf = mix(farAvg, tileSurf, tileVis) * (0.34 + 0.95 * ndl * uSunCol + 0.24 * uSkyCol);

      vec3 col = mix(surf, limbWarm * (0.46 + 0.78 * ndl + 0.35 * pow(sunDot, 3.0)), limb * 0.90);
      col += limbWarm * pow(limb, 5.5) * 0.70;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
  }

  vec3 sky = mix(vec3(0.012, 0.016, 0.030), vec3(0.038, 0.058, 0.102), clamp(1.0 - max(0.0, rd.y) * 2.4, 0.0, 1.0));
  float tClosest = max(0.0, -b);
  float dMin = length(oc + rd * tClosest) - R;
  float atmo = exp(-max(0.0, dMin) * 0.28);
  sky += limbWarm * atmo * (0.62 + 0.58 * pow(sunDot, 2.0));
  sky += vec3(0.30, 0.56, 0.84) * exp(-max(0.0, dMin) * 1.15) * 0.50;

  vec2 starGrid = floor(vec2(atan(rd.z, rd.x) * 48.0, asin(clamp(rd.y, -1.0, 1.0)) * 48.0));
  float st = hash21(starGrid);
  if (st > 0.992 && rd.y > 0.02) {
    sky += vec3(0.75, 0.82, 0.95) * ((st - 0.992) / 0.008) * (1.0 - atmo * 0.85);
  }

  float sunAng = acos(clamp(dot(rd, uSunDir), -1.0, 1.0));
  float sunDisc = 1.0 - smoothstep(0.032, 0.042, sunAng);
  float sunHalo = exp(-sunAng * 7.5) * 0.55 + exp(-sunAng * 22.0) * 0.65;
  sky += uSunCol * sunHalo + mix(uSunCol, vec3(1.0), 0.75) * sunDisc * 1.4;

  fragColor = vec4(clamp(sky, 0.0, 1.0), 1.0);
}`;

const UNIT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aCol;

uniform mat4 uViewProj;
uniform vec3 uWorldPos;
uniform vec3 uBoundsMin;
uniform vec3 uBoundsSize;
uniform float uTargetHeight;
uniform float uWorldScale;
uniform float uFacingRad;
uniform float uHoverY;

out vec3 vWorldPos;
out vec3 vNorm;
out vec3 vCol;

void main() {
  vec3 pivot = vec3(0.0, uBoundsMin.y, 0.0);
  float scale = (uWorldScale > 0.5) ? 1.0 : (uTargetHeight / max(0.001, uBoundsSize.y));
  vec3 p = (aPos - pivot) * scale;
  p.y += aCol.g * uHoverY;
  float c = cos(uFacingRad), s = sin(uFacingRad);
  vec3 rot = vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
  vec3 rn = normalize(vec3(aNorm.x * c + aNorm.z * s, aNorm.y, -aNorm.x * s + aNorm.z * c));
  vWorldPos = uWorldPos + rot;
  vNorm = rn;
  vCol = aCol;
  gl_Position = uViewProj * vec4(vWorldPos, 1.0);
}`;

const UNIT_FS = `#version 300 es
precision highp float;
in vec3 vWorldPos;
in vec3 vNorm;
in vec3 vCol;

uniform vec3 uEyePos;
uniform vec3 uTint;
uniform float uStage;
uniform float uDistFactor;
uniform float uSkipPedestal;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uTileBounce;
uniform float uTeamRel; // +2 active ally, +1 ally, -1 enemy, 0 wild
uniform vec4 uHitFlash; // rgb = flash color, a = intensity 0..1

out vec4 fragColor;

void main() {
  if (uSkipPedestal > 0.5 && vCol.g < 0.5) discard;
  vec3 n = normalize(vNorm);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(uEyePos - vWorldPos);
  vec3 lAnti = normalize(vec3(-uSunDir.x, 0.40, -uSunDir.z));
  float ndl = max(0.0, dot(n, uSunDir));
  float ndAnti = max(0.0, dot(n, lAnti));
  float skyHemi = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  float groundBounce = max(0.0, -n.y);
  float fresnel = pow(1.0 - max(0.0, dot(n, v)), 2.2);
  vec3 hKey = normalize(uSunDir + v);
  float spec = pow(max(0.0, dot(n, hKey)), 28.0);

  int z = int(floor(vCol.r * 2.0 + 0.5));
  if (uStage < 0.5) {
    if (z == 1) discard;
    if (z == 2) {
      vec3 ic = mix(uTint * 1.25 + vec3(0.18), vec3(0.98, 0.99, 1.0), 0.54 + 0.14 * uDistFactor) * (1.28 + 0.38 * uDistFactor);
      fragColor = vec4(clamp(ic, 0.0, 1.0), 1.0);
    } else if (vCol.g < 0.5) {
      // FIXED HEX PEDESTAL encodes TEAM POLARITY unmistakably (orthogonal to element!):
      //   ALLY (YOU) = crisp Gallery Chalk White pedestal (+ CRT Cyan glow when Active)
      //   ENEMY (FOE) = matte obsidian pedestal with blazing Akira Vermilion rim
      //   WILD = raw dark basalt with Solar Amber edge
      if (uTeamRel > 0.5) {
        vec3 chalk = (uTeamRel > 1.5) ? vec3(0.70, 0.97, 1.00) : vec3(0.86, 0.85, 0.82);
        vec3 col = chalk * (0.45 + 0.65 * ndl * uSunCol + 0.25 * skyHemi * uSkyCol) + fresnel * vec3(0.35);
        fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      } else if (uTeamRel < -0.5) {
        vec3 col = vec3(0.06, 0.025, 0.03) * (0.5 + 0.9 * ndl) + vec3(1.0, 0.16, 0.14) * (0.38 + 0.55 * fresnel);
        fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      } else {
        vec3 col = vec3(0.07, 0.06, 0.05) * (0.5 + 0.9 * ndl) + vec3(1.0, 0.64, 0.12) * (0.28 + 0.45 * fresnel);
        fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    } else {
      vec3 baseObs = vec3(0.052, 0.058, 0.078);
      vec3 direct = baseObs * (uSunCol * (1.15 * ndl) + uSkyCol * (0.42 * skyHemi + 0.28 * ndAnti));
      vec3 bounce = uTileBounce * (0.16 * groundBounce + 0.06 * (1.0 - skyHemi));
      vec3 teamRim = (uTeamRel > 1.5) ? vec3(0.0, 0.94, 1.0)
                   : (uTeamRel > 0.5) ? vec3(0.95, 0.95, 0.92)
                   : (uTeamRel < -0.5) ? vec3(1.0, 0.18, 0.14)
                   : vec3(1.0, 0.65, 0.14);
      vec3 rim = mix(uTint, teamRim, 0.52) * fresnel * (0.48 + 0.36 * uDistFactor) + uSunCol * spec * 0.52;
      vec3 bodyCol = mix(direct + bounce + rim, uHitFlash.rgb, uHitFlash.a * 0.85);
      fragColor = vec4(clamp(bodyCol, 0.0, 1.0), 1.0);
    }
    return;
  }

  if (z != 1) discard;
  vec3 lit = uTint * (0.44 + 0.68 * ndl * uSunCol + 0.26 * skyHemi * uSkyCol) * (1.0 + 0.32 * uDistFactor)
           + uTileBounce * groundBounce * 0.22
           + uTint * fresnel * (1.05 + 0.40 * uDistFactor)
           + mix(uTint, uSunCol, 0.65) * spec * 0.72;
  lit = mix(lit, uHitFlash.rgb, uHitFlash.a * 0.75);
  float alpha = clamp(0.46 + 0.24 * uDistFactor + fresnel * 0.34, 0.14, 0.95);
  if (uStage < 1.5) { lit *= 0.64; alpha *= 0.54; }
  fragColor = vec4(clamp(lit, 0.0, 1.0), alpha);
}`;

const OUTLINE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=2) in vec3 aCol;
layout(location=4) in vec3 aSmoothNorm;

uniform mat4 uViewProj;
uniform vec3 uWorldPos;
uniform vec3 uBoundsMin;
uniform vec3 uBoundsSize;
uniform float uTargetHeight;
uniform float uWorldScale;
uniform float uFacingRad;
uniform float uHoverY;
uniform vec2 uViewport;
uniform float uOutlinePx;

out float vZone;
out float vFloat;

void main() {
  vec3 pivot = vec3(0.0, uBoundsMin.y, 0.0);
  float scale = (uWorldScale > 0.5) ? 1.0 : (uTargetHeight / max(0.001, uBoundsSize.y));
  vec3 p = (aPos - pivot) * scale;
  p.y += aCol.g * uHoverY;
  float c = cos(uFacingRad), s = sin(uFacingRad);
  vec3 rot = vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
  vec3 rn = normalize(vec3(aSmoothNorm.x * c + aSmoothNorm.z * s, aSmoothNorm.y, -aSmoothNorm.x * s + aSmoothNorm.z * c));
  vec4 clipPos = uViewProj * vec4(uWorldPos + rot, 1.0);
  vec4 clipNext = uViewProj * vec4(uWorldPos + rot + rn * 0.01, 1.0);
  vec2 ndcDir = (clipNext.xy / max(0.0001, clipNext.w)) - (clipPos.xy / max(0.0001, clipPos.w));
  float len = length(ndcDir);
  if (len > 1e-6) {
    ndcDir /= len;
    clipPos.xy += ndcDir * (uOutlinePx * 2.0 / uViewport) * clipPos.w;
  }
  clipPos.z += 0.0006 * clipPos.w;
  vZone = aCol.r * 2.0;
  vFloat = aCol.g;
  gl_Position = clipPos;
}`;

const OUTLINE_FS = `#version 300 es
precision highp float;
in float vZone;
in float vFloat;
uniform vec3 uTint;
uniform float uSkipPedestal;
out vec4 fragColor;
void main() {
  if (uSkipPedestal > 0.5 && vFloat < 0.5) discard;
  int z = int(floor(vZone + 0.5));
  if (z == 1) discard;
  fragColor = vec4(uTint, 1.0);
}`;

const VFX_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const VFX_FS = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 fragColor;
void main() {
  fragColor = uColor;
}`;

const RETRO_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const RETRO_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHiTex;
uniform ivec2 uRetroSize;
uniform int uMode;
out vec4 fragColor;

float rdpMagicSq(ivec2 p) {
  int idx = (p.y & 3) * 4 + (p.x & 3);
  int m[16] = int[16](0, 6, 1, 7, 4, 2, 5, 3, 3, 5, 2, 4, 7, 1, 6, 0);
  return float(m[idx]) / 8.0;
}

vec3 sampleRdpPixel(ivec2 p) {
  ivec2 pc = clamp(p, ivec2(0), uRetroSize - ivec2(1));
  ivec2 b = pc * 2;
  vec3 c = (
    texelFetch(uHiTex, b + ivec2(0, 0), 0).rgb +
    texelFetch(uHiTex, b + ivec2(1, 0), 0).rgb +
    texelFetch(uHiTex, b + ivec2(0, 1), 0).rgb +
    texelFetch(uHiTex, b + ivec2(1, 1), 0).rgb
  ) * 0.25;
  return clamp(floor(c * 31.0 + rdpMagicSq(pc)) / 31.0, 0.0, 1.0);
}

vec3 sampleSnesSharp(ivec2 p) {
  ivec2 pc = clamp(p, ivec2(0), uRetroSize - ivec2(1));
  ivec2 b = pc * 2;
  vec3 s00 = texelFetch(uHiTex, b + ivec2(0, 0), 0).rgb;
  vec3 s10 = texelFetch(uHiTex, b + ivec2(1, 0), 0).rgb;
  vec3 s01 = texelFetch(uHiTex, b + ivec2(0, 1), 0).rgb;
  vec3 s11 = texelFetch(uHiTex, b + ivec2(1, 1), 0).rgb;
  vec3 avg = (s00 + s10 + s01 + s11) * 0.25;
  vec3 hi = max(max(s00, s10), max(s01, s11));
  float lHi = dot(hi, vec3(0.299, 0.587, 0.114));
  float lAvg = dot(avg, vec3(0.299, 0.587, 0.114));
  return mix(avg, hi, smoothstep(0.16, 0.42, lHi - lAvg) * 0.85);
}

void main() {
  if (uMode == 2) {
    ivec2 pSnes = ivec2(vUv * vec2(uRetroSize));
    vec3 col = sampleSnesSharp(pSnes);
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    float mx = max(max(col.r, col.g), col.b);
    if (mx < 0.04) {
      fragColor = vec4(floor(col * 31.0 + 0.5) / 31.0, 1.0);
      return;
    }
    float checker = float(((pSnes.x ^ pSnes.y) & 1)) * 0.14 - 0.07;
    float qLuma = clamp(floor(luma * 6.0 + 0.5 + checker) / 6.0, 0.0, 1.0);
    vec3 scaled = (luma > 1e-4) ? (col * (qLuma / luma)) : col;
    float nl = dot(scaled, vec3(0.299, 0.587, 0.114));
    vec3 vivid = mix(vec3(nl), scaled, 1.12);
    fragColor = vec4(clamp(floor(vivid * 31.0 + 0.5) / 31.0, 0.0, 1.0), 1.0);
    return;
  }
  vec2 fCoord = vUv * vec2(uRetroSize) - 0.5;
  ivec2 p0 = ivec2(floor(fCoord));
  vec2 f = clamp(fCoord - vec2(p0), 0.0, 1.0);
  vec3 bil = mix(mix(sampleRdpPixel(p0), sampleRdpPixel(p0 + ivec2(1, 0)), f.x),
                 mix(sampleRdpPixel(p0 + ivec2(0, 1)), sampleRdpPixel(p0 + ivec2(1, 1)), f.x), f.y);
  vec3 vi = bil * 0.72 + (sampleRdpPixel(p0 + ivec2(-1, 0)) + sampleRdpPixel(p0 + ivec2(2, 0))) * 0.14;
  float scan = 0.965 + 0.035 * cos(vUv.y * float(uRetroSize.y) * 6.2831853);
  fragColor = vec4(clamp(vi * scan, 0.0, 1.0), 1.0);
}`;

// Minimal column-major 4x4 matrix math
function mul4(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        (a[0 * 4 + r] ?? 0) * (b[c * 4 + 0] ?? 0) +
        (a[1 * 4 + r] ?? 0) * (b[c * 4 + 1] ?? 0) +
        (a[2 * 4 + r] ?? 0) * (b[c * 4 + 2] ?? 0) +
        (a[3 * 4 + r] ?? 0) * (b[c * 4 + 3] ?? 0);
    }
  }
  return o;
}

function lookAt(eye: readonly [number, number, number], target: readonly [number, number, number], up: readonly [number, number, number]): Float32Array {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  const zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  const xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function perspective(fovRad: number, aspect: number, n: number, f: number): Float32Array {
  const t = 1 / Math.tan(fovRad / 2);
  return new Float32Array([
    t / aspect, 0, 0, 0,
    0, t, 0, 0,
    0, 0, (f + n) / (n - f), -1,
    0, 0, (2 * f * n) / (n - f), 0,
  ]);
}

function inv4(m: Float32Array): Float32Array | null {
  const g = (i: number): number => m[i] ?? 0;
  const inv = new Float32Array(16);
  inv[0]  =  g(5)*g(10)*g(15)-g(5)*g(11)*g(14)-g(9)*g(6)*g(15)+g(9)*g(7)*g(14)+g(13)*g(6)*g(11)-g(13)*g(7)*g(10);
  inv[4]  = -g(4)*g(10)*g(15)+g(4)*g(11)*g(14)+g(8)*g(6)*g(15)-g(8)*g(7)*g(14)-g(12)*g(6)*g(11)+g(12)*g(7)*g(10);
  inv[8]  =  g(4)*g(9)*g(15)-g(4)*g(11)*g(13)-g(8)*g(5)*g(15)+g(8)*g(7)*g(13)+g(12)*g(5)*g(11)-g(12)*g(7)*g(9);
  inv[12] = -g(4)*g(9)*g(14)+g(4)*g(10)*g(13)+g(8)*g(5)*g(14)-g(8)*g(6)*g(13)-g(12)*g(5)*g(10)+g(12)*g(6)*g(9);
  inv[1]  = -g(1)*g(10)*g(15)+g(1)*g(11)*g(14)+g(9)*g(2)*g(15)-g(9)*g(3)*g(14)-g(13)*g(2)*g(11)+g(13)*g(3)*g(10);
  inv[5]  =  g(0)*g(10)*g(15)-g(0)*g(11)*g(14)-g(8)*g(2)*g(15)+g(8)*g(3)*g(14)+g(12)*g(2)*g(11)-g(12)*g(3)*g(10);
  inv[9]  = -g(0)*g(9)*g(15)+g(0)*g(11)*g(13)+g(8)*g(1)*g(15)-g(8)*g(3)*g(13)-g(12)*g(1)*g(11)+g(12)*g(3)*g(9);
  inv[13] =  g(0)*g(9)*g(14)-g(0)*g(10)*g(13)-g(8)*g(1)*g(14)+g(8)*g(2)*g(13)+g(12)*g(1)*g(10)-g(12)*g(2)*g(9);
  inv[2]  =  g(1)*g(6)*g(15)-g(1)*g(7)*g(14)-g(5)*g(2)*g(15)+g(5)*g(3)*g(14)+g(13)*g(2)*g(7)-g(13)*g(3)*g(6);
  inv[6]  = -g(0)*g(6)*g(15)+g(0)*g(7)*g(14)+g(4)*g(2)*g(15)-g(4)*g(3)*g(14)-g(12)*g(2)*g(7)+g(12)*g(3)*g(6);
  inv[10] =  g(0)*g(5)*g(15)-g(0)*g(7)*g(13)-g(4)*g(1)*g(15)+g(4)*g(3)*g(13)+g(12)*g(1)*g(7)-g(12)*g(3)*g(5);
  inv[14] = -g(0)*g(5)*g(14)+g(0)*g(6)*g(13)+g(4)*g(1)*g(14)-g(4)*g(2)*g(13)-g(12)*g(1)*g(6)+g(12)*g(2)*g(5);
  inv[3]  = -g(1)*g(6)*g(11)+g(1)*g(7)*g(10)+g(5)*g(2)*g(11)-g(5)*g(3)*g(10)-g(9)*g(2)*g(7)+g(9)*g(3)*g(6);
  inv[7]  =  g(0)*g(6)*g(11)-g(0)*g(7)*g(10)-g(4)*g(2)*g(11)+g(4)*g(3)*g(10)+g(8)*g(2)*g(7)-g(8)*g(3)*g(6);
  inv[11] = -g(0)*g(5)*g(11)+g(0)*g(7)*g(9)+g(4)*g(1)*g(11)-g(4)*g(3)*g(9)-g(8)*g(1)*g(7)+g(8)*g(3)*g(5);
  inv[15] =  g(0)*g(5)*g(10)-g(0)*g(6)*g(9)-g(4)*g(1)*g(10)+g(4)*g(2)*g(9)+g(8)*g(1)*g(6)-g(8)*g(2)*g(5);
  let det = g(0)*(inv[0] ?? 0) + g(1)*(inv[4] ?? 0) + g(2)*(inv[8] ?? 0) + g(3)*(inv[12] ?? 0);
  if (Math.abs(det) < 1e-12) return null;
  det = 1 / det;
  for (let i = 0; i < 16; i++) inv[i] = (inv[i] ?? 0) * det;
  return inv;
}

function buildHexPrismVerts(): Float32Array {
  const verts: number[] = [];
  const cs: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = -Math.PI / 6 + (k * Math.PI) / 3;
    cs.push([Math.cos(a), Math.sin(a)]);
  }
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, lx: number, lz: number, t: number): void => {
    verts.push(x, y, z, nx, ny, nz, lx, lz, t);
  };
  for (let k = 0; k < 6; k++) {
    const c1 = cs[k]!, c2 = cs[(k + 1) % 6]!;
    push(0, 1, 0, 0, 1, 0, 0, 0, 1);
    push(c2[0], 1, c2[1], 0, 1, 0, c2[0], c2[1], 1);
    push(c1[0], 1, c1[1], 0, 1, 0, c1[0], c1[1], 1);
  }
  for (let k = 0; k < 6; k++) {
    const c1 = cs[k]!, c2 = cs[(k + 1) % 6]!;
    const mx = (c1[0] + c2[0]) * 0.5, mz = (c1[1] + c2[1]) * 0.5;
    const l = Math.hypot(mx, mz) || 1;
    const nx = mx / l, nz = mz / l;
    push(c1[0], 1, c1[1], nx, 0, nz, c1[0], c1[1], 0);
    push(c2[0], 1, c2[1], nx, 0, nz, c2[0], c2[1], 0);
    push(c2[0], 0, c2[1], nx, 0, nz, c2[0], c2[1], 0);
    push(c1[0], 1, c1[1], nx, 0, nz, c1[0], c1[1], 0);
    push(c2[0], 0, c2[1], nx, 0, nz, c2[0], c2[1], 0);
    push(c1[0], 0, c1[1], nx, 0, nz, c1[0], c1[1], 0);
  }
  return new Float32Array(verts);
}

/**
 * Full HD WebGL2 3D Optical-Monolith tactical battle surface implementing `BattleHexSurface`.
 * Renders additive Eaton 217-hex terrain, dark hex-tiled planetary globe horizon,
 * `monolith_v1` Scients & 4-hex Large-Hexagon Nescients, unified world sun, and 3D combat VFX.
 */
export class WebGLHexSurface implements BattleHexSurface {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private localPlayerId: number;
  private readonly baseAssetUrl: string;

  private readonly hexProg: WebGLProgram;
  private readonly skyProg: WebGLProgram;
  private readonly unitProg: WebGLProgram;
  private readonly outlineProg: WebGLProgram;
  private readonly vfxProg: WebGLProgram;
  private readonly retroProg: WebGLProgram;

  private readonly hexVao: WebGLVertexArrayObject;
  private readonly hexVertCount: number;
  private readonly instPosHBuf: WebGLBuffer;
  private readonly instCompBuf: WebGLBuffer;
  private readonly instFlagsBuf: WebGLBuffer;
  private readonly skyVao: WebGLVertexArrayObject;
  private readonly retroVao: WebGLVertexArrayObject;
  private readonly vfxVao: WebGLVertexArrayObject;
  private readonly vfxBuf: WebGLBuffer;

  private readonly hexLoc: Record<string, WebGLUniformLocation | null>;
  private readonly skyLoc: Record<string, WebGLUniformLocation | null>;
  private readonly unitLoc: Record<string, WebGLUniformLocation | null>;
  private readonly outlineLoc: Record<string, WebGLUniformLocation | null>;
  private readonly vfxLoc: Record<string, WebGLUniformLocation | null>;
  private readonly retroLoc: Record<string, WebGLUniformLocation | null>;

  private hiFbo: WebGLFramebuffer | null = null;
  private hiTex: WebGLTexture | null = null;
  private hiDepth: WebGLRenderbuffer | null = null;
  private hiW = 0;
  private hiH = 0;

  private readonly meshes = new Map<string, LoadedMesh>();
  private readonly listeners = new Set<(ev: HexInteractionEvent) => void>();
  private readonly tileByKey = new Map<string, TileView>();
  private readonly unitAtHex = new Map<string, BattleUnitView>();
  private readonly unitById = new Map<number, BattleUnitView>();
  private readonly unitAnims = new Map<number, UnitAnimState>();
  private readonly activeVfx: ActiveVfx[] = [];
  private readonly frameProjectListeners = new Set<(anchors: readonly ProjectedUnitAnchor[]) => void>();
  private readonly highlights: Record<HighlightKind, Map<string, HexDto>> = {
    move: new Map(),
    attack: new Map(),
    sextant: new Map(),
  };
  private readonly mountHexes = new Map<string, HexDto>();
  private readonly impactHexes = new Map<string, HexDto>();
  private impactOrdered: readonly HexDto[] = [];

  private tileList: readonly TileView[] = [];
  private snapshot: BattleSnapshotView | null = null;
  private selectedUnitId: number | null = null;
  private hoveredKey: string | null = null;
  private aimTargetHexes: readonly HexDto[] = [];
  private pendingAction: PlyAction | null = null;
  private readonly pendingHexKeys = new Set<string>();
  private instanceDirty = true;

  // Camera & Sun State (locked HD defaults; fixed camera by default so taps never spin the board)
  private cameraLocked = true;
  private pitch = 33;
  private targetPitch = 33;
  private yaw = 4;
  private zoom = 1.48;
  private sunAzim = 148;
  private sunElev = 22;
  private retroMode: RetroMode = "hd";

  // Camera micro-shake state (real damage hits & KOs only — never on 0 · TILE SHIELD)
  private shakeStartMs = 0;
  private shakeDurationMs = 0;
  private shakeIntensity = 0;

  private lastVP: Float32Array | null = null;
  private lastEye: [number, number, number] = [0, 24, 34];
  private rafId = 0;
  private lastFrameTs = performance.now();
  private destroyed = false;

  // Pointer & multi-touch interaction state
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist: number | null = null;
  private pointerDown = false;
  private dragged = false;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;

  private readonly handlePointerDown: (e: PointerEvent) => void;
  private readonly handlePointerMove: (e: PointerEvent) => void;
  private readonly handlePointerUp: (e: PointerEvent) => void;
  private readonly handlePointerCancel: (e: PointerEvent) => void;
  private readonly handleWheel: (e: WheelEvent) => void;
  private readonly handleKeyDown: (e: KeyboardEvent) => void;

  constructor(options: WebGLHexSurfaceOptions) {
    this.host = options.container;
    this.localPlayerId = options.localPlayerId ?? 1;
    this.baseAssetUrl = (options.baseAssetUrl ?? "/monoliths").replace(/\/$/, "");

    this.canvas = document.createElement("canvas");
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.touchAction = "none";
    this.canvas.style.userSelect = "none";
    this.canvas.style.cursor = this.cameraLocked ? "default" : "grab";
    this.host.appendChild(this.canvas);

    const gl = this.canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (gl === null) {
      throw new Error("WebGL2 is required for Equanimity 3D");
    }
    this.gl = gl;

    this.hexProg = this.createProgram(HEX_VS, HEX_FS);
    this.skyProg = this.createProgram(SKY_VS, SKY_FS);
    this.unitProg = this.createProgram(UNIT_VS, UNIT_FS);
    this.outlineProg = this.createProgram(OUTLINE_VS, OUTLINE_FS);
    this.vfxProg = this.createProgram(VFX_VS, VFX_FS);
    this.retroProg = this.createProgram(RETRO_VS, RETRO_FS);

    this.hexLoc = {
      vp: gl.getUniformLocation(this.hexProg, "uViewProj"),
      radius: gl.getUniformLocation(this.hexProg, "uRadius"),
      colE: gl.getUniformLocation(this.hexProg, "uColE"),
      colF: gl.getUniformLocation(this.hexProg, "uColF"),
      colW: gl.getUniformLocation(this.hexProg, "uColW"),
      colI: gl.getUniformLocation(this.hexProg, "uColI"),
      boardDim: gl.getUniformLocation(this.hexProg, "uBoardDim"),
      distFactor: gl.getUniformLocation(this.hexProg, "uDistFactor"),
      sunDir: gl.getUniformLocation(this.hexProg, "uSunDir"),
      sunCol: gl.getUniformLocation(this.hexProg, "uSunCol"),
      skyCol: gl.getUniformLocation(this.hexProg, "uSkyCol"),
      eyePos: gl.getUniformLocation(this.hexProg, "uEyePos"),
    };
    this.skyLoc = {
      invVP: gl.getUniformLocation(this.skyProg, "uInvVP"),
      sunDir: gl.getUniformLocation(this.skyProg, "uSunDir"),
      sunCol: gl.getUniformLocation(this.skyProg, "uSunCol"),
      skyCol: gl.getUniformLocation(this.skyProg, "uSkyCol"),
    };
    this.unitLoc = {
      vp: gl.getUniformLocation(this.unitProg, "uViewProj"),
      worldPos: gl.getUniformLocation(this.unitProg, "uWorldPos"),
      bMin: gl.getUniformLocation(this.unitProg, "uBoundsMin"),
      bSize: gl.getUniformLocation(this.unitProg, "uBoundsSize"),
      targetH: gl.getUniformLocation(this.unitProg, "uTargetHeight"),
      worldScale: gl.getUniformLocation(this.unitProg, "uWorldScale"),
      facing: gl.getUniformLocation(this.unitProg, "uFacingRad"),
      hoverY: gl.getUniformLocation(this.unitProg, "uHoverY"),
      eyePos: gl.getUniformLocation(this.unitProg, "uEyePos"),
      tint: gl.getUniformLocation(this.unitProg, "uTint"),
      stage: gl.getUniformLocation(this.unitProg, "uStage"),
      distFactor: gl.getUniformLocation(this.unitProg, "uDistFactor"),
      skipPedestal: gl.getUniformLocation(this.unitProg, "uSkipPedestal"),
      sunDir: gl.getUniformLocation(this.unitProg, "uSunDir"),
      sunCol: gl.getUniformLocation(this.unitProg, "uSunCol"),
      skyCol: gl.getUniformLocation(this.unitProg, "uSkyCol"),
      tileBounce: gl.getUniformLocation(this.unitProg, "uTileBounce"),
      teamRel: gl.getUniformLocation(this.unitProg, "uTeamRel"),
      hitFlash: gl.getUniformLocation(this.unitProg, "uHitFlash"),
    };
    this.outlineLoc = {
      vp: gl.getUniformLocation(this.outlineProg, "uViewProj"),
      worldPos: gl.getUniformLocation(this.outlineProg, "uWorldPos"),
      bMin: gl.getUniformLocation(this.outlineProg, "uBoundsMin"),
      bSize: gl.getUniformLocation(this.outlineProg, "uBoundsSize"),
      targetH: gl.getUniformLocation(this.outlineProg, "uTargetHeight"),
      worldScale: gl.getUniformLocation(this.outlineProg, "uWorldScale"),
      facing: gl.getUniformLocation(this.outlineProg, "uFacingRad"),
      hoverY: gl.getUniformLocation(this.outlineProg, "uHoverY"),
      viewport: gl.getUniformLocation(this.outlineProg, "uViewport"),
      outlinePx: gl.getUniformLocation(this.outlineProg, "uOutlinePx"),
      tint: gl.getUniformLocation(this.outlineProg, "uTint"),
      skipPedestal: gl.getUniformLocation(this.outlineProg, "uSkipPedestal"),
    };
    this.vfxLoc = {
      vp: gl.getUniformLocation(this.vfxProg, "uViewProj"),
      color: gl.getUniformLocation(this.vfxProg, "uColor"),
    };
    this.retroLoc = {
      hiTex: gl.getUniformLocation(this.retroProg, "uHiTex"),
      retroSize: gl.getUniformLocation(this.retroProg, "uRetroSize"),
      mode: gl.getUniformLocation(this.retroProg, "uMode"),
    };

    const hexVerts = buildHexPrismVerts();
    this.hexVertCount = hexVerts.length / 9;
    this.hexVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.hexVao);
    const meshBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
    gl.bufferData(gl.ARRAY_BUFFER, hexVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32);

    this.instPosHBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instPosHBuf);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(4, 1);

    this.instCompBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instCompBuf);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(5, 1);

    this.instFlagsBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instFlagsBuf);
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(6, 1);

    this.skyVao = gl.createVertexArray()!;
    this.retroVao = gl.createVertexArray()!;

    this.vfxVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vfxVao);
    this.vfxBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.initEmptyBoard();

    const computePinchDistance = (): number | null => {
      if (this.activePointers.size < 2) return null;
      const it = this.activePointers.values();
      const p0 = it.next().value;
      const p1 = it.next().value;
      if (p0 === undefined || p1 === undefined) return null;
      return Math.hypot(p1.x - p0.x, p1.y - p0.y);
    };

    this.handlePointerDown = (e: PointerEvent): void => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic or already-released pointer capture errors
      }
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.pointerDown = true;
        this.dragged = false;
        this.downX = this.lastX = e.clientX;
        this.downY = this.lastY = e.clientY;
        this.lastPinchDist = null;
        this.canvas.style.cursor = this.cameraLocked ? "default" : "grabbing";
      } else {
        // 2+ active pointers: enter pinch-to-zoom and lock dragged=true so lifting never clicks a hex
        this.pointerDown = true;
        this.dragged = true;
        this.lastPinchDist = computePinchDistance();
      }
    };

    this.handlePointerMove = (e: PointerEvent): void => {
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this.activePointers.size >= 2) {
          this.dragged = true;
          const dist = computePinchDistance();
          if (dist !== null && this.lastPinchDist !== null && this.lastPinchDist > 4 && dist > 4) {
            const ratio = dist / this.lastPinchDist;
            this.zoom = Math.max(0.75, Math.min(3.4, this.zoom * ratio));
          }
          if (dist !== null) {
            this.lastPinchDist = dist;
          }
          return;
        }

        if (this.pointerDown) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          const dragThreshold = e.pointerType === "touch" ? 9 : 6;
          if (!this.cameraLocked && Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > dragThreshold) {
            this.dragged = true;
          }
          if (!this.cameraLocked && this.dragged) {
            this.yaw = ((this.yaw - dx * 0.42 + 180) % 360 + 360) % 360 - 180;
            this.pitch = Math.max(14, Math.min(90, this.pitch + dy * 0.34));
            this.targetPitch = this.pitch;
          }
          this.lastX = e.clientX;
          this.lastY = e.clientY;
        }
        return;
      }

      if (e.pointerType === "touch" || this.activePointers.size > 0) {
        return;
      }
      if (e.target !== this.canvas) {
        if (this.hoveredKey !== null) {
          this.hoveredKey = null;
          this.instanceDirty = true;
          this.emit({ tag: "hoverHex", hex: null });
        }
        return;
      }
      const hex = this.pickHexAtClient(e.clientX, e.clientY);
      const nextKey = hex !== null ? hexKey(hex) : null;
      if (nextKey !== this.hoveredKey) {
        this.hoveredKey = nextKey;
        this.instanceDirty = true;
        this.emit({ tag: "hoverHex", hex });
      }
    };

    const finishPointer = (e: PointerEvent, cancelled: boolean): void => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore already-released pointer capture
        }
      }

      if (cancelled) {
        this.dragged = true;
      }

      if (this.activePointers.size >= 2) {
        this.dragged = true;
        this.lastPinchDist = computePinchDistance();
        return;
      }

      if (this.activePointers.size === 1) {
        // Transitioning from 2-finger pinch back to 1 finger: re-anchor without camera jump or tap click
        this.lastPinchDist = null;
        this.dragged = true;
        const remaining = this.activePointers.values().next().value;
        if (remaining !== undefined) {
          this.lastX = remaining.x;
          this.lastY = remaining.y;
        }
        return;
      }

      const wasDragged = this.dragged;
      this.pointerDown = false;
      this.dragged = false;
      this.lastPinchDist = null;
      this.canvas.style.cursor = this.cameraLocked ? "default" : "grab";

      if (!cancelled && !wasDragged) {
        if (e.target !== this.canvas) {
          if (this.hoveredKey !== null) {
            this.hoveredKey = null;
            this.instanceDirty = true;
            this.emit({ tag: "hoverHex", hex: null });
          }
          return;
        }
        const hex = this.pickHexAtClient(e.clientX, e.clientY);
        if (hex !== null) {
          this.handleHexClick(hex);
        }
      }
    };

    this.handlePointerUp = (e: PointerEvent): void => {
      finishPointer(e, false);
    };

    this.handlePointerCancel = (e: PointerEvent): void => {
      finishPointer(e, true);
    };

    this.handleWheel = (e: WheelEvent): void => {
      e.preventDefault();
      this.zoom = Math.max(0.75, Math.min(3.4, this.zoom * (e.deltaY > 0 ? 0.92 : 1.09)));
    };

    this.handleKeyDown = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === "Space") {
        e.preventDefault();
        this.setCameraPreset(this.targetPitch > 75 ? "iso" : "flat");
      }
    };

    this.canvas.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerCancel);
    this.canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    window.addEventListener("keydown", this.handleKeyDown);

    void this.preloadAllMeshes();
    this.rafId = requestAnimationFrame(this.loop);
  }

  setCameraLocked(locked: boolean): void {
    this.cameraLocked = locked;
    if (!this.pointerDown) {
      this.canvas.style.cursor = locked ? "default" : "grab";
    }
  }

  triggerCameraShake(intensity = 0.45, durationMs = 240): void {
    const now = performance.now();
    const remaining =
      this.shakeDurationMs > 0
        ? Math.max(0, 1 - (now - this.shakeStartMs) / this.shakeDurationMs) * this.shakeIntensity
        : 0;
    if (intensity >= remaining) {
      this.shakeStartMs = now;
      this.shakeDurationMs = Math.max(60, durationMs);
      this.shakeIntensity = intensity;
    }
  }

  setLocalPlayerId(playerId: number): void {
    this.localPlayerId = playerId;
  }

  setCameraPreset(preset: CameraPreset): void {
    if (preset === "flat") {
      this.targetPitch = 90;
    } else if (preset === "iso") {
      this.targetPitch = 33;
    } else {
      this.targetPitch = 21;
    }
  }

  setSunPreset(preset: SunPreset): void {
    if (preset === "horizon") {
      this.sunAzim = 148; this.sunElev = 22;
    } else if (preset === "front") {
      this.sunAzim = 38; this.sunElev = 40;
    } else {
      this.sunAzim = 20; this.sunElev = 68;
    }
  }

  setRetroMode(mode: RetroMode): void {
    this.retroMode = mode;
  }

  onFrameProject(listener: (anchors: readonly ProjectedUnitAnchor[]) => void): () => void {
    this.frameProjectListeners.add(listener);
    return () => { this.frameProjectListeners.delete(listener); };
  }

  projectHexToScreen(hex: HexDto, yOff = 2.1): { readonly x: number; readonly y: number; readonly visible: boolean } {
    const [wx, wz] = hexWorldXZ(hex);
    const t = this.tileByKey.get(hexKey(hex));
    const wy = (t !== undefined ? tileHeightFromComp(t.comp) : 0.6) + yOff;
    return this.projectWorld(wx, wy, wz);
  }

  private projectWorld(wx: number, wy: number, wz: number): { readonly x: number; readonly y: number; readonly visible: boolean } {
    if (this.lastVP === null) return { x: 0, y: 0, visible: false };
    const m = this.lastVP;
    const cx = (m[0] ?? 0) * wx + (m[4] ?? 0) * wy + (m[8] ?? 0) * wz + (m[12] ?? 0);
    const cy = (m[1] ?? 0) * wx + (m[5] ?? 0) * wy + (m[9] ?? 0) * wz + (m[13] ?? 0);
    const cz = (m[2] ?? 0) * wx + (m[6] ?? 0) * wy + (m[10] ?? 0) * wz + (m[14] ?? 0);
    const cw = (m[3] ?? 0) * wx + (m[7] ?? 0) * wy + (m[11] ?? 0) * wz + (m[15] ?? 0);
    if (cw <= 0.001) return { x: 0, y: 0, visible: false };
    const ndcX = cx / cw, ndcY = cy / cw, ndcZ = cz / cw;
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (ndcX * 0.5 + 0.5) * rect.width,
      y: (0.5 - ndcY * 0.5) * rect.height,
      visible: ndcZ >= -1 && ndcZ <= 1 && ndcX >= -1.15 && ndcX <= 1.15 && ndcY >= -1.15 && ndcY <= 1.15,
    };
  }

  triggerUnitLunge(unitId: number, targetHex: HexDto): void {
    const anim = this.unitAnims.get(unitId);
    if (anim === undefined) return;
    const [tx, tz] = hexWorldXZ(targetHex);
    const dx = tx - anim.wx, dz = tz - anim.wz;
    const len = Math.hypot(dx, dz) || 1;
    anim.offX += (dx / len) * 0.85;
    anim.offZ += (dz / len) * 0.85;
    anim.facingRad = Math.atan2(dx, dz);
  }

  triggerUnitHit(unitId: number, fromHex: HexDto | null, color: readonly [number, number, number] = [1.0, 0.92, 0.90]): void {
    const anim = this.unitAnims.get(unitId);
    if (anim === undefined) return;
    if (fromHex !== null) {
      const [fx, fz] = hexWorldXZ(fromHex);
      const dx = anim.wx - fx, dz = anim.wz - fz;
      const len = Math.hypot(dx, dz) || 1;
      anim.offX += (dx / len) * 0.42;
      anim.offZ += (dz / len) * 0.42;
    }
    anim.flash = 1.0;
    anim.flashR = color[0];
    anim.flashG = color[1];
    anim.flashB = color[2];
  }

  emitTileDefenseShield(hex: HexDto, tileComp?: StoneDto): void {
    const now = performance.now();
    const [wx, wz] = hexWorldXZ(hex);
    const t = this.tileByKey.get(hexKey(hex));
    const comp = tileComp ?? t?.comp;
    const wy = comp !== undefined ? tileHeightFromComp(comp) : 0.6;
    const bounce = comp !== undefined ? tileBounceRGB(comp) : [0.35, 0.85, 1.0] as const;
    const col: readonly [number, number, number] = [
      Math.min(1, bounce[0] * 0.9 + 0.38),
      Math.min(1, bounce[1] * 0.9 + 0.48),
      Math.min(1, bounce[2] * 0.9 + 0.58),
    ];
    this.activeVfx.push({
      kind: "shield",
      points: [[wx, wy, wz]],
      color: col,
      startMs: now,
      durationMs: 920,
    });
  }

  emitKoShatter(hex: HexDto, elem: Element): void {
    const now = performance.now();
    const [wx, wz] = hexWorldXZ(hex);
    const t = this.tileByKey.get(hexKey(hex));
    const wy = (t !== undefined ? tileHeightFromComp(t.comp) : 0.6) + 1.1;
    this.activeVfx.push({
      kind: "shatter",
      points: [[wx, wy, wz]],
      color: ELEM_RGB[elem],
      startMs: now,
      durationMs: 850,
    });
  }

  emitVfx(ev: JuiceEvent): void {
    const now = performance.now();
    const getPos = (hex: HexDto, yOff: number): [number, number, number] => {
      const [wx, wz] = hexWorldXZ(hex);
      const t = this.tileByKey.get(hexKey(hex));
      const wy = (t !== undefined ? tileHeightFromComp(t.comp) : 0.6) + yOff;
      return [wx, wy, wz];
    };

    if (ev.tag === "bowVolley") {
      const o = getPos(ev.origin, 1.65);
      ev.targets.forEach((tgt, idx) => {
        const d = getPos(tgt, 1.10);
        const pts: [number, number, number][] = [];
        for (let i = 0; i <= 22; i++) {
          const t = i / 22;
          const arcH = Math.sin(t * Math.PI) * 3.85;
          pts.push([o[0] + (d[0] - o[0]) * t, o[1] + (d[1] - o[1]) * t + arcH, o[2] + (d[2] - o[2]) * t]);
        }
        const stagger = idx * 75;
        this.activeVfx.push({ kind: "arc", points: pts, color: [0.18, 0.96, 1.0], startMs: now + stagger, durationMs: 780, width: 0.30 });
        this.activeVfx.push({ kind: "ring", points: [getPos(tgt, 0.45)], color: [0.22, 0.96, 1.0], startMs: now + 200 + stagger, durationMs: 560 });
        this.activeVfx.push({ kind: "ring", points: [getPos(tgt, 0.85)], color: [0.95, 0.99, 1.0], startMs: now + 280 + stagger, durationMs: 460 });
      });
    } else if (ev.tag === "wandSurge") {
      const col = ev.isHeal ? [0.22, 1.0, 0.56] as const : ELEM_RGB[ev.element];
      const linePts = ev.line.map((h) => getPos(h, 1.15));
      if (linePts.length >= 2) {
        const midPt = linePts[Math.floor(linePts.length / 2)]!;
        this.activeVfx.push({ kind: "beam", points: [getPos(ev.origin, 1.50), midPt], color: col, startMs: now, durationMs: 700, width: 0.38 });
        this.activeVfx.push({ kind: "beam", points: linePts, color: col, startMs: now + 40, durationMs: 760, width: 0.44 });
      } else {
        const pts = [getPos(ev.origin, 1.50), ...linePts];
        this.activeVfx.push({ kind: "beam", points: pts, color: col, startMs: now, durationMs: 760, width: 0.44 });
      }
      ev.line.forEach((h, idx) => {
        this.activeVfx.push({ kind: "ring", points: [getPos(h, 0.48)], color: col, startMs: now + 90 + idx * 40, durationMs: 540 });
      });
    } else if (ev.tag === "swordStrike") {
      const c = getPos(ev.target, 1.25);
      const pts: [number, number, number][] = [];
      for (let i = 0; i <= 16; i++) {
        const a = -1.35 + (i / 16) * 2.7;
        pts.push([c[0] + Math.cos(a) * 1.55, c[1] + (i / 16 - 0.5) * 1.65, c[2] + Math.sin(a) * 1.55]);
      }
      this.activeVfx.push({ kind: "slash", points: pts, color: [1.0, 0.20, 0.46], startMs: now, durationMs: 560, width: 0.42 });
      this.activeVfx.push({ kind: "ring", points: [getPos(ev.target, 0.36)], color: [1.0, 0.80, 0.26], startMs: now, durationMs: 520 });
      this.activeVfx.push({ kind: "ring", points: [getPos(ev.target, 0.78)], color: [1.0, 0.28, 0.54], startMs: now + 100, durationMs: 480 });
    } else if (ev.tag === "gloveEmber") {
      const col = ELEM_RGB[ev.element];
      const o = getPos(ev.origin, 1.35);
      const d = getPos(ev.target, 1.05);
      const mid: [number, number, number] = [(o[0] + d[0]) * 0.5, Math.max(o[1], d[1]) + 0.9, (o[2] + d[2]) * 0.5];
      this.activeVfx.push({ kind: "arc", points: [o, mid, d], color: col, startMs: now, durationMs: 420, width: 0.26 });
      this.activeVfx.push({ kind: "ring", points: [getPos(ev.target, 0.35)], color: col, startMs: now, durationMs: 720 });
      this.activeVfx.push({ kind: "ring", points: [getPos(ev.target, 0.90)], color: [1.0, 0.94, 0.78], startMs: now + 110, durationMs: 720 });
      this.activeVfx.push({ kind: "ring", points: [getPos(ev.target, 1.45)], color: col, startMs: now + 220, durationMs: 720 });
    } else if (ev.tag === "nescientMove" || ev.tag === "stoneShatter") {
      const h = ev.tag === "nescientMove" ? ev.to : ev.hex;
      const col = ev.tag === "nescientMove" ? [0.14, 0.85, 1.0] as const : ELEM_RGB[ev.element];
      this.activeVfx.push({ kind: "ring", points: [getPos(h, 0.28)], color: col, startMs: now, durationMs: 460 });
    }
  }

  renderSnapshot(snapshot: BattleSnapshotView): void {
    if (this.destroyed) return;
    const prevMatch = this.snapshot?.matchId;
    this.snapshot = snapshot;
    this.setPendingAction(null);

    if (prevMatch !== undefined && prevMatch !== snapshot.matchId) {
      this.selectedUnitId = null;
      this.unitAnims.clear();
    }
    if (this.selectedUnitId !== null && !snapshot.units.some((u) => u.id === this.selectedUnitId)) {
      this.selectedUnitId = null;
    }

    this.tileList = snapshot.tiles;
    this.tileByKey.clear();
    for (const t of snapshot.tiles) {
      this.tileByKey.set(hexKey(t.pos), t);
    }

    // Authoritative unit index — expand 4-hex footprint for BOTH wildNescient AND mounted!
    this.unitAtHex.clear();
    this.unitById.clear();
    for (const u of snapshot.units) {
      this.unitById.set(u.id, u);
      if (u.kind === "wildNescient" || u.kind === "mounted") {
        for (const h of nescientFootprintHexes(u.pos, u.facing)) {
          this.unitAtHex.set(hexKey(h), u);
        }
      } else {
        this.unitAtHex.set(hexKey(u.pos), u);
      }
    }

    this.instanceDirty = true;
  }

  setImpactPreviewHexes(hexes: readonly HexDto[]): void {
    if (this.destroyed) return;
    this.impactHexes.clear();
    for (const h of hexes) {
      this.impactHexes.set(hexKey(h), h);
    }
    this.impactOrdered = hexes;
    this.instanceDirty = true;
  }

  setAimTargetHex(hex: HexDto | null): void {
    this.setAimTargetHexes(hex !== null ? [hex] : []);
  }

  setAimTargetHexes(hexes: readonly HexDto[]): void {
    if (this.destroyed) return;
    this.aimTargetHexes = hexes;
  }

  setMountHexes(hexes: readonly HexDto[]): void {
    if (this.destroyed) return;
    this.mountHexes.clear();
    for (const h of hexes) {
      this.mountHexes.set(hexKey(h), h);
    }
    if (
      this.pendingAction !== null &&
      this.pendingAction.tag === "mount" &&
      !this.mountHexes.has(hexKey(this.pendingAction.nescientHex))
    ) {
      this.setPendingAction(null);
    }
    this.instanceDirty = true;
  }

  setHighlightedHexes(hexes: readonly HexDto[], kind: HighlightKind): void {
    if (this.destroyed) return;
    const bucket = this.highlights[kind];
    bucket.clear();
    for (const h of hexes) {
      bucket.set(hexKey(h), h);
    }
    if (this.pendingAction !== null) {
      if (kind === "move" && this.pendingAction.tag === "move") {
        if (!this.highlights.move.has(hexKey(this.pendingAction.dest))) {
          this.setPendingAction(null);
        }
      } else if (kind === "attack" && this.pendingAction.tag === "targetSingle") {
        if (!this.highlights.attack.has(hexKey(this.pendingAction.target))) {
          this.setPendingAction(null);
        }
      } else if (kind === "attack" && this.pendingAction.tag === "targetBow") {
        if (this.pendingAction.targets.some((t) => !this.highlights.attack.has(hexKey(t)))) {
          this.setPendingAction(null);
        }
      }
    }
    this.instanceDirty = true;
  }

  onInteraction(listener: (ev: HexInteractionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  resize(_width: number, _height: number): void {
    // Canvas auto-sizes cleanly to getBoundingClientRect() * dpr each frame.
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerCancel);
    this.canvas.removeEventListener("wheel", this.handleWheel);
    window.removeEventListener("keydown", this.handleKeyDown);
    this.activePointers.clear();
    this.listeners.clear();
    this.canvas.remove();
  }

  setPendingAction(action: PlyAction | null): void {
    this.pendingAction = action;
    this.pendingHexKeys.clear();
    if (action !== null) {
      if (action.tag === "move") {
        this.pendingHexKeys.add(hexKey(action.dest));
      } else if (action.tag === "targetSingle") {
        this.pendingHexKeys.add(hexKey(action.target));
      } else if (action.tag === "targetBow") {
        for (const h of action.targets) {
          this.pendingHexKeys.add(hexKey(h));
        }
      } else if (action.tag === "mount") {
        this.pendingHexKeys.add(hexKey(action.nescientHex));
        const u = this.unitAtHex.get(hexKey(action.nescientHex));
        if (u !== undefined && u.kind === "wildNescient") {
          for (const fh of nescientFootprintHexes(u.pos, u.facing)) {
            this.pendingHexKeys.add(hexKey(fh));
          }
        }
      }
    }
    this.instanceDirty = true;
  }

  previewActionOnHex(_hex: HexDto, action: PlyAction): void {
    this.setPendingAction(action);
  }

  private emit(ev: HexInteractionEvent): void {
    for (const listener of this.listeners) listener(ev);
  }

  private handleHexClick(hex: HexDto): void {
    const key = hexKey(hex);
    const inAttack = this.highlights.attack.has(key);
    const inMove = this.highlights.move.has(key);
    const activeId = getActiveUnitId(this.snapshot);
    const activeUnit = activeId !== null ? this.unitById.get(activeId) : undefined;
    const occupant = this.unitAtHex.get(key);

    if (inAttack) {
      if (activeUnit !== undefined && activeUnit.weapon === "bow") {
        const dir: Direction = directionToHex(activeUnit.pos, hex) ?? "north";
        const decision = resolveBowTargetClick(this.pendingAction, hex, dir);
        if (decision.kind === "confirm") {
          this.setPendingAction(null);
          this.emit({ tag: "confirmAction", action: decision.action });
        } else {
          this.setPendingAction(decision.action);
          this.emit({ tag: "previewAction", action: decision.action });
        }
        return;
      }
      if (
        this.pendingAction !== null &&
        this.pendingAction.tag === "targetSingle" &&
        hexKey(this.pendingAction.target) === key
      ) {
        const act = this.pendingAction;
        this.setPendingAction(null);
        this.emit({ tag: "confirmAction", action: act });
        return;
      }
      const action: PlyAction = { tag: "targetSingle", target: hex };
      this.setPendingAction(action);
      this.emit({ tag: "previewAction", action });
      return;
    }

    // Authoritative Wild Nescient mounting via snapshot.legalMounts
    const mountHex =
      this.mountHexes.get(key) ??
      (occupant !== undefined && occupant.kind === "wildNescient"
        ? this.mountHexes.get(hexKey(occupant.pos))
        : undefined);
    if (mountHex !== undefined) {
      const mountKey = hexKey(mountHex);
      if (
        this.pendingAction !== null &&
        this.pendingAction.tag === "mount" &&
        hexKey(this.pendingAction.nescientHex) === mountKey
      ) {
        const act = this.pendingAction;
        this.setPendingAction(null);
        this.emit({ tag: "confirmAction", action: act });
        return;
      }
      const action: PlyAction = { tag: "mount", nescientHex: mountHex };
      this.setPendingAction(action);
      this.emit({ tag: "previewAction", action });
      return;
    }

    if (inMove && occupant === undefined) {
      if (
        this.pendingAction !== null &&
        this.pendingAction.tag === "move" &&
        hexKey(this.pendingAction.dest) === key
      ) {
        const act = this.pendingAction;
        this.setPendingAction(null);
        this.emit({ tag: "confirmAction", action: act });
        return;
      }
      const action: PlyAction = { tag: "move", dest: hex };
      this.setPendingAction(action);
      this.emit({ tag: "previewAction", action });
      return;
    }

    this.setPendingAction(null);
    if (occupant !== undefined) {
      this.selectedUnitId = occupant.id;
      this.emit({ tag: "selectUnit", unitId: occupant.id });
    } else {
      this.selectedUnitId = null;
      this.emit({ tag: "selectUnit", unitId: null });
      this.emit({ tag: "hoverHex", hex });
    }
    this.instanceDirty = true;
  }

  private pickHexAtClient(clientX: number, clientY: number): HexDto | null {
    if (this.lastVP === null) return null;
    const inv = inv4(this.lastVP);
    if (inv === null) return null;
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;

    const unproj = (nz: number): [number, number, number] => {
      const x = (inv[0] ?? 0) * nx + (inv[4] ?? 0) * ny + (inv[8] ?? 0) * nz + (inv[12] ?? 0);
      const y = (inv[1] ?? 0) * nx + (inv[5] ?? 0) * ny + (inv[9] ?? 0) * nz + (inv[13] ?? 0);
      const z = (inv[2] ?? 0) * nx + (inv[6] ?? 0) * ny + (inv[10] ?? 0) * nz + (inv[14] ?? 0);
      const w = (inv[3] ?? 0) * nx + (inv[7] ?? 0) * ny + (inv[11] ?? 0) * nz + (inv[15] ?? 0);
      return [x / w, y / w, z / w];
    };
    const p0 = unproj(-1);
    const p1 = unproj(1);
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const dLen = Math.hypot(dx, dy, dz) || 1;
    const rdx = dx / dLen, rdy = dy / dLen, rdz = dz / dLen;

    // 1) Test 3D vertical bounding cylinders around every living unit FIRST so clicking an enemy's
    //    floating body/head targets THAT enemy's hex instead of the tile behind it!
    //    Track legalTargets separately so a non-target foreground monolith NEVER blocks clicking a target behind it!
    let bestHex: HexDto | null = null;
    let bestT = Infinity;
    let bestTargetHex: HexDto | null = null;
    let bestTargetT = Infinity;

    if (this.snapshot !== null) {
      for (const u of this.snapshot.units) {
        const anim = this.unitAnims.get(u.id);
        const [ux, uz] = anim !== undefined ? [anim.wx, anim.wz] : hexWorldXZ(u.pos);
        const tile = this.tileByKey.get(hexKey(u.pos));
        const baseY = anim !== undefined ? anim.wy : (tile !== undefined ? tileHeightFromComp(tile.comp) : 0.4);
        const rad = (u.kind === "wildNescient" || u.kind === "mounted") ? 1.40 : 0.66;
        const maxY = baseY + (u.kind === "mounted" ? 3.4 : 2.15);

        const ox = p0[0] - ux;
        const oz = p0[2] - uz;
        const a = rdx * rdx + rdz * rdz;
        if (a > 1e-8) {
          const b = 2 * (ox * rdx + oz * rdz);
          const c = ox * ox + oz * oz - rad * rad;
          const disc = b * b - 4 * a * c;
          if (disc >= 0) {
            const tHit = (-b - Math.sqrt(disc)) / (2 * a);
            if (tHit > 0) {
              const hitY = p0[1] + rdy * tHit;
              if (hitY >= baseY && hitY <= maxY) {
                const uKey = hexKey(u.pos);
                const isLegalTgt = this.highlights.attack.has(uKey) || this.mountHexes.has(uKey);
                if (isLegalTgt && tHit < bestTargetT) {
                  bestTargetT = tHit;
                  bestTargetHex = u.pos;
                }
                if (tHit < bestT) {
                  bestT = tHit;
                  bestHex = u.pos;
                }
              }
            }
          }
        }
      }
    }

    if (Math.abs(rdy) < 1e-6) return bestTargetHex ?? bestHex;

    // 2) Exact elevated prism top-face ray test (normalized ray t matches cylinder t!)
    for (const tile of this.tileList) {
      const h = tileHeightFromComp(tile.comp);
      const t = (h - p0[1]) / rdy;
      if (t <= 0) continue;
      const hx = p0[0] + rdx * t;
      const hz = p0[2] + rdz * t;
      const [cx, cz] = hexWorldXZ(tile.pos);
      const lx = Math.abs(hx - cx);
      const lz = Math.abs(hz - cz);
      const dHex = Math.max(lx, 0.5 * lx + 0.8660254 * lz) / 0.8660254;
      if (dHex <= 0.98) {
        const tk = hexKey(tile.pos);
        if ((this.highlights.attack.has(tk) || this.mountHexes.has(tk)) && t < bestTargetT) {
          bestTargetT = t;
          bestTargetHex = tile.pos;
        }
        if (t < bestT) {
          bestT = t;
          bestHex = tile.pos;
        }
      }
    }
    if (bestTargetHex !== null) return bestTargetHex;
    if (bestHex !== null) return bestHex;

    // 3) Fallback to mid-board plane
    const tf = (0.5 - p0[1]) / rdy;
    if (tf <= 0) return null;
    return pixelToHex(p0[0] + rdx * tf, p0[2] + rdz * tf, 1.0);
  }

  private initEmptyBoard(): void {
    const empty: TileView[] = [];
    for (let x = -HEX_RADIUS; x <= HEX_RADIUS; x++) {
      for (let z = -HEX_RADIUS; z <= HEX_RADIUS; z++) {
        const y = -x - z;
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= HEX_RADIUS) {
          empty.push({ pos: { x, y, z }, comp: { earth: 40, fire: 40, wind: 40, ice: 60 } });
        }
      }
    }
    this.tileList = empty;
    for (const t of empty) this.tileByKey.set(hexKey(t.pos), t);
    this.instanceDirty = true;
  }

  private uploadInstances(): void {
    const n = this.tileList.length;
    if (n === 0) return;
    const posH = new Float32Array(n * 3);
    const comp = new Float32Array(n * 4);
    const flags = new Float32Array(n * 4);
    const activeUnitId = getActiveUnitId(this.snapshot);

    for (let i = 0; i < n; i++) {
      const tile = this.tileList[i]!;
      const k = hexKey(tile.pos);
      const [wx, wz] = hexWorldXZ(tile.pos);
      posH[i * 3 + 0] = wx;
      posH[i * 3 + 1] = wz;
      posH[i * 3 + 2] = tileHeightFromComp(tile.comp);

      comp[i * 4 + 0] = tile.comp.earth / 255;
      comp[i * 4 + 1] = tile.comp.fire / 255;
      comp[i * 4 + 2] = tile.comp.wind / 255;
      comp[i * 4 + 3] = tile.comp.ice / 255;

      const u = this.unitAtHex.get(k);
      const isPending = this.pendingHexKeys.has(k);
      const isSelected = u !== undefined && (u.id === this.selectedUnitId || u.id === activeUnitId);
      const isHovered = this.hoveredKey === k;
      const isMountable =
        this.mountHexes.has(k) ||
        (u !== undefined && u.kind === "wildNescient" && this.mountHexes.has(hexKey(u.pos)));

      const hl =
        (this.highlights.move.has(k) ? 1 : 0) |
        (this.highlights.attack.has(k) ? 2 : 0) |
        (this.highlights.sextant.has(k) ? 4 : 0) |
        (this.impactHexes.has(k) ? 8 : 0) |
        (isMountable ? 16 : 0);

      let teamRel = 0;
      if (u !== undefined) {
        if (u.kind === "wildNescient") {
          teamRel = 0.4;
        } else if (u.owner === this.localPlayerId) {
          teamRel = u.id === activeUnitId ? 2.0 : 1.0;
        } else {
          teamRel = -1.0;
        }
      }

      flags[i * 4 + 0] = isPending ? 3 : isSelected ? 2 : isHovered ? 1 : 0;
      flags[i * 4 + 1] = hl;
      flags[i * 4 + 2] = teamRel;
      flags[i * 4 + 3] = u !== undefined ? elemIndex(u.primary) : 0;
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instPosHBuf); gl.bufferData(gl.ARRAY_BUFFER, posH, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instCompBuf); gl.bufferData(gl.ARRAY_BUFFER, comp, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instFlagsBuf); gl.bufferData(gl.ARRAY_BUFFER, flags, gl.DYNAMIC_DRAW);
    this.instanceDirty = false;
  }

  private async preloadAllMeshes(): Promise<void> {
    await Promise.all(ALL_MESH_IDS.map((id) => this.loadMesh(id).catch(() => undefined)));
  }

  private async loadMesh(id: string): Promise<void> {
    if (this.meshes.has(id) || this.destroyed) return;
    const resp = await fetch(`${this.baseAssetUrl}/${id}.fmesh`);
    if (!resp.ok || this.destroyed) return;
    const ab = await resp.arrayBuffer();
    if (this.destroyed) return;
    const dv = new DataView(ab);
    const hLen = dv.getUint32(0, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, hLen))) as {
      tris: number;
      worldScale?: boolean;
      saddleY?: number;
      bMin: [number, number, number];
      bMax: [number, number, number];
    };
    const floats = new Float32Array(ab, 4 + hLen);
    const vCount = meta.tris * 3;

    // Position-averaged smooth normals for watertight pixel-constant silhouette rim
    const accMap = new Map<string, [number, number, number]>();
    for (let i = 0; i < vCount; i++) {
      const o = i * 12;
      const pk = `${Math.round((floats[o] ?? 0) * 2000)},${Math.round((floats[o + 1] ?? 0) * 2000)},${Math.round((floats[o + 2] ?? 0) * 2000)}`;
      let acc = accMap.get(pk);
      if (acc === undefined) { acc = [0, 0, 0]; accMap.set(pk, acc); }
      acc[0] += floats[o + 3] ?? 0;
      acc[1] += floats[o + 4] ?? 0;
      acc[2] += floats[o + 5] ?? 0;
    }
    const smoothNorms = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      const o = i * 12;
      const pk = `${Math.round((floats[o] ?? 0) * 2000)},${Math.round((floats[o + 1] ?? 0) * 2000)},${Math.round((floats[o + 2] ?? 0) * 2000)}`;
      const acc = accMap.get(pk)!;
      const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
      smoothNorms[i * 3 + 0] = acc[0] / len;
      smoothNorms[i * 3 + 1] = acc[1] / len;
      smoothNorms[i * 3 + 2] = acc[2] / len;
    }

    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, floats, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 48, 36);
    const snBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, snBuf);
    gl.bufferData(gl.ARRAY_BUFFER, smoothNorms, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.meshes.set(id, {
      vao,
      vertCount: vCount,
      worldScale: Boolean(meta.worldScale),
      saddleY: typeof meta.saddleY === "number" ? meta.saddleY : 1.45,
      bMin: meta.bMin,
      bSize: [meta.bMax[0] - meta.bMin[0], meta.bMax[1] - meta.bMin[1], meta.bMax[2] - meta.bMin[2]],
    });
  }

  private ensureHiFbo(tw: number, th: number): void {
    const gl = this.gl;
    if (this.hiFbo !== null && this.hiW === tw && this.hiH === th) return;
    if (this.hiFbo !== null) {
      gl.deleteFramebuffer(this.hiFbo);
      gl.deleteTexture(this.hiTex);
      gl.deleteRenderbuffer(this.hiDepth);
    }
    this.hiW = tw; this.hiH = th;
    this.hiTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.hiTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.hiDepth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.hiDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, tw, th);
    this.hiFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hiFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.hiTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.hiDepth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private computeSunRig(): { dir: [number, number, number]; sunCol: [number, number, number]; skyCol: [number, number, number] } {
    const el = (this.sunElev * Math.PI) / 180;
    const az = (this.sunAzim * Math.PI) / 180;
    const dir: [number, number, number] = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
    const lowT = Math.max(0, Math.min(1, 1.0 - (this.sunElev - 10) / 40));
    return {
      dir,
      sunCol: [1.0, 0.96 - 0.14 * lowT, 0.92 - 0.30 * lowT],
      skyCol: [0.46 - 0.08 * lowT, 0.64 - 0.06 * lowT, 0.92],
    };
  }

  private readonly loop = (ts: number): void => {
    if (this.destroyed) return;
    const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastFrameTs) * 0.001));
    this.lastFrameTs = ts;

    if (Math.abs(this.pitch - this.targetPitch) > 0.08) {
      this.pitch += (this.targetPitch - this.pitch) * Math.min(1, dt * 10);
    }

    this.renderFrame(ts, dt);
    this.rafId = requestAnimationFrame(this.loop);
  };

  private renderFrame(ts: number, dt: number): void {
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (this.instanceDirty) {
      this.uploadInstances();
    }

    const useRetro = this.retroMode !== "hd";
    const retroShaderMode = this.retroMode.startsWith("snes_") ? 2 : 1;
    let rw = w, rh = h, retroW = w, retroH = h;
    if (useRetro) {
      retroH = this.retroMode === "snes_224" ? 224 : this.retroMode === "snes_hi" ? 288 : 240;
      retroW = Math.max(160, Math.round(retroH * (w / Math.max(1, h))));
      rw = retroW * 2;
      rh = retroH * 2;
      this.ensureHiFbo(rw, rh);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hiFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, rw, rh);
    gl.clearColor(0.02, 0.022, 0.032, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    let shakeX = 0;
    let shakeY = 0;
    let shakeZ = 0;
    if (this.shakeDurationMs > 0) {
      const elapsed = ts - this.shakeStartMs;
      if (elapsed >= 0 && elapsed < this.shakeDurationMs) {
        const env = Math.pow(1 - elapsed / this.shakeDurationMs, 1.8) * this.shakeIntensity;
        const tShake = elapsed * 0.065;
        shakeX = Math.sin(tShake * 2.3) * env;
        shakeY = Math.cos(tShake * 3.1) * env * 0.65;
        shakeZ = Math.sin(tShake * 1.9 + 1.1) * env;
      } else if (elapsed >= this.shakeDurationMs) {
        this.shakeDurationMs = 0;
        this.shakeIntensity = 0;
      }
    }

    const pitchRad = (Math.min(89.6, Math.max(12, this.pitch)) * Math.PI) / 180;
    const effYaw = this.retroMode.startsWith("snes_") ? Math.round(this.yaw / 30) * 30 : this.yaw;
    const yawRad = (effYaw * Math.PI) / 180;
    const dist = 54 / this.zoom;
    const eye: [number, number, number] = [
      dist * Math.cos(pitchRad) * Math.sin(yawRad) + shakeX,
      dist * Math.sin(pitchRad) + shakeY,
      dist * Math.cos(pitchRad) * Math.cos(yawRad) + shakeZ,
    ];
    this.lastEye = eye;
    const vp = mul4(
      perspective((32 * Math.PI) / 180, rw / Math.max(1, rh), 0.5, 220),
      lookAt(eye, [shakeX * 0.65, 0.6 + shakeY * 0.65, shakeZ * 0.65], [0, 1, 0]),
    );
    this.lastVP = vp;

    const sun = this.computeSunRig();

    // Pass 0: Ray-Traced Dark Hex-Tiled Equanimity Planetary Globe Horizon
    const invVP = inv4(vp);
    if (invVP !== null) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.useProgram(this.skyProg);
      gl.bindVertexArray(this.skyVao);
      gl.uniformMatrix4fv(this.skyLoc["invVP"]!, false, invVP);
      gl.uniform3fv(this.skyLoc["sunDir"]!, sun.dir);
      gl.uniform3fv(this.skyLoc["sunCol"]!, sun.sunCol);
      gl.uniform3fv(this.skyLoc["skyCol"]!, sun.skyCol);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
    }

    // Pass 1: 217-Hex Additive Eaton Battlefield
    const camDist = Math.hypot(eye[0], eye[1], eye[2]);
    const distFactor = Math.max(0, Math.min(1, (camDist - 22) / 50));
    const boardDim = 1.0 - 0.26 * distFactor;

    gl.useProgram(this.hexProg);
    gl.bindVertexArray(this.hexVao);
    gl.uniformMatrix4fv(this.hexLoc["vp"]!, false, vp);
    gl.uniform1f(this.hexLoc["radius"]!, 0.94);
    gl.uniform3fv(this.hexLoc["colE"]!, EATON_PLATES.earth);
    gl.uniform3fv(this.hexLoc["colF"]!, EATON_PLATES.fire);
    gl.uniform3fv(this.hexLoc["colW"]!, EATON_PLATES.wind);
    gl.uniform3fv(this.hexLoc["colI"]!, EATON_PLATES.ice);
    gl.uniform1f(this.hexLoc["boardDim"]!, boardDim);
    gl.uniform1f(this.hexLoc["distFactor"]!, distFactor);
    gl.uniform3fv(this.hexLoc["sunDir"]!, sun.dir);
    gl.uniform3fv(this.hexLoc["sunCol"]!, sun.sunCol);
    gl.uniform3fv(this.hexLoc["skyCol"]!, sun.skyCol);
    gl.uniform3fv(this.hexLoc["eyePos"]!, eye);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.hexVertCount, this.tileList.length);

    // Pass 2: Monolith-Avatars & 4-Hex Large-Hexagon Nescients
    if (this.snapshot !== null) {
      const tSec = ts * 0.001;
      const rimScale = useRetro ? (retroShaderMode === 2 ? 0.95 : 1.15) : dpr;
      // Keep team silhouette rim crisp even at close zoom (min 1.1px) so friend vs foe reads instantly!
      const outlinePx = (1.15 + (2.3 - 1.15) * distFactor) * rimScale;
      const activeUnitId = getActiveUnitId(this.snapshot);

      const drawMesh = (
        mesh: LoadedMesh | undefined,
        wx: number, wy: number, wz: number,
        tint: readonly [number, number, number],
        facingRad: number,
        hoverVal: number,
        skipPedestal: boolean,
        useOutline: boolean,
        bounce: readonly [number, number, number],
        teamRel: number,
        hitFlash: readonly [number, number, number, number] = [1, 1, 1, 0],
      ): void => {
        if (mesh === undefined) return;
        const rimColor: readonly [number, number, number] =
          teamRel > 1.5 ? [0.00, 0.94, 1.00]
          : teamRel > 0.5 ? [0.96, 0.96, 0.94]
          : teamRel < -0.5 ? [1.00, 0.16, 0.14]
          : [1.00, 0.64, 0.12];

        if (useOutline && outlinePx > 0.05) {
          gl.useProgram(this.outlineProg);
          gl.bindVertexArray(mesh.vao);
          gl.uniformMatrix4fv(this.outlineLoc["vp"]!, false, vp);
          gl.uniform3f(this.outlineLoc["worldPos"]!, wx, wy, wz);
          gl.uniform3fv(this.outlineLoc["bMin"]!, mesh.bMin);
          gl.uniform3fv(this.outlineLoc["bSize"]!, mesh.bSize);
          gl.uniform1f(this.outlineLoc["targetH"]!, 2.0);
          gl.uniform1f(this.outlineLoc["worldScale"]!, mesh.worldScale ? 1.0 : 0.0);
          gl.uniform1f(this.outlineLoc["facing"]!, facingRad);
          gl.uniform1f(this.outlineLoc["hoverY"]!, hoverVal);
          gl.uniform2f(this.outlineLoc["viewport"]!, rw, rh);
          gl.uniform1f(this.outlineLoc["outlinePx"]!, outlinePx);
          gl.uniform3fv(this.outlineLoc["tint"]!, rimColor);
          gl.uniform1f(this.outlineLoc["skipPedestal"]!, skipPedestal ? 1.0 : 0.0);
          gl.disable(gl.BLEND);
          gl.depthMask(true);
          gl.enable(gl.CULL_FACE);
          gl.cullFace(gl.FRONT);
          gl.drawArrays(gl.TRIANGLES, 0, mesh.vertCount);
        }

        gl.useProgram(this.unitProg);
        gl.bindVertexArray(mesh.vao);
        gl.uniformMatrix4fv(this.unitLoc["vp"]!, false, vp);
        gl.uniform3f(this.unitLoc["worldPos"]!, wx, wy, wz);
        gl.uniform3fv(this.unitLoc["bMin"]!, mesh.bMin);
        gl.uniform3fv(this.unitLoc["bSize"]!, mesh.bSize);
        gl.uniform1f(this.unitLoc["targetH"]!, 2.0);
        gl.uniform1f(this.unitLoc["worldScale"]!, mesh.worldScale ? 1.0 : 0.0);
        gl.uniform1f(this.unitLoc["facing"]!, facingRad);
        gl.uniform1f(this.unitLoc["hoverY"]!, hoverVal);
        gl.uniform3fv(this.unitLoc["eyePos"]!, eye);
        gl.uniform3fv(this.unitLoc["tint"]!, tint);
        gl.uniform1f(this.unitLoc["distFactor"]!, distFactor);
        gl.uniform1f(this.unitLoc["skipPedestal"]!, skipPedestal ? 1.0 : 0.0);
        gl.uniform3fv(this.unitLoc["sunDir"]!, sun.dir);
        gl.uniform3fv(this.unitLoc["sunCol"]!, sun.sunCol);
        gl.uniform3fv(this.unitLoc["skyCol"]!, sun.skyCol);
        gl.uniform3fv(this.unitLoc["tileBounce"]!, bounce);
        gl.uniform1f(this.unitLoc["teamRel"]!, teamRel);
        gl.uniform4f(this.unitLoc["hitFlash"]!, hitFlash[0], hitFlash[1], hitFlash[2], hitFlash[3]);

        gl.disable(gl.BLEND);
        gl.depthMask(true);
        gl.disable(gl.CULL_FACE);
        gl.uniform1f(this.unitLoc["stage"]!, 0.0);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.vertCount);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.FRONT);
        gl.uniform1f(this.unitLoc["stage"]!, 1.0);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.vertCount);
        gl.cullFace(gl.BACK);
        gl.uniform1f(this.unitLoc["stage"]!, 2.0);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.vertCount);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      };

      const padMesh = this.meshes.get("nescient_pad");
      const alphaLerp = Math.min(1, dt * 10);
      const decayOff = Math.exp(-dt * 9.5);
      const decayFlash = Math.exp(-dt * 7.5);
      const projectedAnchors: ProjectedUnitAnchor[] = [];

      for (const unit of this.snapshot.units) {
        const tint = ELEM_RGB[unit.primary];
        const targetFacing = dirFacingRad(unit.facing);
        const teamRel = unit.kind === "wildNescient" ? 0.0
                      : unit.owner === this.localPlayerId ? (unit.id === activeUnitId ? 2.0 : 1.0)
                      : -1.0;

        if (unit.kind === "wildNescient" || unit.kind === "mounted") {
          const fpHexes = nescientFootprintHexes(unit.pos, unit.facing);
          let maxH = 0.2;
          let sumX = 0, sumZ = 0;
          const avgBounce: [number, number, number] = [0, 0, 0];
          const count = Math.max(1, fpHexes.length);
          for (const fh of fpHexes) {
            const tile = this.tileByKey.get(hexKey(fh));
            const th = tile !== undefined ? tileHeightFromComp(tile.comp) : 0.4;
            if (th > maxH) maxH = th;
            const [fx, fz] = hexWorldXZ(fh);
            sumX += fx; sumZ += fz;
            const b = tile !== undefined ? tileBounceRGB(tile.comp) : [0.2, 0.24, 0.3] as const;
            avgBounce[0] += b[0] / count; avgBounce[1] += b[1] / count; avgBounce[2] += b[2] / count;
            drawMesh(padMesh, fx, th, fz, tint, 0.0, 0.0, false, false, b, teamRel);
          }
          const tx = sumX / count, tz = sumZ / count;
          let anim = this.unitAnims.get(unit.id);
          if (anim === undefined) {
            anim = { wx: tx, wy: maxH, wz: tz, facingRad: targetFacing, offX: 0, offZ: 0, flash: 0, flashR: 1, flashG: 1, flashB: 1 };
            this.unitAnims.set(unit.id, anim);
          } else {
            anim.wx += (tx - anim.wx) * alphaLerp;
            anim.wy += (maxH - anim.wy) * alphaLerp;
            anim.wz += (tz - anim.wz) * alphaLerp;
            anim.facingRad += angleDelta(anim.facingRad, targetFacing) * alphaLerp;
            anim.offX *= decayOff; anim.offZ *= decayOff; anim.flash *= decayFlash;
          }
          const nMesh = this.meshes.get(NESCIENT_MESH_BY_ELEM[unit.primary]);
          const hov = (0.5 + 0.5 * Math.sin(tSec * 1.7 + unit.id)) * 0.10;
          const hf: readonly [number, number, number, number] = [anim.flashR, anim.flashG, anim.flashB, anim.flash];
          drawMesh(nMesh, anim.wx + anim.offX, anim.wy, anim.wz + anim.offZ, tint, anim.facingRad, hov, true, true, avgBounce, teamRel, hf);

          if (unit.kind === "mounted" && nMesh !== undefined) {
            const rMesh = this.meshes.get(scientMeshId(unit.weapon, unit.id));
            drawMesh(rMesh, anim.wx + anim.offX, anim.wy + nMesh.saddleY - 0.12 + hov, anim.wz + anim.offZ, tint, anim.facingRad, hov * 0.35, true, true, tint, teamRel, hf);
          }
          const prj = this.projectWorld(anim.wx, anim.wy + (unit.kind === "mounted" ? 3.55 : 2.35), anim.wz);
          projectedAnchors.push({ unit, screenX: prj.x, screenY: prj.y, visible: prj.visible });
        } else {
          const tile = this.tileByKey.get(hexKey(unit.pos));
          const th = tile !== undefined ? tileHeightFromComp(tile.comp) : 0.4;
          const [tx, tz] = hexWorldXZ(unit.pos);
          const bounce = tile !== undefined ? tileBounceRGB(tile.comp) : [0.2, 0.24, 0.3] as const;
          let anim = this.unitAnims.get(unit.id);
          if (anim === undefined) {
            anim = { wx: tx, wy: th, wz: tz, facingRad: targetFacing, offX: 0, offZ: 0, flash: 0, flashR: 1, flashG: 1, flashB: 1 };
            this.unitAnims.set(unit.id, anim);
          } else {
            anim.wx += (tx - anim.wx) * alphaLerp;
            anim.wy += (th - anim.wy) * alphaLerp;
            anim.wz += (tz - anim.wz) * alphaLerp;
            anim.facingRad += angleDelta(anim.facingRad, targetFacing) * alphaLerp;
            anim.offX *= decayOff; anim.offZ *= decayOff; anim.flash *= decayFlash;
          }
          const sMesh = this.meshes.get(scientMeshId(unit.weapon, unit.id));
          const hov = (0.5 + 0.5 * Math.sin(tSec * 2.0 + unit.id * 1.15)) * 0.08;
          const hf: readonly [number, number, number, number] = [anim.flashR, anim.flashG, anim.flashB, anim.flash];
          drawMesh(sMesh, anim.wx + anim.offX, anim.wy, anim.wz + anim.offZ, tint, anim.facingRad, hov, false, true, bounce, teamRel, hf);
          const prj = this.projectWorld(anim.wx, anim.wy + 2.38, anim.wz);
          projectedAnchors.push({ unit, screenX: prj.x, screenY: prj.y, visible: prj.visible });
        }
      }

      for (const listener of this.frameProjectListeners) {
        listener(projectedAnchors);
      }
    }

    // Pass 3: Live 3D Target-Lock Reticles + Preview Vector + Additive Combat VFX
    this.renderTargetReticles(ts, vp);
    this.renderVfx(ts, vp);

    // Optional Retro Resolve Pass (HD is default — zero overhead when off)
    if (useRetro && this.hiTex !== null) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.useProgram(this.retroProg);
      gl.bindVertexArray(this.retroVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hiTex);
      gl.uniform1i(this.retroLoc["hiTex"]!, 0);
      gl.uniform2i(this.retroLoc["retroSize"]!, retroW, retroH);
      gl.uniform1i(this.retroLoc["mode"]!, retroShaderMode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  private renderTargetReticles(nowMs: number, vp: Float32Array): void {
    const hasTargets = this.highlights.attack.size > 0;
    const hasMounts = this.mountHexes.size > 0;
    const hasImpact = this.impactOrdered.length > 0;
    const aimTargets: readonly HexDto[] =
      this.aimTargetHexes.length > 0
        ? this.aimTargetHexes
        : this.pendingAction !== null && this.pendingAction.tag === "targetSingle"
          ? [this.pendingAction.target]
          : this.pendingAction !== null && this.pendingAction.tag === "targetBow"
            ? this.pendingAction.targets
            : this.pendingAction !== null && this.pendingAction.tag === "mount"
              ? [this.pendingAction.nescientHex]
              : [];
    if (!hasTargets && !hasMounts && aimTargets.length === 0 && !hasImpact) return;

    const gl = this.gl;
    gl.useProgram(this.vfxProg);
    gl.bindVertexArray(this.vfxVao);
    gl.uniformMatrix4fv(this.vfxLoc["vp"]!, false, vp);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);

    const pulse = 0.65 + 0.35 * Math.sin(nowMs * 0.008);
    // Draw blazing floating gold lock-on halo around every targetable unit!
    for (const h of this.highlights.attack.values()) {
      const [wx, wz] = hexWorldXZ(h);
      const t = this.tileByKey.get(hexKey(h));
      const y = (t !== undefined ? tileHeightFromComp(t.comp) : 0.6) + 1.15;
      const r = 1.02 + 0.12 * pulse;
      const segs = 24;
      const arr = new Float32Array((segs + 1) * 3);
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        arr[s * 3 + 0] = wx + Math.cos(a) * r;
        arr[s * 3 + 1] = y;
        arr[s * 3 + 2] = wz + Math.sin(a) * r;
      }
      gl.uniform4f(this.vfxLoc["color"]!, 1.0, 0.82, 0.20, 0.72 * pulse);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINE_STRIP, 0, segs + 1);
    }

    // Draw emerald-gold floating mount halo around every mountable Wild Nescient!
    for (const mh of this.mountHexes.values()) {
      const mUnit = this.unitAtHex.get(hexKey(mh));
      let cx = 0;
      let cz = 0;
      let cy = 0.6;
      if (mUnit !== undefined && mUnit.kind === "wildNescient") {
        const fp = nescientFootprintHexes(mUnit.pos, mUnit.facing);
        let maxH = 0.2;
        for (const fh of fp) {
          const [fx, fz] = hexWorldXZ(fh);
          cx += fx;
          cz += fz;
          const ft = this.tileByKey.get(hexKey(fh));
          const th = ft !== undefined ? tileHeightFromComp(ft.comp) : 0.4;
          if (th > maxH) maxH = th;
        }
        const cnt = Math.max(1, fp.length);
        cx /= cnt;
        cz /= cnt;
        cy = maxH + 1.25;
      } else {
        [cx, cz] = hexWorldXZ(mh);
        const t = this.tileByKey.get(hexKey(mh));
        cy = (t !== undefined ? tileHeightFromComp(t.comp) : 0.6) + 1.25;
      }
      const r = 1.62 + 0.14 * pulse;
      const segs = 28;
      const arr = new Float32Array((segs + 1) * 3);
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        arr[s * 3 + 0] = cx + Math.cos(a) * r;
        arr[s * 3 + 1] = cy;
        arr[s * 3 + 2] = cz + Math.sin(a) * r;
      }
      gl.uniform4f(this.vfxLoc["color"]!, 0.35, 0.96, 0.56, 0.85 * pulse);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.LINE_STRIP, 0, segs + 1);
    }

    // Draw live 3D aiming arcs from active unit to ALL hovered or previewed targets (including Bow 1-4 volleys!)
    const activeId = getActiveUnitId(this.snapshot);
    const actor = activeId !== null ? this.unitById.get(activeId) : undefined;
    if (aimTargets.length > 0 && actor !== undefined) {
      const [ox, oz] = hexWorldXZ(actor.pos);
      const ot = this.tileByKey.get(hexKey(actor.pos));
      const oy = (ot !== undefined ? tileHeightFromComp(ot.comp) : 0.6) + 1.45;
      const arcBoost = actor.weapon === "bow" ? 2.6 : 1.8;
      const isMountAim = this.pendingAction?.tag === "mount" && this.aimTargetHexes.length === 0;
      for (const aimHex of aimTargets) {
        const [dx, dz] = hexWorldXZ(aimHex);
        const dt = this.tileByKey.get(hexKey(aimHex));
        const dy = (dt !== undefined ? tileHeightFromComp(dt.comp) : 0.6) + 1.15;
        const steps = 20;
        const arr = new Float32Array((steps + 1) * 3);
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          arr[i * 3 + 0] = ox + (dx - ox) * u;
          arr[i * 3 + 1] = oy + (dy - oy) * u + Math.sin(u * Math.PI) * arcBoost;
          arr[i * 3 + 2] = oz + (dz - oz) * u;
        }
        if (isMountAim) {
          gl.uniform4f(this.vfxLoc["color"]!, 0.60, 0.98, 0.44, 0.95);
        } else {
          gl.uniform4f(this.vfxLoc["color"]!, 0.22, 1.0, 0.56, 0.95);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINE_STRIP, 0, steps + 1);
      }
    }

    // Draw live 3D cross-sectional impact wave line for Wand sextantLine (contiguous hexes),
    // or individual impact lock rings when Bow multi-target preview hits multiple distinct tiles.
    if (this.impactOrdered.length >= 2) {
      if (actor?.weapon === "bow") {
        for (const ih of this.impactOrdered) {
          const [ix, iz] = hexWorldXZ(ih);
          const it = this.tileByKey.get(hexKey(ih));
          const iy = (it !== undefined ? tileHeightFromComp(it.comp) : 0.6) + 0.72;
          const segs = 20;
          const r = 0.86 + 0.10 * pulse;
          const arr = new Float32Array((segs + 1) * 3);
          for (let s = 0; s <= segs; s++) {
            const a = (s / segs) * Math.PI * 2;
            arr[s * 3 + 0] = ix + Math.cos(a) * r;
            arr[s * 3 + 1] = iy;
            arr[s * 3 + 2] = iz + Math.sin(a) * r;
          }
          gl.uniform4f(this.vfxLoc["color"]!, 1.0, 0.22, 0.54, 0.92 * pulse);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
          gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
          gl.drawArrays(gl.LINE_STRIP, 0, segs + 1);
        }
      } else {
        const arr = new Float32Array(this.impactOrdered.length * 3);
        for (let i = 0; i < this.impactOrdered.length; i++) {
          const ih = this.impactOrdered[i]!;
          const [ix, iz] = hexWorldXZ(ih);
          const it = this.tileByKey.get(hexKey(ih));
          const iy = (it !== undefined ? tileHeightFromComp(it.comp) : 0.6) + 0.62;
          arr[i * 3 + 0] = ix;
          arr[i * 3 + 1] = iy;
          arr[i * 3 + 2] = iz;
        }
        gl.uniform4f(this.vfxLoc["color"]!, 1.0, 0.22, 0.54, 0.92 * pulse);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINE_STRIP, 0, this.impactOrdered.length);
      }
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private renderVfx(nowMs: number, vp: Float32Array): void {
    if (this.activeVfx.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.vfxProg);
    gl.bindVertexArray(this.vfxVao);
    gl.uniformMatrix4fv(this.vfxLoc["vp"]!, false, vp);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);

    const drawRibbon = (pts: readonly (readonly [number, number, number])[], halfW: number): void => {
      if (pts.length < 2) return;
      const verts: number[] = [];
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k]!, b = pts[k + 1]!;
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const vx = this.lastEye[0] - a[0], vy = this.lastEye[1] - a[1], vz = this.lastEye[2] - a[2];
        // Cross product (dir x view) gives camera-facing ribbon perpendicular
        let sx = dy * vz - dz * vy;
        let sy = dz * vx - dx * vz;
        let sz = dx * vy - dy * vx;
        const sl = Math.hypot(sx, sy, sz) || 1;
        sx = (sx / sl) * halfW; sy = (sy / sl) * halfW; sz = (sz / sl) * halfW;
        const tA = Math.sin((k / (pts.length - 1)) * Math.PI);
        const tB = Math.sin(((k + 1) / (pts.length - 1)) * Math.PI);
        const wA = 0.25 + 0.75 * tA, wB = 0.25 + 0.75 * tB;
        const a1 = [a[0] - sx * wA, a[1] - sy * wA, a[2] - sz * wA] as const;
        const a2 = [a[0] + sx * wA, a[1] + sy * wA, a[2] + sz * wA] as const;
        const b1 = [b[0] - sx * wB, b[1] - sy * wB, b[2] - sz * wB] as const;
        const b2 = [b[0] + sx * wB, b[1] + sy * wB, b[2] + sz * wB] as const;
        verts.push(...a1, ...a2, ...b2, ...a1, ...b2, ...b1);
      }
      const arr = new Float32Array(verts);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, verts.length / 3);
    };

    for (let i = this.activeVfx.length - 1; i >= 0; i--) {
      const fx = this.activeVfx[i]!;
      if (nowMs < fx.startMs) continue;
      const t = (nowMs - fx.startMs) / fx.durationMs;
      if (t >= 1) {
        this.activeVfx.splice(i, 1);
        continue;
      }
      const alpha = Math.sin(t * Math.PI);

      if (fx.kind === "shield") {
        // 3D Crystalline Hexagonal Aegis Prism rising from the strong defensive tile!
        const c = fx.points[0]!;
        const rise = Math.min(1, t * 3.2);
        const hTop = 2.55 * rise;
        const r = 0.96 + 0.08 * Math.sin(t * Math.PI);
        const corners: [number, number][] = [];
        for (let k = 0; k < 6; k++) {
          const ang = -Math.PI / 6 + (k * Math.PI) / 3;
          corners.push([c[0] + Math.cos(ang) * r, c[2] + Math.sin(ang) * r]);
        }
        // Translucent 6-sided crystal prism walls
        const wallVerts: number[] = [];
        for (let k = 0; k < 6; k++) {
          const p1 = corners[k]!, p2 = corners[(k + 1) % 6]!;
          const y0 = c[1] + 0.02, y1 = c[1] + hTop;
          wallVerts.push(
            p1[0], y0, p1[1],  p2[0], y0, p2[1],  p2[0], y1, p2[1],
            p1[0], y0, p1[1],  p2[0], y1, p2[1],  p1[0], y1, p1[1],
          );
        }
        gl.uniform4f(this.vfxLoc["color"]!, fx.color[0], fx.color[1], fx.color[2], alpha * 0.34);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wallVerts), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, wallVerts.length / 3);

        // Bright crystalline hex crown + rising pulse belt + 6 vertical ribs
        const edgeVerts: number[] = [];
        const beltY = c[1] + hTop * (0.2 + 0.8 * t);
        for (let k = 0; k < 6; k++) {
          const p1 = corners[k]!, p2 = corners[(k + 1) % 6]!;
          // Top hex ring
          edgeVerts.push(p1[0], c[1] + hTop, p1[1], p2[0], c[1] + hTop, p2[1]);
          // Rising shockwave belt
          edgeVerts.push(p1[0], beltY, p1[1], p2[0], beltY, p2[1]);
          // Vertical crystal rib
          edgeVerts.push(p1[0], c[1] + 0.02, p1[1], p1[0], c[1] + hTop, p1[1]);
        }
        gl.uniform4f(this.vfxLoc["color"]!, 0.92, 0.98, 1.0, alpha * 0.95);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edgeVerts), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, edgeVerts.length / 3);
      } else if (fx.kind === "shatter") {
        // 12 radial crystal shards bursting from defeated unit!
        const c = fx.points[0]!;
        const shardVerts: number[] = [];
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2 + 0.23;
          const speed = 1.6 + (k % 3) * 0.55;
          const dist = t * speed;
          const sx = c[0] + Math.cos(ang) * dist;
          const sz = c[2] + Math.sin(ang) * dist;
          const sy = c[1] + Math.sin(t * Math.PI) * (1.1 + (k % 2) * 0.6) - t * t * 0.9;
          const szR = 0.22 * (1 - t * 0.7);
          shardVerts.push(
            sx, sy + szR, sz,
            sx + Math.cos(ang + 1.5) * szR, sy - szR * 0.5, sz + Math.sin(ang + 1.5) * szR,
            sx + Math.cos(ang - 1.5) * szR, sy - szR * 0.5, sz + Math.sin(ang - 1.5) * szR,
          );
        }
        gl.uniform4f(this.vfxLoc["color"]!, fx.color[0], fx.color[1], fx.color[2], (1 - t) * 0.95);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(shardVerts), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, shardVerts.length / 3);
      } else if (fx.kind === "ring") {
        // Expanding glowing flat ribbon ring
        const c = fx.points[0]!;
        const rInner = 0.38 + t * 1.45;
        const rOuter = rInner + 0.16 * (1 - t * 0.5);
        const segs = 24;
        const verts: number[] = [];
        for (let s = 0; s < segs; s++) {
          const a0 = (s / segs) * Math.PI * 2;
          const a1 = ((s + 1) / segs) * Math.PI * 2;
          const i0 = [c[0] + Math.cos(a0) * rInner, c[1], c[2] + Math.sin(a0) * rInner] as const;
          const o0 = [c[0] + Math.cos(a0) * rOuter, c[1], c[2] + Math.sin(a0) * rOuter] as const;
          const i1 = [c[0] + Math.cos(a1) * rInner, c[1], c[2] + Math.sin(a1) * rInner] as const;
          const o1 = [c[0] + Math.cos(a1) * rOuter, c[1], c[2] + Math.sin(a1) * rOuter] as const;
          verts.push(...i0, ...o0, ...o1, ...i0, ...o1, ...i1);
        }
        gl.uniform4f(this.vfxLoc["color"]!, fx.color[0], fx.color[1], fx.color[2], alpha * 0.85);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vfxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, verts.length / 3);
      } else {
        // Thick outer colored glow ribbon + blazing white-hot inner core ribbon
        const w = fx.width ?? 0.22;
        gl.uniform4f(this.vfxLoc["color"]!, fx.color[0], fx.color[1], fx.color[2], alpha * 0.72);
        drawRibbon(fx.points, w);
        gl.uniform4f(this.vfxLoc["color"]!, 0.98, 0.99, 1.0, alpha * 0.95);
        drawRibbon(fx.points, w * 0.36);
      }
    }

    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string): WebGLShader => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) ?? "Shader compile error");
      }
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p) ?? "Program link error");
    }
    return p;
  }
}
