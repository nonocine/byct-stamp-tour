/**
 * 기념품 대상자 · 소감 본문(300자) — 화면·서버 공용 규칙 (서버 전용 import 금지).
 *
 * 테이블 (RLS 켜짐, 정책 없음 → 서버 API 에서 service_role 로만 접근):
 *   gift_allocations(center_id, quantity)          기관별 배부 수량 (계획 수량 표시용 — 선정 인원을 제한하지 않는다)
 *   gift_recipients(id, center_id, participant_id, selected_by, selected_at, delivered_at, delivered_by,
 *                   receiver_name, signature_path, signed_at)
 *                     DB CHECK: delivered_at 이 있으면 signature_path·receiver_name(빈칸 불가) 필수
 *   gift_config(id=1, essay_deadline date,         실제 접수 마감 (한국시간 그날 23:59:59 까지)
 *               notice_deadline date|null)         화면에 안내하는 마감 (비어 있으면 essay_deadline)
 *   essays.essay_text                              소감 본문 — DB CHECK: 공백 제외 300자 이상(또는 NULL)
 *   storage gift-signatures (비공개, PNG ≤1MB)     수령 서명 '{center_id}/{recipient_id}.png' — 서버만 접근
 */

export const ESSAY_TEXT_MIN = 300
/** 지나치게 긴 글(붙여넣기 실수 등) 방지용 상한 */
export const ESSAY_TEXT_MAX = 5000

/**
 * 공백 제외 글자 수. 모든 공백·줄바꿈을 빼고 Array.from 기준(이모지 = 1글자)으로 센다.
 * JS 의 \s 는 DB(regexp \s)보다 더 많은 공백 문자를 지우므로, 여기서 300자를 넘으면 DB 검사도 통과한다.
 */
export function countEssayChars(text: string): number {
  return Array.from((text ?? '').replace(/\s/gu, '')).length
}

/** 소감 본문의 문제점. 없으면 null */
export function essayTextProblem(text: string): string | null {
  const n = countEssayChars(text)
  if (n < ESSAY_TEXT_MIN) return `소감 본문을 공백 제외 ${ESSAY_TEXT_MIN}자 이상 써 주세요. (지금 ${n}자)`
  if (Array.from(text).length > ESSAY_TEXT_MAX) return `소감 본문은 ${ESSAY_TEXT_MAX}자까지 쓸 수 있어요.`
  return null
}

// ── 마감일 (한국시간) ──────────────────────────────────────────────────────

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/** 'YYYY-MM-DD' 형식인지 */
export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** 마감 시각 = 마감일 한국시간 23:59:59 */
export function deadlineEnd(deadline: string): Date {
  return new Date(`${deadline}T23:59:59+09:00`)
}

/** 마감이 지났는지 (23:59:59 를 넘긴 순간부터 마감) */
export function isDeadlinePassed(deadline: string, now: Date = new Date()): boolean {
  return now.getTime() >= deadlineEnd(deadline).getTime() + 1000
}

/** 화면에 보여 줄 마감일. 안내 마감이 없거나 접수 마감보다 늦으면 접수 마감을 쓴다 */
export function displayDeadline(notice: string | null, acceptUntil: string): string {
  return notice && notice <= acceptUntil ? notice : acceptUntil
}

/** 안내한 마감은 지났지만 아직 접수는 받는 중인지 */
export function isLateAccepting(s: { deadline: string; closed: boolean }, now: Date = new Date()): boolean {
  return !s.closed && isDeadlinePassed(s.deadline, now)
}

/** 한국시간 기준 오늘 'YYYY-MM-DD' */
export function kstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10)
}

/** D-day 표시: 'D-18' / 'D-day' / '마감' */
export function dDayLabel(deadline: string, now: Date = new Date()): string {
  if (isDeadlinePassed(deadline, now)) return '마감'
  const days = Math.round(
    (Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${kstToday(now)}T00:00:00Z`)) / 86_400_000,
  )
  return days <= 0 ? 'D-day' : `D-${days}`
}

/** '12월 20일' */
export function formatDeadlineMonthDay(deadline: string): string {
  const [, m, d] = deadline.split('-').map(Number)
  return `${m}월 ${d}일`
}

/** 한국시간 '2026.12.05 14:32' (서명 일시 등) */
export function formatKstDateTime(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const v = new Date(t + KST_OFFSET_MS).toISOString()
  return `${v.slice(0, 10).replace(/-/g, '.')} ${v.slice(11, 16)}`
}

/** '2026.12.20' */
export function formatDeadline(deadline: string): string {
  return deadline.replace(/-/g, '.')
}

// ── DB 에러 → 친절한 안내 ───────────────────────────────────────────────────

/**
 * gift_* 트리거·제약 에러를 사용자 안내 문구로 바꾼다. 알 수 없는 에러면 null.
 *   gift_recipients_guard : 해당 기관 스탬프 없음
 *   gift_recipients_participant_id_key (23505): 이미 (다른 기관에서) 선정됨
 */
export function friendlyGiftError(err: { message?: string; code?: string } | null | undefined): string | null {
  const msg = err?.message ?? ''
  if (msg.includes('스탬프를 받은 참가자만')) {
    return '우리 기관에서 스탬프를 받은 청소년만 선정할 수 있어요.'
  }
  if (err?.code === '23505' || msg.includes('gift_recipients_participant_id_key')) {
    return '이미 기념품 대상자로 선정된 청소년이에요. 한 청소년은 한 번만 선정할 수 있어요.'
  }
  if (msg.includes('essays_essay_text_len_check')) {
    return `소감 본문을 공백 제외 ${ESSAY_TEXT_MIN}자 이상 써 주세요.`
  }
  return null
}

// ── 수령 서명 ───────────────────────────────────────────────────────────────

export const SIGNATURE_BUCKET = 'gift-signatures'
export const SIGNATURE_MAX_BYTES = 1024 * 1024
export const RECEIVER_NAME_MAX = 30

/** 버킷 안 서명 파일 경로 */
export function signaturePath(centerId: number, recipientId: string): string {
  return `${centerId}/${recipientId}.png`
}

// ── 화면·API 공용 타입 ─────────────────────────────────────────────────────

/** 참가자 본인의 기념품 대상 상태 (/api/me/gift, /api/me/essay) */
export interface MyGiftStatus {
  recipient: boolean
  center_id: number | null
  center_name: string | null
  /** 화면에 안내하는 마감일. 실제 접수 가능 여부는 closed 로만 판단한다 */
  deadline: string
  closed: boolean
  submitted: boolean
}

export interface GiftEssay {
  center_name: string
  essay_text: string | null
  q_activity: string
  q_memory: string
  q_feeling: string
  q_message: string
  photo_url: string | null
  updated_at: string
}

export interface GiftCandidate {
  participant_id: string
  name: string
  phone: string
  programs: string[]
  /** this: 우리 기관 선정 / other: 다른 기관에서 이미 선정 / null: 미선정 */
  selected: 'this' | 'other' | null
}

export interface GiftRecipientRow {
  id: string
  participant_id: string
  name: string
  phone: string
  programs: string[]
  selected_by: string | null
  selected_at: string
  delivered_at: string | null
  delivered_by: string | null
  /** 수령인 이름 (보호자가 받으면 보호자 이름) */
  receiver_name: string | null
  signed_at: string | null
  /** 서명 파일이 있는지 — 이미지는 /api/admin/gifts/signature?id= 의 signed URL 로만 본다 */
  has_signature: boolean
  essay_submitted: boolean
  essay: GiftEssay | null
}

export interface GiftCenterData {
  center_id: number
  center_name: string
  quantity: number
  deadline: string
  closed: boolean
  candidates: GiftCandidate[]
  recipients: GiftRecipientRow[]
}

export interface GiftOverviewRow {
  center_id: number
  center_name: string
  quantity: number
  selected: number
  submitted: number
  /** 수령(서명) 완료 — delivered_at 이 있으면 DB 제약상 서명도 있다 */
  delivered: number
}

/** 관리자 대시보드 기념품 카드 (센터관리자: 본인 기관 / 슈퍼관리자: 전체 합계) */
export interface GiftSummary {
  scope: 'center' | 'all'
  center_name: string | null
  quantity: number
  selected: number
  submitted: number
  delivered: number
  /** 화면에 안내하는 마감일 */
  deadline: string
  closed: boolean
}
