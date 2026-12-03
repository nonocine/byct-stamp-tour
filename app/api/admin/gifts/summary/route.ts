/**
 * 관리자 대시보드 — 기념품 카드 숫자.
 *   센터관리자: 본인 기관(세션의 center_id 강제)  /  슈퍼관리자: 전체 합계.
 * 집계 숫자만 내려준다(개인정보 없음).
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readAdminSession } from '@/lib/adminSession'
import { loadGiftSummary } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return NextResponse.json({ error: '권한이 없습니다. 다시 로그인해주세요.' }, { status: 401 })
  let centerId: number | null = null
  if (session.role === 'center') {
    if (!session.center_id) return NextResponse.json({ error: '담당 기관이 지정되지 않은 계정입니다.' }, { status: 403 })
    centerId = session.center_id
  }
  try {
    return NextResponse.json({ summary: await loadGiftSummary(getSupabaseAdmin(), centerId) })
  } catch (e: any) {
    console.error('[admin/gifts/summary] 조회 실패:', e?.message)
    return NextResponse.json({ error: '기념품 현황을 불러오지 못했습니다.' }, { status: 500 })
  }
}
