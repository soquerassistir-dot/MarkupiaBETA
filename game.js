/* Markupia v6.9 - Tool toggle, unequip and inventory UX */
/* ============================================================
   HTMLBLOX ENGINE — game.js
   (FASE 5: sanitização de dados, per-axis scale, GLTF clone
    com SkeletonUtils, cache de textura com inflight dedup,
    recarga de equipamento em remote players, face com fallback)
   ============================================================ */

import * as THREE from 'three';
import './markupia-physics.js';
import {attachMarkupiaEffects,tickMarkupiaEffects,updatePublishedEffect,applyRemoteMarkupiaEffect} from './markupia-effects.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

/* ============================================================
   SUPABASE
   ============================================================ */
import { bridge as sb } from './neon-bridge.js';

/* ============================================================
   CONFIG
   ============================================================ */
const CONFIG = {
  fixedStep: 1 / 60,
  maxSubSteps: 6,
  /* valores do Roblox (studs): Workspace.Gravity = 196.2, WalkSpeed = 16, JumpPower = 50 */
  gravity: 196.2,
  maxFallSpeed: 150,
  walkSpeed: 16,
  jumpPower: 50,
  voidY: -300,
  body: { hx: 0.9, hz: 0.9, height: 5.25, stepHeight: 1.1 },
  move: {
    groundAccel: 220, groundDecel: 280,
    airAccel: 90, airDecel: 16,
    coyote: 0.09, jumpBuffer: 0.12,
    turnRate: 18, shiftLockTurnRate: 40
  },
  camera: {
    fov: 70,
    distance: 12.5, minDistance: 0.5, maxDistance: 128,
    targetHeight: 4.5, sensitivity: 0.0024,
    minPitch: -1.2, maxPitch: 1.4,
    zoomRate: 14, shiftLockOffset: 1.75
  },
  health: {
    max: 100,
    deathThreshold: 10,
    regenDelay: 6,
    regenRate: 4,
    respawnDelay: 3.2,
    restartRespawnDelay: 1.5
  }
};

const NOOB_COLORS = {
  head: 0xf5cd30,
  leftArm: 0xf5cd30, rightArm: 0xf5cd30,
  torso: 0x0d69ac,
  leftLeg: 0x4b974b, rightLeg: 0x4b974b
};

const DEFAULT_AVATAR = {
  head: '#f5cd30', torso: '#0d69ac',
  leftArm: '#f5cd30', rightArm: '#f5cd30',
  leftLeg: '#4b974b', rightLeg: '#4b974b'
};

const ATTACH_SLOTS = ['Head', 'Torso', 'Back', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'];
const FACE_SLOT = 'face';

const DEFAULT_FACE = {
  id: 'default_face',
  name: 'Default Face',
  category: 'face',
  texture_url: null,
  price: 0,
  is_default: true,
  user_id: null,
  author_name: 'HTMLBlox',
  is_published: true,
  is_public: true
};

/* ============================================================
   SANITIZAÇÃO — defesa contra dados corrompidos do banco
   ============================================================ */
function sanitizeNum(v, def = 0, min = -1e5, max = 1e5) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}
function sanitizeScale(v, def = 1, min = 0.01, max = 50) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return def;
  return Math.max(min, Math.min(max, Math.abs(n)));
}
function sanitizeDeg(v, def = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(-3600, Math.min(3600, n));
}
function safeColor(v, def = '#888888') {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v.trim())) return v.trim();
  return def;
}

/* ============================================================
   STORE CACHE — TTL + invalidação manual
   ============================================================ */
const STORE_TTL_MS = 60_000;
let __storeCache = null;
let __storePromise = null;
let __storeCacheTime = 0;
const __storeMap = new Map();

function invalidateStore() {
  __storeCache = null;
  __storePromise = null;
  __storeCacheTime = 0;
  __storeMap.clear();
  console.log('[store] cache invalidado');
  if (typeof window !== 'undefined' && window.__blockyWorld?.network) {
    for (const rp of window.__blockyWorld.network.remotePlayers.values()) {
      rp.applyEquipUpdate(rp.equippedItems);
    }
  }
}
window.__invalidateStore = invalidateStore;

async function loadStoreItems(client, { force = false } = {}) {
  const now = Date.now();
  if (!force && __storeCache && (now - __storeCacheTime) < STORE_TTL_MS) {
    return __storeCache;
  }
  if (__storePromise && !force) return __storePromise;

  __storePromise = (async () => {
    try {
      const { data, error } = await client
        .from('custom_accessories')
        .select('*')
        .eq('is_published', true);
      if (error) throw error;

      const authorIds = [...new Set((data || []).map(i => i.user_id).filter(Boolean))];
      let authorMap = {};
      if (authorIds.length) {
        const { data: profs } = await client
          .from('profiles')
          .select('id,username')
          .in('id', authorIds);
        for (const p of (profs || [])) authorMap[p.id] = p.username;
      }

      __storeCache = (data || []).map(i => ({
        ...i,
        author_name: authorMap[i.user_id] || 'unknown'
      }));
      __storeCacheTime = Date.now();
      __storeMap.clear();
      for (const it of __storeCache) __storeMap.set(it.id, it);
      __storeMap.set('default_face', DEFAULT_FACE);
      console.log('[store] loaded', __storeCache.length, 'items');
      return __storeCache;
    } catch (e) {
      console.warn('[store] load failed:', e);
      __storeCache = __storeCache || [];
      return __storeCache;
    } finally {
      __storePromise = null;
    }
  })();
  return __storePromise;
}

function getStoreItemById(id) {
  if (!id) return null;
  if (id === 'default_face') return DEFAULT_FACE;
  return __storeMap.get(id) || null;
}

function setupStoreRealtime(client) {
  try {
    client
      .channel('store-changes-' + Math.random().toString(36).slice(2, 8))
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'custom_accessories' },
        (payload) => {
          console.log('[store] mudança:', payload.eventType);
          invalidateStore();
        })
      .subscribe();
  } catch (e) {
    console.warn('[store] realtime falhou', e);
  }
}

/* ============================================================
   MIGRATION
   ============================================================ */
function migrateEquipped(raw) {
  const out = {
    Head: [], Torso: [], Back: [],
    LeftArm: [], RightArm: [], LeftLeg: [], RightLeg: [],
    face: 'default_face',
    shirt: null, tshirt: null, pants: null
  };
  if (!raw || typeof raw !== 'object') return out;

  const legacyMap = {
    hat: 'Head', torso_acc: 'Torso', cape: 'Back',
    leftarm_acc: 'LeftArm', rightarm_acc: 'RightArm',
    leftleg_acc: 'LeftLeg', rightleg_acc: 'RightLeg',
    acc: 'Head'
  };

  for (const key of Object.keys(raw)) {
    const val = raw[key];
    if (!val) continue;

    if (key === 'face') {
      out.face = (typeof val === 'string' && val) ? val : 'default_face';
    } else if (['shirt', 'tshirt', 'pants'].includes(key)) {
      out[key] = typeof val === 'string' ? val : null;
    } else if (legacyMap[key]) {
      const target = legacyMap[key];
      if (typeof val === 'string') out[target].push(val);
      else if (Array.isArray(val)) out[target] = out[target].concat(val.filter(x => typeof x === 'string'));
    } else if (ATTACH_SLOTS.includes(key)) {
      if (typeof val === 'string') out[key].push(val);
      else if (Array.isArray(val)) out[key] = out[key].concat(val.filter(x => typeof x === 'string'));
    }
  }

  if (!out.face) out.face = 'default_face';
  for (const slot of ATTACH_SLOTS) out[slot] = [...new Set(out[slot])];
  return out;
}

/* ============================================================
   ATLAS UV REMAP
   ============================================================ */
const CL_ATLAS_LAYOUT = [
  { col: 1, row: 1 },
  { col: 0, row: 1 },
  { col: 0, row: 0 },
  { col: 1, row: 0 },
  { col: 0, row: 2 },
  { col: 1, row: 2 }
];

function applyClothingAtlasUV(geo) {
  const uv = geo.attributes.uv;
  if (!uv) return;
  const cols = 2, rows = 3;
  for (let f = 0; f < 6; f++) {
    const base = f * 4;
    const { col, row } = CL_ATLAS_LAYOUT[f];
    const u0 = col / cols, u1 = (col + 1) / cols;
    const v0 = (2 - row) / rows, v1 = (3 - row) / rows;
    for (let i = 0; i < 4; i++) {
      const origU = uv.getX(base + i);
      const origV = uv.getY(base + i);
      uv.setXY(base + i, origU < 0.5 ? u0 : u1, origV < 0.5 ? v0 : v1);
    }
  }
  uv.needsUpdate = true;
}

function getClothingAtlasForPart(item, partName) {
  if (!item) return null;
  const parts = item.parts;
  if (Array.isArray(parts)) {
    const hit = parts.find(p => (p.part || '').toLowerCase() === partName.toLowerCase());
    if (hit) return hit.atlas_url || hit.texture_url || null;
  } else if (parts && typeof parts === 'object') {
    const v = parts[partName];
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') return v.atlas_url || v.texture_url || null;
  }
  return item.texture_url || null;
}

/* ============================================================
   BUILD SHAPE MESH
   ============================================================ */
function buildShapeMesh(shape, color) {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(safeColor(color)),
    roughness: 0.55, metalness: 0.05
  });
  const g = new THREE.Group();
  switch (shape) {
    case 'box': g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)); break;
    case 'sphere': g.add(new THREE.Mesh(new THREE.SphereGeometry(0.6, 24, 16), mat)); break;
    case 'cylinder': g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 24), mat)); break;
    case 'cone': g.add(new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.1, 20), mat)); break;
    case 'torus': g.add(new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.2, 12, 24), mat)); break;
    case 'hat_top': {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.3, 16), mat);
      b.position.y = 0.75; g.add(b);
      const br = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.1, 16), mat);
      br.position.y = 0.1; g.add(br);
      break;
    }
    case 'cap': {
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.78, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat));
      const bl = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.1, 0.72), mat);
      bl.position.set(0, -0.02, -0.55);
      g.add(bl);
      break;
    }
    case 'crown': {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 0.45, 20), mat);
      base.position.y = 0.22; g.add(base);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const sp = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.55, 8), mat);
        sp.position.set(Math.cos(a) * 0.6, 0.72, Math.sin(a) * 0.6);
        g.add(sp);
      }
      const gem = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0xff2255, emissive: 0x661122, roughness: 0.3 })
      );
      gem.position.set(0, 0.25, 0.72); g.add(gem);
      break;
    }
    case 'glasses': {
      const m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(safeColor(color, '#333333')),
        roughness: 0.3, metalness: 0.4
      });
      const lL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.06), m);
      lL.position.set(-0.35, 0, 0); g.add(lL);
      const rL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.06), m);
      rL.position.set(0.35, 0, 0); g.add(rL);
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.06, 0.06), m));
      break;
    }
    case 'cape': {
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(1.6, 2.4),
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(safeColor(color, '#cc0000')),
          roughness: 0.85, side: THREE.DoubleSide
        })
      );
      plane.position.set(0, 1.2, 0); g.add(plane);
      break;
    }
    default: g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
  }
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

/* ============================================================
   GLTF + TEXTURE CACHES — dedup, retry, skeleton clone
   ============================================================ */
const __gltfCache = new Map();
const __textureCache = new Map();
const __inflightGLTF = new Map();
const __inflightTexture = new Map();

async function loadGLTFCloned(url) {
  if (!url) return null;

  let gltf = __gltfCache.get(url);

  if (!gltf) {
    if (__inflightGLTF.has(url)) {
      gltf = await __inflightGLTF.get(url);
    } else {
      const p = (async () => {
        try {
          const loader = new GLTFLoader();
          const g = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
          __gltfCache.set(url, g);
          return g;
        } catch (e) {
          console.warn('[gltf] load falhou:', url, e);
          return null;
        } finally {
          __inflightGLTF.delete(url);
        }
      })();
      __inflightGLTF.set(url, p);
      gltf = await p;
    }
  }

  if (!gltf) return null;

  try {
    return skeletonClone(gltf.scene);
  } catch (e) {
    console.warn('[gltf] skeleton clone falhou, usando clone simples', e);
    try { return gltf.scene.clone(true); } catch { return null; }
  }
}

function loadTextureCached(url, { retries = 2 } = {}) {
  if (!url) return Promise.resolve(null);
  if (__textureCache.has(url)) return Promise.resolve(__textureCache.get(url));
  if (__inflightTexture.has(url)) return __inflightTexture.get(url);

  const p = new Promise((resolve) => {
    let attempt = 0;
    const tryLoad = () => {
      attempt++;
      const loader = new THREE.TextureLoader();
      loader.setCrossOrigin('anonymous');
      loader.load(
        url,
        (t) => {
          t.colorSpace = THREE.SRGBColorSpace;
          t.minFilter = THREE.LinearFilter;
          t.magFilter = THREE.LinearFilter;
          t.generateMipmaps = false;
          t.anisotropy = 4;
          __textureCache.set(url, t);
          __inflightTexture.delete(url);
          resolve(t);
        },
        undefined,
        () => {
          if (attempt <= retries) {
            setTimeout(tryLoad, 200 * attempt);
          } else {
            console.warn('[game] texture load failed:', url);
            __inflightTexture.delete(url);
            resolve(null);
          }
        }
      );
    };
    tryLoad();
  });
  __inflightTexture.set(url, p);
  return p;
}

/* ============================================================
   FACE TEXTURES — imagens aplicadas em faces individuais das shapes.
   (ids de slot devem ser iguais aos do editor de acessórios)
   ============================================================ */
function faceSlotsFor(shape, g) {
  const c = g.children;
  const T = (mesh, i) => ({ mesh, i });
  const BOX = [['right', 'Right'], ['left', 'Left'], ['top', 'Top'], ['bottom', 'Bottom'], ['front', 'Front'], ['back', 'Back']];
  const box = (m, pre) => BOX.map(([n], i) => ({ id: pre + n, targets: [T(m, i)] }));
  const cyl = (m, pre) => [
    { id: pre + 'side', targets: [T(m, 0)] },
    { id: pre + 'top', targets: [T(m, 1)] },
    { id: pre + 'bottom', targets: [T(m, 2)] }
  ];
  switch (shape) {
    case 'sphere': case 'torus': case 'cape':
      return [{ id: 'surface', targets: [T(c[0], 0)] }];
    case 'cylinder': return cyl(c[0], '');
    case 'cone': return [{ id: 'side', targets: [T(c[0], 0)] }, { id: 'bottom', targets: [T(c[0], 1)] }];
    case 'hat_top': return [...cyl(c[0], 'crown_'), ...cyl(c[1], 'brim_')];
    case 'cap': return [
      { id: 'dome', targets: [T(c[0], 0)] },
      { id: 'visor', targets: [0, 1, 2, 3, 4, 5].map(i => T(c[1], i)) }
    ];
    case 'crown': return [
      ...cyl(c[0], 'band_'),
      { id: 'spikes', targets: c.slice(1, 7).flatMap(m => [T(m, 0), T(m, 1)]) }
    ];
    case 'glasses': return [
      { id: 'lens_front', targets: [T(c[0], 4), T(c[1], 4)] },
      { id: 'lens_back', targets: [T(c[0], 5), T(c[1], 5)] }
    ];
    default: return box(c[0], '');
  }
}

function ensureMultiMaterial(root) {
  root.traverse(o => {
    if (o.isMesh && o.geometry && o.geometry.groups.length > 1 && !Array.isArray(o.material)) {
      const base = o.material;
      o.material = o.geometry.groups.map(() => base.clone());
    }
  });
}

async function applyShapeFaces(shape, g, faces) {
  ensureMultiMaterial(g);
  if (!faces || typeof faces !== 'object') return g;
  let slots;
  try { slots = faceSlotsFor(shape, g); } catch { return g; }
  await Promise.all(slots.map(async (s) => {
    const f = faces[s.id];
    if (!f || typeof f.url !== 'string' || !/^https?:\/\//i.test(f.url)) return;
    const base = await loadTextureCached(f.url);
    if (!base) return;
    const rot = Number(f.rot) || 0;
    for (const t of s.targets) {
      if (!t.mesh) continue;
      const mats = Array.isArray(t.mesh.material) ? t.mesh.material : [t.mesh.material];
      const m = mats[t.i];
      if (!m) continue;
      const tex = base.clone();
      tex.userData.faceClone = true;
      tex.center.set(0.5, 0.5);
      tex.rotation = THREE.MathUtils.degToRad(rot);
      if (f.flip) tex.repeat.x = -1;
      tex.needsUpdate = true;
      m.map = tex;
      m.color.set(0xffffff);
      m.alphaTest = 0.5;
      m.needsUpdate = true;
    }
  }));
  return g;
}

/* ============================================================
   BUILD ACCESSORY GROUP — sanitizado, per-axis
   ============================================================ */
async function buildAccessoryPart(p) {
  if (!p || typeof p !== 'object') return null;
  let partGroup = null;

  /* --- GLTF --- */
  if (p.model_url) {
    try {
      const model = await loadGLTFCloned(p.model_url);
      if (model) {
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);

        if (Number.isFinite(maxDim) && maxDim > 1e-4) {
          model.scale.multiplyScalar(1.5 / maxDim);
        }

        model.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(model);
        const center = box2.getCenter(new THREE.Vector3());
        if (Number.isFinite(center.x) && Number.isFinite(center.y) && Number.isFinite(center.z)) {
          model.position.sub(center);
        }

        if (p.color) {
          const col = safeColor(p.color);
          model.traverse(o => {
            if (o.isMesh && o.material && o.material.color && !o.material.map) {
              if (Array.isArray(o.material)) o.material.forEach(m => m.color?.set(col));
              else o.material.color.set(col);
            }
          });
        }
        model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        partGroup = new THREE.Group();
        partGroup.add(model);
      }
    } catch (e) {
      console.warn('[game] GLTF part falhou, usando shape:', p.model_url, e);
    }
  }

  /* --- SHAPE fallback --- */
  if (!partGroup) {
    const shapeName = p.shape || 'box';
    partGroup = buildShapeMesh(shapeName, p.color);
    await applyShapeFaces(shapeName, partGroup, p.faces);
  }

  /* --- PER-AXIS SCALE COM SANITIZAÇÃO --- */
  const sBase = sanitizeScale(p.scale, 1, 0.01, 50);
  const sx = p.scale_x != null ? sanitizeScale(p.scale_x, sBase, 0.01, 50) : sBase;
  const sy = p.scale_y != null ? sanitizeScale(p.scale_y, sBase, 0.01, 50) : sBase;
  const sz = p.scale_z != null ? sanitizeScale(p.scale_z, sBase, 0.01, 50) : sBase;

  partGroup.position.set(
    sanitizeNum(p.position?.x, 0, -50, 50),
    sanitizeNum(p.position?.y, 0, -50, 50),
    sanitizeNum(p.position?.z, 0, -50, 50)
  );
  partGroup.rotation.set(
    THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.x)),
    THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.y)),
    THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.z))
  );
  partGroup.scale.set(sx, sy, sz);

  return partGroup;
}

async function buildAccessoryGroup(item) {
  const group = new THREE.Group();
  if (!item) return group;
  if (['shirt', 'tshirt', 'pants', 'face'].includes(item.category)) return group;

  let parts = item.parts;
  if (typeof parts === 'string') {
    try { parts = JSON.parse(parts); } catch { parts = null; }
  }
  if (!Array.isArray(parts) || !parts.length) {
    if (item.shape || item.model_url) {
      parts = [{
        shape: item.shape,
        color: item.color,
        model_url: item.model_url,
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: 1
      }];
    } else {
      parts = [];
    }
  }

  const built = await Promise.all(parts.map(p => buildAccessoryPart(p)));
  for (const g of built) if (g) group.add(g);

  return group;
}

/* ============================================================
   UTILS
   ============================================================ */
function cssToHex(c, def) {
  if (typeof c === 'number') return c;
  if (typeof c === 'string' && c[0] === '#') return parseInt(c.slice(1), 16);
  return def;
}

function normalizeAvatarColors(a) {
  if (!a) return {
    head: 0xf5cd30, torso: 0x0d69ac,
    leftArm: 0xf5cd30, rightArm: 0xf5cd30,
    leftLeg: 0x4b974b, rightLeg: 0x4b974b
  };
  if (a.arms && !a.leftArm) {
    return {
      head:     cssToHex(a.head,  0xf5cd30),
      torso:    cssToHex(a.torso, 0x0d69ac),
      leftArm:  cssToHex(a.arms,  0xf5cd30),
      rightArm: cssToHex(a.arms,  0xf5cd30),
      leftLeg:  cssToHex(a.legs,  0x4b974b),
      rightLeg: cssToHex(a.legs,  0x4b974b)
    };
  }
  return {
    head:     cssToHex(a.head,     0xf5cd30),
    torso:    cssToHex(a.torso,    0x0d69ac),
    leftArm:  cssToHex(a.leftArm,  0xf5cd30),
    rightArm: cssToHex(a.rightArm, 0xf5cd30),
    leftLeg:  cssToHex(a.leftLeg,  0x4b974b),
    rightLeg: cssToHex(a.rightLeg, 0x4b974b)
  };
}

function avatarColorsFromProfile(p) {
  return normalizeAvatarColors(p && p.avatar_colors);
}

function damp(cur, tgt, lambda, dt) {
  return THREE.MathUtils.lerp(cur, tgt, 1 - Math.exp(-lambda * dt));
}
function shortAngleDist(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
function hexToCss(hex) { return '#' + hex.toString(16).padStart(6, '0'); }
function nameToColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return 'hsl(' + (Math.abs(h) % 360) + ', 72%, 68%)';
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
}

/* ============================================================
   PHYSICS
   ============================================================ */
const EPS = 1e-3;
const GRID = 16;

class PhysicsWorld {
  constructor() {
    this.boxes = [];
    this.cells = new Map();
    this.big = [];
    this._stamp = 0;
    this._list = [];
  }

  refreshBoxes() {
    this.cells.clear(); this.big.length = 0;
    for (const box of this.boxes) this._insert(box);
  }

  addBox(cx, cy, cz, sx, sy, sz) {
    const box = new THREE.Box3(
      new THREE.Vector3(cx - sx / 2, cy - sy / 2, cz - sz / 2),
      new THREE.Vector3(cx + sx / 2, cy + sy / 2, cz + sz / 2)
    );
    box._stamp = 0;
    this.boxes.push(box);
    this._insert(box);
    return box;
  }

  /* ---------- broadphase: grid uniforme em XZ ---------- */
  _cellKey(ix, iz) { return (ix + 8192) * 16384 + (iz + 8192); }
  _insert(box) {
    const x0 = Math.floor(box.min.x / GRID), x1 = Math.floor(box.max.x / GRID);
    const z0 = Math.floor(box.min.z / GRID), z1 = Math.floor(box.max.z / GRID);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 400) { this.big.push(box); return; }
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = this._cellKey(ix, iz);
        let arr = this.cells.get(k);
        if (!arr) { arr = []; this.cells.set(k, arr); }
        arr.push(box);
      }
    }
  }
  _query(minX, maxX, minZ, maxZ, out) {
    out.length = 0;
    const st = ++this._stamp;
    for (let i = 0; i < this.big.length; i++) { this.big[i]._stamp = st; out.push(this.big[i]); }
    const x0 = Math.floor(minX / GRID), x1 = Math.floor(maxX / GRID);
    const z0 = Math.floor(minZ / GRID), z1 = Math.floor(maxZ / GRID);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const arr = this.cells.get(this._cellKey(ix, iz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const b = arr[i];
          if (b._stamp === st) continue;
          b._stamp = st;
          out.push(b);
        }
      }
    }
    return out;
  }

  // Narrow phase: test player AABB against a MeshPart's rotated footprint.
  _touches(box, x, y, z, hx, hz, h) {
    if (!(y < box.max.y - EPS && y + h > box.min.y + EPS)) return false;
    if (box._obb && window.MarkupiaPhysics) return !!window.MarkupiaPhysics.contact(
      {position:{x,y:y+h/2,z},size:{x:hx*2,y:h,z:hz*2},rotation:{x:0,y:0,z:0}},box._obb);
    const obb = box._meshOBB;
    if (!obb) return x - hx < box.max.x - EPS && x + hx > box.min.x + EPS && z - hz < box.max.z - EPS && z + hz > box.min.z + EPS;
    const dx = x - obb.x, dz = z - obb.z;
    const c = Math.cos(obb.angle), si = Math.sin(obb.angle);
    const lx = dx * c + dz * si, lz = -dx * si + dz * c;
    if (Math.abs(lx) >= obb.hx + Math.abs(c)*hx + Math.abs(si)*hz - EPS) return false;
    if (Math.abs(lz) >= obb.hz + Math.abs(si)*hx + Math.abs(c)*hz - EPS) return false;
    if (Math.abs(dx) >= hx + Math.abs(c)*obb.hx + Math.abs(si)*obb.hz - EPS) return false;
    if (Math.abs(dz) >= hz + Math.abs(si)*obb.hx + Math.abs(c)*obb.hz - EPS) return false;
    return true;
  }

  _overlaps(list, x, y, z, hx, hz, h) {
    for (const box of list) if (this._touches(box, x, y, z, hx, hz, h)) return true;
    return false;
  }

  pushableAhead(body, directionX, directionZ) {
    const engine=window.MarkupiaPhysics;
    const mag=Math.hypot(directionX,directionZ);
    if(!engine || !body || mag<.2)return [];
    const nx=directionX/mag,nz=directionZ/mag,origin=body.pos;
    const probe={position:{x:origin.x+nx*.45,y:origin.y+Math.min(2.3,body.height*.45),z:origin.z+nz*.45},
      size:{x:body.hx*2+.95,y:Math.min(body.height,4.6),z:body.hz*2+.95},
      rotation:{x:0,y:0,z:0}};
    const hits=[];
    for(const b of this.boxes){
      if(!b._markupiaDynamic || b._markupiaOwner?.visible===false)continue;
      const pos=b._obb?.position||b.getCenter(new THREE.Vector3());
      if(Math.abs(pos.x-origin.x)>7 || Math.abs(pos.z-origin.z)>7)continue;
      if((pos.x-origin.x)*nx+(pos.z-origin.z)*nz < -.25)continue;
      const obj=b._obb || {position:{x:pos.x,y:pos.y,z:pos.z},
        size:(()=>{const sz=b.getSize(new THREE.Vector3());return {x:sz.x,y:sz.y,z:sz.z};})(),
        rotation:{x:0,y:0,z:0}};
      if(engine.contact(probe,obj))hits.push(b);
    }
    return hits;
  }

  _verticalObbInterval(box,x,z){
    const shape=box._obb;if(!shape)return null;
    const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(shape.rotation.x||0),
      THREE.MathUtils.degToRad(shape.rotation.y||0),
      THREE.MathUtils.degToRad(shape.rotation.z||0),'XYZ')).invert();
    const origin=new THREE.Vector3(x-shape.position.x,-shape.position.y,z-shape.position.z).applyQuaternion(q);
    const dir=new THREE.Vector3(0,1,0).applyQuaternion(q);
    let lo=-Infinity,hi=Infinity;
    for(const [i,k] of ['x','y','z'].entries()){
      const half=Math.max(.025,Math.abs(shape.size[k])/2);
      if(Math.abs(dir[k])<1e-9){if(Math.abs(origin[k])>half)return null;continue;}
      const t0=(-half-origin[k])/dir[k],t1=(half-origin[k])/dir[k];
      lo=Math.max(lo,Math.min(t0,t1));hi=Math.min(hi,Math.max(t0,t1));
      if(lo>hi)return null;
    }
    return {bottom:lo,top:hi};
  }

  /* ---------- tira o corpo de dentro de caixas (spawn / teleporte) ---------- */
  _depenetrate(body, list) {
    const p = body.pos, hx = body.hx, hz = body.hz, h = body.height;
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b._obb && window.MarkupiaPhysics) {
          const c=window.MarkupiaPhysics.contact({
            position:{x:p.x,y:p.y+h/2,z:p.z},
            size:{x:hx*2,y:h,z:hz*2},rotation:{x:0,y:0,z:0}
          },b._obb);
          if(c && c.depth > EPS){
            const shift=Math.min(c.depth+EPS,.45);
            p.x+=c.normal.x*shift;
            p.y+=c.normal.y*shift;
            p.z+=c.normal.z*shift;
            moved=true;
          }
          continue;
        }
        if (b._meshOBB) continue;
        if (!(p.x - hx < b.max.x - EPS && p.x + hx > b.min.x + EPS &&
              p.y      < b.max.y - EPS && p.y + h  > b.min.y + EPS &&
              p.z - hz < b.max.z - EPS && p.z + hz > b.min.z + EPS)) continue;
        const up = b.max.y - p.y;
        if (up <= 3 && !b._markupiaDynamic) { p.y = b.max.y; moved = true; continue; }
        const pxn = (p.x + hx) - b.min.x, pxp = b.max.x - (p.x - hx);
        const pzn = (p.z + hz) - b.min.z, pzp = b.max.z - (p.z - hz);
        const m = Math.min(pxn, pxp, pzn, pzp);
        if (m === pxn) p.x -= pxn + EPS; else if (m === pxp) p.x += pxp + EPS;
        else if (m === pzn) p.z -= pzn + EPS; else p.z += pzp + EPS;
        moved = true;
      }
      if (!moved) break;
    }
  }

  /* ---------- movimento horizontal varrido (um eixo) + degrau ---------- */
  _moveH(body, axis, d, list, canStep) {
    const p = body.pos;
    const isX = axis === 0;
    const half = isX ? body.hx : body.hz;
    const hOther = isX ? body.hz : body.hx;
    const pa = isX ? p.x : p.z;
    const po = isX ? p.z : p.x;
    const y0 = p.y, y1 = p.y + body.height;
    let allowed = d;
    let blocked = false;
    let rise = 0;
    let blockedByDynamic = false;

    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b._meshOBB || b._obb) {
        if (y1 <= b.min.y + EPS || y0 >= b.max.y - EPS) continue;
        const steps = Math.max(1, Math.ceil(Math.abs(d) / 0.2));
        let hitAt = null;
        const test = t => this._touches(b, isX ? p.x + d*t : p.x, p.y, isX ? p.z : p.z + d*t, body.hx, body.hz, body.height);
        for (let j = 1; j <= steps; j++) {
          const t = j / steps;
          if (test(t)) {
            let lo = (j-1)/steps, hi = t;
            for (let k = 0; k < 12; k++) { const mid = (lo+hi)/2; if (test(mid)) hi = mid; else lo = mid; }
            hitAt = lo; break;
          }
        }
        if (hitAt !== null) {
          const candidate = d * hitAt;
          if (!blocked || Math.abs(candidate) < Math.abs(allowed)) allowed = candidate;
          blocked = true;
          if(b._markupiaDynamic)blockedByDynamic=true;
          rise = Math.max(rise, b.max.y - y0);
        }
        continue;
      }
      const oMin = isX ? b.min.z : b.min.x, oMax = isX ? b.max.z : b.max.x;
      if (po + hOther <= oMin + EPS || po - hOther >= oMax - EPS) continue;
      if (y1 <= b.min.y + EPS || y0 >= b.max.y - EPS) continue;
      const aMin = isX ? b.min.x : b.min.z, aMax = isX ? b.max.x : b.max.z;
      if (d > 0) {
        const gap = aMin - (pa + half);
        if (gap >= -EPS && gap < d) {
          blocked = true;
          if(b._markupiaDynamic)blockedByDynamic=true;
          if (gap < allowed) allowed = gap < 0 ? 0 : gap;
          const r = b.max.y - y0; if (r > rise) rise = r;
        }
      } else {
        const gap = aMax - (pa - half);
        if (gap <= EPS && gap > d) {
          blocked = true;
          if(b._markupiaDynamic)blockedByDynamic=true;
          if (gap > allowed) allowed = gap > 0 ? 0 : gap;
          const r = b.max.y - y0; if (r > rise) rise = r;
        }
      }
    }

    if (!blocked) { if (isX) p.x += d; else p.z += d; return; }

    // Dynamic rigid bodies are pushable, not automatic stairs.
    if (canStep && !blockedByDynamic && rise > EPS && rise <= body.stepHeight + 1e-6) {
      const ny = y0 + rise;
      const tx = isX ? p.x + d : p.x, tz = isX ? p.z : p.z + d;
      if (!this._overlaps(list, p.x, ny, p.z, body.hx, body.hz, body.height) &&
          !this._overlaps(list, tx, ny, tz, body.hx, body.hz, body.height)) {
        p.y = ny;
        body.stepSmooth -= rise;
        if (isX) p.x += d; else p.z += d;
        return;
      }
    }

    if (isX) { p.x += allowed; body.vel.x = 0; } else { p.z += allowed; body.vel.z = 0; }
    body.hitWall = true;
  }

  /* ---------- API principal: desloca o corpo com colisão varrida ---------- */
  move(body, dx, dy, dz) {
    const p = body.pos, hx = body.hx, hz = body.hz, h = body.height;
    const wasGrounded = body.grounded;
    body.hitWall = false;
    body.hitCeiling = false;

    const list = this._list;
    this._query(
      Math.min(p.x, p.x + dx) - hx - 0.25, Math.max(p.x, p.x + dx) + hx + 0.25,
      Math.min(p.z, p.z + dz) - hz - 0.25, Math.max(p.z, p.z + dz) + hz + 0.25, list
    );

    this._depenetrate(body, list);

    if (dx !== 0) this._moveH(body, 0, dx, list, wasGrounded);
    if (dz !== 0) this._moveH(body, 1, dz, list, wasGrounded);

    /* --- vertical --- */
    const x = p.x, z = p.z;
    let landTop = -Infinity, ceilBottom = Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b._obb) {
        // OBB surface intersection, not the top of its inflated world AABB.
        let interval=null;
        for(const [sx,sz] of [[0,0],[hx*.65,0],[-hx*.65,0],[0,hz*.65],[0,-hz*.65]]){
          const hit=this._verticalObbInterval(b,x+sx,z+sz);
          if(hit && (!interval||hit.top>interval.top))interval=hit;
        }
        if(!interval)continue;
        if(interval.top<=p.y+2*EPS && interval.top>landTop)landTop=interval.top;
        if(interval.bottom>=p.y+h-2*EPS && interval.bottom<ceilBottom)ceilBottom=interval.bottom;
        continue;
      }
      if (b._meshOBB) {
        if (!this._touches(b, x, b.min.y - h/2, z, hx, hz, h + (b.max.y-b.min.y) + 2)) continue;
      } else {
        if (x - hx >= b.max.x - EPS || x + hx <= b.min.x + EPS) continue;
        if (z - hz >= b.max.z - EPS || z + hz <= b.min.z + EPS) continue;
      }
      if (b.max.y <= p.y + 2 * EPS) { if (b.max.y > landTop) landTop = b.max.y; }
      if (b.min.y >= p.y + h - 2 * EPS) { if (b.min.y < ceilBottom) ceilBottom = b.min.y; }
    }

    body.grounded = false;
    if (dy > 0) {
      let ny = p.y + dy;
      if (ny + h > ceilBottom) { ny = ceilBottom - h; body.hitCeiling = true; if (body.vel.y > 0) body.vel.y = 0; }
      p.y = ny;
    } else {
      let ny = p.y + dy;
      if (ny <= landTop + 0.0005) {
        p.y = landTop;
        body.grounded = true;
        body.impactVy = body.vel.y;
        if (body.vel.y < 0) body.vel.y = 0;
      } else {
        p.y = ny;
        /* "cola" no chão ao descer escadas / pequenos desníveis (como o Humanoid do Roblox) */
        if (wasGrounded && body.vel.y <= 0 && landTop > -Infinity && p.y - landTop <= body.stepHeight) {
          body.stepSmooth += p.y - landTop;
          p.y = landTop;
          body.grounded = true;
          body.vel.y = 0;
        }
      }
    }
  }

  /* compat */
  moveBody(body, dt) { this.move(body, body.vel.x * dt, body.vel.y * dt, body.vel.z * dt); }

  raycast(origin, dir, maxDist) {
    let closest = maxDist;
    for (let i = 0; i < this.boxes.length; i++) {
      const t = this._rayBox(origin, dir, this.boxes[i], closest);
      if (t !== null && t < closest) closest = t;
    }
    return closest;
  }
  _rayBox(o, d, box, maxT) {
    let tmin = 0, tmax = maxT;
    for (let i = 0; i < 3; i++) {
      const oo = i === 0 ? o.x : i === 1 ? o.y : o.z;
      const dd = i === 0 ? d.x : i === 1 ? d.y : d.z;
      const bmin = i === 0 ? box.min.x : i === 1 ? box.min.y : box.min.z;
      const bmax = i === 0 ? box.max.x : i === 1 ? box.max.y : box.max.z;
      if (Math.abs(dd) < 1e-8) {
        if (oo < bmin || oo > bmax) return null;
        continue;
      }
      const inv = 1 / dd;
      let t1 = (bmin - oo) * inv, t2 = (bmax - oo) * inv;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    return tmin > 0 ? tmin : null;
  }
}

/* ============================================================
   CHARACTER
   ============================================================ */
const SHARED_GEO = (() => {
  const leg = new THREE.BoxGeometry(1, 2, 1);
  applyClothingAtlasUV(leg);
  const arm = new THREE.BoxGeometry(1, 2, 1);
  applyClothingAtlasUV(arm);
  const torso = new THREE.BoxGeometry(2, 2, 1);
  applyClothingAtlasUV(torso);
  const head = new THREE.BoxGeometry(1.25, 1.25, 1.25);
  return { leg, arm, torso, head };
})();

class Character {
  constructor({ name, colors, equippedItems, isLocal = false, subtitle = 'ONLINE', subtitleColor = '#6fe36f' }) {
    this.name = name;
    this.isLocal = isLocal;
    this.colors = Object.assign({}, NOOB_COLORS, colors || {});
    this.equippedItems = equippedItems || null;
    this._equipmentLoaded = false;
    this._equipmentLoading = false;
    this._loadAborted = false;
    this._lastEquipmentSignature = null;

    this.body = {
      pos: new THREE.Vector3(0, 0, 0),
      vel: new THREE.Vector3(0, 0, 0),
      hx: CONFIG.body.hx, hz: CONFIG.body.hz,
      height: CONFIG.body.height, stepHeight: CONFIG.body.stepHeight,
      grounded: false,
      prevPos: new THREE.Vector3(0, 0, 0),
      stepSmooth: 0, hitWall: false, hitCeiling: false, impactVy: 0
    };
    this.renderPos = new THREE.Vector3(0, 0, 0);
    this.alpha = 1;
    this._yOff = 0;
    this._airTime = 0;
    this._animState = 'idle';
    this.turnRate = CONFIG.move.turnRate;
    this.visualYaw = 0;
    this.targetYaw = 0;
    this.walkPhase = 0;
    this.group = new THREE.Group();

    this.maxHealth = CONFIG.health.max;
    this.health = this.maxHealth;
    this.dead = false;
    this.lastDamageTime = -Infinity;
    this.idleTime = Math.random() * 10;

    this._buildBody();
    this._buildNameTag(subtitle, subtitleColor);
  }

  _buildBody() {
    const c = this.colors, g = this.group;

    /* --- Torso: base + overlay --- */
    this.torsoGroup = new THREE.Group();
    this.torsoGroup.position.set(0, 3, 0);

    const torsoBaseMat = new THREE.MeshLambertMaterial({ color: c.torso });
    this.torsoBaseMesh = new THREE.Mesh(SHARED_GEO.torso, torsoBaseMat);
    this.torsoBaseMesh.castShadow = true;
    this.torsoBaseMesh.receiveShadow = true;
    this.torsoGroup.add(this.torsoBaseMesh);

    const torsoOverlayMat = new THREE.MeshLambertMaterial({
      transparent: true,
      color: 0xffffff
    });
    this.torsoMesh = new THREE.Mesh(SHARED_GEO.torso, torsoOverlayMat);
    this.torsoMesh.castShadow = true;
    this.torsoMesh.receiveShadow = true;
    this.torsoMesh.visible = false;
    this.torsoGroup.add(this.torsoMesh);

    g.add(this.torsoGroup);

    /* --- Arm L --- */
    this.armL = new THREE.Group(); this.armL.position.set(-1.5, 4, 0);

    const armLBaseMat = new THREE.MeshLambertMaterial({ color: c.leftArm });
    this._armLBaseMesh = new THREE.Mesh(SHARED_GEO.arm, armLBaseMat);
    this._armLBaseMesh.position.y = -1;
    this._armLBaseMesh.castShadow = true;
    this._armLBaseMesh.receiveShadow = true;
    this.armL.add(this._armLBaseMesh);

    const armLOverlayMat = new THREE.MeshLambertMaterial({
      transparent: true,
      color: 0xffffff
    });
    this._armLMesh = new THREE.Mesh(SHARED_GEO.arm, armLOverlayMat);
    this._armLMesh.position.y = -1;
    this._armLMesh.castShadow = true;
    this._armLMesh.receiveShadow = true;
    this._armLMesh.visible = false;
    this.armL.add(this._armLMesh);

    g.add(this.armL);

    /* --- Arm R --- */
    this.armR = new THREE.Group(); this.armR.position.set(1.5, 4, 0);

    const armRBaseMat = new THREE.MeshLambertMaterial({ color: c.rightArm });
    this._armRBaseMesh = new THREE.Mesh(SHARED_GEO.arm, armRBaseMat);
    this._armRBaseMesh.position.y = -1;
    this._armRBaseMesh.castShadow = true;
    this._armRBaseMesh.receiveShadow = true;
    this.armR.add(this._armRBaseMesh);

    const armROverlayMat = new THREE.MeshLambertMaterial({
      transparent: true,
      color: 0xffffff
    });
    this._armRMesh = new THREE.Mesh(SHARED_GEO.arm, armROverlayMat);
    this._armRMesh.position.y = -1;
    this._armRMesh.castShadow = true;
    this._armRMesh.receiveShadow = true;
    this._armRMesh.visible = false;
    this.armR.add(this._armRMesh);

    g.add(this.armR);

    /* --- Leg L --- */
    this.legL = new THREE.Group(); this.legL.position.set(-0.5, 2, 0);

    const legLBaseMat = new THREE.MeshLambertMaterial({ color: c.leftLeg });
    this._legLBaseMesh = new THREE.Mesh(SHARED_GEO.leg, legLBaseMat);
    this._legLBaseMesh.position.y = -1;
    this._legLBaseMesh.castShadow = true;
    this._legLBaseMesh.receiveShadow = true;
    this.legL.add(this._legLBaseMesh);

    const legLOverlayMat = new THREE.MeshLambertMaterial({
      transparent: true,
      color: 0xffffff
    });
    this._legLMesh = new THREE.Mesh(SHARED_GEO.leg, legLOverlayMat);
    this._legLMesh.position.y = -1;
    this._legLMesh.castShadow = true;
    this._legLMesh.receiveShadow = true;
    this._legLMesh.visible = false;
    this.legL.add(this._legLMesh);

    g.add(this.legL);

    /* --- Leg R --- */
    this.legR = new THREE.Group(); this.legR.position.set(0.5, 2, 0);

    const legRBaseMat = new THREE.MeshLambertMaterial({ color: c.rightLeg });
    this._legRBaseMesh = new THREE.Mesh(SHARED_GEO.leg, legRBaseMat);
    this._legRBaseMesh.position.y = -1;
    this._legRBaseMesh.castShadow = true;
    this._legRBaseMesh.receiveShadow = true;
    this.legR.add(this._legRBaseMesh);

    const legROverlayMat = new THREE.MeshLambertMaterial({
      transparent: true,
      color: 0xffffff
    });
    this._legRMesh = new THREE.Mesh(SHARED_GEO.leg, legROverlayMat);
    this._legRMesh.position.y = -1;
    this._legRMesh.castShadow = true;
    this._legRMesh.receiveShadow = true;
    this._legRMesh.visible = false;
    this.legR.add(this._legRMesh);

    g.add(this.legR);

    /* --- Head --- */
    const headBaseMat = new THREE.MeshLambertMaterial({ color: c.head });
    const headFaceMat = new THREE.MeshLambertMaterial({ map: this._makeFaceTexture() });
    this.headMesh = new THREE.Mesh(SHARED_GEO.head, [
      headBaseMat, headBaseMat, headBaseMat, headBaseMat, headFaceMat, headBaseMat
    ]);
    this.headMesh.position.set(0, 4.625, 0);
    this.headMesh.castShadow = true;
    this.headMesh.receiveShadow = true;
    g.add(this.headMesh);
  }

  _makeFaceTexture() {
    const c = this.colors.head;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = hexToCss(c);
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#1a1a1a';
    ctx.beginPath(); ctx.ellipse(44, 52, 8, 11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(84, 52, 8, 11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(64, 60, 28, 0.14 * Math.PI, 0.86 * Math.PI);
    ctx.stroke();
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  _buildNameTag(subtitle, subtitleColor) {
    const sprite = createNameSprite(this.name, {
      isLocal: this.isLocal,
      subtitle, subtitleColor
    });
    sprite.position.set(0, 6.6, 0);
    this.group.add(sprite);
    this.nameSprite = sprite;
  }

  _getAttachPart(name) {
    switch (name) {
      case 'Head':     return this.headMesh;
      case 'Torso':    return this.torsoGroup;
      case 'Back':     return this.torsoGroup;
      case 'LeftArm':  return this.armL;
      case 'RightArm': return this.armR;
      case 'LeftLeg':  return this.legL;
      case 'RightLeg': return this.legR;
      default:         return this.headMesh;
    }
  }

  _applyClothingTexture(partKey, texture) {
    let overlayMesh = null;
    switch (partKey) {
      case 'torso':    overlayMesh = this.torsoMesh; break;
      case 'leftArm':  overlayMesh = this._armLMesh; break;
      case 'rightArm': overlayMesh = this._armRMesh; break;
      case 'leftLeg':  overlayMesh = this._legLMesh; break;
      case 'rightLeg': overlayMesh = this._legRMesh; break;
    }
    if (!overlayMesh || !texture) return;

    overlayMesh.material.map = texture;
    overlayMesh.material.color.set('#ffffff');
    overlayMesh.material.transparent = true;
    overlayMesh.material.alphaTest = 0.01;
    overlayMesh.material.depthWrite = false;
    overlayMesh.material.polygonOffset = true;
    overlayMesh.material.polygonOffsetFactor = -1;
    overlayMesh.material.polygonOffsetUnits = -1;
    overlayMesh.material.needsUpdate = true;
    overlayMesh.visible = true;
  }

  async _applyFace(textureUrl) {
    if (!this.headMesh || !textureUrl) return;

    const headColorCss = '#' + this.colors.head.toString(16).padStart(6, '0');

    const faceCanvas = await new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 256;
          canvas.height = 256;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = headColorCss;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas);
        } catch (e) {
          console.warn('[game] face composite failed (CORS?)', e);
          resolve(null);
        }
      };
      img.onerror = () => {
        console.warn('[game] face load failed:', textureUrl);
        resolve(null);
      };
      img.src = textureUrl;
    });

    const mats = this.headMesh.material;
    if (!Array.isArray(mats) || mats.length !== 6) return;

    if (faceCanvas) {
      const tex = new THREE.CanvasTexture(faceCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      const newMats = mats.slice();
      newMats[4] = new THREE.MeshLambertMaterial({ map: tex });
      this.headMesh.material = newMats;
      return;
    }

    // fallback: usa textura direta (sem composite)
    const tex = await loadTextureCached(textureUrl);
    if (tex) {
      const newMats = mats.slice();
      newMats[4] = new THREE.MeshLambertMaterial({ map: tex });
      this.headMesh.material = newMats;
    }
  }

  /* ============================================================
     LOAD EQUIPMENT — paralelo, idempotente, recarregável
     ============================================================ */
  async loadEquipment({ force = false } = {}) {
    if (this._equipmentLoading) return;
    if (this._equipmentLoaded && !force) return;

    const signature = (() => {
      try { return JSON.stringify(this.equippedItems || null); }
      catch { return String(Date.now()); }
    })();
    if (!force && this._lastEquipmentSignature === signature) return;

    this._equipmentLoading = true;
    this._loadAborted = false;

    try {
      const equipped = migrateEquipped(this.equippedItems);

      // Limpa antes de recarregar
      this._removeAllAccessories();
      this._resetClothing();
      this._resetFace();

      const tasks = [];

      /* --- FACE --- */
      if (equipped.face && equipped.face !== 'default_face') {
        const faceItem = getStoreItemById(equipped.face);
        if (faceItem?.texture_url) {
          tasks.push(this._applyFace(faceItem.texture_url));
        }
      }

      /* --- CLOTHING --- */
      const shirtItem = equipped.shirt ? getStoreItemById(equipped.shirt) : null;
      const tshirtItem = equipped.tshirt ? getStoreItemById(equipped.tshirt) : null;
      const pantsItem  = equipped.pants  ? getStoreItemById(equipped.pants)  : null;

      if (tshirtItem) {
        tasks.push((async () => {
          const tex = await loadTextureCached(getClothingAtlasForPart(tshirtItem, 'torso'));
          if (!this._loadAborted && tex) this._applyClothingTexture('torso', tex);
        })());
      } else if (shirtItem) {
        tasks.push((async () => {
          const [torsoTex, armLTex, armRTex] = await Promise.all([
            loadTextureCached(getClothingAtlasForPart(shirtItem, 'torso')),
            loadTextureCached(getClothingAtlasForPart(shirtItem, 'leftArm')),
            loadTextureCached(getClothingAtlasForPart(shirtItem, 'rightArm'))
          ]);
          if (this._loadAborted) return;
          if (torsoTex) this._applyClothingTexture('torso', torsoTex);
          if (armLTex) this._applyClothingTexture('leftArm', armLTex);
          if (armRTex) this._applyClothingTexture('rightArm', armRTex);
        })());
      }

      if (pantsItem) {
        tasks.push((async () => {
          const [legLTex, legRTex] = await Promise.all([
            loadTextureCached(getClothingAtlasForPart(pantsItem, 'leftLeg')),
            loadTextureCached(getClothingAtlasForPart(pantsItem, 'rightLeg'))
          ]);
          if (this._loadAborted) return;
          if (legLTex) this._applyClothingTexture('leftLeg', legLTex);
          if (legRTex) this._applyClothingTexture('rightLeg', legRTex);
        })());
      }

      /* --- ACESSÓRIOS 3D --- */
      for (const slot of ATTACH_SLOTS) {
        const raw = equipped[slot];
        const ids = Array.isArray(raw) ? raw : (raw ? [raw] : []);
        for (const itemId of ids) {
          if (!itemId) continue;
          const item = getStoreItemById(itemId);
          if (!item) continue;
          if (['shirt', 'tshirt', 'pants', 'face'].includes(item.category)) continue;

          tasks.push((async () => {
            try {
              const accGroup = await buildAccessoryGroup(item);
              if (this._loadAborted) return;
              if (!accGroup.children.length) return;

              /* GROUP TRANSFORM — per-axis (CORREÇÃO PRINCIPAL) */
              accGroup.position.set(
                sanitizeNum(item.offset_x, 0, -50, 50),
                sanitizeNum(item.offset_y, 0, -50, 50),
                sanitizeNum(item.offset_z, 0, -50, 50)
              );
              accGroup.rotation.set(
                THREE.MathUtils.degToRad(sanitizeDeg(item.rot_x)),
                THREE.MathUtils.degToRad(sanitizeDeg(item.rot_y)),
                THREE.MathUtils.degToRad(sanitizeDeg(item.rot_z))
              );
              const gs = sanitizeScale(item.scale, 1, 0.05, 20);
              const gsx = item.scale_x != null ? sanitizeScale(item.scale_x, gs, 0.05, 20) : gs;
              const gsy = item.scale_y != null ? sanitizeScale(item.scale_y, gs, 0.05, 20) : gs;
              const gsz = item.scale_z != null ? sanitizeScale(item.scale_z, gs, 0.05, 20) : gs;
              accGroup.scale.set(gsx, gsy, gsz);

              accGroup.userData.itemId = itemId;
              accGroup.userData.slot = slot;

              const parent = this._getAttachPart(item.attach_part || slot);
              if (parent) parent.add(accGroup);
            } catch (e) {
              console.warn('[game] accessory load falhou:', itemId, e);
            }
          })());
        }
      }

      await Promise.all(tasks);

      if (!this._loadAborted) {
        this._equipmentLoaded = true;
        this._lastEquipmentSignature = signature;
      }
    } catch (e) {
      console.warn('[game] loadEquipment erro:', e);
    } finally {
      this._equipmentLoading = false;
    }
  }

  _removeAllAccessories() {
    for (const slot of ATTACH_SLOTS) {
      const parent = this._getAttachPart(slot);
      if (!parent) continue;
      for (let i = parent.children.length - 1; i >= 0; i--) {
        const c = parent.children[i];
        if (c.userData && c.userData.itemId) {
          parent.remove(c);
          c.traverse(o => {
            if (o.isMesh) {
              if (o.geometry) o.geometry.dispose();
              if (o.material) {
                const disposeMat = (m) => {
                  if (m.map && m.map.userData && m.map.userData.faceClone) m.map.dispose();
                  m.dispose?.();
                };
                if (Array.isArray(o.material)) o.material.forEach(disposeMat);
                else disposeMat(o.material);
              }
            }
          });
        }
      }
    }
  }

  _resetClothing() {
    const map = {
      torso:    this.torsoMesh,
      leftArm:  this._armLMesh,
      rightArm: this._armRMesh,
      leftLeg:  this._legLMesh,
      rightLeg: this._legRMesh
    };
    for (const k in map) {
      const m = map[k];
      if (!m) continue;
      m.material.map = null;
      m.material.color.set('#ffffff');
      m.material.needsUpdate = true;
      m.visible = false;
    }
  }

  _resetFace() {
    if (!this.headMesh) return;
    const mats = this.headMesh.material;
    if (!Array.isArray(mats) || mats.length !== 6) return;
    const fresh = mats.slice();
    fresh[4] = new THREE.MeshLambertMaterial({ map: this._makeFaceTexture() });
    this.headMesh.material = fresh;
  }

  dispose() {
    this._loadAborted = true;
    this._removeAllAccessories();
  }

  setPosition(x, y, z) {
    this.body.pos.set(x, y, z);
    this.body.prevPos.set(x, y, z);
    this.body.vel.set(0, 0, 0);
    this.body.stepSmooth = 0;
    this._yOff = 0;
    this._airTime = 0;
    this.renderPos.set(x, y, z);
    this.group.position.copy(this.body.pos);
  }
  setYaw(y) { this.visualYaw = y; this.targetYaw = y; this.group.rotation.y = y; }
  setVisible(v) { this.group.visible = v; }

  takeDamage(amount) {
    if (this.dead) return false;
    const amt = Number(amount) || 0;
    if (amt <= 0) return false;
    this.health = Math.max(0, this.health - amt);
    this.lastDamageTime = performance.now() / 1000;
    if (this.health <= CONFIG.health.deathThreshold) {
      this.health = 0;
      return true;
    }
    return false;
  }
  heal(amount) {
    if (this.dead) return;
    const amt = Number(amount) || 0;
    if (amt <= 0) return;
    this.health = Math.min(this.maxHealth, this.health + amt);
  }
  resetHealth() {
    this.health = this.maxHealth;
    this.dead = false;
    this.lastDamageTime = -Infinity;
  }

  updateVisual(dt, horizontalSpeed) {
    const body = this.body;

    /* posição de render: o jogador local é interpolado entre os passos fixos da física */
    if (this.isLocal) this.renderPos.lerpVectors(body.prevPos, body.pos, this.alpha);
    else this.renderPos.copy(body.pos);
    if (body.stepSmooth) { this._yOff += body.stepSmooth; body.stepSmooth = 0; }
    this._yOff = damp(this._yOff, 0, 16, dt);
    this.group.position.set(this.renderPos.x, this.renderPos.y + this._yOff, this.renderPos.z);

    /* giro do corpo */
    const diff = shortAngleDist(this.visualYaw, this.targetYaw);
    this.visualYaw += diff * (1 - Math.exp(-this.turnRate * dt));
    this.group.rotation.y = this.visualYaw;

    /* ---------- animação estilo R6 ---------- */
    const vy = body.vel.y;
    if (body.grounded) this._airTime = 0; else this._airTime += dt;
    const airborne = this._airTime > 0.07;          // evita piscar em escadas
    const walking = !airborne && horizontalSpeed > 0.6;

    let aLx = 0, aRx = 0, aLz = 0, aRz = 0, lLx = 0, lRx = 0, rate = 12;

    if (airborne) {
      this._animState = 'air';
      this.walkPhase = 0;
      this.idleTime += dt;
      if (vy > 2) {                                  // subindo: braços para cima
        aLx = -0.35; aRx = -0.35; aLz = -2.45; aRz = 2.45;
        lLx = 0.22; lRx = -0.12;
      } else if (vy < -2) {                          // caindo: braços abertos, pernas afastadas
        const flail = Math.sin(this.idleTime * 13) * 0.1;
        aLx = -0.2 + flail; aRx = -0.2 - flail; aLz = -2.7; aRz = 2.7;
        lLx = 0.3; lRx = -0.4;
      } else {                                       // topo do pulo
        aLx = -0.3; aRx = -0.3; aLz = -2.6; aRz = 2.6;
        lLx = 0.25; lRx = -0.25;
      }
      rate = 15;
    } else if (walking) {
      if (this._animState !== 'walk') this.walkPhase = 0;
      this._animState = 'walk';
      /* cadência proporcional à velocidade real: o pé não escorrega */
      this.walkPhase += dt * horizontalSpeed * 0.95;
      const amp = Math.min(1.15, Math.max(0.4, horizontalSpeed / CONFIG.walkSpeed));
      const sn = Math.sin(this.walkPhase);
      lLx = sn * 0.95 * amp;  lRx = -lLx;
      aLx = -sn * 0.8 * amp;  aRx = -aLx;
      aLz = -0.04; aRz = 0.04;
      rate = 26;
    } else {
      this._animState = 'idle';
      this.walkPhase = 0;
      this.idleTime += dt;
      const b = Math.sin(this.idleTime * 1.6) * 0.016;
      aLx = b; aRx = b;
      aLz = -0.045 - b; aRz = 0.045 + b;
      rate = 14;
    }

    this.armL.rotation.x = damp(this.armL.rotation.x, aLx, rate, dt);
    if (this.isLocal && this._markupiaToolEquipped) {
      aRx = -Math.PI / 2;
      aRz = 0.04;
      rate = 18;
    }
    this.armR.rotation.x = damp(this.armR.rotation.x, aRx, rate, dt);
    const toolPose = this.isLocal && this._markupiaToolEquipped;
    this.armR.position.x = damp(this.armR.position.x, 1.5, 18, dt);
    this.armR.position.y = damp(this.armR.position.y, toolPose ? 3.47 : 4, 18, dt);
    this.armR.position.z = damp(this.armR.position.z, toolPose ? -0.51 : 0, 18, dt);
    this.armR.rotation.y = damp(this.armR.rotation.y, 0, 18, dt);
    this.armL.rotation.z = damp(this.armL.rotation.z, aLz, rate, dt);
    this.armR.rotation.z = damp(this.armR.rotation.z, aRz, rate, dt);
    this.legL.rotation.x = damp(this.legL.rotation.x, lLx, rate, dt);
    this.legR.rotation.x = damp(this.legR.rotation.x, lRx, rate, dt);
  }
}

/* ============================================================
   RAGDOLL
   ============================================================ */
class Ragdoll {
  constructor(character, scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.parts = [];
    this.life = 0;

    character.group.updateMatrixWorld(true);

    const entries = [];
    if (character.torsoBaseMesh) entries.push({ mesh: character.torsoBaseMesh, sy: 2 });
    if (character.headMesh)  entries.push({ mesh: character.headMesh,  sy: 1.25 });
    if (character.legL?.children[0]) entries.push({ mesh: character.legL.children[0], sy: 2 });
    if (character.legR?.children[0]) entries.push({ mesh: character.legR.children[0], sy: 2 });
    if (character.armL?.children[0]) entries.push({ mesh: character.armL.children[0], sy: 2 });
    if (character.armR?.children[0]) entries.push({ mesh: character.armR.children[0], sy: 2 });

    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    const ws = new THREE.Vector3();

    for (const e of entries) {
      e.mesh.matrixWorld.decompose(wp, wq, ws);

      const clone = e.mesh.clone();
      clone.position.copy(wp);
      clone.quaternion.copy(wq);
      clone.scale.copy(ws);
      clone.castShadow = true;
      clone.receiveShadow = true;
      scene.add(clone);

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 16,
        16 + Math.random() * 18,
        (Math.random() - 0.5) * 16
      );
      const ang = new THREE.Vector3(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 18
      );

      this.parts.push({
        mesh: clone,
        vel, ang,
        halfY: e.sy / 2,
        resting: false
      });
    }
  }

  _groundY(x, z, fromY) {
    if (!this.physics) return -Infinity;
    const dist = this.physics.raycast(
      new THREE.Vector3(x, fromY, z),
      new THREE.Vector3(0, -1, 0),
      200
    );
    if (dist >= 199.9) return -Infinity;
    return fromY - dist;
  }

  update(dt) {
    this.life += dt;
    for (const p of this.parts) {
      if (p.resting) continue;

      p.vel.y -= CONFIG.gravity * dt;
      if (p.vel.y < -CONFIG.maxFallSpeed) p.vel.y = -CONFIG.maxFallSpeed;

      p.mesh.position.x += p.vel.x * dt;
      p.mesh.position.z += p.vel.z * dt;
      p.mesh.position.y += p.vel.y * dt;

      const gy = this._groundY(p.mesh.position.x, p.mesh.position.z, p.mesh.position.y);
      if (gy > -1e6) {
        const bottom = p.mesh.position.y - p.halfY;
        if (bottom <= gy) {
          p.mesh.position.y = gy + p.halfY;
          if (p.vel.y < -6) {
            p.vel.y = -p.vel.y * 0.22;
            p.vel.x *= 0.65;
            p.vel.z *= 0.65;
            p.ang.multiplyScalar(0.6);
          } else {
            p.vel.y = 0;
            p.vel.x *= 0.8;
            p.vel.z *= 0.8;
            p.ang.multiplyScalar(0.65);
            if (Math.abs(p.vel.x) < 0.15 && Math.abs(p.vel.z) < 0.15 && p.ang.length() < 0.4) {
              p.vel.set(0, 0, 0);
              p.ang.set(0, 0, 0);
              p.resting = true;
            }
          }
        }
      }

      p.mesh.rotation.x += p.ang.x * dt;
      p.mesh.rotation.y += p.ang.y * dt;
      p.mesh.rotation.z += p.ang.z * dt;
    }
  }

  dispose() {
    for (const p of this.parts) {
      this.scene.remove(p.mesh);
    }
    this.parts = [];
  }
}

/* ============================================================
   NAME SPRITE
   ============================================================ */
function createNameSprite(name, opts) {
  const W = 512, H = 160;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const padX = 26, padY = 18;
  const bx = padX, by = padY, bw = W - padX * 2, bh = H - padY * 2;
  roundRectPath(ctx, bx, by, bw, bh, 20);
  ctx.fillStyle = opts.isLocal ? 'rgba(10, 32, 58, 0.72)' : 'rgba(0, 0, 0, 0.55)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = opts.isLocal ? 'rgba(255, 214, 74, 0.95)' : 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 52px Verdana, Geneva, Arial, sans-serif';
  ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.strokeText(name, W / 2, 62);
  ctx.fillStyle = opts.isLocal ? '#ffe97a' : '#ffffff';
  ctx.fillText(name, W / 2, 62);
  if (opts.subtitle) {
    ctx.font = 'bold 30px Verdana, Geneva, Arial, sans-serif';
    ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.strokeText(opts.subtitle, W / 2, 118);
    ctx.fillStyle = opts.subtitleColor || '#6fe36f';
    ctx.fillText(opts.subtitle, W / 2, 118);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(4.2, 1.31, 1);
  return sprite;
}

/* ============================================================
   STUD TEXTURE
   ============================================================ */
const __texLoader = new THREE.TextureLoader();
let __studBase = null;
let __studLoaded = false;
let __studReadyResolve = null;
const __studReadyPromise = new Promise((resolve) => { __studReadyResolve = resolve; });

function __makeProceduralStudTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 64, 64);

  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath(); ctx.arc(32, 33, 12, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath(); ctx.arc(32, 31, 12, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath(); ctx.arc(32, 30, 10, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  ctx.beginPath(); ctx.arc(32, 32, 8, 0, Math.PI * 2); ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  console.log('[game] procedural stud texture created');
  return tex;
}

(function preloadStud() {
  const candidates = ['/stud.png', '/images/stud.png'];
  let idx = 0;

  function finish(tex) {
    __studBase = tex;
    __studLoaded = true;
    if (__studReadyResolve) __studReadyResolve();
  }

  function useFallback() {
    console.warn('[game] stud.png not found — using procedural fallback');
    finish(__makeProceduralStudTexture());
  }

  function tryNext() {
    if (idx >= candidates.length) return useFallback();
    const url = candidates[idx++];
    console.log('[game] → trying texture:', url);
    __texLoader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
        tex.anisotropy = 8;
        console.log('[game] ✅ stud loaded from:', url);
        finish(tex);
      },
      undefined,
      () => {
        console.warn('[game] ✗ failed:', url);
        tryNext();
      }
    );
  }

  tryNext();
})();

function getStudTexture(repeatX, repeatY) {
  if (!__studBase) return null;
  const tex = __studBase.clone();
  tex.needsUpdate = true;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(Math.max(1, repeatX), Math.max(1, repeatY));
  return tex;
}

/* ============================================================
   GEOMETRY HELPERS
   ============================================================ */
function makeGeometryForPart(p) {
  const kind = p.kind || 'Part';
  const sx = p.sx, sy = p.sy, sz = p.sz;

  if (kind === 'Sphere') {
    return new THREE.SphereGeometry(Math.min(sx, sy, sz) / 2, 24, 16);
  }

  if (kind === 'Cylinder') {
    return new THREE.CylinderGeometry(sx / 2, sx / 2, sy, 24);
  }

  if (kind === 'Wedge') {
    const w = sx / 2, h = sy / 2, d = sz / 2;
    const g = new THREE.BufferGeometry();
    const v = new Float32Array([
      -w,-h, d,  w,-h, d, -w, h, d,
      -w,-h, d,  w,-h, d,  w,-h,-d,
      -w,-h, d,  w,-h,-d, -w,-h,-d,
      -w,-h, d, -w, h, d, -w,-h,-d,
      -w,-h,-d,  w,-h,-d, -w, h, d,
       w,-h,-d,  w,-h, d, -w, h, d,
       w,-h, d,  w,-h,-d, -w, h, d,
      -w, h, d,  w,-h, d,  w,-h,-d
    ]);
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.computeVertexNormals();
    return g;
  }

  if (kind === 'CornerWedge') {
    const w = sx / 2, h = sy / 2, d = sz / 2;
    const g = new THREE.BufferGeometry();
    const v = new Float32Array([
      -w,-h, d,  w,-h, d, -w,-h,-d,
      -w,-h, d,  w,-h, d, -w, h, d,
      -w,-h, d, -w, h, d, -w,-h,-d,
       w,-h, d, -w, h, d,  w,-h,-d,
       w,-h, d,  w,-h,-d, -w,-h,-d,
      -w, h, d,  w,-h, d,  w,-h,-d
    ]);
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.computeVertexNormals();
    return g;
  }

  return new THREE.BoxGeometry(sx, sy, sz);
}

function buildMaterialsForPart(p, colorNum, transparency) {
  const kind = p.kind || 'Part';
  const sx = p.sx, sy = p.sy, sz = p.sz;

  const sideMat = new THREE.MeshLambertMaterial({ color: colorNum });
  const topTex = getStudTexture(sx, sz);
  const topMat = topTex
    ? new THREE.MeshLambertMaterial({ color: colorNum, map: topTex })
    : new THREE.MeshLambertMaterial({ color: colorNum });

  if (transparency && transparency > 0) {
    sideMat.transparent = true; sideMat.opacity = 1 - transparency;
    topMat.transparent = true;  topMat.opacity = 1 - transparency;
  }

  if (kind === 'Sphere') return sideMat;
  if (kind === 'Cylinder') return [sideMat, topMat, sideMat];
  if (kind === 'Wedge' || kind === 'CornerWedge') return sideMat;
  return [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
}

function computeRotatedAABB(sx, sy, sz, rx, ry, rz) {
  const rxr = THREE.MathUtils.degToRad(rx || 0);
  const ryr = THREE.MathUtils.degToRad(ry || 0);
  const rzr = THREE.MathUtils.degToRad(rz || 0);
  const euler = new THREE.Euler(rxr, ryr, rzr, 'XYZ');
  const quat = new THREE.Quaternion().setFromEuler(euler);

  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const corners = [
    new THREE.Vector3(-hx, -hy, -hz),
    new THREE.Vector3( hx, -hy, -hz),
    new THREE.Vector3(-hx,  hy, -hz),
    new THREE.Vector3( hx,  hy, -hz),
    new THREE.Vector3(-hx, -hy,  hz),
    new THREE.Vector3( hx, -hy,  hz),
    new THREE.Vector3(-hx,  hy,  hz),
    new THREE.Vector3( hx,  hy,  hz)
  ];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const c of corners) {
    c.applyQuaternion(quat);
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.z < minZ) minZ = c.z;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
    if (c.z > maxZ) maxZ = c.z;
  }

  return {
    sx: maxX - minX,
    sy: maxY - minY,
    sz: maxZ - minZ
  };
}

/* Shared master volume for every Three.js sound in this game. */
const MARKUPIA_MASTER_VOLUME_KEY = 'markupia.masterVolume';
const markupiaAudioListeners = new Set();
function markupiaGetMasterVolume() {
  try {
    const stored = localStorage.getItem(MARKUPIA_MASTER_VOLUME_KEY);
    if (stored !== null) {
      const value = Number(stored);
      if (Number.isFinite(value)) return Math.max(0, Math.min(1, value));
    }
  } catch (_) {}
  return 0.8;
}
function markupiaSetMasterVolume(value) {
  const level = Math.max(0, Math.min(1, Number(value) || 0));
  try { localStorage.setItem(MARKUPIA_MASTER_VOLUME_KEY, String(level)); } catch (_) {}
  for (const listener of markupiaAudioListeners) {
    try { listener.setMasterVolume(level); } catch (_) {}
  }
}

/* ============================================================
   GENERATORS
   ============================================================ */
const GENERATORS = {
  empty(scene, physics) {
    const bpTex = getStudTexture(128, 128);
    const bpSide = new THREE.MeshLambertMaterial({ color: 0xcfcfcf });
    const bpTop = bpTex
      ? new THREE.MeshLambertMaterial({ color: 0xcfcfcf, map: bpTex })
      : new THREE.MeshLambertMaterial({ color: 0xcfcfcf });
    const bpMats = [bpSide, bpSide, bpTop, bpSide, bpSide, bpSide];
    const ground = new THREE.Mesh(new THREE.BoxGeometry(128, 2, 128), bpMats);
    ground.position.set(0, -1, 0);
    ground.receiveShadow = true;
    scene.add(ground);
    physics.addBox(0, -1, 0, 128, 2, 128);
  },

  blocky_world(scene, physics, data) {
    data = data || {};
    const worldMat = {};
    const getMat = (color) => {
      if (!worldMat[color]) worldMat[color] = new THREE.MeshLambertMaterial({ color });
      return worldMat[color];
    };
    function box(x, y, z, sx, sy, sz, color, opts = {}) {
      const geo = new THREE.BoxGeometry(sx, sy, sz);
      const mesh = new THREE.Mesh(geo, opts.material || getMat(color));
      mesh.position.set(x, y, z);
      mesh.castShadow = opts.castShadow !== false;
      mesh.receiveShadow = opts.receiveShadow !== false;
      scene.add(mesh);
      if (opts.collide !== false) physics.addBox(x, y, z, sx, sy, sz);
      return mesh;
    }
    const bpTex = getStudTexture(120, 120);
    const bpSide = new THREE.MeshLambertMaterial({ color: 0x6ab04c });
    const bpTop = bpTex
      ? new THREE.MeshLambertMaterial({ color: 0x6ab04c, map: bpTex })
      : new THREE.MeshLambertMaterial({ color: 0x6ab04c });
    const bpMats = [bpSide, bpSide, bpTop, bpSide, bpSide, bpSide];
    const bp = new THREE.Mesh(new THREE.BoxGeometry(120, 2, 120), bpMats);
    bp.position.set(0, -1, 0);
    bp.receiveShadow = true;
    scene.add(bp);
    physics.addBox(0, -1, 0, 120, 2, 120);

    const roadMat = new THREE.MeshLambertMaterial({ color: 0x54545e });
    const road = new THREE.Mesh(new THREE.PlaneGeometry(120, 12), roadMat);
    road.rotation.x = -Math.PI / 2; road.position.set(0, 0.03, 0); road.receiveShadow = true;
    scene.add(road);
    const lineMat = new THREE.MeshLambertMaterial({ color: 0xe9e9e9 });
    for (let x = -56; x <= 56; x += 9) {
      const line = new THREE.Mesh(new THREE.PlaneGeometry(4, 0.55), lineMat);
      line.rotation.x = -Math.PI / 2; line.position.set(x, 0.06, 0); scene.add(line);
    }
    box(0, 0.15, 7.5, 120, 0.3, 3, 0xbdbdbd, { castShadow: false });
    box(0, 0.15, -7.5, 120, 0.3, 3, 0xbdbdbd, { castShadow: false });

    function buildHouse(cx, cz, w, d, wallColor, roofColor, facing) {
      const wallT = 0.6, wallH = 10, doorW = 4, doorH = 7;
      const front = cz + facing * (d / 2 - wallT / 2);
      const back  = cz - facing * (d / 2 - wallT / 2);
      box(cx, wallH / 2, back, w, wallH, wallT, wallColor);
      box(cx - w / 2 + wallT / 2, wallH / 2, cz, wallT, wallH, d, wallColor);
      box(cx + w / 2 - wallT / 2, wallH / 2, cz, wallT, wallH, d, wallColor);
      const sideW = (w - doorW) / 2;
      box(cx - (doorW / 2 + sideW / 2), wallH / 2, front, sideW, wallH, wallT, wallColor);
      box(cx + (doorW / 2 + sideW / 2), wallH / 2, front, sideW, wallH, wallT, wallColor);
      const lintelH = wallH - doorH;
      box(cx, doorH + lintelH / 2, front, doorW, lintelH, wallT, wallColor);
      box(cx, 0.1, cz, w - 0.4, 0.2, d - 0.4, 0x8a6a4a, { castShadow: false });
      box(cx, wallH + 0.4, cz, w + 1.4, 0.8, d + 1.4, roofColor);
      box(cx + w * 0.28, wallH + 2.4, cz - d * 0.24, 1.6, 3.4, 1.6, 0x8d8d8d);
      const winMat = new THREE.MeshLambertMaterial({ color: 0x9fdcf5 });
      const winGeo = new THREE.BoxGeometry(0.16, 2.4, 2.4);
      [-1, 1].forEach((side) => {
        const wx = cx + side * (w / 2 - wallT / 2);
        const win = new THREE.Mesh(winGeo, winMat);
        win.position.set(wx, 5.4, cz);
        win.castShadow = false;
        scene.add(win);
      });
    }
    buildHouse(-32, -22, 18, 14, 0xd9c6a5, 0xa63b2f, 1);
    buildHouse( 32, -22, 16, 14, 0xe0d3b8, 0x7a4a2b, 1);
    buildHouse(-32,  22, 18, 14, 0xc9b8a8, 0x8a3b3b, -1);
    buildHouse( 32,  22, 16, 14, 0xd9c6a5, 0xa63b2f, -1);
    buildHouse(  0, -40, 22, 16, 0xe0d3b8, 0x7a4a2b, 1);

    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x7a5230 });
    const leafMats = [
      new THREE.MeshLambertMaterial({ color: 0x3f8f3f }),
      new THREE.MeshLambertMaterial({ color: 0x4aa04a }),
      new THREE.MeshLambertMaterial({ color: 0x357a35 })
    ];
    function buildTree(x, z, scale = 1) {
      const trunkH = 6 * scale, trunkR = 0.7 * scale;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(trunkR * 0.85, trunkR, trunkH, 8), trunkMat);
      trunk.position.set(x, trunkH / 2, z);
      trunk.castShadow = true; trunk.receiveShadow = true;
      scene.add(trunk);
      physics.addBox(x, trunkH / 2, z, trunkR * 1.7, trunkH, trunkR * 1.7);
      const leafMat = leafMats[Math.floor(Math.random() * leafMats.length)];
      const r1 = 2.9 * scale, r2 = 2.1 * scale, r3 = 1.3 * scale;
      const c1 = new THREE.Mesh(new THREE.IcosahedronGeometry(r1, 0), leafMat);
      c1.position.set(x, trunkH + r1 * 0.55, z); c1.castShadow = true; c1.receiveShadow = true;
      scene.add(c1);
      const c2 = new THREE.Mesh(new THREE.IcosahedronGeometry(r2, 0), leafMat);
      c2.position.set(x + r1 * 0.5, trunkH + r1 * 1.1, z - r1 * 0.35); c2.castShadow = true;
      scene.add(c2);
      const c3 = new THREE.Mesh(new THREE.IcosahedronGeometry(r3, 0), leafMat);
      c3.position.set(x - r1 * 0.45, trunkH + r1 * 1.25, z + r1 * 0.4); c3.castShadow = true;
      scene.add(c3);
    }
    [
      [-52, -25], [52, -25], [-52, 25], [52, 25],
      [-16, -14], [16, -20], [-16, 14], [16, 14],
      [0, 32], [-26, 42], [26, 42], [0, -54],
      [-46, 14], [46, -14]
    ].forEach(([x, z], i) => buildTree(x, z, 0.9 + (i % 3) * 0.12));

    const platColor = 0x9b7653;
    [
      [10, 2.0, -10, 6, 1, 6], [16, 4.5, -10, 6, 1, 6], [22, 7.0, -10, 6, 1, 6],
      [28, 9.5, -10, 6, 1, 6], [34, 12.0, -10, 8, 1, 8]
    ].forEach(([x, y, z, sx, sy, sz]) => box(x, y, z, sx, sy, sz, platColor));

    const goldMat = new THREE.MeshLambertMaterial({ color: 0xffd700, emissive: 0x554400 });
    box(34, 13.9, -10, 2.2, 2.2, 2.2, 0xffd700, { material: goldMat });

    const crateColor = 0xb98a4b;
    box(6, 1, 14, 2, 2, 2, crateColor);
    box(6, 3, 14, 2, 2, 2, crateColor);
    box(8, 1, 14, 2, 2, 2, crateColor);
    box(7, 1, 16, 2, 2, 2, crateColor);
    box(-9, 1, 16, 2, 2, 2, crateColor);
    box(-9, 3, 16, 2, 2, 2, crateColor);
    box(-11, 1, 16, 2, 2, 2, crateColor);

    function buildBench(x, z) {
      box(x, 1.4, z, 4.4, 0.4, 1.4, 0x8b5a2b);
      box(x - 1.7, 0.7, z, 0.4, 1.4, 1.2, 0x5a3d1e);
      box(x + 1.7, 0.7, z, 0.4, 1.4, 1.2, 0x5a3d1e);
      box(x, 2.6, z - 0.6, 4.4, 1.6, 0.25, 0x8b5a2b);
    }
    buildBench(-30, 10); buildBench(30, 10); buildBench(-30, -10); buildBench(30, -10);

    const poleMat = new THREE.MeshLambertMaterial({ color: 0x6b6b6b });
    const lampMat = new THREE.MeshLambertMaterial({ color: 0xfff2b0, emissive: 0x554400 });
    function buildLamp(x, z) {
      const poleH = 12;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, poleH, 8), poleMat);
      pole.position.set(x, poleH / 2, z); pole.castShadow = true; pole.receiveShadow = true;
      scene.add(pole);
      physics.addBox(x, poleH / 2, z, 0.9, poleH, 0.9);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 1.8), lampMat);
      lamp.position.set(x, poleH + 0.5, z); lamp.castShadow = true;
      scene.add(lamp);
    }
    [-40, -20, 0, 20, 40].forEach((x) => { buildLamp(x, 10.5); buildLamp(x, -10.5); });

    box(-50, 3, -20, 1.2, 6, 16, 0xcfcfcf);
    box(50, 3, 20, 1.2, 6, 16, 0xcfcfcf);
    box(0, 3, 46, 22, 6, 1.2, 0xcfcfcf);
    box(-45, 1, -45, 14, 2, 14, 0x5fa344, { castShadow: false });
    box(45, 1.5, 45, 16, 3, 16, 0x5fa344, { castShadow: false });
    box(-45, 3, -45, 6, 2, 6, 0x4f8f38);

    const boundColor = 0x7f8c8d;
    box(0, 8, -60, 122, 16, 2, boundColor);
    box(0, 8, 60, 122, 16, 2, boundColor);
    box(-60, 8, 0, 2, 16, 122, boundColor);
    box(60, 8, 0, 2, 16, 122, boundColor);
  },

  custom_build(scene, physics, data) {
    const parts0 = (data && data.parts) || [];
    // A saved Studio world owns its floor geometry. Never inject a second
    // baseplate into an authored map, even if its baseplate was renamed,
    // resized or saved without the legacy isBaseplate marker.
    const hasAuthoredWorld = Array.isArray(parts0) && parts0.length > 0;
    const skipBP = (data && data.noBaseplate === true) || hasAuthoredWorld;
    if (!skipBP) {
      const BP = 256;
      const bpTex = getStudTexture(BP, BP);
      const bpSide = new THREE.MeshLambertMaterial({ color: 0xcfcfcf });
      const bpTop = bpTex
        ? new THREE.MeshLambertMaterial({ color: 0xcfcfcf, map: bpTex })
        : new THREE.MeshLambertMaterial({ color: 0xcfcfcf });
      const bpMats = [bpSide, bpSide, bpTop, bpSide, bpSide, bpSide];
      const baseplate = new THREE.Mesh(new THREE.BoxGeometry(BP, 2, BP), bpMats);
      baseplate.position.set(0, -1, 0);
      baseplate.receiveShadow = true;
      baseplate.castShadow = false;
      scene.add(baseplate);
      physics.addBox(0, -1, 0, BP, 2, BP);
    }

    const parts = (data && data.parts) || [];
    for (const p of parts) {
      const colorNum = typeof p.color === 'number'
        ? p.color
        : parseInt(String(p.color).replace('#', ''), 16);

      const geo = makeGeometryForPart(p);
      const mats = buildMaterialsForPart(p, colorNum, p.transparency || 0);

      const mesh = new THREE.Mesh(geo, mats);
      mesh.position.set(p.x, p.y, p.z);
      if (p.rx) mesh.rotation.x = THREE.MathUtils.degToRad(p.rx);
      if (p.ry) mesh.rotation.y = THREE.MathUtils.degToRad(p.ry);
      if (p.rz) mesh.rotation.z = THREE.MathUtils.degToRad(p.rz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      mesh.userData.partId = p.id;
      mesh.userData.scriptName = String(p.name || p.Name || 'Part');
      mesh.userData.partKind = String(p.type || p.className || 'Part');
      mesh.userData.__worldPart = true;
      if (!scene.userData.__markupiaWorldParts) scene.userData.__markupiaWorldParts = [];
      scene.userData.__markupiaWorldParts.push(mesh);

      // A MeshPart replaces the visual geometry of its host Part.
      // Keep the host dimensions for selection and physics, but do not draw its box.
      const meshAsset = Array.isArray(p.assets) ? p.assets.find(a => a.kind === 'MeshPart' && typeof a.url === 'string' && a.url.trim()) : null;
      // The Part remains a transform/collision host for the GLB. Its box must
      // stay transparent even when the server sends world_part updates.
      mesh.userData.__markupiaMeshHost = !!meshAsset;
      if (meshAsset) {
        mesh.castShadow = false;
        const originalMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of originalMaterials) { mat.transparent = true; mat.opacity = 0; mat.depthWrite = false; mat.needsUpdate = true; }
        loadGLTFCloned(meshAsset.url.trim()).then(model => {
          if (!model) { for (const mat of originalMaterials) { mat.opacity = 1; mat.transparent = false; mat.depthWrite = true; mat.needsUpdate = true; } mesh.castShadow = true; return; }
          // Normalize the imported GLB's actual local geometry bounds to the
          // same dimensions used by the Studio host Part. GLB units are NOT studs.
          model.position.set(0, 0, 0);
          model.quaternion.identity();
          model.scale.set(1, 1, 1);
          model.updateMatrixWorld(true);
          const sourceBounds = new THREE.Box3();
          model.traverse(o => {
            if (!o.isMesh || !o.geometry) return;
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            if (!o.geometry.boundingBox) return;
            sourceBounds.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
          });
          if (sourceBounds.isEmpty()) {
            mesh.userData.__markupiaMeshHost = false;
            for (const mat of originalMaterials) { mat.opacity = 1; mat.transparent = false; mat.depthWrite = true; mat.needsUpdate = true; }
            mesh.castShadow = true;
            return;
          }
          const sourceSize = sourceBounds.getSize(new THREE.Vector3());
          const sourceCenter = sourceBounds.getCenter(new THREE.Vector3());
          const fittedScale = new THREE.Vector3(
            sourceSize.x > 1e-6 ? Math.max(0.05, p.sx || 1) / sourceSize.x : 1,
            sourceSize.y > 1e-6 ? Math.max(0.05, p.sy || 1) / sourceSize.y : 1,
            sourceSize.z > 1e-6 ? Math.max(0.05, p.sz || 1) / sourceSize.z : 1
          );
          // Use a wrapper so centering happens in local coordinates before
          // the host's rotation is applied, just as in the Studio viewport.
          const wrapper = new THREE.Group();
          // Child of the script-controlled Part: Position/Rotation move the GLB too.
          wrapper.position.set(0, 0, 0);
          wrapper.quaternion.identity();
          model.scale.copy(fittedScale);
          model.position.set(
            -sourceCenter.x * fittedScale.x,
            -sourceCenter.y * fittedScale.y,
            -sourceCenter.z * fittedScale.z
          );
          model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
          wrapper.add(model);
          mesh.add(wrapper);
        }).catch(err => { console.warn('[game] MeshPart GLB failed', err); mesh.userData.__markupiaMeshHost = false; for (const mat of originalMaterials) { mat.opacity = 1; mat.transparent = false; mat.depthWrite = true; mat.needsUpdate = true; } mesh.castShadow = true; });
      }

      if (p.canCollide !== false) {
        const aabb = computeRotatedAABB(
          p.sx, p.sy, p.sz,
          p.rx || 0, p.ry || 0, p.rz || 0
        );
        mesh.userData.__physicsBox = physics.addBox(p.x, p.y, p.z, aabb.sx, aabb.sy, aabb.sz);
        mesh.userData.__physicsWorld = physics;
        mesh.userData.__physicsBox._markupiaOwner = mesh;
        mesh.userData.__physicsBox._markupiaDynamic = p.anchored === false;
        if ((p.rx || 0) !== 0 || (p.ry || 0) !== 0 || (p.rz || 0) !== 0) {
          mesh.userData.__physicsBox._obb = {position:{x:p.x,y:p.y,z:p.z},
            size:{x:p.sx,y:p.sy,z:p.sz},rotation:{x:p.rx||0,y:p.ry||0,z:p.rz||0}};
        }
      }

      if (Array.isArray(p.decals) && p.decals.length) {
        const sz = { x: p.sx, y: p.sy, z: p.sz };
        const off = 0.02;
        for (const d of p.decals) {
          if (!d.url) continue;
          try {
            const tex = new THREE.TextureLoader().load(d.url);
            tex.colorSpace = THREE.SRGBColorSpace;
            const op = 1 - (d.transparency || 0);
            const dm = new THREE.MeshStandardMaterial({
              map: tex,
              transparent: true,
              opacity: op,
              roughness: 0.9,
              metalness: 0,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -4,
              polygonOffsetUnits: -4
            });

            let pw, ph, x = 0, y = 0, z = 0, rx = 0, ry = 0;
            switch (d.face) {
              case 'Front':  pw = sz.x * 0.98; ph = sz.y * 0.98; z =  sz.z/2 + off; break;
              case 'Back':   pw = sz.x * 0.98; ph = sz.y * 0.98; z = -sz.z/2 - off; ry = Math.PI; break;
              case 'Left':   pw = sz.z * 0.98; ph = sz.y * 0.98; x = -sz.x/2 - off; ry = -Math.PI/2; break;
              case 'Right':  pw = sz.z * 0.98; ph = sz.y * 0.98; x =  sz.x/2 + off; ry =  Math.PI/2; break;
              case 'Top':    pw = sz.x * 0.98; ph = sz.z * 0.98; y =  sz.y/2 + off; rx = -Math.PI/2; break;
              case 'Bottom': pw = sz.x * 0.98; ph = sz.z * 0.98; y = -sz.y/2 - off; rx =  Math.PI/2; break;
              default: continue;
            }

            const dg = new THREE.PlaneGeometry(pw, ph);
            const dmesh = new THREE.Mesh(dg, dm);
            dmesh.position.set(x, y, z);
            dmesh.rotation.set(rx, ry, 0);
            mesh.add(dmesh);
          } catch (e) {
            console.warn('[game] decal load failed:', d.url, e);
          }
        }
      }
    }

    attachMarkupiaEffects(THREE,scene,data);
    if (Array.isArray(data.sounds) && data.sounds.length) {
      try {
        const listener = new THREE.AudioListener();
        listener.setMasterVolume(markupiaGetMasterVolume());
        markupiaAudioListeners.add(listener);
        scene.add(listener);

        data.sounds.forEach((sd) => {
          try {
            if (!sd.url) return;

            const audio = sd.positional
              ? new THREE.PositionalAudio(listener)
              : new THREE.Audio(listener);

            if (sd.positional) {
              const proxy = new THREE.Object3D();
              proxy.position.set(
                typeof sd.x === 'number' ? sd.x : 0,
                typeof sd.y === 'number' ? sd.y : 5,
                typeof sd.z === 'number' ? sd.z : 0
              );
              scene.add(proxy);
              proxy.add(audio);
              audio.setRefDistance(6);
              audio.setRolloffFactor(1.2);
            }

            const loader = new THREE.AudioLoader();
            loader.load(
              sd.url,
              (buffer) => {
                audio.setBuffer(buffer);
                audio.setLoop(!!sd.loop);
                audio.setVolume(typeof sd.volume === 'number' ? sd.volume : 0.8);

                if (sd.autoplay) {
                  const tryPlay = () => {
                    try {
                      if (typeof audio.play !== 'function') return;
                      if (audio.context && audio.context.state === 'suspended') {
                        audio.context.resume().then(() => {
                          try { audio.play(); } catch (_) {}
                        }).catch(() => {});
                      } else {
                        try { audio.play(); } catch (_) {}
                      }
                    } catch (e) {
                      console.warn('[game] autoplay failed:', sd.name, e);
                    }
                  };
                  tryPlay();
                }
              },
              undefined,
              (err) => console.warn('[game] audio load failed:', sd.name, err)
            );
          } catch (e) {
            console.warn('[game] audio setup error:', sd.name, e);
          }
        });
      } catch (e) {
        console.warn('[game] sound system error:', e);
      }
    }
  }
};

/* ============================================================
   SCRIPT RUNTIME — roda os scripts salvos no game data
   (aceita a API do Studio: Instance.new, workspace, Position, etc.)
   ============================================================ */
class MarkupiaSignal {
  constructor() { this.listeners = new Set(); this.waiters = new Set(); this.destroyed = false; }
  Connect(callback) {
    if (this.destroyed) throw new Error('Signal destroyed');
    if (typeof callback !== 'function') throw new TypeError('Connect requires a function');
    this.listeners.add(callback);
    let active = true;
    return { Disconnect: () => { if (!active) return; active = false; this.listeners.delete(callback); }, get Connected() { return active; } };
  }
  Once(callback) {
    let connection;
    connection = this.Connect((...args) => { connection.Disconnect(); callback(...args); });
    return connection;
  }
  Wait(timeout) {
    if (this.destroyed) return Promise.reject(new Error('Signal destroyed'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      this.waiters.add(waiter);
      if (timeout !== undefined) {
        const ms = Number(timeout) * 1000;
        if (!Number.isFinite(ms) || ms < 0) { this.waiters.delete(waiter); reject(new RangeError('Invalid timeout')); return; }
        waiter.timer = setTimeout(() => { this.waiters.delete(waiter); resolve(null); }, ms);
      }
    });
  }
  Fire(...args) {
    if (this.destroyed) return;
    for (const fn of [...this.listeners]) {
      try { fn(...args); } catch (error) { console.error('[Signal]', error); }
    }
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter);
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.resolve(args);
    }
  }
  Destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listeners.clear();
    for (const waiter of this.waiters) {
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.reject(new Error('Signal destroyed'));
    }
    this.waiters.clear();
  }
}

class ScriptRuntime {
  constructor(game) {
    this.game = game;
    this.running = true;
    this.waiters = new Set();
    this.timers = new Set();
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'ScriptRuntime';
    game.scene.add(this.rootGroup);
    // Expose the same world Parts rendered by the map generator to scripts.
    for (const worldPart of (game._worldParts || [])) this.rootGroup.attach(worldPart);

    this._signals = new Set();
    this._bindableEvents = new Set();
    this._scriptApi = null;
    this._tools = [];
    this._equippedTool = null;
    this._toolHotbar = null;
    this._toolHint = null;
    this._initToolHotbar();
    for (const data of (game.gameRow?.data?.tools || [])) {
      if (!data || typeof data.name !== 'string') continue;
      this._createTool(data.name, data);
    }
    this._partWrap = new WeakMap();
    this._guiWrap  = new WeakMap();
    this._remoteEvents = new Map();
    this._interactiveParts = new Set();
    this._syncPending = new Map();
    this._syncRemoteName = '__markupia.part.sync';
    this._partVersions = new Map();
    this._pendingServerParts = new Map();
    this._syncTimer = setInterval(() => this._flushPartSync(), 180);
    this._syncRequestTimer = setTimeout(() => this._requestPartSync(), 1800);
    this._onPartClick = (event) => {
      if (!this.running || event.button !== 0 || event.target !== game.canvas) return;
      const rect = game.canvas.getBoundingClientRect();
      const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      const ray = new THREE.Raycaster();
      ray.setFromCamera(pointer, game.camera);
      const meshes = [...this._interactiveParts].filter(m => m.parent && m.visible);
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit && hit.distance <= 30) {
        const mesh = hit.object;
        if (mesh.userData.__clickHandlers) {
          for (const fn of [...mesh.userData.__clickHandlers]) {
            try { fn(this._wrapPart(mesh)); } catch (e) { console.error('[ClickDetector]', e); }
          }
        }
      }
    };
    game.canvas.addEventListener('click', this._onPartClick);
    for (const remoteName of (game.gameRow?.data?.remoteEvents || [])) {
      if (typeof remoteName === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(remoteName)) this._getRemoteEvent(remoteName);
    }
    this._remoteListener = (event) => {
      const detail = event.detail;
      if (!this.running || !detail || typeof detail.name !== 'string') return;
      const remote = this._remoteEvents.get(detail.name);
      if (remote) remote._dispatch(detail);
      if (detail.name === this._syncRemoteName) this._receivePartSync(detail);
    };
    window.addEventListener('markupia:remote', this._remoteListener);

    let guiLayer = document.getElementById('markupia-player-gui') || document.getElementById('__script-gui');
    if (!guiLayer) {
      guiLayer = document.createElement('div');
      guiLayer.id = '__script-gui';
      guiLayer.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:100;' +
        'overflow:hidden;font-family:Verdana,Arial,sans-serif';
      document.body.appendChild(guiLayer);
    }
    this.guiLayer = guiLayer;
  }

  _stopError() {
    const e = new Error('Script stopped');
    e.name = 'ScriptStopped';
    return e;
  }

  dispose() {
    if (!this.running) return;
    this.running = false;
    this._genericCleanup?.();
    window.removeEventListener('markupia:remote', this._remoteListener);
    this.game.canvas.removeEventListener('click', this._onPartClick);
    if (this._toolClickHandler) this.game.canvas.removeEventListener('click', this._toolClickHandler);
    if (this._toolKeyHandler) window.removeEventListener('keydown', this._toolKeyHandler);
    this._equippedTool = null;
    this._detachToolHandle();
    if (this._toolHotbar) { this._toolHotbar.remove(); this._toolHotbar = null; }
    if (this._toolHint) { this._toolHint.remove(); this._toolHint = null; }
    clearInterval(this._syncTimer);
    clearTimeout(this._syncRequestTimer);
    this._syncPending.clear();
    this._interactiveParts.clear();
    for (const event of [...this._bindableEvents]) event.Destroy();
    for (const signal of [...this._signals]) signal.Destroy();
    this._signals.clear();
    for (const remote of this._remoteEvents.values()) remote._clear();
    this._remoteEvents.clear();
    for (const cancel of [...this.waiters]) { try { cancel(); } catch (e) {} }
    this.waiters.clear();
    for (const id of this.timers) { clearTimeout(id); clearInterval(id); }
    this.timers.clear();
    this._clearServerWorld();
    if (this.rootGroup.parent) this.rootGroup.parent.remove(this.rootGroup);
    if (this.guiLayer) {
      while (this.guiLayer.firstChild) this.guiLayer.removeChild(this.guiLayer.firstChild);
    }
  }

  _clearServerWorld() {
    if (!this._serverWorldParts) return;
    for (const mesh of this._serverWorldParts.values()) {
      mesh.parent?.remove(mesh);
      mesh.geometry?.dispose();
      mesh.material?.dispose();
    }
    this._serverWorldParts.clear();
    this._rebuildServerWorldColliders();
  }

  _applyServerWorldPart(action,part) {
    if(!this.running || !part || typeof part.name!=='string' || !/^[a-zA-Z0-9_.() -]{1,64}$/.test(part.name))return;
    // Studio-authored Rigs already exist in the scene. Replication must animate
    // their original meshes, never create a second set of parts.
    const rigMatch=/^__rig_(\d+)_(.+)$/.exec(part.name);
    if(rigMatch){
      const group=this._authoredRigGroups?.[Number(rigMatch[1])];
      if(!group)return;
      const mesh=group.children.find(child=>child.isMesh && child.name.replace(/ /g,'_')===rigMatch[2]);
      if(!mesh)return;
      if(action==='delete')return;
      if(action!=='upsert')return;
      const finite=(v,defaultValue=0)=>Number.isFinite(Number(v))?Number(v):defaultValue;
      const position=part.position||{};
      const worldPosition=new THREE.Vector3(finite(position.x),finite(position.y),finite(position.z));
      group.updateWorldMatrix(true,false);
      mesh.position.copy(group.worldToLocal(worldPosition));
      const rotation=part.rotation||{};
      mesh.rotation.set(THREE.MathUtils.degToRad(finite(rotation.x)),THREE.MathUtils.degToRad(finite(rotation.y)),THREE.MathUtils.degToRad(finite(rotation.z)));
      const size=part.size||{};
      const params=mesh.geometry?.parameters||{};
      mesh.scale.set(Math.max(.05,Math.abs(finite(size.x,1)))/Math.max(.05,params.width||1),Math.max(.05,Math.abs(finite(size.y,1)))/Math.max(.05,params.height||1),Math.max(.05,Math.abs(finite(size.z,1)))/Math.max(.05,params.depth||1));
      if(typeof part.color==='string'&&/^#[0-9a-fA-F]{6}$/.test(part.color))mesh.material?.color?.set(part.color);
      if(mesh.material){mesh.material.opacity=1-Math.max(0,Math.min(1,finite(part.transparency)));mesh.material.transparent=mesh.material.opacity<1;}
      return;
    }
    // Authored parts are already rendered by custom_build. Update that mesh
    // rather than creating a second coplanar mesh (Z-fighting).
    const authored = (this.game.scene?.userData?.__markupiaWorldParts || [])
      .find(m => m.parent && m.userData?.scriptName === part.name);
    if (authored) {
      if (action === 'delete') {
        authored.visible = false;
        const box=authored.userData.__physicsBox,world=authored.userData.__physicsWorld;
        if(box&&world){const i=world.boxes.indexOf(box);if(i>=0)world.boxes.splice(i,1);world.refreshBoxes();delete authored.userData.__physicsBox;}
        return;
      }
      if (action !== 'upsert') return;
      authored.visible = true;
      const finite = (v, fallback=0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
      const pos=part.position||{}, rot=part.rotation||{}, size=part.size||{};
      const smoothPart=part.anchored===false && authored.userData.__netSeen && this.game.network?.connected;
      const prevPos=smoothPart?authored.position.clone():null, prevRot=smoothPart?authored.quaternion.clone():null;
      authored.position.set(finite(pos.x),finite(pos.y),finite(pos.z));
      if(part.quaternion && ['x','y','z','w'].every(k=>Number.isFinite(Number(part.quaternion[k])))){
        const q=part.quaternion;
        authored.quaternion.set(Number(q.x),Number(q.y),Number(q.z),Number(q.w)).normalize();
      }else{
        authored.rotation.set(
          THREE.MathUtils.degToRad(finite(rot.x)),
          THREE.MathUtils.degToRad(finite(rot.y)),
          THREE.MathUtils.degToRad(finite(rot.z))
        );
      }
      if (!authored.userData.__markupiaBaseSize) {
        authored.geometry.computeBoundingBox();
        const dims=new THREE.Vector3();
        authored.geometry.boundingBox.getSize(dims);
        authored.userData.__markupiaBaseSize={x:Math.max(dims.x,.0001),y:Math.max(dims.y,.0001),z:Math.max(dims.z,.0001)};
      }
      const base=authored.userData.__markupiaBaseSize;
      authored.scale.set(
        Math.max(.05,Math.abs(finite(size.x,base.x)))/base.x,
        Math.max(.05,Math.abs(finite(size.y,base.y)))/base.y,
        Math.max(.05,Math.abs(finite(size.z,base.z)))/base.z
      );
      // Rebuild the collision proxy for authored Parts / MeshParts after a server transform.
      // The visual GLB stays attached to its invisible host; collisions never use its material.
      const physics=this.game.physics;
      if(physics){
        let box=authored.userData.__physicsBox;
        if(part.canCollide===false){
          if(box){const i=physics.boxes.indexOf(box);if(i>=0)physics.boxes.splice(i,1);delete authored.userData.__physicsBox;physics.refreshBoxes();}
        }else{
          const currentEuler=new THREE.Euler().setFromQuaternion(authored.quaternion,'XYZ');
          const colliderRotation={x:THREE.MathUtils.radToDeg(currentEuler.x),y:THREE.MathUtils.radToDeg(currentEuler.y),z:THREE.MathUtils.radToDeg(currentEuler.z)};
          const aabb=computeRotatedAABB(
            Math.max(.05,Math.abs(finite(size.x,1))),Math.max(.05,Math.abs(finite(size.y,1))),Math.max(.05,Math.abs(finite(size.z,1))),
            colliderRotation.x,colliderRotation.y,colliderRotation.z
          );
          if(!box){box=physics.addBox(authored.position.x,authored.position.y,authored.position.z,aabb.sx,aabb.sy,aabb.sz);authored.userData.__physicsBox=box;authored.userData.__physicsWorld=physics;}
          else{
            box.min.set(authored.position.x-aabb.sx/2,authored.position.y-aabb.sy/2,authored.position.z-aabb.sz/2);
            box.max.set(authored.position.x+aabb.sx/2,authored.position.y+aabb.sy/2,authored.position.z+aabb.sz/2);
          }
          box._markupiaOwner=authored;
          box._markupiaDynamic=part.anchored===false;
          authored.userData.__lastColliderSize={x:Math.max(.05,Math.abs(finite(size.x,1))),y:Math.max(.05,Math.abs(finite(size.y,1))),z:Math.max(.05,Math.abs(finite(size.z,1)))};
          if(colliderRotation.x||colliderRotation.y||colliderRotation.z)box._obb={
            position:{x:authored.position.x,y:authored.position.y,z:authored.position.z},
            size:{x:Math.max(.05,Math.abs(finite(size.x,1))),y:Math.max(.05,Math.abs(finite(size.y,1))),z:Math.max(.05,Math.abs(finite(size.z,1)))},
            rotation:colliderRotation};
          else delete box._obb;
          delete box._meshOBB;
          physics.refreshBoxes();
        }
      }
      if(smoothPart){
        const targetPos=authored.position.clone(),targetQuat=authored.quaternion.clone();
        authored.position.copy(prevPos);authored.quaternion.copy(prevRot);
        (this._netSmoothing ||= new Map()).set(authored,{targetPos,targetQuat,kind:'authored'});
      }
      authored.userData.__netSeen=true;
      const preview=this.game._previewBodies?.find(item=>item.mesh===authored);
      if(preview){
        preview.state.position={x:authored.position.x,y:authored.position.y,z:authored.position.z};
        preview.state.rotation={x:finite(rot.x),y:finite(rot.y),z:finite(rot.z)};
        preview.state.size={x:Math.max(.05,Math.abs(finite(size.x,1))),y:Math.max(.05,Math.abs(finite(size.y,1))),z:Math.max(.05,Math.abs(finite(size.z,1)))};
        if(part.velocity&&['x','y','z'].every(k=>Number.isFinite(part.velocity[k])))preview.state.velocity={...part.velocity};
        if(part.angularVelocity&&['x','y','z'].every(k=>Number.isFinite(part.angularVelocity[k])))preview.state.angularVelocity={...part.angularVelocity};
      }
      const mats=Array.isArray(authored.material)?authored.material:[authored.material];
      for(const mat of mats) {
        if(!mat)continue;
        if (authored.userData.__markupiaMeshHost) {
          // Do not reveal the invisible host box around an imported GLB.
          mat.opacity=0;
          mat.transparent=true;
          mat.depthWrite=false;
        } else {
          if(typeof part.color==='string' && /^#[0-9a-fA-F]{6}$/.test(part.color))mat.color?.set(part.color);
          mat.opacity=1-Math.max(0,Math.min(1,finite(part.transparency)));
          mat.transparent=mat.opacity<1;
          mat.depthWrite=true;
        }
        mat.needsUpdate=true;
      }
      return;
    }
    if(!this._serverWorldParts)this._serverWorldParts=new Map();
    this.game.scene.userData.__markupiaServerWorldParts=this._serverWorldParts;
    let mesh=this._serverWorldParts.get(part.name);
    if(action==='delete'){
      if(mesh){mesh.parent?.remove(mesh);mesh.geometry?.dispose();mesh.material?.dispose();this._serverWorldParts.delete(part.name);this._rebuildServerWorldColliders();}
      return;
    }
    if(action!=='upsert')return;
    if(!mesh){
      mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshLambertMaterial({color:'#999999'}));
      mesh.name=part.name;
      mesh.castShadow=true;
      mesh.receiveShadow=true;
      this.rootGroup.add(mesh);
      this._serverWorldParts.set(part.name,mesh);
    }
    const vec=(v,def=0,limit=10000)=>['x','y','z'].map(k=>Number.isFinite(Number(v?.[k]))?Math.max(-limit,Math.min(limit,Number(v[k]))):def);
    const smoothPart=part.anchored===false && mesh.userData.__netSeen && this.game.network?.connected;
    const prevPos=smoothPart?mesh.position.clone():null,prevQuat=smoothPart?mesh.quaternion.clone():null;
    mesh.position.set(...vec(part.position));
    mesh.scale.set(...vec(part.size,1,4096).map(v=>Math.max(.05,Math.abs(v))));
    const rot=vec(part.rotation,0,360);
    if(part.quaternion && ['x','y','z','w'].every(k=>Number.isFinite(Number(part.quaternion[k])))){
      const q=part.quaternion;
      mesh.quaternion.set(Number(q.x),Number(q.y),Number(q.z),Number(q.w)).normalize();
    } else mesh.rotation.set(...rot.map(v=>THREE.MathUtils.degToRad(v)));
    if (part.projectile === true && typeof part.meshUrl === 'string' && /^https:\/\//.test(part.meshUrl) && mesh.userData.partMeshUrl !== part.meshUrl) {
      mesh.userData.partMeshUrl = part.meshUrl;
      loadGLTFCloned(part.meshUrl).then(model => {
        if (this._serverWorldParts?.get(part.name) !== mesh || mesh.userData.partMeshUrl !== part.meshUrl) return;
        model.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        const wrapper = new THREE.Group();
        wrapper.scale.set(1/Math.max(size.x,.01),1/Math.max(size.y,.01),1/Math.max(size.z,.01));
        model.position.sub(center);
        wrapper.add(model);
        mesh.add(wrapper);
        mesh.material.visible = false;
      }).catch(err=>console.warn('[world] GLB failed',err));
    }
    if(typeof part.color==='string'&&/^#[0-9a-fA-F]{6}$/.test(part.color))mesh.material.color.set(part.color);
    mesh.material.opacity=1-Math.max(0,Math.min(1,Number(part.transparency)||0));
    mesh.material.transparent=mesh.material.opacity<1;
    mesh.userData.serverCanCollide=part.projectile !== true && part.canCollide!==false;
    mesh.userData.serverAnchored=part.anchored!==false;
    if(smoothPart){
      const targetPos=mesh.position.clone(),targetQuat=mesh.quaternion.clone();
      mesh.position.copy(prevPos);mesh.quaternion.copy(prevQuat);
      (this._netSmoothing ||= new Map()).set(mesh,{targetPos,targetQuat,kind:'server'});
    }
    mesh.userData.__netSeen=true;
    this._rebuildServerWorldColliders();
  }

  _updateServerBodyInterpolation(dt){
    if(!this._netSmoothing?.size)return;
    const factor=Math.min(1,1-Math.exp(-Math.max(0,dt)*22));
    let authoredMoved=false,serverMoved=false;
    for(const [mesh,v] of this._netSmoothing){
      if(!mesh.parent){this._netSmoothing.delete(mesh);continue;}
      mesh.position.lerp(v.targetPos,factor);
      mesh.quaternion.slerp(v.targetQuat,factor);
      if(mesh.position.distanceToSquared(v.targetPos)<.000025 && mesh.quaternion.angleTo(v.targetQuat)<.001){
        mesh.position.copy(v.targetPos);mesh.quaternion.copy(v.targetQuat);this._netSmoothing.delete(mesh);
      }
      if(v.kind==='server')serverMoved=true;
      else {
        const box=mesh.userData.__physicsBox,physics=mesh.userData.__physicsWorld;
        if(!box||!physics)continue;
        const size=box._obb?.size || mesh.userData.__lastColliderSize;
        if(!size)continue;
        const rot=mesh.rotation;
        const rx=THREE.MathUtils.radToDeg(rot.x),ry=THREE.MathUtils.radToDeg(rot.y),rz=THREE.MathUtils.radToDeg(rot.z);
        const bounds=computeRotatedAABB(size.x,size.y,size.z,rx,ry,rz);
        box.min.set(mesh.position.x-bounds.sx/2,mesh.position.y-bounds.sy/2,mesh.position.z-bounds.sz/2);
        box.max.set(mesh.position.x+bounds.sx/2,mesh.position.y+bounds.sy/2,mesh.position.z+bounds.sz/2);
        if(Math.abs(rx)+Math.abs(ry)+Math.abs(rz)>1e-5){box._obb={position:{x:mesh.position.x,y:mesh.position.y,z:mesh.position.z},size:{...size},rotation:{x:rx,y:ry,z:rz}};}
        else delete box._obb;
        authoredMoved=true;
      }
    }
    if(serverMoved)this._rebuildServerWorldColliders();
    if(authoredMoved)this.game.physics?.refreshBoxes();
  }

  _rebuildServerWorldColliders(){
    const physics=this.game.physics;
    if(!physics)return;
    physics.boxes=physics.boxes.filter(b=>!b._markupiaServer);
    for(const mesh of this._serverWorldParts?.values()||[]){
      if(!mesh.userData.serverCanCollide)continue;
      const size=mesh.scale;
      const aabb=computeRotatedAABB(size.x,size.y,size.z,THREE.MathUtils.radToDeg(mesh.rotation.x),THREE.MathUtils.radToDeg(mesh.rotation.y),THREE.MathUtils.radToDeg(mesh.rotation.z));
      const box=new THREE.Box3(new THREE.Vector3(mesh.position.x-aabb.sx/2,mesh.position.y-aabb.sy/2,mesh.position.z-aabb.sz/2),new THREE.Vector3(mesh.position.x+aabb.sx/2,mesh.position.y+aabb.sy/2,mesh.position.z+aabb.sz/2));
      box._markupiaServer=true;box._stamp=0;
      box._markupiaDynamic=!mesh.userData.serverAnchored;
      box._markupiaOwner=mesh;
      if(Math.abs(mesh.rotation.x)+Math.abs(mesh.rotation.y)+Math.abs(mesh.rotation.z)>1e-5)box._obb={
        position:{x:mesh.position.x,y:mesh.position.y,z:mesh.position.z},
        size:{x:size.x,y:size.y,z:size.z},
        rotation:{x:THREE.MathUtils.radToDeg(mesh.rotation.x),y:THREE.MathUtils.radToDeg(mesh.rotation.y),z:THREE.MathUtils.radToDeg(mesh.rotation.z)}};
      physics.boxes.push(box);
    }
    physics.cells.clear();physics.big.length=0;
    for(const box of physics.boxes)physics._insert(box);
  }

  _requestPartSync() {
    // O servidor envia um snapshot automaticamente no join.
  }

  _partSnapshot(mesh) {
    const w = this._wrapPart(mesh);
    return { name: w.Name, position: w.Position, size: w.Size,
      rotation: w.Rotation, color: w.Color, transparency: w.Transparency };
  }

  _queuePartSync(mesh) {
    if (!this.running || !mesh.userData.__replicated || mesh.userData.__applyingRemote) return;
    if (mesh.userData.scriptName?.startsWith('ServerDoor.')) return;
    const name = mesh.userData.scriptName;
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) return;
    this._syncPending.set(name, mesh);
    // Se o snapshot chegou antes do script criar a peça, aplique-o.
    const pending = this._pendingServerParts.get(name);
    if (pending) {
      this._pendingServerParts.delete(name);
      this._syncPending.delete(name);
      this._partVersions.delete(name);
      this._applyServerPart(pending);
    }
  }

  _flushPartSync() {
    if (!this.running || !this.game.network?.connected || !this._syncPending.size) return;
    const entries = [...this._syncPending.entries()].slice(0, 4);
    for (const [name, mesh] of entries) {
      if (!mesh.parent) { this._syncPending.delete(name); continue; }
      if (this.game.network.sendPartState(this._partSnapshot(mesh))) this._syncPending.delete(name);
    }
  }

  _receivePartSync(detail) {
    // Compatibilidade: o canal antigo de eventos não controla mais as peças.
  }

  _applyServerPart(record) {
    if (!this.running || !record?.part) return;
    const part = record.part;
    if (typeof part.name !== 'string') return;
    const rev = Number(record.revision) || 0;
    const origin = String(record.origin || '');
    const prev = this._partVersions.get(part.name);
    if (prev && (rev < prev.rev || (rev === prev.rev && origin <= prev.origin))) return;
    this._partVersions.set(part.name, {rev, origin});
    const mesh = [...this._interactiveParts].find(m => m.parent && m.userData.__replicated && m.userData.scriptName === part.name);
    if (!mesh) { this._pendingServerParts.set(part.name, record); return; }
    const w = this._wrapPart(mesh);
    mesh.userData.__applyingRemote = true;
    try {
      for (const [key, val] of [['Position',part.position],['Size',part.size],['Rotation',part.rotation]]) {
        if (val && typeof val === 'object' && ['x','y','z'].every(k => Number.isFinite(val[k]) && Math.abs(val[k]) <= 10000)) w[key] = val;
      }
      if (typeof part.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(part.color)) w.Color = part.color;
      if (typeof part.transparency === 'number' && Number.isFinite(part.transparency)) w.Transparency = part.transparency;
      this._syncPending.delete(part.name);
    } finally { mesh.userData.__applyingRemote = false; }
  }

  updateInteractions() {
    if (!this.running || !this.game.player?.body?.pos) return;
    const player = this.game.player.body.pos;
    for (const mesh of [...this._interactiveParts]) {
      if (!mesh.parent) { this._interactiveParts.delete(mesh); continue; }
      if (!mesh.userData.__touchHandlers?.size) continue;
      mesh.updateWorldMatrix(true, false);
      const box = new THREE.Box3().setFromObject(mesh);
      const near = box.distanceToPoint(player) < 1.4;
      if (near && !mesh.userData.__wasTouching) {
        const character = { Name: this.game.username, Position: {x:player.x,y:player.y,z:player.z}, IsLocalPlayer:true };
        for (const fn of [...mesh.userData.__touchHandlers]) {
          try { fn(character); } catch (e) { console.error('[Touched]', e); }
        }
      }
      mesh.userData.__wasTouching = near;
    }
  }

  _initToolHotbar() {
    const bar = document.createElement('div');
    bar.id = 'markupia-tool-hotbar';
    Object.assign(bar.style, {position:'fixed',bottom:'18px',left:'50%',transform:'translateX(-50%)',display:'flex',gap:'8px',zIndex:'65',pointerEvents:'auto',fontFamily:'Verdana, sans-serif'});
    document.body.appendChild(bar);
    this._toolHotbar = bar;
    const hint = document.createElement('div');
    hint.id = 'markupia-tool-hint';
    Object.assign(hint.style, {position:'fixed',bottom:'67px',left:'50%',transform:'translateX(-50%)',color:'#f4f7ff',background:'#111c2bdc',padding:'5px 10px',borderRadius:'5px',font:'12px Verdana, sans-serif',zIndex:'65',pointerEvents:'none',display:'none'});
    document.body.appendChild(hint);
    this._toolHint = hint;
    this._toolClickHandler = e => {
      if (!this.running || e.button !== 0 || e.target !== this.game.canvas) return;
      this._equippedTool?.Activate();
    };
    this.game.canvas.addEventListener('click', this._toolClickHandler);

    this._toolKeyHandler = e => {
      if (!this.running || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const focused = document.activeElement;
      if (/INPUT|TEXTAREA|SELECT/.test(focused?.tagName || '') || focused?.isContentEditable) return;
      const index = /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
      if (index >= 0 && this._tools[index]) {
        e.preventDefault();
        const tool = this._tools[index];
        if (this._equippedTool === tool) tool.Unequip();
        else tool.Equip();
      } else if (e.key === '0' || e.key.toLowerCase() === 'x') {
        if (this._equippedTool) { e.preventDefault(); this._equippedTool.Unequip(); }
      }
    };
    window.addEventListener('keydown', this._toolKeyHandler);
  }

  _refreshToolHotbar() {
    if (!this._toolHotbar) return;
    this._toolHotbar.replaceChildren();
    if (this._toolHint) {
      this._toolHint.style.display = this._equippedTool ? 'block' : 'none';
      this._toolHint.textContent = this._equippedTool ? `Equipped: ${this._equippedTool.Name} · press slot again / X to unequip` : '';
    }
    this._tools.slice(0, 9).forEach((tool, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${index + 1}  ${tool.Name}`;
      Object.assign(btn.style, {padding:'10px 13px',border:'2px solid '+(tool === this._equippedTool ? '#ffd700' : '#596779'),borderRadius:'6px',background:'#1d293acc',color:'white',fontWeight:'bold',cursor:'pointer'});
      btn.title = tool === this._equippedTool ? 'Click to unequip' : 'Click to equip';
      btn.setAttribute('aria-pressed', String(tool === this._equippedTool));
      btn.addEventListener('click', () => { if (this._equippedTool === tool) tool.Unequip(); else tool.Equip(); });
      this._toolHotbar.appendChild(btn);
    });
  }

  _detachToolHandle() {
    const group=this._toolHandleMesh;
    if(!group)return;
    group.parent?.remove(group);
    group.traverse(obj=>{
      if(obj.isMesh){obj.geometry?.dispose();if(Array.isArray(obj.material))obj.material.forEach(m=>m.dispose());else obj.material?.dispose();}
    });
    this._toolHandleMesh=null;
  }

  _attachToolHandle(tool) {
    this._detachToolHandle();
    if(!tool||!tool.RequiresHandle||!this.game.player?.armR)return;
    const parts=Array.isArray(tool.Parts)?tool.Parts:[];
    if(!parts.length)return; // No default cube: the creator must add Parts inside Tool.
    const group=new THREE.Group();
    group.name='EquippedTool_'+tool.Name;
    const pos=tool.GripPosition||{x:0,y:-2.2,z:-.5};
    const rot=tool.GripRotation||{x:0,y:0,z:0};
    const scale=tool.GripScale||{x:1,y:1,z:1};
    group.position.set(Number(pos.x)||0,Number(pos.y)||0,Number(pos.z)||0);
    group.rotation.set(THREE.MathUtils.degToRad(Number(rot.x)||0),THREE.MathUtils.degToRad(Number(rot.y)||0),THREE.MathUtils.degToRad(Number(rot.z)||0));
    group.scale.set(Number(scale.x)||1,Number(scale.y)||1,Number(scale.z)||1);
    for (const p of parts) {
      const dim = v => Math.max(.02, Math.min(12, Number(v) || .5));
      const host = new THREE.Group();
      host.name = p.name || 'Handle';
      host.position.set(Number(p.x)||0, Number(p.y)||0, Number(p.z)||0);
      host.rotation.set(
        THREE.MathUtils.degToRad(Number(p.rx)||0),
        THREE.MathUtils.degToRad(Number(p.ry)||0),
        THREE.MathUtils.degToRad(Number(p.rz)||0)
      );
      group.add(host);
      const fallback = () => {
        if (this._toolHandleMesh !== group) return;
        const geometry = new THREE.BoxGeometry(dim(p.sx), dim(p.sy), dim(p.sz));
        const material = new THREE.MeshLambertMaterial({
          color:p.color||'#777777',
          transparent:(Number(p.transparency)||0)>0,
          opacity:1-Math.max(0,Math.min(1,Number(p.transparency)||0))
        });
        const box = new THREE.Mesh(geometry,material);
        box.castShadow = true;
        host.add(box);
      };
      const asset = Array.isArray(p.assets)
        ? p.assets.find(a => a.kind === 'MeshPart' && typeof a.url === 'string' && a.url.trim())
        : null;
      if (!asset) { fallback(); continue; }
      loadGLTFCloned(asset.url.trim()).then(model => {
        // A tool may have been unequipped while the GLB was downloading.
        if (this._toolHandleMesh !== group || !model) { if (!model) fallback(); return; }
        model.position.set(0,0,0);
        model.quaternion.identity();
        model.scale.set(1,1,1);
        model.updateMatrixWorld(true);
        const bounds = new THREE.Box3();
        model.traverse(obj => {
          if (!obj.isMesh || !obj.geometry) return;
          if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
          if (obj.geometry.boundingBox) bounds.union(obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld));
        });
        if (bounds.isEmpty()) { fallback(); return; }
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        const fitted = new THREE.Vector3(
          size.x>1e-6 ? dim(p.sx)/size.x : 1,
          size.y>1e-6 ? dim(p.sy)/size.y : 1,
          size.z>1e-6 ? dim(p.sz)/size.z : 1
        );
        model.scale.copy(fitted);
        model.position.set(-center.x*fitted.x,-center.y*fitted.y,-center.z*fitted.z);
        model.traverse(obj=>{if(obj.isMesh){obj.castShadow=true;obj.receiveShadow=true;}});
        host.add(model);
      }).catch(error=>{
        console.warn('[tools] Failed to load MeshPart',asset.url,error);
        fallback();
      });
    }
    this.game.player.armR.add(group);
    this._toolHandleMesh=group;
  }

  _applyServerToolInventory(message) {
    if (!Array.isArray(message.tools)) return;
    const incoming = new Map();
    for (const data of message.tools.slice(0, 12)) {
      if (data && typeof data.name === 'string') incoming.set(data.name, data);
    }
    for (const tool of [...this._tools]) {
      if (!tool._serverOwned || incoming.has(tool.Name)) continue;
      const wasEquipped = this._equippedTool === tool;
      if (wasEquipped) {
        this._equippedTool = null;
        if(this.game.player)this.game.player._markupiaToolEquipped=false;
        this._detachToolHandle();
      }
      const index = this._tools.indexOf(tool);
      if (index !== -1) this._tools.splice(index, 1);
    }
    for (const [name, data] of incoming) {
      let tool = this._tools.find(t => t.Name === name);
      if (!tool) tool = this._createTool(name, data);
      if (!tool._serverOwned) {
        tool._serverOwned = true;
        const equip = tool.Equip.bind(tool);
        const unequip = tool.Unequip.bind(tool);
        const activate = tool.Activate.bind(tool);
        tool.Equip = () => { const ok = equip(); if (ok) this._sendServerToolAction(tool.Name, 'equip'); return ok; };
        tool.Unequip = () => { const ok = unequip(); if (ok) this._sendServerToolAction(tool.Name, 'unequip'); return ok; };
        tool.Activate = () => { const ok = activate(); if (ok) this._sendServerToolAction(tool.Name, 'activate'); return ok; };
      }
      tool.ToolTip = String(data.tooltip || '');
      tool.Enabled = data.enabled !== false;
      tool.RequiresHandle = data.requiresHandle !== false;
      if (!tool.Parts?.length) tool.Parts = Array.isArray(data.parts) ? data.parts : [];
    }
    const desired = this._tools.find(t => t._serverOwned && t.Name === message.equipped) || null;
    if (this._equippedTool !== desired && (this._equippedTool?._serverOwned || desired)) {
      this._equippedTool = desired;
      this._detachToolHandle();
      if (desired) this._attachToolHandle(desired);
    }
    if (this.game.player) this.game.player._markupiaToolEquipped = Boolean(this._equippedTool);
    this._refreshToolHotbar();
  }
  _sendServerToolAction(name,action){
    const ws=this.game.network?.ws;
    if(ws?.readyState===1)ws.send(JSON.stringify({type:'tool_action',name,action}));
  }
  _createTool(name, options = {}) {
    const rt = this;
    const signals = {Equipped:new Set(), Unequipped:new Set(), Activated:new Set()};
    const signal = set => ({Connect(fn) {if(typeof fn !== 'function') throw new TypeError('callback esperado');set.add(fn);return {Disconnect(){set.delete(fn);}};}});
    const emit = set => {for(const fn of [...set]) {try {fn();} catch(e) {console.error('[Tool]',e);}}};
    const tool = {
      ClassName:'Tool', Name:String(name || 'Tool'), ToolTip:String(options.tooltip || ''), Enabled:options.enabled !== false, RequiresHandle:options.requiresHandle!==false, Parts:Array.isArray(options.parts)?options.parts:[],GripPosition:options.gripPosition||{x:0,y:-2.2,z:-.5},GripRotation:options.gripRotation||{x:0,y:0,z:0},GripScale:options.gripScale||{x:1,y:1,z:1},
      Equipped:signal(signals.Equipped), Unequipped:signal(signals.Unequipped), Activated:signal(signals.Activated),
      Equip() {
        if (!rt.running || !tool.Enabled || !rt._tools.includes(tool)) return false;
        if (rt._equippedTool === tool) return true;
        if (rt._equippedTool) rt._equippedTool.Unequip();
        rt._equippedTool = tool; if(rt.game.player)rt.game.player._markupiaToolEquipped=true; rt._attachToolHandle(tool); emit(signals.Equipped); rt._refreshToolHotbar(); return true;
      },
      Unequip() {
        if (rt._equippedTool !== tool) return false;
        rt._equippedTool = null; if(rt.game.player)rt.game.player._markupiaToolEquipped=false; rt._detachToolHandle(); emit(signals.Unequipped); rt._refreshToolHotbar(); return true;
      },
      Activate() {
        if (!rt.running || !tool.Enabled || rt._equippedTool !== tool) return false;
        emit(signals.Activated); return true;
      },
      Destroy() {
        tool.Unequip();const i=rt._tools.indexOf(tool);if(i!==-1)rt._tools.splice(i,1);
        Object.values(signals).forEach(s=>s.clear());rt._refreshToolHotbar();
      },
      IsA(cls){return cls === 'Tool' || cls === 'Instance';}
    };
    this._tools.push(tool);
    this._refreshToolHotbar();
    return tool;
  }

  async startAll() {
    const scripts = (this.game.gameRow?.data?.scripts) || [];
    if (!scripts.length) return;
    this._scriptApi = this._buildApi();
    console.log('[scripts] running', scripts.length, 'script(s)');
    const priority=s=>s.parent==='ReplicatedFirst'?0:s.parent==='StarterPlayerScripts'?1:s.parent==='StarterPlayer'?1:s.parent==='StarterCharacterScripts'?2:s.parent==='StarterGui'?3:s.parent==='StarterPack'?4:5;
    for (const s of [...scripts].sort((a,b)=>priority(a)-priority(b))) {
      if (s.className !== 'LocalScript' && s.type !== 'LocalScript') { console.log('[scripts] server script handled by Python/Node server:', s.name); continue; }
      if (s.enabled === false) continue;
      // Client scripts in server-only containers must not run in the browser.
      if(!['ReplicatedFirst','StarterPlayerScripts','StarterPlayer','StarterCharacterScripts','StarterGui','StarterPack','Workspace'].includes(s.parent) && !String(s.parent||'').startsWith('Tool:')){
        console.warn('[scripts] LocalScript ignored in unsupported location:',s.name,s.parent);
        continue;
      }
      if (!s.source || typeof s.source !== 'string') continue;
      this._run(s.source, s.name || 'Script').catch(err => {
        if (err && err.name === 'ScriptStopped') return;
        console.error('[script error]', s.name, err);
      });
    }
  }

  async _run(source, name) {
    console.log('[script start]', name);
    try {
      const api = this._scriptApi || (this._scriptApi = this._buildApi());
      const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
      const fn = new AsyncFn(
        'workspace', 'game', 'Instance', 'print', 'warn', 'wait', 'spawn', 'task',
        'Vector3', 'CFrame', 'THREE', 'getPlayerPosition', 'console', 'Signal', 'Color3', 'UDim2',
        '"use strict";\nreturn await (async () => {\n' + source + '\n})();'
      );
      await fn(
        api.workspace, api.game, api.Instance, api.print, api.warn,
        api.wait, api.spawn, api.task, api.Vector3, api.CFrame,
        THREE, api.getPlayerPosition, console, api.Signal, api.Color3, api.UDim2
      );
      console.log('[script end]', name);
    } catch (e) {
      if (e && e.name === 'ScriptStopped') return;
      console.error('[script error]', name, e);
    }
  }

  _buildApi() {
    const rt = this;
    const game = this.game;

    const playerPos = () => {
      const p = game.player?.body?.pos;
      return p ? { x: p.x, y: p.y, z: p.z } : { x: 0, y: 0, z: 0 };
    };

    const ReplicatedStorage = {
      FindFirstChild(name) { return rt._getRemoteEvent(name); },
      WaitForChild(name) { return rt._getRemoteEvent(name); },
      GetChildren() { return [...rt._remoteEvents.values()]; },
      GetDescendants() { return [...rt._remoteEvents.values()]; }
    };
    const createBindableEvent = parent => {
      const eventSignal = new MarkupiaSignal();
      rt._signals.add(eventSignal);
      const item = {
        ClassName: 'BindableEvent',
        Name: 'BindableEvent',
        Parent: parent || null,
        Event: eventSignal,
        Fire(...args) { eventSignal.Fire(...args); },
        Destroy() { eventSignal.Destroy(); rt._signals.delete(eventSignal); rt._bindableEvents.delete(item); item.Parent = null; }
      };
      rt._bindableEvents.add(item);
      return item;
    };
    const Instance = {
      new: (cls, parent) => cls === 'BindableEvent' ? createBindableEvent(parent) : cls === 'Tool' ? rt._createTool('Tool') : cls === 'RemoteEvent'
        ? rt._getRemoteEvent('RemoteEvent')
        : rt._createInstance(cls, parent)
    };

    // Markupia 6: tween genérico de propriedades numéricas e Vector3.
    const TweenService = {
      Create(target, info, goals) {
        if (!target || !goals || typeof goals !== 'object') throw new TypeError('Tween inválido');
        const duration = Math.max(0.01, Math.min(120, Number(info?.Time ?? info?.Duration ?? 1) || 1));
        const easing = String(info?.EasingStyle || 'Linear');
        let frame = null, active = false, start = 0, from = {};
        const interpolate = (a, b, t) => {
          if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
          if (a && b && typeof a === 'object' && typeof b === 'object' &&
              ['x','y','z'].every(k => Number.isFinite(a[k]) && Number.isFinite(b[k])))
            return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t};
          return t >= 1 ? b : a;
        };
        const tween = {
          Play() {
            tween.Cancel();
            for (const key of Object.keys(goals)) {
              if (!(key in target)) throw new Error('Propriedade inexistente: '+key);
              from[key] = target[key];
            }
            active = true; start = performance.now();
            const step = now => {
              if (!active || !rt.running) { active = false; return; }
              let t = Math.min(1, (now-start)/(duration*1000));
              if (easing === 'Quad') t = t < .5 ? 2*t*t : 1-Math.pow(-2*t+2,2)/2;
              for (const [key, goal] of Object.entries(goals)) target[key] = interpolate(from[key],goal,t);
              if ((now-start) >= duration*1000) { active = false; frame = null; }
              else frame = requestAnimationFrame(step);
            };
            frame = requestAnimationFrame(step);
            return tween;
          },
          Cancel() { active = false; if (frame !== null) cancelAnimationFrame(frame); frame = null; return tween; }
        };
        return tween;
      }
    };
    const backpack = {
      Name:'Backpack', ClassName:'Backpack',
      GetChildren:() => [...rt._tools],
      FindFirstChild:name => rt._tools.find(t => t.Name === name) || null,
      WaitForChild:name => Promise.resolve(rt._tools.find(t => t.Name === name) || null),
      GetDescendants:() => [...rt._tools]
    };
    const starterPack = {Name:'StarterPack',ClassName:'StarterPack',GetChildren:() => [...rt._tools]};
    const starterGui = { __isService: 'StarterGui' };

    // v7.0: Humanoid API local (ainda nao autoritativa no multiplayer).
    const healthListeners = new Set(), diedListeners = new Set(), respawnListeners = new Set();
    const makeHumanoidSignal = listeners => ({
      Connect(fn) {
        if (typeof fn !== 'function') throw new TypeError('Connect requer funcao');
        listeners.add(fn);
        return { Disconnect() { listeners.delete(fn); } };
      }
    });
    const emitHumanoid = (listeners, ...args) => {
      for (const fn of [...listeners]) {
        try { fn(...args); } catch (err) { console.error('[Humanoid event]', err); }
      }
    };
    const humanoid = {
      Name: 'Humanoid',
      ClassName: 'Humanoid',
      HealthChanged: makeHumanoidSignal(healthListeners),
      Died: makeHumanoidSignal(diedListeners),
      Respawned: makeHumanoidSignal(respawnListeners),
      TakeDamage(amount) {
        const n = Number(amount);
        if (!Number.isFinite(n) || n <= 0 || !rt.game.player || rt.game.player.dead) return;
        rt.game.damagePlayer(n);
      },
      Heal(amount) {
        const n = Number(amount);
        if (!Number.isFinite(n) || n <= 0 || !rt.game.player || rt.game.player.dead) return;
        rt.game.player.heal(n);
        rt.game._updateHealthBar();
      }
    };
    Object.defineProperty(humanoid, 'WalkSpeed', {
      get: () => rt.game.player?.serverWalkSpeed ?? rt.game._playerWalkSpeed ?? CONFIG.walkSpeed,
      set: value => {
        const speed = Number(value);
        if (Number.isFinite(speed)) rt.game._playerWalkSpeed = Math.max(0, speed);
      }
    });
    Object.defineProperties(humanoid, {
      Health: {
        get: () => rt.game.player?.health ?? 0,
        set: value => {
          const p = rt.game.player;
          if (!p || p.dead) return;
          const n = Number(value);
          if (!Number.isFinite(n)) throw new TypeError('Health deve ser numero');
          if (n <= p.health) rt.game.damagePlayer(p.health - Math.max(0, n));
          else { p.heal(n - p.health); rt.game._updateHealthBar(); }
        }
      },
      MaxHealth: {
        get: () => rt.game.player?.maxHealth ?? 100,
        set: value => {
          const p = rt.game.player;
          const n = Number(value);
          if (!p || !Number.isFinite(n) || n <= 0) throw new TypeError('MaxHealth deve ser positivo');
          p.maxHealth = Math.min(1000000, n);
          if (p.health > p.maxHealth) p.health = p.maxHealth;
          rt.game._updateHealthBar();
        }
      }
    });
    this._humanoidListeners = { healthListeners, diedListeners, respawnListeners, emitHumanoid };
    this._humanoid = humanoid;
    const localPlayer = {
      Name: 'Player',
      Backpack: backpack,
      Character: {
        Humanoid: humanoid,
        FindFirstChild: name => name === 'Humanoid' ? humanoid : null,
        WaitForChild: name => name === 'Humanoid' ? Promise.resolve(humanoid) : Promise.resolve(null),
        HumanoidRootPart: { get Position() { return playerPos(); } },
        get Position() { return playerPos(); }
      },
      get Position() { return playerPos(); }
    };
    const players = {
      LocalPlayer: localPlayer,
      GetLocalPlayer: () => localPlayer,
      GetPlayers: () => [localPlayer]
    };

    const workspace = {
      Name: 'Workspace',
      ClassName: 'Workspace',
      FindFirstChild(name, recursive = false) {
        const items = recursive ? this.GetDescendants() : this.GetChildren();
        return (this.Rigs||[]).find(c=>c.Name===name) || items.find(c => c.Name === name) || null;
      },
      WaitForChild(name) {
        const found = this.FindFirstChild(name);
        if (found) return found;
        throw new Error('WaitForChild: objeto não encontrado: ' + name);
      },
      GetChildren() {
        return [...(this.Rigs||[]),...rt.rootGroup.children.filter(c=>!(this.Rigs||[]).some(r=>r.Name===c.name)).map(c=>rt._wrapObjectNode(c)).filter(Boolean)];
      },
      GetDescendants() {
        const result = [];
        rt.rootGroup.traverse(c => {
          if (c !== rt.rootGroup) {
            const item = rt._wrapObjectNode(c);
            if (item) result.push(item);
          }
        });
        return result;
      },
      DestroyAll() {
        while (rt.rootGroup.children.length) {
          const c = rt.rootGroup.children[0];
          rt.rootGroup.remove(c);
          if (c.geometry) c.geometry.dispose();
          if (c.material) {
            if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
            else c.material.dispose();
          }
        }
      }
    };
    workspace.ClearAllChildren = () => {
      for (const child of [...rt.rootGroup.children]) rt._destroyObjectTree(child);
    };
    workspace.IsAncestorOf = obj => {
      let node = obj?.__threeObj || obj?.__mesh;
      while (node) { if (node === rt.rootGroup) return true; node = node.parent; }
      return false;
    };
    rt._attachHierarchySignals(workspace, rt.rootGroup);
    rt._workspaceApi = workspace;
    Object.defineProperty(workspace, 'PlayerPosition', { get: playerPos });
    workspace.GetPlayerPosition = playerPos;

    // v7.1: world raycast. Direction length is the maximum range.
    workspace.Raycast = (origin, direction, params={}) => {
      const v=x=>new THREE.Vector3(Number(x?.x)||0,Number(x?.y)||0,Number(x?.z)||0);
      const o=v(origin), d=v(direction), length=d.length();
      if(length<1e-8||!Number.isFinite(length))return null;
      d.normalize();
      const ray=new THREE.Raycaster(o,d,0,Math.min(length,10000));
      const ignored=new Set(params?.FilterDescendantsInstances||[]);
      const targets=[];
      game.scene.traverse(obj=>{
        if(!obj.isMesh||!obj.visible||!obj.geometry)return;
        if(obj===rt._toolHandleMesh||obj.parent===rt._toolHandleMesh)return;
        if(ignored.has(obj)||ignored.has(obj.name))return;
        targets.push(obj);
      });
      const hits=ray.intersectObjects(targets,false);
      for(const hit of hits){
        const obj=hit.object;
        if(obj.parent===game.player?.armR)return null;
        return {
          Instance:obj.userData?.instance||{Name:obj.name||'Part',ClassName:'Part'},
          Position:{x:hit.point.x,y:hit.point.y,z:hit.point.z},
          Normal:{x:hit.face?.normal?.x||0,y:hit.face?.normal?.y||0,z:hit.face?.normal?.z||0},
          Distance:hit.distance,
          Material:obj.material?.name||'Default'
        };
      }
      return null;
    };
    const authoredRigs=Array.isArray(game.gameRow?.data?.rigs)?game.gameRow.data.rigs:[];
    rt._authoredRigGroups=[];
    workspace.Rigs=authoredRigs.map((r,index)=>{
      const parts={};
      const group=new THREE.Group();
      group.name=String(r.name||'Rig');
      group.userData.scriptName=group.name;
      rt.rootGroup.add(group);
      rt._authoredRigGroups[index]=group;
      for(const [partName,data] of Object.entries(r.parts||{})){
        const width=Math.max(.05,Number(data.sx)||1);
        const height=Math.max(.05,Number(data.sy)||1);
        const depth=Math.max(.05,Number(data.sz)||1);
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(width,height,depth),new THREE.MeshStandardMaterial({color:data.color||'#aaaaaa'}));
        mesh.name=partName;
        mesh.position.set(Number(data.x)||0,Number(data.y)||0,Number(data.z)||0);
        mesh.rotation.set(THREE.MathUtils.degToRad(Number(data.rx)||0),THREE.MathUtils.degToRad(Number(data.ry)||0),THREE.MathUtils.degToRad(Number(data.rz)||0));
        mesh.castShadow=true;
        group.add(mesh);
        parts[partName]=rt._wrapPart(mesh);
      }
      const callbacks={Died:new Set(),HealthChanged:new Set(),MoveToFinished:new Set()};
      const signal=name=>({Connect(fn){if(typeof fn!=='function')throw new TypeError('Callback required');callbacks[name].add(fn);return {Disconnect(){callbacks[name].delete(fn);}};}});
      let maxHealth=Math.max(1,Number(r.humanoid?.MaxHealth)||100);
      let health=Math.max(0,Math.min(maxHealth,Number(r.humanoid?.Health??maxHealth)));
      let speed=Math.max(0,Number(r.humanoid?.WalkSpeed??16));
      let jumpPower=Math.max(0,Number(r.humanoid?.JumpPower??50));
      let destination=null;
      let movementTimer=null;
      const humanoid={ClassName:'Humanoid',Name:'Humanoid',Died:signal('Died'),HealthChanged:signal('HealthChanged'),MoveToFinished:signal('MoveToFinished'),
        TakeDamage(amount){this.Health=Math.max(0,health-Math.max(0,Number(amount)||0));},
        Heal(amount){this.Health=Math.min(maxHealth,health+Math.max(0,Number(amount)||0));},
        MoveTo(point){if(!point)return;destination=new THREE.Vector3(Number(point.x)||0,Number(point.y)||0,Number(point.z)||0);},
        Stop(){destination=null;},
        get Health(){return health;},set Health(value){const next=Math.max(0,Math.min(maxHealth,Number(value)||0));const previous=health;health=next;if(next!==previous)for(const fn of callbacks.HealthChanged)try{fn(next);}catch(e){console.error(e);}if(previous>0&&next===0){destination=null;for(const fn of callbacks.Died)try{fn();}catch(e){console.error(e);}}},
        get MaxHealth(){return maxHealth;},set MaxHealth(v){maxHealth=Math.max(1,Number(v)||1);this.Health=Math.min(health,maxHealth);},
        get WalkSpeed(){return speed;},set WalkSpeed(v){speed=Math.max(0,Number(v)||0);},
        get JumpPower(){return jumpPower;},set JumpPower(v){jumpPower=Math.max(0,Number(v)||0);}
      };
      const model={Name:group.name,ClassName:'Model',Humanoid:humanoid,Animations:{...r.animations},Parts:parts,
        FindFirstChild(name){return name==='Humanoid'?humanoid:parts[name]||null;},
        WaitForChild(name){return this.FindFirstChild(name)||Promise.reject(new Error('Missing child: '+name));},
        GetChildren(){return [humanoid,...Object.values(parts)];},
        get Position(){return {x:group.position.x,y:group.position.y,z:group.position.z};},
        set Position(v){group.position.set(Number(v?.x)||0,Number(v?.y)||0,Number(v?.z)||0);},
        Destroy(){destination=null;clearInterval(movementTimer);group.parent?.remove(group);workspace.Rigs=workspace.Rigs.filter(item=>item!==model);}
      };
      let last=performance.now();
      movementTimer=setInterval(()=>{const now=performance.now();const dt=Math.min(.1,(now-last)/1000);last=now;if(!rt.running||!destination||health<=0)return;const delta=destination.clone().sub(group.position);const distance=delta.length();if(distance<.08){destination=null;for(const fn of callbacks.MoveToFinished)try{fn(true);}catch(e){console.error(e);}return;}group.position.addScaledVector(delta.normalize(),Math.min(distance,speed*dt));},50);
      rt.timers.add(movementTimer);
      return model;
    });
    const animationService = {
      async LoadAnimation(id){
        const numeric=String(id).replace(/^markupia:\/\//,'');
        if(!/^\d+$/.test(numeric))throw new Error('Animation ID must be numeric');
        const {data,error}=await sb.from('animations').select('id,name,duration,keyframes').eq('id',numeric).single();
        if(error)throw new Error('Animation not found or inaccessible: '+error.message);
        return animationService.CreateTrack(data);
      },
      CreateTrack(animation){
        if(!animation||!Array.isArray(animation.keyframes))throw new Error('Invalid animation');
        const lastKeyTime=Math.max(0,...animation.keyframes.map(f=>Number(f?.time)||0));
        const track={Name:animation.name||'Animation',Length:Math.max(0.01,lastKeyTime),IsPlaying:false,TimePosition:0,Looped:false,Speed:1,_frames:animation.keyframes,_raf:0,_last:0,
          Play(){if(this.IsPlaying)return;const character=game.player;this._originalPose={};if(character){const joints={LeftArm:character.armL,RightArm:character.armR,LeftLeg:character.legL,RightLeg:character.legR,Head:character.headMesh,Torso:character.torsoGroup};for(const [name,obj] of Object.entries(joints))if(obj)this._originalPose[name]={q:obj.quaternion.clone(),p:obj.position.clone()};}this.TimePosition=0;this.IsPlaying=true;this._last=performance.now();animationService._apply(this._frames,0);const run=now=>{if(!this.IsPlaying)return;this.TimePosition+=(now-this._last)/1000*this.Speed;this._last=now;if(this.TimePosition>=this.Length){if(this.Looped)this.TimePosition%=this.Length;else{this.Stop();return;}}animationService._apply(this._frames,this.TimePosition);this._raf=requestAnimationFrame(run);};this._raf=requestAnimationFrame(run);},
          Stop(){this.IsPlaying=false;cancelAnimationFrame(this._raf);this.TimePosition=0;const character=game.player;const joints=character?{LeftArm:character.armL,RightArm:character.armR,LeftLeg:character.legL,RightLeg:character.legR,Head:character.headMesh,Torso:character.torsoGroup}:{};for(const [name,pose] of Object.entries(this._originalPose||{}))if(joints[name]){joints[name].quaternion.copy(pose.q);joints[name].position.copy(pose.p);}this._originalPose={};},
          AdjustSpeed(speed){const n=Number(speed);if(Number.isFinite(n)&&n>0)this.Speed=n;}
        };return track;
      },
      _apply(frames,t){
        const character=game.player;
        if(!character)return;
        const joints={LeftArm:character.armL,RightArm:character.armR,LeftLeg:character.legL,RightLeg:character.legR,Head:character.headMesh,Torso:character.torsoGroup};
        for(const [name,obj] of Object.entries(joints)){
          if(!obj)continue;
          const keys=frames.filter(f=>f.joints?.[name]).sort((a,b)=>a.time-b.time);
          if(!keys.length)continue;
          let a=keys[0],b=keys[keys.length-1];
          if(t<=a.time)b=a;else if(t>=b.time)a=b;else for(let i=0;i<keys.length-1;i++)if(keys[i].time<=t&&t<=keys[i+1].time){a=keys[i];b=keys[i+1];break;}
          const k=a===b?0:Math.max(0,Math.min(1,(t-a.time)/(b.time-a.time)));
          const q=new THREE.Quaternion(...a.joints[name].q).slerp(new THREE.Quaternion(...b.joints[name].q),k);
          obj.quaternion.copy(q);
          const pa=a.joints[name].p,pb=b.joints[name].p;
          if(Array.isArray(pa)&&pa.length===3&&Array.isArray(pb)&&pb.length===3){const center=new THREE.Vector3(...pa).lerp(new THREE.Vector3(...pb),k);
            // Studio keys use part centers; player arms/legs use top-edge pivots.
            // Convert the authored center to the actual animated joint pivot.
            if(name==='LeftArm'||name==='RightArm'||name==='LeftLeg'||name==='RightLeg'){
              center.add(new THREE.Vector3(0,1,0).applyQuaternion(q));
            }
            obj.position.copy(center);}
        }
      }
    };
    const RunService = {
      Name: 'RunService',
      ClassName: 'RunService',
      Heartbeat: new MarkupiaSignal(),
      IsClient: () => true,
      IsServer: () => false
    };
    rt._signals.add(RunService.Heartbeat);
    let lastHeartbeat = performance.now();
    const heartbeatId = setInterval(() => {
      if (!rt.running) return;
      const now = performance.now();
      RunService.Heartbeat.Fire(Math.min((now - lastHeartbeat) / 1000, 0.25));
      lastHeartbeat = now;
    }, 50);
    rt.timers.add(heartbeatId);
    const CollectionService = {
      Name: 'CollectionService',
      ClassName: 'CollectionService',
      _tags: new Map(),
      AddTag(instance, tag) {
        if (!instance || typeof tag !== 'string' || !tag) throw new TypeError('Invalid instance or tag');
        let tags = this._tags.get(instance);
        if (!tags) { tags = new Set(); this._tags.set(instance, tags); }
        tags.add(tag);
      },
      RemoveTag(instance, tag) { this._tags.get(instance)?.delete(tag); },
      HasTag(instance, tag) { return this._tags.get(instance)?.has(tag) || false; },
      GetTags(instance) { return [...(this._tags.get(instance) || [])]; },
      GetTagged(tag) { return [...this._tags].filter(([, tags]) => tags.has(tag)).map(([instance]) => instance); }
    };
    const attributeStore = new WeakMap();
    const attributeSignals = new WeakMap();
    const Attributes = {
      Set(instance, key, value) {
        if (!instance || typeof instance !== 'object') throw new TypeError('Instance required');
        if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) throw new TypeError('Invalid attribute name');
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) throw new TypeError('Attributes must be primitive values');
        if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Attribute must be finite');
        let values = attributeStore.get(instance);
        if (!values) { values = new Map(); attributeStore.set(instance, values); }
        const old = values.get(key);
        if (value === null) values.delete(key); else values.set(key, value);
        if (old !== value) attributeSignals.get(instance)?.get(key)?.Fire(value, old);
      },
      Get(instance, key) { return attributeStore.get(instance)?.get(key); },
      GetAll(instance) { return Object.fromEntries(attributeStore.get(instance) || []); },
      Changed(instance, key) {
        if (!instance || typeof instance !== 'object') throw new TypeError('Instance required');
        let signals = attributeSignals.get(instance);
        if (!signals) { signals = new Map(); attributeSignals.set(instance, signals); }
        if (!signals.has(key)) { const signal = new MarkupiaSignal(); signals.set(key, signal); rt._signals.add(signal); }
        return signals.get(key);
      }
    };
    const MathService = {
      Clamp(value, min, max) { return Math.min(Math.max(Number(value), Number(min)), Number(max)); },
      Lerp(a, b, alpha) { return Number(a) + (Number(b) - Number(a)) * Number(alpha); },
      Round(value, digits = 0) { const scale = 10 ** Math.max(0, Math.min(12, Number(digits) || 0)); return Math.round(Number(value) * scale) / scale; },
      Distance(a, b) { return Math.hypot((a?.x || 0) - (b?.x || 0), (a?.y || 0) - (b?.y || 0), (a?.z || 0) - (b?.z || 0)); },
      RandomInt(min, max) { const lo = Math.ceil(Number(min)), hi = Math.floor(Number(max)); if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) throw new RangeError('Invalid range'); return lo + Math.floor(Math.random() * (hi - lo + 1)); },
      Shuffle(items) { if (!Array.isArray(items)) throw new TypeError('Array required'); const copy = [...items]; for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy; },
      Choose(items) { if (!Array.isArray(items) || !items.length) return null; return items[Math.floor(Math.random() * items.length)]; }
    };
    const Debris = {
      AddItem(instance, lifetime = 5) {
        const seconds = Number(lifetime);
        if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Invalid lifetime');
        return task.delay(Math.min(seconds, 86400), () => {
          if (typeof instance?.Destroy === 'function') instance.Destroy();
          else if (instance?.__threeObj?.parent) instance.__threeObj.parent.remove(instance.__threeObj);
        });
      }
    };
    const HttpService = {
      JSONEncode(value) { return JSON.stringify(value); },
      JSONDecode(value) { return JSON.parse(value); },
      GenerateGUID() { return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }); },
      UrlEncode(value) { return encodeURIComponent(String(value)); },
      UrlDecode(value) { return decodeURIComponent(String(value)); }
    };
    const TextService = {
      Trim(value) { return String(value).trim(); },
      Split(value, delimiter = ' ') { return String(value).split(String(delimiter)); },
      StartsWith(value, prefix) { return String(value).startsWith(String(prefix)); },
      EndsWith(value, suffix) { return String(value).endsWith(String(suffix)); },
      Replace(value, search, replacement) { return String(value).split(String(search)).join(String(replacement)); }
    };
    const Color3 = {
      new(r = 1, g = 1, b = 1) { return {r: MathService.Clamp(r, 0, 1), g: MathService.Clamp(g, 0, 1), b: MathService.Clamp(b, 0, 1)}; },
      fromRGB(r, g, b) { return this.new(r / 255, g / 255, b / 255); },
      fromHex(hex) { const v = String(hex).replace(/^#/, ''); if (!/^[0-9a-f]{6}$/i.test(v)) throw new TypeError('Invalid hex color'); return this.fromRGB(parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)); }
    };
    const UDim2 = {
      new(xScale = 0, xOffset = 0, yScale = 0, yOffset = 0) { return { X: {Scale: Number(xScale), Offset: Number(xOffset)}, Y: {Scale: Number(yScale), Offset: Number(yOffset)} }; },
      fromScale(x, y) { return this.new(x, 0, y, 0); },
      fromOffset(x, y) { return this.new(0, x, 0, y); }
    };
    const ServerScriptService = Object.freeze({Name: 'ServerScriptService', ClassName: 'ServerScriptService', IsServerRuntimeAvailable: false});
    const ContextActionService = {
      _actions: new Map(),
      BindAction(name, callback, ...keys) { if (typeof name !== 'string' || typeof callback !== 'function') throw new TypeError('Invalid action'); this._actions.set(name, {callback, keys: keys.map(String)}); },
      UnbindAction(name) { this._actions.delete(name); }
    };
    const actionKeyHandler = event => {
      if (event.target?.closest?.('input,textarea,[contenteditable="true"]')) return;
      for (const [name, action] of ContextActionService._actions) if (action.keys.includes(event.code) || action.keys.includes(event.key)) {
        try { action.callback(name, event.type === 'keydown' ? 'Begin' : 'End', event); } catch (error) { console.error('[ContextActionService]', error); }
      }
    };
    window.addEventListener('keydown', actionKeyHandler);
    window.addEventListener('keyup', actionKeyHandler);
    rt._genericCleanup = () => { window.removeEventListener('keydown', actionKeyHandler); window.removeEventListener('keyup', actionKeyHandler); ContextActionService._actions.clear(); };
    const gameObj = {
      Workspace: workspace,
      AnimationService: animationService,
      ReplicatedStorage,
      Players: players,
      LocalPlayer: localPlayer,
      GetPlayerPosition: playerPos,
      GetService(name) {
        if (name === 'Workspace') return workspace;
        if (name === 'RunService') return RunService;
        if (name === 'MathService') return MathService;
        if (name === 'Debris') return Debris;
        if (name === 'HttpService') return HttpService;
        if (name === 'TextService') return TextService;
        if (name === 'Attributes') return Attributes;
        if (name === 'ContextActionService') return ContextActionService;
        if (name === 'ServerScriptService') return ServerScriptService;
        if (name === 'CollectionService') return CollectionService;
        if (name === 'AnimationService') return animationService;
        if (name === 'ReplicatedStorage') return ReplicatedStorage;
        if (name === 'TweenService') return TweenService;
        if (name === 'Players') return players;
        if (name === 'StarterGui') return starterGui;
        if (name === 'Backpack') return backpack;
        if (name === 'StarterPack') return starterPack;
        if (name === 'StarterPlayer') return {Name:'StarterPlayer',ClassName:'StarterPlayer',CharacterWalkSpeed:CONFIG.walkSpeed,CharacterJumpPower:CONFIG.jumpPower};
        if (name === 'ReplicatedFirst') return {Name:'ReplicatedFirst',ClassName:'ReplicatedFirst',IsLoaded:()=>rt.running};
        if (name === 'ServerStorage') return null;
        if (name === 'Lighting') return { __isService: 'Lighting' };
        throw new Error('Service not found: ' + name);
      }
    };
    Object.defineProperty(gameObj, 'PlayerPosition', { get: playerPos });

    const fmt = (v) => {
      if (v == null) return String(v);
      if (typeof v === 'object') {
        if (typeof v.x === 'number' && typeof v.y === 'number')
          return `(${v.x}, ${v.y}, ${v.z})`;
        try { return JSON.stringify(v); } catch { return '[object]'; }
      }
      return String(v);
    };
    const print = (...args) => console.log('[script]', ...args.map(fmt));
    const warn  = (...args) => console.warn('[script]', ...args.map(fmt));

    const wait = (secs) => new Promise((resolve, reject) => {
      if (!rt.running) return reject(rt._stopError());
      let tid = null;
      const cancel = () => {
        if (tid !== null) { clearTimeout(tid); tid = null; }
        rt.waiters.delete(cancel);
        reject(rt._stopError());
      };
      rt.waiters.add(cancel);
      tid = setTimeout(() => {
        rt.waiters.delete(cancel);
        tid = null;
        if (rt.running) resolve(); else reject(rt._stopError());
      }, Math.max(0, (+secs || 0) * 1000));
    });

    const spawn = (fn) => {
      Promise.resolve().then(() => {
        if (rt.running) return fn();
      }).catch(e => {
        if (e && e.name === 'ScriptStopped') return;
        console.error('[spawn]', e);
      });
    };

    const task = {
      wait,
      cancel(handle) {
        if (!rt.timers.has(handle)) return false;
        clearTimeout(handle);
        clearInterval(handle);
        rt.timers.delete(handle);
        return true;
      },
      spawn,
      defer: spawn,
      delay: (s, fn) => {
        const id = setTimeout(() => {
          rt.timers.delete(id);
          if (rt.running) { try { fn(); } catch (e) { console.error(e); } }
        }, (+s || 0) * 1000);
        rt.timers.add(id);
        return id;
      }
    };

    return {
      workspace,
      game: gameObj,
      ReplicatedStorage,
      Color3,
      UDim2,
      Instance,
      Signal: { new: () => { const signal = new MarkupiaSignal(); rt._signals.add(signal); return signal; } },
      print,
      warn,
      wait,
      spawn,
      task,
      Vector3: { new: (x, y, z) => ({ x: +x || 0, y: +y || 0, z: +z || 0 }) },
      CFrame:  { new: (x, y, z) => ({ x: +x || 0, y: +y || 0, z: +z || 0 }) },
      getPlayerPosition: playerPos
    };
  }

  _getRemoteEvent(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(name))
      throw new Error('RemoteEvent name must contain 1-64 letters, digits, dots, underscores or hyphens');
    if (this._remoteEvents.has(name)) return this._remoteEvents.get(name);
    const rt = this;
    const listeners = new Set();
    const remote = {
      ClassName: 'RemoteEvent',
      Name: name,
      OnClientEvent: {
        Connect(callback) {
          if (typeof callback !== 'function') throw new TypeError('Connect requires a function');
          if (!rt.running) throw rt._stopError();
          listeners.add(callback);
          return { Disconnect() { listeners.delete(callback); } };
        }
      },
      FireServer(data) {
        if (!rt.running) return false;
        return rt.game.network?.sendRemote(name, data) ?? false;
      },
      _dispatch(detail) {
        for (const callback of [...listeners]) {
          try { callback(detail.data, detail.sender, detail.trusted); }
          catch (err) { console.error('[RemoteEvent callback]', name, err); }
        }
      },
      _clear() { listeners.clear(); }
    };
    this._remoteEvents.set(name, remote);
    return remote;
  }

  _createInstance(cls, parent) {
    const rt = this;

    if (cls === 'Part' || cls === 'Wedge' || cls === 'CornerWedge'
        || cls === 'Sphere' || cls === 'Cylinder') {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(4, 1, 2),
        new THREE.MeshStandardMaterial({ color: 0xa3a2a5, roughness: 0.55 })
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.set(0, 5, 0);
      mesh.userData.scriptName = cls;
      mesh.userData.partKind = cls;
      mesh.userData.__touchHandlers = new Set();
      mesh.userData.__clickHandlers = new Set();
      rt._interactiveParts.add(mesh);

      const parentObj = parent?.__threeObj || parent?.__mesh || rt.rootGroup;
      const wrapped = this._wrapPart(mesh);
      rt._reparentObject(mesh, parentObj);
      return wrapped;
    }

    if (cls === 'Folder') {
      const group = new THREE.Group();
      group.userData.scriptName = 'Folder';
      const wrapped = this._wrapFolder(group);
      rt._reparentObject(group, parent?.__threeObj || parent?.__mesh || rt.rootGroup);
      return wrapped;
    }

    if (cls === 'ScreenGui') {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
      rt.guiLayer.appendChild(el);

      const wrap = {
        __isGui: true,
        __isScreenGui: true,
        _el: el,
        Destroy: () => { if (el.parentNode) el.parentNode.removeChild(el); }
      };
    Object.defineProperty(wrap, 'Name', {
        get: () => wrap._name || 'ScreenGui',
        set: v => { wrap._name = String(v); }
      });
      Object.defineProperty(wrap, 'ClassName', { get: () => 'ScreenGui' });
      return wrap;
    }

    if (cls === 'Frame' || cls === 'TextLabel' || cls === 'TextButton') {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;overflow:hidden';

      if (cls === 'Frame') {
        el.style.pointerEvents = 'auto';
      } else if (cls === 'TextLabel') {
        el.style.pointerEvents = 'none';
        el.style.display = 'flex';
        el.style.alignItems = 'center';
        el.style.justifyContent = 'center';
      } else if (cls === 'TextButton') {
        el.style.pointerEvents = 'auto';
        el.style.cursor = 'pointer';
        el.style.display = 'flex';
        el.style.alignItems = 'center';
        el.style.justifyContent = 'center';
      }

      let parentEl = rt.guiLayer;
      if (parent && parent._el) parentEl = parent._el;
      parentEl.appendChild(el);

      const wrapped = this._wrapGui(cls, el);

      if (cls === 'TextButton') {
        const handlers = [];
        el.addEventListener('click', () => {
          for (const h of handlers) { try { h(); } catch (e) { console.error(e); } }
        });
        Object.defineProperty(wrapped, 'Activated', {
          get: () => ({
            Connect: (fn) => { handlers.push(fn); return { Disconnect: () => {} }; },
            Once: (fn) => { handlers.push(fn); return { Disconnect: () => {} }; }
          })
        });
      }

      return wrapped;
    }

    return {
      Name: cls,
      ClassName: cls,
      Destroy: () => {}
    };
  }

  _wrapObjectNode(node) {
    if (!node || node === this.rootGroup) return this._workspaceApi || null;
    if (node.isMesh) return this._wrapPart(node);
    if (node.isGroup) return this._wrapFolder(node);
    return null;
  }

  _attachHierarchySignals(wrap, node) {
    if (!node.userData.__hierarchySignals) {
      node.userData.__hierarchySignals = Object.create(null);
    }
    const signals = node.userData.__hierarchySignals;
    const makeSignal = name => {
      if (!signals[name]) signals[name] = new Set();
      return {
        Connect(fn) {
          if (typeof fn !== 'function') throw new TypeError('Connect requer função');
          signals[name].add(fn);
          return { Disconnect() { signals[name].delete(fn); } };
        },
        Once(fn) {
          const connection = this.Connect((...args) => { connection.Disconnect(); fn(...args); });
          return connection;
        }
      };
    };
    for (const name of ['ChildAdded', 'ChildRemoved', 'DescendantAdded', 'DescendantRemoving', 'AncestryChanged', 'Destroying']) {
      Object.defineProperty(wrap, name, { configurable: true, get: () => makeSignal(name) });
    }
    wrap.WaitForChild = (name, timeout) => {
      const existing = wrap.FindFirstChild(name);
      if (existing) return Promise.resolve(existing);
      return new Promise(resolve => {
        let done = false, timer = null;
        const connection = wrap.ChildAdded.Connect(child => {
          if (!done && child.Name === name) {
            done = true;
            connection.Disconnect();
            if (timer !== null) clearTimeout(timer);
            resolve(child);
          }
        });
        if (timeout !== undefined) {
          const seconds = Number(timeout);
          if (!Number.isFinite(seconds) || seconds < 0) { connection.Disconnect(); throw new TypeError('Timeout inválido'); }
          timer = setTimeout(() => {
            if (done) return;
            done = true; connection.Disconnect(); resolve(null);
          }, seconds * 1000);
        }
      });
    };
  }

  _emitHierarchy(node, event, ...args) {
    const handlers = node?.userData?.__hierarchySignals?.[event];
    if (!handlers) return;
    for (const fn of [...handlers]) { try { fn(...args); } catch(e) { console.error('[hierarchy]', e); } }
  }

  _reparentObject(node, parent) {
    const previous = node.parent;
    if (previous === parent) return;
    const descendants = [];
    node.traverse(n => { if (n !== node) descendants.push(n); });
    const before = [];
    for (let p = previous; p; p = p.parent) before.push(p);
    const after = [];
    for (let p = parent; p; p = p.parent) after.push(p);
    const object = this._wrapObjectNode(node);
    const all = [node, ...descendants];
    if (previous) this._emitHierarchy(previous, 'ChildRemoved', object);
    for (const ancestor of before) for (const item of all)
      this._emitHierarchy(ancestor, 'DescendantRemoving', this._wrapObjectNode(item));
    if (parent) parent.add(node);
    else if (previous) previous.remove(node);
    if (parent) this._emitHierarchy(parent, 'ChildAdded', object);
    for (const ancestor of after) for (const item of all)
      this._emitHierarchy(ancestor, 'DescendantAdded', this._wrapObjectNode(item));
    for (const item of all)
      this._emitHierarchy(item, 'AncestryChanged', this._wrapObjectNode(item), this._wrapObjectNode(item.parent));
  }

  _destroyObjectTree(node) {
    if (!node || node === this.rootGroup || node.userData.__destroyed) return;
    const nodes = [];
    node.traverse(item => nodes.push(item));
    for (const item of nodes) this._emitHierarchy(item, 'Destroying');
    if (node.parent) this._reparentObject(node, null);
    for (const item of nodes.reverse()) {
      item.userData.__destroyed = true;
      if (item.isMesh) {
        this._interactiveParts.delete(item);
        item.userData.__touchHandlers?.clear();
        item.userData.__clickHandlers?.clear();
        if (item.geometry) item.geometry.dispose();
        const materials = Array.isArray(item.material) ? item.material : [item.material];
        for (const material of materials) if (material?.dispose) material.dispose();
        this._partWrap.delete(item);
      }
      for (const handlers of Object.values(item.userData.__hierarchySignals || {})) handlers.clear();
      if (item.parent) item.parent.remove(item);
      if (item.userData.__scriptFolderWrap) delete item.userData.__scriptFolderWrap;
    }
  }

  _cloneObjectTree(source) {
    if (!source || source === this.rootGroup || source.userData.__destroyed) throw new Error('Clone: objeto inválido');
    const cloneNode = original => {
      let copy;
      if (original.isMesh) {
        copy = new THREE.Mesh(original.geometry.clone(), Array.isArray(original.material)
          ? original.material.map(m => m.clone()) : original.material.clone());
        copy.castShadow = original.castShadow;
        copy.receiveShadow = original.receiveShadow;
        copy.userData.__touchHandlers = new Set();
        copy.userData.__clickHandlers = new Set();
        this._interactiveParts.add(copy);
      } else copy = new THREE.Group();
      copy.position.copy(original.position);
      copy.rotation.copy(original.rotation);
      copy.scale.copy(original.scale);
      copy.visible = original.visible;
      copy.userData.scriptName = original.userData.scriptName;
      copy.userData.partKind = original.userData.partKind;
      // Clones are local until the creator explicitly enables replication.
      copy.userData.__replicated = false;
      for (const child of original.children) copy.add(cloneNode(child));
      return copy;
    };
    return this._wrapObjectNode(cloneNode(source));
  }

  _attachHierarchy(wrap, node) {
    const rt = this;
    const resolveParent = value => {
      if (value === null) return null;
      if (value === rt._workspaceApi) return rt.rootGroup;
      if (value?.__threeObj) return value.__threeObj;
      if (value?.__mesh) return value.__mesh;
      throw new TypeError('Parent deve ser Workspace, Part, Folder ou null');
    };
    Object.defineProperty(wrap, 'Parent', {
      configurable: true,
      get: () => rt._wrapObjectNode(node.parent),
      set: value => {
        if (node.userData.__destroyed) throw new Error('Instância destruída');
        if (value === wrap) throw new Error('Parent circular');
        const parent = resolveParent(value);
        if (parent) {
          for (let cur = parent; cur; cur = cur.parent) if (cur === node) throw new Error('Parent circular');
          rt._reparentObject(node, parent);
        } else if (node.parent) rt._reparentObject(node, null);
      }
    });
    wrap.GetChildren = () => node.children.map(child => rt._wrapObjectNode(child)).filter(Boolean);
    wrap.GetDescendants = () => {
      const result = [];
      node.traverse(child => { if (child !== node) {
        const obj = rt._wrapObjectNode(child);
        if (obj) result.push(obj);
      }});
      return result;
    };
    wrap.FindFirstChild = (name, recursive = false) =>
      (recursive ? wrap.GetDescendants() : wrap.GetChildren()).find(child => child.Name === name) || null;
    wrap.WaitForChild = (name) => {
      const found = wrap.FindFirstChild(name);
      if (found) return found;
      throw new Error('WaitForChild: objeto não encontrado: ' + name);
    };
    this._attachHierarchySignals(wrap, node);
    wrap.IsDescendantOf = ancestor => {
      const target = resolveParent(ancestor);
      for (let cur = node.parent; cur; cur = cur.parent) if (cur === target) return true;
      return false;
    };
    wrap.IsAncestorOf = descendant => {
      const target = resolveParent(descendant);
      for (let cur = target?.parent; cur; cur = cur.parent) if (cur === node) return true;
      return false;
    };
    wrap.ClearAllChildren = () => {
      for (const child of [...node.children]) rt._destroyObjectTree(child);
    };
    wrap.Clone = () => rt._cloneObjectTree(node);
    wrap.Destroy = () => rt._destroyObjectTree(node);
    wrap.IsA = cls => wrap.ClassName === cls || (cls === 'BasePart' && !!wrap.__isPart) || (cls === 'Instance');
    return wrap;
  }

  _wrapPart(mesh) {
    if (this._partWrap.has(mesh)) return this._partWrap.get(mesh);

    const wrap = { __isPart: true, __mesh: mesh };

      const changedHandlers = new Set();
    const propertyHandlers = new Map();
    const signal = handlers => ({
      Connect(fn) {
        if (typeof fn !== 'function') throw new TypeError('Callback necessário');
        handlers.add(fn);
        return { Disconnect() { handlers.delete(fn); } };
      }
    });
    wrap.Changed = signal(changedHandlers);
    wrap.GetPropertyChangedSignal = property => {
      if (!propertyHandlers.has(property)) propertyHandlers.set(property, new Set());
      return signal(propertyHandlers.get(property));
    };
    const notify = property => {
      for (const fn of [...changedHandlers]) { try { fn(property); } catch(e) { console.error(e); } }
      for (const fn of [...(propertyHandlers.get(property) || [])]) { try { fn(); } catch(e) { console.error(e); } }
    };

    Object.defineProperty(wrap, 'Name', {
      get: () => mesh.userData.scriptName || 'Part',
      set: v => { mesh.userData.scriptName = String(v); notify('Name'); }
    });
    Object.defineProperty(wrap, 'ClassName', {
      get: () => mesh.userData.partKind || 'Part'
    });
    Object.defineProperty(wrap, 'Position', {
      get: () => ({ x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }),
      set: v => { if (v) { mesh.position.set(+v.x || 0, +v.y || 0, +v.z || 0); if (mesh.userData.__physicsBox) { const box = mesh.userData.__physicsBox; const center = box.getCenter(new THREE.Vector3()); box.translate(mesh.position.clone().sub(center)); if(box._obb)box._obb.position={x:mesh.position.x,y:mesh.position.y,z:mesh.position.z}; mesh.userData.__physicsWorld?.refreshBoxes(); } this._queuePartSync(mesh); notify('Position'); } }
    });
    Object.defineProperty(wrap, 'Size', {
      get: () => {
        const p = mesh.geometry?.parameters;
        if (!p) return { x: 1, y: 1, z: 1 };
        return {
          x: p.width  ?? (p.radius ? p.radius * 2 : 1),
          y: p.height ?? 1,
          z: p.depth  ?? (p.radius ? p.radius * 2 : 1)
        };
      },
      set: v => {
        if (!v) return;
        const old = mesh.geometry;
        mesh.geometry = new THREE.BoxGeometry(+v.x || 1, +v.y || 1, +v.z || 1);
        if (old) old.dispose();
        const pb = mesh.userData.__physicsBox;
        if (pb) {
          const dims = computeRotatedAABB(+v.x || 1, +v.y || 1, +v.z || 1,
            THREE.MathUtils.radToDeg(mesh.rotation.x), THREE.MathUtils.radToDeg(mesh.rotation.y), THREE.MathUtils.radToDeg(mesh.rotation.z));
          pb.min.set(mesh.position.x-dims.sx/2, mesh.position.y-dims.sy/2, mesh.position.z-dims.sz/2);
          pb.max.set(mesh.position.x+dims.sx/2, mesh.position.y+dims.sy/2, mesh.position.z+dims.sz/2);
          if(pb._obb)pb._obb.size={x:Math.max(.05,Math.abs(+v.x||1)),y:Math.max(.05,Math.abs(+v.y||1)),z:Math.max(.05,Math.abs(+v.z||1))};
          if(pb._meshOBB){pb._meshOBB.hx=(+v.x||1)/2;pb._meshOBB.hz=(+v.z||1)/2;}
          mesh.userData.__physicsWorld?.refreshBoxes();
        }
        this._queuePartSync(mesh); notify('Size');
      }
    });
    Object.defineProperty(wrap, 'Rotation', {
      get: () => ({
        x: THREE.MathUtils.radToDeg(mesh.rotation.x),
        y: THREE.MathUtils.radToDeg(mesh.rotation.y),
        z: THREE.MathUtils.radToDeg(mesh.rotation.z)
      }),
      set: v => {
        if (!v) return;
        mesh.rotation.set(
          THREE.MathUtils.degToRad(+v.x || 0),
          THREE.MathUtils.degToRad(+v.y || 0),
          THREE.MathUtils.degToRad(+v.z || 0)
        );
        const physicsBox = mesh.userData.__physicsBox;
        if (physicsBox) {
          const params = mesh.geometry?.parameters || {};
          const sx = (params.width ?? (params.radius ? params.radius * 2 : 1)) * Math.abs(mesh.scale.x);
          const sy = (params.height ?? 1) * Math.abs(mesh.scale.y);
          const sz = (params.depth ?? (params.radius ? params.radius * 2 : 1)) * Math.abs(mesh.scale.z);
          const bounds = computeRotatedAABB(
            sx, sy, sz,
            THREE.MathUtils.radToDeg(mesh.rotation.x),
            THREE.MathUtils.radToDeg(mesh.rotation.y),
            THREE.MathUtils.radToDeg(mesh.rotation.z)
          );
          physicsBox.min.set(mesh.position.x - bounds.sx / 2, mesh.position.y - bounds.sy / 2, mesh.position.z - bounds.sz / 2);
          physicsBox.max.set(mesh.position.x + bounds.sx / 2, mesh.position.y + bounds.sy / 2, mesh.position.z + bounds.sz / 2);
          physicsBox._obb={position:{x:mesh.position.x,y:mesh.position.y,z:mesh.position.z},
            size:{x:sx,y:sy,z:sz},rotation:{x:THREE.MathUtils.radToDeg(mesh.rotation.x),
              y:THREE.MathUtils.radToDeg(mesh.rotation.y),z:THREE.MathUtils.radToDeg(mesh.rotation.z)}};
          delete physicsBox._meshOBB;
          mesh.userData.__physicsWorld?.refreshBoxes();
        }
        this._queuePartSync(mesh); notify('Rotation');
      }
    });
    Object.defineProperty(wrap, 'Color', {
      get: () => '#' + mesh.material.color.getHexString(),
      set: v => {
        if (!v) return;
        if (typeof v === 'string') mesh.material.color.set(v);
        else if (typeof v === 'number') mesh.material.color.setHex(v);
        this._queuePartSync(mesh); notify('Color');
      }
    });
    Object.defineProperty(wrap, 'Transparency', {
      get: () => 1 - (mesh.material.opacity ?? 1),
      set: v => {
        const t = Math.max(0, Math.min(1, +v || 0));
        mesh.material.transparent = t > 0;
        mesh.material.opacity = 1 - t;
        mesh.material.needsUpdate = true;
        this._queuePartSync(mesh); notify('Transparency');
      }
    });
    Object.defineProperty(wrap, 'Replicated', {
      get: () => !!mesh.userData.__replicated,
      set: v => { mesh.userData.__replicated = !!v; if (v) this._queuePartSync(mesh); }
    });
    Object.defineProperty(wrap, 'Anchored',   { get: () => true,  set: () => {} });
    Object.defineProperty(wrap, 'CanCollide', { get: () => false, set: () => {} });
    Object.defineProperty(wrap, 'CastShadow', {
      get: () => mesh.castShadow,
      set: v => { mesh.castShadow = !!v; }
    });

    wrap.Destroy = () => {
      this._interactiveParts.delete(mesh);
      if (mesh.parent) this._reparentObject(mesh, null);
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose());
        else mesh.material.dispose();
      }
    };
    const makeSignal = (handlers) => ({
      Connect(fn) {
        if (typeof fn !== 'function') throw new TypeError('Connect requires a function');
        handlers.add(fn);
        return { Disconnect() { handlers.delete(fn); } };
      }
    });
    Object.defineProperty(wrap, 'Touched', { get: () => makeSignal(mesh.userData.__touchHandlers) });
    Object.defineProperty(wrap, 'ClickDetector', { get: () => ({
      MouseClick: makeSignal(mesh.userData.__clickHandlers)
    }) });
    wrap.MoveTo = (x, y, z) => {
      if (x && typeof x === 'object') mesh.position.set(+x.x || 0, +x.y || 0, +x.z || 0);
      else mesh.position.set(+x || 0, +y || 0, +z || 0);
      this._queuePartSync(mesh);
    };

    this._partWrap.set(mesh, wrap);
    this._attachHierarchy(wrap, mesh);
    return wrap;
  }

  _wrapFolder(group) {
    if (group.userData.__scriptFolderWrap) return group.userData.__scriptFolderWrap;
    const wrap = { __isFolder: true, __threeObj: group, ClassName: 'Folder' };
    Object.defineProperty(wrap, 'Name', {
      get: () => group.userData.scriptName || 'Folder',
      set: v => { group.userData.scriptName = String(v); }
    });
    wrap.Destroy = () => { if (group.parent) this._reparentObject(group, null); };
    group.userData.__scriptFolderWrap = wrap;
    this._attachHierarchy(wrap, group);
    return wrap;
  }

  _wrapGui(cls, el) {
    if (this._guiWrap.has(el)) return this._guiWrap.get(el);

    const wrap = {
      __isGui: true,
      _el: el,
      _props: {
        Size: { x: 200, y: 60 },
        Position: { x: 0, y: 0 },
        BackgroundColor: cls === 'TextLabel' ? 'transparent'
          : (cls === 'TextButton' ? '#4a7ab8' : '#2a2a2a'),
        BackgroundTransparency: cls === 'TextLabel' ? 1 : 0,
        Text: '',
        TextColor: '#ffffff',
        TextSize: 18,
        Visible: true
      }
    };

    const parseColor = (c) => {
      if (typeof c !== 'string') return null;
      if (c.startsWith('#')) {
        let hex = c.slice(1);
        if (hex.length === 3) hex = hex[0]+hex[0]+hex[1]+hex[1]+hex[2]+hex[2];
        return {
          r: parseInt(hex.slice(0,2),16),
          g: parseInt(hex.slice(2,4),16),
          b: parseInt(hex.slice(4,6),16)
        };
      }
      return null;
    };

    const applyStyle = () => {
      const p = wrap._props;
      el.style.width  = p.Size.x + 'px';
      el.style.height = p.Size.y + 'px';
      el.style.left   = p.Position.x + 'px';
      el.style.top    = p.Position.y + 'px';

      const alpha = 1 - (p.BackgroundTransparency || 0);
      const rgb = parseColor(p.BackgroundColor);
      if (rgb && alpha > 0) {
        el.style.background = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
      } else {
        el.style.background = 'transparent';
      }

      el.style.display = p.Visible ? 'flex' : 'none';

      if (cls === 'TextLabel' || cls === 'TextButton') {
        el.textContent = p.Text || '';
        el.style.color = p.TextColor || '#fff';
        el.style.fontSize = (p.TextSize || 18) + 'px';
      }
    };

    wrap._applyStyle = applyStyle;

    Object.defineProperty(wrap, 'Name', {
      get: () => wrap._name || cls,
      set: v => { wrap._name = String(v); }
    });
    Object.defineProperty(wrap, 'ClassName', { get: () => cls });
    Object.defineProperty(wrap, 'Size', {
      get: () => ({ x: wrap._props.Size.x, y: wrap._props.Size.y, z: 0 }),
      set: v => {
        if (!v) return;
        wrap._props.Size.x = +v.x || 0;
        wrap._props.Size.y = +v.y || 0;
        applyStyle();
      }
    });
    Object.defineProperty(wrap, 'Position', {
      get: () => ({ x: wrap._props.Position.x, y: wrap._props.Position.y, z: 0 }),
      set: v => {
        if (!v) return;
        wrap._props.Position.x = +v.x || 0;
        wrap._props.Position.y = +v.y || 0;
        applyStyle();
      }
    });

    ['BackgroundColor','BackgroundTransparency','Text','TextColor','TextSize','Visible']
      .forEach(k => {
        Object.defineProperty(wrap, k, {
          get: () => wrap._props[k],
          set: v => { wrap._props[k] = v; applyStyle(); }
        });
      });

    wrap.Destroy = () => { if (el.parentNode) el.parentNode.removeChild(el); };

    applyStyle();
    this._guiWrap.set(el, wrap);
    return wrap;
  }
}

/* ============================================================
   REMOTE PLAYER
   ============================================================ */
class RemotePlayer {
  constructor(info) {
    this.id = info.id;
    this.name = info.name;
    this.isNPC = !!info.npc;
    this.isAdm = !!info.is_adm;
    this.colors = normalizeAvatarColors(info.avatar_colors || NOOB_COLORS);
    this.equippedItems = info.equipped_items || null;

    this.character = new Character({
      name: info.name,
      colors: this.colors,
      equippedItems: this.equippedItems,
      isLocal: false,
      subtitle: this.isNPC ? 'NPC' : (this.isAdm ? 'ADM' : 'ONLINE'),
      subtitleColor: this.isNPC ? '#8ac6ff' : (this.isAdm ? '#ff3b3b' : '#6fe36f')
    });

    this.character.setPosition(info.x, info.y, info.z);
    this.character.setYaw(info.yaw || 0);
    this.character.group.userData.playerId = info.id;

    this.targetPos = new THREE.Vector3(info.x, info.y, info.z);
    this.targetYaw = info.yaw || 0;
    this.hSpeed = 0;
    this.vy = 0;
    this.grounded = true;

    this.health = this.character.maxHealth;
    this.dead = false;
    this._wasDead = false;

    this.character.loadEquipment().catch(e => console.warn('[remote] equip load failed', e));
  }

  applyState(s) {
    this.targetPos.set(s.x, s.y, s.z);
    this.targetYaw = s.yaw;
    this.hSpeed = s.hs || 0;
    this.vy = typeof s.vy === 'number' ? s.vy : 0;
    this.grounded = s.g !== false;
    if (typeof s.hp === 'number') this.health = s.hp;
    if (typeof s.dead === 'boolean') this.dead = s.dead;
  }

  applyEquipUpdate(equippedItems) {
    this.equippedItems = equippedItems;
    if (this.character) {
      this.character.equippedItems = equippedItems;
      this.character.loadEquipment({ force: true })
        .catch(e => console.warn('[remote] reload equip falhou', e));
    }
  }

  update(dt) {
    const c = this.character, body = c.body;

    if (this.dead) {
      if (!this._wasDead) {
        c.setVisible(false);
        this._wasDead = true;
      }
      return;
    } else {
      if (this._wasDead) {
        this._wasDead = false;
        c.body.pos.copy(this.targetPos);
        c.group.position.copy(this.targetPos);
        c.setVisible(true);
      }
    }

    const k = 1 - Math.exp(-16 * dt);
    body.pos.lerp(this.targetPos, k);
    c.targetYaw = this.targetYaw;
    body.grounded = this.grounded;
    body.vel.y = this.vy;
    body.vel.x = Math.sin(c.visualYaw) * this.hSpeed;
    body.vel.z = Math.cos(c.visualYaw) * this.hSpeed;
    c.updateVisual(dt, this.hSpeed);
  }

  dispose(scene) {
    if (this.character?.dispose) try { this.character.dispose(); } catch {}
    scene.remove(this.character.group);
  }
}

/* ============================================================
   NETWORK
   ============================================================ */
class Network {
  constructor(game) {
    this.game = game;
    this.ws = null;
    this.id = null;
    this.connected = false;
    this.remotePlayers = new Map();
    this.sendTimer = 0;
    this.sendInterval = 0.05;
    this.username = 'Player';
    this.avatar_colors = null;
    this.equipped_items = null;
    this.isAdm = false;
    this.room = 'default';
    this.userId = null;
    this.reconnectTimer = 0;
    this.shouldReconnect = true;
    this.onStatusChange = null;
    this.kicked = false;
    this.ghostIds = new Set();

    this.accessToken = null;
    this._refreshAttempted = false;
    
    // Novas propriedades para balanceamento de carga
    this.serverQueue = [];
    this.currentServer = null;
    this._isConnecting = false;
  }

    async connect() {
    if (this._isConnecting) return;
    this._isConnecting = true;

    this._setStatus('connecting');
    this.game.chat.addMessage('SYSTEM', 'Fetching servers...', '#8ac6ff');

    // Agora esperamos o Supabase responder
    const servers = await getAvailableServers();
    this._isConnecting = false;

    if (!servers || !servers.length) {
      this._setStatus('error');
      this.game._showFatalError('No servers configured.');
      return;
    }

    if (servers.length === 1) {
      this.serverQueue = [...servers];
      this._tryNextServer();
      return;
    }

    this.game.chat.addMessage('SYSTEM', 'Pinging servers...', '#8ac6ff');

    // Testa a latência de todos os servidores
    const results = await Promise.all(servers.map(async (s) => {
      const ping = await checkLatency(s);
      return { server: s, ping };
    }));

    // Ordena do mais rápido para o mais lento
    results.sort((a, b) => a.ping - b.ping);
    
    // Filtra servidores que estão totalmente offline (ping infinito)
    const onlineServers = results.filter(r => r.ping !== Infinity);
    
    if (onlineServers.length === 0) {
       // Se nenhum respondeu, tenta todos de qualquer forma
       this.serverQueue = results.map(r => r.server);
    } else {
       this.serverQueue = onlineServers.map(r => r.server);
    }
    
    const pingsStr = results.map(r => `${r.server.split('.')[0]}: ${r.ping === Infinity ? 'Offline' : r.ping.toFixed(0)+'ms'}`).join(' | ');
    console.log('[network] Latencies:', pingsStr);
    this.game.chat.addMessage('SYSTEM', 'Latencies: ' + pingsStr, '#8ac6ff');

    this._tryNextServer();
  }

  _tryNextServer() {
    if (this.serverQueue.length === 0) {
      this._setStatus('error');
      this.game._showFatalError('No servers available.');
      return;
    }
    const host = this.serverQueue.shift();
    this.serverQueue.push(host); // Coloca no fim da fila para tentar de novo depois
    this._startConnection(host);
  }

  _startConnection(host) {
    this.currentServer = host;
    this.game.hud.setConnection('connecting');
    
    const proto = getServerProtocol(host);
    const url = `${proto}//${host}/ws`;
    console.log('[network] Connecting to', url);

    try { this.ws = new WebSocket(url); }
    catch { this._setStatus('error'); this._tryNextServer(); return; }

    let connectedSuccessfully = false;

    this.ws.onopen = () => {
      connectedSuccessfully = true;
      this.connected = true;
      this._setStatus('online');
      console.log('[network] WebSocket opened:', url);
      if(!this.game._initialWorldSnapshot)this.game._spawnStartedAt=performance.now();
      this._sendJoin();
    };

    this.ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      this._handle(msg);
    };

    this.ws.onerror = () => {};

    this.ws.onclose = () => {
      this.connected = false;
      this._markupiaWelcomeReceived = false;
      this._markupiaWorldReceived = false;
      this._setStatus('offline');
      this._refreshAttempted = false;
      
      for (const rp of this.remotePlayers.values()) rp.dispose(this.game.scene);
      this.remotePlayers.clear();
      this.ghostIds.clear();
      this.game._updateHudPlayers();

      if (this.shouldReconnect && !this.kicked) {
        if (!connectedSuccessfully) {
          // Se falhou na hora de abrir, pula pro próximo imediatamente
          console.warn('[network] Failed to connect to', host);
          this._tryNextServer();
        } else {
          // Se já estava conectado e caiu, espera 2 segundos e tenta o próximo
          console.warn('[network] Disconnected from', host);
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (!this.connected) {
              this.game.chat.addMessage('SYSTEM', 'Connection lost. Switching servers...', '#ffd166');
              this._tryNextServer();
            }
          }, 2000);
        }
      }
    };
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.ws) { try { this.ws.close(); } catch {} }
  }

  async _sendJoin() {
    // The game server fetches published definitions using its own private
    // PostgreSQL connection. Never send database credentials through WebSocket.
    const token = null;
    this.accessToken = null;
    this._send({
      type: 'join',
      name: this.username,
      avatar_colors: this.avatar_colors,
      equipped_items: this.equipped_items || {},
      game: this.room,
      ...(token ? { access_token: token } : {})
    });
  }

  refreshToken() {
    if (!this.connected) return;
    this._refreshAttempted = false;
    this._sendJoin();
  }

  _send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify(data)); } catch {}
    }
  }

  _setStatus(s) { if (this.onStatusChange) this.onStatusChange(s); }

  _handle(msg) {
    switch (msg.type) {
      case 'error':
        if (msg.code === 'already_playing') {
          this.kicked = true;
          this.shouldReconnect = false;
          if (this.ws) { try { this.ws.close(); } catch {} }
          this.game._showFatalError(
            msg.message || 'This account is already playing in another tab.'
          );
        } else if (msg.code === 'invalid_token') {
          if (!this._refreshAttempted) {
            this._refreshAttempted = true;
            sb.auth.refreshSession().then(({ error }) => {
              if (error) {
                this.shouldReconnect = false;
                if (this.ws) { try { this.ws.close(); } catch {} }
                this.game._showFatalError('Sua sessão expirou. Faça login novamente.');
              } else {
                this._sendJoin();
              }
            }).catch(() => {
              this.shouldReconnect = false;
              if (this.ws) { try { this.ws.close(); } catch {} }
              this.game._showFatalError('Falha ao renovar a sessão.');
            });
          } else {
            this.shouldReconnect = false;
            if (this.ws) { try { this.ws.close(); } catch {} }
            this.game._showFatalError('Token inválido. Faça login novamente.');
          }
        } else if (msg.code === 'identity_mismatch') {
          this.shouldReconnect = false;
          if (this.ws) { try { this.ws.close(); } catch {} }
          this.game._showFatalError('Erro de identidade. Faça login novamente.');
        }
        break;
      case 'welcome':
        this._markupiaWelcomeReceived = true;
        this.id = msg.id;
        console.log('[network] Joined room:', msg.room, 'as', msg.id);
        if (msg.room) this.room = msg.room;
        {
          const idNum = id => { const m = String(id).match(/(\d+)$/); return m ? +m[1] : NaN; };
          const list = [...msg.players].sort((a, b) => {
            const na = idNum(a.id), nb = idNum(b.id);
            return (isNaN(na) || isNaN(nb)) ? 0 : na - nb;
          });
          for (const p of list) this._addRemote(p);
        }
        this.game._updateHudPlayers();
        break;
      case 'player_join':
        this._addRemote(msg.player);
        this.game._updateHudPlayers();
        break;
      case 'player_leave':
        this._removeRemote(msg.id);
        this.ghostIds.delete(msg.id);
        this.game._updateHudPlayers();
        break;
      case 'player_equip': {
        const rp = this.remotePlayers.get(msg.id);
        if (rp) rp.applyEquipUpdate(msg.equipped_items);
        break;
      }
      case 'states':
        for (const s of msg.states) {
          if (s.id === this.id) continue;
          if (this.ghostIds.has(s.id)) continue;
          let rp = this.remotePlayers.get(s.id);
          if (!rp) {
            rp = this._addRemote({
              id: s.id, name: 'Player_' + s.id, npc: s.npc,
              x: s.x, y: s.y, z: s.z, yaw: s.yaw,
              avatar_colors: null, equipped_items: null, is_adm: false
            });
            this.game._updateHudPlayers();
          }
          if (rp) rp.applyState(s);
        }
        break;
      case 'gui_snapshot':
        markupiaServerGuiRender(msg.nodes, this);
        break;
      case 'instance_effect_snapshot':
        if(Array.isArray(msg.effects))for(const item of msg.effects.slice(0,160))applyRemoteMarkupiaEffect(THREE,this.game.scene,item);
        break;
      case 'gui_property':
        this.game._applyPublishedGuiProperty(msg);
        break;
      case 'gui_state':
        if (Array.isArray(msg.changes)) {
          for (const change of msg.changes.slice(0,256)) this.game._applyPublishedGuiProperty(change);
        }
        break;
      case 'script_status':
        if (msg.ok) {
          console.log('[server scripts] ready:', msg.room, msg.scripts, 'script(s)');
          window.dispatchEvent(new CustomEvent('markupia:scripts-ready', { detail: { room: msg.room, scripts: msg.scripts } }));
        } else {
          console.error('[server scripts] failed:', msg.room, msg.error);
          this.game.chat?.addMessage('SYSTEM', 'Game scripts unavailable: ' + (msg.error || 'unknown error'), '#ff7777');
          window.dispatchEvent(new CustomEvent('markupia:scripts-error', { detail: { room: msg.room, error: msg.error } }));
        }
        break;
      case 'tool_inventory':
        this.game.scriptRuntime?._applyServerToolInventory(msg);
        break;
      case 'humanoid_state': {
        const state=msg.state;
        if(!state || typeof state!=='object')break;
        if(msg.id===this.id && this.game.player){
          const player=this.game.player;
          if(Number.isFinite(state.maxHealth))player.maxHealth=Math.max(1,state.maxHealth);
          if(Number.isFinite(state.health))player.health=Math.max(0,Math.min(player.maxHealth,state.health));
          if(Number.isFinite(state.walkSpeed))player.serverWalkSpeed=state.walkSpeed;
          if(Number.isFinite(state.jumpPower))player.serverJumpPower=state.jumpPower;
          if(state.dead && !player.dead)this.game._onPlayerDeath();
          else if(!state.dead && player.dead)this.game._respawnPlayer();
          this.game._updateHealthBar();
        }
        window.dispatchEvent(new CustomEvent('markupia:humanoid-state',{detail:{id:msg.id,state}}));
        break;
      }
      case 'world_reset':
        this.game.scriptRuntime?._clearServerWorld();
        break;
      case 'world_snapshot':
        this._markupiaWorldReceived = true;
        this.game._initialWorldSnapshot=true;
        this.game.scriptRuntime?._clearServerWorld();
        for(const part of (Array.isArray(msg.parts)?msg.parts:[])) this.game.scriptRuntime?._applyServerWorldPart('upsert',part);
        break;
      case 'world_part':
        this.game.scriptRuntime?._applyServerWorldPart(msg.action,msg.part);
        break;
      case 'server_action_result':
        window.dispatchEvent(new CustomEvent('markupia:server-action', {detail: msg}));
        break;
      case 'part_state':
        this.game.scriptRuntime?._applyServerPart(msg);
        break;
      case 'part_snapshot':
        for (const record of (Array.isArray(msg.parts) ? msg.parts : [])) {
          this.game.scriptRuntime?._applyServerPart(record);
        }
        break;
      case 'remote':
        // Eventos recebidos são mensagens de jogadores, não decisões do servidor.
        if (typeof msg.name === 'string' && (msg.trusted === false || (msg.trusted === true && msg.sender === 'server'))) {
          this.game.dispatchEvent?.(new CustomEvent('markupia:remote', {
            detail: { name: msg.name, data: msg.data, sender: msg.sender, trusted: msg.trusted === true }
          }));
          window.dispatchEvent(new CustomEvent('markupia:remote', {
            detail: { name: msg.name, data: msg.data, sender: msg.sender, trusted: msg.trusted === true }
          }));
        }
        break;
      case 'chat':
        this.game.chat.addMessage(msg.name, msg.text, nameToColor(msg.name));
        break;
    }
  }

  _addRemote(info) {
    const existing = this.remotePlayers.get(info.id);
    if (existing) return existing;

    if (!info.npc && info.name) {
      if (info.name === this.username) {
        this.ghostIds.add(info.id);
        return null;
      }
      for (const [oid, orp] of [...this.remotePlayers]) {
        if (!orp.isNPC && orp.name === info.name) {
          console.warn('[network] removendo sessão duplicada de', info.name, oid);
          this._removeRemote(oid);
          this.ghostIds.add(oid);
        }
      }
    }
    const rp = new RemotePlayer(info);
    this.game.scene.add(rp.character.group);
    this.remotePlayers.set(info.id, rp);
    return rp;
  }

  _removeRemote(id) {
    const rp = this.remotePlayers.get(id);
    if (!rp) return;
    rp.dispose(this.game.scene);
    this.remotePlayers.delete(id);
  }

  sendState() {
    const p = this.game.player.body;
    this._send({
      type: 'state',
      x: +p.pos.x.toFixed(2), y: +p.pos.y.toFixed(2), z: +p.pos.z.toFixed(2),
      yaw: +this.game.player.visualYaw.toFixed(3),
      vy: +p.vel.y.toFixed(1),
      hs: +Math.hypot(p.vel.x, p.vel.z).toFixed(2),
      g: p.grounded,
      hp: Math.round(this.game.player.health),
      dead: !!this.game.player.dead
    });
  }

  sendPartState(part) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this._send({type: 'part_state', part});
    return true;
  }

  sendRemote(name, data) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) return false;
    try {
      const encoded = JSON.stringify(data);
      if (!encoded || new TextEncoder().encode(encoded).length > 4096) return false;
      if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      this._send({ type: 'remote', name, data });
      return true;
    } catch { return false; }
  }


  sendChat(text) { this._send({ type: 'chat', text }); }

  update(dt) {
    for (const rp of this.remotePlayers.values()) rp.update(dt);
    if (this.connected) {
      this.sendTimer += dt;
      if (this.sendTimer >= this.sendInterval) { this.sendTimer = 0; this.sendState(); }
    }
  }

  get realPlayerCount() {
    let n = 0;
    for (const rp of this.remotePlayers.values()) if (!rp.isNPC) n++;
    return n;
  }
}

function getServerProtocol(host) {
  return location.protocol === 'https:' || (!host.startsWith('localhost') && !host.match(/^\d/)) ? 'wss:' : 'ws:';
}

async function getAvailableServers() {
  // 1. Permite forçar um servidor pela URL: ?server=...
  const params = new URLSearchParams(location.search);
  const server = params.get('server');
  if (server) return [server];
  
  // 2. Se estiver testando localmente, usa o próprio localhost
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    return [location.host];
  }

  // 3. Busca a lista atualizada no Supabase
  try {
    const { data, error } = await sb.from('game_servers').select('url').eq('is_active', true);
    if (!error && data && data.length > 0) {
      const urls = data.map(s => s.url);
      // Salva no cache do navegador caso o Supabase caia depois
      localStorage.setItem('__markupia_servers', JSON.stringify(urls));
      return urls;
    }
  } catch (e) {
    console.warn('[network] Falha ao buscar servidores no Supabase', e);
  }

  // 4. Se o Supabase falhar (ou não tiver servidores ativos), usa o cache do navegador
  const cached = localStorage.getItem('__markupia_servers');
  if (cached) {
    try {
      const urls = JSON.parse(cached);
      if (Array.isArray(urls) && urls.length > 0) {
        console.log('[network] Usando lista de servidores do cache local.');
        return urls;
      }
    } catch (e) {}
  }

  // 5. Se não houver cache, retorna vazio (o jogo vai mostrar erro)
  return [];
}

// Função para medir o ping de cada servidor
async function checkLatency(host) {
  return new Promise((resolve) => {
    const start = performance.now();
    const url = `${getServerProtocol(host)}//${host}/ws`;
    let ws;
    try { ws = new WebSocket(url); } catch { return resolve(Infinity); }
    
    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) { resolved = true; try{ws.close();}catch(e){}; resolve(Infinity); }
    }, 3000); // Timeout de 3 segundos

    ws.onopen = () => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      const ms = performance.now() - start;
      ws.close();
      resolve(ms);
    };
    ws.onerror = ws.onclose = () => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      resolve(Infinity);
    };
  });
}

/* ============================================================
   CHAT
   ============================================================ */
class ChatSystem {
  constructor() {
    this.el = document.getElementById('chat');
    this.messagesEl = document.getElementById('chat-messages');
    this.inputEl = document.getElementById('chat-input');
    this.maxMessages = 200;
    this.onOpen = null;
    this.onClose = null;
    this.onPlayerMessage = null;
    this.onCommand = null;
    this._userScrolled = false;
    this._scrollThreshold = 40;

    this.messagesEl.addEventListener('scroll', () => {
      const el = this.messagesEl;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      this._userScrolled = distanceFromBottom > this._scrollThreshold;
    });

    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        const text = this.inputEl.value.trim();
        if (text) {
          if (text.startsWith('/')) {
            this.addMessage('>', text, '#8ac6ff');
            if (this.onCommand) {
              const parts = text.slice(1).split(/\s+/).filter(Boolean);
              if (parts.length) this.onCommand(parts[0].toLowerCase(), parts.slice(1));
            }
          } else {
            const name = window.__playerName || 'Player';
            this.addMessage(name, text, '#ffe97a');
            if (this.onPlayerMessage) this.onPlayerMessage(text);
          }
        }
        this.close();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.inputEl.value = '';
        this.close();
      }
    });
  }

  isFocused() { return document.activeElement === this.inputEl; }

  open() {
    this.el.classList.add('open');
    this.inputEl.value = '';
    this.inputEl.focus();
    if (document.pointerLockElement) document.exitPointerLock();
    if (this.onOpen) this.onOpen();
  }

  close() {
    this.el.classList.remove('open');
    this.inputEl.blur();
    if (this.onClose) this.onClose();
  }

  addMessage(name, text, color = '#ffffff') {
    const div = document.createElement('div');
    div.className = 'chat-msg';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'chat-name';
    nameSpan.style.color = color;
    nameSpan.textContent = name + ': ';
    const textSpan = document.createElement('span');
    textSpan.textContent = text;
    div.appendChild(nameSpan);
    div.appendChild(textSpan);
    this.messagesEl.appendChild(div);

    while (this.messagesEl.children.length > this.maxMessages) {
      this.messagesEl.removeChild(this.messagesEl.firstChild);
    }

    if (!this._userScrolled) {
      this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    }
  }
}

/* ============================================================
   INPUT
   ============================================================ */
class InputManager {
  constructor() {
    this.keys = new Set();
    this.mouseDX = 0; this.mouseDY = 0;
    this.locked = false; this.jumpQueued = false;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.jumpHeld = false;
  }
  isDown(code) { return this.keys.has(code); }
  clear() {
    this.keys.clear();
    this.jumpQueued = false;
    this.jumpHeld = false;
  }
}

/* ============================================================
   HUD
   ============================================================ */
class HUD {
  constructor() {
    this.fpsEl = document.getElementById('hud-fps');
    this.playersEl = document.getElementById('hud-players');
    this.userEl = document.getElementById('hud-user');
    this.connEl = document.getElementById('hud-conn');
    this.gameEl = document.getElementById('hud-game');
  }
  setFPS(v) { if (this.fpsEl) this.fpsEl.textContent = String(v); }
  setPlayers(v) { if (this.playersEl) this.playersEl.textContent = String(v); }
  setUser(name) { if (this.userEl) this.userEl.textContent = name; }
  setGame(name) { if (this.gameEl) this.gameEl.textContent = name; }
  setConnection(state) {
    const el = this.connEl;
    if (!el) return;
    el.classList.remove('conn-on', 'conn-off', 'conn-wait');
    if (state === 'online') { el.textContent = 'ONLINE'; el.classList.add('conn-on'); }
    else if (state === 'connecting') { el.textContent = 'CONNECTING'; el.classList.add('conn-wait'); }
    else { el.textContent = 'OFFLINE'; el.classList.add('conn-off'); }
  }
}

/* ============================================================
   ESC MENU
   ============================================================ */
class EscMenu {
  constructor(game) {
    this.game = game;
    this.el = document.getElementById('esc-menu');
    this.isOpen = false;
    this._bind();
  }

  _bind() {
    document.getElementById('esc-close').addEventListener('click', () => this.hide());
    document.querySelectorAll('.esc-tab').forEach(t => {
      t.addEventListener('click', () => this._selectTab(t.dataset.tab));
    });
    document.getElementById('esc-restart').addEventListener('click', () => {
      this.game.restartPlayer();
      this.hide();
    });
    document.getElementById('esc-reset-cam').addEventListener('click', () => {
      this.game.camYaw = 0;
      this.game.camPitch = 0.28;
      this.game.camDistance = CONFIG.camera.distance;
      this.game.firstPerson = false;
      this.hide();
    });
    document.getElementById('esc-exit').addEventListener('click', () => {
      if (this.game.network) this.game.network.disconnect();
      window.location.href = 'index.html';
    });

    const sens = document.getElementById('set-sens');
    sens.value = Math.round(this.game.settings.sensitivity * 1000);
    document.getElementById('set-sens-val').textContent = sens.value;
    sens.addEventListener('input', () => {
      const v = parseInt(sens.value);
      document.getElementById('set-sens-val').textContent = v;
      this.game.settings.sensitivity = v / 1000;
    });

    const dist = document.getElementById('set-dist');
    dist.value = this.game.camDistance;
    document.getElementById('set-dist-val').textContent = dist.value;
    dist.addEventListener('input', () => {
      const v = parseInt(dist.value);
      document.getElementById('set-dist-val').textContent = v;
      this.game.camDistance = v;
    });

    const inv = document.getElementById('set-inv');
    inv.checked = this.game.settings.invertY;
    inv.addEventListener('change', () => { this.game.settings.invertY = inv.checked; });

    const vol = document.getElementById('set-vol');
    vol.value = String(Math.round(markupiaGetMasterVolume() * 100));
    document.getElementById('set-vol-val').textContent = vol.value;
    vol.addEventListener('input', () => {
      document.getElementById('set-vol-val').textContent = vol.value;
      markupiaSetMasterVolume(Number(vol.value) / 100);
    });

    const fps = document.getElementById('set-fps');
    fps.addEventListener('change', () => {
      const h = document.getElementById('hud-fps');
      if (h) h.style.visibility = fps.checked ? 'visible' : 'hidden';
    });
  }

  _selectTab(name) {
    document.querySelectorAll('.esc-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.esc-panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
    if (name === 'players') this._renderPlayers();
  }

  show() {
    this.isOpen = true;
    this.el.classList.add('open');
    if (document.pointerLockElement) document.exitPointerLock();
    this._selectTab('players');
  }

  hide() {
    this.isOpen = false;
    this.el.classList.remove('open');
    this.game._requestLock();
  }

  toggle() { this.isOpen ? this.hide() : this.show(); }

  async _renderPlayers() {
    const list = document.getElementById('esc-players-list');
    list.innerHTML = '<div class="esc-empty">Loading...</div>';

    const me = this.game.profile;
    if (!me) return;

    const remotes = [];
    for (const rp of this.game.network.remotePlayers.values()) {
      if (!rp.isNPC) remotes.push({
        id: rp.id, name: rp.name, adm: !!rp.isAdm,
        avatar_colors: rp.colors
      });
    }

    let frs = [];
    const byName = {};
    if (remotes.length) {
      const names = remotes.map(r => r.name);
      const { data: profs } = await sb.from('profiles').select('id,username,is_adm').in('username', names);
      (profs || []).forEach(p => byName[p.username.toLowerCase()] = p);

      const myId = me.id;
      const otherIds = (profs || []).map(p => p.id);
      if (otherIds.length) {
        const { data: rows } = await sb.from('friend_requests').select('*')
          .or('sender_id.eq.' + myId + ',receiver_id.eq.' + myId);
        frs = rows || [];
      }

      for (const r of remotes) {
        const prof = byName[r.name.toLowerCase()];
        r.profile = prof || null;
        if (prof) {
          const f = frs.find(x =>
            (x.sender_id === myId && x.receiver_id === prof.id) ||
            (x.sender_id === prof.id && x.receiver_id === myId));
          r.friend_status = f ? f.status : null;
        }
      }
    }

    const all = [{
      id: 'me', name: me.username, adm: !!me.is_adm,
      self: true, avatar_colors: me.avatar_colors
    }, ...remotes];

    list.innerHTML = '';
    for (const p of all) {
      const row = document.createElement('div');
      row.className = 'esc-player';
      row.innerHTML =
        '<div class="pav"></div>' +
        '<div class="pinfo">' +
          '<div class="pname">' + escapeHtml(p.name) +
            (p.adm ? '<span class="adm">ADM</span>' : '') +
            (p.self ? '<span class="badge-self">YOU</span>' : '') +
            (p.friend_status === 'accepted' ? '<span class="badge-friend">FRIEND</span>' : '') +
            (p.friend_status === 'pending' ? '<span class="badge-pending">PENDING</span>' : '') +
          '</div>' +
          '<div class="pid">#' + (p.profile?.id ? p.profile.id.slice(0,8) : (p.self ? 'self' : '-')) + '</div>' +
        '</div>' +
        (!p.self && !p.friend_status ?
          '<button class="pbtn" data-name="' + escapeHtml(p.name) + '">Add Friend</button>' :
         (!p.self && p.friend_status === 'accepted' ? '<span style="color:#6fe36f;font-size:11px">Friend</span>' :
         (!p.self && p.friend_status === 'pending' ? '<span style="color:#ffd166;font-size:11px">Pending</span>' : '')));

      list.appendChild(row);

      const pav = row.querySelector('.pav');
      this._mountMini(pav, p.avatar_colors);

      const btn = row.querySelector('.pbtn');
      if (btn) {
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = '...';
          const { data, error } = await sb.rpc('send_friend_request', { target_username: p.name });
          if (error || (data && data.error)) {
            btn.textContent = 'Error';
            setTimeout(() => { btn.textContent = 'Add Friend'; btn.disabled = false; }, 1500);
          } else {
            btn.textContent = 'Sent';
            btn.disabled = true;
            this.game.chat.addMessage('SYSTEM', 'Friend request sent to ' + p.name, '#6fe36f');
          }
        });
      }
    }
  }

  async _mountMini(container, colors) {
    if (this._miniCleanup) this._miniCleanup();
    const THREE = await import('three');
    container.innerHTML = '';
    const canvas = document.createElement('canvas');
    container.appendChild(canvas);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    camera.position.set(0, 0.4, 12);
    camera.lookAt(0, 0.4, 0);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.1));
    const dl = new THREE.DirectionalLight(0xffffff, 0.8); dl.position.set(5, 8, 6); scene.add(dl);

    const c = normalizeAvatarColors(colors || {});
    const matH = new THREE.MeshStandardMaterial({ color: c.head, roughness: .7 });
    const matT = new THREE.MeshStandardMaterial({ color: c.torso, roughness: .75 });
    const matAL = new THREE.MeshStandardMaterial({ color: c.leftArm, roughness: .75 });
    const matAR = new THREE.MeshStandardMaterial({ color: c.rightArm, roughness: .75 });
    const matLL = new THREE.MeshStandardMaterial({ color: c.leftLeg, roughness: .75 });
    const matLR = new THREE.MeshStandardMaterial({ color: c.rightLeg, roughness: .75 });

    const g = new THREE.Group();
    const mk = (geo, mat, x, y) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, 0); g.add(m); return m; };
    mk(new THREE.BoxGeometry(1,2,1), matLL, -0.5, 1);
    mk(new THREE.BoxGeometry(1,2,1), matLR,  0.5, 1);
    mk(new THREE.BoxGeometry(2,2,1), matT,   0,   3);
    mk(new THREE.BoxGeometry(1,2,1), matAL, -1.5, 3);
    mk(new THREE.BoxGeometry(1,2,1), matAR,  1.5, 3);
    mk(new THREE.BoxGeometry(1.25,1.25,1.25), matH, 0, 4.625);
    g.position.y = -2.625;
    scene.add(g);

    const resize = () => {
      const r = container.getBoundingClientRect();
      if (!r.width) return;
      renderer.setSize(r.width, r.height, false);
      camera.aspect = r.width / r.height;
      camera.updateProjectionMatrix();
    };
    setTimeout(resize, 30);

    let t = 0, frame = 0, alive = true;
    const cleanup = () => {
      if (!alive) return;
      alive = false;
      cancelAnimationFrame(frame);
      g.traverse(o => {
        if (!o.isMesh) return;
        o.geometry?.dispose();
        for (const mat of (Array.isArray(o.material) ? o.material : [o.material])) mat?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
      if (this._miniCleanup === cleanup) this._miniCleanup = null;
    };
    this._miniCleanup = cleanup;
    const tick = () => {
      if (!alive) return;
      if (!container.isConnected) { cleanup(); return; }
      frame = requestAnimationFrame(tick);
      if (document.hidden || !container.getClientRects().length) return;
      t += 0.02;
      g.rotation.y = t;
      renderer.render(scene, camera);
    };
    tick();
  }
}

/* ============================================================
   TOUCH CONTROLS
   ============================================================ */
class TouchControls {
  constructor(game) {
    this.game = game;
    this.joyId = null;
    this.joyStartX = 0;
    this.joyStartY = 0;
    this.joyCurrentX = 0;
    this.joyCurrentY = 0;
    this.joyMaxDist = 60;

    this.camId = null;
    this.camLastX = 0;
    this.camLastY = 0;
    this.camSensitivity = 0.0035;

    document.body.classList.add('touch-mode');
    this._bind();
  }

  _bind() {
    const joyZone   = document.getElementById('joystick-zone');
    const camZone   = document.getElementById('camera-zone');
    const baseEl    = document.getElementById('joystick-base');
    const knobEl    = document.getElementById('joystick-knob');
    const jumpBtn   = document.getElementById('btn-jump');
    const chatBtn   = document.getElementById('btn-chat');
    const menuBtn   = document.getElementById('btn-menu');

    if (!joyZone || !camZone || !baseEl || !knobEl || !jumpBtn) return;

    this.baseEl = baseEl;
    this.knobEl = knobEl;

    const isMenuOpen = () =>
      (this.game.escMenu && this.game.escMenu.isOpen) || this.game.fatalError;

    const joyDown = (e) => {
      if (isMenuOpen()) return;
      if (this.joyId !== null) return;
      e.preventDefault();
      this.joyId = e.pointerId;
      this.joyStartX = e.clientX;
      this.joyStartY = e.clientY;
      this.joyCurrentX = e.clientX;
      this.joyCurrentY = e.clientY;
      baseEl.style.left = e.clientX + 'px';
      baseEl.style.top  = e.clientY + 'px';
      baseEl.classList.add('active');
      knobEl.style.transform = 'translate(0px, 0px)';
      try { joyZone.setPointerCapture(e.pointerId); } catch (_) {}
      this._applyJoy();
    };

    const joyMove = (e) => {
      if (e.pointerId !== this.joyId) return;
      e.preventDefault();
      this.joyCurrentX = e.clientX;
      this.joyCurrentY = e.clientY;
      this._applyJoy();
    };

    const joyUp = (e) => {
      if (e.pointerId !== this.joyId) return;
      this.joyId = null;
      baseEl.classList.remove('active');
      knobEl.style.transform = 'translate(0px, 0px)';
      this.game.input.touchMoveX = 0;
      this.game.input.touchMoveZ = 0;
    };

    joyZone.addEventListener('pointerdown', joyDown);
    joyZone.addEventListener('pointermove', joyMove);
    joyZone.addEventListener('pointerup', joyUp);
    joyZone.addEventListener('pointercancel', joyUp);

    const camDown = (e) => {
      if (isMenuOpen()) return;
      if (this.camId !== null) return;
      e.preventDefault();
      this.camId = e.pointerId;
      this.camLastX = e.clientX;
      this.camLastY = e.clientY;
      try { camZone.setPointerCapture(e.pointerId); } catch (_) {}
    };

    const camMove = (e) => {
      if (e.pointerId !== this.camId) return;
      e.preventDefault();
      const dx = e.clientX - this.camLastX;
      const dy = e.clientY - this.camLastY;
      this.camLastX = e.clientX;
      this.camLastY = e.clientY;
      const s = this.camSensitivity * (this.game.settings.sensitivity / 0.0024);
      this.game.camYaw   -= dx * s;
      const inv = this.game.settings.invertY ? -1 : 1;
      this.game.camPitch += dy * s * inv;
      this.game.camPitch = Math.max(
        CONFIG.camera.minPitch,
        Math.min(CONFIG.camera.maxPitch, this.game.camPitch)
      );
    };

    const camUp = (e) => {
      if (e.pointerId !== this.camId) return;
      this.camId = null;
    };

    camZone.addEventListener('pointerdown', camDown);
    camZone.addEventListener('pointermove', camMove);
    camZone.addEventListener('pointerup', camUp);
    camZone.addEventListener('pointercancel', camUp);

    const jumpDown = (e) => {
      e.preventDefault();
      if (isMenuOpen()) return;
      if (this.game.player && this.game.player.dead) return;
      this.game.input.jumpHeld = true;
      this.game.input.jumpQueued = true;
    };
    const jumpUp = () => {
      this.game.input.jumpHeld = false;
    };
    jumpBtn.addEventListener('pointerdown', jumpDown);
    jumpBtn.addEventListener('pointerup', jumpUp);
    jumpBtn.addEventListener('pointercancel', jumpUp);
    jumpBtn.addEventListener('pointerleave', jumpUp);
    jumpBtn.addEventListener('contextmenu', (e) => e.preventDefault());

    if (chatBtn) {
      chatBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (isMenuOpen()) return;
        this.game.chat.open();
      });
      chatBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    if (menuBtn) {
      menuBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (this.game.escMenu) this.game.escMenu.toggle();
      });
      menuBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  _applyJoy() {
    let dx = this.joyCurrentX - this.joyStartX;
    let dy = this.joyCurrentY - this.joyStartY;
    const dist = Math.hypot(dx, dy);
    const max = this.joyMaxDist;
    if (dist > max) {
      dx = (dx / dist) * max;
      dy = (dy / dist) * max;
    }
    this.knobEl.style.transform = `translate(${dx}px, ${dy}px)`;

    this.game.input.touchMoveX = dx / max;
    this.game.input.touchMoveZ = -dy / max;
  }
}

/* ============================================================
   GAME
   ============================================================ */
class Game {
  constructor({ gameRow, profile, isPreview }) {
    this.gameRow = gameRow;
    // StarterPlayer values are authored in Studio, not hardcoded per game.
    const starter=(gameRow?.data?.instanceTree||[]).find(n=>n.className==='StarterPlayer')?.props||{};
    if(Number.isFinite(Number(starter.CharacterWalkSpeed)))CONFIG.walkSpeed=Math.max(0,Math.min(100,Number(starter.CharacterWalkSpeed)));
    if(Number.isFinite(Number(starter.CharacterJumpPower)))CONFIG.jumpPower=Math.max(0,Math.min(200,Number(starter.CharacterJumpPower)));
    this.profile = profile;
    this.isPreview = !!isPreview;
    this.scriptRuntime = null;
    this.username = profile?.username || 'Player';
    window.__playerName = this.username;

    this.settings = { sensitivity: 0.0024, invertY: false };
    this.fatalError = false;
    this.isTouchDevice =
      window.matchMedia('(pointer: coarse)').matches &&
      ('ontouchstart' in window || navigator.maxTouchPoints > 0);
    this.touchControls = null;

    this.canvas = document.getElementById('game-canvas');
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: true, powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9fd4ff);
    this.scene.fog = new THREE.Fog(0xbfe3ff, 95, 280);

    this.camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, 0.1, 1400);
    this.camera.position.set(0, 12, 22);

    this.physics = new PhysicsWorld();
    this.input = new InputManager();
    this.hud = new HUD();
    this.chat = new ChatSystem();

    this.firstPerson = false;
    this.shiftLock = false;
    this.shiftBlend = 0;
    this._rmb = false;
    this._coyote = 0;
    this._jumpBuffer = 0;
    this.alpha = 1;
    this.camYaw = 0;
    this.camPitch = 0.28;
    this.camDistance = CONFIG.camera.distance;
    this.camZoom = CONFIG.camera.distance;
    this.camFinalDist = CONFIG.camera.distance;
    this.camTarget = null;
    this.fps = 0; this.fpsFrames = 0; this.fpsTime = 0;
    this._gameStarted = false;
    this.escMenu = null;
    this._particles = [];
    this._restartLock = false;

    this.ragdoll = null;
    this._respawnTimer = null;

    this._initialWorldSnapshot=false;
    this._spawnStartedAt=performance.now();
    this._build();
  }

  _build() {
    this._setupLights();
    this._setupSky();
    this._buildWorldFromData();
    this._worldParts = this.scene.userData.__markupiaWorldParts || [];
    // Simulate authored unanchored parts locally when no authoritative server is connected.
    this._setupPreviewPhysics();
    this._setupPlayer();
    this._runScripts();
    this._mountPublishedGui();
    this._setupNetwork();
    this._setupPresence();
    this._setupTouch();
    this._setupEvents();
    this._setupHealthBar();
    this.escMenu = new EscMenu(this);
    this.hud.setUser(this.username);
    this.hud.setGame(this.gameRow.name || 'Game');
    this._updateHudPlayers();
    this._updateHealthBar();
  }

  _applyPublishedGuiProperty(change) {
    const id=String(change?.id??'');
    const key=change?.property;
    if (!/^\d{1,24}$/.test(id) || typeof key!=='string') return;
    const layer=document.getElementById('markupia-player-gui') || this.scriptRuntime?.guiLayer;
    const el=layer?.querySelector(`[data-markupia-gui-id="${id}"]`);
    if (!el) return;
    const v=change.value;
    const cls=el.dataset.markupiaGui;
    const clamp=(n,def,min,max)=>Number.isFinite(Number(n))?Math.max(min,Math.min(max,Number(n))):def;
    if (key==='Text' && (cls==='TextLabel'||cls==='TextButton')) {
      const span=el.querySelector(':scope > span');
      if (span) span.textContent=String(v??'').slice(0,500);
    } else if (key==='TextColor' && /^#[0-9a-fA-F]{6}$/.test(String(v))) {
      const span=el.querySelector(':scope > span');
      if (span) span.style.color=v;
    } else if (key==='TextSize') {
      const span=el.querySelector(':scope > span');
      if (span) span.style.fontSize=clamp(v,18,1,200)+'px';
    } else if (key==='Visible') {
      el.style.display=v===false?'none':cls==='ScreenGui'?'block':'flex';
    } else if (key==='Position' && v && typeof v==='object') {
      el.style.left=clamp(v.x,0,-20000,20000)+'px';
      el.style.top=clamp(v.y,0,-20000,20000)+'px';
    } else if (key==='Size' && v && typeof v==='object' && cls!=='ScreenGui') {
      el.style.width=clamp(v.x,200,0,20000)+'px';
      el.style.height=clamp(v.y,60,0,20000)+'px';
    } else if (key==='BackgroundColor' && /^#[0-9a-fA-F]{6}$/.test(String(v))) {
      el.dataset.markupiaBgColor=v;
      const alpha=clamp(el.dataset.markupiaBgTransparency,cls==='TextLabel'?1:0,0,1);
      el.style.backgroundColor=`color-mix(in srgb, ${v} ${(1-alpha)*100}%, transparent)`;
    } else if (key==='BackgroundTransparency') {
      const alpha=clamp(v,0,0,1);
      el.dataset.markupiaBgTransparency=String(alpha);
      const color=el.dataset.markupiaBgColor||'#2a2a2a';
      el.style.backgroundColor=`color-mix(in srgb, ${color} ${(1-alpha)*100}%, transparent)`;
    } else if (key==='ZIndex') {
      el.style.zIndex=String(clamp(v,1,-100,1000));
    }
  }

  _mountPublishedGui() {
    if (this._guiResizeController) this._guiResizeController.abort();
    if (this._guiResizeObserver) this._guiResizeObserver.disconnect();
    this._guiResizeController = new AbortController();
    const roots = this.gameRow?.data?.gui;
    if (!Array.isArray(roots) || !roots.length) return;
    const layer = document.getElementById('markupia-player-gui') || this.scriptRuntime?.guiLayer;
    if (!layer) return;
    layer.replaceChildren();
    const allowed = new Set(['ScreenGui', 'Frame', 'TextLabel', 'TextButton']);
    const clamp = (v, fallback, low, high) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(low, Math.min(high, n)) : fallback;
    };
    const paint = (node, parent, depth = 0) => {
      if (!node || depth > 40 || !allowed.has(node.cls)) return;
      const cls = node.cls;
      if (cls !== 'ScreenGui' && parent === layer) return;
      const props = node.props && typeof node.props === 'object' ? node.props : {};
      const el = document.createElement('div');
      el.dataset.markupiaGui = cls;
      if (Number.isInteger(node.id)) el.dataset.markupiaGuiId = String(node.id);
      el.dataset.name = String(node.name || cls).slice(0, 100);
      el.style.position = 'absolute';
      el.style.boxSizing = 'border-box';
      el.style.overflow = cls === 'Frame' || cls === 'ScreenGui' ? 'visible' : 'hidden';
      el.style.zIndex = String((cls === 'TextLabel' || cls === 'TextButton') && Number(props.ZIndex ?? 1) === 1 ? 10 : clamp(props.ZIndex, 1, -100, 1000));
      el.style.display = props.Visible === false ? 'none' : (cls === 'ScreenGui' ? 'block' : 'flex');
      if (cls === 'ScreenGui') {
        el.style.left = '0';
        el.style.top = '0';
        el.style.pointerEvents = 'none';
        el.style.width = '1920px';
        el.style.height = '1080px';
        el.style.transformOrigin = '0 0';
        const resizeGui = () => {
          const bounds = layer.getBoundingClientRect();
          const width = bounds.width || window.innerWidth;
          const height = bounds.height || window.innerHeight;
          el.style.transform = `scale(${width / 1920}, ${height / 1080})`;
          console.debug('[gui v6.7.2] viewport', width, height, 'scale', width / 1920, height / 1080);
        };
        resizeGui();
        window.addEventListener('resize', resizeGui, { signal: this._guiResizeController.signal });
        this._guiResizeObserver = new ResizeObserver(resizeGui);
        this._guiResizeObserver.observe(layer);
      } else {
        const size = props.Size || {}, pos = props.Position || {};
        el.style.left = clamp(pos.x, 0, -20000, 20000) + 'px';
        el.style.top = clamp(pos.y, 0, -20000, 20000) + 'px';
        el.style.width = clamp(size.x, 200, 0, 20000) + 'px';
        el.style.height = clamp(size.y, 60, 0, 20000) + 'px';
        el.style.backgroundColor = typeof props.BackgroundColor === 'string' ? props.BackgroundColor : '#2a2a2a';
        el.style.backgroundColor = 'color-mix(in srgb, ' + (el.style.backgroundColor || '#2a2a2a') + ' ' + ((1 - clamp(props.BackgroundTransparency, cls === 'TextLabel' ? 1 : 0, 0, 1)) * 100) + '%, transparent)';
        el.style.opacity = '1';
        el.style.border = clamp(props.BorderSizePixel, cls === 'TextLabel' ? 0 : 1, 0, 30) + 'px solid ' + (typeof props.BorderColor === 'string' ? props.BorderColor : '#111');
        el.style.pointerEvents = cls === 'TextLabel' ? 'none' : 'auto';
        if (cls === 'TextButton') el.style.cursor = 'pointer';
        if (cls !== 'Frame') {
          el.style.alignItems = ({Top:'flex-start',Center:'center',Bottom:'flex-end'})[props.TextYAlignment] || 'center';
          el.style.justifyContent = ({Left:'flex-start',Center:'center',Right:'flex-end'})[props.TextXAlignment] || 'center';
          const span = document.createElement('span');
          span.textContent = String(props.Text ?? '');
          span.style.color = typeof props.TextColor === 'string' ? props.TextColor : '#fff';
          span.style.fontSize = clamp(props.TextSize, 18, 1, 200) + 'px';
          span.style.fontFamily = typeof props.Font === 'string' && /^[\w ,\-]{1,80}$/.test(props.Font) ? props.Font : 'Arial';
          span.style.pointerEvents = 'none';
          el.appendChild(span);
        }
      }
      parent.appendChild(el);
      if (Array.isArray(node.children)) {
        for (const child of node.children.slice(0, 2000)) paint(child, el, depth + 1);
      }
    };
    for (const root of roots.slice(0, 100)) paint(root, layer);
    console.log('[gui] mounted published GUI:', roots.length, 'root(s)');
  }

  _setupLights() {
    this.scene.add(new THREE.HemisphereLight(0xdff0ff, 0x4a6b3a, 0.85));
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.28));
    const sun = new THREE.DirectionalLight(0xfff4d6, 1.15);
    sun.position.set(60, 105, 42);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const d = 82;
    sun.shadow.camera.left = -d; sun.shadow.camera.right = d;
    sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
    sun.shadow.camera.near = 1; sun.shadow.camera.far = 320;
    sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.045;
    this.scene.add(sun); this.scene.add(sun.target);
    this.sun = sun;
  }

  _setupSky() {
    const skyGeo = new THREE.SphereGeometry(600, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(0x2a6fd6) },
        bottomColor: { value: new THREE.Color(0xd6ecff) },
        offset: { value: 80 }, exponent: { value: 0.72 }
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPosition = wp.xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 topColor; uniform vec3 bottomColor;
        uniform float offset; uniform float exponent;
        varying vec3 vWorldPosition;
        void main() {
          float h = normalize(vWorldPosition + offset).y;
          gl_FragColor = vec4(
            mix(bottomColor, topColor, max(pow(max(h,0.0), exponent), 0.0)),
            1.0);
        }`,
      side: THREE.BackSide, depthWrite: false, fog: false
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));

    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff, transparent: true, opacity: 0.9, fog: false
    });
    for (let i = 0; i < 12; i++) {
      const g = new THREE.Group();
      const count = 3 + Math.floor(Math.random() * 3);
      for (let j = 0; j < count; j++) {
        const s = 8 + Math.random() * 12;
        const puff = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.5, s * 0.8), cloudMat);
        puff.position.set(
          (Math.random() - 0.5) * 16,
          (Math.random() - 0.5) * 3,
          (Math.random() - 0.5) * 12
        );
        g.add(puff);
      }
      g.position.set(
        (Math.random() - 0.5) * 260,
        85 + Math.random() * 30,
        (Math.random() - 0.5) * 260
      );
      this.scene.add(g);
    }
  }

  _buildWorldFromData() {
    const genName = this.gameRow.generator || 'empty';
    const generator = GENERATORS[genName] || GENERATORS.empty;
    try {
      generator(this.scene, this.physics, this.gameRow.data || {});
    } catch (e) {
      console.warn('Generator error:', e);
      try { GENERATORS.empty(this.scene, this.physics); } catch (_) {}
    }
  }

  _setupPreviewPhysics() {
    // Keep all authored objects in the scene; local simulation is a fallback
    // until the server becomes authoritative. No duplicate hidden static boxes.
    this._previewBodies = [];
    this._previewPhysicsActive = !!window.MarkupiaPhysics;
    if(!this._previewPhysicsActive){console.error('[physics] markupia-physics.js is missing');return;}
    const authored = Array.isArray(this.gameRow?.data?.parts) ? this.gameRow.data.parts : [];
    const worldMeshes = this.scene.userData.__markupiaWorldParts || [];
    const colliderToDynamic=new Set();
    for(let i=0;i<authored.length;i++){
      const part=authored[i],mesh=worldMeshes[i];if(!mesh||!part||part.anchored!==false)continue;
      const state={name:String(part.name||part.id||i),
        position:{x:Number(part.x)||0,y:Number(part.y)||0,z:Number(part.z)||0},
        size:{x:Math.max(.05,Math.abs(Number(part.sx)||1)),y:Math.max(.05,Math.abs(Number(part.sy)||1)),z:Math.max(.05,Math.abs(Number(part.sz)||1))},
        rotation:{x:Number(part.rx)||0,y:Number(part.ry)||0,z:Number(part.rz)||0},
        velocity:{x:0,y:0,z:0},angularVelocity:{x:0,y:0,z:0},
        density:Math.max(.05,Number(part.density)||1),friction:Number(part.friction??.65),
        restitution:Number(part.restitution??.05),anchored:false,canCollide:part.canCollide!==false};
      const collider=mesh.userData.__physicsBox||null;
      if(collider)colliderToDynamic.add(collider);
      this._previewBodies.push({mesh,state,collider});
    }
    this._previewStatics=[];
    // Authored anchored colliders and synthetic generator ground have one proxy each.
    for(const collider of this.physics.boxes){
      if(colliderToDynamic.has(collider))continue;
      const center=collider.getCenter(new THREE.Vector3()),size=collider.getSize(new THREE.Vector3());
      const obb=collider._obb;
      this._previewStatics.push({name:'static'+this._previewStatics.length,
        position:obb?{...obb.position}:{x:center.x,y:center.y,z:center.z},
        size:obb?{...obb.size}:{x:size.x,y:size.y,z:size.z},
        rotation:obb?{...obb.rotation}:{x:0,y:0,z:0},
        anchored:true,canCollide:true,friction:.75,restitution:0});
    }
    this._spawnWorldReady = this.physics.boxes.length>0;
    console.info('[Markupia Physics]',this._previewBodies.length,'dynamic bodies,',this._previewStatics.length,'static bodies');
  }

  _pushLocalParts(x,z,dt){
    const engine=window.MarkupiaPhysics,player=this.player?.body;
    if(!engine||!player||!this._previewBodies?.length)return;
    const mag=Math.hypot(x,z);if(mag<.25)return;
    const now=performance.now();if(now-(this._lastLocalPartPush||0)<195)return;
    const nx=x/mag,nz=z/mag;
    const close=new Set(this.physics.pushableAhead(player,nx,nz));
    for(const {state,collider} of this._previewBodies){
      if(!collider||!close.has(collider)||!state.canCollide)continue;
      const m=engine.mass(state);
      const target=Math.min(9,Math.max(.4,12/(1+m/75)));
      const speed=state.velocity.x*nx+state.velocity.z*nz;
      // Offline fallback receives pushes at a lower frequency than the server.
      // Compensate for floor friction using a bounded short impulse.
      const dv=Math.min(12,Math.max(0,target-speed));
      if(dv<.03)continue;
      const impulse=Math.min(320,m*dv);
      engine.impulse(state,{x:nx*impulse,y:0,z:nz*impulse},{x:0,y:0,z:0});
      this._lastLocalPartPush=now;
    }
  }

  _updatePreviewPhysics(dt) {
    if(!this._previewPhysicsActive||!this._previewBodies?.length)return;
    if(this.network?.connected)return;
    const engine=window.MarkupiaPhysics;
    const all=[...this._previewStatics,...this._previewBodies.map(item=>item.state)];
    // Player hits use _pushLocalParts after PhysicsWorld.move detects a wall.
    // Applying them again here every simulation tick caused perpetual rolling.
    // Multiple substeps prevent fast blocks tunnelling through a thin Baseplate.
    const count=3;
    for(let n=0;n<count;n++)engine.step(all,dt/count,{gravity:CONFIG.gravity,iterations:5});
    for(const {mesh,state,collider} of this._previewBodies){
      mesh.position.set(state.position.x,state.position.y,state.position.z);
      mesh.rotation.set(...['x','y','z'].map(k=>THREE.MathUtils.degToRad(state.rotation[k])));
      if(collider){
        const aabb=engine.aabb(state);
        collider.min.set(aabb.min.x,aabb.min.y,aabb.min.z);
        collider.max.set(aabb.max.x,aabb.max.y,aabb.max.z);
        if(state.rotation.x||state.rotation.y||state.rotation.z)collider._obb={position:{...state.position},size:{...state.size},rotation:{...state.rotation}};
        else delete collider._obb;
        delete collider._meshOBB;
      }
    }
    this.physics.refreshBoxes();
  }

  _updateCollisionDebug(){
    if(!this._debugColliders)return;
    const group=this._debugColliders,cache=this._debugColliderMeshes;
    const active=new Set();let count=0;
    for(const b of this.physics.boxes){
      if(++count>300)break;
      active.add(b);
      let mesh=cache.get(b);
      if(!mesh){
        mesh=new THREE.Mesh(this._debugColliderGeometry,
          b._markupiaDynamic?this._debugDynamicMaterial:this._debugStaticMaterial);
        mesh.frustumCulled=false;group.add(mesh);cache.set(b,mesh);
      }
      const pos=b._obb?.position || b.getCenter(new THREE.Vector3());
      const size=b._obb?.size || b.getSize(new THREE.Vector3());
      const rot=b._obb?.rotation||{x:0,y:0,z:0};
      mesh.position.set(pos.x,pos.y,pos.z);
      mesh.scale.set(size.x,size.y,size.z);
      mesh.rotation.set(THREE.MathUtils.degToRad(rot.x||0),THREE.MathUtils.degToRad(rot.y||0),THREE.MathUtils.degToRad(rot.z||0));
      mesh.material=b._markupiaDynamic?this._debugDynamicMaterial:this._debugStaticMaterial;
    }
    for(const [b,mesh] of cache)if(!active.has(b)){group.remove(mesh);cache.delete(b);}
  }

  toggleCollisionDebug(enabled=true){
    if(this._debugColliders){
      this.scene.remove(this._debugColliders);
      this._debugColliderMeshes.clear();
      this._debugColliderGeometry.dispose();
      this._debugDynamicMaterial.dispose();
      this._debugStaticMaterial.dispose();
      this._debugColliders=null;
    }
    if(enabled){
      this._debugColliders=new THREE.Group();
      this._debugColliderMeshes=new Map();
      this._debugColliderGeometry=new THREE.BoxGeometry(1,1,1);
      this._debugDynamicMaterial=new THREE.MeshBasicMaterial({color:0xffbb33,wireframe:true,transparent:true,opacity:.55,depthTest:false});
      this._debugStaticMaterial=new THREE.MeshBasicMaterial({color:0x3de5c5,wireframe:true,transparent:true,opacity:.5,depthTest:false});
      this.scene.add(this._debugColliders);
    }
    return Boolean(this._debugColliders);
  }

  _setupPlayer() {
    const colors = avatarColorsFromProfile(this.profile);
    const equippedItems = this.profile?.equipped_items || null;

    this.player = new Character({
      name: this.username,
      colors,
      equippedItems,
      isLocal: true,
      subtitle: this.profile?.is_adm ? 'ADM' : 'YOU',
      subtitleColor: this.profile?.is_adm ? '#ff3b3b' : '#ffd24a'
    });
    this.player.setPosition(0, 3, 12);
    this.player.setYaw(Math.PI);
    this.scene.add(this.player.group);

    this.player.loadEquipment().catch(e => console.warn('[game] equipment load failed', e));
  }

  _setupNetwork() {
    if (this.isPreview && !['localhost', '127.0.0.1'].includes(location.hostname)) {
      console.warn('[preview] local server preview requires localhost');
      this.network = {
        remotePlayers: new Map(), realPlayerCount: 0, connected: false,
        id: null, username: this.username, room: this.gameRow.slug,
        update: () => {}, disconnect: () => {}, sendChat: () => {}, connect: () => {}
      };
      this.hud.setConnection('offline');
      return;
    }
    this.network = new Network(this);
    this.network.onStatusChange = (s) => this.hud.setConnection(s);
    this.network.username = this.username;
    this.network.avatar_colors = this.profile?.avatar_colors || null;
    this.network.equipped_items = migrateEquipped(this.profile?.equipped_items);
    this.network.room = this.gameRow.slug || 'default';

    try {
      sb.auth.onAuthStateChange((event) => {
        if (event === 'TOKEN_REFRESHED' && this.network.connected) {
          this.network.refreshToken();
        }
      });
    } catch (e) {
      console.warn('[network] onAuthStateChange falhou', e);
    }

    this.chat.onOpen = () => { this.input.clear(); };
    this.chat.onClose = () => {};
    this.chat.onPlayerMessage = (text) => this.network.sendChat(text);
    this.chat.onCommand = (cmd, args) => this._handleChatCommand(cmd, args);
    if (this.isPreview) {
      const localHost = location.hostname + ':8000';
      console.log('[preview] connecting to local server:', localHost, 'room:', this.network.room);
      this.network.serverQueue = [localHost];
      this.network._startConnection(localHost);
    } else {
      this.network.connect();
    }
  }

  _setupPresence() {
    if (this.isPreview) return;
    if (!this.profile || !this.profile.id) return;
    this.presenceChannel = sb.channel('online-players', {
      config: { presence: { key: this.profile.id } }
    });
    this.presenceChannel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        try {
          await this.presenceChannel.track({
            username: this.username,
            game: this.gameRow.slug,
            room: this.gameRow.slug,
            online_at: new Date().toISOString()
          });
        } catch (e) {}
      }
    });
  }

  _setupTouch() {
    if (!this.isTouchDevice) return;
    this.touchControls = new TouchControls(this);
  }

  _showFatalError(message) {
    this.fatalError = true;
    const overlay = document.getElementById('error-overlay');
    const msgEl = document.getElementById('error-message');
    if (msgEl) msgEl.textContent = message;
    if (overlay) overlay.classList.add('show');
    if (document.pointerLockElement) document.exitPointerLock();
    const loading = document.getElementById('loading-game');
    if (loading) loading.classList.add('hidden');
  }

  _updateHudPlayers() {
    const remote = this.network ? this.network.realPlayerCount : 0;
    this.hud.setPlayers(1 + remote);
  }

  _setupHealthBar() {
    if (document.getElementById('health-bar')) {
      this.healthFill = document.getElementById('health-fill');
      this.healthVal  = document.getElementById('health-val');
      return;
    }
    const bar = document.createElement('div');
    bar.id = 'health-bar';
    bar.style.cssText = [
      'position:fixed',
      'right:18px',
      'bottom:18px',
      'width:250px',
      'padding:8px 12px 10px',
      'background:rgba(0,20,40,.55)',
      'border:2px solid rgba(255,255,255,.25)',
      'border-radius:8px',
      'font-family:Verdana,Arial,sans-serif',
      'color:#fff',
      'z-index:60',
      'pointer-events:none',
      'box-shadow:0 4px 12px rgba(0,0,0,.4)',
      'user-select:none',
      'backdrop-filter:blur(3px)'
    ].join(';');

    bar.innerHTML =
      '<div style="display:flex;justify-content:space-between;font-size:10px;font-weight:bold;letter-spacing:1.5px;opacity:.85;margin-bottom:4px">' +
        '<span>HEALTH</span><span id="health-val">100 / 100</span>' +
      '</div>' +
      '<div style="height:14px;background:rgba(0,0,0,.55);border-radius:3px;overflow:hidden;border:1px solid rgba(0,0,0,.6)">' +
        '<div id="health-fill" style="height:100%;width:100%;' +
          'background:linear-gradient(180deg,#7ce87c 0%,#3fa13f 100%);' +
          'transition:width .18s ease-out;border-radius:2px"></div>' +
      '</div>';

    document.body.appendChild(bar);
    this.healthFill = bar.querySelector('#health-fill');
    this.healthVal  = bar.querySelector('#health-val');
  }

  _runScripts() {
    try {
      this.scriptRuntime = new ScriptRuntime(this);
      this.scriptRuntime.startAll();
    } catch (e) {
      console.warn('[scripts] runtime failed:', e);
    }
  }

  _updateHealthBar() {
    const listeners = this.scriptRuntime?._humanoidListeners;
    if (listeners && this.player) {
      const health = this.player.health;
      if (this._humanoidLastHealth !== health) {
        this._humanoidLastHealth = health;
        listeners.emitHumanoid(listeners.healthListeners, health);
      }
    }
    if (!this.healthFill || !this.player) return;
    const pct = Math.max(0, (this.player.health / this.player.maxHealth) * 100);
    this.healthFill.style.width = pct + '%';
    this.healthVal.textContent = Math.round(this.player.health) + ' / ' + this.player.maxHealth;
    if (pct > 60)      this.healthFill.style.background = 'linear-gradient(180deg,#7ce87c 0%,#3fa13f 100%)';
    else if (pct > 30) this.healthFill.style.background = 'linear-gradient(180deg,#ffd166 0%,#c9a020 100%)';
    else               this.healthFill.style.background = 'linear-gradient(180deg,#ff7b7b 0%,#b02020 100%)';
  }

  _spawnBurst(pos, count = 40) {
    const colors = [0xf5cd30, 0x0d69ac, 0x4b974b, 0xa3a2a5, 0xff4444];
    for (let i = 0; i < count; i++) {
      const size = 0.3 + Math.random() * 0.7;
      const color = colors[Math.floor(Math.random() * colors.length)];
      const mat = new THREE.MeshLambertMaterial({ color });
      const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), mat);
      m.position.copy(pos);
      m.castShadow = false;
      this.scene.add(m);
      const dir = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 1.8 + 0.2,
        (Math.random() - 0.5) * 2
      ).normalize();
      this._particles.push({
        mesh: m,
        vel: dir.multiplyScalar(14 + Math.random() * 16),
        life: 1.4, maxLife: 1.4, gravity: 28
      });
    }
  }

  damagePlayer(amount) {
    if (!this.player || this.player.dead) return;
    const died = this.player.takeDamage(amount);
    this._updateHealthBar();
    if (died) this._onPlayerDeath();
  }

  _onPlayerDeath() {
    if (!this.player || this.player.dead) return;
    this.player.dead = true;
    const humanoidEvents = this.scriptRuntime?._humanoidListeners;
    if (humanoidEvents) humanoidEvents.emitHumanoid(humanoidEvents.diedListeners);
    this.input.clear();

    if (this.ragdoll) { try { this.ragdoll.dispose(); } catch(_) {} this.ragdoll = null; }
    this.ragdoll = new Ragdoll(this.player, this.scene, this.physics);

    this.player.setVisible(false);

    const p = this.player.body.pos.clone();
    p.y += 3;
    this._spawnBurst(p, 50);

    this.chat.addMessage('SYSTEM', `${this.player.name} died!`, '#ff5555');

    clearTimeout(this._respawnTimer);
    this._respawnTimer = setTimeout(() => this._respawnPlayer(), CONFIG.health.respawnDelay * 1000);
  }

  _respawnPlayer() {
    if (this.ragdoll) { try { this.ragdoll.dispose(); } catch(_) {} this.ragdoll = null; }

    this.player.resetHealth();
    const humanoidEvents = this.scriptRuntime?._humanoidListeners;
    if (humanoidEvents) humanoidEvents.emitHumanoid(humanoidEvents.respawnListeners);
    this.player.setPosition(0, 3, 12);
    this.player.setYaw(Math.PI);
    this.player.body.vel.set(0, 0, 0);
    this.player.setVisible(true);

    this.camTarget = null;
    this.camYaw = 0;
    this.camPitch = 0.28;
    this.camDistance = CONFIG.camera.distance;
    this.camZoom = CONFIG.camera.distance;

    this._updateHealthBar();
    this.chat.addMessage('SYSTEM', `${this.player.name} respawned.`, '#6fe36f');
    this._requestLock();
  }

  _handleChatCommand(cmd, args) {
    if (cmd === 'damage' || cmd === 'dmg') {
      const amt = parseFloat(args[0]);
      if (!isNaN(amt)) {
        this.damagePlayer(amt);
        this.chat.addMessage('SYSTEM', `-${amt} HP`, '#ffd166');
      } else {
        this.chat.addMessage('SYSTEM', 'Usage: /damage <amount>', '#ff8888');
      }
    } else if (cmd === 'kill') {
      this.damagePlayer(this.player.maxHealth + 1000);
    } else if (cmd === 'heal') {
      this.player.resetHealth();
      this._updateHealthBar();
      this.chat.addMessage('SYSTEM', 'Health restored.', '#6fe36f');
    } else if (cmd === 'respawn' || cmd === 'r') {
      if (this.player.dead) {
        clearTimeout(this._respawnTimer);
        this._respawnPlayer();
      } else {
        this.chat.addMessage('SYSTEM', 'You are not dead.', '#ff8888');
      }
    } else {
      this.chat.addMessage('SYSTEM', `Unknown command: /${cmd}`, '#ff8888');
    }
  }

  _setupEvents() {
    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    window.addEventListener('keyup', (e) => this._onKeyUp(e));
    document.addEventListener('mousemove', (e) => this._onMouseMove(e));
    window.addEventListener('mousedown', (e) => this._onMouseDown(e));
    window.addEventListener('mouseup', (e) => this._onMouseUp(e));
    window.addEventListener('blur', () => { this.input.clear(); this._releaseRMB(); });
    document.addEventListener('pointerlockchange', () => this._onPointerLockChange());
    document.addEventListener('click', (e) => this._onClick(e));
    window.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    window.addEventListener('resize', () => this._onResize());
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('beforeunload', () => {
      if (this.scriptRuntime) {
        try { this.scriptRuntime.dispose(); } catch (e) {}
      }
      if (this.network) this.network.disconnect();
      if (this.presenceChannel) {
        try { sb.removeChannel(this.presenceChannel); } catch (e) {}
        this.presenceChannel = null;
      }
    });
  }

  _onKeyDown(e) {
    if (this.fatalError) return;
    if (this.chat.isFocused()) return;

    if (e.code === 'Escape') {
      e.preventDefault();
      if (this.escMenu) this.escMenu.toggle();
      return;
    }

    if (this.escMenu && this.escMenu.isOpen) return;

    if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Slash') {
      e.preventDefault(); this.chat.open(); return;
    }
    if (e.code === 'KeyV') {
      this.firstPerson = !this.firstPerson;
      this.camDistance = this.firstPerson ? CONFIG.camera.minDistance : CONFIG.camera.distance;
      this._updateCrosshair();
      return;
    }
    /* Shift = Shift Lock (como no Roblox): câmera travada no ombro, personagem olha para onde a câmera olha */
    if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) {
      e.preventDefault();
      this._toggleShiftLock();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!this.player.dead && !e.repeat) this.input.jumpQueued = true;
    }
    this.input.keys.add(e.code);
    if (['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) {
      e.preventDefault();
    }
  }
  _onKeyUp(e) { this.input.keys.delete(e.code); }
  _onMouseMove(e) {
    /* gira a câmera com botão direito apertado (ou Shift Lock); sem pointer lock usa o movimento bruto mesmo assim */
    if (!this.input.locked && !this._rmb) return;
    if (this.escMenu && this.escMenu.isOpen) return;
    this.input.mouseDX += e.movementX || 0;
    this.input.mouseDY += e.movementY || 0;
  }
  _gameAreaEvent(e) {
    if (this.fatalError || this.isTouchDevice) return false;
    if (this.chat.isFocused()) return false;
    if (this.escMenu && this.escMenu.isOpen) return false;
    const t = e.target;
    if (t && t.closest && t.closest('#esc-menu, #error-overlay, #touch-controls, input, textarea, button, select')) return false;
    return true;
  }
  _onMouseDown(e) {
    if (e.button !== 2 || !this._gameAreaEvent(e)) return;
    this._rmb = true;
    this._lockPointer();
  }
  _onMouseUp(e) {
    if (e.button === 2) this._releaseRMB();
  }
  _releaseRMB() {
    if (!this._rmb) return;
    this._rmb = false;
    if (!this.shiftLock && document.pointerLockElement) {
      try { document.exitPointerLock(); } catch {}
    }
  }
  _toggleShiftLock() {
    if (this.isTouchDevice) return;
    this.shiftLock = !this.shiftLock;
    if (this.shiftLock) this._lockPointer();
    else if (!this._rmb && document.pointerLockElement) { try { document.exitPointerLock(); } catch {} }
    this._updateCrosshair();
  }
  _updateCrosshair() {
    const ch = document.getElementById('crosshair');
    if (ch) ch.style.display = (this.firstPerson || this.shiftLock) ? 'block' : 'none';
  }
  _onClick(e) { /* o mouse não é mais capturado ao clicar: botão direito gira a câmera, Shift trava (Roblox) */ }
  _lockPointer() {
    if (this.fatalError || this.isTouchDevice) return;
    if (this.escMenu && this.escMenu.isOpen) return;
    try {
      const p = this.canvas.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {}
  }
  _requestLock() {
    /* chamado após respawn / fechar menu: só recaptura o mouse se o Shift Lock estiver ligado */
    if (this.shiftLock) this._lockPointer();
  }
  _onPointerLockChange() {
    this.input.locked = document.pointerLockElement === this.canvas;
    if (!this.input.locked) { this.input.mouseDX = 0; this.input.mouseDY = 0; }
  }
  _onWheel(e) {
    e.preventDefault();
    if (this.escMenu && this.escMenu.isOpen) return;
    const C = CONFIG.camera;
    if (this.firstPerson && e.deltaY > 0) { this.firstPerson = false; this.camDistance = 3; this._updateCrosshair(); return; }
    /* zoom multiplicativo, como o Roblox: cada "clique" muda uma fração da distância */
    this.camDistance = THREE.MathUtils.clamp(this.camDistance * Math.exp(e.deltaY * 0.0019), C.minDistance, C.maxDistance);
    if (this.camDistance < 0.9) { this.camDistance = C.minDistance; this.firstPerson = true; }
    this._updateCrosshair();
  }
  _onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  _updateCameraAngles() {
    if (!this.input.locked) { this.input.mouseDX = 0; this.input.mouseDY = 0; return; }
    const s = this.settings.sensitivity;
    const invert = this.settings.invertY ? -1 : 1;
    this.camYaw -= this.input.mouseDX * s;
    this.camPitch += this.input.mouseDY * s * invert;
    this.camPitch = THREE.MathUtils.clamp(this.camPitch, CONFIG.camera.minPitch, CONFIG.camera.maxPitch);
    this.input.mouseDX = 0; this.input.mouseDY = 0;
  }

  _updateCamera(dt) {
    const C = CONFIG.camera;
    const pl = this.player;
    const rp = pl.renderPos, yOff = pl._yOff;

    /* ombro do Shift Lock: desliza suavemente para o lado direito */
    this.shiftBlend = damp(this.shiftBlend, this.shiftLock ? 1 : 0, 14, dt);
    const cy = Math.cos(this.camYaw), sy = Math.sin(this.camYaw);
    const rightX = cy, rightZ = -sy;
    const off = this.shiftBlend * C.shiftLockOffset;

    /* a câmera segue o personagem sem atraso (o suavizado de degraus já vem do yOff) */
    if (!this.camTarget) this.camTarget = new THREE.Vector3();
    this.camTarget.set(
      rp.x + rightX * off,
      rp.y + yOff + C.targetHeight,
      rp.z + rightZ * off
    );

    const cp = Math.cos(this.camPitch);
    const dir = new THREE.Vector3(sy * cp, Math.sin(this.camPitch), cy * cp).normalize();

    /* zoom suave */
    this.camZoom = damp(this.camZoom, this.camDistance, C.zoomRate, dt);

    /* oclusão: 5 raios (centro + cantos) para a câmera não atravessar paredes */
    let free = this.camZoom + 0.4;
    const right = new THREE.Vector3(rightX, 0, rightZ);
    const up = new THREE.Vector3().crossVectors(right, dir.clone().negate()).normalize();
    const o = new THREE.Vector3();
    const offs = [[0, 0], [0.35, 0.35], [-0.35, 0.35], [0.35, -0.35], [-0.35, -0.35]];
    for (const [a, b] of offs) {
      o.copy(this.camTarget).addScaledVector(right, a).addScaledVector(up, b);
      const hit = this.physics.raycast(o, dir, this.camZoom + 0.4);
      if (hit < free) free = hit;
    }
    const desired = Math.max(C.minDistance, Math.min(this.camZoom, free - 0.4));
    /* aproxima na hora quando algo bloqueia; afasta devagar quando libera */
    if (desired < this.camFinalDist) this.camFinalDist = desired;
    else this.camFinalDist = damp(this.camFinalDist, desired, 9, dt);

    if (this.firstPerson && !pl.dead) {
      pl.setVisible(false);
      const head = new THREE.Vector3(rp.x, rp.y + yOff + 4.6, rp.z);
      this.camera.position.copy(head);
      this.camera.lookAt(head.x - dir.x, head.y - dir.y, head.z - dir.z);
    } else {
      if (!pl.dead) pl.setVisible(true);
      this.camera.position.set(
        this.camTarget.x + dir.x * this.camFinalDist,
        this.camTarget.y + dir.y * this.camFinalDist,
        this.camTarget.z + dir.z * this.camFinalDist
      );
      this.camera.lookAt(this.camTarget);
    }
  }

  _updatePlayer(dt) {
    if (this._restartLock || !this.player || this.player.dead) return;
    // Do not let the first spawn free-fall while the server's authoritative
    // colliders have not arrived. Offline maps continue normally.
    if(this.network?.connected && !this._initialWorldSnapshot &&
       performance.now()-this._spawnStartedAt<8000){this.player.body.vel.y=0;return;}
    const pl = this.player, body = pl.body, v = body.vel;
    const M = CONFIG.move;
    body.prevPos.copy(body.pos);

    /* ---- entrada (relativa à câmera) ---- */
    let ix = 0, iz = 0;
    if (this.input.isDown('KeyW') || this.input.isDown('ArrowUp'))    iz += 1;
    if (this.input.isDown('KeyS') || this.input.isDown('ArrowDown'))  iz -= 1;
    if (this.input.isDown('KeyA') || this.input.isDown('ArrowLeft'))  ix -= 1;
    if (this.input.isDown('KeyD') || this.input.isDown('ArrowRight')) ix += 1;
    ix += this.input.touchMoveX || 0;
    iz += this.input.touchMoveZ || 0;

    const len = Math.hypot(ix, iz);
    if (len > 1) { ix /= len; iz /= len; }
    const hasInput = len > 0.01;

    const yaw = this.camYaw;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx =  Math.cos(yaw), rz = -Math.sin(yaw);
    const moveX = fx * iz + rx * ix;
    const moveZ = fz * iz + rz * ix;

    /* ---- aceleração linear em direção à velocidade alvo (WalkSpeed constante, sem corrida) ---- */
    const speed = this.player?.serverWalkSpeed ?? this._playerWalkSpeed ?? CONFIG.walkSpeed;
    const tvx = moveX * speed, tvz = moveZ * speed;
    const accel = body.grounded ? (hasInput ? M.groundAccel : M.groundDecel)
                                : (hasInput ? M.airAccel : M.airDecel);
    const dvx = tvx - v.x, dvz = tvz - v.z;
    const dlen = Math.hypot(dvx, dvz);
    const maxd = accel * dt;
    if (dlen <= maxd) { v.x = tvx; v.z = tvz; }
    else { v.x += dvx / dlen * maxd; v.z += dvz / dlen * maxd; }

    /* ---- pulo: coyote time + buffer; segurar espaço repete o pulo ao pousar ---- */
    if (body.grounded) this._coyote = M.coyote;
    else this._coyote = Math.max(0, this._coyote - dt);
    if (this.input.jumpQueued) { this._jumpBuffer = M.jumpBuffer; this.input.jumpQueued = false; }
    else this._jumpBuffer = Math.max(0, this._jumpBuffer - dt);
    const wantJump = this._jumpBuffer > 0 || this.input.jumpHeld || this.input.isDown('Space');
    if (wantJump && this._coyote > 0) {
      v.y = this.player?.serverJumpPower ?? CONFIG.jumpPower;
      body.grounded = false;
      this._coyote = 0;
      this._jumpBuffer = 0;
    }

    /* ---- gravidade (integração de Verlet: altura do pulo independe do framerate) ---- */
    const vy0 = v.y;
    let vy1 = vy0 - CONFIG.gravity * dt;
    if (vy1 < -CONFIG.maxFallSpeed) vy1 = -CONFIG.maxFallSpeed;
    v.y = vy1;
    this.physics.move(body, v.x * dt, (vy0 + vy1) * 0.5 * dt, v.z * dt);
    /* ---- direção do corpo ---- */
    if (this.shiftLock) {
      pl.turnRate = M.shiftLockTurnRate;
      pl.targetYaw = this.camYaw + Math.PI;
    } else {
      pl.turnRate = M.turnRate;
      if (hasInput) pl.targetYaw = Math.atan2(moveX, moveZ);
    }

    /* ---- caiu do mundo ---- */
    if (body.pos.y < CONFIG.voidY) this.damagePlayer(1e6);
  }

  _updateHealthRegen(dt) {
    if (!this.player || this.player.dead) return;
    if (this.player.health >= this.player.maxHealth) return;
    const now = performance.now() / 1000;
    if (now - this.player.lastDamageTime < CONFIG.health.regenDelay) return;
    this.player.heal(CONFIG.health.regenRate * dt);
    this._updateHealthBar();
  }

  restartPlayer() {
    if (this._restartLock) return;
    this._restartLock = true;
    this.input.clear();

    if (this.ragdoll) { try { this.ragdoll.dispose(); } catch(_) {} this.ragdoll = null; }
    if (this.player && !this.player.dead) {
      this.ragdoll = new Ragdoll(this.player, this.scene, this.physics);
      this.player.dead = true;
    }
    this.player.setVisible(false);

    const p = this.player.body.pos.clone();
    p.y += 2;
    this._spawnBurst(p, 40);

    this.chat.addMessage('SYSTEM', 'Restarting character...', '#ffd166');

    clearTimeout(this._respawnTimer);
    this._respawnTimer = setTimeout(() => {
      if (this.ragdoll) { try { this.ragdoll.dispose(); } catch(_) {} this.ragdoll = null; }
      this.player.resetHealth();
      this.player.setPosition(0, 3, 12);
      this.player.setYaw(Math.PI);
      this.player.body.vel.set(0, 0, 0);
      this.player.setVisible(true);
      this.camTarget = null;
      this.camYaw = 0;
      this.camPitch = 0.28;
      this.camDistance = CONFIG.camera.distance;
      this.camZoom = CONFIG.camera.distance;
      this._restartLock = false;
      this._updateHealthBar();
      this.chat.addMessage('SYSTEM', 'Character respawned.', '#6fe36f');
      this._requestLock();
    }, CONFIG.health.restartRespawnDelay * 1000);
  }

  _updateParticles(dt) {
    for (let i = this._particles.length - 1; i >= 0; i--) {
      const pt = this._particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        this.scene.remove(pt.mesh);
        pt.mesh.geometry.dispose();
        pt.mesh.material.dispose();
        this._particles.splice(i, 1);
        continue;
      }
      pt.vel.y -= pt.gravity * dt;
      pt.mesh.position.addScaledVector(pt.vel, dt);
      pt.mesh.rotation.x += dt * 10;
      pt.mesh.rotation.y += dt * 8;
      const s = Math.max(0.05, pt.life / pt.maxLife);
      pt.mesh.scale.setScalar(s);
    }
  }

  start() {
    if (this.fatalError) return;
    this.lastTime = performance.now();
    this.accumulator = 0;
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _loop(now) {
    requestAnimationFrame(this._loop);
    if (this.fatalError) return;
    let dt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (dt > 0.25) dt = 0.25;

    this.fpsFrames++; this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsTime);
      this.hud.setFPS(this.fps);
      this.fpsFrames = 0; this.fpsTime = 0;
    }

    this._updateCameraAngles();

    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= CONFIG.fixedStep && steps < CONFIG.maxSubSteps) {
      this._updatePreviewPhysics(CONFIG.fixedStep);
      this._updatePlayer(CONFIG.fixedStep);
      this.accumulator -= CONFIG.fixedStep;
      steps++;
    }
    if (steps === CONFIG.maxSubSteps) this.accumulator = 0;
    /* fração do passo físico atual: usada para renderizar suave em qualquer taxa de atualização */
    this.alpha = this.accumulator / CONFIG.fixedStep;
    if (this.player) this.player.alpha = this.alpha;

    this._updateHealthRegen(dt);
    this._updateParticles(dt);
    tickMarkupiaEffects(this.scene,dt);

    if (this.ragdoll) {
      try { this.ragdoll.update(dt); } catch (e) { console.warn(e); }
    }

    if (this.player && !this.player.dead) {
      const pv = this.player.body.vel;
      this.player.updateVisual(dt, Math.hypot(pv.x, pv.z));
    }

    this.network.update(dt);
    if (this.scriptRuntime) this.scriptRuntime.updateInteractions();

    this._updateCamera(dt);
    this.scriptRuntime?._updateServerBodyInterpolation(dt);
    this._updateCollisionDebug();
    this.renderer.render(this.scene, this.camera);
  }
}

/* ============================================================
   BOOT
   ============================================================ */
(async function boot() {
  const params = new URLSearchParams(location.search);
  const slug = params.get('game') || 'blocky-world';
  const statusEl = document.getElementById('loading-status');

  try {
    statusEl.textContent = 'Loading textures...';
    await __studReadyPromise;

    statusEl.textContent = 'Checking session...';
    const { data: { session } } = await sb.auth.getSession();
    if (!session || !session.user) {
      statusEl.textContent = 'Please log in on HTMLBlox first.';
      setTimeout(() => { location.href = 'index.html'; }, 1500);
      return;
    }

    statusEl.textContent = 'Loading profile...';
    const { data: profile } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (!profile) {
      statusEl.textContent = 'Profile not found.';
      setTimeout(() => { location.href = 'index.html'; }, 1500);
      return;
    }

    let gameRow;
    let isPreview = false;
    const previewKey = params.get('preview');

    if (previewKey) {
      // Preview mode — dados vêm do localStorage (Studio)
      let stored = null;
      try {
        const raw = localStorage.getItem(previewKey);
        if (raw) stored = JSON.parse(raw);
      } catch (e) {
        console.warn('[preview] read failed:', e);
      }
      if (!stored || !stored.data) {
        statusEl.textContent = 'Preview expired or missing.';
        setTimeout(() => { location.href = 'studio.html'; }, 2000);
        return;
      }
      isPreview = true;
      gameRow = {
        slug,
        name: stored.name || 'Untitled Preview',
        description: 'Private preview',
        generator: 'custom_build',
        data: stored.data,
        is_public: false,
        thumbnail_url: null
      };
      console.log('[preview] loaded', previewKey,
        '| parts:', gameRow.data.parts?.length || 0,
        '| scripts:', gameRow.data.scripts?.length || 0);
    } else {
      statusEl.textContent = 'Loading game data...';
      const { data, error } = await sb.from('games').select('*').eq('slug', slug).maybeSingle();
      if (error || !data) {
        statusEl.textContent = 'Game not found: ' + slug;
        setTimeout(() => { location.href = 'index.html'; }, 1800);
        return;
      }
      gameRow = data;
    }

    window.MarkupiaJoinScreen?.setGame(gameRow);
    window.MarkupiaJoinScreen?.setStage('Loading experience','Loading assets...',48);
    await loadStoreItems(sb);
    setupStoreRealtime(sb);
    window.MarkupiaJoinScreen?.setStage('Preparing world','Initializing engine...',65);
    const game = new Game({ gameRow, profile, isPreview });
    window.__blockyWorld = game;
    window.__markupiaShowHitboxes = (enabled=true) => game.toggleCollisionDebug(enabled);
    if (isPreview && !['localhost','127.0.0.1'].includes(location.hostname)) {
      window.MarkupiaJoinScreen?.setStage('Starting preview','Offline Studio preview',94);
    } else {
      const startedAt=performance.now();
      while (!game.fatalError) {
        const net=game.network;
        if(net?._markupiaWelcomeReceived && net?._markupiaWorldReceived) break;
        const connected=Boolean(net?.connected);
        window.MarkupiaJoinScreen?.setStage(
          connected ? 'Synchronizing world' : 'Connecting to server',
          !connected ? 'Finding server...' : !net._markupiaWelcomeReceived ? 'Joining room...' : 'Loading server world...',
          connected ? 82 : 72
        );
        if (performance.now()-startedAt>45000) {
          game._showFatalError('Could not complete server connection and world synchronization. Please try again.');
          return;
        }
        await new Promise(resolve=>setTimeout(resolve,120));
      }
      if(game.fatalError)return;
    }
    window.MarkupiaJoinScreen?.setStage('Starting experience','Ready!',100);
    game._gameStarted = true;
    game.start();
    window.MarkupiaJoinScreen?.finish();
    game._requestLock();
  } catch (err) {
    console.error(err);
    statusEl.textContent = 'Error: ' + err.message;
    setTimeout(() => { location.href = 'index.html'; }, 2200);
  }
})();
// v9.4 server GUI renderer. Never inserts server-provided HTML.
function markupiaServerGuiRender(nodes, network) {
  if (!Array.isArray(nodes)) return;
  let root=document.getElementById('markupia-server-gui-layer');
  if (!root) {root=document.createElement('div');root.id='markupia-server-gui-layer';Object.assign(root.style,{position:'fixed',inset:'0',pointerEvents:'none',zIndex:'2500'});document.body.appendChild(root);}
  root.replaceChildren();
  const elements=new Map();
  const ordered=[...nodes].slice(0,128);
  for(let pass=0;pass<ordered.length+1;pass++) {
    let changed=false;
    for(const n of ordered){
      if(!n||elements.has(n.id)||!['ScreenGui','Frame','TextLabel','TextButton','ImageLabel'].includes(n.className))continue;
      const parent=n.parentId?elements.get(n.parentId):root;
      if(!parent)continue;
      if(!n.parentId&&n.className!=='ScreenGui')continue;
      const p=n.props||{};
      const el=document.createElement(n.className==='TextButton'?'button':n.className==='ImageLabel'?'img':'div');
      el.dataset.guiId=n.id;
      Object.assign(el.style,{position:n.className==='ScreenGui'?'absolute':'absolute',boxSizing:'border-box',pointerEvents:n.className==='TextButton'?'auto':'none',display:p.Visible===false?'none':'flex',alignItems:'center',justifyContent:'center',overflow:'hidden',color:/^#[0-9a-f]{6}$/i.test(p.TextColor3)?p.TextColor3:'#fff',backgroundColor:/^#[0-9a-f]{6}$/i.test(p.BackgroundColor3)?p.BackgroundColor3:'#252a38',border:'0',fontFamily:'Arial,sans-serif',fontSize:Math.max(8,Math.min(72,Number(p.TextSize)||18))+'px',zIndex:String(Math.max(0,Math.min(999,Number(p.ZIndex)||1))),borderRadius:Math.max(0,Math.min(100,Number(p.BorderRadius)||0))+'px'});
      const pos=p.Position||{},size=p.Size||{};
      el.style.left=`calc(${Number(pos.scaleX)||0} * 100% + ${Number(pos.x)||0}px)`;
      el.style.top=`calc(${Number(pos.scaleY)||0} * 100% + ${Number(pos.y)||0}px)`;
      el.style.width=n.className==='ScreenGui'?'100%':`calc(${Number(size.scaleX)||0} * 100% + ${Number(size.x)||0}px)`;
      el.style.height=n.className==='ScreenGui'?'100%':`calc(${Number(size.scaleY)||0} * 100% + ${Number(size.y)||0}px)`;
      el.style.backgroundColor=`color-mix(in srgb, ${el.style.backgroundColor} ${(1-Math.max(0,Math.min(1,Number(p.BackgroundTransparency)||0)))*100}%, transparent)`;
      if(n.className==='ScreenGui'){el.style.background='transparent';el.style.opacity='1';}
      if(n.className==='TextLabel'||n.className==='TextButton')el.textContent=String(p.Text||'').slice(0,500);
      if(n.className==='ImageLabel'&&typeof p.Image==='string'&&p.Image.startsWith('https://'))el.src=p.Image;
      if(n.className==='TextButton')el.addEventListener('click',e=>{e.stopPropagation();const now=performance.now();if(now-(markupiaServerGuiRender._lastClick||0)<125)return;markupiaServerGuiRender._lastClick=now;network._send?.({type:'gui_click',id:n.id});});
      parent.appendChild(el);elements.set(n.id,el);changed=true;
    }
    if(!changed)break;
  }
}