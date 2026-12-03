'use client'
/**
 * 관리자 — 기념품 대상자 탭.
 *   센터관리자: 본인 기관만 (서버가 강제). 참가 청소년 중 배부 수량만큼 선정 → 연락 → 수령 서명(전달 완료).
 *   슈퍼관리자: 기관을 골라 같은 화면을 본다. '기념품 현황' 탭에서 기관을 누르면 이 패널이 열린다.
 * 데이터는 모두 /api/admin/gifts(·/signature) 로만 읽고 쓴다 (gift_* 테이블·서명 버킷은 브라우저 접근 불가).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronUp, Gift, PenLine, Phone, RefreshCw, Search } from 'lucide-react'
import type { AdminUser } from '@/components/AdminProvider'
import { ORGANIZATIONS } from '@/lib/data'
import { ESSAY_QUESTIONS } from '@/lib/essay'
import {
  ESSAY_TEXT_MIN,
  countEssayChars,
  dDayLabel,
  formatDeadline,
  formatKstDateTime,
  type GiftCenterData,
  type GiftRecipientRow,
} from '@/lib/gift'
import { formatDate, formatPhone } from './shared'
import { SignatureModal, SignatureViewButton } from './GiftSignature'

export default function GiftTab({ admin }: { admin: AdminUser }) {
  const isSuper = admin.role === 'super'
  const [centerId, setCenterId] = useState<number>(ORGANIZATIONS[0]?.id ?? 1)

  if (!isSuper) {
    if (!admin.center_id) {
      return <p className="px-4 py-12 text-center text-sm text-gray-400">담당 기관이 지정되지 않은 계정입니다.</p>
    }
    return (
      <div className="px-4">
        <GiftCenterPanel centerId={admin.center_id} />
      </div>
    )
  }

  return (
    <div className="px-4 space-y-3">
      <select
        value={centerId}
        onChange={e => setCenterId(Number(e.target.value))}
        className="w-full text-sm border border-gray-200 rounded-xl px-3 py-2.5 bg-white"
      >
        {ORGANIZATIONS.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <GiftCenterPanel centerId={centerId} />
    </div>
  )
}

/** 한 기관의 기념품 대상자 화면 (요약 · 참가 청소년 · 선정된 청소년) */
export function GiftCenterPanel({ centerId }: { centerId: number }) {
  const [data, setData] = useState<GiftCenterData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [signing, setSigning] = useState<GiftRecipientRow | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/gifts?centerId=${centerId}`, { cache: 'no-store' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error ?? '불러오지 못했습니다.')
      setData(payload as GiftCenterData)
    } catch (e) {
      setError(e instanceof Error ? e.message : '불러오지 못했습니다.')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [centerId])

  useEffect(() => { setOpenId(null); setQuery(''); load() }, [load])

  async function call(key: string, body: Record<string, unknown>): Promise<boolean> {
    setBusy(key)
    try {
      const res = await fetch('/api/admin/gifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, centerId }),
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) {
        alert(payload?.error ?? '저장하지 못했습니다.')
        await load()
        return false
      }
      await load()
      return true
    } catch {
      alert('네트워크 오류가 발생했습니다.')
      return false
    } finally {
      setBusy(null)
    }
  }

  function cancel(r: GiftRecipientRow) {
    const msg = r.essay_submitted
      ? `${r.name} 님은 이미 소감문을 제출했어요.\n그래도 기념품 대상자 선정을 취소할까요? (소감문은 지워지지 않아요)`
      : `${r.name} 님의 기념품 대상자 선정을 취소할까요?`
    if (!confirm(msg)) return
    call(`cancel:${r.id}`, { action: 'cancel', id: r.id })
  }

  /** 전달 완료 해제 — 수령인·서명 일시·서명 파일까지 지운다 */
  async function undeliver(r: GiftRecipientRow) {
    if (!confirm(`${r.name} 님의 전달 완료를 해제할까요?
수령인 이름과 서명이 함께 삭제되고 되돌릴 수 없어요.`)) return
    setBusy(`undeliver:${r.id}`)
    try {
      const res = await fetch(`/api/admin/gifts/signature?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) alert(payload?.error ?? '해제하지 못했습니다.')
    } catch {
      alert('네트워크 오류가 발생했습니다.')
    } finally {
      setBusy(null)
      await load()
    }
  }

  const stats = useMemo(() => {
    const rs = data?.recipients ?? []
    return {
      selected: rs.length,
      submitted: rs.filter(r => r.essay_submitted).length,
      delivered: rs.filter(r => r.delivered_at).length,
    }
  }, [data])

  const candidates = useMemo(() => {
    const q = query.trim().replace(/-/g, '')
    const list = data?.candidates ?? []
    if (!q) return list
    return list.filter(c => c.name.includes(q) || c.phone.includes(q) || c.programs.some(p => p.includes(q)))
  }, [data, query])

  if (loading && !data) {
    return <p className="py-12 text-center text-sm text-gray-400">불러오는 중...</p>
  }
  if (error) {
    return (
      <div className="py-10 text-center space-y-3">
        <p className="text-sm text-red-600 font-semibold">{error}</p>
        <button onClick={load} className="text-sm font-semibold bg-gray-100 px-4 py-2 rounded-xl">다시 불러오기</button>
      </div>
    )
  }
  if (!data) return null

  const full = stats.selected >= data.quantity

  return (
    <div className="space-y-4">
      {/* 요약 */}
      <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Gift size={18} className="text-orange-500" />
            <p className="font-bold text-gray-900">{data.center_name} 기념품 대상자</p>
          </div>
          <button onClick={load} className="p-2 rounded-lg bg-gray-100 text-gray-600" aria-label="새로고침">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="grid grid-cols-4 gap-2 text-center">
          {([
            ['배부 수량', `${data.quantity}개`],
            ['선정', `${stats.selected}명`],
            ['소감문 제출', `${stats.submitted}명`],
            ['수령(서명)', `${stats.delivered}명`],
          ] as const).map(([label, value]) => (
            <div key={label} className="bg-gray-50 rounded-xl py-2.5">
              <p className="text-[11px] text-gray-500">{label}</p>
              <p className="text-lg font-black text-gray-900">{value}</p>
            </div>
          ))}
        </div>
        <p className="text-sm text-gray-600">
          소감문 마감 <b>{formatDeadline(data.deadline)}</b> (한국시간 23:59:59까지){' '}
          <span className={`ml-1 text-xs font-bold px-2 py-0.5 rounded-full ${data.closed ? 'bg-gray-200 text-gray-600' : 'bg-orange-100 text-orange-700'}`}>
            {dDayLabel(data.deadline)}
          </span>
        </p>
      </div>

      {/* 선정된 청소년 */}
      <section className="space-y-2">
        <p className="text-sm font-bold text-gray-900">선정된 청소년 ({stats.selected}/{data.quantity})</p>
        {data.recipients.length === 0 && (
          <p className="py-6 text-center text-sm text-gray-400 bg-white rounded-2xl border border-gray-100">
            아직 선정한 청소년이 없습니다. 아래 참가 청소년 목록에서 선정해 주세요.
          </p>
        )}
        <ul className="space-y-2">
          {data.recipients.map(r => {
            const open = openId === r.id
            const delivered = !!r.delivered_at
            return (
              <li key={r.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
                <div className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="font-bold text-gray-900">{r.name}</p>
                        <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${r.essay_submitted ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>
                          {r.essay_submitted ? '제출 완료' : '소감문 대기'}
                        </span>
                      </div>
                      {r.phone ? (
                        <a href={`tel:${r.phone}`} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-600 mt-0.5">
                          <Phone size={13} /> {formatPhone(r.phone)}
                        </a>
                      ) : (
                        <p className="text-sm text-gray-400">연락처 없음</p>
                      )}
                      <p className="text-xs text-gray-500 mt-0.5">
                        {r.programs.join(' / ') || '프로그램 정보 없음'} · {formatDate(r.selected_at)} 선정
                        {r.selected_by ? ` (${r.selected_by})` : ''}
                      </p>
                    </div>
                    {delivered ? (
                      <span className="flex items-center gap-1 text-sm font-bold whitespace-nowrap px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-700">
                        <CheckCircle2 size={14} /> 전달 완료
                      </span>
                    ) : (
                      <button
                        onClick={() => setSigning(r)}
                        disabled={busy !== null}
                        className="flex items-center gap-1 text-sm font-bold whitespace-nowrap px-3 py-2 rounded-lg bg-orange-500 text-white disabled:opacity-50"
                      >
                        <PenLine size={14} /> 수령 서명 받기
                      </button>
                    )}
                  </div>
                  {delivered && (
                    <div className="rounded-xl bg-emerald-50/60 border border-emerald-100 px-3 py-2 space-y-1.5">
                      <p className="text-xs text-emerald-800">
                        수령인 <b>{r.receiver_name}</b> · 서명 {r.signed_at ? formatKstDateTime(r.signed_at) : '-'}
                        {r.delivered_by ? ` · 확인 ${r.delivered_by}` : ''}
                      </p>
                      <div className="flex items-center gap-2">
                        {r.has_signature && <SignatureViewButton recipientId={r.id} />}
                        <button
                          onClick={() => undeliver(r)}
                          disabled={busy !== null}
                          className="text-xs font-semibold text-gray-600 bg-white border border-gray-200 px-2.5 py-1.5 rounded-lg disabled:opacity-50"
                        >
                          {busy === `undeliver:${r.id}` ? '해제 중...' : '전달 완료 해제'}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setOpenId(open ? null : r.id)}
                      disabled={!r.essay}
                      className="flex-1 flex items-center justify-center gap-1 py-2 rounded-xl text-sm font-semibold bg-indigo-50 text-indigo-700 disabled:opacity-40"
                    >
                      {r.essay ? <>소감문 보기 {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</> : '작성한 소감문 없음'}
                    </button>
                    <button
                      onClick={() => cancel(r)}
                      disabled={delivered || busy !== null}
                      title={delivered ? '수령 서명까지 받은(전달 완료) 청소년은 선정을 취소할 수 없습니다' : undefined}
                      className="px-4 py-2 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 disabled:opacity-40"
                    >
                      선정 취소
                    </button>
                  </div>
                </div>
                {open && r.essay && <EssayView essay={r.essay} />}
              </li>
            )
          })}
        </ul>
      </section>

      {signing && (
        <SignatureModal
          recipientId={signing.id}
          childName={signing.name}
          onClose={() => setSigning(null)}
          onSaved={() => { setSigning(null); load() }}
        />
      )}

      {/* 참가 청소년 */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-bold text-gray-900">참가 청소년 ({data.candidates.length}명)</p>
          <p className="text-xs text-gray-400">우리 기관에서 스탬프를 받은 청소년</p>
        </div>
        {full && (
          <p className="text-sm font-semibold text-orange-700 bg-orange-50 border border-orange-200 rounded-xl px-3 py-2">
            배부 수량을 모두 선정했어요. 다른 청소년을 선정하려면 먼저 기존 선정을 취소해 주세요.
          </p>
        )}
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="이름·연락처·프로그램 검색"
            className="w-full text-sm border border-gray-200 rounded-xl pl-9 pr-3 py-2.5 bg-white"
          />
        </div>
        {candidates.length === 0 && (
          <p className="py-6 text-center text-sm text-gray-400">
            {data.candidates.length === 0 ? '아직 스탬프를 받은 청소년이 없습니다.' : '검색 결과가 없습니다.'}
          </p>
        )}
        <ul className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-50">
          {candidates.map(c => (
            <li key={c.participant_id} className="flex items-center gap-3 px-4 py-3">
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-gray-900">{c.name}</p>
                <p className="text-xs text-gray-500">{c.phone ? formatPhone(c.phone) : '연락처 없음'}</p>
                <p className="text-xs text-gray-400 truncate">{c.programs.join(' / ') || '프로그램 정보 없음'}</p>
              </div>
              {c.selected === 'this' ? (
                <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1.5 rounded-lg">선정됨</span>
              ) : c.selected === 'other' ? (
                <span className="text-xs font-semibold text-gray-500 bg-gray-100 px-2.5 py-1.5 rounded-lg">다른 기관 선정</span>
              ) : (
                <button
                  onClick={() => call(`select:${c.participant_id}`, { action: 'select', participant_id: c.participant_id })}
                  disabled={full || busy !== null}
                  className="text-sm font-bold px-4 py-2 rounded-lg bg-orange-500 text-white disabled:bg-gray-200 disabled:text-gray-400"
                >
                  {busy === `select:${c.participant_id}` ? '...' : '선정'}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export function EssayView({ essay }: { essay: NonNullable<GiftRecipientRow['essay']> }) {
  return (
    <div className="px-4 pb-4 pt-3 border-t border-gray-50 space-y-3 bg-gray-50/50">
      <p className="text-xs text-gray-400">
        소감문 기관: {essay.center_name} · 최종 수정 {formatDate(essay.updated_at)}
      </p>
      <div>
        <p className="text-xs font-bold text-indigo-700 mb-1">
          소감 본문{essay.essay_text ? ` · 공백 제외 ${countEssayChars(essay.essay_text)}자` : ''}
        </p>
        {essay.essay_text ? (
          <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed">{essay.essay_text}</p>
        ) : (
          <p className="text-sm text-amber-700">아직 소감 본문({ESSAY_TEXT_MIN}자 이상)을 제출하지 않았습니다.</p>
        )}
      </div>
      {ESSAY_QUESTIONS.map(q => (essay[q.key] ?? '').trim() ? (
        <div key={q.key}>
          <p className="text-xs font-bold text-gray-500 mb-1">{q.title}</p>
          <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{essay[q.key]}</p>
        </div>
      ) : null)}
      {essay.photo_url && (
        <a href={essay.photo_url} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={essay.photo_url} alt="소감문 사진" className="w-full max-h-72 object-contain rounded-xl bg-white" />
        </a>
      )}
    </div>
  )
}
