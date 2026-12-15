import * as XLSX from 'xlsx'
import { supabase } from '@/lib/supabase'
import { ORGANIZATIONS, TOTAL_CENTERS } from '@/lib/data'

function formatPhone(v: string) {
  const d = v.replace(/\D/g, '').slice(0, 11)
  if (d.length <= 3) return d
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
}

function formatBirthdate(bd: string) {
  const d = (bd ?? '').replace(/\D/g, '')
  if (d.length !== 8) return bd ?? ''
  return `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}`
}

function formatDate(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

const SHEET_NAME_MAX = 31
const PROGRAM_SHEET_HEADER = ['번호', '이름', '전화번호', '생년월일', '가입일', '스탬프 날짜', '승인한 관리자']

/** "프로그램명(MM-DD)" 시트명. 엑셀 규칙(31자, 금지문자)에 맞추고 중복이면 _2, _3 … 을 붙인다. */
function buildProgramSheetName(title: string, date: string | null, usedNames: string[]) {
  const safeTitle = title
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/[:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s']+/, '')
    .trim() || '프로그램'
  const dateSuffix = date ? `(${date.slice(5, 10)})` : ''
  // 엑셀은 시트명의 대소문자를 구분하지 않는다
  const used = new Set(usedNames.map(n => n.toLowerCase()))
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? dateSuffix : `${dateSuffix}_${n}`
    const name = safeTitle.slice(0, SHEET_NAME_MAX - suffix.length).trim() + suffix
    if (!used.has(name.toLowerCase())) return name
  }
}

/** 파일명용 "프로그램명_YYYYMMDD". 공백·괄호·파일명 금지문자는 제거한다. */
function buildProgramFileSuffix(title: string, date: string | null) {
  const safeTitle = title.replace(/[\s()[\]\\/:*?"<>|]/g, '')
  return `_${safeTitle}${date ? `_${date.replace(/\D/g, '')}` : ''}`
}

/**
 * 참가자 현황 + 스탬프 상세를 두 개의 시트로 가진 .xlsx 다운로드.
 * centerId 가 지정되면 해당 기관에서 스탬프를 받은 참가자만 + 해당 기관 스탬프만 추출.
 * programId 까지 지정되면 그 차수의 스탬프로 한 번 더 좁힌다.
 * 기관 전체(programId 없음)이고 프로그램이 2개 이상이면 차수별 시트를 추가한다.
 */
export async function exportParticipantsExcel(
  centerId: number | null | undefined,
  programId?: string | null,
): Promise<void> {
  // 1. 기관 필터 시 해당 기관 참가자 ID 목록
  let filterIds: string[] | null = null
  if (centerId !== null && centerId !== undefined) {
    let pidQuery = supabase
      .from('stamp_records')
      .select('participant_id')
      .eq('center_id', centerId)
    if (programId) pidQuery = pidQuery.eq('program_id', programId)
    const { data: pidRows } = await pidQuery
    filterIds = Array.from(
      new Set((pidRows ?? []).map((r: any) => r.participant_id).filter(Boolean))
    )
  }

  // 2. profiles 전체 fetch
  let pq = supabase
    .from('profiles')
    .select('id, name, phone, birthdate, created_at')
    .order('created_at', { ascending: false })
  if (filterIds !== null) {
    if (filterIds.length === 0) {
      alert('다운로드할 참가자가 없습니다')
      return
    }
    pq = pq.in('id', filterIds)
  }
  const { data: profiles } = await pq
  const profileList = profiles ?? []

  // 3. 스탬프 상세 fetch (centerId 있으면 해당 기관만, programId 있으면 해당 차수만)
  let sq = supabase
    .from('stamp_records')
    .select('participant_id, participant_name, participant_phone, center_id, center_name, program_title, program_id, approved_by, stamped_at')
    .order('stamped_at', { ascending: false })
  if (centerId !== null && centerId !== undefined) sq = sq.eq('center_id', centerId)
  if (programId) sq = sq.eq('program_id', programId)
  const { data: stamps } = await sq
  const stampList = stamps ?? []

  // 3-0. program_id 가 있는 스탬프는 해당 회차의 "제목 (날짜)" 로 표시
  const { data: programRows, error: programError } = await supabase
    .from('programs')
    .select('id, organization_id, title, date, time')
  // 기관별 다운로드는 프로그램 목록이 있어야 차수 시트/파일명을 만들 수 있다
  if (programError && centerId !== null && centerId !== undefined) throw programError
  const programLabelById: Record<string, string> = {}
  ;(programRows ?? []).forEach((p: any) => {
    programLabelById[p.id] = p.date ? `${p.title} (${p.date})` : p.title
  })

  // 3-1. 프로그램명 fallback 매핑 — applications 를 participant_id + center_id 로 조인
  //      (stamp_records.program_title 이 없는 기존 데이터 대비용)
  let aq = supabase
    .from('applications')
    .select('participant_id, center_id, program_title')
  if (centerId !== null && centerId !== undefined) aq = aq.eq('center_id', centerId)
  const { data: apps } = await aq
  const programByKey: Record<string, string> = {}
  ;(apps ?? []).forEach((a: any) => {
    if (!a.participant_id) return
    programByKey[`${a.participant_id}_${a.center_id}`] = a.program_title ?? ''
  })

  // 4. 총 스탬프 수 계산용 (전체 기관 수 TOTAL_CENTERS 기준 — distinct center_id)
  const ids = profileList.map(p => p.id)
  const { data: countData } = ids.length > 0
    ? await supabase
        .from('stamp_records')
        .select('participant_id, center_id')
        .in('participant_id', ids)
    : { data: [] }
  const orgsByPid: Record<string, Set<number>> = {}
  ;(countData ?? []).forEach((s: any) => {
    if (!s.participant_id) return
    if (!orgsByPid[s.participant_id]) orgsByPid[s.participant_id] = new Set()
    orgsByPid[s.participant_id].add(s.center_id)
  })

  // 5. Sheet1 — 참가자 목록
  const sheet1Rows = profileList.map((p, idx) => {
    const orgCount = orgsByPid[p.id]?.size ?? 0
    return {
      '번호': idx + 1,
      '이름': p.name,
      '전화번호': formatPhone(p.phone),
      '생년월일': formatBirthdate(p.birthdate),
      '가입일': formatDate(p.created_at),
      '총 스탬프 수': orgCount,
      '완주여부': orgCount >= TOTAL_CENTERS ? 'O' : '',
    }
  })

  // 6. Sheet2 — 스탬프 상세 기록
  const sheet2Rows = stampList.map((s: any, idx: number) => ({
    '번호': idx + 1,
    '참가자명': s.participant_name ?? '',
    '전화번호': formatPhone(s.participant_phone ?? ''),
    '기관명': s.center_name ?? '',
    '프로그램명': (s.program_id && programLabelById[s.program_id]) || s.program_title || programByKey[`${s.participant_id}_${s.center_id}`] || '',
    '스탬프 날짜': s.stamped_at ? formatDate(s.stamped_at) : '',
    '승인한 관리자': s.approved_by ?? '',
  }))

  // 7. 워크북 생성
  const wb = XLSX.utils.book_new()
  const ws1 = XLSX.utils.json_to_sheet(
    sheet1Rows.length > 0 ? sheet1Rows : [{ '안내': '데이터 없음' }]
  )
  const ws2 = XLSX.utils.json_to_sheet(
    sheet2Rows.length > 0 ? sheet2Rows : [{ '안내': '데이터 없음' }]
  )
  ws1['!cols'] = [{ wch: 6 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 10 }]
  ws2['!cols'] = [{ wch: 6 }, { wch: 10 }, { wch: 14 }, { wch: 24 }, { wch: 20 }, { wch: 12 }, { wch: 12 }]
  XLSX.utils.book_append_sheet(wb, ws1, '참가자 목록')
  XLSX.utils.book_append_sheet(wb, ws2, '스탬프 상세')

  // 7-1. 기관 "전체" 다운로드 — 프로그램이 2개 이상이면 차수별 시트 추가
  if (centerId !== null && centerId !== undefined && !programId) {
    const centerPrograms = (programRows ?? [])
      .filter((p: any) => p.organization_id === centerId)
      .sort((a: any, b: any) =>
        (a.date ?? '').localeCompare(b.date ?? '')
        || (a.time ?? '').localeCompare(b.time ?? '')
        || a.id.localeCompare(b.id))
    if (centerPrograms.length >= 2) {
      centerPrograms.forEach((program: any) => {
        const stampByPid = new Map<string, any>()
        stampList.forEach((s: any) => {
          if (s.program_id === program.id && s.participant_id && !stampByPid.has(s.participant_id)) {
            stampByPid.set(s.participant_id, s)
          }
        })
        const rows = profileList
          .filter(p => stampByPid.has(p.id))
          .map((p, idx) => {
            const s = stampByPid.get(p.id)
            return [
              idx + 1,
              p.name,
              formatPhone(p.phone),
              formatBirthdate(p.birthdate),
              formatDate(p.created_at),
              s.stamped_at ? formatDate(s.stamped_at) : '',
              s.approved_by ?? '',
            ]
          })
        const ws = XLSX.utils.aoa_to_sheet([PROGRAM_SHEET_HEADER, ...rows, [`합계 ${rows.length}명`]])
        ws['!cols'] = [{ wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }]
        XLSX.utils.book_append_sheet(wb, ws, buildProgramSheetName(program.title ?? '', program.date, wb.SheetNames))
      })
    }
  }

  // 8. 파일명
  const today = new Date()
  const yyyy = today.getFullYear()
  const mm = String(today.getMonth() + 1).padStart(2, '0')
  const dd = String(today.getDate()).padStart(2, '0')
  const orgSuffix = centerId !== null && centerId !== undefined
    ? `_${ORGANIZATIONS.find(o => o.id === centerId)?.name ?? ''}`
    : ''
  const selectedProgram = programId
    ? (programRows ?? []).find((p: any) => p.id === programId)
    : null
  const programSuffix = selectedProgram
    ? buildProgramFileSuffix(selectedProgram.title ?? '', selectedProgram.date)
    : ''
  const fileName = `BYCT_참가자현황${orgSuffix}${programSuffix}_${yyyy}${mm}${dd}.xlsx`

  XLSX.writeFile(wb, fileName)
}
