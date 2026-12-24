/**
 * 참가자 본인 신청 — 조회 / 신청 완료 등록.
 *
 * participant_id·이름·전화번호는 요청 본문에서 받지 않고 세션과 profiles 에서 가져온다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readParticipantSession } from '@/lib/participantSession'
import { ORGANIZATIONS } from '@/lib/data'
import { badRequest, serverError, unauthorized } from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** GET /api/me/applications → { applications } */
export async function GET(req: NextRequest) {
  const session = readParticipantSession(req)
  if (!session) return unauthorized('로그인이 필요합니다.')

  try {
    const { data, error } = await getSupabaseAdmin()
      .from('applications')
      .select('center_id, status, program_id')
      .eq('participant_id', session.participantId)
    if (error) throw error
    return NextResponse.json({ applications: data ?? [] })
  } catch (e) {
    return serverError('me/applications', e, '신청 내역을 불러오지 못했습니다.')
  }
}

/**
 * POST /api/me/applications — body: { program_id }
 * 기관당 1건. 이미 신청했으면(거절 제외) 상태를 되돌리지 않고 409 로 알린다.
 */
export async function POST(req: NextRequest) {
  const session = readParticipantSession(req)
  if (!session) return unauthorized('로그인이 필요합니다.')

  const body = await req.json().catch(() => null)
  const programId = typeof body?.program_id === 'string' ? body.program_id : ''
  if (!programId) return badRequest('프로그램 정보가 필요합니다.')

  try {
    const supabase = getSupabaseAdmin()

    const [profileRes, programRes] = await Promise.all([
      supabase.from('profiles').select('id, name, phone').eq('id', session.participantId).maybeSingle(),
      supabase.from('programs').select('id, title, organization_id').eq('id', programId).maybeSingle(),
    ])
    if (profileRes.error) throw profileRes.error
    if (programRes.error) throw programRes.error

    const profile = profileRes.data
    if (!profile) return unauthorized('참가자 정보를 찾을 수 없습니다. 다시 로그인 해주세요.')

    const program = programRes.data
    const org = ORGANIZATIONS.find(o => o.id === program?.organization_id)
    if (!program || !org) return badRequest('프로그램을 찾을 수 없습니다. 새로고침 후 다시 시도해주세요.')

    const { data: existing, error: exErr } = await supabase
      .from('applications')
      .select('status, program_id')
      .eq('participant_id', profile.id)
      .eq('center_id', org.id)
      .maybeSingle()
    if (exErr) throw exErr
    if (existing && existing.status !== 'rejected') {
      return NextResponse.json(
        { error: '이미 이 기관에 신청한 내역이 있습니다.', application: { center_id: org.id, ...existing } },
        { status: 409 },
      )
    }

    const { error } = await supabase.from('applications').upsert(
      {
        participant_id: profile.id,
        participant_name: profile.name,
        participant_phone: profile.phone,
        center_id: org.id,
        center_name: org.name,
        program_id: program.id,
        program_title: program.title,
        status: 'pending',
      },
      { onConflict: 'participant_id,center_id' },
    )
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (e) {
    return serverError('me/applications', e, '신청 완료 등록에 실패했습니다. 다시 시도해주세요.')
  }
}
