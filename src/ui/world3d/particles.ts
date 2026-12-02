// A pool of little points: sparks, oil bubbles, crumbs, smoke, coins. One draw call per pool.
import * as THREE from 'three'

export interface Emit {
  x: number
  y: number
  z: number
  vx?: number
  vy?: number
  vz?: number
  color: THREE.ColorRepresentation
  size: number
  life: number
  /** Downward pull (negative floats up, like smoke). */
  gravity?: number
  /** Grows (or shrinks) by this many size units per second. */
  grow?: number
}

const VERT = /* glsl */ `
  attribute float size;
  attribute float alpha;
  attribute vec3 color;
  varying float vAlpha;
  varying vec3 vColor;
  uniform float scale;
  void main() {
    vAlpha = alpha;
    vColor = color;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * scale / max(0.1, -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`
const FRAG = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  uniform sampler2D tex;
  void main() {
    vec4 t = texture2D(tex, gl_PointCoord);
    gl_FragColor = vec4(vColor * 1.6, t.a * vAlpha);
    if (gl_FragColor.a < 0.01) discard;
  }
`

export class Particles {
  readonly points: THREE.Points
  private readonly cap: number
  private readonly pos: Float32Array
  private readonly vel: Float32Array
  private readonly col: Float32Array
  private readonly size: Float32Array
  private readonly base: Float32Array
  private readonly alpha: Float32Array
  private readonly life: Float32Array
  private readonly maxLife: Float32Array
  private readonly grav: Float32Array
  private readonly grow: Float32Array
  private next = 0
  private readonly tmp = new THREE.Color()
  private readonly mat: THREE.ShaderMaterial

  constructor(cap: number, tex: THREE.Texture, additive: boolean) {
    this.cap = cap
    this.pos = new Float32Array(cap * 3)
    this.vel = new Float32Array(cap * 3)
    this.col = new Float32Array(cap * 3)
    this.size = new Float32Array(cap)
    this.base = new Float32Array(cap)
    this.alpha = new Float32Array(cap)
    this.life = new Float32Array(cap)
    this.maxLife = new Float32Array(cap)
    this.grav = new Float32Array(cap)
    this.grow = new Float32Array(cap)
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage))
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { tex: { value: tex }, scale: { value: 300 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    this.points = new THREE.Points(geo, this.mat)
    this.points.frustumCulled = false
  }

  /** Points are sized in world units: keep them right when the canvas height changes. */
  setViewHeight(px: number, fovDeg: number): void {
    this.mat.uniforms.scale.value = px / (2 * Math.tan((fovDeg * Math.PI) / 360))
  }

  emit(e: Emit): void {
    const i = this.next
    this.next = (this.next + 1) % this.cap
    this.pos.set([e.x, e.y, e.z], i * 3)
    this.vel.set([e.vx ?? 0, e.vy ?? 0, e.vz ?? 0], i * 3)
    this.tmp.set(e.color)
    this.col.set([this.tmp.r, this.tmp.g, this.tmp.b], i * 3)
    this.base[i] = e.size
    this.size[i] = e.size
    this.life[i] = e.life
    this.maxLife[i] = e.life
    this.grav[i] = e.gravity ?? 0
    this.grow[i] = e.grow ?? 0
    this.alpha[i] = 1
  }

  update(dt: number): void {
    for (let i = 0; i < this.cap; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) this.alpha[i] = 0
        continue
      }
      this.life[i] -= dt
      const j = i * 3
      this.vel[j + 1] -= this.grav[i] * dt
      this.pos[j] += this.vel[j] * dt
      this.pos[j + 1] += this.vel[j + 1] * dt
      this.pos[j + 2] += this.vel[j + 2] * dt
      this.base[i] = Math.max(0, this.base[i] + this.grow[i] * dt)
      const k = Math.max(0, this.life[i] / this.maxLife[i])
      // Fade in fast, fade out slow.
      this.alpha[i] = Math.min(1, (1 - k) * 8) * k
      this.size[i] = this.base[i]
    }
    const geo = this.points.geometry
    geo.attributes.position.needsUpdate = true
    geo.attributes.color.needsUpdate = true
    geo.attributes.size.needsUpdate = true
    geo.attributes.alpha.needsUpdate = true
  }

  dispose(): void {
    this.points.geometry.dispose()
    this.mat.dispose()
  }
}
