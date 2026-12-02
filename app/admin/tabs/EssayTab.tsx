'use client'
/**
 * 관리자 — 소감문 탭.
 *   센터관리자: 본인 기관으로 들어온 소감문 + 우리 기관 기념품 대상자가 다른 기관을 골라 쓴
 *              소감문(읽기 전용, "기념품 대상자 · 소감문 기관: OO" 배지) 목록·상세.
 *   슈퍼관리자: 전체 + 기관 필터, 그리고 [특별상·자료집] [문자 공지] 하위 화면.
 *
 * 우수작(is_excellent) 선정은 운영에서 내리고 기념품 대상자(기념품 대상자 탭)로 일원화했다.
 * 우수작 API(PATCH /api/admin/essays)는 남아 있지만 이 화면에서는 호출하지 않는다.
 */
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, FileText, Gift, MessageSquare, RefreshCw, Trophy } from 'lucide-react'
import { ORGANIZATIONS } from '@/lib/data'
import type { AdminUser } from '@/components/AdminProvider'
import { ESSAY_QUESTIONS, type EssayRow } from '@/lib/essay'
import { countEssayChars } from '@/lib/gift'
import { formatDate } from './shared'
import EssaySpecialPanel from './EssaySpecialPanel'
import EssaySmsPanel from './EssaySmsPanel'

type View = 'list' | 'special' | 'sms'

export default function EssayTab({ admin }: { admin: AdminUser }) {
  const isSuper = admin.role === 'super'
  const [view, setView] = useState<View>('list')

  return (
    <div className="px-4 space-y-4">
      {isSuper && (
        <div className="grid grid-cols-3 gap-2">
          {([
            ['list', '소감문 목록', FileText],
            ['special', '특별상·자료집', Trophy],
            ['sms', '문자 공지', MessageSquare],
          ] as const).map(([k, label, Icon]) => (
            <button
              key={k}
              onClick={() => setView(k)}
              className={`py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 ${view === k ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-700'}`}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
      )}

      {view === 'list' && <EssayList admin={admin} />}
      {isSuper && view === 'special' && <EssaySpecialPanel />}
      {isSuper && view === 'sms' && <EssaySmsPanel />}
    </div>
  )
}

function EssayList({ admin }: { admin: AdminUser }) {
  const isSuper = admin.role === 'super'
  const [essays, setEssays] = useState<EssayRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [centerFilter, setCenterFilter] = useState<number | 'all'>('all')
  const [openId, setOpenId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const q = new URLSearchParams()
      if (isSuper && centerFilter !== 'all') q.set('centerId', String(centerFilter))
      const res = await fetch(`/api/admin/essays?${q.toString()}`, { cache: 'no-store' })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error ?? '소감문을 불러오지 못했습니다.')
      setEssays((payload?.essays ?? []) as EssayRow[])
    } catch (e) {
      setError(e instanceof Error ? e.message : '소감문을 불러오지 못했습니다.')
      setEssays([])
    } finally {
      setLoading(false)
    }
  }, [isSuper, centerFilter])

  useEffect(() => { load() }, [load])

  const ownCount = essays.filter(e => !e.gift_other_center).length
  const giftOtherCount = essays.length - ownCount

  return (
    <div className="space-y-3">
      {/* 필터 */}
      <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-bold text-gray-900">
              {isSuper ? '전체 소감문' : `${admin.center_name ?? '우리 기관'} 소감문`}
            </p>
            <p className="text-xs text-gray-500">
              {ownCount}편
              {giftOtherCount > 0 && ` + 기념품 대상자가 다른 기관을 골라 쓴 소감문 ${giftOtherCount}편`}
              {!isSuper && ' — 참가자가 우리 기관을 골라 쓴 소감문입니다.'}
            </p>
          </div>
          <button onClick={load} className="p-2 rounded-lg bg-gray-100 text-gray-600" aria-label="새로고침">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        {isSuper && (
          <select
            value={centerFilter}
            onChange={e => setCenterFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            className="text-sm border border-gray-200 rounded-lg px-3 py-2 bg-white"
          >
            <option value="all">전체 기관</option>
            {ORGANIZATIONS.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        )}
      </div>

      {error && <p className="text-sm text-red-600 font-semibold">{error}</p>}
      {!loading && !error && essays.length === 0 && (
        <p className="py-12 text-center text-sm text-gray-400">아직 들어온 소감문이 없습니다.</p>
      )}

      {/* 목록 */}
      <ul className="space-y-2">
        {essays.map(e => {
          const open = openId === e.id
          return (
            <li key={e.id} className={`bg-white rounded-2xl border shadow-sm overflow-hidden ${e.gift_recipient ? 'border-orange-200' : 'border-gray-100'}`}>
              <button onClick={() => setOpenId(open ? null : e.id)} className="w-full flex items-center gap-3 p-4 text-left">
                {e.photo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={e.photo_url} alt="" className="w-12 h-12 rounded-lg object-cover flex-shrink-0 bg-gray-100" />
                ) : (
                  <div className="w-12 h-12 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0">
                    <FileText size={18} className="text-gray-300" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <p className="font-bold text-gray-900">{e.participant_name}</p>
                    {e.gift_recipient && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-bold bg-orange-100 text-orange-800 px-1.5 py-0.5 rounded">
                        <Gift size={11} />
                        {e.gift_other_center ? `기념품 대상자 · 소감문 기관: ${e.center_name}` : '기념품 대상자'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 truncate">
                    {isSuper && `${e.center_name} · `}{formatDate(e.updated_at ?? e.created_at)} · {e.q_activity.slice(0, 40)}
                  </p>
                </div>
                {open ? <ChevronUp size={18} className="text-gray-400" /> : <ChevronDown size={18} className="text-gray-400" />}
              </button>

              {open && (
                <div className="px-4 pb-4 space-y-4 border-t border-gray-50 pt-4">
                  {e.photo_url && (
                    <a href={e.photo_url} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={e.photo_url} alt={`${e.participant_name} 사진`} className="w-full max-h-96 object-contain rounded-xl bg-gray-50" />
                    </a>
                  )}
                  {e.essay_text && (
                    <div>
                      <p className="text-xs font-bold text-indigo-700 mb-1">소감 본문 · 공백 제외 {countEssayChars(e.essay_text)}자</p>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed">{e.essay_text}</p>
                    </div>
                  )}
                  {ESSAY_QUESTIONS.map(q => (e[q.key] ?? '').trim() ? (
                    <div key={q.key}>
                      <p className="text-xs font-bold text-indigo-700 mb-1">{q.title}</p>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed">{e[q.key]}</p>
                    </div>
                  ) : null)}
                  <p className="text-xs text-gray-400">
                    작성 {formatDate(e.created_at)}
                    {e.gift_other_center && ' · 다른 기관을 골라 쓴 소감문이라 읽기만 할 수 있습니다.'}
                  </p>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
