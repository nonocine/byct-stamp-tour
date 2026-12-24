/**
 * 브라우저용 API 호출 헬퍼.
 *
 * 참가자 기록은 서버 라우트로만 읽고 쓸 수 있으므로 세션 쿠키가 꼭 필요하다.
 *  - 관리자: 쿠키가 만료(12시간)됐는데 화면만 로그인 상태로 남아 있으면 로그인 화면으로 보낸다.
 *  - 참가자: 쿠키가 없으면 저장된 전화번호+생년월일로 한 번 다시 로그인한 뒤 재시도한다.
 */

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const ADMIN_KEY = 'byct_admin'
const AUTH_KEY = 'byct_auth_profile'

let adminExpired = false

function withJson(init?: RequestInit): RequestInit {
  const headers =
    typeof init?.body === 'string' ? { 'Content-Type': 'application/json' } : undefined
  return { cache: 'no-store', headers, ...init }
}

async function parse<T>(res: Response): Promise<T> {
  const payload = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(payload?.error ?? '요청을 처리하지 못했습니다.', res.status)
  return payload as T
}

export async function adminApi<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, withJson(init))
  if (res.status === 401 && !adminExpired) {
    adminExpired = true
    try { localStorage.removeItem(ADMIN_KEY) } catch {}
    alert('로그인 시간이 지났습니다. 다시 로그인해주세요.')
    window.location.replace('/admin/login')
  }
  return parse<T>(res)
}

/** 동시에 여러 요청이 401 을 받아도 재로그인은 한 번만 한다. */
let relogin: Promise<boolean> | null = null

function reloginParticipant(): Promise<boolean> {
  relogin ??= (async () => {
    try {
      const stored = JSON.parse(localStorage.getItem(AUTH_KEY) ?? 'null')
      if (!stored?.phone || !stored?.birthdate) return false
      const res = await fetch('/api/participant/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: stored.phone, birthdate: stored.birthdate }),
      })
      return res.ok
    } catch {
      return false
    }
  })().finally(() => { relogin = null })
  return relogin
}

export async function meApi<T = any>(url: string, init?: RequestInit): Promise<T> {
  let res = await fetch(url, withJson(init))
  if (res.status === 401 && (await reloginParticipant())) {
    res = await fetch(url, withJson(init))
  }
  return parse<T>(res)
}
