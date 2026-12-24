/**
 * 참가자 기록(profiles / applications / stamp_records) 서버 조회 공통 헬퍼.
 *
 * 세 테이블은 이름·전화번호·생년월일을 담고 있어 브라우저(anon)에서 읽을 수 없다.
 * 관리자·참가자 세션을 검증한 API 라우트가 service_role 로만 접근한다.
 *
 * ⚠️ 서버 전용 모듈.
 */
import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AdminSession } from '@/lib/adminSession'

/** PostgREST 1회 최대 행 수. */
const PAGE = 1000
/** .in() 필터 길이 한계를 피하기 위한 청크 크기. */
const CHUNK = 100

type Result = PromiseLike<{ data: any[] | null; error: { message: string } | null }>

/** 1000행 제한 없이 전부 읽는다. 순서가 고정되도록 build 안에서 정렬을 지정할 것. */
export async function selectAll<T = any>(build: (from: number, to: number) => Result): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) return out
  }
}

/** id 목록을 나눠서 조회한 뒤 합친다. */
export async function selectIn<T = any>(
  ids: string[],
  build: (batch: string[], from: number, to: number) => Result,
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = ids.slice(i, i + CHUNK)
    out.push(...(await selectAll<T>((from, to) => build(batch, from, to))))
  }
  return out
}

export function uniqueIds(rows: { participant_id: string | null }[]): string[] {
  return Array.from(new Set(rows.map(r => r.participant_id).filter((v): v is string => !!v)))
}

/** 해당 기관에서 스탬프를 받은 참가자 id 목록. */
export async function stampedParticipantIds(
  supabase: SupabaseClient,
  centerId: number,
  programId?: string | null,
): Promise<string[]> {
  const rows = await selectAll<{ participant_id: string }>((from, to) => {
    let q = supabase.from('stamp_records').select('participant_id').eq('center_id', centerId)
    if (programId) q = q.eq('program_id', programId)
    return q.order('id').range(from, to)
  })
  return uniqueIds(rows)
}

/** 참가자들의 스탬프 (기관 구분 없이) — 완주·개수 계산용. */
export function stampsOf(supabase: SupabaseClient, ids: string[]) {
  return selectIn<{ participant_id: string; center_id: number }>(ids, (batch, from, to) =>
    supabase
      .from('stamp_records')
      .select('participant_id, center_id')
      .in('participant_id', batch)
      .order('id')
      .range(from, to),
  )
}

/** participant_id → 스탬프를 받은 기관 집합. */
export function centersByParticipant(rows: { participant_id: string; center_id: number }[]) {
  const map = new Map<string, Set<number>>()
  for (const r of rows) {
    if (!r.participant_id) continue
    const set = map.get(r.participant_id) ?? new Set<number>()
    set.add(r.center_id)
    map.set(r.participant_id, set)
  }
  return map
}

export type CenterScope = { ok: true; centerId: number | null } | { ok: false }

/**
 * 조회할 기관을 정한다. 센터관리자는 요청 값과 상관없이 항상 본인 기관으로 강제한다.
 * centerId === null 은 슈퍼관리자의 "전체" 를 뜻한다.
 */
export function resolveCenterScope(session: AdminSession, param: string | null): CenterScope {
  if (session.role === 'center') {
    return session.center_id ? { ok: true, centerId: session.center_id } : { ok: false }
  }
  if (param === null || param === '') return { ok: true, centerId: null }
  const centerId = Number(param)
  return Number.isInteger(centerId) ? { ok: true, centerId } : { ok: false }
}

export function unauthorized(message = '권한이 없습니다. 다시 로그인해주세요.') {
  return NextResponse.json({ error: message }, { status: 401 })
}

export function forbidden(message = '본인 기관의 자료만 다룰 수 있습니다.') {
  return NextResponse.json({ error: message }, { status: 403 })
}

export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

export function serverError(tag: string, e: any, message: string) {
  console.error(`[${tag}]`, e?.message ?? e)
  return NextResponse.json({ error: message }, { status: 500 })
}
