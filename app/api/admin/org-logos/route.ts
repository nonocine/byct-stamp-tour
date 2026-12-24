/** 기관 로고 업로드 — org-logos 버킷(공개) + organization_logos 반영. 센터관리자는 본인 기관만. */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession } from '@/lib/adminSession'
import { ORGANIZATIONS } from '@/lib/data'
import { UploadError, readUpload, safeExtension } from '@/lib/storageServer'
import { badRequest, forbidden, serverError, unauthorized } from '@/lib/recordsServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const BUCKET = 'org-logos'
/** Vercel 요청 본문 한도(4.5MB)보다 작게. */
const MAX_BYTES = 4 * 1024 * 1024

/** POST — FormData: orgId, file */
export async function POST(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return unauthorized()

  const form = await req.formData().catch(() => null)
  if (!form) return badRequest('업로드 형식이 올바르지 않습니다.')
  const orgId = Number(form.get('orgId'))
  if (!ORGANIZATIONS.some(o => o.id === orgId)) return badRequest('기관 정보가 올바르지 않습니다.')
  if (!canAccessCenter(session, orgId)) return forbidden()

  try {
    const upload = await readUpload(form, 'file', { maxBytes: MAX_BYTES, allowed: ['image/'] })
    const supabase = getSupabaseAdmin()

    const path = `${orgId}-${Date.now()}.${safeExtension(upload.filename, 'png')}`
    const { error: upErr } = await supabase.storage
      .from(BUCKET)
      .upload(path, upload.buffer, { cacheControl: '3600', upsert: false, contentType: upload.contentType })
    if (upErr) throw upErr

    const logoUrl = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
    const { error } = await supabase
      .from('organization_logos')
      .upsert({ center_id: orgId, logo_url: logoUrl }, { onConflict: 'center_id' })
    if (error) throw error

    return NextResponse.json({ logo_url: logoUrl })
  } catch (e) {
    if (e instanceof UploadError) return NextResponse.json({ error: e.message }, { status: e.status })
    return serverError('admin/org-logos', e, '로고를 저장하지 못했습니다.')
  }
}
