/**
 * 관리자용 스탬프 조회·발급·취소.
 * 센터관리자는 본인 기관 스탬프만 발급·취소할 수 있다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession } from '@/lib/adminSession'
import { ORGANIZATIONS } from '@/lib/data'
import {
  badRequest,
  forbidden,
  resolveCenterScope,
  serverError,
  unauthorized,
} from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const COLUMNS = 'id, center_id, center_name, approved_by, stamped_at, program_title'

/**
 * GET ?participantId=&centerId=  → { stamps } 해당 기관 스탬프 (없으면 빈 배열)
 * GET ?participantId=&all=1      → { stamps } 참가자의 전체 스탬프.
 *     센터관리자는 본인 기관 스탬프를 받은 참가자만 볼 수 있다.
 */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const params = req.nextUrl.searchParams
  const participantId = params.get('participantId')
  if (!participantId) return badRequest('참가자 정보가 필요합니다.')
  const all = params.get('all') === '1'

  const scope = resolveCenterScope(session, params.get('centerId'))
  if (!scope.ok) return forbidden('기관 정보가 올바르지 않습니다.')
  if (!all && scope.centerId === null) return badRequest('기관 정보가 필요합니다.')

  try {
    const supabase = getSupabaseAdmin()

    if (all && session.role === 'center') {
      // 목록에 보이는 참가자(본인 기관 스탬프 보유 또는 신청)인지 확인
      const [stampRes, appRes] = await Promise.all(
        ['stamp_records', 'applications'].map(table =>
          supabase
            .from(table)
            .select('id', { count: 'exact', head: true })
            .eq('participant_id', participantId)
            .eq('center_id', session.center_id),
        ),
      )
      if (stampRes.error) throw stampRes.error
      if (appRes.error) throw appRes.error
      if (!stampRes.count && !appRes.count) return forbidden()
    }

    let q = supabase.from('stamp_records').select(COLUMNS).eq('participant_id', participantId)
    if (!all) q = q.eq('center_id', scope.centerId)
    const { data, error } = await q.order('stamped_at', { ascending: false })
    if (error) throw error
    return NextResponse.json({ stamps: data ?? [] })
  } catch (e) {
    return serverError('admin/stamps', e, '스탬프를 불러오지 못했습니다.')
  }
}

/**
 * POST — 스탬프 발급
 * body: { participantId, centerId, program_id, program_title, applicationId? }
 *
 * applicationId 가 있으면(신청 탭) 이미 발급된 스탬프는 그대로 두고 신청을 승인 상태로 맞춘다.
 * 없으면(스탬프 발급 탭) 중복 발급을 409 로 막는다.
 */
export async function POST(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const body = await req.json().catch(() => null)
  const participantId = typeof body?.participantId === 'string' ? body.participantId : ''
  const programId = typeof body?.program_id === 'string' ? body.program_id : ''
  const programTitle = typeof body?.program_title === 'string' ? body.program_title.trim() : ''
  const applicationId = typeof body?.applicationId === 'string' ? body.applicationId : null
  const org = ORGANIZATIONS.find(o => o.id === Number(body?.centerId))

  if (!participantId || !org) return badRequest('참가자와 기관 정보가 필요합니다.')
  if (!programId || !programTitle) {
    return badRequest('참여 프로그램(회차)이 지정되지 않아 스탬프를 발급할 수 없습니다.')
  }
  if (!canAccessCenter(session, org.id)) return forbidden()

  try {
    const supabase = getSupabaseAdmin()

    const [adminRes, profileRes, existingRes] = await Promise.all([
      supabase.from('admins').select('name').eq('id', session.id).maybeSingle(),
      supabase.from('profiles').select('id, name, phone').eq('id', participantId).maybeSingle(),
      supabase
        .from('stamp_records')
        .select('id, stamped_at')
        .eq('participant_id', participantId)
        .eq('center_id', org.id)
        .limit(1),
    ])
    if (adminRes.error) throw adminRes.error
    if (profileRes.error) throw profileRes.error
    if (existingRes.error) throw existingRes.error

    if (!adminRes.data) return unauthorized()
    if (!profileRes.data) return badRequest('참가자 정보를 찾을 수 없습니다.')

    let stamp = existingRes.data?.[0] ?? null
    if (stamp && !applicationId) {
      return NextResponse.json({ error: '이미 이 기관의 스탬프가 발급되었습니다.' }, { status: 409 })
    }

    if (!stamp) {
      const { data, error } = await supabase
        .from('stamp_records')
        .insert({
          participant_id: profileRes.data.id,
          participant_name: profileRes.data.name,
          participant_phone: profileRes.data.phone,
          center_id: org.id,
          center_name: org.name,
          program_id: programId,
          program_title: programTitle,
          approved_by: adminRes.data.name,
        })
        .select('id, stamped_at')
        .single()
      if (error) throw error
      stamp = data
    }

    if (applicationId) {
      const { error } = await supabase
        .from('applications')
        .update({ status: 'approved' })
        .eq('id', applicationId)
        .eq('participant_id', participantId)
        .eq('center_id', org.id)
      if (error) throw error
    }

    return NextResponse.json({ stamp })
  } catch (e) {
    return serverError('admin/stamps', e, '스탬프 발급에 실패했습니다. 다시 시도해주세요.')
  }
}

/**
 * DELETE ?participantId=&centerId=&application=approve|delete — 스탬프 취소
 *   approve: 신청을 승인 상태로 되돌린다 (신청 탭, 재발급 가능)
 *   delete : 신청 기록도 지운다 (재신청 가능)
 */
export async function DELETE(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const params = req.nextUrl.searchParams
  const participantId = params.get('participantId')
  const centerId = Number(params.get('centerId') || NaN)
  const application = params.get('application')
  if (!participantId || !Number.isInteger(centerId)) return badRequest('참가자와 기관 정보가 필요합니다.')
  if (application !== 'approve' && application !== 'delete') return badRequest('신청 처리 방법이 필요합니다.')
  if (!canAccessCenter(session, centerId)) return forbidden()

  try {
    const supabase = getSupabaseAdmin()
    const { error } = await supabase
      .from('stamp_records')
      .delete()
      .eq('participant_id', participantId)
      .eq('center_id', centerId)
    if (error) throw error

    const apps = supabase.from('applications')
    const { error: appErr } = await (application === 'delete'
      ? apps.delete()
      : apps.update({ status: 'approved' })
    )
      .eq('participant_id', participantId)
      .eq('center_id', centerId)
    // 스탬프는 이미 취소됐으므로 실패로 돌려주지 않는다
    if (appErr) console.warn('[admin/stamps] 신청 처리 실패:', appErr.message)

    return NextResponse.json({ ok: true })
  } catch (e) {
    return serverError('admin/stamps', e, '스탬프 취소에 실패했습니다. 다시 시도해주세요.')
  }
}
