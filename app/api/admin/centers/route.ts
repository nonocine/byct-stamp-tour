/** 기관 신청 링크 저장. 센터관리자는 본인 기관만. (읽기는 공개 — 브라우저가 직접 읽는다) */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession } from '@/lib/adminSession'
import { ORGANIZATIONS } from '@/lib/data'
import { badRequest, forbidden, serverError, unauthorized } from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** PUT — body: { centerId, program_url } (빈 값이면 링크 삭제) */
export async function PUT(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const body = await req.json().catch(() => null)
  const org = ORGANIZATIONS.find(o => o.id === Number(body?.centerId))
  if (!org) return badRequest('기관 정보가 올바르지 않습니다.')
  if (!canAccessCenter(session, org.id)) return forbidden()

  const url = typeof body?.program_url === 'string' ? body.program_url.trim() : ''
  // 참가자 화면에서 링크로 열리므로 javascript: 같은 주소는 막는다
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:\/\//i.test(url)) {
    return badRequest('http:// 또는 https:// 로 시작하는 주소만 저장할 수 있습니다.')
  }

  try {
    const { error } = await getSupabaseAdmin().from('centers').upsert({
      id: org.id,
      name: org.name,
      program_url: url || null,
      updated_at: new Date().toISOString(),
    })
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (e) {
    return serverError('admin/centers', e, '링크를 저장하지 못했습니다.')
  }
}
