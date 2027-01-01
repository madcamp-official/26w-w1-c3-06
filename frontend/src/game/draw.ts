import { emotions, type Emotion } from './emotions'

export const lines = [
  '이게 최선입니까? 확실해요?', '나 너 좋아하냐?', '날 추앙해요.',
  '저를 전적으로 믿으셔야 합니다.', '멋지다, 연진아!', '사랑에 빠진 게 죄는 아니잖아!',
  '애기야, 가자.', '나 떨고 있니?', '이 안에 너 있다.', '그 어려운 걸 자꾸 해냅니다, 내가.',
  '아프냐? 나도 아프다.', '사랑은 돌아오는 거야!', '당신, 부숴버릴 거야.', '가난하게 컸어?',
  '누구인가? 지금 누가 기침 소리를 내었어?', '4주 후에 뵙겠습니다.', '호박 고구마! 호박 고구마!',
  '사딸라!', '우린 깐부잖아.', '강 프로, 식사는 잡쉈어?',
] as const

export const exclusionGroups: readonly (readonly string[])[] = [
  ['슬픔', '오열', '절망'],
  ['놀라움', '당황', '황당'],
  ['경멸', '역겨움'],
  ['피곤', '지루함'],
  ['무뚝뚝', '무표정'],
  ['설렘', '수줍음'],
]

export interface Draw {
  line: string
  emotions: readonly [Emotion, Emotion, Emotion, Emotion]
}

export function drawGame(random: () => number = Math.random): Draw {
  const line = lines[Math.floor(random() * lines.length)]
  let pool = [...emotions]

  function pick(): Emotion {
    const emotion = pool[Math.floor(random() * pool.length)]
    const excluded = exclusionGroups.find(group => group.includes(emotion.name)) ?? [emotion.name]
    pool = pool.filter(candidate => !excluded.includes(candidate.name))
    return emotion
  }

  return { line, emotions: [pick(), pick(), pick(), pick()] }
}
