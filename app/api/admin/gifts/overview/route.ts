/**
 * 슈퍼관리자 전용 — 기념품 현황 (기관별 배부 수량·선정·소감문 제출·전달 완료) + 수량·마감일 수정.
 * 인증: readSuperAdminSession (byct_admin_session 쿠키, role='super').
 *
 *   GET   → { deadline(안내), accept_until(실제 접수), closed, rows }
 *   PATCH { center_id, quantity }  배부 수량(계획 수량) 수정 — 선정 인원과 무관
 *   PATCH { deadline, accept_until } ('YYYY-MM-DD') 안내 마감일·접수 마감일 수정
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readSuperAdminSession } from '@/lib/adminSession'
import { getOrgById } from '@/lib/data'
import { isDateString } from '@/lib/gift'
import { loadGiftOverview } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status })
}

export async function GET(req: NextRequest) {
  if (!readSuperAdminSession(req)) return fail(401, '슈퍼관리자만 볼 수 있습니다.')
  try {
    return NextResponse.json(await loadGiftOverview(getSupabaseAdmin()))
  } catch (e: any) {
    console.error('[admin/gifts/overview] 조회 실패:', e?.message)
    return fail(500, '기념품 현황을 불러오지 못했습니다.')
  }
}

export async function PATCH(req: NextRequest) {
  if (!readSuperAdminSession(req)) return fail(401, '슈퍼관리자만 수정할 수 있습니다.')

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail(400, '잘못된 요청입니다.')
  }

  try {
    const supabase = getSupabaseAdmin()

    if ('deadline' in body) {
      const { deadline, accept_until } = body
      if (!isDateString(deadline) || !isDateString(accept_until)) return fail(400, '마감일을 올바른 날짜로 입력해 주세요.')
      if (deadline > accept_until) return fail(400, '안내 마감일은 접수 마감일보다 늦을 수 없어요.')
      const { error } = await supabase.from('gift_config').update({ essay_deadline: accept_until, notice_deadline: deadline }).eq('id', 1)
      if (error) throw new Error(error.message)
      return NextResponse.json({ ok: true })
    }

    const centerId = Number(body.center_id)
    const quantity = Number(body.quantity)
    if (!Number.isInteger(centerId) || !getOrgById(centerId)) return fail(400, '기관이 올바르지 않습니다.')
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 1000) return fail(400, '배부 수량은 0 이상의 정수로 입력해 주세요.')

    const { data, error } = await supabase
      .from('gift_allocations')
      .update({ quantity })
      .eq('center_id', centerId)
      .select('center_id')
    if (error) throw new Error(error.message)
    if (!data?.length) {
      // 배부 계획표에 없던 기관 — 새 줄로 넣는다
      const { error: insErr } = await supabase.from('gift_allocations').insert({ center_id: centerId, quantity })
      if (insErr) throw new Error(insErr.message)
    }
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    console.error('[admin/gifts/overview] 수정 실패:', e?.message)
    return fail(500, '저장하지 못했습니다. 잠시 후 다시 시도해주세요.')
  }
}
