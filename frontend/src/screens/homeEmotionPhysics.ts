import Matter from 'matter-js'
import { emotionIcon } from '../game/emotions'
import { drawHomeFaces, homeFaceScale, type HomeFace } from './homeEmotionLayout'

const { Bodies, Body, Composite, Engine, Query, Sleeping, Vertices } = Matter
const step = 1000 / 120
const releaseWindow = 2000
const edge = 256
// Side walls continue above the screen so a disc thrown upward falls back in.
const sky = 3000
const maxThrow = 50
const everything = 0xffffffff
const buttonCategory = 2

interface Sprite extends HomeFace {
  image: HTMLImageElement
  body?: Matter.Body
  lastRebound?: number
  rest?: { x: number; y: number; angle: number }
}

interface Grip {
  body: Matter.Body
  offset: { x: number; y: number }
  pointer: { x: number; y: number }
}

function buttonBodies(buttons: DOMRect[]) {
  const rows: { left: number; right: number; top: number; bottom: number }[] = []
  for (const button of buttons.sort((first, second) => first.top - second.top)) {
    const row = rows.at(-1)
    if (row && row.bottom > button.top) {
      row.left = Math.min(row.left, button.left)
      row.right = Math.max(row.right, button.right)
      row.bottom = Math.max(row.bottom, button.bottom)
    } else {
      rows.push({ left: button.left, right: button.right, top: button.top, bottom: button.bottom })
    }
  }

  return rows.map(({ left, right, top, bottom }) => {
    const width = right - left
    const shoulder = top + Math.min(width * 0.15, (bottom - top) * 0.53)
    // A pitched top lets the icons roll off the buttons.
    const peak = left + width * 0.46
    const outline = [
      { x: left + 2, y: shoulder },
      { x: peak, y: top },
      { x: right - 2, y: shoulder },
      { x: right - 2, y: bottom },
      { x: left + 2, y: bottom },
    ]
    const { x, y } = Vertices.centre(outline)
    const body = Bodies.fromVertices(x, y, [outline], {
      isStatic: true,
      friction: 0.04,
      frictionStatic: 0,
      collisionFilter: { category: buttonCategory },
    })
    return { body, peak }
  })
}

export function startHomeEmotionPhysics(layer: HTMLElement, actions: HTMLElement, spriteClass: string) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const sprites: Sprite[] = drawHomeFaces(layer.clientWidth, layer.clientHeight).map(face => {
    const image = new Image()
    image.src = emotionIcon(face.emotion)
    image.alt = ''
    image.draggable = false
    image.className = spriteClass
    return { ...face, image }
  })
  const releaseInterval = releaseWindow / (sprites.length - 1)
  const engine = Engine.create({ enableSleeping: true, positionIterations: 10, velocityIterations: 8 })
  const grips = new Map<number, Grip>()
  // Discs here pass behind the buttons: held ones, and on a phone those too big for the gap beside a button.
  const passing = new Set<Matter.Body>()
  let boundaries: Matter.Body[] = []
  let obstacles: ReturnType<typeof buttonBodies> = []
  let buttonRects: DOMRect[] = []
  let width = 0
  let height = 0
  let scale = 1
  let elapsed = 0
  let released = 0
  let frame: number | undefined
  let previousTime: number | undefined
  let lag = 0
  let lastMotion = 0

  function passBehindButtons(body: Matter.Body) {
    passing.add(body)
    body.collisionFilter.mask = everything & ~buttonCategory
  }

  function fitsBesideButtons(body: Matter.Body) {
    const gap = Math.min(...obstacles.flatMap(({ body: { bounds } }) => [bounds.min.x, layer.clientWidth - bounds.max.x]))
    return 2 * (body.circleRadius ?? 0) + 4 < gap
  }

  function setSize(sprite: Sprite) {
    // The SVGs have a transparent border around the colored disc.
    sprite.image.style.width = `${sprite.diameter * scale / 0.9}px`
  }

  function addSprite(sprite: Sprite, x: number, y: number) {
    const radius = sprite.diameter * scale / 2
    const body = Bodies.circle(x, y, radius, {
      angle: sprite.tilt,
      restitution: 0.42,
      friction: 0.17,
      frictionAir: 0.027,
      slop: 0.03,
      sleepThreshold: 38,
    }, 48)
    sprite.body = body
    if (!fitsBesideButtons(body)) passBehindButtons(body)
    setSize(sprite)
    layer.append(sprite.image)
    Composite.add(engine.world, body)
    return body
  }

  function draw() {
    for (const { body, image } of sprites) {
      if (!body) continue
      const { x, y } = body.position
      image.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${body.angle}rad)`
    }
  }

  function parkSprites() {
    const parked: { x: number; y: number; radius: number }[] = []
    for (const sprite of [...sprites].sort((first, second) => second.diameter - first.diameter)) {
      const radius = sprite.diameter * scale / 2
      const target = width * sprite.lane
      let best = { x: radius, y: -Infinity, score: -Infinity }
      for (let lane = 0; lane <= 64; lane++) {
        const x = radius + (width - 2 * radius) * lane / 64
        let y = height - radius
        for (const other of parked) {
          const gap = radius + other.radius + 0.5
          const dx = x - other.x
          if (Math.abs(dx) < gap) y = Math.min(y, other.y - Math.sqrt(gap ** 2 - dx ** 2))
        }
        const overlapsButton = buttonRects.some(button =>
          x + radius > button.left && x - radius < button.right &&
          y + radius > button.top && y - radius < button.bottom + 6)
        const score = y - Math.abs(x - target) * 0.27 - (overlapsButton ? width + height : 0)
        if (score > best.score) best = { x, y, score }
      }
      const body = sprite.body ?? addSprite(sprite, best.x, best.y)
      Body.setPosition(body, best)
      Body.setAngle(body, sprite.tilt)
      Sleeping.set(body, true)
      parked.push({ x: best.x, y: best.y, radius })
    }
    released = sprites.length
    draw()
  }

  function isHeld(body: Matter.Body) {
    return [...grips.values()].some(grip => grip.body === body)
  }

  function wakeAll() {
    for (const { body } of sprites) if (body) Sleeping.set(body, false)
    lastMotion = elapsed
  }

  function pull({ body, offset, pointer }: Grip) {
    const radius = body.circleRadius ?? 0
    const x = Math.min(width - radius, Math.max(radius, pointer.x + offset.x)) - body.position.x
    const y = Math.min(height - radius, Math.max(radius, pointer.y + offset.y)) - body.position.y
    const ratio = Math.min(0.5, maxThrow / Math.max(1, Math.hypot(x, y)))
    Body.setVelocity(body, { x: x * ratio, y: y * ratio })
  }

  function onPointerDown(event: PointerEvent) {
    const sprite = sprites.find(({ image }) => image === event.target)
    if (!sprite?.body || event.button !== 0 || motion.matches || isHeld(sprite.body)) return
    const { body, image } = sprite
    const pointer = { x: event.clientX, y: event.clientY }
    image.setPointerCapture(event.pointerId)
    grips.set(event.pointerId, {
      body,
      pointer,
      offset: { x: body.position.x - pointer.x, y: body.position.y - pointer.y },
    })
    passBehindButtons(body)
    wakeAll()
    schedule()
  }

  function onPointerMove(event: PointerEvent) {
    const grip = grips.get(event.pointerId)
    if (grip) grip.pointer = { x: event.clientX, y: event.clientY }
  }

  // Fires after both pointerup and pointercancel.
  function onPointerLost(event: PointerEvent) {
    const grip = grips.get(event.pointerId)
    if (!grip) return
    wakeAll()
    // A quick flick can end before the next frame, so aim once more.
    pull(grip)
    grips.delete(event.pointerId)
    schedule()
  }

  // A hard shove can squeeze a disc through a wall, where it would fall forever.
  function keepInside() {
    for (const { body } of sprites) {
      if (!body) continue
      const { x, y } = body.position
      if (x >= 0 && x <= width && y <= height && y >= -sky / 2) continue
      const radius = body.circleRadius ?? 0
      Body.setPosition(body, {
        x: Math.min(width - radius, Math.max(radius, x)),
        y: Math.min(height - radius, Math.max(-radius, y)),
      })
      Body.setVelocity(body, { x: 0, y: 0 })
    }
  }

  function restoreButtonContact() {
    const buttons = obstacles.map(({ body }) => body)
    for (const body of passing) {
      if (isHeld(body) || !fitsBesideButtons(body) || Query.collides(body, buttons).length > 0) continue
      body.collisionFilter.mask = everything
      passing.delete(body)
    }
  }

  function isMoving() {
    return grips.size > 0 || released < sprites.length || sprites.some(sprite => sprite.body && !sprite.body.isSleeping)
  }

  function settleQuietContacts() {
    if (released < sprites.length || grips.size > 0) return
    for (const sprite of sprites) {
      const { body, rest } = sprite
      if (!body || body.isSleeping) continue
      const { x, y } = body.position
      const turn = rest ? Math.abs(body.angle - rest.angle) * (body.circleRadius ?? 0) : Infinity
      if (rest && Math.abs(x - rest.x) < 3 && Math.abs(y - rest.y) < 3 && turn < 3) continue
      sprite.rest = { x, y, angle: body.angle }
      lastMotion = elapsed
    }
    if (elapsed - lastMotion >= 760) {
      for (const { body } of sprites) if (body) Sleeping.set(body, true)
    }
  }

  function pause() {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = previousTime = undefined
    lag = 0
  }

  function schedule() {
    if (frame === undefined && width > 0 && height > 0 && !document.hidden && !motion.matches && isMoving()) {
      frame = window.requestAnimationFrame(tick)
    }
  }

  function tick(time: number) {
    frame = undefined
    lag += previousTime === undefined ? step : Math.min(time - previousTime, 5 * step)
    previousTime = time
    while (lag >= step && isMoving()) {
      while (released < sprites.length && elapsed >= released * releaseInterval) {
        const sprite = sprites[released++]
        const radius = sprite.diameter * scale / 2
        const body = addSprite(sprite, radius + (width - 2 * radius) * sprite.lane, -radius - 5)
        Body.setVelocity(body, { x: sprite.drift * 1.8, y: 0 })
        Body.setAngularVelocity(body, sprite.drift * 0.039)
      }
      if (grips.size > 0) {
        // Discs resting on a held one would otherwise sleep in mid-air when it moves away.
        wakeAll()
        for (const grip of grips.values()) pull(grip)
      }
      Engine.update(engine, step)
      keepInside()
      restoreButtonContact()
      for (const sprite of sprites) {
        const { body, lastRebound } = sprite
        if (!body || body.speed > 0.25 || passing.has(body)) continue
        const support = obstacles.find(({ body: button }) =>
          body.position.y < button.position.y && Query.collides(body, [button]).length > 0)
        if (!support) continue
        // Release a disc wedged between a button and the pile with a small outward rebound.
        const side = body.position.x < support.peak ? -1 : 1
        Sleeping.set(body, false)
        const retry = lastRebound !== undefined && elapsed - lastRebound < 2200
        Body.setVelocity(body, { x: side * (retry ? 13 : 8), y: retry ? -15 : -10 })
        sprite.lastRebound = elapsed
        lastMotion = elapsed
      }
      elapsed += step
      settleQuietContacts()
      lag -= step
    }
    draw()
    if (isMoving()) schedule()
    else pause()
  }

  function syncBounds() {
    const nextWidth = layer.clientWidth
    const nextHeight = layer.clientHeight
    if (!nextWidth || !nextHeight) return
    buttonRects = Array.from(actions.querySelectorAll('button'), button => button.getBoundingClientRect())
    const resized = width !== nextWidth || height !== nextHeight
    const clearance = Math.max(1, nextHeight - Math.min(...buttonRects.map(button => button.top)))
    const nextScale = resized ? homeFaceScale(sprites, nextWidth, nextHeight, clearance) : scale
    obstacles = buttonBodies(buttonRects)
    const buttonColliders = obstacles.map(({ body }) => body)
    for (const body of boundaries) Composite.remove(engine.world, body)
    const wall = { isStatic: true, friction: 0.36, restitution: 0.1 }
    boundaries = [
      Bodies.rectangle(-edge / 2, (nextHeight - sky) / 2, edge, nextHeight + sky, wall),
      Bodies.rectangle(nextWidth + edge / 2, (nextHeight - sky) / 2, edge, nextHeight + sky, wall),
      Bodies.rectangle(nextWidth / 2, nextHeight + edge / 2, nextWidth + 2 * edge, edge, wall),
      ...buttonColliders,
    ]
    Composite.add(engine.world, boundaries)
    engine.gravity.scale = 0.00245 * Math.min(1.35, Math.max(0.5, nextHeight / 832))

    for (const sprite of sprites) {
      const { body, diameter } = sprite
      if (!body) continue
      if (resized) {
        const ratio = nextScale / scale
        const radius = diameter * nextScale / 2
        const x = Math.min(nextWidth - radius, Math.max(radius, body.position.x * nextWidth / width))
        const y = Math.min(nextHeight - radius, Math.max(-radius - 5, nextHeight - (height - body.position.y) * ratio))
        Body.scale(body, ratio, ratio)
        Body.setPosition(body, { x, y })
        if (!fitsBesideButtons(body)) passBehindButtons(body)
      }
      if (resized || Query.collides(body, buttonColliders).length) {
        Sleeping.set(body, false)
        sprite.rest = undefined
      }
    }

    width = nextWidth
    height = nextHeight
    scale = nextScale
    if (resized) {
      for (const sprite of sprites) {
        if (sprite.body) setSize(sprite)
      }
      if (motion.matches) parkSprites()
      else draw()
    }
    schedule()
  }

  function onMotionChange() {
    if (motion.matches) {
      grips.clear()
      pause()
      parkSprites()
    } else {
      schedule()
    }
  }

  function onVisibilityChange() {
    if (document.hidden) pause()
    else schedule()
  }

  const observer = new ResizeObserver(syncBounds)
  observer.observe(layer)
  observer.observe(actions)
  layer.addEventListener('pointerdown', onPointerDown)
  layer.addEventListener('pointermove', onPointerMove)
  layer.addEventListener('lostpointercapture', onPointerLost)
  document.addEventListener('visibilitychange', onVisibilityChange)
  motion.addEventListener('change', onMotionChange)
  syncBounds()

  return () => {
    pause()
    observer.disconnect()
    grips.clear()
    layer.removeEventListener('pointerdown', onPointerDown)
    layer.removeEventListener('pointermove', onPointerMove)
    layer.removeEventListener('lostpointercapture', onPointerLost)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    motion.removeEventListener('change', onMotionChange)
    Composite.clear(engine.world, false)
    Engine.clear(engine)
    layer.replaceChildren()
  }
}
