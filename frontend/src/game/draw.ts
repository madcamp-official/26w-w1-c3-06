import { emotions, type Emotion } from './emotions'

export const lines = [
  '이게 최선입니까? 확실해요?', '나 너 좋아하냐?', '날 추앙해요.',
  '저를 전적으로 믿으셔야 합니다.', '멋지다, 연진아!', '사랑에 빠진 게 죄는 아니잖아!',
  '애기야, 가자.', '나 떨고 있니?', '이 안에 너 있다.', '그 어려운 걸 자꾸 해냅니다, 내가.',
  '아프냐? 나도 아프다.', '사랑은 돌아오는 거야!', '당신, 부숴버릴 거야.', '가난하게 컸어?',
  '누구인가? 지금 누가 기침 소리를 내었어?', '4주 후에 뵙겠습니다.',
  '사딸라!', '우린 깐부잖아.', '네가 왜 거기서 나와',

  '밥 먹었어?', '지금 어디야?', '그걸 왜 이제 말해?', '이거 네가 했어?', '몇 살이야?', '또 먹어?',
  '우리 얘기 좀 해', '너 변했다', '나 좀 봐봐', '가지 마', '너 때문이야', '이거 마시면 나랑 사귀는 거다?',
  '잘했다, 잘했어', '그럴 줄 알았어', '어머, 웬일이야', '진짜 고맙다', '괜찮아, 난 괜찮아', '밥 먹었어',
  '마음대로 해', '한 입만', '나 먼저 갈게', '조용히 좀 해', '빨리 와', '자리에 앉아',
  '너 입냄새 나?', '너 방구 꼈어?', '저 방구 꼈어요', '돈 주고 산 거야?', '니가 낳았어?',
  '너 금픽이야?', '나 금픽이야', '나 몰입캠프 왔어', '나 밤새 작업했어', '이거 너 학점이야?',
  '네이년 나이를 똥꼬로 처먹었느냐', '나랑 동갑이더라고', '제 집이 불에 탔다고요?', '너 오늘 되게 예쁘다',
] as const

/** Time to act out a line, in whole seconds so the countdown starts on a full number. Spaces and punctuation do not count. */
export function recordTime(line: string): number {
  const syllables = line.replace(/[^\p{L}\p{N}]/gu, '').length
  return syllables <= 5 ? 3000 : syllables <= 9 ? 4000 : 5000
}

export const exclusionGroups: readonly (readonly string[])[] = [
  ['슬픔', '오열', '절망', '애절'],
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
