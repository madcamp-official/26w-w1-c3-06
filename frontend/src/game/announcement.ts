import { currentActor, duration, type Game } from './machine'

// Announce changes of turn, not individual clock ticks.
export function gameAnnouncement(game: Game): string {
  const { draw, phase, round } = game
  if (!draw) return ''
  const actor = currentActor(game).name
  const emotion = draw.emotions[round].name
  switch (phase.kind) {
    case 'drawn': return `대사, ${draw.line} 감정, ${draw.emotions.map(item => item.name).join(', ')}`
    case 'intro': return `${round + 1}라운드, ${emotion}. ${actor}부터 시작합니다.`
    case 'next': return `${actor}, ${duration.next / 1000}초 뒤 녹화합니다.`
    case 'record': return `${actor}, ${emotion} 연기 녹화 중.`
    case 'retake': return `${actor}의 연기를 녹화하지 못했습니다. 같은 감정으로 다시 찍어 주세요.`
    case 'scoring': return '마지막 연기를 채점하고 있습니다.'
    case 'review': return `${round + 1}라운드 결과. ${round === draw.emotions.length - 1 ? '곧 배우별 결과를 공개합니다.' : '곧 다음 라운드가 시작됩니다.'}`
    default: return ''
  }
}
