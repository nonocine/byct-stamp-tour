/**
 * 관리자 대시보드 조회.
 * 센터관리자는 본인 기관에서 스탬프를 받은 참가자만 집계·조회된다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readAdminSession } from '@/lib/adminSession'
import { ORGANIZATIONS, TOTAL_CENTERS } from '@/lib/data'
import {
  badRequest,
  centersByParticipant,
  forbidden,
  resolveCenterScope,
  selectAll,
  selectIn,
  serverError,
  stampedParticipantIds,
  stampsOf,
  unauthorized,
  uniqueIds,
} from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type StampRow = {
  participant_id: string
  participant_name: string | null
  participant_phone: string | null
  center_id: number
  stamped_at: string
}

/**
 * GET ?view=stats                 → { stats }
 * GET ?view=ranking               → { ranking } 전화번호는 뒤 4자리만
 * GET ?view=center&centerId=N     → { participants } 기관별 스탬프 받은 참가자
 */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const params = req.nextUrl.searchParams
  const view = params.get('view')
  const scope = resolveCenterScope(session, view === 'center' ? params.get('centerId') : null)
  if (!scope.ok) return forbidden('기관 정보가 올바르지 않습니다.')
  const { centerId } = scope

  try {
    const supabase = getSupabaseAdmin()

    if (view === 'stats') {
      if (centerId === null) {
        const [profilesRes, stamps] = await Promise.all([
          supabase.from('profiles').select('id', { count: 'exact', head: true }),
          selectAll<StampRow>((from, to) =>
            supabase.from('stamp_records').select('center_id, participant_id').order('id').range(from, to),
          ),
        ])
        if (profilesRes.error) throw profilesRes.error

        const orgs = Array.from(centersByParticipant(stamps).values())
        const countMap: Record<number, number> = {}
        stamps.forEach(s => { countMap[s.center_id] = (countMap[s.center_id] ?? 0) + 1 })

        return NextResponse.json({
          stats: {
            totalProfiles: profilesRes.count ?? 0,
            participants: orgs.length,
            totalStamps: stamps.length,
            completions: orgs.filter(s => s.size >= TOTAL_CENTERS).length,
            centerBreakdown: ORGANIZATIONS.map(org => ({
              center_id: org.id,
              center_name: org.name,
              count: countMap[org.id] ?? 0,
            })).sort((a, b) => b.count - a.count),
          },
        })
      }

      const ours = await selectAll<StampRow>((from, to) =>
        supabase.from('stamp_records').select('participant_id').eq('center_id', centerId).order('id').range(from, to),
      )
      const ids = uniqueIds(ours)
      const orgs = Array.from(centersByParticipant(await stampsOf(supabase, ids)).values())
      const myOrg = ORGANIZATIONS.find(o => o.id === centerId)

      return NextResponse.json({
        stats: {
          totalProfiles: ids.length,
          participants: ids.length,
          totalStamps: ours.length,
          completions: orgs.filter(s => s.size >= TOTAL_CENTERS).length,
          centerBreakdown: myOrg
            ? [{ center_id: myOrg.id, center_name: myOrg.name, count: ours.length }]
            : [],
        },
      })
    }

    if (view === 'ranking') {
      const columns = 'participant_id, participant_name, participant_phone, center_id'
      const stamps =
        centerId === null
          ? await selectAll<StampRow>((from, to) =>
              supabase.from('stamp_records').select(columns).order('id').range(from, to),
            )
          : await selectIn<StampRow>(await stampedParticipantIds(supabase, centerId), (batch, from, to) =>
              supabase.from('stamp_records').select(columns).in('participant_id', batch).order('id').range(from, to),
            )

      const orgs = centersByParticipant(stamps)
      const first = new Map<string, StampRow>()
      stamps.forEach(s => {
        if (s.participant_id && !first.has(s.participant_id)) first.set(s.participant_id, s)
      })
      const rows = Array.from(first, ([id, s]) => ({
        id,
        name: s.participant_name || '익명',
        phoneSuffix: (s.participant_phone || '').slice(-4),
        count: orgs.get(id)?.size ?? 0,
      })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'))

      // 2개 이상 기관 참여자는 전원 표시, 그보다 적으면 상위 10명까지 채움
      const multi = rows.filter(r => r.count >= 2)
      return NextResponse.json({ ranking: multi.length >= 10 ? multi : rows.slice(0, 10) })
    }

    if (view === 'center') {
      if (centerId === null) return badRequest('기관 정보가 필요합니다.')

      const records = await selectAll<StampRow>((from, to) =>
        supabase
          .from('stamp_records')
          .select('participant_id, stamped_at')
          .eq('center_id', centerId)
          .order('stamped_at', { ascending: false })
          .order('id')
          .range(from, to),
      )
      const ids = uniqueIds(records)
      const [profiles, stamps] = await Promise.all([
        selectIn<{ id: string; name: string; phone: string }>(ids, (batch, from, to) =>
          supabase.from('profiles').select('id, name, phone').in('id', batch).order('id').range(from, to),
        ),
        stampsOf(supabase, ids),
      ])
      const profileById = new Map(profiles.map(p => [p.id, p]))
      const orgs = centersByParticipant(stamps)

      // 참가자별 1건으로 정리 (해당 기관 획득일 기준)
      const stampedAt = new Map<string, string>()
      records.forEach(r => {
        if (r.participant_id && !stampedAt.has(r.participant_id)) stampedAt.set(r.participant_id, r.stamped_at)
      })
      return NextResponse.json({
        participants: ids.map(id => ({
          id,
          name: profileById.get(id)?.name ?? '',
          phone: profileById.get(id)?.phone ?? '',
          totalStamps: orgs.get(id)?.size ?? 0,
          stampedAt: stampedAt.get(id) ?? '',
        })),
      })
    }

    return badRequest('view 값이 올바르지 않습니다.')
  } catch (e) {
    return serverError('admin/dashboard', e, '현황을 불러오지 못했습니다.')
  }
}
