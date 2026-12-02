/**
 * 관리자 — 기관별 기념품 대상자 (조회 / 선정 / 선정 취소 / 전달 완료).
 *
 * 인증: byct_admin_session 쿠키(readAdminSession).
 *   센터관리자: center_id 를 세션에서 강제 — 다른 기관 데이터는 읽기·쓰기 모두 불가.
 *   슈퍼관리자: ?centerId= (GET) / body.centerId (선정) 로 기관 지정.
 * 연락처는 이 라우트(본인 기관 담당자·슈퍼관리자)에서만 내려간다.
 *
 * DB 규칙(트리거·UNIQUE)이 최종 방어선이고, 에러는 friendlyGiftError 로 안내 문구로 바꾼다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession, type AdminSession } from '@/lib/adminSession'
import { getOrgById } from '@/lib/data'
import { friendlyGiftError } from '@/lib/gift'
import { adminName, loadGiftCenter } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status })
}

function forbidden() {
  return fail(401, '권한이 없습니다. 다시 로그인해주세요.')
}

/** 이 요청이 다룰 기관. 센터관리자는 항상 본인 기관. */
function resolveCenter(session: AdminSession, requested: unknown): number | null {
  if (session.role === 'center') return session.center_id ?? null
  const n = Number(requested)
  return Number.isInteger(n) && getOrgById(n) ? n : null
}

/** GET /api/admin/gifts[?centerId=] */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return forbidden()
  const centerId = resolveCenter(session, req.nextUrl.searchParams.get('centerId'))
  if (centerId === null) {
    return session.role === 'center' ? forbidden() : fail(400, '기관을 선택해 주세요.')
  }
  try {
    const data = await loadGiftCenter(getSupabaseAdmin(), centerId)
    return NextResponse.json(data)
  } catch (e: any) {
    console.error('[admin/gifts] 조회 실패:', e?.message)
    return fail(500, '기념품 대상자 정보를 불러오지 못했습니다.')
  }
}

/**
 * POST /api/admin/gifts
 *   { action: 'select',  participant_id, centerId? }
 *   { action: 'cancel',  id }
 *   { action: 'deliver', id, delivered: boolean }
 */
export async function POST(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return forbidden()

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail(400, '잘못된 요청입니다.')
  }

  let supabase
  try {
    supabase = getSupabaseAdmin()
  } catch (e: any) {
    console.error('[admin/gifts] 서버 설정 오류:', e?.message)
    return fail(500, '서버 설정 오류입니다.')
  }

  try {
    if (body.action === 'select') {
      const centerId = resolveCenter(session, body.centerId)
      if (centerId === null) return session.role === 'center' ? forbidden() : fail(400, '기관을 선택해 주세요.')
      const participantId = typeof body.participant_id === 'string' ? body.participant_id : ''
      if (!participantId) return fail(400, '선정할 청소년을 골라 주세요.')

      const { data, error } = await supabase
        .from('gift_recipients')
        .insert({
          center_id: centerId,
          participant_id: participantId,
          selected_by: await adminName(supabase, session.id),
        })
        .select('id')
        .single()
      if (error) {
        const friendly = friendlyGiftError(error)
        if (friendly) return fail(409, friendly)
        throw new Error(error.message)
      }
      return NextResponse.json({ ok: true, id: data.id })
    }

    if (body.action === 'cancel' || body.action === 'deliver') {
      const id = typeof body.id === 'string' ? body.id : ''
      if (!id) return fail(400, '대상을 찾을 수 없습니다.')
      const { data: rec, error: e1 } = await supabase
        .from('gift_recipients')
        .select('id, center_id, delivered_at')
        .eq('id', id)
        .maybeSingle()
      if (e1) throw new Error(e1.message)
      if (!rec) return fail(404, '이미 취소되었거나 없는 선정입니다. 새로고침해 주세요.')
      if (!canAccessCenter(session, rec.center_id)) return fail(403, '우리 기관에서 선정한 청소년만 관리할 수 있습니다.')

      if (body.action === 'cancel') {
        if (rec.delivered_at) {
          return fail(409, '기념품을 이미 전달한 청소년은 선정을 취소할 수 없어요.')
        }
        // 확인과 삭제 사이에 전달 완료가 눌려도 지워지지 않도록 조건을 함께 건다
        const { data: del, error } = await supabase
          .from('gift_recipients')
          .delete()
          .eq('id', id)
          .is('delivered_at', null)
          .select('id')
        if (error) throw new Error(error.message)
        if (!del?.length) return fail(409, '기념품을 이미 전달한 청소년은 선정을 취소할 수 없어요.')
        return NextResponse.json({ ok: true })
      }

      if (typeof body.delivered !== 'boolean') return fail(400, '잘못된 요청입니다.')
      const patch = body.delivered
        ? { delivered_at: new Date().toISOString(), delivered_by: await adminName(supabase, session.id) }
        : { delivered_at: null, delivered_by: null }
      const { data, error } = await supabase
        .from('gift_recipients')
        .update(patch)
        .eq('id', id)
        .select('id, delivered_at, delivered_by')
        .single()
      if (error) throw new Error(error.message)
      return NextResponse.json({ ok: true, recipient: data })
    }

    return fail(400, '알 수 없는 요청입니다.')
  } catch (e: any) {
    console.error('[admin/gifts] 저장 실패:', e?.message)
    return fail(500, '저장하지 못했습니다. 잠시 후 다시 시도해주세요.')
  }
}
