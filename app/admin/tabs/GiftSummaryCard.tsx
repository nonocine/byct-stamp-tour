'use client'
/**
 * 관리자 대시보드 맨 위 — 기념품 카드.
 *   센터관리자: 우리 기관 숫자, 누르면 '기념품 대상자' 탭.
 *   슈퍼관리자: 전체 합계, 누르면 '기념품 현황' 탭.
 * 숫자는 /api/admin/gifts/summary (서버가 기관을 세션으로 강제) 에서만 받는다.
 */
import { useEffect, useState } from 'react'
import { ChevronRight, Gift } from 'lucide-react'
import { dDayLabel, isLateAccepting, type GiftSummary } from '@/lib/gift'

export default function GiftSummaryCard({ onOpen }: { onOpen: () => void }) {
  const [summary, setSummary] = useState<GiftSummary | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/gifts/summary', { cache: 'no-store' })
      .then(async res => {
        const payload = await res.json().catch(() => null)
        if (cancelled) return
        if (!res.ok || !payload?.summary) { setError(true); return }
        setSummary(payload.summary as GiftSummary)
      })
      .catch(() => { if (!cancelled) setError(true) })
    return () => { cancelled = true }
  }, [])

  if (error && !summary) return null

  const s = summary
  const title = s?.scope === 'all' ? '기념품 전체 현황' : `${s?.center_name ?? '우리 기관'} 기념품`
  const items = s
    ? [
        `기념품 배정 ${s.quantity}개`,
        `선정 ${s.selected}명`,
        `소감문 제출 ${s.submitted}명`,
        `수령 ${s.delivered}명`,
        s.closed ? '마감 종료' : isLateAccepting(s) ? '추가 접수 중' : `마감 ${dDayLabel(s.deadline)}`,
      ]
    : []

  return (
    <div className="px-4 mb-4">
      <button
        onClick={onOpen}
        className="w-full flex items-center gap-3 rounded-2xl px-4 py-3.5 text-left text-white shadow-md"
        style={{ background: 'linear-gradient(135deg,#f97316,#ec4899)' }}
      >
        <Gift size={26} className="flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold text-white/85">{s ? title : '기념품'}</p>
          {s ? (
            <p className="font-bold leading-snug text-sm sm:text-base">{items.join(' · ')}</p>
          ) : (
            <p className="text-sm text-white/80">불러오는 중...</p>
          )}
        </div>
        <ChevronRight size={20} className="flex-shrink-0" />
      </button>
    </div>
  )
}
