// Hero: pin-art capsule bars + the Blender emblem with neon bloom. Scroll fades it out.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const canvas = document.getElementById("gl");
const still = new URLSearchParams(location.search).has("still");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(0x040509, 1);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x040509, 17, 24);
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
camera.position.set(0, 0, 15);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.12;

// ---------- lights: cool key from top right, blue glow behind the emblem ----------
const key = new THREE.DirectionalLight(0x8ea6ff, 1.25); key.position.set(5, 10, 3); scene.add(key);
const fill = new THREE.DirectionalLight(0x2a40b0, 0.18); fill.position.set(-8, -2, 4); scene.add(fill);
const glow = new THREE.PointLight(0x2f45ff, 5, 5, 2); glow.position.set(0, 0.4, 0.2); scene.add(glow);
scene.add(new THREE.AmbientLight(0x050a1c, 0.25));

// ---------- bars: one capsule, stretched per instance in the vertex shader ----------
const R = 0.15, ROWH = R * 2.08;
const cap = new THREE.CapsuleGeometry(R, 1, 8, 20); cap.rotateZ(Math.PI / 2); // axis along x, caps at |x|>=0.5
const barMat = new THREE.MeshStandardMaterial({ color: 0x1a2a52, roughness: 0.34, metalness: 0.45 });
barMat.onBeforeCompile = (sh) => {
  sh.vertexShader = sh.vertexShader
    .replace("#include <common>", "#include <common>\nattribute float aLen;")
    .replace("#include <begin_vertex>", "vec3 transformed = vec3(position);\ntransformed.x += sign(position.x) * (aLen - 1.0) * 0.5;");
};
const ROWS = 44, LAYERS = 3, SEGS = 6;
const N = ROWS * 2 * LAYERS * SEGS;
const bars = new THREE.InstancedMesh(cap, barMat, N);
const aLen = new Float32Array(N);
cap.setAttribute("aLen", new THREE.InstancedBufferAttribute(aLen, 1));
bars.frustumCulled = false; // instances are stretched in the shader, so the computed bounds are wrong
scene.add(bars);
const seed = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const rowData = [];
for (let r = 0; r < ROWS; r++) {
  for (const s of [-1, 1]) for (let k = 0; k < LAYERS; k++) {
    const id = r * 97 + k * 13 + (s > 0 ? 500 : 0);
    // each row is a chain of short capsules with small gaps, so ends show all across the screen
    const segs = []; let o = 0;
    for (let j = 0; j < SEGS; j++) { const len = 0.7 + seed(id + j * 7) * 2.4; segs.push({ o, len }); o += len + 0.1 + seed(id + j * 11) * 0.35; }
    rowData.push({ y: (r - (ROWS - 1) / 2) * ROWH + (k % 2) * ROWH * 0.5, s, k, z: -1.3 - k * 0.42, jit: seed(id), sp: 0.25 + seed(id + 3) * 0.35, segs });
  }
}
const dummy = new THREE.Object3D();
let width = 14;
// where the bars of a row end: an X opening around the emblem, plus slow waves
function edge(y, s, t) {
  const top = 15 * ROWH;                                           // shape calibrated on the 16:10 desktop frame
  const down = Math.min(1.15, Math.max(0, (top - y) / (2 * top))); // 0 at the top, 1 at the bottom of a desktop screen
  const open = 0.9 + down * down * 4.6 + (s > 0 ? 0.6 * Math.max(0, 0.55 - Math.abs(down - 0.45)) : 0);
  const tilt = s * (y * 0.35);                                     // the two sides drift apart like an X
  const wave = Math.sin(y * 1.7 + t * 0.5 * s) * 0.5 + Math.sin(y * 4.9 - t * 0.8) * 0.2;
  return Math.max(0.2, open + tilt + wave);
}
let split = 0; // scroll: the bars part like doors
function layoutBars(t) {
  const far = width * 0.62 + split * width * 0.6;
  let i = 0;
  for (const b of rowData) {
    const e = edge(b.y, b.s, t);
    const tip = e + b.k * 0.35 + b.jit * 0.45 + Math.sin(b.y * 1.3 + b.k * 2.1 + t * b.sp * 0.6) * 0.3 + split * split * width * 0.5;
    for (const g of b.segs) {
      const x0 = tip + g.o, len = x0 > far ? 0.001 : Math.min(g.len, far + 1 - x0);
      dummy.position.set(b.s * (x0 + len / 2), b.y, b.z);
      dummy.updateMatrix();
      bars.setMatrixAt(i, dummy.matrix);
      aLen[i++] = Math.max(0.001, len);
    }
  }
  bars.instanceMatrix.needsUpdate = true;
  cap.attributes.aLen.needsUpdate = true;
}

// ---------- emblem ----------
const emblem = new THREE.Group(); scene.add(emblem);
const neonMats = [];
const draco = new DRACOLoader().setDecoderPath("https://cdn.jsdelivr.net/npm/three@0.169.0/examples/jsm/libs/draco/");
new GLTFLoader().setDRACOLoader(draco).load("/models/emblem.glb", (g) => {
  const root = g.scene;
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name.startsWith("Glass")) {
      o.material = new THREE.MeshPhysicalMaterial({ color: 0x15276e, metalness: 0.7, roughness: 0.22, transmission: 0.0, thickness: 0.6, ior: 1.5, clearcoat: 1, clearcoatRoughness: 0.04, transparent: true, opacity: 0.92, envMapIntensity: 2.4, emissive: 0x1a2fa8, emissiveIntensity: 0.32, sheen: 1, sheenColor: 0x4a63ff, sheenRoughness: 0.3 });
    } else if (o.name.includes("Neon")) {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x2b45ff).multiplyScalar(3), toneMapped: false, transparent: true });
      neonMats.push(m); o.material = m;
    } else if (o.name.startsWith("Blade")) {
      o.material = new THREE.MeshPhysicalMaterial({ color: 0x0d1636, metalness: 0.8, roughness: 0.18, clearcoat: 1, transparent: true });
    }
  });
  root.scale.setScalar(4.3);
  emblem.add(root);
  canvas.classList.add("ready");
});

// ---------- post ----------
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 8 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.95, 0.3, 0.14);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); composer.setSize(w, h); bloom.setSize(w, h);
  camera.aspect = w / h;
  // keep the emblem the same share of the height on any screen, a bit smaller on phones
  camera.position.z = w / h < 0.8 ? 38 : 15;
  scene.fog.near = camera.position.z + 2; scene.fog.far = camera.position.z + 9;
  camera.updateProjectionMatrix();
  const dist = camera.position.z + 1.6;
  width = 2 * dist * Math.tan(THREE.MathUtils.degToRad(15)) * camera.aspect + 2;
}
addEventListener("resize", resize); resize();

// ---------- input + scroll ----------
const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener("pointermove", (e) => { mouse.tx = e.clientX / innerWidth - 0.5; mouse.ty = e.clientY / innerHeight - 0.5; });
let scrollP = 0;
const hero = document.querySelector(".hero");
const onScroll = () => { scrollP = Math.min(1, Math.max(0, scrollY / (innerHeight * 0.9))); document.documentElement.style.setProperty("--hp", scrollP.toFixed(4)); };
addEventListener("scroll", onScroll, { passive: true }); onScroll();

const clock = new THREE.Clock();
function frame() {
  const t = still ? 2 : clock.getElapsedTime();
  mouse.x += (mouse.tx - mouse.x) * 0.05; mouse.y += (mouse.ty - mouse.y) * 0.05;
  layoutBars(t);
  const p = scrollP, ease = p * p * (3 - 2 * p);
  // idle: slow sway and breathing neon, as in the hero reference
  // scroll (our own): the bars part like doors, the emblem lies back and sinks into the dark
  split = ease;
  emblem.rotation.y = Math.sin(t * 0.45) * 0.22 * (1 - ease) + mouse.x * 0.35;
  emblem.rotation.x = Math.sin(t * 0.33) * 0.06 - mouse.y * 0.2 - ease * 1.25;
  emblem.position.y = 0.15 + Math.sin(t * 0.8) * 0.06 - ease * 0.8;
  emblem.position.z = -ease * 6;
  const pulse = 0.82 + Math.sin(t * 1.6) * 0.12 + Math.sin(t * 4.3) * 0.04;
  const fade = 1 - Math.max(0, (p - 0.7) / 0.3);                  // neon stays lit until the very end
  neonMats.forEach((m) => { m.opacity = fade; m.color.setRGB(0.1 * pulse, 0.2 * pulse, 1.9 * pulse); });
  emblem.children[0]?.traverse((o) => { if (o.isMesh && o.material.transparent && !neonMats.includes(o.material)) o.material.opacity = 0.92 * fade; });
  glow.intensity = 5 * pulse * fade;
  barMat.color.setHex(0x1a2a52).multiplyScalar(1 - ease * 0.4);
  key.intensity = 1.25 * (1 - ease * 0.6);
  camera.position.x = mouse.x * 0.4; camera.position.y = -mouse.y * 0.25 + ease * 1.5;
  camera.lookAt(0, 0, 0);
  canvas.style.opacity = String(1 - Math.max(0, (p - 0.75) / 0.25));
  if (p < 1) composer.render();
  if (!still) requestAnimationFrame(frame);
}
frame();
if (still) setTimeout(frame, 1200);
