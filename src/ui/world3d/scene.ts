// The 3D Schnitzelverse: a floating kitchen island with the three stations,
// the family working them, schnitzels flying out to every place you sell to
// (houses, cities, planets, galaxies), the fleet circling, the farm, and a
// sky that changes with the chapter. It only reads the game; clicks come back
// to World3D.tsx as a Pick, which runs the real game actions.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { FACILITIES, REGIONS, STAGE_IDS, VEHICLES, WORKERS, type FacilityId, type RegionId, type StageId, type VehicleId } from '../../engine/content'
import type { EffectsLevel, GameState } from '../../engine/state'
import type { Rates } from '../../game/store'
import type { TabId } from '../tabList'
import { fmtCompact } from '../../engine/format'
import {
  crumbTextures,
  crustMaterial,
  glowTexture,
  label,
  lemonSlice,
  meatTexture,
  parsley,
  person,
  plate,
  rng,
  schnitzelGeometry,
  woodTexture,
  type Label,
} from './models'
import { Particles } from './particles'

/** What a click hits: a station, the big schnitzel, a place, or something that opens one of the game's panels. */
export type Pick = { kind: 'stage'; id: StageId } | { kind: 'hero' } | { kind: 'region'; id: RegionId } | { kind: 'open'; tab: TabId }
export type CameraShot = 'kitchen' | 'world'

/** A place just opened: `first` when it's further than you've ever been (that one gets the camera tour). */
export interface NewPlace {
  id: RegionId
  first: boolean
}

/** The fly-through to a newly opened place: out, round it, and back to where you were. */
interface Tour {
  i: number
  t: number
  dur: number
  out: THREE.CatmullRomCurve3
  back: THREE.CatmullRomCurve3 | null
  fromTarget: THREE.Vector3
  restorePos: THREE.Vector3
  restoreTarget: THREE.Vector3
  orbitR: number
  orbitH: number
  a0: number
  autoRotate: boolean
  nextBang: number
}

const TOUR_OUT = 0.3
const TOUR_BACK = 0.78
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const FIREWORK_COLOURS = ['#ffd24a', '#ff6a3a', '#7ad0ff', '#c88aff', '#7affb0', '#fff3d6']

const pickKey = (p: Pick | null) => (p ? (p.kind === 'hero' ? 'hero' : p.kind === 'open' ? `open:${p.tab}` : `${p.kind}:${p.id}`) : '')

/** The island's buildings that open a panel: the shop stall, the delivery depot, the franchise sign. */
interface Booth {
  tab: TabId
  group: THREE.Group
  label: Label
}

/** Sky colours per chapter: the garage at dusk, the farm by day, the road at sunset, the stars, the Schnitzelverse, the lemon. */
const SKIES: Record<number, { top: string; bottom: string; stars: number; sun: string; sunI: number; hemi: number }> = {
  1: { top: '#2c2147', bottom: '#f2a35e', stars: 0.25, sun: '#ffd0a0', sunI: 2.4, hemi: 0.9 },
  2: { top: '#3d7fd6', bottom: '#d6ecff', stars: 0, sun: '#fff4dc', sunI: 3.0, hemi: 1.2 },
  3: { top: '#1b2550', bottom: '#ff8a4c', stars: 0.4, sun: '#ffb27a', sunI: 2.4, hemi: 0.9 },
  4: { top: '#03040c', bottom: '#1b2150', stars: 1, sun: '#dfe6ff', sunI: 2.2, hemi: 0.7 },
  5: { top: '#0c0218', bottom: '#4f1563', stars: 1, sun: '#ffd6f5', sunI: 2.2, hemi: 0.7 },
  6: { top: '#0b0718', bottom: '#4a3208', stars: 1, sun: '#fff1a8', sunI: 2.6, hemi: 0.85 },
}

const STATION_ANGLE: Record<StageId, number> = { pound: -0.95, bread: 0, fry: 0.95 }
const STATION_R = 3.9
const STAGE_COLOURS: Record<StageId, string> = { pound: '#8a5a36', bread: '#b8608e', fry: '#c4453a' }
const STAGE_LABEL: Record<StageId, string> = { pound: '🔨 Pound', bread: '🍞 Bread', fry: '🍳 Fry' }

/** How busy a step looks: a few movements a second, more when it's faster, never a blur. */
function busy(rate: number): number {
  return rate > 0 ? Math.min(5, 0.7 + Math.log10(1 + rate) * 0.9) : 0
}

interface Flight {
  active: boolean
  ballistic: boolean
  from: THREE.Vector3
  to: THREE.Vector3
  pos: THREE.Vector3
  vel: THREE.Vector3
  t: number
  dur: number
  arc: number
  spin: THREE.Vector3
  rot: THREE.Euler
  scale: number
  region: number
}

interface Station {
  group: THREE.Group
  ring: THREE.Mesh
  label: Label
  workers: THREE.Group[]
  phase: number
  kick: number
}

interface Place {
  group: THREE.Group
  label: Label
  /** The label's own size; it grows when the camera is far, so it stays readable. */
  labelH: number
  meshes: THREE.Mesh[]
  ghost: boolean | null
  pulse: number
  radius: number
  spin: number
}

interface Vehicle {
  id: VehicleId
  obj: THREE.Object3D
  r: number
  y: number
  speed: number
  offset: number
  bank: number
  exhaust: THREE.Vector3 | null
  /** Which of the (up to three) shown of its kind this is. */
  slot: number
}

export class SchnitzelWorld {
  readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000)
  private readonly controls: OrbitControls
  private composer: EffectComposer | null = null
  private bloom: UnrealBloomPass | null = null
  private readonly quality: EffectsLevel
  private readonly motion: number
  private time = 0
  private readonly rand = rng(2024)

  private readonly skyMat: THREE.ShaderMaterial
  private readonly stars: THREE.Points
  private readonly sun: THREE.DirectionalLight
  private readonly hemi: THREE.HemisphereLight
  private readonly panLight: THREE.PointLight
  private readonly skyTop = new THREE.Color()
  private readonly skyBottom = new THREE.Color()
  private skyReady = false

  private readonly hero = new THREE.Group()
  private readonly heroGlow: THREE.Sprite
  private heroBounce = 0
  private readonly stations = {} as Record<StageId, Station>
  private mallet!: THREE.Group
  private dipper!: THREE.Mesh
  private bowls: THREE.Vector3[] = []
  private panSchnitzel!: THREE.Mesh
  private oil!: THREE.Mesh
  private flames: THREE.Mesh[] = []
  private readonly kids: THREE.Group[] = []
  private readonly kidLabel: Label

  private readonly places: Place[] = []
  private readonly placePos: THREE.Vector3[] = []
  private readonly road: THREE.Group
  private readonly vehicles: Vehicle[] = []
  private readonly farm = new THREE.Group()
  private readonly plots = new Map<FacilityId, { group: THREE.Group; spinner: THREE.Object3D | null; smoke: THREE.Vector3 | null }>()
  private readonly lemonSun: THREE.Group
  private readonly booths: Booth[] = []
  /** How far the picture slides left to make room for the side drawer (px): target and now. */
  private shiftTo = 0
  private shift = 0
  private width = 1
  private height = 1

  private readonly flightMesh: THREE.InstancedMesh
  private readonly flights: Flight[] = []
  private spawnDebt = 0
  private readonly sparks: Particles
  private readonly soft: Particles

  private readonly pickables: THREE.Object3D[] = []
  private readonly ray = new THREE.Raycaster()
  private hovered = ''
  private shot: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null
  private tour: Tour | null = null
  /** Places open last frame (null until the first frame: what's open on load gets no tour). */
  private opened: Set<RegionId> | null = null
  /** The furthest place reached before this view opened, then every place the tour has shown. */
  private furthest = -1
  /** Told when a place opens, and when a tour ends (null). */
  onNewPlace: ((p: NewPlace | null) => void) | null = null
  private readonly disposables: { dispose(): void }[] = []
  private readonly labels: Label[] = []
  private readonly m4 = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly v = new THREE.Vector3()
  private readonly s3 = new THREE.Vector3()

  constructor(canvas: HTMLCanvasElement, quality: EffectsLevel) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    this.quality = reduced && quality === 'full' ? 'calm' : quality
    this.motion = reduced || quality === 'off' ? 0.25 : 1

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.quality === 'full' ? 2 : 1.5))
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.shadowMap.enabled = this.quality !== 'off'
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap

    this.camera.position.set(0, 8.5, 15)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.target.set(0, 1, 0)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.06
    this.controls.minDistance = 5
    this.controls.maxDistance = 220
    this.controls.maxPolarAngle = Math.PI * 0.62
    this.controls.autoRotate = this.motion === 1
    this.controls.autoRotateSpeed = 0.35
    this.controls.addEventListener('start', () => (this.shot = null))

    // Sky dome and stars.
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() } },
      vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec3 vP; uniform vec3 top; uniform vec3 bottom; void main(){ float h = clamp(vP.y*0.8+0.35,0.0,1.0); gl_FragColor = vec4(mix(bottom, top, pow(h,0.8)),1.0); }`,
    })
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), this.skyMat)
    this.scene.add(sky)
    this.track(sky.geometry, this.skyMat)

    const starGeo = new THREE.BufferGeometry()
    const sp = new Float32Array(3000 * 3)
    const sc = new Float32Array(3000 * 3)
    const col = new THREE.Color()
    for (let i = 0; i < 3000; i++) {
      const u = this.rand() * 2 - 1
      const a = this.rand() * Math.PI * 2
      const r = 700
      const s = Math.sqrt(1 - u * u)
      sp.set([Math.cos(a) * s * r, u * r, Math.sin(a) * s * r], i * 3)
      col.setHSL(this.rand() < 0.2 ? 0.08 : this.rand() < 0.3 ? 0.6 : 0.12, 0.6, 0.75 + this.rand() * 0.25)
      sc.set([col.r, col.g, col.b], i * 3)
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3))
    starGeo.setAttribute('color', new THREE.BufferAttribute(sc, 3))
    const starMat = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false })
    this.stars = new THREE.Points(starGeo, starMat)
    this.scene.add(this.stars)
    this.track(starGeo, starMat)

    // Lights.
    this.hemi = new THREE.HemisphereLight('#ffe9c8', '#3a2414', 1)
    this.sun = new THREE.DirectionalLight('#ffd0a0', 2.5)
    this.sun.position.set(9, 16, 7)
    this.sun.castShadow = this.quality !== 'off'
    this.sun.shadow.mapSize.set(2048, 2048)
    const sc2 = this.sun.shadow.camera
    sc2.left = sc2.bottom = -10
    sc2.right = sc2.top = 10
    sc2.near = 1
    sc2.far = 50
    this.sun.shadow.bias = -0.0005
    this.panLight = new THREE.PointLight('#ff8a2a', 0, 7, 1.6)
    this.scene.add(this.hemi, this.sun)
    this.scene.fog = new THREE.Fog('#000000', 80, 600)

    // Shared textures and the schnitzel look.
    const crust = crumbTextures(7)
    const crustMat = crustMaterial(crust)
    const glow = glowTexture()
    this.track(crust.map, crust.bump, crustMat, glow)

    this.buildIsland()
    this.buildHero(crustMat, glow)
    this.heroGlow = this.hero.userData.glow as THREE.Sprite
    this.buildStations(crustMat)
    this.kidLabel = this.track2(label('🛵 Delivery kids', { height: 0.85 }))
    this.kidLabel.sprite.position.set(-4.6, 1.9, 3.4)
    this.scene.add(this.kidLabel.sprite)
    for (let i = 0; i < 8; i++) {
      const kid = person('#3a7bd5', false)
      kid.scale.setScalar(0.75)
      kid.visible = false
      this.kids.push(kid)
      this.scene.add(kid)
    }
    this.buildPlaces(crustMat)
    this.road = this.buildRoad()
    this.buildVehicles()
    this.buildFarm()
    this.buildBooths()
    this.lemonSun = lemonSlice()
    this.lemonSun.scale.setScalar(26)
    this.lemonSun.position.set(-60, 90, -260)
    this.lemonSun.rotation.x = Math.PI / 2.4
    this.lemonSun.visible = false
    this.scene.add(this.lemonSun)

    // Flying schnitzels.
    const small = schnitzelGeometry(5, 'low')
    this.flightMesh = new THREE.InstancedMesh(small, crustMat, 480)
    this.flightMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.flightMesh.castShadow = this.quality === 'full'
    this.flightMesh.frustumCulled = false
    this.track(small)
    for (let i = 0; i < 480; i++) {
      this.flights.push({
        active: false,
        ballistic: false,
        from: new THREE.Vector3(),
        to: new THREE.Vector3(),
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        t: 0,
        dur: 1,
        arc: 1,
        spin: new THREE.Vector3(),
        rot: new THREE.Euler(),
        scale: 0.2,
        region: -1,
      })
      this.flightMesh.setMatrixAt(i, this.m4.makeScale(0, 0, 0))
    }
    this.scene.add(this.flightMesh)

    const caps = this.quality === 'full' ? [2400, 1200] : this.quality === 'calm' ? [1200, 600] : [400, 200]
    this.sparks = new Particles(caps[0], glow, true)
    this.soft = new Particles(caps[1], glow, false)
    this.scene.add(this.sparks.points, this.soft.points)
    this.track(this.sparks, this.soft)

    if (this.quality === 'full') {
      this.composer = new EffectComposer(this.renderer)
      this.composer.addPass(new RenderPass(this.scene, this.camera))
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.45, 0.45, 0.88)
      this.composer.addPass(this.bloom)
      this.composer.addPass(new OutputPass())
    }
  }

  private track(...things: { dispose(): void }[]): void {
    this.disposables.push(...things)
  }
  private track2(l: Label): Label {
    this.labels.push(l)
    return l
  }

  // ───────────────────────── building ─────────────────────────

  private buildIsland(): void {
    const wood = woodTexture()
    const top = new THREE.Mesh(
      new THREE.CylinderGeometry(6, 6, 0.5, 72),
      [
        new THREE.MeshStandardMaterial({ color: '#7a4a24', roughness: 0.8 }),
        new THREE.MeshStandardMaterial({ map: wood, roughness: 0.55 }),
        new THREE.MeshStandardMaterial({ color: '#5a3418' }),
      ],
    )
    top.position.y = -0.25
    top.receiveShadow = true
    // A brass trim round the counter edge.
    const trim = new THREE.Mesh(new THREE.TorusGeometry(6.02, 0.06, 8, 120), new THREE.MeshStandardMaterial({ color: '#d4a24a', metalness: 0.9, roughness: 0.3 }))
    trim.rotation.x = Math.PI / 2
    // The rock it floats on.
    const rockGeo = new THREE.ConeGeometry(5.8, 7, 28, 6)
    const pos = rockGeo.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      if (y > 3.4) continue
      pos.setX(i, pos.getX(i) * (0.85 + this.rand() * 0.3))
      pos.setZ(i, pos.getZ(i) * (0.85 + this.rand() * 0.3))
      pos.setY(i, y + (this.rand() - 0.5) * 0.5)
    }
    rockGeo.computeVertexNormals()
    const rock = new THREE.Mesh(rockGeo, new THREE.MeshStandardMaterial({ color: '#6b5a4c', roughness: 0.95, flatShading: true }))
    rock.rotation.x = Math.PI
    rock.position.y = -4
    // A grassy lip between counter and rock.
    const grass = new THREE.Mesh(new THREE.CylinderGeometry(6.15, 5.9, 0.35, 48), new THREE.MeshStandardMaterial({ color: '#5d8a3a', roughness: 0.9, flatShading: true }))
    grass.position.y = -0.62
    this.scene.add(top, trim, rock, grass)
    // A few pebbles floating underneath.
    for (let i = 0; i < 7; i++) {
      const p = new THREE.Mesh(new THREE.DodecahedronGeometry(0.3 + this.rand() * 0.5, 0), rock.material)
      const a = this.rand() * Math.PI * 2
      p.position.set(Math.cos(a) * (4 + this.rand() * 3), -3 - this.rand() * 5, Math.sin(a) * (4 + this.rand() * 3))
      p.userData.bob = this.rand() * 6
      p.name = 'pebble'
      this.scene.add(p)
    }
    this.track(wood)
  }

  private buildHero(crustMat: THREE.Material, glow: THREE.Texture): void {
    const geo = schnitzelGeometry(42, 'high')
    const s = new THREE.Mesh(geo, crustMat)
    s.position.y = 0.32
    s.scale.setScalar(1.25)
    s.castShadow = true
    const p = plate()
    const lemon = lemonSlice()
    lemon.position.set(1.15, 0.52, 0.55)
    lemon.rotation.z = 0.35
    lemon.rotation.x = -0.2
    const herb = parsley()
    herb.position.set(-1.2, 0.48, -0.5)
    this.hero.add(p, s, lemon, herb)
    this.hero.position.set(0, 2.6, 0)
    this.hero.scale.setScalar(0.85)
    this.hero.userData.pick = { kind: 'hero' } satisfies Pick
    const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: '#ff9a2a', transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false }))
    g.scale.set(6.5, 6.5, 1)
    g.position.y = 0.3
    this.hero.add(g)
    this.hero.userData.glow = g
    const l = this.track2(label('🍳 Cook all three', { height: 1.0, sub: 'click the big schnitzel' }))
    l.sprite.position.y = 2.3
    this.hero.add(l.sprite)
    this.scene.add(this.hero)
    this.pickables.push(this.hero)
    this.track(geo)
  }

  private buildStations(crustMat: THREE.Material): void {
    const wood = new THREE.MeshStandardMaterial({ color: '#d9b07a', roughness: 0.7 })
    const metal = new THREE.MeshStandardMaterial({ color: '#9aa3ab', metalness: 0.85, roughness: 0.3 })
    const dark = new THREE.MeshStandardMaterial({ color: '#26282c', metalness: 0.6, roughness: 0.45 })
    for (const id of STAGE_IDS) {
      const a = STATION_ANGLE[id]
      const group = new THREE.Group()
      group.position.set(Math.sin(a) * STATION_R, 0, Math.cos(a) * STATION_R)
      group.rotation.y = a
      group.userData.pick = { kind: 'stage', id } satisfies Pick

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(1.25, 1.4, 48),
        new THREE.MeshBasicMaterial({ color: STAGE_COLOURS[id], transparent: true, opacity: 0.35, side: THREE.DoubleSide }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.y = 0.02
      group.add(ring)

      if (id === 'pound') {
        const board = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 1.2), wood)
        board.position.y = 0.06
        const meat = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.06, 24), new THREE.MeshStandardMaterial({ map: meatTexture(), roughness: 0.5 }))
        meat.scale.set(1.3, 1, 0.9)
        meat.position.y = 0.15
        meat.name = 'meat'
        const mallet = new THREE.Group()
        const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.1, 10), wood)
        handle.rotation.z = Math.PI / 2
        handle.position.x = 0.55
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.42), metal)
        head.position.x = 0
        mallet.add(handle, head)
        mallet.position.set(0.85, 0.75, 0)
        // Pivot at the hand end: the head swings down onto the meat.
        const pivot = new THREE.Group()
        pivot.position.set(1.4, 0.3, 0)
        mallet.position.set(-1.1, 0, 0)
        pivot.add(mallet)
        this.mallet = pivot
        group.add(board, meat, pivot)
      } else if (id === 'bread') {
        const bowlGeo = new THREE.LatheGeometry(
          [new THREE.Vector2(0, 0), new THREE.Vector2(0.3, 0), new THREE.Vector2(0.42, 0.12), new THREE.Vector2(0.45, 0.26), new THREE.Vector2(0.42, 0.27), new THREE.Vector2(0.38, 0.14), new THREE.Vector2(0, 0.06)],
          32,
        )
        const fills = ['#fbf7ef', '#f6c945', '#d9a04a']
        const bowlCols = ['#3f6fb0', '#e0e0e0', '#b04f3f']
        this.bowls = []
        fills.forEach((c, i) => {
          const bowl = new THREE.Mesh(bowlGeo, new THREE.MeshStandardMaterial({ color: bowlCols[i], roughness: 0.35, side: THREE.DoubleSide }))
          const x = (i - 1) * 0.95
          bowl.position.set(x, 0, 0)
          bowl.castShadow = true
          const fill = new THREE.Mesh(new THREE.CircleGeometry(0.39, 24), new THREE.MeshStandardMaterial({ color: c, roughness: i === 1 ? 0.15 : 0.9 }))
          fill.rotation.x = -Math.PI / 2
          fill.position.set(x, 0.2, 0)
          group.add(bowl, fill)
          this.bowls.push(new THREE.Vector3(x, 0.32, 0))
        })
        this.dipper = new THREE.Mesh(schnitzelGeometry(9, 'low'), crustMat)
        this.dipper.scale.setScalar(0.22)
        this.dipper.castShadow = true
        group.add(this.dipper)
      } else {
        // The stove: a burner with flames, the pan, the oil and a schnitzel frying in it.
        const burner = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.75, 0.18, 32), dark)
        burner.position.y = 0.09
        group.add(burner)
        const flameMat = new THREE.MeshStandardMaterial({ color: '#ff7a1a', emissive: '#ff5a00', emissiveIntensity: 2.5, transparent: true, opacity: 0.9 })
        const blueMat = new THREE.MeshStandardMaterial({ color: '#5aa0ff', emissive: '#2a6aff', emissiveIntensity: 2.5, transparent: true, opacity: 0.85 })
        for (let i = 0; i < 10; i++) {
          const f = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.25, 8), i % 2 ? flameMat : blueMat)
          const fa = (i / 10) * Math.PI * 2
          f.position.set(Math.cos(fa) * 0.5, 0.3, Math.sin(fa) * 0.5)
          this.flames.push(f)
          group.add(f)
        }
        const panGeo = new THREE.LatheGeometry(
          [new THREE.Vector2(0, 0), new THREE.Vector2(0.75, 0), new THREE.Vector2(0.88, 0.05), new THREE.Vector2(0.95, 0.22), new THREE.Vector2(0.9, 0.22), new THREE.Vector2(0.83, 0.07), new THREE.Vector2(0, 0.04)],
          48,
        )
        const pan = new THREE.Mesh(panGeo, dark)
        pan.position.y = 0.42
        pan.castShadow = true
        const handle = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.12), dark)
        handle.position.set(1.4, 0.6, 0)
        handle.rotation.z = 0.12
        this.oil = new THREE.Mesh(
          new THREE.CircleGeometry(0.84, 40),
          new THREE.MeshStandardMaterial({ color: '#e8b13a', emissive: '#c46a00', emissiveIntensity: 0.4, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.85 }),
        )
        this.oil.rotation.x = -Math.PI / 2
        this.oil.position.y = 0.53
        this.panSchnitzel = new THREE.Mesh(schnitzelGeometry(13, 'high'), crustMat)
        this.panSchnitzel.scale.setScalar(0.42)
        this.panSchnitzel.position.y = 0.56
        this.panSchnitzel.castShadow = true
        this.panLight.position.set(0, 1.2, 0)
        group.add(pan, handle, this.oil, this.panSchnitzel, this.panLight)
      }

      const l = this.track2(label(STAGE_LABEL[id], { height: 0.95, sub: 'click to work it' }))
      l.sprite.position.set(0, 2.3, 0)
      group.add(l.sprite)

      // The crew: up to eight figures stand behind the station, facing you.
      const workers: THREE.Group[] = []
      for (let i = 0; i < 8; i++) {
        const w = person(STAGE_COLOURS[id])
        const col = i % 4
        const row = Math.floor(i / 4)
        w.position.set((col - 1.5) * 0.55, 0, -1.05 - row * 0.55)
        w.scale.setScalar(0.8 - row * 0.05)
        w.visible = false
        group.add(w)
        workers.push(w)
      }

      group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true
          o.receiveShadow = true
        }
      })
      this.scene.add(group)
      this.pickables.push(group)
      this.stations[id] = { group, ring, label: l, workers, phase: 0, kick: 0 }
    }
  }

  /** Every place you sell to: little islands with houses, then towers, then planets, stars, galaxies… */
  private buildPlaces(crustMat: THREE.Material): void {
    const grass = new THREE.MeshStandardMaterial({ color: '#6a9a3e', roughness: 0.9, flatShading: true })
    const rock = new THREE.MeshStandardMaterial({ color: '#7a6858', roughness: 0.95, flatShading: true })
    const roofCols = ['#b8452f', '#8a4c2c', '#3c5f8a', '#a8722c']
    const wallCols = ['#f3e6cf', '#e9d2b0', '#d8dfe6', '#f0dccd']
    const windowMat = new THREE.MeshStandardMaterial({ color: '#ffd27a', emissive: '#ffb03a', emissiveIntensity: 1.4 })
    let ground = 0
    let space = 0
    REGIONS.forEach((def) => {
      const group = new THREE.Group()
      let radius = 1.4
      let spin = 0
      if (!def.space && def.id !== 'planet') {
        // Ground places: a spiral of floating islands, more and taller buildings the further out.
        const k = ground++
        const a = k * 2.2 + 0.9
        const r = 11 + k * 1.9
        group.position.set(Math.cos(a) * r, -1.4 + Math.sin(k * 1.7) * 0.9, Math.sin(a) * r)
        const size = 1.1 + Math.min(k, 10) * 0.14
        radius = size
        const top = new THREE.Mesh(new THREE.CylinderGeometry(size, size * 0.95, 0.3, 20), grass)
        const under = new THREE.Mesh(new THREE.ConeGeometry(size * 0.95, size * 1.6, 12), rock)
        under.rotation.x = Math.PI
        under.position.y = -0.15 - size * 0.8
        group.add(top, under)
        const n = Math.min(1 + k * 2, 14)
        const rnd = rng(100 + k)
        for (let h = 0; h < n; h++) {
          const ha = (h / n) * Math.PI * 2 + rnd()
          const hr = n === 1 ? 0 : size * (0.35 + rnd() * 0.45)
          const tower = k >= 4 && rnd() < Math.min(0.85, (k - 3) * 0.2)
          const b = new THREE.Group()
          if (tower) {
            const hgt = 0.8 + rnd() * (0.8 + k * 0.25)
            const body = new THREE.Mesh(new THREE.BoxGeometry(0.4, hgt, 0.4), new THREE.MeshStandardMaterial({ color: k >= 7 ? '#5a6b80' : '#8a8f99', roughness: 0.5, metalness: 0.3 }))
            body.position.y = 0.15 + hgt / 2
            const win = new THREE.Mesh(new THREE.BoxGeometry(0.41, hgt * 0.7, 0.12), windowMat)
            win.position.y = body.position.y
            b.add(body, win)
          } else {
            const wall = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.42), new THREE.MeshStandardMaterial({ color: wallCols[h % 4], roughness: 0.8 }))
            wall.position.y = 0.32
            const roof = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.3, 4), new THREE.MeshStandardMaterial({ color: roofCols[(h + k) % 4], roughness: 0.7 }))
            roof.position.y = 0.64
            roof.rotation.y = Math.PI / 4
            const win = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.02), windowMat)
            win.position.set(0, 0.32, 0.215)
            b.add(wall, roof, win)
          }
          b.position.set(Math.cos(ha) * hr, 0, Math.sin(ha) * hr)
          b.rotation.y = -ha
          group.add(b)
        }
      } else {
        // The planet and beyond: each one bigger, further and higher than the last.
        const m = def.id === 'planet' ? 0 : ++space
        const a = m * 1.75 + 2.2
        const r = 34 + m * 9
        group.position.set(Math.cos(a) * r, 8 + m * 3.2, Math.sin(a) * r)
        const built = this.spaceBody(def.id, crustMat)
        group.add(built.obj)
        radius = built.radius
        spin = built.spin
      }
      const labelH = Math.min(4, 0.75 + group.position.length() / 30)
      const l = this.track2(label(`${def.emoji} ${def.name}`, { height: labelH }))
      l.sprite.position.y = radius + 1.4
      group.add(l.sprite)
      group.userData.pick = { kind: 'region', id: def.id } satisfies Pick
      const meshes: THREE.Mesh[] = []
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = def.space !== true
          o.receiveShadow = true
          meshes.push(o)
          o.userData.solid = o.material
          const ghost = (o.material as THREE.Material).clone()
          ghost.transparent = true
          ghost.opacity = 0.18
          ghost.depthWrite = false
          o.userData.ghost = ghost
          this.track(ghost)
        }
      })
      group.visible = false
      this.scene.add(group)
      this.pickables.push(group)
      this.places.push({ group, label: l, labelH, meshes, ghost: null, pulse: 0, radius, spin })
      this.placePos.push(group.position.clone())
    })
  }

  private spaceBody(id: RegionId, crustMat: THREE.Material): { obj: THREE.Object3D; radius: number; spin: number } {
    const g = new THREE.Group()
    const ball = (r: number, color: string, opts: THREE.MeshStandardMaterialParameters = {}) =>
      new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts }))
    const ringOf = (r: number, w: number, color: string, opacity = 0.7) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r, r + w, 96), new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, roughness: 0.6 }))
      ring.rotation.x = Math.PI / 2.3
      return ring
    }
    const galaxy = (count: number, r: number, hueA: number, hueB: number) => {
      const geo = new THREE.BufferGeometry()
      const p = new Float32Array(count * 3)
      const c = new Float32Array(count * 3)
      const col = new THREE.Color()
      for (let i = 0; i < count; i++) {
        const arm = i % 3
        const d = Math.pow(this.rand(), 0.7) * r
        const a = (arm / 3) * Math.PI * 2 + d * 0.9 + (this.rand() - 0.5) * 0.5
        p.set([Math.cos(a) * d, (this.rand() - 0.5) * 0.3 * (1 - d / r) * r * 0.2, Math.sin(a) * d], i * 3)
        col.setHSL(d / r < 0.2 ? 0.1 : this.rand() < 0.5 ? hueA : hueB, 0.8, 0.6 + (1 - d / r) * 0.3)
        c.set([col.r, col.g, col.b], i * 3)
      }
      geo.setAttribute('position', new THREE.BufferAttribute(p, 3))
      geo.setAttribute('color', new THREE.BufferAttribute(c, 3))
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.25, vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }))
      pts.rotation.x = 0.5
      // An invisible ball to click on.
      const hit = new THREE.Mesh(new THREE.SphereGeometry(r * 0.7, 12, 8), new THREE.MeshBasicMaterial({ visible: false }))
      g.add(pts, hit)
    }
    switch (id) {
      case 'planet': {
        const [c, ctx] = (() => {
          const cv = document.createElement('canvas')
          cv.width = 512
          cv.height = 256
          return [cv, cv.getContext('2d')!] as const
        })()
        ctx.fillStyle = '#2a6bc4'
        ctx.fillRect(0, 0, 512, 256)
        const rr = rng(77)
        for (let i = 0; i < 26; i++) {
          ctx.fillStyle = rr() < 0.7 ? '#4f9a44' : '#c8b27a'
          ctx.beginPath()
          ctx.ellipse(rr() * 512, 40 + rr() * 176, 20 + rr() * 60, 10 + rr() * 35, rr() * 3, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, 512, 14)
        ctx.fillRect(0, 242, 512, 14)
        const tex = new THREE.CanvasTexture(c)
        tex.colorSpace = THREE.SRGBColorSpace
        const earth = ball(3, '#ffffff', { map: tex, roughness: 0.7 })
        const air = new THREE.Mesh(new THREE.SphereGeometry(3.25, 32, 24), new THREE.MeshBasicMaterial({ color: '#7ab8ff', transparent: true, opacity: 0.18, side: THREE.BackSide }))
        g.add(earth, air)
        this.track(tex)
        return { obj: g, radius: 3.2, spin: 0.15 }
      }
      case 'orbit': {
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 2.2, 16), new THREE.MeshStandardMaterial({ color: '#d8dde4', metalness: 0.7, roughness: 0.3 }))
        const wheel = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.18, 12, 48), hub.material)
        wheel.rotation.x = Math.PI / 2
        const panel = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.05, 0.9), new THREE.MeshStandardMaterial({ color: '#2a4a9a', metalness: 0.5, roughness: 0.3, emissive: '#10204a', emissiveIntensity: 0.6 }))
        g.add(hub, wheel, panel)
        return { obj: g, radius: 1.8, spin: 0.4 }
      }
      case 'moon':
        g.add(ball(2, '#c9c9c4', { flatShading: true }))
        return { obj: g, radius: 2, spin: 0.08 }
      case 'mars':
        g.add(ball(2.3, '#c1502e', { flatShading: true }))
        return { obj: g, radius: 2.3, spin: 0.1 }
      case 'belt': {
        const mat = new THREE.MeshStandardMaterial({ color: '#8a7a6a', flatShading: true })
        for (let i = 0; i < 40; i++) {
          const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.15 + this.rand() * 0.45, 0), mat)
          const a = this.rand() * Math.PI * 2
          const d = 1.5 + this.rand() * 2
          rock.position.set(Math.cos(a) * d, (this.rand() - 0.5) * 0.8, Math.sin(a) * d)
          g.add(rock)
        }
        return { obj: g, radius: 3, spin: 0.2 }
      }
      case 'jupiter': {
        const cv = document.createElement('canvas')
        cv.width = 64
        cv.height = 256
        const ctx = cv.getContext('2d')!
        const bands = ['#d9b48a', '#b8835a', '#e8d2b0', '#a86a44', '#f0e0c4', '#c69a6e']
        for (let y = 0; y < 256; y += 16) {
          ctx.fillStyle = bands[(y / 16) % bands.length]
          ctx.fillRect(0, y, 64, 16)
        }
        const tex = new THREE.CanvasTexture(cv)
        tex.colorSpace = THREE.SRGBColorSpace
        this.track(tex)
        g.add(ball(4, '#ffffff', { map: tex }), ringOf(5, 1.8, '#d8c7a0', 0.55))
        return { obj: g, radius: 4.5, spin: 0.25 }
      }
      case 'solar':
        g.add(ball(5, '#ffcf3a', { emissive: '#ff9a00', emissiveIntensity: 2.2 }))
        g.add(new THREE.PointLight('#ffcf6a', 40, 60, 1.5))
        return { obj: g, radius: 5, spin: 0.05 }
      case 'nextStar':
        g.add(ball(2.6, '#bcd8ff', { emissive: '#7ab0ff', emissiveIntensity: 2.5 }))
        return { obj: g, radius: 2.6, spin: 0.05 }
      case 'cluster':
        for (let i = 0; i < 9; i++) {
          const st = ball(0.4 + this.rand() * 0.5, '#fff', { emissive: i % 3 ? '#ffd27a' : '#9ac4ff', emissiveIntensity: 2.4 })
          st.position.set((this.rand() - 0.5) * 6, (this.rand() - 0.5) * 3, (this.rand() - 0.5) * 6)
          g.add(st)
        }
        return { obj: g, radius: 3, spin: 0.1 }
      case 'milkyWay':
        galaxy(5000, 8, 0.6, 0.08)
        return { obj: g, radius: 4, spin: 0.06 }
      case 'nextGalaxy':
        galaxy(4000, 7, 0.8, 0.95)
        return { obj: g, radius: 4, spin: 0.08 }
      case 'localGroup':
        for (let k = 0; k < 3; k++) {
          const sub = new THREE.Group()
          const before = g.children.length
          galaxy(1500, 3, 0.55 + k * 0.15, 0.1)
          g.children.slice(before).forEach((c) => sub.add(c))
          sub.position.set((k - 1) * 5, (k % 2) * 2, (k - 1) * -2)
          g.add(sub)
        }
        return { obj: g, radius: 5, spin: 0.05 }
      case 'universe': {
        const web = new THREE.Mesh(new THREE.IcosahedronGeometry(7, 2), new THREE.MeshBasicMaterial({ color: '#b48cff', wireframe: true, transparent: true, opacity: 0.35 }))
        g.add(web)
        galaxy(3000, 6, 0.75, 0.55)
        return { obj: g, radius: 7, spin: 0.04 }
      }
      case 'nextUniverse': {
        const bubble = new THREE.Mesh(
          new THREE.SphereGeometry(6, 48, 32),
          new THREE.MeshPhysicalMaterial({ color: '#ffffff', transmission: 0.6, roughness: 0.05, iridescence: 1, iridescenceIOR: 1.6, thickness: 0.5, transparent: true, opacity: 0.6 }),
        )
        g.add(bubble)
        galaxy(2000, 4, 0.3, 0.9)
        return { obj: g, radius: 6, spin: 0.1 }
      }
      case 'schnitzelverse': {
        // The end of everything: a schnitzel the size of a universe.
        const big = new THREE.Mesh(schnitzelGeometry(99, 'high'), crustMat)
        big.scale.setScalar(6)
        const aura = new THREE.Mesh(new THREE.SphereGeometry(9, 32, 16), new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false }))
        const lemon = lemonSlice()
        lemon.scale.setScalar(4)
        lemon.position.set(5, 1, 3)
        g.add(big, aura, lemon)
        return { obj: g, radius: 8, spin: 0.12 }
      }
      default:
        g.add(ball(2, '#999'))
        return { obj: g, radius: 2, spin: 0.1 }
    }
  }

  private buildRoad(): THREE.Group {
    const g = new THREE.Group()
    const asphalt = new THREE.Mesh(new THREE.RingGeometry(7.1, 8.5, 128), new THREE.MeshStandardMaterial({ color: '#34363b', roughness: 0.85, side: THREE.DoubleSide }))
    asphalt.rotation.x = -Math.PI / 2
    asphalt.receiveShadow = true
    const edgeMat = new THREE.MeshStandardMaterial({ color: '#ffb84a', emissive: '#ff9a1a', emissiveIntensity: 1.4 })
    for (const r of [7.1, 8.5]) {
      const edge = new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 6, 160), edgeMat)
      edge.rotation.x = Math.PI / 2
      g.add(edge)
    }
    const dash = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.01, 0.07), new THREE.MeshBasicMaterial({ color: '#f4f0e0' }), 64)
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2
      this.m4.makeRotationY(-a + Math.PI / 2).setPosition(Math.cos(a) * 7.8, 0.01, Math.sin(a) * 7.8)
      dash.setMatrixAt(i, this.m4)
    }
    g.add(asphalt, dash)
    g.position.y = -0.55
    g.visible = false
    g.userData.pick = { kind: 'open', tab: 'distribution' } satisfies Pick
    this.pickables.push(g)
    this.scene.add(g)
    return g
  }

  private vehicleModel(id: VehicleId): { obj: THREE.Group; exhaust: THREE.Vector3 | null } {
    const g = new THREE.Group()
    const mat = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.2, ...extra })
    const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
      b.position.set(x, y, z)
      b.castShadow = true
      g.add(b)
      return b
    }
    const wheels = (xs: number[], width: number) => {
      const wm = mat('#1a1a1a')
      for (const x of xs)
        for (const z of [-width, width]) {
          const w = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 12), wm)
          w.rotation.x = Math.PI / 2
          w.position.set(x, 0.11, z)
          g.add(w)
        }
    }
    const glowMat = (c: string) => mat(c, { emissive: c, emissiveIntensity: 3 })
    switch (id) {
      case 'van':
        box(0.9, 0.42, 0.45, mat('#fbf6ea'), 0, 0.36)
        box(0.9, 0.06, 0.46, mat('#d98a1c'), 0, 0.4)
        box(0.25, 0.3, 0.44, mat('#9ac8e8', { metalness: 0.6 }), 0.5, 0.3)
        wheels([-0.28, 0.32], 0.2)
        return { obj: g, exhaust: null }
      case 'truck':
        box(1.3, 0.5, 0.5, mat('#c23b2a'), -0.2, 0.42)
        box(0.38, 0.42, 0.48, mat('#e8e2d0'), 0.68, 0.36)
        wheels([-0.65, -0.2, 0.62], 0.22)
        return { obj: g, exhaust: null }
      case 'train':
        for (let i = 0; i < 4; i++) box(0.7, 0.4, 0.42, mat(i === 0 ? '#1f6b4a' : '#2f8a5e'), -i * 0.78, 0.32)
        box(0.1, 0.06, 0.43, glowMat('#ffe28a'), 0.36, 0.42)
        return { obj: g, exhaust: null }
      case 'plane': {
        const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 1.1, 6, 12), mat('#f4f4f4', { metalness: 0.5 }))
        body.rotation.z = Math.PI / 2
        g.add(body)
        box(0.35, 0.03, 1.5, mat('#d98a1c'), 0.05, 0)
        box(0.2, 0.3, 0.03, mat('#d98a1c'), -0.62, 0.18)
        return { obj: g, exhaust: new THREE.Vector3(-0.75, 0, 0) }
      }
      case 'rocket': {
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 1, 16), mat('#eeeeee', { metalness: 0.4 }))
        body.rotation.z = -Math.PI / 2
        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.4, 16), mat('#c23b2a'))
        nose.rotation.z = -Math.PI / 2
        nose.position.x = 0.7
        g.add(body, nose)
        for (let i = 0; i < 3; i++) {
          const fin = box(0.25, 0.02, 0.3, mat('#c23b2a'), -0.4, 0, 0)
          fin.rotation.x = (i / 3) * Math.PI * 2
          fin.position.set(-0.4, Math.cos((i / 3) * Math.PI * 2) * 0.2, Math.sin((i / 3) * Math.PI * 2) * 0.2)
        }
        return { obj: g, exhaust: new THREE.Vector3(-0.6, 0, 0) }
      }
      case 'cruiser': {
        const hull = new THREE.Mesh(new THREE.ConeGeometry(0.4, 2, 6), mat('#b8c2cc', { metalness: 0.8, roughness: 0.25 }))
        hull.rotation.z = -Math.PI / 2
        g.add(hull)
        box(0.15, 0.25, 0.9, glowMat('#4ab0ff'), -1, 0)
        return { obj: g, exhaust: new THREE.Vector3(-1.1, 0, 0) }
      }
      case 'ark': {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.15, 12, 48), mat('#d0d0d8', { metalness: 0.7 }))
        ring.rotation.y = Math.PI / 2
        const core = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 2.6, 16), mat('#a0a8b4', { metalness: 0.7 }))
        core.rotation.z = Math.PI / 2
        g.add(ring, core)
        box(0.1, 0.4, 0.4, glowMat('#7affc8'), -1.35, 0)
        return { obj: g, exhaust: new THREE.Vector3(-1.4, 0, 0) }
      }
      case 'warp': {
        const hull = new THREE.Mesh(new THREE.ConeGeometry(0.3, 1.8, 16), mat('#20232a', { metalness: 0.9, roughness: 0.2 }))
        hull.rotation.z = -Math.PI / 2
        const halo = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.05, 8, 40), glowMat('#c86aff'))
        halo.rotation.y = Math.PI / 2
        halo.position.x = -0.5
        g.add(hull, halo)
        return { obj: g, exhaust: new THREE.Vector3(-0.9, 0, 0) }
      }
      case 'wormhole':
      default: {
        const torus = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.25, 16, 64), glowMat('#8a5aff'))
        const disc = new THREE.Mesh(new THREE.CircleGeometry(2.1, 48), new THREE.MeshBasicMaterial({ color: '#1a0838', transparent: true, opacity: 0.85, side: THREE.DoubleSide }))
        g.add(torus, disc)
        return { obj: g, exhaust: null }
      }
    }
  }

  private buildVehicles(): void {
    // How each kind moves: lane radius, height, speed (radians/s).
    const lanes: Record<VehicleId, [number, number, number]> = {
      van: [7.55, -0.55, 0.32],
      truck: [8.05, -0.55, -0.24],
      train: [7.8, -0.55, 0.2],
      plane: [11, 4.5, 0.3],
      rocket: [16, 9, 0.28],
      cruiser: [20, 12, -0.22],
      ark: [25, 15, 0.12],
      warp: [29, 18, 0.5],
      wormhole: [0, 26, 0],
    }
    for (const def of VEHICLES) {
      const [r, y, speed] = lanes[def.id] ?? [12, 6, 0.3]
      for (let i = 0; i < 3; i++) {
        const { obj, exhaust } = this.vehicleModel(def.id)
        obj.visible = false
        if (def.id === 'wormhole') {
          obj.position.set(-14 + i * 6, 26 + i * 3, -30)
          obj.scale.setScalar(1 - i * 0.2)
        }
        obj.userData.pick = { kind: 'open', tab: 'distribution' } satisfies Pick
        this.pickables.push(obj)
        this.scene.add(obj)
        this.vehicles.push({ id: def.id, obj, r, y, speed, offset: (i / 3) * Math.PI * 2 + this.rand(), bank: def.id === 'plane' ? 0.35 : 0, exhaust, slot: i })
      }
    }
  }

  private buildFarm(): void {
    this.farm.position.set(-13, -3.2, -10)
    const top = new THREE.Mesh(new THREE.CylinderGeometry(5, 4.7, 0.4, 32), new THREE.MeshStandardMaterial({ color: '#7aa64a', roughness: 0.95, flatShading: true }))
    const under = new THREE.Mesh(new THREE.ConeGeometry(4.7, 5, 16), new THREE.MeshStandardMaterial({ color: '#6b5a4c', roughness: 0.95, flatShading: true }))
    under.rotation.x = Math.PI
    under.position.y = -2.7
    top.receiveShadow = true
    this.farm.add(top, under)
    const l = this.track2(label('🚜 The farm', { height: 1.1 }))
    l.sprite.position.set(0, 3.2, 0)
    this.farm.add(l.sprite)
    const mat = (c: string, e: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8, ...e })
    FACILITIES.forEach((def, i) => {
      const g = new THREE.Group()
      const col = i % 4
      const row = Math.floor(i / 4)
      g.position.set((col - 1.5) * 2.1, 0.22, (row - 1) * 2.1)
      const plotCol: Record<string, string> = { wheatField: '#d9b24a', sunflowers: '#5d8a3a', paprikaDunes: '#d9784a' }
      const plot = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.1, 1.8), mat(plotCol[def.id] ?? '#7a5a3a'))
      g.add(plot)
      let spinner: THREE.Object3D | null = null
      let smoke: THREE.Vector3 | null = null
      const barn = (c: string, h = 0.7) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.9, h, 0.8), mat(c))
        b.position.y = h / 2 + 0.05
        const roof = new THREE.Mesh(new THREE.ConeGeometry(0.75, 0.45, 4), mat('#5a3424'))
        roof.position.y = h + 0.25
        roof.rotation.y = Math.PI / 4
        g.add(b, roof)
      }
      const windmill = (c: string) => {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.4, 1.6, 10), mat(c))
        tower.position.y = 0.85
        const blades = new THREE.Group()
        for (let b = 0; b < 4; b++) {
          const blade = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.9, 0.03), mat('#f4ecd8'))
          blade.position.y = 0.45
          const arm = new THREE.Group()
          arm.rotation.z = (b / 4) * Math.PI * 2
          arm.add(blade)
          blades.add(arm)
        }
        blades.position.set(0, 1.5, 0.3)
        g.add(tower, blades)
        spinner = blades
      }
      switch (def.id) {
        case 'wheatField':
        case 'paprikaDunes':
          for (let k = 0; k < 16; k++) {
            const c = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.45, 5), mat(def.id === 'wheatField' ? '#f0cf5a' : '#c2321e'))
            c.position.set(((k % 4) - 1.5) * 0.4, 0.27, (Math.floor(k / 4) - 1.5) * 0.4)
            g.add(c)
          }
          break
        case 'sunflowers':
          for (let k = 0; k < 9; k++) {
            const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.6, 5), mat('#3f7a2a'))
            const head = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.04, 12), mat('#f6c21a', { emissive: '#6a4a00', emissiveIntensity: 0.3 }))
            const x = ((k % 3) - 1) * 0.5
            const z = (Math.floor(k / 3) - 1) * 0.5
            stem.position.set(x, 0.35, z)
            head.position.set(x, 0.66, z + 0.03)
            head.rotation.x = Math.PI / 2.4
            g.add(stem, head)
          }
          break
        case 'coop':
          barn('#c8402e', 0.5)
          break
        case 'pigFarm':
          barn('#9a6a4a', 0.45)
          for (let k = 0; k < 3; k++) {
            const pig = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), mat('#f2a5b0'))
            pig.scale.set(1.3, 1, 1)
            pig.position.set(-0.55 + k * 0.5, 0.2, 0.65)
            pig.name = 'pig'
            g.add(pig)
          }
          break
        case 'mill':
          windmill('#e8dcc4')
          break
        case 'paprikaMill':
          windmill('#c2321e')
          break
        case 'bakery': {
          barn('#e8c48a')
          const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.5, 0.15), mat('#7a4a3a'))
          chimney.position.set(0.25, 1.05, 0)
          g.add(chimney)
          smoke = new THREE.Vector3(0.25, 1.4, 0)
          break
        }
        case 'oilPress': {
          barn('#6a7a3a', 0.5)
          const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 16), mat('#f0c040', { metalness: 0.5, roughness: 0.3 }))
          tank.position.set(0.6, 0.5, 0.5)
          g.add(tank)
          break
        }
        case 'butcher':
          barn('#f4f0ea', 0.6)
          break
        case 'paprikaDistillery':
        default: {
          const still = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 14), mat('#c87a3a', { metalness: 0.9, roughness: 0.25 }))
          still.position.y = 0.5
          const glowBall = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), mat('#ff3a6a', { emissive: '#ff2a5a', emissiveIntensity: 3 }))
          glowBall.position.set(0, 1.05, 0)
          g.add(still, glowBall)
          smoke = new THREE.Vector3(0, 1.2, 0)
        }
      }
      const tag = this.track2(label(def.emoji, { height: 0.5, bg: 'none' }))
      tag.sprite.position.set(0, 2, 0)
      tag.sprite.scale.set(0.5 * (512 / 160), 0.5, 1)
      g.add(tag.sprite)
      g.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true
          o.receiveShadow = true
        }
      })
      g.visible = false
      this.farm.add(g)
      this.plots.set(def.id, { group: g, spinner, smoke })
    })
    this.farm.visible = false
    this.farm.userData.pick = { kind: 'open', tab: 'prep' } satisfies Pick
    this.pickables.push(this.farm)
    this.scene.add(this.farm)
  }

  // ───────────────────────── running ─────────────────────────

  /** The shop stall, the delivery depot and the franchise sign at the back of the island. */
  private buildBooths(): void {
    const mat = (c: string, e: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, ...e })
    const place = (tab: TabId, angle: number, r: number, title: string) => {
      const group = new THREE.Group()
      group.position.set(Math.sin(angle) * r, 0, Math.cos(angle) * r)
      // Face outwards a little towards the front, so they read from the usual camera.
      group.rotation.y = angle * 0.5
      group.userData.pick = { kind: 'open', tab } satisfies Pick
      const l = this.track2(label(title, { height: 1.0, sub: 'click to open' }))
      l.sprite.position.y = 2.5
      group.add(l.sprite)
      this.scene.add(group)
      this.pickables.push(group)
      this.booths.push({ tab, group, label: l })
      return group
    }

    // 🛒 The corner shop: a market stall with a striped awning and crates of what you need.
    const shop = place('prep', -2.35, 4.4, '🛒 Corner shop')
    const counter = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.7, 0.75), mat('#a8743a'))
    counter.position.y = 0.35
    shop.add(counter)
    for (const x of [-0.7, 0.7]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.5, 8), mat('#6a4a2a'))
      post.position.set(x, 0.75, -0.3)
      shop.add(post)
    }
    for (let i = 0; i < 6; i++) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.04, 1.1), mat(i % 2 ? '#fbf6ea' : '#c8402e'))
      stripe.position.set(-0.675 + i * 0.27, 1.5, 0.05)
      stripe.rotation.x = 0.35
      shop.add(stripe)
    }
    const goods: [string, THREE.BufferGeometry, number][] = [
      ['#f2a5a0', new THREE.BoxGeometry(0.3, 0.08, 0.22), 0.74], // meat
      ['#fbf7ef', new THREE.CapsuleGeometry(0.1, 0.12, 4, 8), 0.82], // flour
      ['#f6e7c8', new THREE.SphereGeometry(0.07, 10, 8), 0.77], // eggs
      ['#e8b13a', new THREE.CylinderGeometry(0.06, 0.06, 0.32, 10), 0.86], // oil
      ['#d9a04a', new THREE.BoxGeometry(0.2, 0.22, 0.12), 0.81], // crumbs
    ]
    goods.forEach(([c, geo, y], i) => {
      const g = new THREE.Mesh(geo, mat(c, { roughness: 0.5 }))
      g.position.set(-0.56 + i * 0.28, y, 0.1)
      shop.add(g)
    })

    // 🚚 The delivery depot: a little shed with a roller door and a scooter outside.
    const depot = place('distribution', 2.35, 4.4, '🚶 Deliveries')
    const shed = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.95, 1), mat('#e8dcc4'))
    shed.position.y = 0.475
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.1, 1.15), mat('#3c5f8a'))
    roof.position.y = 1
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.65, 0.02), mat('#7a8692', { metalness: 0.5 }))
    door.position.set(0, 0.33, 0.51)
    for (let i = 0; i < 5; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.015, 0.03), mat('#5a6470'))
      slat.position.set(0, 0.1 + i * 0.12, 0.52)
      depot.add(slat)
    }
    const scooter = new THREE.Group()
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.18), mat('#d98a1c'))
    body.position.y = 0.25
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.22), mat('#c8402e'))
    box.position.set(-0.16, 0.46, 0)
    scooter.add(body, box)
    for (const x of [-0.2, 0.2]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.06, 12), mat('#1a1a1a'))
      w.rotation.x = Math.PI / 2
      w.position.set(x, 0.1, 0)
      scooter.add(w)
    }
    scooter.position.set(0.95, 0, 0.45)
    scooter.rotation.y = -0.6
    depot.add(shed, roof, door, scooter)

    // ✨ The franchise: a golden sign with a spinning star (once selling the business is possible).
    const fr = place('franchise', Math.PI, 4.7, '✨ Franchise')
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 0.4, 16), mat('#5a3418'))
    plinth.position.y = 0.2
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.1, 12), mat('#d4a24a', { metalness: 0.9, roughness: 0.25 }))
    pillar.position.y = 0.95
    const starShape = new THREE.Shape()
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2
      const r = i % 2 ? 0.18 : 0.42
      if (i === 0) starShape.moveTo(Math.cos(a) * r, Math.sin(a) * r)
      else starShape.lineTo(Math.cos(a) * r, Math.sin(a) * r)
    }
    const star = new THREE.Mesh(
      new THREE.ExtrudeGeometry(starShape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2 }),
      mat('#ffd24a', { metalness: 0.8, roughness: 0.2, emissive: '#c88a00', emissiveIntensity: 0.8 }),
    )
    star.position.y = 1.75
    star.name = 'spin'
    fr.add(plinth, pillar, star)
    fr.visible = false

    for (const b of this.booths)
      b.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true
          o.receiveShadow = true
        }
      })
  }

  /** Names on the island's buildings follow the game's tabs (they change with the chapter); a missing tab hides its building. */
  setTabs(names: Partial<Record<TabId, string>>): void {
    for (const b of this.booths) {
      const name = names[b.tab]
      b.group.visible = name !== undefined
      if (name) b.label.set(name, 'click to open')
    }
  }

  /** Slide the picture left by `px` (the side drawer covers the right), smoothly. */
  setShift(px: number): void {
    this.shiftTo = px
  }

  setSize(w: number, h: number): void {
    this.width = w
    this.height = h
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / Math.max(1, h)
    this.camera.updateProjectionMatrix()
    this.composer?.setSize(w, h)
    this.bloom?.resolution.set(w, h)
    const px = h * this.renderer.getPixelRatio()
    this.sparks.setViewHeight(px, this.camera.fov)
    this.soft.setViewHeight(px, this.camera.fov)
  }

  setAutoRotate(on: boolean): void {
    this.controls.autoRotate = on
  }

  /** Fly the camera to the kitchen, or out far enough to see every place you sell to. */
  fly(shot: CameraShot, state: GameState): void {
    if (shot === 'kitchen') {
      this.shot = { pos: new THREE.Vector3(0, 8.5, 15), target: new THREE.Vector3(0, 1, 0) }
      return
    }
    let far = 12
    let high = 2
    REGIONS.forEach((r, i) => {
      if (!state.regions[r.id].unlocked) return
      const p = this.placePos[i]
      far = Math.max(far, Math.hypot(p.x, p.z) + this.places[i].radius)
      high = Math.max(high, p.y)
    })
    const target = new THREE.Vector3(0, high * 0.4, 0)
    const dir = this.camera.position.clone().sub(this.controls.target).setY(0).normalize()
    if (!Number.isFinite(dir.x)) dir.set(0, 0, 1)
    const dist = Math.min(200, far * 1.9 + 6)
    this.shot = { pos: target.clone().add(dir.multiplyScalar(dist)).setY(target.y + dist * 0.55), target }
  }

  /** What's under the pointer (x, y in −1..1). */
  pick(x: number, y: number): Pick | null {
    this.ray.setFromCamera(new THREE.Vector2(x, y), this.camera)
    const hits = this.ray.intersectObjects(this.pickables, true)
    for (const h of hits) {
      if (h.object instanceof THREE.Sprite) continue
      let o: THREE.Object3D | null = h.object
      while (o && !o.userData.pick) o = o.parent
      if (!o) continue
      // Hidden things can't be clicked.
      let shown = true
      for (let a: THREE.Object3D | null = h.object; a; a = a.parent) if (!a.visible) shown = false
      if (!shown) continue
      return o.userData.pick as Pick
    }
    return null
  }

  hover(p: Pick | null): void {
    this.hovered = pickKey(p)
  }

  /** Something happened by hand: make it show. */
  pulse(p: Pick, ok: boolean): void {
    if (p.kind === 'hero') {
      this.heroBounce = 1
      if (!ok) return
      for (const id of STAGE_IDS) this.stations[id].kick += 1
      const n = this.quality === 'full' ? 14 : 6
      for (let i = 0; i < n; i++) {
        const a = this.rand() * Math.PI * 2
        const sp = 2 + this.rand() * 3
        this.launch(true, new THREE.Vector3(0, 3, 0), new THREE.Vector3(Math.cos(a) * sp, 6 + this.rand() * 4, Math.sin(a) * sp), -1, 0.32)
      }
      this.sparkBurst(new THREE.Vector3(0, 2.8, 0), '#ffcf6a', 40, 5)
    } else if (p.kind === 'stage') {
      if (ok) this.stations[p.id].kick += 1
    } else if (p.kind === 'region') {
      const place = this.places[REGIONS.findIndex((r) => r.id === p.id)]
      if (place) place.pulse = 1
      if (ok) {
        const i = REGIONS.findIndex((r) => r.id === p.id)
        this.launch(false, this.panPos(), this.placePos[i].clone().add(new THREE.Vector3(0, 0.5, 0)), i, 0.35)
      }
    }
  }

  private panPos(): THREE.Vector3 {
    const a = STATION_ANGLE.fry
    return new THREE.Vector3(Math.sin(a) * STATION_R, 0.9, Math.cos(a) * STATION_R)
  }

  private launch(ballistic: boolean, from: THREE.Vector3, toOrVel: THREE.Vector3, region: number, scale: number): void {
    const f = this.flights.find((x) => !x.active)
    if (!f) return
    f.active = true
    f.ballistic = ballistic
    f.from.copy(from)
    f.pos.copy(from)
    f.region = region
    f.scale = scale
    f.t = 0
    f.rot.set(this.rand() * 6, this.rand() * 6, this.rand() * 6)
    f.spin.set((this.rand() - 0.5) * 10, (this.rand() - 0.5) * 6, (this.rand() - 0.5) * 10)
    if (ballistic) {
      f.vel.copy(toOrVel)
      f.dur = 2.4
    } else {
      f.to.copy(toOrVel)
      const d = from.distanceTo(toOrVel)
      f.dur = 1.1 + Math.sqrt(d) * 0.35
      f.arc = 2 + d * 0.35
    }
  }

  private sparkBurst(at: THREE.Vector3, color: string, n: number, speed: number): void {
    const count = this.quality === 'off' ? Math.ceil(n / 4) : this.quality === 'calm' ? Math.ceil(n / 2) : n
    for (let i = 0; i < count; i++) {
      const u = this.rand() * 2 - 1
      const a = this.rand() * Math.PI * 2
      const s = Math.sqrt(1 - u * u)
      const v = speed * (0.4 + this.rand() * 0.6)
      this.sparks.emit({ x: at.x, y: at.y, z: at.z, vx: Math.cos(a) * s * v, vy: u * v + speed * 0.3, vz: Math.sin(a) * s * v, color, size: 0.12 + this.rand() * 0.12, life: 0.6 + this.rand() * 0.6, gravity: 4 })
    }
  }

  update(dt: number, state: GameState, rates: Rates, chapter: number): void {
    dt = Math.min(dt, 0.1)
    this.time += dt
    const t = this.time
    const m = this.motion

    // Sky and light follow the chapter.
    const sky = SKIES[chapter] ?? SKIES[1]
    // The first frame starts on the chapter's colours; after that they blend when the chapter changes.
    const k = this.skyReady ? 1 - Math.exp(-dt * 1.5) : 1
    this.skyReady = true
    this.skyTop.lerp(new THREE.Color(sky.top), k)
    this.skyBottom.lerp(new THREE.Color(sky.bottom), k)
    ;(this.skyMat.uniforms.top.value as THREE.Color).copy(this.skyTop)
    ;(this.skyMat.uniforms.bottom.value as THREE.Color).copy(this.skyBottom)
    ;(this.scene.fog as THREE.Fog).color.copy(this.skyBottom)
    const starMat = this.stars.material as THREE.PointsMaterial
    starMat.opacity += (sky.stars - starMat.opacity) * k
    this.stars.rotation.y += dt * 0.004 * m
    this.sun.color.lerp(new THREE.Color(sky.sun), k)
    this.sun.intensity += (sky.sunI - this.sun.intensity) * k
    this.hemi.intensity += (sky.hemi - this.hemi.intensity) * k
    this.lemonSun.visible = chapter >= 6
    this.lemonSun.rotation.z += dt * 0.05 * m

    // The hero schnitzel floats, spins, and bounces when you cook.
    this.heroBounce = Math.max(0, this.heroBounce - dt * 2.2)
    const bounce = Math.sin(this.heroBounce * Math.PI * 3) * this.heroBounce * 0.25
    this.hero.position.y = 2.6 + Math.sin(t * 1.2) * 0.18 * m + bounce
    this.hero.rotation.y += dt * 0.35 * m
    this.hero.scale.setScalar(0.85 * (1 + bounce * 0.6) * (this.hovered === 'hero' ? 1.06 : 1))
    this.heroGlow.material.opacity = 0.1 + (this.hovered === 'hero' ? 0.12 : 0) + Math.sin(t * 2) * 0.02
    if (this.quality === 'full' && this.rand() < dt * 6) {
      const a = this.rand() * Math.PI * 2
      this.sparks.emit({ x: Math.cos(a) * 2, y: this.hero.position.y, z: Math.sin(a) * 2, vy: 0.6, color: '#ffd27a', size: 0.08, life: 1.4 })
    }

    // The stations.
    for (const id of STAGE_IDS) {
      const st = this.stations[id]
      const worker = WORKERS.find((w) => w.task === id)!
      const staff = state.workers[worker.id] ?? 0
      const speed = busy(rates[id]) + Math.min(st.kick, 3) * 3
      st.kick = Math.max(0, st.kick - dt * 2.5)
      const prev = st.phase
      st.phase += dt * speed * m
      const crossed = Math.floor(st.phase) !== Math.floor(prev)
      const hov = this.hovered === `stage:${id}`
      const ringMat = st.ring.material as THREE.MeshBasicMaterial
      ringMat.opacity = (hov ? 0.85 : 0.3) + (speed > 0 ? Math.sin(t * 4) * 0.1 : 0)
      st.label.set(STAGE_LABEL[id], staff > 0 ? `${fmtCompact(rates[id], true)}/s · ×${fmtCompact(staff)}` : 'click to work it')
      st.workers.forEach((w, i) => {
        w.visible = i < Math.min(8, staff)
        if (!w.visible) return
        const bob = speed > 0 ? Math.abs(Math.sin(st.phase * Math.PI + i * 0.7)) * 0.08 : Math.sin(t * 1.5 + i) * 0.02
        w.position.y = bob
        w.rotation.y = Math.sin(t * 0.8 + i * 1.3) * 0.25
      })
      if (id === 'pound') {
        const f = st.phase % 1
        // Lift slowly, slam down fast.
        const lift = f < 0.75 ? Math.sin((f / 0.75) * Math.PI * 0.5) : 1 - (f - 0.75) / 0.25
        this.mallet.rotation.z = -lift * 1.1
        if (crossed) {
          this.v.set(0, 0.2, 0).applyMatrix4(st.group.matrixWorld)
          for (let i = 0; i < (this.quality === 'off' ? 2 : 7); i++)
            this.soft.emit({ x: this.v.x, y: this.v.y, z: this.v.z, vx: (this.rand() - 0.5) * 2, vy: 1 + this.rand() * 1.5, vz: (this.rand() - 0.5) * 2, color: '#f2b0a8', size: 0.08, life: 0.6, gravity: 6 })
        }
      } else if (id === 'bread') {
        // The cutlet dips through flour, egg and crumbs, then hops back.
        const f = st.phase % 1
        const seg = Math.min(2, Math.floor(f * 3))
        const local = f * 3 - seg
        const a = this.bowls[seg]
        const b = this.bowls[Math.min(2, seg + 1)]
        const along = seg === 2 ? 0 : local
        this.dipper.position.lerpVectors(a, b, along)
        this.dipper.position.y = 0.32 + Math.sin(local * Math.PI) * 0.45 - (local > 0.45 && local < 0.55 ? 0.08 : 0)
        this.dipper.rotation.z = Math.sin(local * Math.PI * 2) * 0.4
        if (crossed && this.quality !== 'off') {
          this.v.copy(this.bowls[2]).applyMatrix4(st.group.matrixWorld)
          for (let i = 0; i < 6; i++)
            this.soft.emit({ x: this.v.x, y: this.v.y, z: this.v.z, vx: (this.rand() - 0.5) * 1.5, vy: 1 + this.rand(), vz: (this.rand() - 0.5) * 1.5, color: '#e9b45a', size: 0.06, life: 0.7, gravity: 5 })
        }
      } else {
        // The pan: flames, bubbling oil, a schnitzel flipping, steam.
        const heat = Math.min(1, speed / 3)
        this.flames.forEach((fl, i) => {
          fl.scale.y = 0.6 + heat * 0.8 + Math.sin(t * 20 + i * 2) * 0.25
          fl.visible = heat > 0.02 || st.kick > 0
        })
        this.panLight.intensity = (heat * 6 + st.kick * 4) * (0.85 + Math.sin(t * 25) * 0.15)
        ;(this.oil.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.3 + heat * 0.9 + Math.sin(t * 9) * 0.1
        const f = st.phase % 1
        this.panSchnitzel.rotation.x = f > 0.8 ? ((f - 0.8) / 0.2) * Math.PI : 0
        this.panSchnitzel.position.y = 0.56 + (f > 0.8 ? Math.sin(((f - 0.8) / 0.2) * Math.PI) * 0.6 : 0)
        const bubbles = (heat * 40 + st.kick * 30) * dt * (this.quality === 'full' ? 1 : 0.4)
        for (let i = 0; i < bubbles + (this.rand() < bubbles % 1 ? 1 : 0); i++) {
          const a = this.rand() * Math.PI * 2
          const d = this.rand() * 0.8
          this.v.set(Math.cos(a) * d, 0.58, Math.sin(a) * d).applyMatrix4(st.group.matrixWorld)
          this.sparks.emit({ x: this.v.x, y: this.v.y, z: this.v.z, vx: (this.rand() - 0.5) * 0.6, vy: 0.8 + this.rand() * 1.5, vz: (this.rand() - 0.5) * 0.6, color: '#ffb34a', size: 0.05 + this.rand() * 0.05, life: 0.4 + this.rand() * 0.3, gravity: 2 })
          if (this.rand() < 0.25)
            this.soft.emit({ x: this.v.x, y: this.v.y + 0.3, z: this.v.z, vx: (this.rand() - 0.5) * 0.3, vy: 0.9, vz: (this.rand() - 0.5) * 0.3, color: '#dcd6cc', size: 0.35, life: 1.8, gravity: -0.2, grow: 0.5 })
        }
      }
    }

    // Delivery kids run laps round the counter.
    const kidCount = state.workers.kid ?? 0
    this.kidLabel.sprite.visible = kidCount > 0
    if (kidCount > 0) this.kidLabel.set('🛵 Delivery kids', `${fmtCompact(rates.deliver, true)}/s · ×${fmtCompact(kidCount)}`)
    this.kids.forEach((kid, i) => {
      kid.visible = i < Math.min(8, kidCount)
      if (!kid.visible) return
      const a = t * 0.5 * m + (i / 8) * Math.PI * 2
      kid.position.set(Math.cos(a) * 5.3, Math.abs(Math.sin(t * 8 + i)) * 0.1, Math.sin(a) * 5.3)
      kid.rotation.y = -a
    })

    // Places: what's open is solid, the next one waits as a ghost.
    let nextShown = false
    REGIONS.forEach((def, i) => {
      const place = this.places[i]
      const rs = state.regions[def.id]
      const ghost = !rs.unlocked
      const show = rs.unlocked || (!nextShown && !rs.unlocked)
      if (!rs.unlocked) nextShown = true
      place.group.visible = show
      if (!show) return
      if (place.ghost !== ghost) {
        place.ghost = ghost
        for (const mesh of place.meshes) mesh.material = mesh.userData[ghost ? 'ghost' : 'solid']
      }
      place.label.set(ghost ? `🔒 ${def.name}` : `${def.emoji} ${def.name}`, ghost ? 'next place' : rs.orders.gt(0) ? `📦 ${fmtCompact(rs.orders, true)} waiting` : undefined)
      place.pulse = Math.max(0, place.pulse - dt * 2)
      const hov = this.hovered === `region:${def.id}`
      const s = 1 + place.pulse * 0.15 + (hov ? 0.05 : 0)
      place.group.scale.setScalar(s)
      place.group.position.y = this.placePos[i].y + Math.sin(t * 0.6 + i) * 0.25 * m
      place.group.children[0].rotation.y += dt * place.spin * m
      const h = Math.max(place.labelH, this.camera.position.distanceTo(place.group.position) * 0.03) / s
      place.label.sprite.scale.set(h * (512 / 160), h, 1)
      // On its own tour the title card names it.
      place.label.sprite.visible = this.tour?.i !== i
    })

    // Schnitzels fly out as fast as you deliver (a handful a second, up to a storm).
    const open: number[] = []
    REGIONS.forEach((r, i) => {
      if (state.regions[r.id].unlocked) open.push(i)
    })
    const perSecond = rates.deliver > 0 ? Math.min(this.quality === 'full' ? 28 : 10, 1 + Math.log10(1 + rates.deliver) * 3.5) : 0
    this.spawnDebt += perSecond * dt
    const pan = this.panPos()
    while (this.spawnDebt >= 1 && open.length) {
      this.spawnDebt -= 1
      // Further places get more of the show: they're the new ones.
      const i = open[Math.min(open.length - 1, Math.floor(Math.pow(this.rand(), 0.6) * open.length))]
      const far = this.placePos[i].length() > 30
      this.launch(false, pan, this.placePos[i].clone().add(new THREE.Vector3(0, this.places[i].radius * 0.3 + 0.3, 0)), i, far ? 0.55 : 0.26)
    }
    if (!open.length) this.spawnDebt = 0

    let idx = 0
    for (const f of this.flights) {
      if (f.active) {
        f.t += dt
        if (f.ballistic) {
          f.vel.y -= 14 * dt
          f.pos.addScaledVector(f.vel, dt)
          if (f.t > f.dur || f.pos.y < -12) f.active = false
        } else {
          const u = Math.min(1, f.t / f.dur)
          f.pos.lerpVectors(f.from, f.to, u)
          f.pos.y += Math.sin(u * Math.PI) * f.arc
          if (u >= 1) {
            f.active = false
            if (f.region >= 0) {
              this.places[f.region].pulse = Math.max(this.places[f.region].pulse, 0.5)
              this.sparkBurst(f.to, '#ffd24a', this.places[f.region].radius > 3 ? 16 : 8, 2 + this.places[f.region].radius * 0.4)
            }
          }
          // A golden trail.
          if (this.quality === 'full' && this.rand() < 0.5)
            this.sparks.emit({ x: f.pos.x, y: f.pos.y, z: f.pos.z, color: '#ffae3a', size: f.scale * 0.5, life: 0.5 })
        }
        f.rot.x += f.spin.x * dt
        f.rot.y += f.spin.y * dt
        f.rot.z += f.spin.z * dt
        this.q.setFromEuler(f.rot)
        const shrink = f.ballistic ? Math.min(1, (f.dur - f.t) * 2) : 1
        this.s3.setScalar(f.active ? f.scale * shrink : 0)
        this.m4.compose(f.pos, this.q, this.s3)
        this.flightMesh.setMatrixAt(idx, this.m4)
      } else {
        this.flightMesh.setMatrixAt(idx, this.m4.makeScale(0, 0, 0))
      }
      idx++
    }
    this.flightMesh.instanceMatrix.needsUpdate = true

    // The fleet: three of each kind you own, on their lanes.
    const anyGround = (state.vehicles.van ?? 0) + (state.vehicles.truck ?? 0) + (state.vehicles.train ?? 0) > 0
    this.road.visible = anyGround || chapter >= 3
    for (const v of this.vehicles) {
      const owned = state.vehicles[v.id] ?? 0
      v.obj.visible = v.slot < Math.min(3, owned)
      if (!v.obj.visible) continue
      if (v.id === 'wormhole') {
        v.obj.rotation.z += dt * 0.8 * m
        v.obj.lookAt(this.camera.position)
        continue
      }
      const a = v.offset + t * v.speed * m
      const dir = Math.sign(v.speed) || 1
      v.obj.position.set(Math.cos(a) * v.r, v.y + (v.y > 0 ? Math.sin(t + v.offset) * 0.5 : 0), Math.sin(a) * v.r)
      // Face along the lane.
      v.obj.rotation.set(0, -a - (dir > 0 ? Math.PI / 2 : -Math.PI / 2), 0)
      v.obj.rotation.x = v.bank * dir
      if (v.exhaust && this.quality !== 'off' && this.rand() < 0.7) {
        this.v.copy(v.exhaust).applyMatrix4(v.obj.matrixWorld)
        this.sparks.emit({ x: this.v.x, y: this.v.y, z: this.v.z, vx: (this.rand() - 0.5) * 0.3, vy: (this.rand() - 0.5) * 0.3, vz: (this.rand() - 0.5) * 0.3, color: v.id === 'plane' ? '#ffffff' : v.id === 'warp' ? '#c86aff' : '#ff9a3a', size: v.id === 'plane' ? 0.1 : 0.22, life: 0.5 })
      }
    }

    // The farm.
    const anyFarm = FACILITIES.some((f) => (state.facilities[f.id] ?? 0) > 0)
    this.farm.visible = anyFarm
    if (anyFarm) {
      this.farm.position.y = -3.2 + Math.sin(t * 0.5) * 0.2 * m
      for (const def of FACILITIES) {
        const plot = this.plots.get(def.id)!
        const n = state.facilities[def.id] ?? 0
        plot.group.visible = n > 0
        if (n <= 0) continue
        const rate = busy(n)
        if (plot.spinner) plot.spinner.rotation.z += dt * (0.5 + rate) * m
        if (plot.smoke && this.rand() < dt * 3 && this.quality !== 'off') {
          this.v.copy(plot.smoke).applyMatrix4(plot.group.matrixWorld)
          this.soft.emit({ x: this.v.x, y: this.v.y, z: this.v.z, vx: 0.1, vy: 0.6, color: def.id === 'paprikaDistillery' ? '#ff8aa8' : '#e0dcd4', size: 0.3, life: 2.2, gravity: -0.1, grow: 0.4 })
        }
        plot.group.children.forEach((c) => {
          if (c.name === 'pig') c.position.x += Math.sin(t * 1.5 + c.id) * dt * 0.2
        })
      }
    }

    // The island's buildings: bob when pointed at, the franchise star spins.
    for (const b of this.booths) {
      if (!b.group.visible) continue
      b.group.scale.setScalar(this.hovered === `open:${b.tab}` ? 1.08 : 1)
      b.group.getObjectByName('spin')?.rotateY(dt * 1.5 * m)
    }
    // Ground things that open panels light up a little when pointed at.
    this.road.scale.setScalar(this.hovered === 'open:distribution' ? 1.01 : 1)

    // Make room for the side drawer: the picture slides left, the island stays in view.
    this.shift += (this.shiftTo - this.shift) * (1 - Math.exp(-dt * 6))
    if (Math.abs(this.shift) < 0.5) {
      if (this.camera.view?.enabled) this.camera.clearViewOffset()
    } else this.camera.setViewOffset(this.width, this.height, this.shift, 0, this.width, this.height)

    // Floating pebbles.
    this.scene.children.forEach((c) => {
      if (c.name === 'pebble') c.position.y += Math.sin(t * 0.7 + (c.userData.bob as number)) * dt * 0.15 * m
    })

    this.sparks.update(dt)
    this.soft.update(dt)

    this.watchPlaces(state)
    if (this.tour) this.runTour(dt)

    // Camera moves (Kitchen / Whole world buttons).
    if (this.shot && !this.tour) {
      const e = 1 - Math.exp(-dt * 2.2)
      this.camera.position.lerp(this.shot.pos, e)
      this.controls.target.lerp(this.shot.target, e)
      if (this.camera.position.distanceTo(this.shot.pos) < 0.05) this.shot = null
    }
    if (!this.tour) this.controls.update(dt)
    // Fog starts past what you're looking at, so zooming out doesn't wash everything.
    const fog = this.scene.fog as THREE.Fog
    const dist = this.camera.position.distanceTo(this.controls.target)
    fog.near = dist + 30
    fog.far = dist + 650

    if (this.composer) this.composer.render(dt)
    else this.renderer.render(this.scene, this.camera)
  }

  get touring(): boolean {
    return this.tour !== null
  }

  /** Spot places that have just opened. The furthest new one ever gets the tour; places opened again in a later run just light up. */
  private watchPlaces(state: GameState): void {
    const now = new Set(REGIONS.filter((r) => state.regions[r.id].unlocked).map((r) => r.id))
    if (!this.opened) {
      this.opened = now
      this.furthest = Math.max(state.stats.bestPlace, REGIONS.findLastIndex((r) => now.has(r.id)))
      return
    }
    const fresh = REGIONS.map((r, i) => [r.id, i] as const).filter(([id]) => now.has(id) && !this.opened!.has(id))
    this.opened = now
    if (!fresh.length) return
    const [id, i] = fresh[fresh.length - 1]
    for (const [, j] of fresh) this.spotlight(j)
    const first = i > this.furthest
    if (first) this.furthest = i
    if (first && this.motion === 1 && !this.tour) this.startTour(i)
    this.onNewPlace?.({ id, first })
  }

  /** A place lights up where it is: fireworks and a first few schnitzels. */
  private spotlight(i: number): void {
    const place = this.places[i]
    place.pulse = 1
    this.firework(this.placePos[i].clone().setY(this.placePos[i].y + place.radius + 1), place.radius)
    for (let k = 0; k < 5; k++) this.launch(false, this.panPos(), this.placePos[i].clone().add(new THREE.Vector3(0, place.radius * 0.3 + 0.3, 0)), i, place.radius > 3 ? 0.55 : 0.28)
  }

  private firework(at: THREE.Vector3, size: number): void {
    const colour = FIREWORK_COLOURS[Math.floor(this.rand() * FIREWORK_COLOURS.length)]
    const n = this.quality === 'full' ? 90 : this.quality === 'calm' ? 45 : 15
    const speed = 3 + size * 0.8
    for (let k = 0; k < n; k++) {
      const u = this.rand() * 2 - 1
      const a = this.rand() * Math.PI * 2
      const r = Math.sqrt(1 - u * u)
      this.sparks.emit({ x: at.x, y: at.y, z: at.z, vx: Math.cos(a) * r * speed, vy: u * speed, vz: Math.sin(a) * r * speed, color: colour, size: 0.15 + size * 0.04, life: 1 + this.rand() * 0.6, gravity: 2.5 })
    }
  }

  private startTour(i: number): void {
    const c = this.placePos[i]
    const radius = this.places[i].radius
    const orbitR = radius * 3.2 + 5
    const orbitH = radius * 1.1 + 2.5
    // Look from beyond the place back towards the kitchen, so the schnitzels arrive towards you.
    const a0 = Math.atan2(c.z, c.x) - 0.5
    const start = this.camera.position.clone()
    const end = new THREE.Vector3(c.x + Math.cos(a0) * orbitR, c.y + orbitH, c.z + Math.sin(a0) * orbitR)
    const mid = start.clone().lerp(end, 0.5)
    mid.y += start.distanceTo(end) * 0.3 + 4
    const dist = start.distanceTo(end)
    this.shot = null
    this.tour = {
      i,
      t: 0,
      dur: Math.min(11, 7 + dist / 40),
      out: new THREE.CatmullRomCurve3([start, mid, end]),
      back: null,
      fromTarget: this.controls.target.clone(),
      restorePos: start.clone(),
      restoreTarget: this.controls.target.clone(),
      orbitR,
      orbitH,
      a0,
      autoRotate: this.controls.autoRotate,
      nextBang: TOUR_OUT,
    }
    this.controls.enabled = false
    this.controls.autoRotate = false
  }

  /** Skip the tour: straight back to where you were. */
  skipTour(): void {
    if (!this.tour) return
    this.camera.position.copy(this.tour.restorePos)
    this.controls.target.copy(this.tour.restoreTarget)
    this.endTour()
  }

  private endTour(): void {
    if (!this.tour) return
    this.controls.enabled = true
    this.controls.autoRotate = this.tour.autoRotate
    this.tour = null
    this.controls.update()
    this.onNewPlace?.(null)
  }

  private runTour(dt: number): void {
    const tour = this.tour!
    tour.t += dt
    const f = tour.t / tour.dur
    const c = this.placePos[tour.i]
    const place = this.places[tour.i]
    const sweep = 1.3
    const orbitAt = (u: number) => {
      const a = tour.a0 + u * sweep
      return new THREE.Vector3(c.x + Math.cos(a) * tour.orbitR, c.y + tour.orbitH - u * tour.orbitH * 0.4, c.z + Math.sin(a) * tour.orbitR)
    }
    const look = c.clone().setY(c.y + place.radius * 0.3)
    if (f < TOUR_OUT) {
      const u = ease(f / TOUR_OUT)
      this.camera.position.copy(tour.out.getPoint(u))
      this.controls.target.lerpVectors(tour.fromTarget, look, u)
    } else if (f < TOUR_BACK) {
      const u = (f - TOUR_OUT) / (TOUR_BACK - TOUR_OUT)
      this.camera.position.copy(orbitAt(ease(u)))
      this.controls.target.copy(look)
      // Fireworks over the place, and a stream of schnitzels: the first delivery.
      if (f >= tour.nextBang) {
        tour.nextBang += 0.07
        place.pulse = 1
        const off = new THREE.Vector3((this.rand() - 0.5) * place.radius * 2, place.radius + 1 + this.rand() * place.radius, (this.rand() - 0.5) * place.radius * 2)
        this.firework(c.clone().add(off), place.radius)
      }
      if (this.rand() < dt * 10)
        this.launch(false, this.panPos(), c.clone().add(new THREE.Vector3(0, place.radius * 0.3 + 0.3, 0)), tour.i, place.radius > 3 ? 0.55 : 0.28)
    } else if (f < 1) {
      if (!tour.back) {
        const from = this.camera.position.clone()
        const mid = from.clone().lerp(tour.restorePos, 0.5)
        mid.y += from.distanceTo(tour.restorePos) * 0.2 + 2
        tour.back = new THREE.CatmullRomCurve3([from, mid, tour.restorePos])
      }
      const u = ease((f - TOUR_BACK) / (1 - TOUR_BACK))
      this.camera.position.copy(tour.back.getPoint(u))
      this.controls.target.lerpVectors(look, tour.restoreTarget, u)
    } else {
      this.camera.position.copy(tour.restorePos)
      this.controls.target.copy(tour.restoreTarget)
      this.endTour()
      return
    }
    this.camera.lookAt(this.controls.target)
  }

  dispose(): void {
    this.controls.dispose()
    this.composer?.dispose()
    for (const l of this.labels) l.dispose()
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.InstancedMesh) {
        o.geometry.dispose()
        const mats = Array.isArray(o.material) ? o.material : [o.material]
        for (const mt of mats) {
          for (const v of Object.values(mt)) if (v instanceof THREE.Texture) v.dispose()
          mt.dispose()
        }
      }
    })
    for (const d of this.disposables) d.dispose()
    this.renderer.dispose()
  }
}
