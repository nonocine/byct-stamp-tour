/** 참가자 본인 스탬프 조회. participant_id 는 항상 세션 쿠키에서 꺼낸다. */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readParticipantSession } from '@/lib/participantSession'
import { serverError, unauthorized } from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** GET /api/me/stamps → { stamps } */
export async function GET(req: NextRequest) {
  const session = readParticipantSession(req)
  if (!session) return unauthorized('로그인이 필요합니다.')

  try {
    const { data, error } = await getSupabaseAdmin()
      .from('stamp_records')
      .select('id, center_id, center_name, approved_by, stamped_at')
      .eq('participant_id', session.participantId)
      .order('stamped_at', { ascending: false })
    if (error) throw error
    return NextResponse.json({ stamps: data ?? [] })
  } catch (e) {
    return serverError('me/stamps', e, '스탬프를 불러오지 못했습니다.')
  }
}
