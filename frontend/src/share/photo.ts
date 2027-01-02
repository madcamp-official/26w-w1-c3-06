import { emotionIcon } from '../game/emotions'
import type { GameRecord, Scene } from '../game/machine'
import { podium, sceneScore, type ActorResult } from '../game/results'
import { openVideo } from '../media/source'

// Figma: 공유 사진 (77:5025, 77:5593). An Instagram story, 1080 x 1920.
const width = 1080
const height = 1920
// The design uses SB Aggro. Register it with @font-face under this name to apply it here.
const family = '"SB Aggro", "Noto Sans KR Variable", sans-serif'
const night = '#1e0a52'

type Context = CanvasRenderingContext2D

const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const image = new Image()
  image.onload = () => resolve(image)
  image.onerror = () => reject(new Error(`Could not load ${src}`))
  image.src = src
})
const art = (name: string) => loadImage(`/design/share/${name}.svg`)

function canvas(w: number, h: number) {
  const element = document.createElement('canvas')
  element.width = w
  element.height = h
  const context = element.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable')
  return { element, context }
}

/** One frame from the middle of a take. Null when the recording cannot be read. */
async function grabFrame(scene: Scene): Promise<HTMLCanvasElement | null> {
  if (!scene.video) return null
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  let release = () => undefined as void
  const until = (event: string) => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`No ${event}`)), 6000)
    video.addEventListener(event, () => { clearTimeout(timer); resolve() }, { once: true })
    video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Unreadable video')) }, { once: true })
  })
  try {
    const opened = await openVideo(scene.video)
    release = opened.release
    const loaded = until('loadeddata')
    video.src = opened.url
    await loaded
    const middle = Math.min(scene.lengthMs / 2000, Number.isFinite(video.duration) ? video.duration / 2 : Infinity)
    const sought = until('seeked')
    video.currentTime = middle
    await sought
    const { element, context } = canvas(video.videoWidth, video.videoHeight)
    context.drawImage(video, 0, 0)
    return element
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
    release()
  }
}

function setFont(context: Context, size: number, weight = 900) {
  context.font = `${weight} ${size}px ${family}`
}

/** Uses the preferred size, or the largest smaller size that fits. */
function fit(context: Context, text: string, size: number, maxWidth: number, weight = 900) {
  setFont(context, size, weight)
  const measured = context.measureText(text).width
  if (measured > maxWidth) setFont(context, Math.floor(size * maxWidth / measured), weight)
}

interface Frame {
  x: number
  y: number
  w: number
  h: number
  border: number
  /** Position inside the frame. */
  score: { text: string; x: number; baseline: number; size: number; maxWidth: number }
  badge: { x: number; y: number; radius: number }
}

function drawCover(context: Context, image: HTMLCanvasElement | null, icon: HTMLImageElement, w: number, h: number) {
  context.fillStyle = '#bfacf2'
  context.fillRect(0, 0, w, h)
  if (image) {
    const scale = Math.max(w / image.width, h / image.height)
    context.drawImage(image, (w - image.width * scale) / 2, (h - image.height * scale) / 2, image.width * scale, image.height * scale)
  } else context.drawImage(icon, w / 2 - 90, h / 2 - 120, 180, 180)
}

/** The score and the badge bite into the lower edge of the photo, with a white rim. */
function drawPhoto(target: Context, image: HTMLCanvasElement | null, icon: HTMLImageElement, frame: Frame) {
  const { w, h, border, score, badge } = frame
  const { element, context } = canvas(w, h)
  context.fillStyle = 'white'
  context.beginPath()
  context.roundRect(0, 0, w, h, 20)
  context.fill()
  context.save()
  context.beginPath()
  context.roundRect(border, border, w - border * 2, h - border * 2, 12)
  context.clip()
  drawCover(context, image, icon, w, h)
  context.restore()

  fit(context, score.text, score.size, score.maxWidth)
  context.lineJoin = 'round'
  const bite = (rim: number) => {
    context.lineWidth = rim * 2
    context.strokeText(score.text, score.x, score.baseline)
    context.fillText(score.text, score.x, score.baseline)
    context.beginPath()
    context.arc(badge.x, badge.y, badge.radius + rim, 0, Math.PI * 2)
    context.fill()
  }
  context.fillStyle = context.strokeStyle = 'white'
  context.globalCompositeOperation = 'source-atop'
  bite(26)
  context.globalCompositeOperation = 'destination-out'
  bite(14)
  target.drawImage(element, frame.x, frame.y)
}

function drawScore(context: Context, { x, y, score }: Pick<Frame, 'x' | 'y' | 'score'>, color: string, depth: number) {
  fit(context, score.text, score.size, score.maxWidth)
  for (let step = depth * 2; step >= 0; step--) {
    context.fillStyle = step > depth ? night : step ? color : 'white'
    context.fillText(score.text, x + score.x + step * 0.8, y + score.baseline + step)
  }
}

const ribbons = {
  actor: {
    tail: '#bfacf2', fold: '#7443da', face: 'white', ink: '#35108a', middle: 188, bend: 28.8, half: 240, size: 84,
    tails: ['M734 173.44L876 188.8L842 240L880 296.32L734 283.52V173.44Z', 'M346 173.44L204 188.8L238 240L200 296.32L346 283.52V173.44Z'],
    folds: ['M780 252.8L734 247.8V283.52L780 252.8Z', 'M300 252.8L346 247.8V283.52L300 252.8Z'],
    front: 'M300 124.8C460 86.4 620 86.4 780 124.8V252.8C620 214.4 460 214.4 300 252.8V124.8Z',
  },
  winner: {
    tail: '#e39a08', fold: '#a86a00', face: '#ffb81c', ink: night, middle: 552, bend: 32.4, half: 270, size: 88,
    tails: ['M764 537.04L906 552.4L872 603.6L910 659.92L764 647.12V537.04Z', 'M316 537.04L174 552.4L208 603.6L170 659.92L316 647.12V537.04Z'],
    folds: ['M810 616.4L764 611.4V647.12L810 616.4Z', 'M270 616.4L316 611.4V647.12L270 616.4Z'],
    front: 'M270 488.4C450 445.2 630 445.2 810 488.4V616.4C630 573.2 450 573.2 270 616.4V488.4Z',
  },
}

function drawRibbon(context: Context, kind: keyof typeof ribbons, text: string) {
  const ribbon = ribbons[kind]
  const paint = (color: string, paths: readonly string[]) => {
    context.fillStyle = color
    for (const path of paths) context.fill(new Path2D(path))
  }
  paint(ribbon.tail, ribbon.tails)
  paint(ribbon.fold, ribbon.folds)
  paint(ribbon.face, [ribbon.front])

  context.save()
  context.fillStyle = ribbon.ink
  context.textBaseline = 'middle'
  context.textAlign = 'center'
  fit(context, text, ribbon.size, ribbon.half * 2 - 64)
  let x = width / 2 - context.measureText(text).width / 2
  for (const letter of text) {
    const advance = context.measureText(letter).width
    const center = x + advance / 2
    const offset = (center - width / 2) / ribbon.half
    context.save()
    context.translate(center, ribbon.middle - ribbon.bend * (1 - offset ** 2) + 4)
    context.rotate(Math.atan(2 * ribbon.bend * offset / ribbon.half))
    context.fillText(letter, 0, 0)
    context.restore()
    x += advance
  }
  context.restore()
}

/** Splits long dialogue near the middle, at a space. */
export function dialogueLines(line: string): readonly string[] {
  const text = `“${line}”`
  const spaces = [...text.matchAll(/ /g)].map(match => match.index)
  if (text.length <= 13 || !spaces.length) return [text]
  const middle = spaces.reduce((best, index) => Math.abs(index - text.length / 2) < Math.abs(best - text.length / 2) ? index : best)
  return [text.slice(0, middle), text.slice(middle + 1)]
}

function drawFooter(context: Context, line: string) {
  context.save()
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillStyle = 'white'
  const rows = dialogueLines(line)
  rows.forEach((row, index) => {
    fit(context, row, rows.length > 1 ? 70 : 88, 920)
    context.fillText(row, width / 2, 1664 + (index - (rows.length - 1) / 2) * 88)
  })
  context.textAlign = 'right'
  context.fillStyle = '#dcd2f7'
  setFont(context, 36)
  context.fillText('누가 배우가 될 상인가', 1000, 1826)
  context.restore()
}

const toBlob = (element: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => {
  element.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('Could not encode the photo')) }, 'image/jpeg', 0.92)
})

async function prepare(record: GameRecord) {
  const letters = `${record.line}${record.actors.map(actor => actor.name).join('')}${record.scenes.map(scene => scene.emotion.name).join('')}“”0123456789위점 배우누가될상인공동`
  const [stage, curtain] = await Promise.all([
    art('stage'), art('curtain'),
    ...[700, 900].map(weight => document.fonts.load(`${weight} 80px ${family}`, letters).catch(() => undefined)),
  ]) as [HTMLImageElement, HTMLImageElement]
  const { element, context } = canvas(width, height)
  context.drawImage(stage, 0, 0, width, height)
  return { element, context, curtain: () => context.drawImage(curtain, -14, 0, 1108, height) }
}

export async function actorPhoto(record: GameRecord, result: ActorResult): Promise<Blob> {
  const { element, context, curtain } = await prepare(record)
  const takes = await Promise.all(result.scenes.slice(0, 4).map(async (scene, index) => ({
    scene,
    image: await grabFrame(scene),
    icon: await loadImage(emotionIcon(scene.emotion)),
    frame: {
      x: index % 2 ? 555 : 110, y: index < 2 ? 300 : 940, w: 415, h: 490, border: 12,
      score: { text: String(sceneScore(scene)), x: 44, baseline: 567, size: 176, maxWidth: 222 },
      badge: { x: 349, y: 484, radius: 64 },
    } satisfies Frame,
  })))
  for (const { image, icon, frame } of takes) drawPhoto(context, image, icon, frame)
  curtain()
  for (const { scene, icon, frame } of takes) {
    drawScore(context, frame, scene.emotion.color, 9)
    const x = frame.x + frame.badge.x
    context.drawImage(icon, x - 64, frame.y + frame.badge.y - 64, 128, 128)
    context.save()
    context.textAlign = 'center'
    context.fillStyle = 'white'
    fit(context, scene.emotion.name, 34, 156)
    context.fillText(scene.emotion.name, x, frame.y + 588)
    context.restore()
  }
  drawRibbon(context, 'actor', `${result.actor.name} 배우`)
  drawFooter(context, record.line)
  return toBlob(element)
}

function drawOthers(context: Context, others: ReturnType<typeof podium>['others']) {
  const chip = { w: 260, h: 76, gap: 20 }
  const left = (width - others.length * chip.w - (others.length - 1) * chip.gap) / 2
  others.forEach(({ item, place }, index) => {
    const x = left + index * (chip.w + chip.gap)
    context.fillStyle = '#ffffff24'
    context.beginPath()
    context.roundRect(x, 1470, chip.w, chip.h, 20)
    context.fill()
    const name = `${place}위 ${item.actor.name}`
    const total = `${item.total}점`
    context.textBaseline = 'middle'
    setFont(context, 26, 700)
    const totalWidth = context.measureText(total).width
    fit(context, name, 32, chip.w - totalWidth - 36)
    const nameWidth = context.measureText(name).width
    const start = x + (chip.w - nameWidth - 12 - totalWidth) / 2
    context.fillStyle = 'white'
    context.fillText(name, start, 1509)
    setFont(context, 26, 700)
    context.fillStyle = '#dcd2f7'
    context.fillText(total, start + nameWidth + 12, 1509)
    context.textBaseline = 'alphabetic'
  })
}

interface Card { x: number; y: number; w: number; h: number; photo: number; nameSize: number }

/** Two or three tall cards side by side, or four in two rows. */
export function jointCards(count: number): Card[] {
  const four = count === 4
  const columns = four ? 2 : count
  const gap = 20
  const w = (820 - gap * (columns - 1)) / columns
  const h = four ? 320 : 568
  return Array.from({ length: count }, (_, index) => ({
    x: 130 + index % columns * (w + gap), y: 632 + Math.floor(index / columns) * (h + gap),
    w, h, photo: four ? 242 : 476, nameSize: four ? 40 : 48,
  }))
}

async function jointPhoto(record: GameRecord, { winners, others }: ReturnType<typeof podium>): Promise<Blob> {
  const { element, context, curtain } = await prepare(record)
  const [first, second, ...photos] = await Promise.all([
    art('winner-title-1'), art('winner-title-2'),
    ...winners.map(async ({ best }) => ({ image: await grabFrame(best), icon: await loadImage(emotionIcon(best.emotion)) })),
  ]) as [HTMLImageElement, HTMLImageElement, ...{ image: HTMLCanvasElement | null; icon: HTMLImageElement }[]]

  jointCards(winners.length).forEach(({ x, y, w, h, photo, nameSize }, index) => {
    const name = winners[index].actor.name
    context.fillStyle = 'white'
    context.beginPath()
    context.roundRect(x, y, w, h, 20)
    context.fill()
    context.save()
    context.beginPath()
    context.roundRect(x + 12, y + 12, w - 24, photo, 12)
    context.clip()
    context.translate(x + 12, y + 12)
    drawCover(context, photos[index].image, photos[index].icon, w - 24, photo)
    context.restore()
    context.save()
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillStyle = night
    fit(context, name, nameSize, w - 32)
    context.fillText(name, x + w / 2, y + 12 + photo + (h - photo - 12) / 2)
    context.restore()
  })
  curtain()
  for (const layer of [first, second]) context.drawImage(layer, 0, 0, width, height)

  const score = { text: String(winners[0].total), x: 0, baseline: winners.length === 4 ? 1514 : 1424, size: 268, maxWidth: 560 }
  fit(context, score.text, score.size, score.maxWidth)
  const left = (width - context.measureText(score.text).width) / 2
  drawScore(context, { x: left, y: 0, score }, '#ffb81c', 13)
  drawRibbon(context, 'winner', '공동 1위')
  drawOthers(context, others)
  drawFooter(context, record.line)
  return toBlob(element)
}

export async function winnerPhoto(record: GameRecord): Promise<Blob> {
  const places = podium(record)
  if (places.winners.length > 1) return jointPhoto(record, places)
  const { winners: [winner], others } = places
  const { element, context, curtain } = await prepare(record)
  const [image, icon, first, second, badge] = await Promise.all([
    grabFrame(winner.best), loadImage(emotionIcon(winner.best.emotion)), art('winner-title-1'), art('winner-title-2'), art('winner-badge'),
  ])
  const frame: Frame = {
    x: 130, y: 560, w: 820, h: 760, border: 14,
    score: { text: String(winner.total), x: 62, baseline: 868, size: 268, maxWidth: 512 },
    badge: { x: 702, y: 759, radius: 112 },
  }
  drawPhoto(context, image, icon, frame)
  curtain()
  for (const layer of [first, second]) context.drawImage(layer, 0, 0, width, height)
  drawScore(context, frame, '#ffb81c', 13)
  context.drawImage(badge, 0, 0, width, height)
  drawRibbon(context, 'winner', `${winner.actor.name} 배우`)
  drawOthers(context, others)
  drawFooter(context, record.line)
  return toBlob(element)
}
