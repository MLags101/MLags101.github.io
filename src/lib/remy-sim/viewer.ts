/**
 * The three.js scene and controls behind <RacingSim>. Loaded only when a visitor starts it.
 * It plays runs recorded in PyBullet (public/sims/remy/runs.json, made by
 * scripts/record-racing-runs.py); the racing policy itself is not published.
 * World axes match the training environment: meters, X forward from the start, Z up.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import URDFLoader, { type URDFRobot } from 'urdf-loader';

type Gate = { x: number; y: number; yaw: number };
type Run = { kind: 'random' | 'fixed'; seed: number; gates: Gate[]; time: number; passed: number[]; path: Float32Array };
const POST = 0.06; // m, square post
const GATE_HEIGHT = 0.6;
const OPENING = 0.55; // m between the posts
const ARENA = { x0: -2.96, x1: 4.96, y0: -2.96, y1: 4.96 };
const GATES = 5;
const N = 5; // numbers per sample: x, y, heading, left wheel, right wheel

type Mode = Run['kind'];
type View = 'overview' | 'top' | 'chase';
const RIGHT = 'right_tire_link_joint', LEFT = 'left_tire_link_joint';

export async function mountSim(root: HTMLElement) {
  const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const canvas = $<HTMLCanvasElement>('canvas');
  const stage = $('[data-stage]');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;

  const getRuns = async () => {
    const r = await fetch('/sims/remy/runs.json');
    if (!r.ok) throw new Error(`runs.json: ${r.status}`);
    const file = (await r.json()) as { dt: number; scale: number[]; runs: { kind: Mode; seed: number; gates: number[][]; time: number; passed: number[]; path: number[] }[] };
    // Paths are stored as scaled integer differences; add them up again.
    const runs = file.runs.map((q): Run => {
      const path = new Float32Array(q.path.length);
      const sum = [0, 0, 0, 0, 0];
      q.path.forEach((d, i) => (path[i] = (sum[i % N]! += d) / file.scale[i % N]!));
      return { ...q, gates: q.gates.map(([x, y, yaw]) => ({ x: x!, y: y!, yaw: yaw! })), path };
    });
    return { dt: file.dt, runs };
  };
  const manager = new THREE.LoadingManager();
  const meshes = new Promise<void>((done, fail) => {
    manager.onLoad = () => done();
    manager.onError = (url) => fail(new Error(`could not load ${url}`));
  });
  const urdf = new URDFLoader(manager);
  const gltf = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  urdf.loadMeshCb = (url, _m, _mat, done) => gltf.load(url, (g) => done(g.scene), undefined, (e) => done(new THREE.Object3D(), e as Error));
  let robot: URDFRobot, runs: Run[], dt: number;
  try {
    const [file, bot] = await Promise.all([getRuns(), urdf.loadAsync('/robots/remy/remy.urdf') as Promise<URDFRobot>, meshes]);
    [runs, dt, robot] = [file.runs, file.dt, bot];
  } catch (e) {
    renderer.dispose();
    throw e;
  }

  // ── scene ──
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 60);
  camera.up.set(0, 0, 1);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6a717c, 2.4));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1.5, -2.5, 7);
  sun.target.position.set(1, 1, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 14 });
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const mid = [(ARENA.x0 + ARENA.x1) / 2, (ARENA.y0 + ARENA.y1) / 2] as const;
  const span = ARENA.x1 - ARENA.x0;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(span, span), new THREE.MeshStandardMaterial({ roughness: 0.95 }));
  floor.position.set(mid[0], mid[1], -0.002);
  floor.receiveShadow = true;
  const lineMat = new THREE.LineBasicMaterial({ transparent: true });
  const edgeMat = new THREE.LineBasicMaterial();
  const lines: THREE.Vector3[] = [];
  for (let v = Math.ceil(ARENA.x0 * 2) / 2; v <= ARENA.x1; v += 0.5) {
    lines.push(new THREE.Vector3(v, ARENA.y0, 0), new THREE.Vector3(v, ARENA.y1, 0));
    lines.push(new THREE.Vector3(ARENA.x0, v, 0), new THREE.Vector3(ARENA.x1, v, 0));
  }
  const grid = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), lineMat);
  const corners = [[ARENA.x0, ARENA.y0], [ARENA.x1, ARENA.y0], [ARENA.x1, ARENA.y1], [ARENA.x0, ARENA.y1]] as const;
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners.map(([x, y]) => new THREE.Vector3(x, y, 0.002))), edgeMat);
  scene.add(floor, grid, edge);

  const rover = new THREE.Group();
  robot.rotation.z = -Math.PI / 2; // the URDF drives along +Y
  // The real rover is black, which disappears on the floor; draw it light here.
  const body = new THREE.MeshStandardMaterial({ color: 0xd3d7dd, roughness: 0.55 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x4a4e55, roughness: 0.9 });
  robot.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = true;
    let p: THREE.Object3D | null = o;
    while (p && !/_tire_link$/.test(p.name)) p = p.parent;
    o.material = p ? rubber : body;
  });
  rover.add(robot);
  scene.add(rover);

  const TRAIL = 1 + Math.max(...runs.map((r) => r.path.length / N));
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 6), 3));
  const trailMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const index = new Uint16Array((TRAIL - 1) * 6);
  for (let i = 0; i < TRAIL - 1; i++) index.set([i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2], i * 6);
  trailGeo.setIndex(new THREE.BufferAttribute(index, 1));
  const trail = new THREE.Mesh(trailGeo, trailMat);
  trail.frustumCulled = false;
  scene.add(trail);
  /** Draws the path up to a sample. */
  const drawTrail = (samples: number) => trailGeo.setDrawRange(0, Math.max(0, Math.min(samples, TRAIL) - 1) * 6);
  const layTrail = (path: Float32Array) => {
    const p = trailGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < Math.min(TRAIL, path.length / N); i++) {
      const [x, y, yaw] = [path[i * N]!, path[i * N + 1]!, path[i * N + 2]!];
      const nx = -Math.sin(yaw) * 0.012, ny = Math.cos(yaw) * 0.012;
      p.setXYZ(i * 2, x + nx, y + ny, 0.004);
      p.setXYZ(i * 2 + 1, x - nx, y - ny, 0.004);
    }
    p.needsUpdate = true;
    drawTrail(0);
  };

  // ── gates ──
  const mat = {
    next: new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    todo: new THREE.MeshStandardMaterial({ roughness: 0.7 }),
    done: new THREE.MeshStandardMaterial({ roughness: 0.7 }),
  };
  const arrowMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, side: THREE.DoubleSide });
  const postGeo = new THREE.BoxGeometry(POST, POST, GATE_HEIGHT).translate(0, 0, GATE_HEIGHT / 2);
  const arrowGeo = new THREE.ShapeGeometry(new THREE.Shape([[0.1, 0], [-0.05, 0.08], [-0.02, 0], [-0.05, -0.08]].map(([x, y]) => new THREE.Vector2(x, y))));
  const numberTex = (n: number) => {
    const c = Object.assign(document.createElement('canvas'), { width: 96, height: 96 });
    const g = c.getContext('2d')!;
    g.fillStyle = 'rgba(8,9,11,.82)';
    g.beginPath();
    g.arc(48, 48, 44, 0, 7);
    g.fill();
    g.fillStyle = '#fff';
    g.font = '600 54px "Geist Mono Variable", ui-monospace, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n), 48, 52);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  type GateView = { group: THREE.Group; posts: THREE.Mesh[] };
  const gateViews: GateView[] = Array.from({ length: GATES }, (_, i) => {
    const group = new THREE.Group();
    const pair = [1, -1].map((side) => {
      const m = new THREE.Mesh(postGeo, mat.todo);
      m.position.set(0, (side * (OPENING + POST)) / 2, 0);
      m.castShadow = true;
      return m;
    });
    const arrow = new THREE.Mesh(arrowGeo, arrowMat);
    arrow.position.z = 0.003;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: numberTex(i + 1), depthTest: false }));
    label.position.z = GATE_HEIGHT + 0.13;
    label.scale.setScalar(0.2);
    group.add(...pair, arrow, label);
    scene.add(group);
    return { group, posts: pair };
  });

  const recolor = () => {
    const css = getComputedStyle(root);
    const c = (name: string) => new THREE.Color(css.getPropertyValue(name).trim());
    const light = document.documentElement.dataset.theme === 'light';
    (floor.material as THREE.MeshStandardMaterial).color.copy(light ? c('--surface-2') : new THREE.Color('#3a414c'));
    lineMat.color.copy(light ? c('--line-strong') : new THREE.Color('#5a626e'));
    lineMat.opacity = light ? 0.9 : 0.55;
    edgeMat.color.copy(c('--text-3'));
    mat.next.color.copy(c('--accent'));
    mat.todo.color.copy(c(light ? '--text-3' : '--text-2'));
    mat.done.color.copy(c('--ok'));
    arrowMat.color.copy(c('--text-3'));
    trailMat.color.copy(c('--accent'));
    dirty = true;
  };

  // ── state ──
  let run = runs[0]!;
  let time = 0; // s into the run
  let playing = false;
  let view: View = 'overview';
  let pace = 1;
  let dirty = true;

  const el = {
    run: $<HTMLButtonElement>('[data-run]'),
    result: $('[data-result]'),
    time: $('[data-time]'),
    speed: $('[data-speed]'),
    gate: $('[data-gate]'),
    course: $('[data-course]'),
  };
  const pick = <T extends string>(attr: string) => [...root.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`)].map((b) => [b, b.dataset[attr] as T] as const);
  const length = () => (run.path.length / N - 1) * dt;

  function reset() {
    time = 0;
    el.result.textContent = '';
    el.result.dataset.state = '';
    setPlaying(false);
  }

  function setPlaying(on: boolean) {
    if (on && time >= length()) reset();
    playing = on;
    el.run.textContent = on ? 'Pause' : time > 0 && time < length() ? 'Resume' : 'Run';
    el.run.setAttribute('aria-pressed', String(on));
    dirty = true;
  }

  function show(next: Run) {
    run = next;
    el.course.textContent = run.kind === 'fixed' ? 'Fixed course' : `Random course ${run.seed + 1}`;
    for (const [b, m] of pick<Mode>('mode')) b.setAttribute('aria-pressed', String(m === run.kind));
    run.gates.forEach((g, i) => {
      gateViews[i]!.group.position.set(g.x, g.y, 0);
      gateViews[i]!.group.rotation.z = g.yaw;
    });
    layTrail(run.path);
    reset();
    if (view !== 'chase') aim(view);
  }

  // ── camera ──
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableZoom = false; // the page keeps the scroll wheel
  controls.maxPolarAngle = 1.45;
  controls.enableDamping = !reduceMotion;
  controls.addEventListener('change', () => (dirty = true));
  controls.addEventListener('start', () => view === 'chase' && setView('overview', false));
  function aim(v: View) {
    const xs = [0, ...run.gates.map((g) => g.x)], ys = [0, ...run.gates.map((g) => g.y)];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // Farthest-apart gates decide the distance; narrow screens need more.
    const r = Math.max(0.9, Math.hypot(x1 - x0, y1 - y0) / 2) + 0.45;
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect);
    const d = r / (v === 'top' ? half : half * 1.12);
    controls.target.set(cx, cy, 0);
    if (v === 'top') camera.position.set(cx - 0.001, cy, d);
    else camera.position.set(cx - d * 0.5, cy - d * 0.5, d * 0.71);
    controls.update();
    dirty = true;
  }
  function setView(v: View, move = true) {
    view = v;
    for (const [b, k] of pick<View>('view')) b.setAttribute('aria-pressed', String(k === v));
    if (v !== 'chase' && move) aim(v);
    dirty = true;
  }
  const behind = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  function chase(x: number, y: number, yaw: number, dt: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    behind.set(x - c * 1.05, y - s * 1.05, 0.55);
    ahead.set(x + c * 0.5, y + s * 0.5, 0.1);
    const k = dt > 0 ? 1 - Math.exp(-dt * 7) : 1;
    camera.position.lerp(behind, k);
    controls.target.lerp(ahead, k);
    camera.lookAt(controls.target);
  }

  // ── buttons ──
  const random = runs.filter((r) => r.kind === 'random');
  const fixed = runs.find((r) => r.kind === 'fixed')!;
  const newRandom = () => {
    const others = random.filter((r) => r !== run);
    show(others[Math.floor(Math.random() * others.length)]!);
  };
  for (const [b, m] of pick<Mode>('mode'))
    b.addEventListener('click', () => {
      if (m === 'fixed') show(fixed);
      else newRandom();
      setPlaying(true);
    });
  el.run.addEventListener('click', () => setPlaying(!playing));
  $('[data-restart]').addEventListener('click', () => reset());
  for (const [b, v] of pick<View>('view')) b.addEventListener('click', () => setView(v));
  for (const [b, v] of pick('pace'))
    b.addEventListener('click', () => {
      pace = Number(v);
      for (const [o, k] of pick('pace')) o.setAttribute('aria-pressed', String(k === v));
    });
  for (const b of root.querySelectorAll<HTMLButtonElement>('button[disabled]')) b.disabled = false;

  // ── loop ──
  let visible = true, raf = 0, before = 0;
  function frame(now: number) {
    raf = visible && !document.hidden ? requestAnimationFrame(frame) : 0;
    const step = Math.min(0.1, before ? (now - before) / 1000 : 0);
    before = raf ? now : 0;
    if (playing) {
      time = Math.min(length(), time + step * pace);
      if (time >= length()) {
        el.result.dataset.state = 'finish';
        el.result.textContent = `Finished in ${run.time.toFixed(2)} s`;
        setPlaying(false);
      }
      dirty = true;
    }
    controls.update();
    if (!dirty && view !== 'chase') return;
    // Draw between the two recorded samples around the current time.
    const last = run.path.length / N - 1;
    const i = Math.min(last - 1, Math.floor(time / dt)), f = time / dt - i;
    const at = (k: number) => run.path[i * N + k]! + (run.path[(i + 1) * N + k]! - run.path[i * N + k]!) * f;
    const [x, y, yaw] = [at(0), at(1), at(2)];
    const speed = time > 0 ? Math.hypot(run.path[(i + 1) * N]! - run.path[i * N]!, run.path[(i + 1) * N + 1]! - run.path[i * N + 1]!) / dt : 0;
    const passed = time >= length() ? run.gates.length : run.passed.filter((t) => t <= time).length;
    rover.position.set(x, y, 0);
    rover.rotation.z = yaw;
    robot.setJointValue(LEFT, -at(3));
    robot.setJointValue(RIGHT, at(4));
    drawTrail(time > 0 ? Math.ceil(time / dt) + 1 : 0);
    gateViews.forEach((v, k) => v.posts.forEach((p) => (p.material = k < passed ? mat.done : k === passed ? mat.next : mat.todo)));
    if (view === 'chase') chase(x, y, yaw, step);
    el.time.textContent = Math.min(time, run.time).toFixed(2);
    el.speed.textContent = speed.toFixed(2);
    el.gate.textContent = `${passed}/${run.gates.length}`;
    renderer.render(scene, camera);
    dirty = false;
  }
  const wake = () => {
    if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
  };
  new IntersectionObserver(([e]) => {
    visible = !!e?.isIntersecting;
    wake();
  }).observe(stage);
  document.addEventListener('visibilitychange', wake);
  let sized = false;
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (sized && view !== 'chase') aim(view);
    sized = dirty = true;
  }).observe(canvas);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const { clientWidth: w, clientHeight: h } = canvas;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  recolor();
  show(random.find((r) => r.seed + 1 === Number(root.dataset.seed)) ?? random[0]!);
  setView('overview');
  if (!reduceMotion) setPlaying(true);
  wake();
}
