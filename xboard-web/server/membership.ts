import { randomBytes } from 'node:crypto'
import type mysql from 'mysql2/promise'
import {
  getFeishuConfig,
  notifyFeishuOrderPaid,
  saveFeishuConfig,
  sendFeishuCard,
} from './feishu'
import { sendLicenseMail } from './mail'
import { resolveCorsOrigin, safeEqualStr } from './security'
import type { Req, Res } from './admin'
import {
  moneyText,
  originFromReq,
  queryPayment,
  verifyNotify,
} from './pay'

function send(res: Res, status: number, data: unknown, req?: Req) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const origin = req ? resolveCorsOrigin(req.headers.origin) : ''
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.end(JSON.stringify(data))
}

function sendText(res: Res, status: number, text: string) {
  res.statusCode = status
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.end(text)
}

function iso(value: Date | string | null | undefined) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function readRaw(req: Req) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) reject(new Error('请求体过大'))
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

function readBody(req: Req) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) reject(new Error('请求体过大'))
      else chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      } catch {
        reject(new Error('请求格式不正确'))
      }
    })
  })
}

function parseFeatures(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => String(item)).filter(Boolean)
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map((item) => String(item)).filter(Boolean)
    } catch {
      return raw.split('\n').map((item) => item.trim()).filter(Boolean)
    }
  }
  return []
}

function makeCode() {
  const part = () => randomBytes(3).toString('hex').toUpperCase().slice(0, 4)
  return `XB-${part()}-${part()}-${part()}`
}

function orderNo() {
  return `XB${Date.now().toString(36).toUpperCase()}${randomBytes(6).toString('hex').toUpperCase()}`
}

function mapPlan(row: mysql.RowDataPacket) {
  return {
    id: Number(row.id),
    slug: String(row.slug),
    name: String(row.name),
    subtitle: String(row.subtitle || ''),
    price: Number(row.price || 0),
    periodLabel: String(row.period_label || ''),
    durationDays: row.duration_days == null ? null : Number(row.duration_days),
    deviceLimit: Number(row.device_limit ?? 1),
    storageMb: Number(row.storage_mb || 0),
    devConnLimit: Math.max(0, Number(row.dev_conn_limit || 0)),
    opsConnLimit: Math.max(0, Number(row.ops_conn_limit || 0)),
    features: parseFeatures(row.features),
    recommended: Boolean(row.recommended),
    status: String(row.status || 'active'),
    sortOrder: Number(row.sort_order || 0),
    sellable: Number(row.price || 0) > 0,
  }
}

function mapOrder(row: mysql.RowDataPacket) {
  return {
    id: Number(row.id),
    orderNo: String(row.order_no),
    planId: Number(row.plan_id),
    planName: String(row.plan_name || ''),
    email: String(row.email || ''),
    amount: Number(row.amount || 0),
    status: String(row.status),
    licenseCode: String(row.license_code || ''),
    userId: row.user_id ? Number(row.user_id) : null,
    note: String(row.note || ''),
    payType: String(row.pay_type || ''),
    tradeNo: String(row.trade_no || ''),
    createdAt: iso(row.created_at),
    paidAt: iso(row.paid_at),
  }
}

// Compatibility values for clients that still read quotas. Zero means no edition cap.
export const FREE_PLAN = {
  slug: 'free',
  name: 'Xboard Free',
  subtitle: '无需登录即可使用本地功能',
  price: 0,
  periodLabel: '永久免费',
  durationDays: null,
  deviceLimit: 0,
  storageMb: 0,
  devConnLimit: 0,
  opsConnLimit: 0,
  features: ['开发与运维连接数量不限', '内网穿透数量不限', '支持自建后台同步'],
  recommended: false,
  sortOrder: 0,
  status: 'active',
  sellable: false,
}

export async function ensureMembership(pool: mysql.Pool) {
  await pool.query(`ALTER TABLE xb_users ADD COLUMN plan_slug VARCHAR(32) NOT NULL DEFAULT 'free'`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_users ADD COLUMN plan_expires_at DATETIME DEFAULT NULL`).catch(() => undefined)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_plans (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    slug VARCHAR(32) NOT NULL UNIQUE,
    name VARCHAR(64) NOT NULL,
    subtitle VARCHAR(180) DEFAULT '',
    price DECIMAL(10,2) NOT NULL DEFAULT 0,
    period_label VARCHAR(64) DEFAULT '',
    duration_days INT DEFAULT NULL,
    device_limit INT NOT NULL DEFAULT 1,
    storage_mb INT NOT NULL DEFAULT 100,
    features TEXT,
    recommended TINYINT(1) NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_orders (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    order_no VARCHAR(32) NOT NULL UNIQUE,
    plan_id BIGINT NOT NULL,
    email VARCHAR(120) NOT NULL,
    amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'paid',
    license_code VARCHAR(32) DEFAULT '',
    user_id BIGINT DEFAULT NULL,
    note VARCHAR(200) DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    paid_at DATETIME DEFAULT NULL,
    INDEX idx_created (created_at),
    INDEX idx_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_licenses (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    code VARCHAR(32) NOT NULL UNIQUE,
    plan_id BIGINT NOT NULL,
    order_id BIGINT DEFAULT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'unused',
    used_user_id BIGINT DEFAULT NULL,
    used_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`ALTER TABLE xb_plans ADD COLUMN dev_conn_limit INT NOT NULL DEFAULT 0`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_plans ADD COLUMN ops_conn_limit INT NOT NULL DEFAULT 0`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_licenses ADD COLUMN duration_days INT DEFAULT NULL`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_licenses ADD COLUMN note VARCHAR(200) DEFAULT ''`).catch(() => undefined)
  await pool.query(`CREATE TABLE IF NOT EXISTS xb_app_config (
    k VARCHAR(64) PRIMARY KEY,
    v VARCHAR(255) NOT NULL DEFAULT '',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(
    `INSERT IGNORE INTO xb_app_config (k, v) VALUES
       ('guest_dev_conn_limit', '0'),
       ('guest_ops_conn_limit', '0'),
       ('feishu_webhook_url', ''),
       ('feishu_notify_order', '1'),
       ('feishu_notify_register', '1')`,
  )
  await pool.query(`ALTER TABLE xb_orders ADD COLUMN pay_type VARCHAR(16) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_orders ADD COLUMN trade_no VARCHAR(64) DEFAULT ''`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_orders ADD COLUMN pay_url TEXT`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_orders ADD COLUMN qrcode TEXT`).catch(() => undefined)
  await pool.query(`ALTER TABLE xb_orders ADD COLUMN query_token VARCHAR(64) DEFAULT ''`).catch(() => undefined)
  // Keep existing plan, account and order records intact when switching branches.
  await pool.query(
    `INSERT IGNORE INTO xb_plans
       (slug, name, subtitle, price, period_label, duration_days, device_limit, storage_mb, dev_conn_limit, ops_conn_limit, features)
     VALUES (?, ?, ?, 0, ?, NULL, 0, 0, 0, 0, ?)`,
    [FREE_PLAN.slug, FREE_PLAN.name, FREE_PLAN.subtitle, FREE_PLAN.periodLabel, JSON.stringify(FREE_PLAN.features)],
  )
}

async function createLicense(pool: mysql.Pool, planId: number, orderId: number | null) {
  for (let i = 0; i < 8; i += 1) {
    const code = makeCode()
    try {
      await pool.query(
        `INSERT INTO xb_licenses (code, plan_id, order_id, status) VALUES (?, ?, ?, 'unused')`,
        [code, planId, orderId],
      )
      return code
    } catch {
      /* unique collision */
    }
  }
  throw new Error('生成激活码失败')
}

async function fulfillOrder(pool: mysql.Pool, planId: number, email: string, amount: number, note = '') {
  const no = orderNo()
  const [result] = await pool.query<mysql.ResultSetHeader>(
    `INSERT INTO xb_orders (order_no, plan_id, email, amount, status, paid_at, note)
     VALUES (?, ?, ?, ?, 'paid', NOW(), ?)`,
    [no, planId, email, amount, note],
  )
  const code = await createLicense(pool, planId, result.insertId)
  await pool.query(`UPDATE xb_orders SET license_code = ? WHERE id = ?`, [code, result.insertId])
  return { orderId: result.insertId, orderNo: no, licenseCode: code }
}

async function markPaid(pool: mysql.Pool, order: mysql.RowDataPacket, tradeNo = '') {
  if (String(order.status) === 'paid' && order.license_code) {
    return String(order.license_code)
  }
  if (String(order.status) === 'cancelled') {
    throw new Error('订单已作废')
  }
  let code = String(order.license_code || '')
  if (!code) {
    code = await createLicense(pool, Number(order.plan_id), Number(order.id))
  }
  const [upd] = await pool.query<mysql.ResultSetHeader>(
    `UPDATE xb_orders
     SET status = 'paid', paid_at = IFNULL(paid_at, NOW()), license_code = ?, trade_no = IF(?='', trade_no, ?)
     WHERE id = ? AND status <> 'paid'`,
    [code, tradeNo, tradeNo, order.id],
  )
  const [plans] = await pool.query<mysql.RowDataPacket[]>(`SELECT name FROM xb_plans WHERE id = ?`, [order.plan_id])
  const planName = String(plans[0]?.name || '会员')
  try {
    await sendLicenseMail(String(order.email), planName, code)
  } catch {
    /* ignore */
  }
  if (upd.affectedRows > 0) {
    void notifyFeishuOrderPaid(pool, {
      orderNo: String(order.order_no || ''),
      planName,
      amount: Number(order.amount || 0),
      payType: String(order.pay_type || ''),
      email: String(order.email || ''),
      licenseCode: code,
      source: '在线支付',
    })
  }
  return code
}

async function syncRemotePaid(pool: mysql.Pool, order: mysql.RowDataPacket) {
  if (String(order.status) === 'paid') return order
  const remote = await queryPayment(String(order.order_no)).catch(() => null)
  if (!remote?.paid) return order
  if (remote.money && moneyText(Number(remote.money)) !== moneyText(Number(order.amount))) return order
  const code = await markPaid(pool, order, remote.tradeNo || '')
  return { ...order, status: 'paid', license_code: code }
}

export async function routeMembership(
  pool: mysql.Pool,
  req: Req,
  res: Res,
  path: string,
  method: string,
  admin: mysql.RowDataPacket | null,
  query: URLSearchParams = new URLSearchParams(),
) {
  if (method === 'GET' && path === '/api/plans') {
    send(res, 200, { plans: [{ id: 0, ...FREE_PLAN }] })
    return true
  }

  if (method === 'POST' && path === '/api/orders') {
    send(res, 410, { message: 'Xboard Free 无需购买。' }, req)
    return true
  }

  const publicOrder = path.match(/^\/api\/orders\/([A-Za-z0-9]+)$/)
  if (method === 'GET' && publicOrder) {
    const token = String(query.get('token') || '').trim()
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT o.*, p.name AS plan_name FROM xb_orders o LEFT JOIN xb_plans p ON p.id = o.plan_id WHERE o.order_no = ? LIMIT 1`,
      [publicOrder[1]],
    )
    if (!rows[0]) {
      send(res, 404, { message: '订单不存在' })
      return true
    }
    const expectedToken = String(rows[0].query_token || '')
    if (!expectedToken || !token || !safeEqualStr(token, expectedToken)) {
      send(res, 403, { message: '缺少有效的订单查询凭证' })
      return true
    }
    const order = await syncRemotePaid(pool, rows[0])
    send(res, 200, {
      orderNo: String(order.order_no),
      status: String(order.status),
      email: String(order.email),
      planName: String(order.plan_name || ''),
      amount: Number(order.amount),
      payType: String(order.pay_type || ''),
      payurl: String(order.pay_url || ''),
      qrcode: String(order.qrcode || ''),
      licenseCode: String(order.status) === 'paid' ? String(order.license_code || '') : '',
    })
    return true
  }

  if (path === '/api/pay/notify') {
    const params: Record<string, string> = {}
    query.forEach((value, key) => {
      params[key] = value
    })
    if (method === 'POST') {
      const raw = await readRaw(req).catch(() => '')
      if (raw.startsWith('{')) {
        try {
          const json = JSON.parse(raw) as Record<string, unknown>
          for (const [key, value] of Object.entries(json)) params[key] = String(value ?? '')
        } catch {
          /* ignore */
        }
      } else {
        new URLSearchParams(raw).forEach((value, key) => {
          params[key] = value
        })
      }
    }
    if (!verifyNotify(params) || params.trade_status !== 'TRADE_SUCCESS') {
      sendText(res, 400, 'fail')
      return true
    }
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT * FROM xb_orders WHERE order_no = ? LIMIT 1`,
      [params.out_trade_no],
    )
    const order = rows[0]
    if (!order) {
      sendText(res, 404, 'fail')
      return true
    }
    if (moneyText(Number(params.money)) !== moneyText(Number(order.amount))) {
      sendText(res, 400, 'fail')
      return true
    }
    await markPaid(pool, order, params.trade_no || '')
    sendText(res, 200, 'success')
    return true
  }

  if (path === '/api/pay/return') {
    const orderNoValue = query.get('out_trade_no') || ''
    res.statusCode = 302
    res.setHeader('Location', `${originFromReq(req)}/pricing?order=${encodeURIComponent(orderNoValue)}`)
    res.end()
    return true
  }

  if (!admin) return false

  if (path === '/api/admin/quota-config') {
    send(res, method === 'GET' ? 200 : 405, { guestDevConnLimit: 0, guestOpsConnLimit: 0 })
    return true
  }

  if (path === '/api/admin/plans') {
    if (method === 'GET') {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_plans ORDER BY sort_order ASC, id ASC`)
      send(res, 200, { plans: rows.map(mapPlan) })
      return true
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const slug = String(body.slug || '').trim().toLowerCase()
      if (!/^[a-z][a-z0-9_-]{1,30}$/.test(slug)) {
        send(res, 400, { message: '标识只能是字母开头的短英文，例如 year' })
        return true
      }
      const [dup] = await pool.query<mysql.RowDataPacket[]>(`SELECT id FROM xb_plans WHERE slug = ?`, [slug])
      if (dup.length) {
        send(res, 400, { message: '套餐标识已存在' })
        return true
      }
      const [result] = await pool.query<mysql.ResultSetHeader>(
        `INSERT INTO xb_plans (slug, name, subtitle, price, period_label, duration_days, device_limit, storage_mb, dev_conn_limit, ops_conn_limit, features, recommended, status, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          slug,
          String(body.name || '').trim() || '未命名套餐',
          String(body.subtitle || '').trim(),
          Number(body.price || 0),
          String(body.periodLabel || '').trim(),
          body.durationDays === '' || body.durationDays == null ? null : Number(body.durationDays),
          Number(body.deviceLimit || 1),
          Number(body.storageMb || 0),
          Math.max(0, Math.floor(Number(body.devConnLimit || 0))),
          Math.max(0, Math.floor(Number(body.opsConnLimit || 0))),
          JSON.stringify(parseFeatures(body.features)),
          body.recommended ? 1 : 0,
          String(body.status || 'active') === 'disabled' ? 'disabled' : 'active',
          Number(body.sortOrder || 0),
        ],
      )
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_plans WHERE id = ?`, [result.insertId])
      send(res, 200, { plan: mapPlan(rows[0]) })
      return true
    }
  }

  const planMatch = path.match(/^\/api\/admin\/plans\/(\d+)$/)
  if (planMatch) {
    const id = Number(planMatch[1])
    const [found] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_plans WHERE id = ?`, [id])
    if (!found[0]) {
      send(res, 404, { message: '套餐不存在' })
      return true
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      const slug = String(body.slug || found[0].slug).trim().toLowerCase()
      await pool.query(
        `UPDATE xb_plans SET slug=?, name=?, subtitle=?, price=?, period_label=?, duration_days=?, device_limit=?, storage_mb=?, dev_conn_limit=?, ops_conn_limit=?, features=?, recommended=?, status=?, sort_order=? WHERE id=?`,
        [
          slug,
          String(body.name || '').trim() || String(found[0].name),
          String(body.subtitle || '').trim(),
          Number(body.price ?? found[0].price),
          String(body.periodLabel ?? found[0].period_label ?? ''),
          body.durationDays === '' || body.durationDays == null ? null : Number(body.durationDays),
          Number(body.deviceLimit ?? found[0].device_limit),
          Number(body.storageMb ?? found[0].storage_mb),
          Math.max(0, Math.floor(Number(body.devConnLimit ?? found[0].dev_conn_limit ?? 0))),
          Math.max(0, Math.floor(Number(body.opsConnLimit ?? found[0].ops_conn_limit ?? 0))),
          JSON.stringify(parseFeatures(body.features ?? found[0].features)),
          body.recommended ? 1 : 0,
          String(body.status || found[0].status) === 'disabled' ? 'disabled' : 'active',
          Number(body.sortOrder ?? found[0].sort_order),
          id,
        ],
      )
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_plans WHERE id = ?`, [id])
      send(res, 200, { plan: mapPlan(rows[0]) })
      return true
    }
    if (method === 'DELETE') {
      if (String(found[0].slug) === 'free') {
        send(res, 400, { message: '免费套餐不能删除' })
        return true
      }
      await pool.query(`DELETE FROM xb_plans WHERE id = ?`, [id])
      send(res, 200, { ok: true })
      return true
    }
  }

  if (method === 'GET' && path === '/api/admin/orders') {
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT o.*, p.name AS plan_name
       FROM xb_orders o LEFT JOIN xb_plans p ON p.id = o.plan_id
       ORDER BY o.id DESC LIMIT 300`,
    )
    send(res, 200, { orders: rows.map(mapOrder) })
    return true
  }

  if (method === 'POST' && path === '/api/admin/orders') {
    const body = await readBody(req)
    const planId = Number(body.planId)
    const email = String(body.email || '').trim().toLowerCase()
    const [plans] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_plans WHERE id = ?`, [planId])
    if (!plans[0] || Number(plans[0].price) <= 0) {
      send(res, 400, { message: '请选择可售套餐' })
      return true
    }
    if (!email.includes('@')) {
      send(res, 400, { message: '请填写邮箱' })
      return true
    }
    const order = await fulfillOrder(pool, planId, email, Number(plans[0].price), String(body.note || '后台开单'))
    try {
      await sendLicenseMail(email, String(plans[0].name), order.licenseCode)
    } catch {
      /* ignore */
    }
    send(res, 200, order)
    return true
  }

  const orderMatch = path.match(/^\/api\/admin\/orders\/(\d+)\/revoke$/)
  if (orderMatch && method === 'POST') {
    const id = Number(orderMatch[1])
    await pool.query(`UPDATE xb_orders SET status = 'cancelled' WHERE id = ?`, [id])
    await pool.query(
      `UPDATE xb_licenses SET status = 'revoked' WHERE order_id = ? AND status = 'unused'`,
      [id],
    )
    send(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && path === '/api/admin/licenses') {
    const statusFilter = String(query.get('status') || '').trim()
    const planIdFilter = Number(query.get('planId') || 0)
    const q = String(query.get('q') || '').trim()
    const pageNo = Math.max(1, Number(query.get('p') || 1) || 1)
    const pageSize = Math.min(100, Math.max(10, Number(query.get('pageSize') || 20) || 20))
    const offset = (pageNo - 1) * pageSize

    const clauses: string[] = []
    const params: unknown[] = []
    if (statusFilter && statusFilter !== 'all') {
      clauses.push('l.status = ?')
      params.push(statusFilter)
    }
    if (planIdFilter > 0) {
      clauses.push('l.plan_id = ?')
      params.push(planIdFilter)
    }
    if (q) {
      const like = `%${q}%`
      clauses.push('(l.code LIKE ? OR l.note LIKE ? OR u.username LIKE ? OR p.name LIKE ?)')
      params.push(like, like, like, like)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

    const [[counts]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS all_count,
              SUM(CASE WHEN status = 'unused' THEN 1 ELSE 0 END) AS unused_count,
              SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END) AS used_count,
              SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked_count
       FROM xb_licenses`,
    )
    const [[totalRow]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n
       FROM xb_licenses l
       LEFT JOIN xb_plans p ON p.id = l.plan_id
       LEFT JOIN xb_users u ON u.id = l.used_user_id
       ${where}`,
      params,
    )
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT l.id, l.code, l.plan_id, l.order_id, l.status, l.used_user_id, l.used_at,
              l.created_at, l.duration_days AS license_duration_days, l.note,
              p.name AS plan_name, p.slug AS plan_slug, p.duration_days AS plan_duration_days,
              u.username AS used_username
       FROM xb_licenses l
       LEFT JOIN xb_plans p ON p.id = l.plan_id
       LEFT JOIN xb_users u ON u.id = l.used_user_id
       ${where}
       ORDER BY l.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    )
    send(res, 200, {
      total: Number(totalRow?.n || 0),
      allCount: Number(counts?.all_count || 0),
      unusedCount: Number(counts?.unused_count || 0),
      usedCount: Number(counts?.used_count || 0),
      revokedCount: Number(counts?.revoked_count || 0),
      pageNo,
      pageSize,
      licenses: rows.map((row) => {
        const hasCustom = row.license_duration_days != null
        const effectiveDays = hasCustom
          ? Number(row.license_duration_days)
          : row.plan_duration_days == null
            ? 0
            : Number(row.plan_duration_days)
        return {
          id: Number(row.id),
          code: String(row.code),
          planId: Number(row.plan_id),
          planName: String(row.plan_name || ''),
          planSlug: String(row.plan_slug || ''),
          durationDays: effectiveDays > 0 ? effectiveDays : null,
          isCustomDuration: hasCustom,
          orderId: row.order_id ? Number(row.order_id) : null,
          status: String(row.status || 'unused'),
          usedUserId: row.used_user_id ? Number(row.used_user_id) : null,
          usedUsername: String(row.used_username || ''),
          usedAt: iso(row.used_at),
          note: String(row.note || ''),
          createdAt: iso(row.created_at),
        }
      }),
    })
    return true
  }

  if (method === 'POST' && path === '/api/admin/licenses') {
    const body = await readBody(req)
    const planId = Number(body.planId)
    const count = Math.min(100, Math.max(1, Math.floor(Number(body.count || 1) || 1)))
    const note = String(body.note || '').trim().slice(0, 200)
    const durationMode = String(body.durationMode || 'plan')
    const [plans] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT * FROM xb_plans WHERE id = ?`,
      [planId],
    )
    if (!plans[0]) {
      send(res, 400, { message: '请选择有效套餐' })
      return true
    }
    if (String(plans[0].slug) === 'free') {
      send(res, 400, { message: '免费套餐不能生成激活码' })
      return true
    }
    let durationVal: number | null = null
    if (durationMode === 'permanent') {
      durationVal = 0
    } else if (durationMode === 'custom') {
      const days = Math.floor(Number(body.durationDays || 0))
      if (!Number.isFinite(days) || days < 1 || days > 36500) {
        send(res, 400, { message: '自定义时长请填写 1 ~ 36500 天' })
        return true
      }
      durationVal = days
    }

    const codes: string[] = []
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      for (let i = 0; i < count; i++) {
        let inserted = false
        for (let attempt = 0; attempt < 5; attempt++) {
          const code = makeCode()
          try {
            await conn.query(
              `INSERT INTO xb_licenses (code, plan_id, order_id, status, duration_days, note)
               VALUES (?, ?, NULL, 'unused', ?, ?)`,
              [code, planId, durationVal, note],
            )
            codes.push(code)
            inserted = true
            break
          } catch {
            /* collision retry */
          }
        }
        if (!inserted) throw new Error('生成激活码失败，请重试')
      }
      await conn.commit()
    } catch (err) {
      await conn.rollback()
      send(res, 500, { message: err instanceof Error ? err.message : '生成失败' })
      return true
    } finally {
      conn.release()
    }
    send(res, 200, {
      ok: true,
      count: codes.length,
      planName: String(plans[0].name),
      codes,
    })
    return true
  }

  const licenseRevokeMatch = path.match(/^\/api\/admin\/licenses\/(\d+)\/revoke$/)
  if (licenseRevokeMatch && method === 'POST') {
    const id = Number(licenseRevokeMatch[1])
    await pool.query(
      `UPDATE xb_licenses SET status = 'revoked' WHERE id = ? AND status = 'unused'`,
      [id],
    )
    send(res, 200, { ok: true })
    return true
  }

  const licenseDeleteMatch = path.match(/^\/api\/admin\/licenses\/(\d+)$/)
  if (licenseDeleteMatch && method === 'DELETE') {
    const id = Number(licenseDeleteMatch[1])
    const [found] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT status FROM xb_licenses WHERE id = ?`,
      [id],
    )
    if (!found[0]) {
      send(res, 404, { message: '激活码不存在' })
      return true
    }
    if (String(found[0].status) === 'used') {
      send(res, 400, { message: '已使用的激活码不可删除，仅支持删除未使用或已作废的激活码' })
      return true
    }
    await pool.query(`DELETE FROM xb_licenses WHERE id = ?`, [id])
    send(res, 200, { ok: true })
    return true
  }

  if (path === '/api/admin/notify-config') {
    if (method === 'GET') {
      const config = await getFeishuConfig(pool)
      send(res, 200, { config })
      return true
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      const config = await saveFeishuConfig(pool, {
        webhookUrl: body.webhookUrl !== undefined ? String(body.webhookUrl) : undefined,
        notifyOrder: body.notifyOrder !== undefined ? Boolean(body.notifyOrder) : undefined,
        notifyRegister: body.notifyRegister !== undefined ? Boolean(body.notifyRegister) : undefined,
      })
      send(res, 200, { config })
      return true
    }
  }

  if (path === '/api/admin/notify-config/test' && method === 'POST') {
    const body = await readBody(req)
    const saved = await getFeishuConfig(pool)
    const targetUrl = String(body.webhookUrl ?? saved.webhookUrl ?? '').trim()
    const result = await sendFeishuCard(targetUrl, '🔔 Xboard 飞书推送测试', 'purple', [
      '**状态：** 飞书群机器人配置生效',
      `**订单支付推送：** ${saved.notifyOrder ? '已开启' : '已关闭'}`,
      `**用户注册推送：** ${saved.notifyRegister ? '已开启' : '已关闭'}`,
      `**测试时间：** ${new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })}`,
    ])
    if (!result.ok) {
      send(res, 400, { message: result.error || '发送失败' })
      return true
    }
    send(res, 200, { ok: true })
    return true
  }

  return false
}
