'use client'
/**
 * 기념품 수령 서명 — 담당자 폰에서 받는 손가락 서명 창 + 저장된 서명 보기.
 *
 * 서명란: touch-action:none 으로 서명하는 동안 화면이 스크롤되지 않고,
 *         devicePixelRatio 에 맞춰 캔버스 해상도를 키워 선명하게 그린다. 배경은 흰색으로 채워 PNG 로 저장.
 * 저장·조회는 모두 /api/admin/gifts/signature (서버가 기관 권한 확인, 비공개 버킷, signed URL).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Eraser, Loader2, PenLine, X } from 'lucide-react'
import { RECEIVER_NAME_MAX, SIGNATURE_MAX_BYTES } from '@/lib/gift'

const INK = '#111827'
const LINE_WIDTH = 2.6

function toBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png'))
}

/** 흰 배경 PNG. 1MB 를 넘으면(고해상도 기기) 화면 크기 해상도로 줄여 다시 만든다. */
async function exportPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const blob = await toBlob(canvas)
  if (!blob || blob.size <= SIGNATURE_MAX_BYTES) return blob
  const w = Math.max(1, Math.round(canvas.clientWidth))
  const h = Math.max(1, Math.round(canvas.clientHeight))
  const small = document.createElement('canvas')
  small.width = w
  small.height = h
  const ctx = small.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(canvas, 0, 0, w, h)
  const b2 = await toBlob(small)
  return b2 && b2.size <= SIGNATURE_MAX_BYTES ? b2 : null
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 space-y-4 max-h-[95vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}

/** 수령 서명 받기 창 */
export function SignatureModal({
  recipientId,
  childName,
  onClose,
  onSaved,
}: {
  recipientId: string
  childName: string
  onClose: () => void
  onSaved: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [hasInk, setHasInk] = useState(false)
  const [receiver, setReceiver] = useState(childName)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** 캔버스를 화면 크기 × devicePixelRatio 로 맞추고 흰 배경으로 지운다 */
  const reset = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const rect = canvas.getBoundingClientRect()
    canvas.width = Math.max(1, Math.round(rect.width * dpr))
    canvas.height = Math.max(1, Math.round(rect.height * dpr))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, rect.width, rect.height)
    ctx.strokeStyle = INK
    ctx.fillStyle = INK
    ctx.lineWidth = LINE_WIDTH
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    drawing.current = false
    last.current = null
    setHasInk(false)
  }, [])

  useEffect(() => {
    reset()
    // 화면 회전·크기 변경 시 해상도가 어긋나므로 새로 맞춘다(그린 서명은 지워짐)
    window.addEventListener('resize', reset)
    return () => window.removeEventListener('resize', reset)
  }, [reset])

  function point(e: React.PointerEvent<HTMLCanvasElement> | PointerEvent) {
    const rect = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  function onDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.preventDefault()
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    canvas.setPointerCapture(e.pointerId)
    drawing.current = true
    const p = point(e)
    last.current = p
    ctx.beginPath()
    ctx.arc(p.x, p.y, LINE_WIDTH / 2, 0, Math.PI * 2)
    ctx.fill()
    setHasInk(true)
  }

  function onMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    e.preventDefault()
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx || !last.current) return
    const events = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : []
    const pts = (events.length ? events : [e.nativeEvent]).map(point)
    ctx.beginPath()
    ctx.moveTo(last.current.x, last.current.y)
    for (const p of pts) ctx.lineTo(p.x, p.y)
    ctx.stroke()
    last.current = pts[pts.length - 1]
  }

  function onUp() {
    drawing.current = false
    last.current = null
  }

  const canSubmit = hasInk && receiver.trim().length > 0 && !saving

  async function submit() {
    const canvas = canvasRef.current
    if (!canvas || !canSubmit) return
    setSaving(true)
    setError(null)
    try {
      const blob = await exportPng(canvas)
      if (!blob) throw new Error('서명 이미지를 만들지 못했어요. 지우고 다시 서명해 주세요.')
      const fd = new FormData()
      fd.set('id', recipientId)
      fd.set('receiver_name', receiver.trim())
      fd.set('signature', blob, 'signature.png')
      const res = await fetch('/api/admin/gifts/signature', { method: 'POST', body: fd })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error ?? '저장하지 못했습니다.')
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : '네트워크 오류가 발생했습니다.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal onClose={() => { if (!saving) onClose() }}>
      <div className="flex items-center justify-between">
        <p className="font-bold text-gray-900 flex items-center gap-1.5">
          <PenLine size={17} className="text-orange-500" /> {childName} 기념품 수령 서명
        </p>
        <button onClick={onClose} disabled={saving} className="p-1.5 rounded-lg text-gray-400" aria-label="닫기">
          <X size={18} />
        </button>
      </div>

      <label className="block space-y-1">
        <span className="text-sm font-semibold text-gray-700">수령인 이름</span>
        <input
          value={receiver}
          onChange={e => setReceiver(e.target.value)}
          maxLength={RECEIVER_NAME_MAX}
          className="w-full text-base border border-gray-200 rounded-xl px-3 py-2.5"
        />
        <span className="block text-xs text-gray-400">보호자가 받으면 보호자 이름으로 고쳐 주세요.</span>
      </label>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-700">서명</span>
          <button
            onClick={reset}
            disabled={saving}
            className="flex items-center gap-1 text-xs font-semibold text-gray-600 bg-gray-100 px-2.5 py-1.5 rounded-lg"
          >
            <Eraser size={13} /> 지우기
          </button>
        </div>
        <div className="relative">
          <canvas
            ref={canvasRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            style={{ touchAction: 'none' }}
            className="block w-full h-52 rounded-2xl border-2 border-dashed border-gray-300 bg-white select-none"
          />
          {!hasInk && (
            <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-gray-300">
              여기에 손가락으로 서명해 주세요
            </p>
          )}
        </div>
      </div>

      {error && <p className="text-sm font-semibold text-red-600">{error}</p>}

      <button
        onClick={submit}
        disabled={!canSubmit}
        className="w-full py-3.5 rounded-xl bg-orange-500 text-white font-bold flex items-center justify-center gap-2 disabled:bg-gray-200 disabled:text-gray-400"
      >
        {saving && <Loader2 size={16} className="animate-spin" />}
        서명하고 전달 완료
      </button>
    </Modal>
  )
}

/** 저장된 서명 보기 — 누를 때마다 서버에서 짧은 유효시간 signed URL 을 받아 연다 */
export function SignatureViewButton({ recipientId, label = '서명 보기' }: { recipientId: string; label?: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function open() {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/gifts/signature?id=${encodeURIComponent(recipientId)}`, { cache: 'no-store' })
      const payload = await res.json().catch(() => null)
      if (!res.ok || !payload?.url) throw new Error(payload?.error ?? '서명을 불러오지 못했습니다.')
      setUrl(payload.url as string)
    } catch (e) {
      alert(e instanceof Error ? e.message : '서명을 불러오지 못했습니다.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <button
        onClick={open}
        disabled={loading}
        className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 bg-indigo-50 px-2.5 py-1.5 rounded-lg disabled:opacity-50"
      >
        {loading ? <Loader2 size={12} className="animate-spin" /> : <PenLine size={12} />} {label}
      </button>
      {url && (
        <Modal onClose={() => setUrl(null)}>
          <div className="flex items-center justify-between">
            <p className="font-bold text-gray-900">수령 서명</p>
            <button onClick={() => setUrl(null)} className="p-1.5 rounded-lg text-gray-400" aria-label="닫기">
              <X size={18} />
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="수령 서명" className="w-full rounded-2xl border border-gray-200 bg-white" />
          <p className="text-xs text-gray-400">보안을 위해 잠시 뒤 이 주소는 만료돼요. 다시 보려면 &quot;서명 보기&quot;를 눌러 주세요.</p>
        </Modal>
      )}
    </>
  )
}
