/** 관리자용 신청 조회·상태 변경. 센터관리자는 본인 기관 신청만 다룰 수 있다. */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession } from '@/lib/adminSession'
import {
  badRequest,
  forbidden,
  resolveCenterScope,
  selectAll,
  serverError,
  stampsOf,
  unauthorized,
  uniqueIds,
} from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STATUSES = ['pending', 'approved', 'rejected', 'waiting']
const LIST_COLUMNS =
  'id, participant_id, participant_name, participant_phone, center_id, center_name, status, applied_at, program_id, program_title'

/**
 * GET ?view=count                      → { count } 대기중 신청 수
 * GET ?view=one&participantId=&centerId= → { application } 해당 참가자의 기관 신청 1건
 * GET ?status=&centerId=               → { applications, stamped } 목록 + 스탬프 발급 여부
 */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const params = req.nextUrl.searchParams
  const scope = resolveCenterScope(session, params.get('centerId'))
  if (!scope.ok) return forbidden('기관 정보가 올바르지 않습니다.')
  const { centerId } = scope
  const view = params.get('view')

  try {
    const supabase = getSupabaseAdmin()

    if (view === 'count') {
      let q = supabase
        .from('applications')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
      if (centerId !== null) q = q.eq('center_id', centerId)
      const { count, error } = await q
      if (error) throw error
      return NextResponse.json({ count: count ?? 0 })
    }

    if (view === 'one') {
      const participantId = params.get('participantId')
      if (!participantId || centerId === null) return badRequest('참가자와 기관 정보가 필요합니다.')
      const { data, error } = await supabase
        .from('applications')
        .select('program_id, program_title, status')
        .eq('participant_id', participantId)
        .eq('center_id', centerId)
        .maybeSingle()
      if (error) throw error
      return NextResponse.json({ application: data ?? null })
    }

    const status = params.get('status') ?? 'all'
    if (status !== 'all' && !STATUSES.includes(status)) return badRequest('상태 값이 올바르지 않습니다.')

    const applications = await selectAll((from, to) => {
      let q = supabase.from('applications').select(LIST_COLUMNS)
      if (status !== 'all') q = q.eq('status', status)
      if (centerId !== null) q = q.eq('center_id', centerId)
      return q.order('applied_at', { ascending: true }).order('id').range(from, to)
    })

    const wanted = new Set(applications.map(a => `${a.participant_id}-${a.center_id}`))
    const stamps = await stampsOf(supabase, uniqueIds(applications))
    const stamped = stamps.filter(s => wanted.has(`${s.participant_id}-${s.center_id}`))

    return NextResponse.json({ applications, stamped })
  } catch (e) {
    return serverError('admin/applications', e, '신청 목록을 불러오지 못했습니다.')
  }
}

/** PATCH — body: { id, status: 'approved' | 'rejected' | 'waiting' } */
export async function PATCH(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const body = await req.json().catch(() => null)
  const id = typeof body?.id === 'string' ? body.id : ''
  const status = body?.status
  if (!id || !['approved', 'rejected', 'waiting'].includes(status)) {
    return badRequest('신청 id 와 상태 값이 필요합니다.')
  }

  try {
    const supabase = getSupabaseAdmin()
    const { data: app, error: findErr } = await supabase
      .from('applications')
      .select('id, center_id')
      .eq('id', id)
      .maybeSingle()
    if (findErr) throw findErr
    if (!app) return NextResponse.json({ error: '신청 내역을 찾을 수 없습니다.' }, { status: 404 })
    if (!canAccessCenter(session, app.center_id)) return forbidden()

    const { error } = await supabase.from('applications').update({ status }).eq('id', id)
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (e) {
    return serverError('admin/applications', e, '처리에 실패했습니다. 다시 시도해주세요.')
  }
}
