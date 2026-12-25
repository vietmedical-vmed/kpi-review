// Edge Function: đăng nhập KPI bằng tài khoản DÙNG CHUNG của DA project.
// Xác thực mật khẩu theo đúng scheme SHA-256 của DA, rồi cấp JWT (ES256, ký bằng
// khoá riêng của KPI) có claim "username" để RLS nhận diện người dùng.
//
// Deploy:  supabase functions deploy login --no-verify-jwt
// Secrets: KPI_SIGNING_JWK = khoá ES256 dạng JWK (có phần bí mật "d"), đã nhập vào
//   Project Settings > JWT Keys và không ở trạng thái Revoked. Ai có khoá này tạo được token mọi quyền.
//   (SUPABASE_URL và SUPABASE_SERVICE_ROLE_KEY được Supabase cấp tự động)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { create, getNumericDate } from 'https://deno.land/x/djwt@v3.0.2/mod.ts'
import { ghiLanThu, layIp, LOI_KHOA } from './gioi_han.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

// sha256 → chuỗi hex thường (khớp sha256Hex của DA)
async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Đọc khoá ký từ secret. kid phải trùng với khoá đã nhập trên Supabase thì PostgREST mới nhận token.
async function docKhoaKy(): Promise<{ kid: string; key: CryptoKey }> {
  const { kty, crv, x, y, d, kid } = JSON.parse(Deno.env.get('KPI_SIGNING_JWK') ?? '')
  if (!kid) throw new Error('JWK thiếu kid')
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty, crv, x, y, d },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  )
  return { kid, key }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let username = ''
  let password = ''
  try {
    const body = await req.json()
    username = (body.username ?? '').trim()
    password = body.password ?? ''
  } catch {
    return json({ error: 'Body không hợp lệ' }, 400)
  }
  if (!username || !password) {
    return json({ error: 'Thiếu tên đăng nhập hoặc mật khẩu' }, 400)
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    (Deno.env.get('SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))!,
    { auth: { persistSession: false } }
  )

  const lanThu = await ghiLanThu(supabase, username, layIp(req))
  if (lanThu.khoa) return json({ error: LOI_KHOA }, 429)

  const { data: user } = await supabase
    .schema('shared').from('users')
    .select('*')
    .eq('username', username)
    .maybeSingle()

  const fail = async () => {
    await delay(400) // chống dò mật khẩu (giống DA)
    return json({ error: 'Tài khoản hoặc mật khẩu không đúng' }, 401)
  }

  if (!user || !user.password_hash || user.active === false) return fail()

  // Khớp đúng logic DA: salt ? sha256(salt + ":" + pw) : sha256(pw)
  const toHash = user.salt ? `${user.salt}:${password}` : password
  const computed = await sha256Hex(toHash)
  if (computed !== user.password_hash) return fail()
  await lanThu.xoa()

  // ---- Cấp JWT để PostgREST nhận: ký ES256, Supabase kiểm bằng khoá công khai cùng kid ----
  let khoa
  try {
    khoa = await docKhoaKy()
  } catch {
    // Không ghi chi tiết lỗi: thông báo của JSON.parse có thể lộ một phần khoá
    console.error('KPI_SIGNING_JWK thiếu hoặc sai định dạng')
    return json({ error: 'Server thiếu khoá ký KPI_SIGNING_JWK' }, 500)
  }

  const token = await create(
    { alg: 'ES256', typ: 'JWT', kid: khoa.kid },
    {
      role: 'authenticated',
      aud: 'authenticated',
      sub: user.username,
      username: user.username,
      iat: getNumericDate(0),
      exp: getNumericDate(60 * 60 * 12), // 12 giờ
    },
    khoa.key
  )

  return json({
    token,
    profile: {
      username: user.username,
      ho_va_ten: user.ho_va_ten ?? '',
      da_role: user.role ?? '',
      mien: user.mien ?? '',
      bu: user.bu ?? '',
    },
  })
})
