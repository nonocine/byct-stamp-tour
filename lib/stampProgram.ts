import { adminApi } from './apiClient'
import type { Program } from './types'

/**
 * 스탬프 발급 시 회차(program_id / program_title) 결정 규칙 — 모든 발급 경로가 공통으로 사용.
 *
 *  ① 참가자가 해당 기관에 신청한 기록(applications)에 program_id 가 있으면 그 프로그램
 *  ② 신청에 program_id 는 없고 program_title 만 있으면, 기관 프로그램 중 같은 제목이 하나뿐일 때 그 프로그램
 *  ③ 신청 정보로 결정되지 않고 기관 프로그램이 1개뿐이면 그 프로그램
 *  ④ 그 밖(프로그램 2개 이상이거나 0개)은 결정 불가 → 관리자가 직접 골라야 하며, 고르지 않으면 발급 차단
 *
 * applications 는 (participant_id, center_id) 유일 — 참가자당 기관별 신청은 1건.
 */

export interface AppliedProgram {
  program_id: string | null
  program_title: string | null
  status: string | null
}

export interface StampProgram {
  program_id: string
  program_title: string
}

/** 참가자가 해당 기관에 신청한 프로그램 정보 (없으면 null) */
export async function fetchAppliedProgram(
  participantId: string,
  centerId: number,
): Promise<AppliedProgram | null> {
  let data: Partial<AppliedProgram> | null = null
  try {
    const q = new URLSearchParams({ view: 'one', participantId, centerId: String(centerId) })
    data = (await adminApi(`/api/admin/applications?${q}`)).application
  } catch (e: any) {
    console.warn('[fetchAppliedProgram]', e?.message)
    return null
  }
  if (!data) return null
  return {
    program_id: data.program_id ?? null,
    program_title: data.program_title ?? null,
    status: data.status ?? null,
  }
}

/** 신청 정보 + 기관 프로그램 목록으로 회차를 자동 결정. 결정 못 하면 null. */
export function resolveStampProgram(
  applied: Pick<AppliedProgram, 'program_id' | 'program_title'> | null,
  programs: Program[],
): StampProgram | null {
  if (applied?.program_id) {
    const p = programs.find(q => q.id === applied.program_id)
    // 프로그램이 이후 삭제됐더라도 신청 당시 id·제목을 그대로 기록한다
    const title = p?.title ?? applied.program_title
    if (title) return { program_id: applied.program_id, program_title: title }
  }
  if (applied?.program_title) {
    const sameTitle = programs.filter(q => q.title === applied.program_title)
    if (sameTitle.length === 1) {
      return { program_id: sameTitle[0].id, program_title: sameTitle[0].title }
    }
  }
  if (programs.length === 1) {
    return { program_id: programs[0].id, program_title: programs[0].title }
  }
  return null
}

/** 발급 직전 최종 검사 — program_id 없이 stamp_records 에 저장되는 일을 막는다 */
export function assertStampProgram(p: { program_id?: string | null; program_title?: string | null } | null): asserts p is StampProgram {
  if (!p || !p.program_id || !p.program_title) {
    throw new Error('참여 프로그램(회차)이 지정되지 않아 스탬프를 발급할 수 없습니다.')
  }
}
