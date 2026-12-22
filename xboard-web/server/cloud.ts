import { randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'
import { notifyFeishuUserRegister } from './feishu'
import { sendVerifyCode } from './mail'
import { FREE_PLAN } from './membership'
import { handlePublicSoftVersions } from './soft_versions'
import {
  checkRateLimit,
  extractClientIp,
  generateSalt,
  generateVerifyCode,
  hashPassword,
  isLegacyHash,
  passwordOk,
  resolveCorsOrigin,
  sha256Hex,
} from './security'

export interface CloudReq {
  socket?: { remoteAddress?: string }
  url?: string
  method?: string
  headers: { [key: string]: string | string[] | undefined }
  on: (event: string, cb: (...args: Buffer[]) => void) => void
}

export interface CloudRes {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (body?: string) => void
}

const SESSION_DAYS = 30
const MAX_CODE_ATTEMPTS = 5
const PUBLIC_URL = (process.env.XB_PUBLIC_URL || 'https://xboard.com.cn').replace(/\/$/, '')

import { getTunnelPool } from './tunnel_domains'

function send(res: CloudRes, status: number, data: unknown, req?: CloudReq) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const origin = req ? resolveCorsOrigin(req.headers.origin) : ''
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.end(JSON.stringify(data))
}

function header(req: CloudReq, name: string): string {
  const val = req.headers[name.toLowerCase()]
  return Array.isArray(val) ? val[0] || '' : val || ''
}

function bearerToken(req: CloudReq): string {
  const raw = header(req, 'authorization').trim()
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : ''
}

function readBody(req: CloudReq, limitBytes = 20 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limitBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      } catch {
        reject(Object.assign(new Error('请求格式不正确'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function validateEmail(raw: unknown): string {
  const email = String(raw || '').trim().toLowerCase()
  const at = email.indexOf('@')
  if (at <= 0 || email.indexOf('@', at + 1) >= 0) {
    throw Object.assign(new Error('请输入有效邮箱'), { status: 400 })
  }
  const host = email.slice(at + 1)
  if (!host.includes('.') || email.length < 6 || email.length > 120 || !/^[a-z0-9@._+-]+$/.test(email)) {
    throw Object.assign(new Error('请输入有效邮箱'), { status: 400 })
  }
  return email
}


function sessionDeviceId(token: string): string {
  return sha256Hex(token).slice(0, 16)
}

function parseVersion(value: string): number[] {
  return value
    .trim()
    .replace(/^[vV]/, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((p) => Number(p) || 0)
}

function versionNewer(remote: string, local: string): boolean {
  const a = parseVersion(remote)
  const b = parseVersion(local)
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

export async function ensureCloudSchema(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_sync_state (
    user_id BIGINT PRIMARY KEY, marker MEDIUMTEXT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`ALTER TABLE xb_sessions ADD COLUMN device_name VARCHAR(120) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_sessions ADD COLUMN platform VARCHAR(32) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_sessions ADD COLUMN last_seen DATETIME DEFAULT NULL`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_sessions ADD COLUMN ip VARCHAR(64) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_sessions ADD COLUMN location VARCHAR(120) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_email_codes ADD COLUMN attempts INT NOT NULL DEFAULT 0`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_releases ADD COLUMN sha256 VARCHAR(64) DEFAULT ''`).catch(() => undefined)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_login_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    action VARCHAR(32) NOT NULL DEFAULT 'login',
    device_name VARCHAR(120) DEFAULT '',
    platform VARCHAR(32) DEFAULT '',
    ip VARCHAR(64) DEFAULT '',
    location VARCHAR(120) DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_login_logs_user_time (user_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => undefined)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_notes (
    id VARCHAR(64) NOT NULL,
    user_id BIGINT NOT NULL,
    title VARCHAR(200) NOT NULL DEFAULT '',
    content MEDIUMTEXT,
    pinned TINYINT(1) NOT NULL DEFAULT 0,
    deleted TINYINT(1) NOT NULL DEFAULT 0,
    updated_ms BIGINT NOT NULL,
    kind VARCHAR(24) NOT NULL DEFAULT 'markdown',
    parent_id VARCHAR(64) NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, id),
    INDEX idx_notes_user_time (user_id, updated_ms)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`ALTER TABLE xb_notes ADD COLUMN kind VARCHAR(24) NOT NULL DEFAULT 'markdown'`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_notes ADD COLUMN parent_id VARCHAR(64) NOT NULL DEFAULT ''`).catch(() => undefined)
}

async function consumeEmailCode(pool: mysql.Pool, email: string, code: string, purpose: 'register' | 'reset') {
  const trimmed = code.trim()
  if (!/^\d{4,6}$/.test(trimmed)) {
    throw Object.assign(new Error('请输入有效验证码'), { status: 400 })
  }
  const [latestRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT id, code_hash, attempts
     FROM xb_email_codes
     WHERE email = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1`,
    [email, purpose],
  )
  const latest = latestRows[0]
  if (!latest) {
    throw Object.assign(new Error('验证码不正确或已过期'), { status: 400 })
  }
  if (Number(latest.attempts || 0) >= MAX_CODE_ATTEMPTS) {
    await pool.query(`UPDATE xb_email_codes SET used_at = NOW() WHERE id = ?`, [latest.id])
    throw Object.assign(new Error('验证码尝试次数过多，请重新获取'), { status: 400 })
  }
  const expected = sha256Hex(`${email}:${trimmed}`)
  if (String(latest.code_hash) !== expected) {
    await pool.query(`UPDATE xb_email_codes SET attempts = attempts + 1 WHERE id = ?`, [latest.id])
    throw Object.assign(new Error('验证码不正确或已过期'), { status: 400 })
  }
  await pool.query(`UPDATE xb_email_codes SET used_at = NOW() WHERE id = ?`, [latest.id])
}

async function recordLoginLog(
  pool: mysql.Pool,
  userId: number,
  action: string,
  deviceName: string,
  platform: string,
  ip: string,
  location = '',
) {
  await pool
    .query(
      `INSERT INTO xb_login_logs (user_id, action, device_name, platform, ip, location)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        userId,
        action.slice(0, 32),
        deviceName.trim().slice(0, 120),
        platform.trim().slice(0, 32),
        ip.trim().slice(0, 64),
        location.trim().slice(0, 120),
      ],
    )
    .catch(() => undefined)
}

async function createSession(
  pool: mysql.Pool,
  userId: number,
  deviceName: string,
  platform: string,
  ip = '',
  location = '',
): Promise<string> {
  const token = randomUUID()
  const safeName = deviceName.trim().slice(0, 120)
  const safePlat = platform.trim().slice(0, 32)
  await pool.query(
    `INSERT INTO xb_sessions (token, user_id, device_name, platform, ip, location, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, NOW())`,
    [token, userId, safeName, safePlat, ip.trim().slice(0, 64), location.trim().slice(0, 120)],
  )
  return token
}

async function requireUser(pool: mysql.Pool, req: CloudReq) {
  const token = bearerToken(req)
  if (!token) throw Object.assign(new Error('登录已失效，请重新登录'), { status: 401 })
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT u.id, u.username, u.nickname, u.role, u.status
     FROM xb_sessions s
     JOIN xb_users u ON u.id = s.user_id
     WHERE s.token = ?
       AND IFNULL(s.last_seen, s.created_at) > DATE_SUB(NOW(), INTERVAL ? DAY)
     LIMIT 1`,
    [token, SESSION_DAYS],
  )
  const user = rows[0]
  if (!user) throw Object.assign(new Error('登录已失效，请重新登录'), { status: 401 })
  if (String(user.status || 'active') === 'disabled') {
    throw Object.assign(new Error('账号已停用'), { status: 403 })
  }
  return {
    token,
    id: Number(user.id),
    username: String(user.username),
    nickname: user.nickname ? String(user.nickname) : null,
    role: String(user.role || 'user'),
  }
}

async function touchSession(pool: mysql.Pool, token: string, deviceName?: string, platform?: string, ip?: string) {
  const name = String(deviceName || '').trim().slice(0, 120)
  const plat = String(platform || '').trim().slice(0, 32)
  const safeIp = String(ip || '').trim().slice(0, 64)
  await pool
    .query(
      `UPDATE xb_sessions
       SET last_seen = NOW(),
           device_name = IF(device_name IS NULL OR device_name = '', ?, device_name),
           platform = IF(platform IS NULL OR platform = '', ?, platform),
           ip = IF(? <> '', ?, ip)
       WHERE token = ?`,
      [name, plat, safeIp, safeIp, token],
    )
    .catch(() => undefined)
}

const freeAccess = {
  plan_slug: FREE_PLAN.slug,
  plan_name: FREE_PLAN.name,
  plan_expires_at: null,
  dev_conn_limit: FREE_PLAN.devConnLimit,
  ops_conn_limit: FREE_PLAN.opsConnLimit,
  device_limit: FREE_PLAN.deviceLimit,
  storage_mb: FREE_PLAN.storageMb,
}

function buildCloudUser(id: number, username: string, nickname: string | null, token: string) {
  return { id, username, nickname, token, ...freeAccess }
}

export async function routeCloud(
  pool: mysql.Pool,
  req: CloudReq,
  res: CloudRes,
  path: string,
  method: string,
  query: URLSearchParams,
  registrationMode: 'confirm' | 'email' = 'email',
): Promise<boolean> {
  const legacyRegister = path === '/api/auth/register'
  if (!path.startsWith('/api/cloud/') && !legacyRegister) return false

  const ip = extractClientIp(req.headers, req.socket?.remoteAddress)
  if (method === 'POST' && path === '/api/cloud/auth/send-code') {
    if (!checkRateLimit(`cloud-code:${ip}`, 5, 10 * 60 * 1000)) {
      send(res, 429, { message: '验证码发送过于频繁，请稍后再试' }, req)
      return true
    }
    const body = await readBody(req)
    const email = validateEmail(body.email)
    const purpose = body.purpose
    if (purpose !== 'reset' && !(purpose === 'register' && registrationMode === 'email')) {
      send(res, 400, { message: '当前环境不支持该验证码用途' }, req)
      return true
    }
    const [exists] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id FROM xb_users WHERE email = ? OR username = ? LIMIT 1`,
      [email, email],
    )
    if (purpose === 'register' && exists.length) {
      send(res, 400, { message: '该邮箱已注册，请直接登录' }, req)
      return true
    }
    if (purpose === 'reset' && !exists.length) {
      send(res, 400, { message: '该邮箱尚未注册' })
      return true
    }
    const [recent] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id FROM xb_email_codes
       WHERE email = ? AND purpose = ? AND created_at > DATE_SUB(NOW(), INTERVAL 60 SECOND)
       ORDER BY id DESC LIMIT 1`,
      [email, purpose],
    )
    if (recent.length) {
      send(res, 429, { message: '发送太频繁，请稍后再试' })
      return true
    }
    const code = generateVerifyCode()
    await pool.query(
      `INSERT INTO xb_email_codes (email, purpose, code_hash, attempts, expires_at)
       VALUES (?, ?, ?, 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
      [email, purpose, sha256Hex(`${email}:${code}`)],
    )
    await sendVerifyCode(email, code, purpose)
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && (path === '/api/cloud/auth/register' || legacyRegister)) {
    if (!checkRateLimit(`register:${ip}`, 5, 10 * 60 * 1000)) {
      send(res, 429, { message: '注册过于频繁，请稍后再试' }, req)
      return true
    }
    const body = await readBody(req)
    const email = validateEmail(body.username ?? body.email)
    const password = typeof body.password === 'string' ? body.password.trim() : ''
    if (password.length < 8) {
      send(res, 400, { message: '密码至少 8 位' }, req)
      return true
    }
    if (registrationMode === 'email') {
      await consumeEmailCode(pool, email, String(body.code ?? ''), 'register')
    } else if (body.password !== body.confirmPassword) {
      send(res, 400, { message: '两次输入的密码不一致' }, req)
      return true
    }
    const [exists] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id FROM xb_users WHERE username = ? OR email = ? LIMIT 1`,
      [email, email],
    )
    if (exists.length) {
      send(res, 400, { message: '该邮箱已注册' })
      return true
    }
    const salt = generateSalt()
    const hash = hashPassword(salt, password)
    const nick = email.split('@')[0] || email
    const [result] = await pool.query<mysql.ResultSetHeader>(
      `INSERT INTO xb_users (username, password_hash, salt, nickname, email, role, status)
       VALUES (?, ?, ?, ?, ?, 'user', 'active')`,
      [email, hash, salt, nick, email],
    )
    const token = await createSession(
      pool,
      result.insertId,
      String(body.deviceName || ''),
      String(body.platform || ''),
    )
    if (legacyRegister) {
      send(res, 200, { token, user: { id: result.insertId, username: email, nickname: nick, token } }, req)
      return true
    }
    const user = buildCloudUser(result.insertId, email, nick, token)
    void notifyFeishuUserRegister(pool, {
      email,
      nickname: nick,
      source: '云端接口',
      deviceName: String(body.deviceName || ''),
      ip,
    })
    send(res, 200, user)
    return true
  }

  if (method === 'POST' && path === '/api/cloud/auth/login') {
    if (!checkRateLimit(`cloud-login:${ip}`, 15, 5 * 60 * 1000)) {
      send(res, 429, { message: '登录尝试过于频繁，请 5 分钟后再试' }, req)
      return true
    }
    const body = await readBody(req)
    const raw = String(body.username || '').trim()
    const name = raw.toLowerCase()
    const password = String(body.password || '').trim()
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, username, password_hash, salt, nickname, status
       FROM xb_users WHERE username = ? OR email = ? OR username = ? LIMIT 1`,
      [name, name, raw],
    )
    const row = rows[0]
    if (!row || !passwordOk(String(row.password_hash), String(row.salt), password)) {
      send(res, 401, { message: '用户名或密码错误' })
      return true
    }
    if (String(row.status || 'active') === 'disabled') {
      send(res, 403, { message: '账号已停用' })
      return true
    }
    if (isLegacyHash(String(row.password_hash))) {
      const nextSalt = generateSalt()
      await pool
        .query(`UPDATE xb_users SET password_hash = ?, salt = ? WHERE id = ?`, [
          hashPassword(nextSalt, password),
          nextSalt,
          row.id,
        ])
        .catch(() => undefined)
    }
    const token = await createSession(
      pool,
      Number(row.id),
      String(body.deviceName || ''),
      String(body.platform || ''),
      ip,
    )
    await recordLoginLog(pool, Number(row.id), 'login', String(body.deviceName || ''), String(body.platform || ''), ip)
    await pool.query(`UPDATE xb_users SET last_login_at = NOW() WHERE id = ?`, [row.id]).catch(() => undefined)
    const user = buildCloudUser(
      Number(row.id),
      String(row.username),
      row.nickname ? String(row.nickname) : null,
      token,
    )
    send(res, 200, user)
    return true
  }

  if (method === 'POST' && path === '/api/cloud/auth/logout') {
    const token = bearerToken(req)
    if (token) {
      await pool.query(`DELETE FROM xb_sessions WHERE token = ?`, [token])
    }
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/auth/me') {
    const user = await requireUser(pool, req)
    await touchSession(pool, user.token, header(req, 'x-device-name'), header(req, 'x-device-platform'))
    const payload = buildCloudUser(user.id, user.username, user.nickname, user.token)
    send(res, 200, payload)
    return true
  }

  if (method === 'POST' && path === '/api/cloud/auth/reset-password') {
    const body = await readBody(req)
    const email = validateEmail(body.email)
    const password = String(body.password || '').trim()
    const code = String(body.code || '').trim()
    if (password.length < 8) {
      send(res, 400, { message: '密码至少 8 位' })
      return true
    }
    await consumeEmailCode(pool, email, code, 'reset')
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id FROM xb_users WHERE email = ? OR username = ? LIMIT 1`,
      [email, email],
    )
    if (!rows.length) {
      send(res, 404, { message: '该邮箱尚未注册' })
      return true
    }
    const userId = Number(rows[0].id)
    const salt = generateSalt()
    await pool.query(`UPDATE xb_users SET password_hash = ?, salt = ? WHERE id = ?`, [
      hashPassword(salt, password),
      salt,
      userId,
    ])
    await pool.query(`DELETE FROM xb_sessions WHERE user_id = ?`, [userId])
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && path === '/api/cloud/auth/change-password') {
    const user = await requireUser(pool, req)
    const body = await readBody(req)
    const password = String(body.password || '').trim()
    if (password.length < 8) {
      send(res, 400, { message: '密码至少 8 位字母、数字或特殊字符组合' })
      return true
    }
    const salt = generateSalt()
    await pool.query(`UPDATE xb_users SET password_hash = ?, salt = ? WHERE id = ?`, [
      hashPassword(salt, password),
      salt,
      user.id,
    ])
    await pool.query(`DELETE FROM xb_sessions WHERE user_id = ? AND token <> ?`, [user.id, user.token])
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'DELETE' && path === '/api/cloud/auth/account') {
    const user = await requireUser(pool, req)
    if (user.role === 'admin') {
      send(res, 403, { message: '管理员账号不能在客户端删除' })
      return true
    }
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      await conn.query(`DELETE FROM xb_sessions WHERE user_id = ?`, [user.id])
      await conn.query(`DELETE FROM xb_sync_state WHERE user_id = ?`, [user.id])
      await conn.query(`DELETE FROM xb_connections WHERE user_id = ?`, [user.id])
      await conn.query(`DELETE FROM xb_notes WHERE user_id = ?`, [user.id])
      await conn.query(`UPDATE xb_orders SET user_id = NULL WHERE user_id = ?`, [user.id]).catch(() => undefined)
      await conn.query(`UPDATE xb_licenses SET used_user_id = NULL WHERE used_user_id = ?`, [user.id]).catch(() => undefined)
      await conn.query(`DELETE FROM xb_users WHERE id = ?`, [user.id])
      await conn.commit()
    } catch (err) {
      await conn.rollback()
      throw err
    } finally {
      conn.release()
    }
    await pool.query(`DELETE FROM xb_email_codes WHERE email = ?`, [user.username]).catch(() => undefined)
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/devices') {
    const user = await requireUser(pool, req)
    await touchSession(pool, user.token, header(req, 'x-device-name'), header(req, 'x-device-platform'), ip)
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT token, device_name, platform, ip, location, DATE_FORMAT(IFNULL(last_seen, created_at), '%Y-%m-%d %H:%i') AS seen
       FROM xb_sessions
       WHERE user_id = ? AND IFNULL(last_seen, created_at) > DATE_SUB(NOW(), INTERVAL ? DAY)
       ORDER BY last_seen DESC, created_at DESC`,
      [user.id, SESSION_DAYS],
    )
    const devices = rows.map((row) => {
      const sess = String(row.token || '')
      const plat = String(row.platform || '')
      let name = String(row.device_name || '').trim()
      if (!name) {
        name = plat === 'mac' ? 'Mac' : plat === 'windows' ? 'Windows PC' : plat === 'linux' ? 'Linux' : '未知设备'
      }
      return {
        id: sessionDeviceId(sess),
        name,
        platform: plat,
        last_seen: row.seen ? String(row.seen) : null,
        current: sess === user.token,
        ip: row.ip ? String(row.ip) : null,
        location: row.location ? String(row.location) : null,
      }
    })
    send(res, 200, devices)
    return true
  }

  if (method === 'GET' && path === '/api/cloud/login-logs') {
    const user = await requireUser(pool, req)
    const limit = Math.min(100, Math.max(1, Number(query.get('limit') || 30) || 30))
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, action, device_name, platform, ip, location, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM xb_login_logs
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT ?`,
      [user.id, limit],
    )
    send(
      res,
      200,
      rows.map((row) => ({
        id: Number(row.id),
        action: String(row.action || 'login'),
        device_name: String(row.device_name || ''),
        platform: String(row.platform || ''),
        ip: row.ip ? String(row.ip) : null,
        location: row.location ? String(row.location) : null,
        created_at: String(row.created_at || ''),
      })),
    )
    return true
  }

  if (method === 'POST' && path === '/api/cloud/devices/revoke') {
    const user = await requireUser(pool, req)
    const body = await readBody(req)
    const deviceId = String(body.device_id || body.deviceId || '').trim()
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT token FROM xb_sessions WHERE user_id = ?`,
      [user.id],
    )
    const target = rows.map((r) => String(r.token || '')).find((sess) => sessionDeviceId(sess) === deviceId)
    if (!target) {
      send(res, 404, { message: '设备不存在或已退出' })
      return true
    }
    const current = target === user.token
    await pool.query(`DELETE FROM xb_sessions WHERE token = ? AND user_id = ?`, [target, user.id])
    send(res, 200, { current })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/quota') {
    const user = bearerToken(req) ? await requireUser(pool, req).catch(() => null) : null
    send(res, 200, {
      ...freeAccess,
      logged_in: Boolean(user),
      tier: user ? FREE_PLAN.slug : 'guest',
      guest_dev_conn_limit: 0,
      guest_ops_conn_limit: 0,
    }, req)
    return true
  }

  if (method === 'GET' && path === '/api/cloud/plans') {
    send(res, 200, [], req)
    return true
  }

  if (method === 'POST' && path === '/api/cloud/redeem') {
    send(res, 410, { message: 'Xboard Free 无需激活，兑换码未使用。' }, req)
    return true
  }

  if ((method === 'GET' && path === '/api/cloud/sync/pull') ||
      (method === 'POST' && path === '/api/cloud/sync/push')) {
    const user = await requireUser(pool, req)
    if (query.get('v') !== '2') {
      send(res, 426, { message: '连接同步已升级，请更新桌面客户端' })
      return true
    }
    const body = method === 'POST' ? await readBody(req) : null
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const [owners] = await conn.query<mysql.RowDataPacket[]>('SELECT id FROM xb_users WHERE id=? FOR UPDATE', [user.id])
      if (!owners.length) throw new Error('账号不存在')
      const [state] = await conn.query<mysql.RowDataPacket[]>('SELECT marker FROM xb_sync_state WHERE user_id=? FOR UPDATE', [user.id])
      const [rows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT id, profile_type, name, host, port, COALESCE(username,'') AS username,
                COALESCE(password,'') AS password, database_name AS \`database\`, redis_db
         FROM xb_connections WHERE user_id = ? ORDER BY id FOR UPDATE`, [user.id])
      const marker = state[0]?.marker ?? null
      const revision = sha256Hex(JSON.stringify([marker, rows]))
      if (!body) {
        await conn.commit()
        send(res, 200, { owner: String(user.id), revision, marker, profiles: rows })
        return true
      }
      if (body.revision !== revision || body.owner !== String(user.id)) {
        await conn.rollback()
        send(res, 409, { message: '其他设备已更新连接，请重新同步' })
        return true
      }
      const profiles = body.profiles
      if (!Array.isArray(profiles) || typeof body.marker !== 'string' || !body.marker.startsWith('e2ee:v2:') ||
          profiles.some(p => !p || !p.id || typeof p.password !== 'string' || !p.password.startsWith('e2ee:v2:') ||
            p.database != null || p.password.length > 65535 || p.id.length > 64 || p.name.length > 128 ||
            p.host.length > 255 || p.username.length > 128 || p.profile_type.length > 32)) {
        await conn.rollback()
        send(res, 400, { message: '连接加密格式或长度不符合要求，未保存' })
        return true
      }
      await conn.query('INSERT INTO xb_sync_state(user_id,marker) VALUES(?,?) ON DUPLICATE KEY UPDATE marker=VALUES(marker)', [user.id, body.marker])
      await conn.query(`DELETE FROM xb_connections WHERE user_id = ?`, [user.id])
      for (const item of profiles as Record<string, unknown>[]) {
        await conn.query(
          `INSERT INTO xb_connections
           (id, user_id, profile_type, name, host, port, username, password, database_name, redis_db)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(item.id || '').slice(0, 64),
            user.id,
            String(item.profile_type || '').slice(0, 32),
            String(item.name || '').slice(0, 128),
            String(item.host || '').slice(0, 255),
            Math.max(0, Number(item.port || 0)),
            String(item.username || '').slice(0, 128),
            String(item.password || ''),
            item.database == null ? null : String(item.database),
            item.redis_db == null ? null : Number(item.redis_db),
          ],
        )
      }
      await conn.commit()
      send(res, 200, { count: profiles.length })
    } catch (err) {
      await conn.rollback()
      throw err
    } finally {
      conn.release()
    }
    return true
  }

  if (method === 'GET' && path === '/api/cloud/notes/pull') {
    const user = await requireUser(pool, req)
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000
    await pool
      .query(`DELETE FROM xb_notes WHERE user_id = ? AND deleted = 1 AND updated_ms < ?`, [user.id, cutoff])
      .catch(() => undefined)
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, title, content, pinned, deleted, updated_ms, kind, parent_id
       FROM xb_notes WHERE user_id = ?`,
      [user.id],
    )
    send(
      res,
      200,
      rows.map((r) => ({
        id: String(r.id),
        title: String(r.title || ''),
        content: String(r.content || ''),
        pinned: Boolean(r.pinned),
        deleted: Boolean(r.deleted),
        updated_ms: Number(r.updated_ms || 0),
        kind: String(r.kind || 'markdown'),
        parent_id: String(r.parent_id || ''),
      })),
    )
    return true
  }

  if (method === 'POST' && path === '/api/cloud/notes/push') {
    const user = await requireUser(pool, req)
    const body = await readBody(req)
    const notes = Array.isArray(body.notes) ? (body.notes as Record<string, unknown>[]) : []
    if (notes.length > 300) {
      send(res, 400, { message: '一次最多同步 300 篇笔记' })
      return true
    }
    const validKinds = new Set(['doc', 'markdown', 'mind', 'flow', 'sheet', 'board', 'folder'])
    let saved = 0
    for (const raw of notes) {
      const id = String(raw.id || '')
        .replace(/[^A-Za-z0-9_-]/g, '')
        .slice(0, 64)
      if (id.length < 8) {
        send(res, 400, { message: '笔记编号无效' })
        return true
      }
      const title = String(raw.title || '').slice(0, 200).trim()
      const content = String(raw.content || '').slice(0, 200_000)
      const pinned = raw.pinned ? 1 : 0
      const deleted = raw.deleted ? 1 : 0
      const updatedMs = Number(raw.updated_ms || 0) > 0 ? Number(raw.updated_ms) : Date.now()
      const kindRaw = String(raw.kind || 'markdown')
      const kind = validKinds.has(kindRaw) ? kindRaw : 'markdown'
      const parentId = String(raw.parent_id || '')
        .replace(/[^A-Za-z0-9_-]/g, '')
        .slice(0, 64)
      await pool.query(
        `INSERT INTO xb_notes (id, user_id, title, content, pinned, deleted, updated_ms, kind, parent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           title = IF(VALUES(updated_ms) >= updated_ms, VALUES(title), title),
           content = IF(VALUES(updated_ms) >= updated_ms, VALUES(content), content),
           pinned = IF(VALUES(updated_ms) >= updated_ms, VALUES(pinned), pinned),
           deleted = IF(VALUES(updated_ms) >= updated_ms, VALUES(deleted), deleted),
           kind = IF(VALUES(updated_ms) >= updated_ms, VALUES(kind), kind),
           parent_id = IF(VALUES(updated_ms) >= updated_ms, VALUES(parent_id), parent_id),
           updated_ms = IF(VALUES(updated_ms) >= updated_ms, VALUES(updated_ms), updated_ms)`,
        [id, user.id, title, content, pinned, deleted, updatedMs, kind, parentId],
      )
      saved += 1
    }
    send(res, 200, { saved })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/ads') {
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, title, slot, content, link, image FROM xb_ads WHERE TRIM(status) = 'active' ORDER BY id DESC`,
    )
    send(
      res,
      200,
      rows
        .map((r) => ({
          id: Number(r.id),
          title: String(r.title || ''),
          slot: String(r.slot || ''),
          content: String(r.content || ''),
          link: String(r.link || ''),
          image: String(r.image || ''),
        }))
        .filter((ad) => ad.image.trim().length > 0),
    )
    return true
  }

  if (method === 'POST' && path === '/api/cloud/ads/click') {
    const body = await readBody(req)
    const adId = Number(body.ad_id ?? body.adId)
    if (!Number.isInteger(adId) || adId <= 0) {
      send(res, 400, { message: '广告无效' })
      return true
    }
    const [found] = await pool.query<mysql.RowDataPacket[]>(`SELECT slot FROM xb_ads WHERE id = ? LIMIT 1`, [adId])
    if (!found.length) {
      send(res, 404, { message: '广告不存在' })
      return true
    }
    await pool.query(
      `INSERT INTO xb_ad_clicks (ad_id, slot, source, visitor_id) VALUES (?, ?, ?, ?)`,
      [adId, String(found[0].slot || ''), String(body.source || 'client').slice(0, 40), randomUUID()],
    )
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/releases/latest') {
    const platform = String(query.get('platform') || '').trim()
    const channel = String(query.get('channel') || '').trim()
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, version, platform, channel, filename, notes, force_update, sha256
       FROM xb_releases
       WHERE TRIM(status) = 'active' AND platform = ? AND channel = ?
       ORDER BY id DESC`,
      [platform, channel],
    )
    let signatures: Record<string, string> = {}
    try {
      signatures = JSON.parse(process.env.XB_UPDATE_SIGNATURES || '{}')
    } catch {
      signatures = {}
    }
    const requireSignature =
      process.env.XB_REQUIRE_UPDATE_SIGNATURE === '1' ||
      process.env.XB_REQUIRE_UPDATE_SIGNATURE === 'true'
    let best: Record<string, unknown> | null = null
    for (const row of rows) {
      const id = Number(row.id)
      const item = {
        id,
        version: String(row.version || ''),
        platform: String(row.platform || ''),
        channel: String(row.channel || ''),
        filename: String(row.filename || ''),
        notes: String(row.notes || ''),
        force_update: Number(row.force_update || 0) === 1,
        sha256: String(row.sha256 || ''),
        signature: signatures[String(row.sha256 || '').toLowerCase()] || '',
        download_url: `${PUBLIC_URL}/api/releases/file/${id}`,
        local_download_url: `http://127.0.0.1:5174/api/releases/file/${id}`,
      }
      if (!/^[a-f0-9]{64}$/i.test(item.sha256)) continue
      if (requireSignature && !/^[A-Za-z0-9+/]{86}==$/.test(item.signature)) continue
      if (!best || versionNewer(item.version, String(best.version))) {
        best = item
      }
    }
    send(res, 200, { release: best })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/soft-versions') {
    const qs = new URL(req.url || path, 'http://localhost').searchParams
    await handlePublicSoftVersions(pool, req, res, qs)
    return true
  }

  if (method === 'POST' && path === '/api/cloud/visits/track') {
    const body = await readBody(req)
    const rawIp = extractClientIp(req.headers, req.socket?.remoteAddress)
    const safeIp = rawIp && rawIp !== 'unknown' ? rawIp.slice(0, 64) : ''
    await pool.query(
      `INSERT INTO xb_visits (path, page, source, referrer, visitor_id, username, ip)
       VALUES (?, ?, 'desktop', ?, ?, ?, ?)`,
      [
        String(body.path || '/').slice(0, 180),
        String(body.page || '').slice(0, 40),
        String(body.referrer || '直接访问').slice(0, 180),
        String(body.visitor_id || body.visitorId || randomUUID()).slice(0, 64),
        String(body.username || '').slice(0, 64),
        safeIp,
      ],
    )
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && path === '/api/cloud/upload') {
    const imgKey = (process.env.XB_IMG_KEY || '').trim()
    if (!imgKey) {
      send(res, 503, { message: '服务端未配置图床密钥 (XB_IMG_KEY)' })
      return true
    }
    const body = await readBody(req, 18 * 1024 * 1024)
    const filename = String(body.filename || 'image.png').slice(0, 120)
    const mime = String(body.mime || 'application/octet-stream').slice(0, 80)
    const raw = String(body.data || '').replace(/^data:[^;]+;base64,/, '')
    const buf = Buffer.from(raw, 'base64')
    if (!buf.length) {
      send(res, 400, { message: '请选择图片' })
      return true
    }
    if (buf.length > 12 * 1024 * 1024) {
      send(res, 400, { message: '图片不能超过 12MB' })
      return true
    }
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(buf)], { type: mime }), filename)
    const response = await fetch('https://starimg.vip/api/upload', {
      method: 'POST',
      headers: { 'X-API-Key': imgKey },
      body: form,
    })
    const json = (await response.json().catch(() => ({}))) as { success?: boolean; url?: string; message?: string; detail?: string }
    if (!response.ok || json.success === false || !json.url) {
      send(res, 502, { message: json.detail || json.message || '图片上传失败' })
      return true
    }
    send(res, 200, { url: json.url })
    return true
  }

  if (method === 'GET' && path === '/api/cloud/tunnel/domains') {
    const tp = getTunnelPool(pool)
    const [rows] = await tp.query<mysql.RowDataPacket[]>(
      `SELECT id, name, domain, is_default FROM domain_configs ORDER BY sort_order, id`,
    )
    const items = rows
      .map((row) => ({
        id: Number(row.id),
        name: String(row.name || '').trim(),
        domain: String(row.domain || '').trim().replace(/^\.+/, ''),
        is_default: Number(row.is_default || 0) !== 0,
      }))
      .filter((item) => item.domain)
    send(res, 200, items)
    return true
  }

  if (method === 'GET' && path === '/api/cloud/tunnel/credentials') {
    const tp = getTunnelPool(pool)
    const idParam = Number(query.get('id') || 0)
    const [rows] = await tp.query<mysql.RowDataPacket[]>(
      idParam > 0
        ? `SELECT id, name, domain, zone_id, account_id, api_token, is_default FROM domain_configs WHERE id = ? LIMIT 1`
        : `SELECT id, name, domain, zone_id, account_id, api_token, is_default FROM domain_configs ORDER BY is_default DESC, sort_order ASC, id ASC LIMIT 1`,
      idParam > 0 ? [idParam] : [],
    )
    const row = rows[0]
    if (!row || !String(row.domain || '').trim() || !String(row.zone_id || '').trim() || !String(row.api_token || '').trim()) {
      send(res, 404, { message: '穿透服务暂不可用，请稍后重试' })
      return true
    }
    const account = String(row.account_id || '').trim()
    send(res, 200, {
      domain: String(row.domain || '').trim().replace(/^\.+/, ''),
      zone_id: String(row.zone_id || '').trim(),
      account_id: account || null,
      api_token: String(row.api_token || '').trim(),
    })
    return true
  }

  send(res, 404, { message: '接口不存在' })
  return true
}
