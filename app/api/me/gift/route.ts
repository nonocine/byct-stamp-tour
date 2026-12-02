/**
 * 참가자 본인 — 기념품 대상자 여부 · 소감문 마감 · 제출 여부 (홈 배너용).
 * participant_id 는 세션 쿠키에서만 꺼낸다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readParticipantSession } from '@/lib/participantSession'
import { loadMyGiftStatus } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = readParticipantSession(req)
  if (!session) return NextResponse.json({ error: '로그인이 필요해요. 다시 로그인해 주세요.' }, { status: 401 })
  try {
    const gift = await loadMyGiftStatus(getSupabaseAdmin(), session.participantId)
    return NextResponse.json({ gift })
  } catch (e: any) {
    console.error('[me/gift] 조회 실패:', e?.message)
    return NextResponse.json({ error: '정보를 불러오지 못했어요.' }, { status: 500 })
  }
}
