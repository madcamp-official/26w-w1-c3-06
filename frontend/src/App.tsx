import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router'
import { useGlobalAudio, usePhaseAudio, type ResultScreen } from './audio/useAudio'
import { gameAnnouncement } from './game/announcement'
import { dealGame } from './game/deck'
import type { Actor, GameRecord } from './game/machine'
import { useGame } from './game/useGame'
import { useCamera } from './media/useCamera'
import { Camera } from './screens/Camera'
import { DrawScreen } from './screens/Draw'
import { Best, Winner } from './screens/Finale'
import { Home } from './screens/Home'
import { Leaderboard } from './screens/Leaderboard'
import { RecordDetail } from './screens/RecordDetail'
import { Results } from './screens/Results'
import { RoundScreen } from './screens/Round'
import { ActorShare, LinkShare, ShareMenu, WinnerShare } from './screens/Share'
import { SharedGame, SharedPhoto } from './screens/Shared'
import { services } from './services'
import { preloadTransitionAssets } from './transition/loader'
import { phaseTransition } from './transition/schedule'
import { ScreenTransitionProvider, useScreenTransition } from './transition/ScreenTransition'

const cameraPath = '/setup/camera'
const drawPath = '/play/draw'
const roundPath = '/play/round'
const reviewPath = '/play/review'
const resultPath = '/result'
const winnerPath = '/result/winner'
const bestPath = '/result/best'
const sharePath = '/result/share'
const shareActorPath = '/result/share/actor'
const shareWinnerPath = '/result/share/winner'
const shareLinkPath = '/result/share/link'
const sharePaths = [sharePath, shareActorPath, shareWinnerPath, shareLinkPath]
const gamePaths = new Set([cameraPath, drawPath, roundPath, reviewPath, resultPath, winnerPath, bestPath, ...sharePaths])
const resultPaths = new Set([resultPath, winnerPath, bestPath, ...sharePaths])

interface Session {
  id: string
  actors: readonly Actor[]
}

interface GameSessionProps {
  session: Session
  again: () => void
  home: () => void
}

function GameSession(props: GameSessionProps) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const { stream, status, blocked, connect, stop } = useCamera()

  useEffect(() => {
    if (status === 'idle' && (pathname === cameraPath || pathname === drawPath)) void connect()
  }, [connect, pathname, status])

  // The camera check is always the entry before the draw, so go back there to reconnect.
  useEffect(() => {
    if (status === 'blocked' && pathname === drawPath) navigate(-1)
  }, [navigate, pathname, status])

  if (pathname === cameraPath) {
    return <Camera stream={stream} status={status} blockedDevices={blocked} retry={() => { void connect() }}
      ready={() => navigate({ pathname: drawPath, search })} />
  }
  return <Play {...props} stream={stream} status={status} blocked={blocked} connect={connect} stop={stop} />
}

function Play({ session, again, home, stream, status, blocked, connect, stop }: GameSessionProps & Pick<ReturnType<typeof useCamera>, 'stream' | 'status' | 'blocked' | 'connect' | 'stop'>) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const transition = useScreenTransition()
  const [gameId] = useState(() => crypto.randomUUID())
  const { game, dispatch, skipTake, remaining, seconds, unreachable } = useGame(gameId, session.actors, stream, services.scoring, services.records)
  const phase = game.phase

  useEffect(() => {
    void preloadTransitionAssets('slate').then(() => preloadTransitionAssets('curtain'))
  }, [])

  const scheduledTransition = phaseTransition(phase, game.round)
  const transitionKind = scheduledTransition?.kind ?? null
  const transitionStart = scheduledTransition?.startAt ?? null
  useEffect(() => {
    if (transitionKind === null || transitionStart === null) return
    return transition.scheduleAt(transitionKind, transitionStart)
  }, [transition, transitionKind, transitionStart])

  useEffect(() => {
    if (phase.kind === 'result') stop()
  }, [phase.kind, stop])

  const destination = phase.kind === 'result' ? resultPaths.has(pathname) ? pathname : resultPath
    : phase.kind === 'review' ? reviewPath
    : ['draw', 'spin', 'drawn', 'start'].includes(phase.kind) ? drawPath
    : roundPath

  const resultScreen: ResultScreen = destination === winnerPath ? 'winner'
    : destination === bestPath ? 'best'
    : destination === resultPath ? 'result'
    : 'share'

  usePhaseAudio(phase, game.round, game.turn, resultScreen)

  useEffect(() => {
    if (pathname !== destination) navigate({ pathname: destination, search }, { replace: true })
  }, [destination, navigate, pathname, search])

  const { id, actors, scenes, draw } = game
  const completedAt = phase.kind === 'result' ? phase.completedAt : null
  const record = useMemo<GameRecord | null>(
    () => draw && completedAt !== null ? { id, actors, scenes, line: draw.line, completedAt } : null,
    [actors, completedAt, draw, id, scenes],
  )

  if (phase.kind !== 'result') {
    return <>
      <p className="sr-only" role="status" aria-atomic="true">{gameAnnouncement(game)}</p>
      {unreachable && <p className="service-notice" role="alert">서버에 연결하지 못했습니다. 이 게임은 점수와 기록이 남지 않을 수 있습니다.</p>}
      {destination === drawPath ? <DrawScreen game={game} seconds={seconds} connected={stream !== null} spin={() => {
        dispatch({ type: 'draw', draw: dealGame(), now: performance.now() })
      }} /> : <RoundScreen game={game} stream={stream} seconds={seconds} remaining={remaining}
        status={status} blockedDevices={blocked} reconnect={() => { void connect() }} retake={() => dispatch({ type: 'retake', now: performance.now() })} skip={skipTake} />}
    </>
  }
  if (record) {
    const go = (path: string) => navigate({ pathname: path, search }, { replace: true })
    if (destination === winnerPath) return <Winner record={record} next={() => go(bestPath)} />
    if (destination === bestPath) return <Best record={record} again={again} home={home}
      share={() => navigate({ pathname: sharePath, search })} />
    const back = () => navigate(-1)
    if (destination === sharePath) {
      const open = (pathname: string) => () => navigate({ pathname, search })
      return <ShareMenu record={record} back={back} actor={open(shareActorPath)} winner={open(shareWinnerPath)} link={open(shareLinkPath)} />
    }
    if (destination === shareActorPath) return <ActorShare record={record} back={back} share={services.share} />
    if (destination === shareWinnerPath) return <WinnerShare record={record} back={back} share={services.share} />
    if (destination === shareLinkPath) return <LinkShare record={record} back={back} share={services.share} />
    return <Results record={record} save={phase.save} retry={() => dispatch({ type: 'retrySave' })} next={() => go(winnerPath)} />
  }
  return null
}

function AppContent() {
  useGlobalAudio()
  const { pathname, search, state } = useLocation()
  const navigate = useNavigate()
  const transition = useScreenTransition()
  const [consent, setConsent] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const insideGame = gamePaths.has(pathname)
  const wasInsideGame = useRef(insideGame)

  useEffect(() => {
    if (wasInsideGame.current && !insideGame) transition.cancel()
    wasInsideGame.current = insideGame
  }, [insideGame, transition])

  useEffect(() => {
    if (!insideGame && !state?.showSetup) setSession(null)
  }, [insideGame, state])

  if (insideGame) {
    if (!session) return <Navigate to={{ pathname: '/', search }} replace />
    return <GameSession key={session.id} session={session}
      again={() => {
        setSession({ id: crypto.randomUUID(), actors: session.actors })
        navigate({ pathname: drawPath, search }, { replace: true })
      }}
      home={() => {
        setSession(null)
        navigate({ pathname: '/', search }, { replace: true })
      }}
    />
  }

  return (
    <Routes>
      <Route path="/" element={<Home consent={consent} initialActors={session?.actors} giveConsent={() => setConsent(true)} begin={actors => {
        setSession({ id: crypto.randomUUID(), actors })
        navigate({ pathname: cameraPath, search })
      }} />} />
      <Route path="/leaderboard" element={<Leaderboard repository={services.records} />} />
      <Route path="/leaderboard/:id" element={<RecordDetail key={pathname} repository={services.records} />} />
      <Route path="/game/:token" element={<SharedGame key={pathname} share={services.share} />} />
      <Route path="/photo/:token" element={<SharedPhoto key={pathname} share={services.share} />} />
      <Route path="*" element={<Navigate to={{ pathname: '/', search }} replace />} />
    </Routes>
  )
}

export function App() {
  return (
    <ScreenTransitionProvider>
      <AppContent />
    </ScreenTransitionProvider>
  )
}
