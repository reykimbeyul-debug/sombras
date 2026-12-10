import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// --- CONFIGURACIÓN ---
const WORLD_W = 240; // Metros del servidor
const SCALE = 1; // 1 servidor unit = 1 escena unit (simplificado)
const PLAYER_HEIGHT = 1.8; // Altura del personaje humano
const CAMERA_DISTANCE = 35;

// --- GLOBALES ---
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050506); // Oscuridad gótica
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
document.getElementById('scene').appendChild(renderer.domElement);

// --- CONTROLES Y LUZ ---
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; // Suavidad cinematográfica
controls.dampingFactor = 0.05;
controls.maxDistance = CAMERA_DISTANCE;
controls.minDistance = 10;
camera.position.set(0, 15, 35);
controls.target.set(0, 1, 0);

const ambientLight = new THREE.AmbientLight(0x404060, 2);
scene.add(ambientLight);
const sunLight = new THREE.DirectionalLight(0xffe0c0, 2.5);
sunLight.position.set(15, 30, 20);
scene.add(sunLight);

// --- MÉTODOS DE CARGA ---
const loader = new GLTFLoader();
const models = {
  soldier: null,
  monster: null,
};

function loadModel(key, path) {
  return new Promise((resolve, reject) => {
    loader.load(path, (gltf) => {
      models[key] = gltf.scene;
      resolve(gltf.scene);
    }, undefined, (error) => {
      console.error(`Error loading model ${key} from ${path}:`, error);
      reject(error);
    });
  });
}

// --- ORQUESTACIÓN ---
let isGameActive = false;
let currentMap = 'city';
let playerMesh = null;
let zombieMeshes = new Map();

async function initializeResources() {
  try {
    await Promise.all([
      loadModel('soldier', '/models/Soldier.glb'),
      loadModel('monster', '/models/Monster.glb'),
    ]);
    console.log("✅ Modelos cargados exitosamente.");
    document.dispatchEvent(new CustomEvent('resources-ready'));
  } catch (e) {
    console.error("❌ Fallo al cargar recursos 3D. El juego no iniciará.");
    document.dispatchEvent(new CustomEvent('resources-error', { detail: e.message }));
  }
}

// --- ESCENA Y MAPA ---
function createMapEnvironment(mapId, obs, spawns) {
  // Limpiar escena
  scene.children.filter(c => c instanceof THREE.Mesh && !c.name.startsWith('light')).forEach(c => scene.remove(c));
  zombieMeshes.clear();
  
  // 1. Suelo oscuro con textura simulada
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_W, WORLD_W),
    new THREE.MeshStandardMaterial({ color: 0x121418, metalness: 0.2, roughness: 0.9 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.name = 'floor';
  scene.add(floor);

  // 2. Edificios góticos (bloques simples con ventanas simuladas)
  for (let i = 0; i < 12; i++) {
    const w = 10 + Math.random() * 15;
    const h = 12 + Math.random() * 25;
    const d = 10 + Math.random() * 15;
    const x = (Math.random() - 0.5) * (WORLD_W - 40);
    const z = (Math.random() - 0.5) * (WORLD_W - 40);
    
    const building = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial({ color: 0x1e2024, metalness: 0.3, roughness: 0.8 })
    );
    building.position.set(x, h / 2, z);
    building.name = `building_${i}`;
    scene.add(building);
    
    // Ventanas simuladas (cubos pequeños iluminados)
    const winCount = Math.floor(h / 4);
    for (let j = 0; j < winCount; j++) {
      const win = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 0.1),
        new THREE.MeshBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.6 })
      );
      win.position.set(x + w/2 - 1, 4 + j * 4, z);
      scene.add(win);
    }
  }

  // 3. Obstáculos del servidor (coches, contenedores, barricadas)
  obs.forEach((o, index) => {
    const geom = new THREE.BoxGeometry(o.w, o.h, o.d);
    const mat = new THREE.MeshStandardMaterial({ color: 0x3c3f45, metalness: 0.4, roughness: 0.7 });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(o.x, o.h / 2, o.z);
    mesh.name = `obstacle_${index}`;
    scene.add(mesh);
  });

  // 4. Farolas con luz puntual
  for (let i = 0; i < 8; i++) {
    const x = (Math.random() - 0.5) * (WORLD_W - 60);
    const z = (Math.random() - 0.5) * (WORLD_W - 60);
    
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.2, 6, 8),
      new THREE.MeshStandardMaterial({ color: 0x2a2d33 })
    );
    pole.position.set(x, 3, z);
    scene.add(pole);
    
    const lampLight = new THREE.PointLight(0xffd700, 1, 12);
    lampLight.position.set(x, 6, z);
    scene.add(lampLight);
  }

  // 5. Jugador en spawn inicial
  if (playerMesh) scene.remove(playerMesh);
  const playerGeom = models.soldier.children[0]?.geometry.clone() || new THREE.BoxGeometry(0.5, PLAYER_HEIGHT, 0.5);
  const playerMat = models.soldier.children[0]?.material.clone() || new THREE.MeshStandardMaterial({ color: 0xff6b6b });
  playerMesh = new THREE.Mesh(playerGeom, playerMat);
  playerMesh.scale.setScalar(1.25);
  playerMesh.name = 'player';
  scene.add(playerMesh);
  
  // 6. Ambientación cinematográfica
  scene.fog = new THREE.FogExp2(0x0a0b0e, 0.015); // Niebla densa gótica
  
  // Luna gótica
  const moon = new THREE.PointLight(0xffe0c0, 0.8, 100);
  moon.position.set(0, 30, -40);
  scene.add(moon);
  
  // Luz ambiental tenue
  const ambient = new THREE.AmbientLight(0x202030, 0.5);
  scene.add(ambient);
  
  // Luz direccional (luz de luna)
  const dirLight = new THREE.DirectionalLight(0xffe0c0, 1.5);
  dirLight.position.set(15, 30, 20);
  dirLight.castShadow = true;
  scene.add(dirLight);
}

// --- BUCLE PRINCIPAL ---
let lastTime = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  
  const dt = Math.min((now - lastTime) / 1000, 1 / 20);
  lastTime = now;

  controls.update();
  
  // 1. Red: suavizar posiciones y enviar input
  Net.smooth(dt);
  const v = Net.vector();
  Net.sendInput(v.dx, v.dy, v.angle, v.run);

  // 2. Eventos del servidor
  const ev = Net.drainEvents();
  for (const e of ev) {
    if (e.e === 'wave') {
      const banner = document.getElementById('wave-banner');
      document.getElementById('wave-banner-num').textContent = Net.state.wave;
      banner.classList.remove('hidden');
      banner.classList.add('show');
      setTimeout(() => banner.classList.remove('show'), 4000);
    }
    if (e.e === 'ph') {
      const vignette = document.getElementById('dmg-vignette');
      vignette.classList.add('on');
      setTimeout(() => vignette.classList.remove('on'), 200);
    }
  }

  // Actualizar HUD desde el estado del servidor
  const me = Net.state.players.get(Net.state.myId);
  if (me) {
    document.getElementById('hp-fill').style.width = Math.max(0, me.hp) + '%';
    document.getElementById('hp-text').textContent = me.hp;
    document.getElementById('ammo-weapon').textContent = me.w.toUpperCase();
    document.getElementById('ammo-count').textContent = me.am;
    document.getElementById('score-val').textContent = me.sc;
    if (me.al === 0) {
      document.getElementById('death-screen').classList.remove('hidden');
    }
  }
  document.getElementById('wave-num').textContent = Net.state.wave;
  document.getElementById('room-code').textContent = Net.state.roomCode;

  renderer.render(scene, camera);
}

// Pantalla de carga
function showLoading(show) {
  document.getElementById('loading').classList.toggle('hidden', !show);
}

// Eventos globales
document.addEventListener('cx-auth', (e) => {
  console.log("🔑 Autenticación exitosa. Iniciando carga de recursos...");
  document.getElementById('menu-session-user').textContent = (e.detail && e.detail.user) || 'Invitado';
  showPanel('menu');
  initializeResources();
});

document.addEventListener('resources-ready', () => {
  console.log("🚀 Recursos listos. Inicializando mapa...");
  const roomData = Net.state;
  createMapEnvironment(roomData.map, roomData.obs, roomData.spawns);
  animate();
});

document.addEventListener('resources-error', (e) => {
  console.error("❌ Falla crítica de recursos.", e.detail);
  showLoading(false);
  const t = document.getElementById('toast');
  t.innerHTML = '<div class="toast-item">Error cargando recursos 3D</div>';
});

// Mapa recibido del servidor
Net.onMap = (state) => {
  createMapEnvironment(state.map, state.obs, state.spawns);
};

// Inicializar conexión al cargar la página
Net.join(Net.state.roomCode, Net.state.map, {});