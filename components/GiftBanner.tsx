'use client'
/**
 * 홈 상단 — 기념품 대상자 배너. 대상자가 아니면 아무것도 그리지 않는다.
 * 상태는 /api/me/gift (세션 쿠키 기준)에서만 받는다 — useMyGift 훅.
 * 홈의 '소감문 쓰기' 버튼도 같은 훅으로 대상자에게만 보인다.
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { CheckCircle2, ChevronRight, Gift } from 'lucide-react'
import type { Profile } from '@/components/AuthProvider'
import { formatDeadlineMonthDay, isLateAccepting, type MyGiftStatus } from '@/lib/gift'

/** 본인 기념품 대상 상태. 불러오는 중·실패·비로그인이면 null */
export function useMyGift(profile: Profile | null): MyGiftStatus | null {
  const [gift, setGift] = useState<MyGiftStatus | null>(null)

  useEffect(() => {
    setGift(null)
    if (!profile) return
    let cancelled = false
    ;(async () => {
      try {
        let res = await fetch('/api/me/gift', { cache: 'no-store' })
        if (res.status === 401) {
          // 세션 쿠키가 없으면 저장된 로그인 정보로 한 번 재발급 (소감문 화면과 같은 방식)
          await fetch('/api/participant/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: profile.phone, birthdate: profile.birthdate }),
          }).catch(() => {})
          res = await fetch('/api/me/gift', { cache: 'no-store' })
        }
        if (!res.ok) return
        const payload = await res.json().catch(() => null)
        if (!cancelled) setGift((payload?.gift ?? null) as MyGiftStatus | null)
      } catch {
        // 배너는 부가 정보 — 실패하면 조용히 숨긴다
      }
    })()
    return () => { cancelled = true }
  }, [profile])

  return gift
}

export default function GiftBanner({ gift }: { gift: MyGiftStatus | null }) {
  if (!gift?.recipient) return null

  if (gift.submitted) {
    return (
      <Link
        href="/essay"
        className="flex items-center gap-3 rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3.5"
      >
        <CheckCircle2 size={24} className="text-emerald-600 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="font-bold text-emerald-900">소감문 제출 완료</p>
          <p className="text-xs text-emerald-700">
            {gift.closed ? '참여해 줘서 고마워요!' : isLateAccepting(gift) ? '지금도 고칠 수 있어요.' : `${formatDeadlineMonthDay(gift.deadline)}까지 고칠 수 있어요.`}
          </p>
        </div>
        <ChevronRight size={18} className="text-emerald-500" />
      </Link>
    )
  }

  if (gift.closed) {
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-gray-50 border border-gray-200 px-4 py-3.5">
        <Gift size={24} className="text-gray-400 flex-shrink-0" />
        <p className="text-sm font-semibold text-gray-600">소감문 제출 기간이 끝났어요</p>
      </div>
    )
  }

  return (
    <Link
      href="/essay"
      className="flex items-center gap-3 rounded-2xl px-4 py-4 text-white shadow-md"
      style={{ background: 'linear-gradient(135deg,#f97316,#ec4899)' }}
    >
      <Gift size={28} className="flex-shrink-0" />
      <p className="flex-1 font-bold leading-snug">
        기념품 대상자로 선정되었어요! {isLateAccepting(gift) ? '' : `${formatDeadlineMonthDay(gift.deadline)}까지 `}소감문을 제출해 주세요.
      </p>
      <ChevronRight size={20} className="flex-shrink-0" />
    </Link>
  )
}
