'use client'
/**
 * 슈퍼관리자 — 기념품 현황 탭.
 *   기관별 표(배부 수량 / 선정 / 소감문 제출 / 수령(서명) + 합계), 선정이 비어 있는 기관 강조.
 *   배부 수량·소감문 마감일 수정, 기관을 누르면 선정자·소감문·수령 서명 보기, 엑셀 다운로드.
 *   엑셀에는 수령인 / 서명 일시 / 서명 여부만 넣고 서명 이미지는 넣지 않는다.
 * 서버 라우트: /api/admin/gifts/overview (GET·PATCH), /api/admin/gifts/export (GET) — 둘 다 슈퍼관리자 전용.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Download, Loader2, Pencil, RefreshCw } from 'lucide-react'
import * as XLSX from 'xlsx'
import { ESSAY_QUESTIONS } from '@/lib/essay'
import { countEssayChars, dDayLabel, formatDeadline, formatKstDateTime, type GiftEssay, type GiftOverviewRow } from '@/lib/gift'
import { todayStamp } from '@/lib/csv'
import { formatDate, formatPhone } from './shared'
import { GiftCenterPanel } from './GiftTab'

interface ExportRow {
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

/** 엑셀 수식 주입 방지 — = + - @ 로 시작하는 글은 앞에 ' 를 붙인다 */
function safeCell(v: string): string {
  return /^[=+\-@]/.test(v) ? `'${v}` : v
}

export default function GiftStatusTab() {
  const [rows, setRows] = useState<GiftOverviewRow[]>([])
  const [deadline, setDeadline] = useState('')
  const [acceptUntil, setAcceptUntil] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openCenter, setOpenCenter] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [qtyDraft, setQtyDraft] = useState<Record<number, string>>({})
  const [deadlineDraft, setDeadlineDraft] = useState('')
  const [acceptDraft, setAcceptDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/gifts/overview', { cache: 'no-store' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error ?? '기념품 현황을 불러오지 못했습니다.')
      setRows(payload.rows as GiftOverviewRow[])
      setDeadline(payload.deadline as string)
      setAcceptUntil(payload.accept_until as string)
    } catch (e) {
      setError(e instanceof Error ? e.message : '기념품 현황을 불러오지 못했습니다.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (openCenter === null) load() }, [load, openCenter])

  const total = useMemo(() => rows.reduce(
    (t, r) => ({ quantity: t.quantity + r.quantity, selected: t.selected + r.selected, submitted: t.submitted + r.submitted, delivered: t.delivered + r.delivered }),
    { quantity: 0, selected: 0, submitted: 0, delivered: 0 },
  ), [rows])

  function startEdit() {
    setQtyDraft(Object.fromEntries(rows.map(r => [r.center_id, String(r.quantity)])))
    setDeadlineDraft(deadline)
    setAcceptDraft(acceptUntil)
    setEditing(true)
  }

  async function patch(body: Record<string, unknown>): Promise<string | null> {
    const res = await fetch('/api/admin/gifts/overview', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const payload = await res.json().catch(() => null)
    return res.ok ? null : (payload?.error ?? '저장하지 못했습니다.')
  }

  async function saveEdit() {
    setSaving(true)
    const errors: string[] = []
    try {
      if (deadlineDraft !== deadline || acceptDraft !== acceptUntil) {
        const err = await patch({ deadline: deadlineDraft, accept_until: acceptDraft })
        if (err) errors.push(`마감일: ${err}`)
      }
      for (const r of rows) {
        const raw = (qtyDraft[r.center_id] ?? '').trim()
        if (raw === String(r.quantity)) continue
        const q = Number(raw)
        if (raw === '' || !Number.isInteger(q) || q < 0) {
          errors.push(`${r.center_name}: 배부 수량은 0 이상의 정수로 입력해 주세요.`)
          continue
        }
        const err = await patch({ center_id: r.center_id, quantity: q })
        if (err) errors.push(`${r.center_name}: ${err}`)
      }
    } catch {
      errors.push('네트워크 오류가 발생했습니다.')
    } finally {
      setSaving(false)
    }
    await load()
    if (errors.length) alert(`일부 항목을 저장하지 못했어요.\n\n${errors.join('\n')}`)
    else setEditing(false)
  }

  async function downloadExcel() {
    setExporting(true)
    try {
      const res = await fetch('/api/admin/gifts/export', { cache: 'no-store' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error ?? '명단을 불러오지 못했습니다.')
      const list = (payload?.rows ?? []) as ExportRow[]
      if (list.length === 0) { alert('아직 선정된 청소년이 없습니다.'); return }

      const header = [
        '기관', '이름', '연락처', '프로그램(회차)', '선정일', '소감문 제출 여부', '글자 수(공백 제외)', '수령(서명)', '수령인', '서명 일시', '서명 여부', '소감 본문',
        '소감문 기관', ...ESSAY_QUESTIONS.map(q => q.title),
      ]
      const body = list.map(r => {
        const text = r.essay?.essay_text ?? ''
        return [
          r.center_name,
          r.name,
          formatPhone(r.phone),
          r.programs.join(' / '),
          formatDate(r.selected_at),
          text ? '제출' : '미제출',
          text ? countEssayChars(text) : '',
          r.delivered_at ? `완료 (${formatDate(r.delivered_at)})` : '',
          safeCell(r.receiver_name ?? ''),
          r.signed_at ? formatKstDateTime(r.signed_at) : '',
          r.signed ? '서명 있음' : '없음',
          safeCell(text),
          r.essay?.center_name ?? '',
          ...ESSAY_QUESTIONS.map(q => safeCell(r.essay?.[q.key] ?? '')),
        ]
      })
      const ws = XLSX.utils.aoa_to_sheet([header, ...body])
      ws['!cols'] = [14, 8, 14, 24, 11, 10, 10, 16, 10, 17, 10, 60, 14, 30, 30, 30, 30].map(wch => ({ wch }))
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, '기념품 대상자')
      XLSX.writeFile(wb, `BYCT_기념품대상자_${todayStamp()}.xlsx`)
    } catch (e) {
      alert(e instanceof Error ? e.message : '다운로드에 실패했습니다.')
    } finally {
      setExporting(false)
    }
  }

  if (openCenter !== null) {
    return (
      <div className="px-4 space-y-3">
        <button onClick={() => setOpenCenter(null)} className="flex items-center gap-1 text-sm font-semibold text-gray-600">
          <ArrowLeft size={16} /> 기념품 현황으로
        </button>
        <GiftCenterPanel centerId={openCenter} />
      </div>
    )
  }

  return (
    <div className="px-4 space-y-3">
      <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="font-bold text-gray-900">기념품 현황</p>
            {deadline && !editing && (
              <p className="text-sm text-gray-600">
                소감문 마감 <b>{formatDeadline(deadline)}</b> 23:59:59{' '}
                <span className="ml-1 text-xs font-bold px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">{dDayLabel(deadline)}</span>
                {acceptUntil !== deadline && (
                  <span className="block text-xs text-gray-500 mt-0.5">실제 접수는 {formatDeadline(acceptUntil)}까지 (다른 화면에는 보이지 않아요)</span>
                )}
              </p>
            )}
            {editing && ([
              ['안내 마감일', deadlineDraft, setDeadlineDraft],
              ['접수 마감일', acceptDraft, setAcceptDraft],
            ] as const).map(([label, value, set]) => (
              <label key={label} className="flex items-center gap-2 text-sm text-gray-700 mt-1">
                {label}
                <input
                  type="date"
                  value={value}
                  onChange={e => set(e.target.value)}
                  className="border border-gray-300 rounded-lg px-2 py-1"
                />
              </label>
            ))}
          </div>
          <button onClick={load} className="p-2 rounded-lg bg-gray-100 text-gray-600" aria-label="새로고침">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {editing ? (
            <>
              <button onClick={saveEdit} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-bold bg-gray-900 text-white disabled:opacity-50">
                {saving ? '저장 중...' : '저장'}
              </button>
              <button onClick={() => setEditing(false)} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-semibold bg-gray-100 text-gray-700">
                취소
              </button>
            </>
          ) : (
            <button onClick={startEdit} disabled={rows.length === 0} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-gray-100 text-gray-700">
              <Pencil size={13} /> 수량·마감일 수정
            </button>
          )}
          <button
            onClick={downloadExcel}
            disabled={exporting}
            className="ml-auto flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 disabled:opacity-50"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} 엑셀 다운로드
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-red-600 font-semibold">{error}</p>}

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="text-left font-semibold px-3 py-2.5">기관</th>
              <th className="font-semibold px-2 py-2.5 whitespace-nowrap">배부 수량</th>
              <th className="font-semibold px-2 py-2.5">선정</th>
              <th className="font-semibold px-2 py-2.5 whitespace-nowrap">소감문 제출</th>
              <th className="font-semibold px-2 py-2.5 whitespace-nowrap">수령(서명)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map(r => {
              const empty = r.selected === 0 && r.quantity > 0
              return (
                <tr
                  key={r.center_id}
                  onClick={() => { if (!editing) setOpenCenter(r.center_id) }}
                  className={`${editing ? '' : 'cursor-pointer hover:bg-gray-50'} ${empty ? 'bg-red-50' : ''}`}
                >
                  <td className="px-3 py-2.5 font-semibold text-gray-900">
                    {r.center_name}
                    {empty && <span className="ml-1.5 text-[11px] font-bold text-red-600 bg-red-100 px-1.5 py-0.5 rounded">선정 없음</span>}
                  </td>
                  <td className="px-2 py-2.5 text-center">
                    {editing ? (
                      <input
                        type="number"
                        min={0}
                        value={qtyDraft[r.center_id] ?? ''}
                        onChange={e => setQtyDraft(d => ({ ...d, [r.center_id]: e.target.value }))}
                        onClick={e => e.stopPropagation()}
                        className="w-16 border border-gray-300 rounded-lg px-2 py-1 text-center"
                      />
                    ) : r.quantity}
                  </td>
                  <td className={`px-2 py-2.5 text-center ${empty ? 'font-bold text-red-600' : ''}`}>{r.selected}</td>
                  <td className="px-2 py-2.5 text-center">{r.submitted}</td>
                  <td className="px-2 py-2.5 text-center">{r.delivered}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot className="bg-gray-100 font-bold text-gray-900">
            <tr>
              <td className="px-3 py-2.5">합계</td>
              <td className="px-2 py-2.5 text-center">{total.quantity}</td>
              <td className="px-2 py-2.5 text-center">{total.selected}</td>
              <td className="px-2 py-2.5 text-center">{total.submitted}</td>
              <td className="px-2 py-2.5 text-center">{total.delivered}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {!editing && <p className="text-xs text-gray-400">기관을 누르면 선정된 청소년과 소감문을 볼 수 있습니다.</p>}
    </div>
  )
}
