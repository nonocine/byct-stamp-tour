/**
 * 참가자 엑셀 다운로드용 원본 자료. 엑셀 파일은 브라우저(lib/exportParticipants.ts)가 만든다.
 * 센터관리자는 본인 기관에서 스탬프를 받은 참가자만 받는다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readAdminSession } from '@/lib/adminSession'
import {
  forbidden,
  resolveCenterScope,
  selectAll,
  selectIn,
  serverError,
  stampedParticipantIds,
  stampsOf,
  unauthorized,
} from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PROFILE_COLUMNS = 'id, name, phone, birthdate, created_at'
const STAMP_COLUMNS =
  'participant_id, participant_name, participant_phone, center_id, center_name, program_title, program_id, approved_by, stamped_at'

/** GET ?centerId=&programId= → { profiles, stamps, applications, allStamps } */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const params = req.nextUrl.searchParams
  const scope = resolveCenterScope(session, params.get('centerId'))
  if (!scope.ok) return forbidden('기관 정보가 올바르지 않습니다.')
  const { centerId } = scope
  const programId = params.get('programId') || null

  try {
    const supabase = getSupabaseAdmin()

    const profiles =
      centerId === null
        ? await selectAll((from, to) =>
            supabase.from('profiles').select(PROFILE_COLUMNS).order('created_at', { ascending: false }).order('id').range(from, to),
          )
        : (
            await selectIn(await stampedParticipantIds(supabase, centerId, programId), (batch, from, to) =>
              supabase.from('profiles').select(PROFILE_COLUMNS).in('id', batch).order('id').range(from, to),
            )
          ).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))

    const [stamps, applications, allStamps] = await Promise.all([
      selectAll((from, to) => {
        let q = supabase.from('stamp_records').select(STAMP_COLUMNS)
        if (centerId !== null) q = q.eq('center_id', centerId)
        if (programId) q = q.eq('program_id', programId)
        return q.order('stamped_at', { ascending: false }).order('id').range(from, to)
      }),
      selectAll((from, to) => {
        let q = supabase.from('applications').select('participant_id, center_id, program_title')
        if (centerId !== null) q = q.eq('center_id', centerId)
        return q.order('id').range(from, to)
      }),
      stampsOf(supabase, profiles.map(p => p.id)),
    ])

    return NextResponse.json({ profiles, stamps, applications, allStamps })
  } catch (e) {
    return serverError('admin/participants/export', e, '참가자 자료를 불러오지 못했습니다.')
  }
}
