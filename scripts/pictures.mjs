// Makes the pictures in hardwire/static/parts/, which stand beside the parts in the build guide and in the Hardware Explorer. They show the models of the
// 3D view, so run this again after a change to those or to parts.json:
//
//   node scripts/pictures.mjs
//
// Then open the address that it prints in Chrome or Firefox, on a computer with a graphics card. It ends by itself.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, extname } from 'node:path';

const HARDWIRE = new URL('../hardwire/', import.meta.url);
const PICTURES = new URL('static/parts/', HARDWIRE);
const MIME = { '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2' };

// This part runs in the browser.
async function draw() {
  const { Box3, DirectionalLight, PerspectiveCamera, PMREMGenerator, Scene, Vector3, WebGLRenderer } = await import('/static/vendor/three.js');
  const [{ TYPES, usual }, { Model }, { makeStudio }] = await Promise.all(['netlist', 'parts3d', 'workbench3d'].map((name) => import(`/static/${name}.js`)));
  const [SIZE, FINER, SHOTS] = [192, 3, 8]; // pixels; drawn so much larger; and so many times, each with the light in another place, for soft shadows
  const [FROM, LIGHT] = [[-0.45, 0.95, 0.8], [-0.95, 1.3, -0.35]].map((at) => new Vector3(...at).normalize());

  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(SIZE * FINER, SIZE * FINER, false);
  Object.assign(renderer, { toneMapping: 4 }); // as in the 3D view
  Object.assign(renderer.shadowMap, { enabled: true, type: 0 });
  const scene = new Scene();
  scene.environment = new PMREMGenerator(renderer).fromScene(makeStudio(), 0, 0.1, 100, { size: 512 }).texture;
  const key = new DirectionalLight('#fff4e6', 2.6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow, { bias: -0.0003, normalBias: 0.06 });
  scene.add(key, key.target);
  const camera = new PerspectiveCamera(24, 1);
  const picture = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const ink = picture.getContext('2d');

  async function shoot(part) {
    const { solder, own_wires: hasWires, numbers } = TYPES[part.type];
    const model = new Model(part, !solder && !hasWires && !numbers); // what goes into a breadboard stands, the rest lies on the desk
    scene.add(model.group);
    model.group.updateMatrixWorld(true);
    const box = new Box3();
    model.group.traverse((o) => {
      const one = o.isMesh && new Box3().setFromObject(o);
      if (one && !(o.material.transparent && one.max.y - one.min.y < 0.01)) box.union(one); // without the shadow on the desk, which is flat
    });
    const [middle, size] = [box.getCenter(new Vector3()), box.getSize(new Vector3())];
    const r = size.length() / 2;

    // as near as all eight corners of the box allow
    camera.position.copy(middle).add(FROM);
    camera.lookAt(middle);
    camera.updateMatrixWorld(true);
    const [right, up] = [0, 1].map((n) => new Vector3().setFromMatrixColumn(camera.matrixWorld, n));
    const wide = Math.tan((camera.fov * Math.PI) / 360) * 0.95;
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1).multiply(size).multiplyScalar(0.5));
    const far = Math.max(...corners.map((c) => Math.max(Math.abs(c.dot(right)), Math.abs(c.dot(up))) / wide + c.dot(FROM)));
    camera.position.copy(middle).addScaledVector(FROM, far);
    Object.assign(camera, { near: far / 20, far: far * 3 });
    camera.updateProjectionMatrix();
    key.target.position.copy(middle);
    Object.assign(key.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: r, far: r * 5 });
    key.shadow.camera.updateProjectionMatrix();

    ink.clearRect(0, 0, SIZE, SIZE);
    Object.assign(ink, { globalCompositeOperation: 'lighter', globalAlpha: 1 / SHOTS, imageSmoothingQuality: 'high' });
    for (let i = 0; i < SHOTS; i++) {
      const [away, turn] = [0.12 * Math.sqrt((i + 0.5) / SHOTS), 2.4 * i];
      key.position.copy(LIGHT).add(new Vector3(away * Math.cos(turn), 0, away * Math.sin(turn))).normalize().multiplyScalar(r * 3).add(middle);
      renderer.render(scene, camera);
      ink.drawImage(renderer.domElement, 0, 0, SIZE, SIZE);
    }
    model.dispose();
    return new Promise((done) => picture.toBlob(done, 'image/webp', 0.88));
  }

  let made = 0;
  for (const [type, t] of Object.entries(TYPES)) {
    if (t.own) continue;
    const looks = (t.looks ?? []).reduce((all, name) => all.flatMap((one) => t.settings[name].map((value) => ({ ...one, [name]: value }))), [{}]);
    for (const look of looks) {
      const part = { id: type, type, ...look, unmarked: !t.dip }; // of each chip there is one of its own, with its number on it
      for (const name of Object.keys(t.settings ?? {})) part[name] ??= usual(part, name);
      const image = await shoot(part);
      if (image.type !== 'image/webp') throw new Error('This browser can\u2019t write WebP. Take Chrome or Firefox.');
      await fetch(`/static/parts/${[type, ...Object.values(look)].join('-')}.webp`, { method: 'POST', body: image });
      document.body.append(Object.assign(new Image(), { src: URL.createObjectURL(image), title: type }));
      document.title = `${++made} pictures`;
    }
  }
}

const page = `<!doctype html><meta charset="utf-8"><style>body { background: #101114; color: #fff }</style>
<script type="module">(${draw})().then(() => fetch('/done', { method: 'POST' }), (error) => (document.body.append(error.stack), fetch('/failed', { method: 'POST', body: error.stack })));</script>`;

const pictures = new Map();
const server = createServer((request, reply) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const body = [];
  request.on('data', (piece) => body.push(piece));
  request.on('end', () => {
    try {
      if (request.method === 'GET') return reply.setHeader('Content-Type', pathname === '/' ? 'text/html' : MIME[extname(pathname)] ?? 'application/octet-stream').end(pathname === '/' ? page : readFileSync(new URL(`.${pathname}`, HARDWIRE)));
      const said = Buffer.concat(body);
      reply.end();
      if (pathname.startsWith('/static/parts/')) return pictures.set(basename(pathname), said);
      if (pathname !== '/done') throw new Error(said);
      rmSync(PICTURES, { recursive: true, force: true }); // also those of parts that are gone
      mkdirSync(PICTURES);
      for (const [name, picture] of pictures) writeFileSync(new URL(name, PICTURES), picture);
      console.log(`${pictures.size} pictures are in hardwire/static/parts/.`);
      process.exit();
    } catch (error) {
      if (request.method === 'GET') return reply.writeHead(404).end();
      console.error(`No picture was changed. ${error.message}`);
      process.exit(1);
    }
  });
}).listen(0, '127.0.0.1', () => console.log(`Open http://127.0.0.1:${server.address().port}/`));
