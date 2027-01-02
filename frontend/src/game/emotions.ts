export type EmotionCategory = '긍정' | '부정' | '슬픔·놀람·당황' | '태도·말투' | '캐릭터'

export interface Emotion {
  id: number
  name: string
  category: EmotionCategory
  color: string
}

// Figma: 감정 아이콘과 색상 (34:3). IDs match the local SVG filenames.
export const emotions: readonly Emotion[] = [
  { id: 1, name: '기쁨', category: '긍정', color: '#FFD23F' },
  { id: 2, name: '설렘', category: '긍정', color: '#FF9EC7' },
  { id: 3, name: '황홀', category: '긍정', color: '#FF5FA2' },
  { id: 4, name: '응원', category: '긍정', color: '#FF7A2F' },
  { id: 5, name: '진심', category: '긍정', color: '#FF8A7E' },
  { id: 6, name: '감동', category: '긍정', color: '#FFB193' },
  { id: 7, name: '뿌듯', category: '긍정', color: '#8ED63A' },
  { id: 8, name: '다정함', category: '긍정', color: '#F7A76E' },
  { id: 9, name: '화남', category: '부정', color: '#DE2B42' },
  { id: 10, name: '안타까움', category: '부정', color: '#84A6D8' },
  { id: 11, name: '실망', category: '부정', color: '#8C93B8' },
  { id: 12, name: '억울', category: '부정', color: '#E9693D' },
  { id: 13, name: '질투', category: '부정', color: '#3FAE49' },
  { id: 14, name: '공포', category: '부정', color: '#8F7BEA' },
  { id: 15, name: '경멸', category: '부정', color: '#A8A03A' },
  { id: 16, name: '피곤', category: '부정', color: '#A9A3C9' },
  { id: 17, name: '역겨움', category: '부정', color: '#7FA82E' },
  { id: 18, name: '삐짐', category: '부정', color: '#FF6F61' },
  { id: 19, name: '오열', category: '부정', color: '#2E9BFF' },
  { id: 20, name: '절망', category: '부정', color: '#6585AE' },
  { id: 21, name: '죄책감', category: '부정', color: '#B08A9E' },
  { id: 22, name: '지루함', category: '부정', color: '#B9B4A8' },
  { id: 23, name: '슬픔', category: '슬픔·놀람·당황', color: '#246FE6' },
  { id: 24, name: '궁금', category: '슬픔·놀람·당황', color: '#2CC4C9' },
  { id: 25, name: '놀라움', category: '슬픔·놀람·당황', color: '#FFB81C' },
  { id: 26, name: '혼란', category: '슬픔·놀람·당황', color: '#C76BE8' },
  { id: 27, name: '황당', category: '슬픔·놀람·당황', color: '#FFE58A' },
  { id: 28, name: '당황', category: '슬픔·놀람·당황', color: '#FF9348' },
  { id: 29, name: '민망', category: '슬픔·놀람·당황', color: '#FF8FA4' },
  { id: 30, name: '의심', category: '슬픔·놀람·당황', color: '#6FBF9B' },
  { id: 31, name: '꼽', category: '태도·말투', color: '#C5D930' },
  { id: 32, name: '유혹', category: '태도·말투', color: '#E84087' },
  { id: 33, name: '무뚝뚝', category: '태도·말투', color: '#8FA3AD' },
  { id: 34, name: '어리숙', category: '태도·말투', color: '#A5E3C0' },
  { id: 35, name: '경박', category: '태도·말투', color: '#FF6FD8' },
  { id: 36, name: '광기', category: '태도·말투', color: '#DD33D4' },
  { id: 37, name: '무표정', category: '태도·말투', color: '#D5D2DE' },
  { id: 38, name: '느끼함', category: '태도·말투', color: '#D99A1C' },
  { id: 39, name: '애교', category: '태도·말투', color: '#FFB3E0' },
  { id: 40, name: '허세', category: '태도·말투', color: '#E8C97A' },
  { id: 41, name: '다급함', category: '태도·말투', color: '#FF5533' },
  { id: 42, name: '취함', category: '태도·말투', color: '#D9607A' },
  { id: 43, name: '단호함', category: '태도·말투', color: '#318FB8' },
  { id: 44, name: '비장함', category: '태도·말투', color: '#D2623E' },
  { id: 45, name: '수줍음', category: '태도·말투', color: '#FFB0B7' },
  { id: 46, name: '웃음 참기', category: '태도·말투', color: '#E3F46A' },
  { id: 47, name: '눈물 참기', category: '태도·말투', color: '#7CCBFF' },
  { id: 48, name: '기침', category: '태도·말투', color: '#9CC96B' },
  { id: 49, name: '츤데레', category: '캐릭터', color: '#E87FB8' },
  { id: 50, name: '꼰대', category: '캐릭터', color: '#B5804F' },
  { id: 51, name: '중2병', category: '캐릭터', color: '#A566FF' },
  { id: 52, name: '사극 말투', category: '캐릭터', color: '#2FA58A' },
  { id: 53, name: '아나운서', category: '캐릭터', color: '#55A9E7' },
  { id: 54, name: '느와르 보스', category: '캐릭터', color: '#82869B' },
  { id: 55, name: '막장 드라마 시어머니', category: '캐릭터', color: '#C158C9' },
  { id: 56, name: '공포영화 귀신', category: '캐릭터', color: '#C9F2EE' },
  { id: 57, name: '아이돌 엔딩 요정', category: '캐릭터', color: '#B79CFF' },
  { id: 58, name: '홈쇼핑 쇼호스트', category: '캐릭터', color: '#00C9A4' },
  // Added after the Figma catalog, with artwork drawn in the same style.
  { id: 59, name: '애절', category: '슬픔·놀람·당황', color: '#8FA6F5' },
  { id: 60, name: 'MZ', category: '캐릭터', color: '#5CEBC0' },
  { id: 61, name: '군인', category: '캐릭터', color: '#A9B86A' },
  { id: 62, name: '재벌', category: '캐릭터', color: '#E0B83C' },
]

export function emotionIcon(emotion: Emotion): string {
  // An emotion from a newer server has no local artwork.
  return emotion.id ? `/design/emotions/${emotion.id}.svg` : '/favicon.svg'
}

export function findEmotion(name: string): Emotion | null {
  return emotions.find(emotion => emotion.name === name) ?? null
}
