/**
 * 참가자 조회 / 정보 수정 / 일괄 삭제.
 *
 * 조회는 관리자(센터관리자는 본인 기관 참가자만), 수정·삭제는 슈퍼관리자 전용.
 * 삭제는 reviews / push_subscriptions / stamp_records / applications / profiles 를
 * 함께 지워야 하므로 전부 서버에서 service_role 로 처리한다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readAdminSession, readSuperAdminSession } from '@/lib/adminSession'
import {
  badRequest,
  forbidden as centerForbidden,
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

/** profiles 와 participant_id 로 연결된 자식 테이블 — 자식 → 부모 순으로 지운다. */
const CHILD_TABLES = ['stamp_records', 'reviews', 'applications', 'push_subscriptions'] as const

/** .in() 필터 길이 한계를 피하기 위한 청크 크기. */
const CHUNK_SIZE = 100

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function forbidden() {
  return NextResponse.json(
    { error: '슈퍼관리자 권한이 필요합니다. 다시 로그인해주세요.' },
    { status: 401 },
  )
}

function serverConfigError(e: any) {
  console.error('[admin/participants] 서버 설정 오류:', e?.message)
  return NextResponse.json({ error: '서버 설정 오류입니다.' }, { status: 500 })
}

type ProfileRow = { id: string; name: string; phone: string; birthdate: string; created_at: string }

/** 이름·전화번호 검색. 숫자만 입력하면 전화번호, 숫자 3자리 이상이 섞이면 둘 다 찾는다. */
function matchesSearch(p: ProfileRow, term: string): boolean {
  if (!term) return true
  const raw = term.replace(/\D/g, '')
  const numericOnly = raw.length > 0 && raw.length === term.replace(/[\s-]/g, '').length
  const nameHit = (p.name ?? '').toLowerCase().includes(term.toLowerCase())
  const phoneHit = raw.length > 0 && (p.phone ?? '').includes(raw)
  if (numericOnly) return phoneHit
  return raw.length >= 3 ? nameHit || phoneHit : nameHit
}

/**
 * GET ?idsOnly=1                               → { ids } 전체 참가자 id (전체 삭제용, 슈퍼 전용)
 * GET ?phone=01012345678                       → { participant } 전화번호가 정확히 같은 1명 (스탬프 발급용)
 * GET ?centerId=&programId=&search=&page=&size= → { participants, total } 목록 + 스탬프 수
 *     size 가 없으면 전체를 돌려준다. programId 는 그 차수의 스탬프 보유자 + 승인된 신청자.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams
  if (params.get('idsOnly')) return listAllIds(req)

  const session = readAdminSession(req)
  if (!session) return unauthorized()

  try {
    const supabase = getSupabaseAdmin()

    const phone = params.get('phone')
    if (phone !== null) {
      const digits = phone.replace(/\D/g, '')
      if (digits.length < 10) return NextResponse.json({ participant: null })
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, phone, birthdate')
        .eq('phone', digits)
        .maybeSingle()
      if (error) throw error
      return NextResponse.json({ participant: data ?? null })
    }

    const scope = resolveCenterScope(session, params.get('centerId'))
    if (!scope.ok) return centerForbidden('기관 정보가 올바르지 않습니다.')
    const { centerId } = scope
    const programId = params.get('programId') || null
    const search = (params.get('search') ?? '').trim()
    const size = Number(params.get('size') ?? 0)
    const page = Number(params.get('page') ?? 0)
    if (!Number.isInteger(size) || size < 0 || !Number.isInteger(page) || page < 0) {
      return badRequest('페이지 값이 올바르지 않습니다.')
    }

    const columns = 'id, name, phone, birthdate, created_at'
    let rows: ProfileRow[]
    if (centerId === null) {
      rows = await selectAll<ProfileRow>((from, to) =>
        supabase.from('profiles').select(columns).order('id').range(from, to),
      )
    } else {
      let ids = await stampedParticipantIds(supabase, centerId, programId)
      if (programId) {
        const apps = await selectAll((from, to) =>
          supabase
            .from('applications')
            .select('participant_id')
            .eq('center_id', centerId)
            .eq('program_id', programId)
            .eq('status', 'approved')
            .order('id')
            .range(from, to),
        )
        ids = Array.from(new Set([...ids, ...uniqueIds(apps)]))
      }
      rows = await selectIn<ProfileRow>(ids, (batch, from, to) =>
        supabase.from('profiles').select(columns).in('id', batch).order('id').range(from, to),
      )
    }

    rows = rows
      .filter(p => matchesSearch(p, search))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    const total = rows.length
    if (size > 0) rows = rows.slice(page * size, (page + 1) * size)

    const countById = new Map<string, number>()
    for (const s of await stampsOf(supabase, rows.map(p => p.id))) {
      countById.set(s.participant_id, (countById.get(s.participant_id) ?? 0) + 1)
    }
    return NextResponse.json({
      participants: rows.map(p => ({ ...p, stampCount: countById.get(p.id) ?? 0 })),
      total,
    })
  } catch (e) {
    return serverError('admin/participants', e, '참가자 목록을 불러오지 못했습니다.')
  }
}

/** PATCH — body: { id, name, phone, birthdate } 슈퍼관리자 전용. 스탬프 기록의 이름·전화번호도 맞춘다. */
export async function PATCH(req: NextRequest) {
  if (!readSuperAdminSession(req)) return forbidden()

  const body = await req.json().catch(() => null)
  const id = typeof body?.id === 'string' ? body.id : ''
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  const phone = String(body?.phone ?? '').replace(/\D/g, '')
  const birthdate = String(body?.birthdate ?? '').replace(/\D/g, '')
  if (!id || !name || phone.length < 10 || birthdate.length !== 8) {
    return badRequest('이름, 전화번호, 생년월일 8자리를 확인해주세요.')
  }

  try {
    const supabase = getSupabaseAdmin()
    const { data: dup, error: dupErr } = await supabase
      .from('profiles')
      .select('id')
      .eq('phone', phone)
      .neq('id', id)
      .maybeSingle()
    if (dupErr) throw dupErr
    if (dup) return NextResponse.json({ error: '이미 사용 중인 전화번호입니다' }, { status: 409 })

    const { error } = await supabase.from('profiles').update({ name, phone, birthdate }).eq('id', id)
    if (error) throw error

    const { error: stampErr } = await supabase
      .from('stamp_records')
      .update({ participant_name: name, participant_phone: phone })
      .eq('participant_id', id)
    if (stampErr) console.warn('[admin/participants] 스탬프 기록 이름 반영 실패:', stampErr.message)

    return NextResponse.json({ ok: true })
  } catch (e) {
    return serverError('admin/participants', e, '저장에 실패했습니다')
  }
}

async function listAllIds(req: NextRequest) {
  if (!readSuperAdminSession(req)) return forbidden()

  let supabase
  try {
    supabase = getSupabaseAdmin()
  } catch (e) {
    return serverConfigError(e)
  }

  try {
    const rows = await selectAll<{ id: string }>((from, to) =>
      supabase.from('profiles').select('id').order('id').range(from, to),
    )
    return NextResponse.json({ ids: rows.map(r => r.id) })
  } catch (e) {
    return serverError('admin/participants', e, '참가자 목록 조회 실패')
  }
}

/** DELETE /api/admin/participants — body: { ids: string[] } */
export async function DELETE(req: NextRequest) {
  if (!readSuperAdminSession(req)) return forbidden()

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '잘못된 JSON 요청입니다.' }, { status: 400 })
  }

  const ids = Array.isArray(body.ids)
    ? body.ids.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : []

  if (ids.length === 0) {
    return NextResponse.json({ error: '삭제할 참가자 id가 필요합니다.' }, { status: 400 })
  }

  let supabase
  try {
    supabase = getSupabaseAdmin()
  } catch (e) {
    return serverConfigError(e)
  }

  const batches = chunk(ids, CHUNK_SIZE)

  for (const table of CHILD_TABLES) {
    for (const batch of batches) {
      const { error } = await supabase.from(table).delete().in('participant_id', batch)
      if (error) {
        console.error(`[admin/participants] ${table} 삭제 실패:`, error.message)
        return NextResponse.json(
          { error: `${table} 삭제 실패: ${error.message}` },
          { status: 500 },
        )
      }
    }
  }

  for (const batch of batches) {
    const { error } = await supabase.from('profiles').delete().in('id', batch)
    if (error) {
      console.error('[admin/participants] profiles 삭제 실패:', error.message)
      return NextResponse.json({ error: `profiles 삭제 실패: ${error.message}` }, { status: 500 })
    }
  }

  return NextResponse.json({ ok: true, deleted: ids.length })
}
