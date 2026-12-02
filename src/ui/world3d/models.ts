// The 3D world's props, all made in code (no model files to download): the
// schnitzel itself with its breadcrumb crust, the plate, a lemon slice, the
// wooden counter, labels. Only loaded with the 3D view (see World3D.tsx).
import * as THREE from 'three'

/** A small seeded random, so every schnitzel has the same wobbly edge each time. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = c.height = size
  return [c, c.getContext('2d')!]
}

/** Golden breadcrumb crust: a colour map and a bump map from the same crumbs. */
export function crumbTextures(seed = 7): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 512
  const rand = rng(seed)
  const [c, g] = canvas(size)
  const [b, h] = canvas(size)
  g.fillStyle = '#c98a2e'
  g.fillRect(0, 0, size, size)
  h.fillStyle = '#808080'
  h.fillRect(0, 0, size, size)
  // Browned patches where the pan was hottest, paler ones where it wasn't.
  for (let i = 0; i < 40; i++) {
    const x = rand() * size
    const y = rand() * size
    const r = 30 + rand() * 90
    const grad = g.createRadialGradient(x, y, 0, x, y, r)
    const dark = rand() < 0.55
    grad.addColorStop(0, dark ? 'rgba(122,62,12,0.55)' : 'rgba(240,196,110,0.5)')
    grad.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = grad
    g.fillRect(x - r, y - r, r * 2, r * 2)
  }
  // The crumbs: thousands of little irregular bits, light on top, shadow below.
  for (let i = 0; i < 9000; i++) {
    const x = rand() * size
    const y = rand() * size
    const r = 0.8 + rand() * rand() * 4.5
    const tone = rand()
    const col = tone < 0.25 ? '#8a4b12' : tone < 0.6 ? '#d99b3c' : tone < 0.9 ? '#ecbd62' : '#f7dc98'
    g.fillStyle = col
    g.beginPath()
    g.ellipse(x, y, r, r * (0.6 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2)
    g.fill()
    const v = Math.floor(110 + tone * 145)
    h.fillStyle = `rgb(${v},${v},${v})`
    h.beginPath()
    h.ellipse(x, y, r, r * 0.8, 0, 0, Math.PI * 2)
    h.fill()
  }
  const map = new THREE.CanvasTexture(c)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.anisotropy = 4
  const bump = new THREE.CanvasTexture(b)
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping
  return { map, bump }
}

/** Raw pink meat, for the pounding board. */
export function meatTexture(): THREE.CanvasTexture {
  const size = 256
  const rand = rng(3)
  const [c, g] = canvas(size)
  g.fillStyle = '#e68a8a'
  g.fillRect(0, 0, size, size)
  for (let i = 0; i < 60; i++) {
    g.strokeStyle = `rgba(255,${200 + rand() * 40},${200 + rand() * 40},${0.3 + rand() * 0.4})`
    g.lineWidth = 1 + rand() * 3
    g.beginPath()
    const y = rand() * size
    g.moveTo(0, y)
    g.bezierCurveTo(size * 0.3, y + rand() * 40 - 20, size * 0.6, y + rand() * 40 - 20, size, y + rand() * 30 - 15)
    g.stroke()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** Butcher-block wood for the counter. */
export function woodTexture(): THREE.CanvasTexture {
  const size = 1024
  const rand = rng(11)
  const [c, g] = canvas(size)
  const strips = 14
  for (let s = 0; s < strips; s++) {
    const x0 = (s / strips) * size
    const w = size / strips
    const base = 120 + rand() * 40
    g.fillStyle = `rgb(${base + 40},${base - 10},${base - 60})`
    g.fillRect(x0, 0, w, size)
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(70,35,10,${0.08 + rand() * 0.15})`
      g.lineWidth = 0.5 + rand() * 2
      g.beginPath()
      const x = x0 + rand() * w
      g.moveTo(x, 0)
      for (let y = 0; y <= size; y += 64) g.lineTo(x + Math.sin(y * 0.01 + rand()) * 3, y)
      g.stroke()
    }
    g.fillStyle = 'rgba(40,20,5,0.5)'
    g.fillRect(x0, 0, 2, size)
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

/** A soft round dot, for glows, smoke and sparkles. */
export function glowTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128)
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.3, 'rgba(255,255,255,0.6)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(c)
}

/**
 * A schnitzel: a thin, wobbly-edged oval, puffed and wavy like the crust
 * lifts in the pan. Lies flat (in the XZ plane), centred, about 2.6 × 1.9.
 */
export function schnitzelGeometry(seed = 1, detail: 'high' | 'low' = 'high'): THREE.BufferGeometry {
  const rand = rng(seed)
  const shape = new THREE.Shape()
  const n = detail === 'high' ? 72 : 20
  const p1 = rand() * 6
  const p2 = rand() * 6
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2
    const r = 1 + 0.07 * Math.sin(3 * a + p1) + 0.045 * Math.sin(7 * a + p2) + (detail === 'high' ? (rand() - 0.5) * 0.025 : 0)
    // A little narrower at one end, like a real cutlet.
    const taper = 1 - 0.12 * Math.cos(a)
    const x = Math.cos(a) * r * 1.3
    const y = Math.sin(a) * r * 0.95 * taper
    if (i === 0) shape.moveTo(x, y)
    else shape.lineTo(x, y)
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.05,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.09,
    bevelSegments: detail === 'high' ? 4 : 1,
    curveSegments: 1,
  })
  geo.rotateX(-Math.PI / 2)
  geo.center()
  // Waves in the crust.
  const pos = geo.attributes.position as THREE.BufferAttribute
  const q1 = rand() * 6
  const q2 = rand() * 6
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const wave = 0.06 * Math.sin(x * 2.1 + q1) * Math.cos(z * 2.6 + q2) + 0.03 * Math.sin(x * 5 + z * 4)
    pos.setY(i, pos.getY(i) + wave - 0.04 * (x * x + z * z) * 0.15)
  }
  // Extrude's UVs are the shape's own coordinates: scale them so the crumbs are crumb-sized.
  const uv = geo.attributes.uv as THREE.BufferAttribute
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.35, uv.getY(i) * 0.35)
  geo.computeVertexNormals()
  return geo
}

export function crustMaterial(tex: { map: THREE.Texture; bump: THREE.Texture }): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: tex.map,
    bumpMap: tex.bump,
    bumpScale: 2.2,
    roughness: 0.62,
    metalness: 0.02,
    emissive: new THREE.Color('#5a2a00'),
    emissiveIntensity: 0.12,
  })
}

/** A white dinner plate with a gold rim. */
export function plate(): THREE.Group {
  const pts = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(1.6, 0),
    new THREE.Vector2(1.75, 0.05),
    new THREE.Vector2(2.3, 0.22),
    new THREE.Vector2(2.42, 0.26),
    new THREE.Vector2(2.45, 0.22),
    new THREE.Vector2(1.75, -0.02),
    new THREE.Vector2(1.5, -0.1),
    new THREE.Vector2(0, -0.1),
  ]
  const geo = new THREE.LatheGeometry(pts, 64)
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#fbf8f2', roughness: 0.25, metalness: 0.05, side: THREE.DoubleSide }))
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(2.43, 0.025, 8, 96),
    new THREE.MeshStandardMaterial({ color: '#d9a640', metalness: 0.9, roughness: 0.25 }),
  )
  rim.rotation.x = Math.PI / 2
  rim.position.y = 0.255
  const g = new THREE.Group()
  g.add(mesh, rim)
  mesh.castShadow = mesh.receiveShadow = true
  return g
}

/** A lemon slice: the reason everything happens in Chapter 6. */
export function lemonSlice(): THREE.Group {
  const g = new THREE.Group()
  const rind = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.5, 0.1, 40),
    new THREE.MeshStandardMaterial({ color: '#f4d03f', roughness: 0.45, emissive: '#6b5200', emissiveIntensity: 0.25 }),
  )
  const [c, ctx] = canvas(256)
  ctx.fillStyle = '#fff6c8'
  ctx.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 10; i++) {
    const a0 = (i / 10) * Math.PI * 2 + 0.04
    const a1 = ((i + 1) / 10) * Math.PI * 2 - 0.04
    ctx.fillStyle = i % 2 ? '#f7e27a' : '#f5da62'
    ctx.beginPath()
    ctx.moveTo(128, 128)
    ctx.arc(128, 128, 112, a0, a1)
    ctx.closePath()
    ctx.fill()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const flesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.46, 40),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.3, transparent: true, opacity: 0.95, emissive: '#c9a400', emissiveIntensity: 0.15 }),
  )
  flesh.rotation.x = -Math.PI / 2
  flesh.position.y = 0.051
  g.add(rind, flesh)
  return g
}

/** A sprig of parsley: three little leaves. */
export function parsley(): THREE.Group {
  const g = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ color: '#3f8f2f', roughness: 0.6 })
  for (let i = 0; i < 5; i++) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mat)
    leaf.scale.set(1, 0.35, 0.7)
    leaf.position.set(Math.cos(i * 1.3) * 0.15, 0.02 * i, Math.sin(i * 1.3) * 0.15)
    leaf.rotation.y = i
    g.add(leaf)
  }
  return g
}

/**
 * A text label that always faces the camera. `set` redraws it only when the
 * text changes. Emoji use the game's own emoji font when it has loaded.
 */
export interface Label {
  sprite: THREE.Sprite
  set(text: string, sub?: string): void
  dispose(): void
}

export function label(text: string, opts: { height?: number; color?: string; bg?: string; sub?: string } = {}): Label {
  const [c, g] = canvas(512)
  c.height = 160
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false })
  const sprite = new THREE.Sprite(mat)
  const height = opts.height ?? 0.8
  sprite.scale.set(height * (512 / 160), height, 1)
  sprite.renderOrder = 10
  let last = ''
  const draw = (t: string, sub?: string) => {
    const key = `${t}|${sub ?? ''}`
    if (key === last) return
    last = key
    g.clearRect(0, 0, 512, 160)
    const font = (px: number, w = 700) => `${w} ${px}px 'Schnitzel Emoji', system-ui, -apple-system, 'Segoe UI', sans-serif`
    g.font = font(52)
    const w1 = g.measureText(t).width
    g.font = font(34, 600)
    const w2 = sub ? g.measureText(sub).width : 0
    const w = Math.min(500, Math.max(w1, w2) + 48)
    const h = sub ? 140 : 84
    const x = (512 - w) / 2
    const y = (160 - h) / 2
    if (opts.bg !== 'none') {
      g.fillStyle = opts.bg ?? 'rgba(30,18,8,0.72)'
      g.beginPath()
      g.roundRect(x, y, w, h, 28)
      g.fill()
      g.strokeStyle = 'rgba(240,185,85,0.85)'
      g.lineWidth = 3
      g.stroke()
    }
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillStyle = opts.color ?? '#fff3d6'
    g.font = font(52)
    g.fillText(t, 256, sub ? y + 46 : 80, 480)
    if (sub) {
      g.font = font(34, 600)
      g.fillStyle = '#f0b955'
      g.fillText(sub, 256, y + 104, 480)
    }
    tex.needsUpdate = true
  }
  draw(text, opts.sub)
  return {
    sprite,
    set: draw,
    dispose() {
      tex.dispose()
      mat.dispose()
    },
  }
}

/** A little round person: body, head, and (for the kitchen) a chef's hat. */
export function person(color: string, hat = true): THREE.Group {
  const g = new THREE.Group()
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.2, 0.3, 4, 12),
    new THREE.MeshStandardMaterial({ color, roughness: 0.7 }),
  )
  body.position.y = 0.4
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), new THREE.MeshStandardMaterial({ color: '#f1c7a1', roughness: 0.8 }))
  head.position.y = 0.85
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#2a1a10' })
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), eyeMat)
    eye.position.set(s * 0.06, 0.88, 0.15)
    g.add(eye)
  }
  g.add(body, head)
  if (hat) {
    const white = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 })
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.1, 16), white)
    band.position.y = 1.0
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.19, 14, 10), white)
    puff.position.y = 1.12
    puff.scale.y = 0.8
    g.add(band, puff)
  }
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = true
  })
  return g
}
