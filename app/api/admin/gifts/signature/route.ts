/**
 * 관리자 — 기념품 수령 서명 (서명하고 전달 완료 / 서명 보기 / 전달 완료 해제).
 *
 * 인증: byct_admin_session 쿠키. 선정 행의 center_id 로 canAccessCenter 확인 —
 *   센터관리자는 본인 기관 대상자만, 슈퍼관리자는 전체.
 * 서명 이미지는 비공개 버킷 gift-signatures 의 '{center_id}/{recipient_id}.png' (service_role 만 접근).
 * 화면에는 짧은 유효시간의 signed URL 만 내려준다.
 *
 * DB CHECK: delivered_at 이 있으려면 signature_path·receiver_name(빈칸 불가)이 있어야 한다.
 * 그래서 업로드가 끝난 뒤에만 한 번의 UPDATE 로 서명·수령인·전달 완료를 같이 저장한다.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabaseAdmin'
import { canAccessCenter, readAdminSession, type AdminSession } from '@/lib/adminSession'
import { RECEIVER_NAME_MAX, SIGNATURE_BUCKET, SIGNATURE_MAX_BYTES, signaturePath } from '@/lib/gift'
import { adminName } from '@/lib/giftServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** signed URL 유효시간(초) */
const SIGNED_URL_TTL = 120
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

type Rec = { id: string; center_id: number; delivered_at: string | null; signature_path: string | null }

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status })
}

/** 선정 행을 읽고 기관 권한을 확인한다. 실패면 응답을 돌려준다. */
async function loadRecipient(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  session: AdminSession,
  id: string,
): Promise<Rec | NextResponse> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, '대상을 찾을 수 없습니다.')
  const { data, error } = await supabase
    .from('gift_recipients')
    .select('id, center_id, delivered_at, signature_path')
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return fail(404, '이미 취소되었거나 없는 선정입니다. 새로고침해 주세요.')
  if (!canAccessCenter(session, data.center_id)) return fail(403, '우리 기관에서 선정한 청소년만 관리할 수 있습니다.')
  return data as Rec
}

/** GET /api/admin/gifts/signature?id= → { url } (짧은 유효시간 signed URL) */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return fail(401, '권한이 없습니다. 다시 로그인해주세요.')
  try {
    const supabase = getSupabaseAdmin()
    const rec = await loadRecipient(supabase, session, req.nextUrl.searchParams.get('id') ?? '')
    if (rec instanceof NextResponse) return rec
    if (!rec.signature_path) return fail(404, '저장된 서명이 없습니다.')
    const { data, error } = await supabase.storage.from(SIGNATURE_BUCKET).createSignedUrl(rec.signature_path, SIGNED_URL_TTL)
    if (error || !data?.signedUrl) throw new Error(error?.message ?? 'signed URL 생성 실패')
    return NextResponse.json({ url: data.signedUrl, expires_in: SIGNED_URL_TTL })
  } catch (e: any) {
    console.error('[admin/gifts/signature] 조회 실패:', e?.message)
    return fail(500, '서명을 불러오지 못했습니다.')
  }
}

/**
 * POST /api/admin/gifts/signature (multipart/form-data)
 *   id, receiver_name, signature (image/png, 1MB 이하)
 * 업로드 성공 → 같은 요청에서 receiver_name·signature_path·signed_at·delivered_at·delivered_by 저장.
 * 업로드가 실패하면 전달 완료로 바꾸지 않는다.
 */
export async function POST(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return fail(401, '권한이 없습니다. 다시 로그인해주세요.')

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return fail(400, '잘못된 요청입니다.')
  }
  const id = String(form.get('id') ?? '')
  const receiverName = String(form.get('receiver_name') ?? '').trim()
  if (!receiverName) return fail(400, '수령인 이름을 입력해 주세요.')
  if (receiverName.length > RECEIVER_NAME_MAX) return fail(400, `수령인 이름은 ${RECEIVER_NAME_MAX}자까지 쓸 수 있어요.`)

  const file = form.get('signature')
  if (!file || typeof file === 'string' || file.size === 0) return fail(400, '서명을 해 주세요.')
  if (file.size > SIGNATURE_MAX_BYTES) return fail(400, '서명 이미지가 너무 큽니다. 지우고 다시 서명해 주세요.')
  const buffer = Buffer.from(await file.arrayBuffer())
  if (buffer.length < PNG_MAGIC.length || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return fail(400, '서명 이미지 형식이 올바르지 않습니다.')
  }

  try {
    const supabase = getSupabaseAdmin()
    const rec = await loadRecipient(supabase, session, id)
    if (rec instanceof NextResponse) return rec
    if (rec.delivered_at) return fail(409, '이미 수령 서명을 받은 청소년입니다. 새로고침해 주세요.')

    const path = signaturePath(rec.center_id, rec.id)
    const { error: upErr } = await supabase.storage
      .from(SIGNATURE_BUCKET)
      .upload(path, buffer, { contentType: 'image/png', upsert: true })
    if (upErr) {
      console.error('[admin/gifts/signature] 업로드 실패:', upErr.message)
      return fail(500, '서명을 저장하지 못했어요. 전달 완료로 바뀌지 않았습니다. 다시 시도해 주세요.')
    }

    const now = new Date().toISOString()
    const { data, error } = await supabase
      .from('gift_recipients')
      .update({
        receiver_name: receiverName,
        signature_path: path,
        signed_at: now,
        delivered_at: now,
        delivered_by: await adminName(supabase, session.id),
      })
      .eq('id', rec.id)
      .is('delivered_at', null)
      .select('id, receiver_name, signed_at, delivered_at, delivered_by')
    if (error || !data?.length) {
      // 저장이 안 됐으면 방금 올린 파일도 남기지 않는다 (이미 다른 요청이 완료한 경우는 그 파일을 지우면 안 되므로 제외)
      if (error) await supabase.storage.from(SIGNATURE_BUCKET).remove([path]).then(() => {}, () => {})
      if (error) throw new Error(error.message)
      return fail(409, '이미 수령 서명을 받은 청소년입니다. 새로고침해 주세요.')
    }
    return NextResponse.json({ ok: true, recipient: data[0] })
  } catch (e: any) {
    console.error('[admin/gifts/signature] 저장 실패:', e?.message)
    return fail(500, '저장하지 못했습니다. 잠시 후 다시 시도해주세요.')
  }
}

/**
 * DELETE /api/admin/gifts/signature?id= — 전달 완료 해제.
 * delivered_at·delivered_by·signed_at·receiver_name·signature_path 를 비우고 서명 파일을 지운다.
 */
export async function DELETE(req: NextRequest) {
  const session = readAdminSession(req)
  if (!session) return fail(401, '권한이 없습니다. 다시 로그인해주세요.')
  try {
    const supabase = getSupabaseAdmin()
    const rec = await loadRecipient(supabase, session, req.nextUrl.searchParams.get('id') ?? '')
    if (rec instanceof NextResponse) return rec

    const { error } = await supabase
      .from('gift_recipients')
      .update({ delivered_at: null, delivered_by: null, signed_at: null, receiver_name: null, signature_path: null })
      .eq('id', rec.id)
    if (error) throw new Error(error.message)

    const path = rec.signature_path ?? signaturePath(rec.center_id, rec.id)
    const { error: rmErr } = await supabase.storage.from(SIGNATURE_BUCKET).remove([path])
    if (rmErr) console.error('[admin/gifts/signature] 서명 파일 삭제 실패:', rmErr.message)
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    console.error('[admin/gifts/signature] 해제 실패:', e?.message)
    return fail(500, '전달 완료를 해제하지 못했습니다. 잠시 후 다시 시도해주세요.')
  }
}
