/**
 * 기념품 대상자 — 서버 전용 조회 (service_role). API 라우트에서만 import.
 * 인가(본인/기관 확인)는 호출하는 라우트가 먼저 끝낸 뒤 부른다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { ORGANIZATIONS, getOrgById } from '@/lib/data'
import { normalizePhone } from '@/lib/smsText'
import {
  displayDeadline,
  isDeadlinePassed,
  type GiftCandidate,
  type GiftCenterData,
  type GiftEssay,
  type GiftOverviewRow,
  type GiftRecipientRow,
  type GiftSummary,
  type MyGiftStatus,
} from '@/lib/gift'

const PAGE = 1000

async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }
  return out
}

async function inChunks<T>(ids: string[], run: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await run(ids.slice(i, i + 200))
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
  }
  return out
}

export function centerName(centerId: number): string {
  return getOrgById(centerId)?.name ?? `기관 ${centerId}`
}

export interface GiftDeadlines {
  /** 화면에 안내하는 마감일 */
  deadline: string
  /** 실제 접수 마감일 */
  accept_until: string
  closed: boolean
}

export async function loadDeadlines(supabase: SupabaseClient): Promise<GiftDeadlines> {
  const { data, error } = await supabase.from('gift_config').select('essay_deadline, notice_deadline').eq('id', 1).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data?.essay_deadline) throw new Error('gift_config(id=1) 이 없습니다.')
  const acceptUntil = String(data.essay_deadline).slice(0, 10)
  const notice = data.notice_deadline ? String(data.notice_deadline).slice(0, 10) : null
  return { deadline: displayDeadline(notice, acceptUntil), accept_until: acceptUntil, closed: isDeadlinePassed(acceptUntil) }
}

export async function adminName(supabase: SupabaseClient, id: string, fallback = '관리자'): Promise<string> {
  const { data } = await supabase.from('admins').select('name').eq('id', id).maybeSingle()
  return (data?.name as string | undefined) ?? fallback
}

const ESSAY_COLUMNS = 'participant_id, center_name, essay_text, q_activity, q_memory, q_feeling, q_message, photo_url, updated_at'
type EssayDb = GiftEssay & { participant_id: string }

async function loadEssays(supabase: SupabaseClient, ids: string[]): Promise<Map<string, GiftEssay>> {
  const rows = await inChunks<EssayDb>(ids, c => supabase.from('essays').select(ESSAY_COLUMNS).in('participant_id', c))
  return new Map(rows.map(({ participant_id, ...e }) => [participant_id, e]))
}

async function loadProfiles(supabase: SupabaseClient, ids: string[]) {
  const rows = await inChunks<{ id: string; name: string; phone: string }>(ids, c =>
    supabase.from('profiles').select('id, name, phone').in('id', c),
  )
  return new Map(rows.map(p => [p.id, p]))
}

/** 참가자 본인의 기념품 대상 상태 */
export async function loadMyGiftStatus(supabase: SupabaseClient, participantId: string): Promise<MyGiftStatus> {
  const [{ deadline, closed }, recRes, essayRes] = await Promise.all([
    loadDeadlines(supabase),
    supabase.from('gift_recipients').select('center_id').eq('participant_id', participantId).maybeSingle(),
    supabase.from('essays').select('essay_text').eq('participant_id', participantId).maybeSingle(),
  ])
  if (recRes.error) throw new Error(recRes.error.message)
  if (essayRes.error) throw new Error(essayRes.error.message)
  const cid = recRes.data?.center_id ?? null
  return {
    recipient: cid !== null,
    center_id: cid,
    center_name: cid !== null ? centerName(cid) : null,
    deadline,
    closed,
    submitted: !!essayRes.data?.essay_text,
  }
}

type StampRow = { participant_id: string | null; participant_name: string | null; participant_phone: string | null; program_title: string | null; stamped_at: string | null }

/** 한 기관의 기념품 화면 데이터 — 참가 청소년(그 기관 스탬프 보유) + 선정자 + 소감문 */
export async function loadGiftCenter(supabase: SupabaseClient, centerId: number): Promise<GiftCenterData> {
  const [{ deadline, closed }, allocRes, stamps, recipients] = await Promise.all([
    loadDeadlines(supabase),
    supabase.from('gift_allocations').select('quantity').eq('center_id', centerId).maybeSingle(),
    fetchAll<StampRow>((a, b) =>
      supabase
        .from('stamp_records')
        .select('participant_id, participant_name, participant_phone, program_title, stamped_at')
        .eq('center_id', centerId)
        .order('stamped_at', { ascending: true })
        .range(a, b),
    ),
    fetchAll<{
      id: string; participant_id: string; selected_by: string | null; selected_at: string
      delivered_at: string | null; delivered_by: string | null
      receiver_name: string | null; signature_path: string | null; signed_at: string | null
    }>((a, b) =>
      supabase
        .from('gift_recipients')
        .select('id, participant_id, selected_by, selected_at, delivered_at, delivered_by, receiver_name, signature_path, signed_at')
        .eq('center_id', centerId)
        .order('selected_at', { ascending: true })
        .range(a, b),
    ),
  ])
  if (allocRes.error) throw new Error(allocRes.error.message)

  // 참가자별로 묶기 (프로그램(회차)은 중복 제거)
  const byId = new Map<string, { name: string; phone: string; programs: string[] }>()
  for (const s of stamps) {
    if (!s.participant_id) continue
    let p = byId.get(s.participant_id)
    if (!p) {
      p = { name: s.participant_name ?? '', phone: s.participant_phone ?? '', programs: [] }
      byId.set(s.participant_id, p)
    }
    const t = (s.program_title ?? '').trim()
    if (t && !p.programs.includes(t)) p.programs.push(t)
  }

  const ids = [...new Set([...byId.keys(), ...recipients.map(r => r.participant_id)])]
  const [profiles, selectedElsewhere, essays] = await Promise.all([
    loadProfiles(supabase, ids),
    inChunks<{ participant_id: string; center_id: number }>([...byId.keys()], c =>
      supabase.from('gift_recipients').select('participant_id, center_id').in('participant_id', c),
    ),
    loadEssays(supabase, recipients.map(r => r.participant_id)),
  ])
  const selectedCenter = new Map(selectedElsewhere.map(r => [r.participant_id, r.center_id]))

  const person = (id: string) => {
    const pf = profiles.get(id)
    const st = byId.get(id)
    return {
      name: pf?.name ?? st?.name ?? '',
      phone: normalizePhone(pf?.phone ?? st?.phone ?? ''),
      programs: st?.programs ?? [],
    }
  }

  const candidates: GiftCandidate[] = [...byId.keys()]
    .map(id => {
      const sc = selectedCenter.get(id)
      return {
        participant_id: id,
        ...person(id),
        selected: sc === undefined ? null : sc === centerId ? ('this' as const) : ('other' as const),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))

  const recipientRows: GiftRecipientRow[] = recipients.map(({ signature_path, ...r }) => {
    const essay = essays.get(r.participant_id) ?? null
    return {
      ...r,
      has_signature: !!signature_path,
      ...person(r.participant_id),
      essay_submitted: !!essay?.essay_text,
      essay,
    }
  })

  return {
    center_id: centerId,
    center_name: centerName(centerId),
    quantity: allocRes.data?.quantity ?? 0,
    deadline,
    closed,
    candidates,
    recipients: recipientRows,
  }
}

/** 슈퍼관리자 — 기관별 현황 표 (ORGANIZATIONS 순서) */
export async function loadGiftOverview(supabase: SupabaseClient): Promise<GiftDeadlines & { rows: GiftOverviewRow[] }> {
  const [deadlines, allocs, recipients] = await Promise.all([
    loadDeadlines(supabase),
    fetchAll<{ center_id: number; quantity: number }>((a, b) => supabase.from('gift_allocations').select('center_id, quantity').range(a, b)),
    fetchAll<{ center_id: number; participant_id: string; delivered_at: string | null }>((a, b) =>
      supabase.from('gift_recipients').select('center_id, participant_id, delivered_at').range(a, b),
    ),
  ])
  const submittedIds = new Set(
    (await inChunks<{ participant_id: string }>(recipients.map(r => r.participant_id), c =>
      supabase.from('essays').select('participant_id').in('participant_id', c).not('essay_text', 'is', null),
    )).map(e => e.participant_id),
  )
  const qty = new Map(allocs.map(a => [a.center_id, a.quantity]))
  const centerIds = [...new Set([...ORGANIZATIONS.map(o => o.id), ...allocs.map(a => a.center_id)])]

  const rows = centerIds.map(id => {
    const rs = recipients.filter(r => r.center_id === id)
    return {
      center_id: id,
      center_name: centerName(id),
      quantity: qty.get(id) ?? 0,
      selected: rs.length,
      submitted: rs.filter(r => submittedIds.has(r.participant_id)).length,
      delivered: rs.filter(r => r.delivered_at).length,
    }
  })
  return { ...deadlines, rows }
}

/** 대시보드 카드 — 센터관리자는 본인 기관(centerId), 슈퍼관리자는 전체 합계(null) */
export async function loadGiftSummary(supabase: SupabaseClient, centerId: number | null): Promise<GiftSummary> {
  const { deadline, closed, rows } = await loadGiftOverview(supabase)
  const picked = centerId === null ? rows : rows.filter(r => r.center_id === centerId)
  const sum = (k: 'quantity' | 'selected' | 'submitted' | 'delivered') => picked.reduce((n, r) => n + r[k], 0)
  return {
    scope: centerId === null ? 'all' : 'center',
    center_name: centerId === null ? null : centerName(centerId),
    quantity: sum('quantity'),
    selected: sum('selected'),
    submitted: sum('submitted'),
    delivered: sum('delivered'),
    deadline,
    closed,
  }
}

export interface GiftExportRow {
  participant_id: string
  center_name: string
  name: string
  phone: string
  programs: string[]
  selected_at: string
  delivered_at: string | null
  receiver_name: string | null
  signed_at: string | null
  signed: boolean
  essay: GiftEssay | null
}

/** 슈퍼관리자 엑셀 — 전체 선정자 (기관 순서 → 선정일 순) */
export async function loadGiftExport(supabase: SupabaseClient): Promise<GiftExportRow[]> {
  const recipients = await fetchAll<{
    center_id: number; participant_id: string; selected_at: string; delivered_at: string | null
    receiver_name: string | null; signature_path: string | null; signed_at: string | null
  }>((a, b) =>
    supabase
      .from('gift_recipients')
      .select('center_id, participant_id, selected_at, delivered_at, receiver_name, signature_path, signed_at')
      .order('selected_at', { ascending: true })
      .range(a, b),
  )
  const ids = recipients.map(r => r.participant_id)
  const [profiles, essays, stamps] = await Promise.all([
    loadProfiles(supabase, ids),
    loadEssays(supabase, ids),
    inChunks<{ participant_id: string; center_id: number; program_title: string | null; participant_name: string | null; participant_phone: string | null }>(ids, c =>
      supabase.from('stamp_records').select('participant_id, center_id, program_title, participant_name, participant_phone').in('participant_id', c),
    ),
  ])
  const order = new Map(ORGANIZATIONS.map((o, i) => [o.id, i]))

  return recipients
    .sort((a, b) => (order.get(a.center_id) ?? 99) - (order.get(b.center_id) ?? 99))
    .map(r => {
      const mine = stamps.filter(s => s.participant_id === r.participant_id && s.center_id === r.center_id)
      const pf = profiles.get(r.participant_id)
      return {
        participant_id: r.participant_id,
        center_name: centerName(r.center_id),
        name: pf?.name ?? mine[0]?.participant_name ?? '',
        phone: normalizePhone(pf?.phone ?? mine[0]?.participant_phone ?? ''),
        programs: [...new Set(mine.map(s => (s.program_title ?? '').trim()).filter(Boolean))],
        selected_at: r.selected_at,
        delivered_at: r.delivered_at,
        receiver_name: r.receiver_name,
        signed_at: r.signed_at,
        signed: !!r.signature_path,
        essay: essays.get(r.participant_id) ?? null,
      }
    })
}
