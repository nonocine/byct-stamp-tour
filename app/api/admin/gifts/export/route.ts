/**
 * 슈퍼관리자 전용 — 기념품 대상자 엑셀용 전체 명단 (연락처·소감문 포함).
 * 인증: readSuperAdminSession. 엑셀 파일은 화면(xlsx)에서 만든다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { readSuperAdminSession } from '@/lib/adminSession'
import { loadGiftExport } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  if (!readSuperAdminSession(req)) {
    return NextResponse.json({ error: '슈퍼관리자만 내려받을 수 있습니다.' }, { status: 401 })
  }
  try {
    return NextResponse.json({ rows: await loadGiftExport(getSupabaseAdmin()) })
  } catch (e: any) {
    console.error('[admin/gifts/export] 조회 실패:', e?.message)
    return NextResponse.json({ error: '명단을 불러오지 못했습니다.' }, { status: 500 })
  }
}
