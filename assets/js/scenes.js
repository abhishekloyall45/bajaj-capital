/* ============================================================
   BajajCapital — 3D scenes (Three.js r160, no bundler)
   Scenes: hero coin stack, about timeline orbit, invest calculator torus knot
   ============================================================ */
(function () {
  if (typeof THREE === 'undefined') return;

  const MAROON = 0xD9541E, GOLD = 0xE8A020, INK = 0x0F1D3D, GREEN = 0x1E6B4F;

  /* ---------- HERO: slowly rotating stack of coins + orbiting rings ---------- */
  window.scene3D('hero', '#hero-scene', THREE => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, .1, 100);
    camera.position.set(0, 1.2, 9);
    camera.lookAt(0, 0.4, 0);

    scene.add(new THREE.AmbientLight(0xffffff, .55));
    const key = new THREE.DirectionalLight(0xfff4e0, 1.4);
    key.position.set(4, 6, 5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xE8A020, .8);
    rim.position.set(-5, 2, -4);
    scene.add(rim);

    const group = new THREE.Group();
    scene.add(group);

    // coin stack — 7 coins, alternating maroon/gold edge
    const coins = [];
    const coinGeo = new THREE.CylinderGeometry(1.15, 1.15, .16, 48);
    for (let i = 0; i < 7; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: i % 2 ? GOLD : MAROON,
        metalness: .55, roughness: .3
      });
      const coin = new THREE.Mesh(coinGeo, mat);
      coin.position.y = i * .22;
      coin.rotation.y = i * .5;
      coins.push(coin);
      group.add(coin);
    }
    group.position.y = -.8;

    // orbiting rings
    const ringMat = new THREE.MeshStandardMaterial({ color: INK, metalness: .3, roughness: .5, transparent: true, opacity: .85 });
    const rings = [];
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(2 + i * .55, .035, 12, 90), ringMat);
      ring.rotation.x = Math.PI / 2 + (i - 1) * .28;
      rings.push(ring);
      group.add(ring);
    }

    // floating particles (gold dust)
    const pGeo = new THREE.BufferGeometry();
    const N = 160, pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const r = 2.4 + Math.random() * 2.4, a = Math.random() * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = (Math.random() - .3) * 4;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const dust = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: GOLD, size: .05, transparent: true, opacity: .8 }));
    group.add(dust);

    let mx = 0, my = 0;
    addEventListener('pointermove', e => {
      mx = (e.clientX / innerWidth - .5);
      my = (e.clientY / innerHeight - .5);
    }, { passive: true });

    return {
      scene, camera,
      tick(t) {
        group.rotation.y = t * .25 + mx * .6;
        group.rotation.x = my * .25;
        coins.forEach((c, i) => { c.position.y = i * .22 + Math.sin(t * 1.2 + i * .7) * .03; });
        rings.forEach((r, i) => { r.rotation.z = t * (.15 + i * .08) * (i % 2 ? -1 : 1); });
        dust.rotation.y = -t * .06;
      }
    };
  });

  /* ---------- ABOUT: decade milestone orbs on an inclined orbit ---------- */
  window.scene3D('timeline', '#about-scene', THREE => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, .1, 100);
    camera.position.set(0, 0, 8.5);

    scene.add(new THREE.AmbientLight(0xffffff, .6));
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(3, 5, 6);
    scene.add(key);

    const group = new THREE.Group();
    group.rotation.x = .5;
    scene.add(group);

    const years = [1964, 1965, 1975, 1991, 2000, 2008, 2020, 2026];
    const orbs = [];
    years.forEach((yr, i) => {
      const a = (i / years.length) * Math.PI * 2;
      const r = 3;
      const size = .28 + (i / years.length) * .5; // growth over decades
      const mat = new THREE.MeshStandardMaterial({
        color: i === years.length - 1 ? GOLD : MAROON,
        metalness: .5, roughness: .35
      });
      const orb = new THREE.Mesh(new THREE.SphereGeometry(size, 32, 32), mat);
      orb.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      orb.userData.base = orb.position.clone();
      orb.userData.i = i;
      orbs.push(orb);
      group.add(orb);
    });

    // connecting path
    const pts = years.map((_, i) => {
      const a = (i / years.length) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a) * 3, 0, Math.sin(a) * 3);
    });
    pts.push(pts[0].clone());
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: .35 })
    );
    group.add(line);

    return {
      scene, camera,
      tick(t) {
        group.rotation.y = t * .18;
        orbs.forEach(o => {
          o.position.y = Math.sin(t * 1.4 + o.userData.i) * .18;
        });
      }
    };
  });

  /* ---------- INVEST: torus knot — "the flow of capital" ---------- */
  window.scene3D('calc', '#calc-scene', THREE => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, .1, 100);
    camera.position.set(0, 0, 6);

    scene.add(new THREE.AmbientLight(0xffffff, .5));
    const key = new THREE.DirectionalLight(0xffffff, 1.3);
    key.position.set(4, 4, 6);
    scene.add(key);
    const rim = new THREE.PointLight(GOLD, 12, 20);
    rim.position.set(-3, -2, 3);
    scene.add(rim);

    const knot = new THREE.Mesh(
      new THREE.TorusKnotGeometry(1.5, .42, 180, 24),
      new THREE.MeshStandardMaterial({ color: MAROON, metalness: .6, roughness: .28 })
    );
    scene.add(knot);

    const wire = new THREE.Mesh(
      new THREE.TorusKnotGeometry(1.5, .42, 90, 12),
      new THREE.MeshBasicMaterial({ color: GOLD, wireframe: true, transparent: true, opacity: .12 })
    );
    scene.add(wire);

    return {
      scene, camera,
      tick(t) {
        knot.rotation.x = t * .3;
        knot.rotation.y = t * .42;
        wire.rotation.copy(knot.rotation);
      }
    };
  });
})();
