import { useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router'
import { drawGame } from './game/draw'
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
import { indexedDbRecords } from './services/records'
import { mockScoringService } from './services/scoring'

const cameraPath = '/setup/camera'
const drawPath = '/play/draw'
const roundPath = '/play/round'
const reviewPath = '/play/review'
const resultPath = '/result'
const winnerPath = '/result/winner'
const bestPath = '/result/best'
const gamePaths = new Set([cameraPath, drawPath, roundPath, reviewPath, resultPath, winnerPath, bestPath])
const resultPaths = new Set([resultPath, winnerPath, bestPath])

interface Session {
  id: string
  actors: readonly Actor[]
  replay: boolean
}

function GameSession({ session, again, home }: { session: Session; again: () => void; home: () => void }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const [ready, setReady] = useState(session.replay)
  const { stream, status, connect, stop } = useCamera()
  const { game, dispatch, remaining, seconds } = useGame(session.id, session.actors, stream, mockScoringService, indexedDbRecords)
  const phase = game.phase

  useEffect(() => { void connect() }, [connect])
  useEffect(() => {
    if (phase.kind === 'result') stop()
  }, [phase.kind, stop])

  const destination = !ready ? cameraPath
    : phase.kind === 'result' ? resultPaths.has(pathname) ? pathname : resultPath
    : phase.kind === 'review' ? reviewPath
    : ['draw', 'spin', 'drawn', 'start'].includes(phase.kind) ? drawPath
    : roundPath

  useEffect(() => {
    if (pathname !== destination) navigate({ pathname: destination, search }, { replace: true })
  }, [destination, navigate, pathname, search])

  if (!ready) {
    return <Camera stream={stream} status={status} retry={() => { void connect() }} ready={() => setReady(true)} />
  }
  if (destination === drawPath) {
    return <DrawScreen game={game} seconds={seconds} spin={() => {
      dispatch({ type: 'draw', draw: drawGame(), now: performance.now() })
    }} />
  }
  if (phase.kind === 'result' && game.draw) {
    const record: GameRecord = {
      id: game.id, actors: game.actors, scenes: game.scenes, line: game.draw.line, completedAt: phase.completedAt,
    }
    const go = (path: string) => navigate({ pathname: path, search }, { replace: true })
    if (destination === winnerPath) return <Winner record={record} next={() => go(bestPath)} />
    if (destination === bestPath) return <Best record={record} again={again} home={home} />
    return <Results record={record} saveFailed={phase.save === 'failed'} next={() => go(winnerPath)} />
  }
  return <RoundScreen game={game} stream={stream} seconds={seconds} remaining={remaining} />
}

export function App() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [consent, setConsent] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const insideGame = gamePaths.has(pathname)
  const previouslyInside = useRef(false)

  useEffect(() => {
    if (!insideGame && previouslyInside.current) setSession(null)
    previouslyInside.current = insideGame
  }, [insideGame])

  if (insideGame) {
    if (!session) return <Navigate to={{ pathname: '/', search }} replace />
    return <GameSession key={session.id} session={session}
      again={() => {
        setSession({ id: crypto.randomUUID(), actors: session.actors, replay: true })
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
      <Route path="/" element={<Home consent={consent} giveConsent={() => setConsent(true)} begin={actors => {
        setSession({ id: crypto.randomUUID(), actors, replay: false })
        navigate({ pathname: cameraPath, search })
      }} />} />
      <Route path="/leaderboard" element={<Leaderboard repository={indexedDbRecords} />} />
      <Route path="/leaderboard/:id" element={<RecordDetail key={pathname} repository={indexedDbRecords} />} />
      <Route path="*" element={<Navigate to={{ pathname: '/', search }} replace />} />
    </Routes>
  )
}
