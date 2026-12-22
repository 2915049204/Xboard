import './env'
import {
  checkRateLimit,
  extractClientIp,
  generateSalt,
  hashPassword,
  isLegacyHash,
  passwordOk,
  resolveCorsOrigin,
} from './security'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { basename, extname, join } from 'node:path'
import mysql from 'mysql2/promise'
import { ensureCloudSchema, routeCloud } from './cloud'
import { ensureMembership, routeMembership } from './membership'
import { ensureSoftVersions, routeAdminSoftVersions } from './soft_versions'
import { ensureTunnelDomains, routeAdminTunnelDomains } from './tunnel_domains'
import { ensureCommunity, readCommunity, saveCommunity } from './community'
import { contributorAuth } from './contributors'
import { githubStats } from './githubStats'

type Role = 'admin' | 'user'
type Status = 'active' | 'disabled'

export interface Req {
  url?: string
  method?: string
  headers: { [key: string]: string | string[] | undefined }
  socket?: { remoteAddress?: string }
  on: (event: string, cb: (...args: Buffer[]) => void) => void
}

export interface Res {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (body?: string) => void
}

const DAY = 24 * 60 * 60 * 1000
const RELEASE_DIR = process.env.XB_RELEASE_DIR || join(process.cwd(), 'data/releases')
const RELEASE_CHANNELS: Record<string, string[]> = {
  mac: ['apple', 'intel'],
  windows: ['installer', 'portable'],
  linux: ['deb', 'appimage', 'rpm'],
}



function createDbPool() {
  const host = (process.env.XB_DB_HOST || '').trim()
  const user = (process.env.XB_DB_USER || '').trim()
  const password = process.env.XB_DB_PASS ?? ''
  const database = (process.env.XB_DB_NAME || 'xboard').trim()
  if (!host || !user || !password) {
    console.warn('[xboard-web] 警告: 未配置 XB_DB_HOST / XB_DB_USER / XB_DB_PASS 环境变量，数据库请求将失败')
  }
  return mysql.createPool({
    host: host || '127.0.0.1',
    port: Number(process.env.XB_DB_PORT ?? 3306),
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: 8,
    timezone: '+08:00',
  })
}

const pool = createDbPool()

let ready: Promise<void> | null = null

function nowSql() {
  return new Date()
}

async function insertVisit(body: Record<string, unknown>, fallbackSource = 'web', ip = '') {
  const visitPath = optionalText(body.path, 160) || '/'
  if (visitPath.startsWith('/admin') || visitPath.startsWith('/api')) return
  const source = optionalText(body.source, 16) || fallbackSource
  const safeIp = ip && ip !== 'unknown' ? ip.slice(0, 64) : ''
  await pool.query(
    `INSERT INTO xb_visits (path, page, source, referrer, visitor_id, username, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      visitPath,
      optionalText(body.page, 40) || visitPath,
      source,
      optionalText(body.referrer, 180) || '直接访问',
      optionalText(body.visitorId, 64) || optionalText(body.visitor_id, 64) || `v_${randomBytes(6).toString('hex')}`,
      optionalText(body.username, 64),
      safeIp,
    ],
  )
}

function paging(query: URLSearchParams, sizeDefault = 20) {
  const pageNo = Math.max(1, Number(query.get('p') || 1) || 1)
  const pageSize = Math.min(100, Math.max(10, Number(query.get('pageSize') || sizeDefault) || sizeDefault))
  return { pageNo, pageSize, offset: (pageNo - 1) * pageSize }
}

function headerText(headers: Req['headers'], name: string) {
  const value = headers[name] ?? headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value || ''
}

function clientIp(req: Req) {
  const forwarded = headerText(req.headers, 'x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim().slice(0, 64)
  return String(headerText(req.headers, 'x-real-ip')).slice(0, 64)
}

const NORM_PAGE_SQL = `CASE
  WHEN page IN ('数据库', '/database') OR ((page IS NULL OR page = '') AND path = '/database') THEN '开发'
  WHEN page IN ('SSH', '/ftp') OR ((page IS NULL OR page = '') AND path = '/ftp') THEN '运维'
  WHEN page IS NULL OR page = '' THEN path
  ELSE page
END`

function visitFilters(query: URLSearchParams) {
  const source = query.get('source') || 'desktop'
  const page = query.get('page') || ''
  const range = query.get('range') || 'week'
  const from = query.get('from') || ''
  const to = query.get('to') || ''
  const clauses: string[] = []
  const params: unknown[] = []
  if (source && source !== 'all') {
    clauses.push('source = ?')
    params.push(source)
  }
  if (page) {
    clauses.push(`(${NORM_PAGE_SQL} = ? OR page = ? OR path = ?)`)
    params.push(page, page, page)
  }
  if (from) {
    clauses.push('created_at >= ?')
    params.push(`${from} 00:00:00`)
  } else if (!to && range === 'today') {
    clauses.push('created_at >= CURDATE()')
  } else if (!to && range === 'week') {
    clauses.push('created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)')
  }
  if (to) {
    clauses.push('created_at < DATE_ADD(?, INTERVAL 1 DAY)')
    params.push(to)
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  }
}

function iso(value: Date | string | null | undefined) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function asRole(value: unknown): Role {
  return value === 'admin' ? 'admin' : 'user'
}

function asStatus(value: unknown): Status {
  return value === 'disabled' ? 'disabled' : 'active'
}

function text(value: unknown, label: string, max = 80) {
  const raw = String(value ?? '').trim()
  if (!raw) throw Object.assign(new Error(`${label}不能为空`), { status: 400 })
  if (raw.length > max) throw Object.assign(new Error(`${label}过长`), { status: 400 })
  return raw
}

function optionalText(value: unknown, max = 200) {
  return String(value ?? '').trim().slice(0, max)
}

function asPlatform(value: unknown) {
  const platform = String(value ?? '').trim()
  if (!RELEASE_CHANNELS[platform]) throw Object.assign(new Error('平台无效'), { status: 400 })
  return platform
}

function asChannel(platform: string, value: unknown) {
  const channel = String(value ?? '').trim()
  if (!RELEASE_CHANNELS[platform]?.includes(channel)) throw Object.assign(new Error('安装包类型无效'), { status: 400 })
  return channel
}

function asVersion(value: unknown) {
  const version = text(value, '版本号', 32)
  if (!/^\d+(?:\.\d+){0,3}(?:[-a-zA-Z0-9.]+)?$/.test(version)) {
    throw Object.assign(new Error('版本号格式不正确，例如 1.0.0'), { status: 400 })
  }
  return version
}

function safeFileName(name: string) {
  const base = basename(name).replace(/[^\w.\-+()[\]]+/g, '_')
  return base.slice(0, 120) || 'package.bin'
}

function mimeForName(name: string) {
  const ext = extname(name).toLowerCase()
  if (ext === '.dmg') return 'application/x-apple-diskimage'
  if (ext === '.pkg') return 'application/octet-stream'
  if (ext === '.exe' || ext === '.msi') return 'application/octet-stream'
  if (ext === '.zip') return 'application/zip'
  if (ext === '.deb') return 'application/vnd.debian.binary-package'
  if (ext === '.rpm') return 'application/x-rpm'
  if (ext === '.appimage') return 'application/octet-stream'
  return 'application/octet-stream'
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function mapRelease(row: mysql.RowDataPacket) {
  return {
    id: String(row.id),
    version: String(row.version || ''),
    platform: String(row.platform || ''),
    channel: String(row.channel || ''),
    filename: String(row.filename || ''),
    url: `/api/releases/file/${row.id}`,
    sizeBytes: Number(row.size_bytes || 0),
    sizeLabel: formatSize(Number(row.size_bytes || 0)),
    notes: String(row.notes || ''),
    forceUpdate: Number(row.force_update) === 1,
    status: asStatus(row.status),
    createdAt: iso(row.created_at),
  }
}

function readRawBody(req: Req, max = 200 * 1024 * 1024) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) {
        reject(Object.assign(new Error('安装包不能超过 200MB'), { status: 400 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function sendDownload(res: Res, filepath: string, filename: string, size: number) {
  try {
    const info = await stat(filepath)
    const nodeRes = res as unknown as ServerResponse
    nodeRes.statusCode = 200
    nodeRes.setHeader('Content-Type', mimeForName(filename))
    nodeRes.setHeader('Content-Length', String(size || info.size))
    nodeRes.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
    createReadStream(filepath).pipe(nodeRes)
  } catch {
    send(res, 404, { message: '安装包文件不存在' })
  }
}

function parseVersionParts(value: string) {
  return String(value)
    .trim()
    .replace(/^v/i, '')
    .split(/[^\d]+/)
    .filter(Boolean)
    .map((part) => Number(part) || 0)
}

function versionNewer(remote: string, local: string) {
  const a = parseVersionParts(remote)
  const b = parseVersionParts(local)
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

function versionKey(value: string) {
  return String(value).trim().replace(/^v/i, '') || String(value).trim()
}

async function publicDownloads() {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT * FROM xb_releases WHERE TRIM(status) = 'active' ORDER BY id DESC`,
  )
  const items = rows.map(mapRelease)
  const downloads: Record<string, Record<string, ReturnType<typeof mapRelease>>> = {
    mac: {},
    windows: {},
    linux: {},
  }
  for (const item of items) {
    const plat = item.platform.trim().toLowerCase()
    const chan = item.channel.trim().toLowerCase()
    const bucket = downloads[plat]
    if (!bucket || bucket[chan]) continue
    bucket[chan] = item
  }
  const grouped = new Map<
    string,
    {
      version: string
      notes: string
      forceUpdate: boolean
      createdAt: string | null
      files: ReturnType<typeof mapRelease>[]
    }
  >()
  for (const item of items) {
    const key = versionKey(item.version)
    const cur = grouped.get(key)
    if (!cur) {
      grouped.set(key, {
        version: item.version,
        notes: item.notes,
        forceUpdate: item.forceUpdate,
        createdAt: item.createdAt,
        files: [item],
      })
      continue
    }
    cur.files.push(item)
    cur.forceUpdate = cur.forceUpdate || item.forceUpdate
    if ((item.notes || '').length > (cur.notes || '').length) cur.notes = item.notes
    if (!cur.createdAt || (item.createdAt && item.createdAt > cur.createdAt)) cur.createdAt = item.createdAt
  }
  const versions = [...grouped.values()].sort((a, b) => {
    if (versionNewer(a.version, b.version)) return -1
    if (versionNewer(b.version, a.version)) return 1
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  })
  const latest = versions[0] || null
  return {
    latestVersion: latest?.version || '',
    forceUpdate: Boolean(latest?.forceUpdate),
    downloads,
    versions,
  }
}

async function hasColumn(table: string, column: string) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  )
  return Number(rows[0]?.n) > 0
}

async function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_users (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(128) NOT NULL,
        salt VARCHAR(64) NOT NULL,
        nickname VARCHAR(64) DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_sessions (
        token VARCHAR(64) PRIMARY KEY,
        user_id BIGINT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      if (!(await hasColumn('xb_sessions', 'device_name'))) {
        await pool.query(`ALTER TABLE xb_sessions ADD COLUMN device_name VARCHAR(120) DEFAULT ''`)
      }
      if (!(await hasColumn('xb_sessions', 'platform'))) {
        await pool.query(`ALTER TABLE xb_sessions ADD COLUMN platform VARCHAR(32) DEFAULT ''`)
      }
      if (!(await hasColumn('xb_sessions', 'last_seen'))) {
        await pool.query(`ALTER TABLE xb_sessions ADD COLUMN last_seen DATETIME DEFAULT NULL`)
      }
      if (!(await hasColumn('xb_sessions', 'ip'))) {
        await pool.query(`ALTER TABLE xb_sessions ADD COLUMN ip VARCHAR(64) DEFAULT ''`)
      }
      if (!(await hasColumn('xb_sessions', 'location'))) {
        await pool.query(`ALTER TABLE xb_sessions ADD COLUMN location VARCHAR(120) DEFAULT ''`)
      }
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_login_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        action VARCHAR(32) NOT NULL DEFAULT 'login',
        device_name VARCHAR(120) DEFAULT '',
        platform VARCHAR(32) DEFAULT '',
        ip VARCHAR(64) DEFAULT '',
        location VARCHAR(120) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_time (user_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_connections (
        id VARCHAR(64) NOT NULL,
        user_id BIGINT NOT NULL,
        profile_type VARCHAR(32) NOT NULL,
        name VARCHAR(128) NOT NULL,
        host VARCHAR(255) NOT NULL,
        port INT NOT NULL,
        username VARCHAR(128) DEFAULT '',
        password TEXT,
        database_name TEXT,
        redis_db BIGINT DEFAULT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, id),
        INDEX idx_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      if (!(await hasColumn('xb_users', 'role'))) {
        await pool.query(`ALTER TABLE xb_users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'user'`)
      }
      if (!(await hasColumn('xb_users', 'email'))) {
        await pool.query(`ALTER TABLE xb_users ADD COLUMN email VARCHAR(120) DEFAULT NULL`)
      }
      if (!(await hasColumn('xb_users', 'status'))) {
        await pool.query(`ALTER TABLE xb_users ADD COLUMN status VARCHAR(16) NOT NULL DEFAULT 'active'`)
      }
      if (!(await hasColumn('xb_users', 'last_login_at'))) {
        await pool.query(`ALTER TABLE xb_users ADD COLUMN last_login_at DATETIME DEFAULT NULL`)
      }
      try {
        await pool.query(`ALTER TABLE xb_users MODIFY username VARCHAR(120) NOT NULL COMMENT '登录用户名'`)
      } catch {
        /* ignore */
      }
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_email_codes (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        email VARCHAR(120) NOT NULL,
        purpose VARCHAR(32) NOT NULL,
        code_hash VARCHAR(128) NOT NULL,
        expires_at DATETIME NOT NULL,
        used_at DATETIME DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_email_purpose (email, purpose),
        INDEX idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_feedback (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        content TEXT NOT NULL,
        contact VARCHAR(150) NOT NULL DEFAULT '',
        image_url VARCHAR(2048) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)

      await pool.query(`CREATE TABLE IF NOT EXISTS xb_ads (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        title VARCHAR(120) NOT NULL,
        slot VARCHAR(40) NOT NULL,
        content VARCHAR(500) NOT NULL,
        link VARCHAR(180) DEFAULT '',
        image VARCHAR(500) DEFAULT '',
        status VARCHAR(16) NOT NULL DEFAULT 'active',
        start_at DATE DEFAULT NULL,
        end_at DATE DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      if (!(await hasColumn('xb_ads', 'image'))) {
        await pool.query(`ALTER TABLE xb_ads ADD COLUMN image VARCHAR(500) DEFAULT ''`)
      }
      try {
        await pool.query(`ALTER TABLE xb_ads MODIFY COLUMN link VARCHAR(500) DEFAULT '' COMMENT '广告跳转链接'`)
      } catch {
        /* ignore if already widened */
      }
      const [[adCount]] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n FROM xb_ads`)
      if (!Number(adCount.n)) {
        await pool.query(
          `INSERT INTO xb_ads (title, slot, content, link, image, status) VALUES
           (?, ?, ?, ?, ?, 'active'),
           (?, ?, ?, ?, ?, 'active'),
           (?, ?, ?, ?, ?, 'active')`,
          [
            '境外轻量服务器',
            '客户端侧栏',
            '2核4G · 30M带宽 · ¥199/年起',
            '',
            'https://img.alicdn.com/imgextra/i4/O1CN01dHfl4eWAWjE3FPXQ_!!2663254950-49-fleamarket.webp',
            'Xboard Free',
            '首页横幅',
            '数据库、Redis、SSH 与 AI，一个软件就够了。',
            '/pricing',
            '',
            '下载客户端',
            '下载区',
            'macOS Apple 芯片已提供安装包。',
            '/#download',
            '',
          ],
        )
      }
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_visits (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        path VARCHAR(180) NOT NULL,
        page VARCHAR(40) DEFAULT '',
        source VARCHAR(16) DEFAULT 'web',
        referrer VARCHAR(180) DEFAULT '',
        visitor_id VARCHAR(64) NOT NULL,
        username VARCHAR(64) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_created (created_at),
        INDEX idx_path (path),
        INDEX idx_source (source)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      for (const sql of [
        `ALTER TABLE xb_visits ADD COLUMN page VARCHAR(40) DEFAULT ''`,
        `ALTER TABLE xb_visits ADD COLUMN source VARCHAR(16) DEFAULT 'web'`,
        `ALTER TABLE xb_visits ADD COLUMN username VARCHAR(64) DEFAULT ''`,
        `ALTER TABLE xb_visits ADD COLUMN ip VARCHAR(64) DEFAULT ''`,
        `ALTER TABLE xb_visits ADD INDEX idx_source_created (source, created_at)`,
      ]) {
        try {
          await pool.query(sql)
        } catch {
          /* already exists */
        }
      }
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_ad_clicks (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        ad_id BIGINT NOT NULL,
        slot VARCHAR(40) DEFAULT '',
        source VARCHAR(40) DEFAULT '',
        visitor_id VARCHAR(64) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ad (ad_id),
        INDEX idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_admin_sessions (
        token VARCHAR(64) PRIMARY KEY,
        user_id BIGINT NOT NULL,
        expires_at DATETIME NOT NULL,
        INDEX idx_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_releases (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        version VARCHAR(32) NOT NULL,
        platform VARCHAR(16) NOT NULL,
        channel VARCHAR(24) NOT NULL,
        filename VARCHAR(180) NOT NULL,
        filepath VARCHAR(255) NOT NULL,
        size_bytes BIGINT DEFAULT 0,
        notes VARCHAR(500) DEFAULT '',
        force_update TINYINT(1) DEFAULT 0,
        status VARCHAR(16) DEFAULT 'active',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_pub (status, platform, channel, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await pool.query(`CREATE TABLE IF NOT EXISTS xb_downloads (
        id BIGINT PRIMARY KEY AUTO_INCREMENT,
        release_id BIGINT NOT NULL,
        version VARCHAR(32) NOT NULL,
        platform VARCHAR(16) NOT NULL,
        channel VARCHAR(24) NOT NULL,
        filename VARCHAR(180) NOT NULL,
        ip VARCHAR(64) DEFAULT '',
        user_agent VARCHAR(255) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_created (created_at),
        INDEX idx_release (release_id),
        INDEX idx_version (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      await mkdir(RELEASE_DIR, { recursive: true })
      const [admins] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id FROM xb_users WHERE role = 'admin' LIMIT 1`,
      )
      if (!admins.length) {
        const [named] = await pool.query<mysql.RowDataPacket[]>(
          `SELECT id FROM xb_users WHERE username = 'admin' LIMIT 1`,
        )
        if (named.length) {
          await pool.query(`UPDATE xb_users SET role = 'admin', status = 'active' WHERE id = ?`, [named[0].id])
        } else {
          const salt = generateSalt()
          const initPass = (process.env.XB_ADMIN_INIT_PASS || '').trim() || randomBytes(12).toString('base64url')
          if (!process.env.XB_ADMIN_INIT_PASS) {
            console.warn(`[xboard-web] 已创建初始管理员 admin，随机初始密码（仅显示一次）: ${initPass}`)
          }
          await pool.query(
            `INSERT INTO xb_users (username, password_hash, salt, nickname, email, role, status)
             VALUES (?, ?, ?, ?, ?, 'admin', 'active')`,
            ['admin', hashPassword(salt, initPass), salt, '管理员', 'hello@xboard.app'],
          )
        }
      }
      await ensureMembership(pool)
      await ensureCommunity(pool)
      await ensureCloudSchema(pool)
      await ensureSoftVersions(pool)
      await ensureTunnelDomains(pool)
    })().catch((error) => {
      ready = null
      throw error
    })
  }
  await ready
}

function send(res: Res, status: number, data: unknown, req?: Req) {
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

function mapAd(row: mysql.RowDataPacket) {
  return {
    id: Number(row.id),
    title: String(row.title || ''),
    slot: String(row.slot || ''),
    content: String(row.content || ''),
    link: String(row.link || ''),
    image: String(row.image || ''),
    status: asStatus(row.status),
    startAt: row.start_at ? String(row.start_at).slice(0, 10) : '',
    endAt: row.end_at ? String(row.end_at).slice(0, 10) : '',
    createdAt: iso(row.created_at),
    clicks: Number(row.clicks || 0),
    clicksToday: Number(row.clicks_today || 0),
  }
}

function header(req: Req, name: string) {
  const value = req.headers[name] ?? req.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

async function uploadStarImage(buf: Buffer, mime: string, filename: string) {
  const imgKey = (process.env.XB_IMG_KEY || '').trim()
  if (!imgKey) throw Object.assign(new Error('未配置图床密钥 (XB_IMG_KEY)'), { status: 503 })
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(buf)], { type: mime }), filename)
  const response = await fetch('https://starimg.vip/api/upload', {
    method: 'POST',
    headers: { 'X-API-Key': imgKey },
    body: form,
    signal: AbortSignal.timeout(25000),
  })
  const json = (await response.json()) as { success?: boolean; url?: string; message?: string }
  if (!response.ok || !json.url) {
    throw Object.assign(new Error(json.message || '图片上传失败'), { status: 502 })
  }
  return json.url
}

function readBody(req: Req, max = 1_000_000) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) reject(Object.assign(new Error('请求体过大'), { status: 413 }))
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

function publicUser(row: mysql.RowDataPacket) {
  return {
    id: String(row.id),
    username: String(row.username),
    nickname: String(row.nickname || row.username),
    email: String(row.email || ''),
    role: asRole(row.role),
    status: asStatus(row.status),
    createdAt: iso(row.created_at),
    lastLoginAt: iso(row.last_login_at),
    planSlug: String(row.plan_slug || 'free'),
    planExpiresAt: iso(row.plan_expires_at),
  }
}

async function currentUser(req: Req) {
  const auth = header(req, 'authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!token) return null
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT u.id, u.username, u.nickname, u.email, u.role, u.status, u.created_at, u.last_login_at
     FROM xb_admin_sessions s
     JOIN xb_users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > NOW()`,
    [token],
  )
  return rows[0] ?? null
}

async function requireAdmin(req: Req) {
  const user = await currentUser(req)
  if (!user) throw Object.assign(new Error('请先登录'), { status: 401 })
  if (asRole(user.role) !== 'admin' || asStatus(user.status) !== 'active') {
    throw Object.assign(new Error('需要管理员权限'), { status: 403 })
  }
  return user
}

async function adminCount(exceptId?: number) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM xb_users WHERE role = 'admin' AND status = 'active' ${exceptId ? 'AND id <> ?' : ''}`,
    exceptId ? [exceptId] : [],
  )
  return Number(rows[0]?.n || 0)
}

function parseConnKey(raw: string) {
  const decoded = decodeURIComponent(raw)
  const index = decoded.indexOf(':')
  const userId = Number(decoded.slice(0, index))
  const id = decoded.slice(index + 1)
  if (!Number.isInteger(userId) || !id) throw Object.assign(new Error('连接不存在'), { status: 404 })
  return { userId, id }
}

async function stats() {
  const [[users]] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n, SUM(status = 'active') AS active FROM xb_users`)
  const [[connections]] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n FROM xb_connections`)
  const [[ads]] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n FROM xb_ads WHERE status = 'active'`)
  const [[visits]] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n, SUM(created_at >= CURDATE()) AS today,
            COUNT(DISTINCT CASE WHEN created_at >= CURDATE() THEN visitor_id END) AS visitors_today
     FROM xb_visits`,
  )
  const [[clicks]] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n, SUM(created_at >= CURDATE()) AS today FROM xb_ad_clicks`,
  )
  let orders = { n: 0, paid: 0, pending: 0, today: 0, paid_today: 0, revenue: 0, revenue_today: 0 }
  try {
    const [[row]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n,
              SUM(status = 'paid') AS paid,
              SUM(status = 'pending') AS pending,
              SUM(created_at >= CURDATE()) AS today,
              SUM(status = 'paid' AND IFNULL(paid_at, created_at) >= CURDATE()) AS paid_today,
              SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) AS revenue,
              SUM(CASE WHEN status = 'paid' AND IFNULL(paid_at, created_at) >= CURDATE() THEN amount ELSE 0 END) AS revenue_today
       FROM xb_orders`,
    )
    if (row) orders = row as typeof orders
  } catch {
    /* 套餐表尚未初始化 */
  }
  const [seriesRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DATE_FORMAT(d, '%m-%d') AS date,
            (SELECT COUNT(*) FROM xb_visits v WHERE DATE(v.created_at) = d) AS visits,
            (SELECT COUNT(DISTINCT visitor_id) FROM xb_visits v WHERE DATE(v.created_at) = d) AS visitors,
            (SELECT COUNT(*) FROM xb_ad_clicks c WHERE DATE(c.created_at) = d) AS clicks
     FROM (
       SELECT DATE(DATE_SUB(CURDATE(), INTERVAL seq DAY)) AS d
       FROM (
         SELECT 0 seq UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6
         UNION SELECT 7 UNION SELECT 8 UNION SELECT 9 UNION SELECT 10 UNION SELECT 11 UNION SELECT 12 UNION SELECT 13
       ) days
     ) dates
     ORDER BY d`,
  )
  const [types] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT profile_type AS type, COUNT(*) AS count FROM xb_connections GROUP BY profile_type ORDER BY count DESC`,
  )
  const [paths] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT path, COUNT(*) AS count FROM xb_visits GROUP BY path ORDER BY count DESC LIMIT 6`,
  )
  const [adRank] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT a.id, a.title, a.slot,
            COUNT(c.id) AS clicks,
            SUM(c.created_at >= CURDATE()) AS clicks_today
     FROM xb_ads a
     LEFT JOIN xb_ad_clicks c ON c.ad_id = a.id
     GROUP BY a.id, a.title, a.slot
     ORDER BY clicks DESC, a.id DESC
     LIMIT 8`,
  )
  const [recent] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT id, username, nickname, email, role, status, created_at, last_login_at,
            CASE
              WHEN plan_expires_at IS NOT NULL AND plan_expires_at < NOW() THEN 'free'
              WHEN IFNULL(plan_slug, '') = '' THEN 'free'
              ELSE plan_slug
            END AS plan_slug,
            plan_expires_at
     FROM xb_users ORDER BY created_at DESC LIMIT 5`,
  )
  return {
    users: Number(users.n || 0),
    activeUsers: Number(users.active || 0),
    connections: Number(connections.n || 0),
    activeConnections: Number(connections.n || 0),
    ads: Number(ads.n || 0),
    visitsToday: Number(visits.today || 0),
    visitorsToday: Number(visits.visitors_today || 0),
    visits: Number(visits.n || 0),
    adClicks: Number(clicks.n || 0),
    adClicksToday: Number(clicks.today || 0),
    orders: Number(orders.n || 0),
    ordersToday: Number(orders.today || 0),
    ordersPending: Number(orders.pending || 0),
    ordersPaid: Number(orders.paid || 0),
    revenue: Number(orders.revenue || 0),
    revenueToday: Number(orders.revenue_today || 0),
    series: seriesRows.map((row) => ({
      date: String(row.date),
      count: Number(row.visits || 0),
      visits: Number(row.visits || 0),
      visitors: Number(row.visitors || 0),
      clicks: Number(row.clicks || 0),
    })),
    connectionTypes: types.map((row) => ({ type: String(row.type), count: Number(row.count) })),
    topPaths: paths.map((row) => ({ path: String(row.path), count: Number(row.count) })),
    adRank: adRank.map((row) => ({
      id: Number(row.id),
      title: String(row.title || ''),
      slot: String(row.slot || ''),
      clicks: Number(row.clicks || 0),
      clicksToday: Number(row.clicks_today || 0),
    })),
    recentUsers: recent.map(publicUser),
  }
}

async function route(req: Req, res: Res, path: string, method: string, query: URLSearchParams) {
  await ensureSchema()

  if (method === 'POST' && path === '/api/admin/login') {
    if (!checkRateLimit(`admin-login:${extractClientIp(req.headers)}`, 10, 5 * 60 * 1000)) {
      send(res, 429, { message: '登录尝试过于频繁，请 5 分钟后再试' }, req)
      return
    }
    const body = await readBody(req)
    const account = text(body.username, '用户名', 120)
    const password = String(body.password ?? '')
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, username, nickname, email, role, status, created_at, last_login_at, password_hash, salt
       FROM xb_users WHERE username = ? OR email = ? LIMIT 1`,
      [account, account],
    )
    const user = rows[0]
    if (!user || !passwordOk(String(user.password_hash), String(user.salt), password)) {
      send(res, 401, { message: '用户名或密码不正确' })
      return
    }
    if (asStatus(user.status) !== 'active') {
      send(res, 403, { message: '账号已停用' })
      return
    }
    if (asRole(user.role) !== 'admin') {
      send(res, 403, { message: '需要管理员权限才能登录' })
      return
    }
    if (isLegacyHash(String(user.password_hash))) {
      const nextSalt = generateSalt()
      await pool
        .query(`UPDATE xb_users SET password_hash = ?, salt = ? WHERE id = ?`, [
          hashPassword(nextSalt, password),
          nextSalt,
          user.id,
        ])
        .catch(() => undefined)
    }
    const token = randomBytes(24).toString('hex')
    await pool.query(`DELETE FROM xb_admin_sessions WHERE user_id = ? OR expires_at < NOW()`, [user.id])
    await pool.query(`INSERT INTO xb_admin_sessions (token, user_id, expires_at) VALUES (?, ?, ?)`, [
      token,
      user.id,
      new Date(Date.now() + 7 * DAY),
    ])
    await pool.query(`UPDATE xb_users SET last_login_at = ? WHERE id = ?`, [nowSql(), user.id])
    user.last_login_at = nowSql()
    send(res, 200, { token, user: publicUser(user) })
    return
  }

  if (method === 'POST' && path === '/api/admin/track') {
    const body = await readBody(req)
    await insertVisit(body, 'web', extractClientIp(req.headers, req.socket?.remoteAddress))
    send(res, 200, { ok: true })
    return
  }

  const admin = await requireAdmin(req)
  if (path === '/api/admin/community' && (method === 'GET' || method === 'PUT')) {
    res.setHeader('Cache-Control', 'no-store')
    send(res, 200, method === 'GET'
      ? await readCommunity(pool, 'admin')
      : await saveCommunity(pool, await readBody(req, 5 * 1024 * 1024)), req)
    return
  }
  if (method === 'GET' && path === '/api/admin/feedback') {
    const page = Math.max(1, Math.min(1000000, parseInt(query.get('page') || '1', 10) || 1))
    const [counts] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS total FROM xb_feedback')
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT id, content, contact, image_url, created_at FROM xb_feedback ORDER BY id DESC LIMIT 20 OFFSET ?',
      [(page - 1) * 20],
    )
    res.setHeader('Cache-Control', 'no-store')
    send(res, 200, {
      total: Number(counts[0].total),
      items: rows.map(row => ({
        id: row.id, content: row.content, contact: row.contact,
        imageUrl: row.image_url, createdAt: iso(row.created_at),
      })),
    })
    return
  }
  if (await routeMembership(pool, req, res, path, method, admin, query)) return
  if (await routeAdminSoftVersions(pool, req, res, path, method, admin, query)) return
  if (await routeAdminTunnelDomains(pool, req, res, path, method, admin)) return

  if (method === 'POST' && path === '/api/admin/logout') {
    const token = (header(req, 'authorization') ?? '').replace('Bearer ', '')
    await pool.query(`DELETE FROM xb_admin_sessions WHERE token = ?`, [token])
    send(res, 200, { ok: true })
    return
  }

  if (method === 'GET' && path === '/api/admin/me') {
    send(res, 200, { user: publicUser(admin) })
    return
  }

  if (method === 'GET' && path === '/api/admin/stats') {
    send(res, 200, await stats())
    return
  }

  if (path === '/api/admin/users') {
    if (method === 'GET') {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id, username, nickname, email, role, status, created_at, last_login_at,
                CASE
                  WHEN plan_expires_at IS NOT NULL AND plan_expires_at < NOW() THEN 'free'
                  WHEN IFNULL(plan_slug, '') = '' THEN 'free'
                  ELSE plan_slug
                END AS plan_slug,
                plan_expires_at
         FROM xb_users ORDER BY id DESC`,
      )
      send(res, 200, { users: rows.map(publicUser) })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const username = text(body.username, '用户名', 64)
      const password = String(body.password ?? '')
      if (password.length < 6) {
        send(res, 400, { message: '密码至少 6 位' })
        return
      }
      const [exists] = await pool.query<mysql.RowDataPacket[]>(`SELECT id FROM xb_users WHERE username = ?`, [username])
      if (exists.length) {
        send(res, 400, { message: '用户名已存在' })
        return
      }
      const salt = randomBytes(16).toString('hex')
      const [result] = await pool.query<mysql.ResultSetHeader>(
        `INSERT INTO xb_users (username, password_hash, salt, nickname, email, role, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          username,
          hashPassword(salt, password),
          salt,
          text(body.nickname, '昵称'),
          optionalText(body.email, 120),
          asRole(body.role),
          asStatus(body.status),
        ],
      )
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id, username, nickname, email, role, status, created_at, last_login_at, plan_slug, plan_expires_at FROM xb_users WHERE id = ?`,
        [result.insertId],
      )
      send(res, 200, { user: publicUser(rows[0]) })
      return
    }
  }

  const userDetailMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/detail$/)
  if (userDetailMatch && method === 'GET') {
    const userId = Number(decodeURIComponent(userDetailMatch[1]))
    const [found] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, username, nickname, email, role, status, created_at, last_login_at,
              CASE
                WHEN plan_expires_at IS NOT NULL AND plan_expires_at < NOW() THEN 'free'
                WHEN IFNULL(plan_slug, '') = '' THEN 'free'
                ELSE plan_slug
              END AS plan_slug,
              plan_expires_at
       FROM xb_users WHERE id = ?`,
      [userId],
    )
    const user = found[0]
    if (!user) {
      send(res, 404, { message: '用户不存在' })
      return
    }
    const [connRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, profile_type, name, host, port, username, database_name, updated_at
       FROM xb_connections
       WHERE user_id = ?
       ORDER BY updated_at DESC`,
      [userId],
    )
    const opsSet = new Set(['ssh', 'ssh-tunnel', 'rdp', 'telnet', 'serial', 'ftp', 'sftp'])
    let devCount = 0
    let opsCount = 0
    const connections = connRows.map((row) => {
      const type = String(row.profile_type || '').trim()
      const category = opsSet.has(type.toLowerCase()) ? 'ops' : 'dev'
      if (category === 'ops') opsCount += 1
      else devCount += 1
      return {
        id: String(row.id),
        type,
        category,
        name: String(row.name || ''),
        host: String(row.host || ''),
        port: Number(row.port || 0),
        username: String(row.username || ''),
        databaseName: String(row.database_name || ''),
        updatedAt: iso(row.updated_at),
      }
    })

    const [sessionRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT LEFT(token, 12) AS id,
              IFNULL(device_name, '') AS device_name,
              IFNULL(platform, '') AS platform,
              IFNULL(ip, '') AS ip,
              IFNULL(location, '') AS location,
              created_at,
              last_seen
       FROM xb_sessions
       WHERE user_id = ?
       ORDER BY IFNULL(last_seen, created_at) DESC
       LIMIT 50`,
      [userId],
    )
    const devices = sessionRows.map((row) => ({
      id: String(row.id || ''),
      deviceName: String(row.device_name || '') || (row.platform === 'mac' ? 'Mac' : row.platform === 'windows' ? 'Windows PC' : row.platform === 'linux' ? 'Linux' : '未知设备'),
      platform: String(row.platform || ''),
      ip: String(row.ip || ''),
      location: String(row.location || ''),
      createdAt: iso(row.created_at),
      lastSeen: iso(row.last_seen || row.created_at),
    }))

    let loginLogs: Array<{
      id: number | string
      action: string
      deviceName: string
      platform: string
      ip: string
      location: string
      createdAt: string | null
    }> = []
    try {
      const [logRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id, action,
                IFNULL(device_name, '') AS device_name,
                IFNULL(platform, '') AS platform,
                IFNULL(ip, '') AS ip,
                IFNULL(location, '') AS location,
                created_at
         FROM xb_login_logs
         WHERE user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 100`,
        [userId],
      )
      loginLogs = logRows.map((row) => ({
        id: Number(row.id),
        action: String(row.action || 'login'),
        deviceName: String(row.device_name || '') || (row.platform === 'mac' ? 'Mac' : row.platform === 'windows' ? 'Windows PC' : row.platform === 'linux' ? 'Linux' : '未知设备'),
        platform: String(row.platform || ''),
        ip: String(row.ip || ''),
        location: String(row.location || ''),
        createdAt: iso(row.created_at),
      }))
    } catch {
      loginLogs = []
    }
    if (!loginLogs.length && devices.length) {
      loginLogs = devices.map((d, idx) => ({
        id: `session-${idx}-${d.id}`,
        action: 'login',
        deviceName: d.deviceName,
        platform: d.platform,
        ip: d.ip,
        location: d.location,
        createdAt: d.lastSeen || d.createdAt,
      }))
    }

    const latestActiveAt =
      iso(user.last_login_at) ||
      loginLogs[0]?.createdAt ||
      devices[0]?.lastSeen ||
      null

    send(res, 200, {
      user: {
        ...publicUser(user),
        lastLoginAt: latestActiveAt,
      },
      summary: {
        totalConnections: connections.length,
        devConnections: devCount,
        opsConnections: opsCount,
        activeDevices: devices.length,
        loginLogCount: loginLogs.length,
      },
      connections,
      devices,
      loginLogs,
    })
    return
  }

  const userMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/)
  if (userMatch) {
    const userId = Number(decodeURIComponent(userMatch[1]))
    const [found] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, username, nickname, email, role, status, created_at, last_login_at, plan_slug, plan_expires_at FROM xb_users WHERE id = ?`,
      [userId],
    )
    const user = found[0]
    if (!user) {
      send(res, 404, { message: '用户不存在' })
      return
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      const username = text(body.username, '用户名', 64)
      const [dup] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id FROM xb_users WHERE username = ? AND id <> ?`,
        [username, userId],
      )
      if (dup.length) {
        send(res, 400, { message: '用户名已存在' })
        return
      }
      const nextRole = asRole(body.role)
      const nextStatus = asStatus(body.status)
      if (userId === Number(admin.id) && (nextRole !== 'admin' || nextStatus !== 'active')) {
        send(res, 400, { message: '不能停用或降级当前管理员' })
        return
      }
      if (asRole(user.role) === 'admin' && asStatus(user.status) === 'active' && (nextRole !== 'admin' || nextStatus !== 'active') && (await adminCount(userId)) === 0) {
        send(res, 400, { message: '至少保留一名启用中的管理员' })
        return
      }
      const nextPlanSlug = String(body.planSlug || user.plan_slug || 'free').trim() || 'free'
      const rawExp = body.planExpiresAt
      let nextExpiresAt: Date | null = null
      if (nextPlanSlug !== 'free' && rawExp != null && String(rawExp).trim()) {
        const parsed = new Date(String(rawExp).trim())
        if (!Number.isNaN(parsed.getTime())) nextExpiresAt = parsed
      }
      const password = String(body.password ?? '')
      if (password) {
        if (password.length < 6) {
          send(res, 400, { message: '密码至少 6 位' })
          return
        }
        const salt = randomBytes(16).toString('hex')
        await pool.query(
          `UPDATE xb_users SET username=?, nickname=?, email=?, role=?, status=?, plan_slug=?, plan_expires_at=?, password_hash=?, salt=? WHERE id=?`,
          [username, text(body.nickname, '昵称'), optionalText(body.email, 120), nextRole, nextStatus, nextPlanSlug, nextExpiresAt, hashPassword(salt, password), salt, userId],
        )
      } else {
        await pool.query(
          `UPDATE xb_users SET username=?, nickname=?, email=?, role=?, status=?, plan_slug=?, plan_expires_at=? WHERE id=?`,
          [username, text(body.nickname, '昵称'), optionalText(body.email, 120), nextRole, nextStatus, nextPlanSlug, nextExpiresAt, userId],
        )
      }
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id, username, nickname, email, role, status, created_at, last_login_at, plan_slug, plan_expires_at FROM xb_users WHERE id = ?`,
        [userId],
      )
      send(res, 200, { user: publicUser(rows[0]) })
      return
    }
    if (method === 'DELETE') {
      if (userId === Number(admin.id)) {
        send(res, 400, { message: '不能删除当前登录的管理员' })
        return
      }
      if (asRole(user.role) === 'admin' && asStatus(user.status) === 'active' && (await adminCount(userId)) === 0) {
        send(res, 400, { message: '至少保留一名启用中的管理员' })
        return
      }
      await pool.query(`DELETE FROM xb_admin_sessions WHERE user_id = ?`, [userId])
      await pool.query(`DELETE FROM xb_sessions WHERE user_id = ?`, [userId])
      await pool.query(`DELETE FROM xb_sync_state WHERE user_id = ?`, [userId])
      await pool.query(`DELETE FROM xb_connections WHERE user_id = ?`, [userId])
      await pool.query(`DELETE FROM xb_users WHERE id = ?`, [userId])
      send(res, 200, { ok: true })
      return
    }
  }

  if (path === '/api/admin/connections') {
    if (method === 'GET') {
      const { pageNo, pageSize, offset } = paging(query, 20)
      const keyword = String(query.get('q') || '').trim()
      const typeGroup = String(query.get('type') || '').trim()
      const typeMap: Record<string, string[]> = {
        MySQL: ['mysql', 'mariadb'],
        Redis: ['redis'],
        SSH: ['ssh', 'ftp', 'telnet', 'serial', 'ssh-tunnel', 'rdp'],
        MongoDB: ['mongodb'],
        SQLite: ['sqlite'],
        sqlserver: ['sqlserver', 'mssql'],
        postgres: ['postgres', 'postgresql'],
      }
      const where: string[] = []
      const params: unknown[] = []
      const mapped = typeMap[typeGroup]
      if (mapped) {
        where.push(`c.profile_type IN (${mapped.map(() => '?').join(',')})`)
        params.push(...mapped)
      } else if (typeGroup && typeGroup !== '全部') {
        where.push('c.profile_type = ?')
        params.push(typeGroup.toLowerCase())
      }
      if (keyword) {
        const like = `%${keyword.replace(/[%_]/g, '\\$&')}%`
        where.push('(c.name LIKE ? OR c.host LIKE ? OR c.username LIKE ? OR u.username LIKE ?)')
        params.push(like, like, like, like)
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const [[total]] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS n
         FROM xb_connections c
         LEFT JOIN xb_users u ON u.id = c.user_id
         ${whereSql}`,
        params,
      )
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT c.id, c.user_id, c.profile_type, c.name, c.host, c.port, c.username, c.database_name, c.updated_at, u.username AS owner
         FROM xb_connections c
         LEFT JOIN xb_users u ON u.id = c.user_id
         ${whereSql}
         ORDER BY c.updated_at DESC
         LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      )
      send(res, 200, {
        total: Number(total.n || 0),
        pageNo,
        pageSize,
        connections: rows.map((row) => ({
          id: `${row.user_id}:${row.id}`,
          ownerId: String(row.user_id),
          owner: String(row.owner || ''),
          name: String(row.name),
          type: String(row.profile_type),
          host: String(row.host),
          port: Number(row.port),
          username: String(row.username || ''),
          status: 'active',
          remark: String(row.database_name || ''),
          createdAt: iso(row.updated_at),
        })),
      })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const port = Number(body.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        send(res, 400, { message: '端口不正确' })
        return
      }
      const ownerName = optionalText(body.owner, 64) || String(admin.username)
      const [owners] = await pool.query<mysql.RowDataPacket[]>(`SELECT id FROM xb_users WHERE username = ?`, [ownerName])
      const ownerId = owners[0]?.id ?? admin.id
      const [synced] = await pool.query<mysql.RowDataPacket[]>('SELECT user_id FROM xb_sync_state WHERE user_id=?', [ownerId])
      if (synced.length) {
        send(res, 409, { message: '加密连接请在桌面端管理' })
        return
      }
      const id = randomBytes(8).toString('hex')
      await pool.query(
        `INSERT INTO xb_connections (id, user_id, profile_type, name, host, port, username, password, database_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`,
        [id, ownerId, text(body.type, '类型', 32), text(body.name, '名称'), text(body.host, '主机', 120), port, optionalText(body.username, 64), optionalText(body.remark, 200)],
      )
      send(res, 200, {
        connection: {
          id: `${ownerId}:${id}`,
          ownerId: String(ownerId),
          owner: ownerName,
          name: text(body.name, '名称'),
          type: text(body.type, '类型', 32),
          host: text(body.host, '主机', 120),
          port,
          username: optionalText(body.username, 64),
          status: 'active',
          remark: optionalText(body.remark, 200),
          createdAt: new Date().toISOString(),
        },
      })
      return
    }
  }

  const connectionMatch = path.match(/^\/api\/admin\/connections\/(.+)$/)
  if (connectionMatch) {
    const key = parseConnKey(connectionMatch[1])
    const [synced] = await pool.query<mysql.RowDataPacket[]>('SELECT user_id FROM xb_sync_state WHERE user_id=?', [key.userId])
    if (synced.length) {
      send(res, 409, { message: '加密连接请在桌面端管理' })
      return
    }
    const [found] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id FROM xb_connections WHERE user_id = ? AND id = ?`,
      [key.userId, key.id],
    )
    if (!found.length) {
      send(res, 404, { message: '连接不存在' })
      return
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      const port = Number(body.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        send(res, 400, { message: '端口不正确' })
        return
      }
      await pool.query(
        `UPDATE xb_connections SET profile_type=?, name=?, host=?, port=?, username=?, database_name=? WHERE user_id=? AND id=?`,
        [text(body.type, '类型', 32), text(body.name, '名称'), text(body.host, '主机', 120), port, optionalText(body.username, 64), optionalText(body.remark, 200), key.userId, key.id],
      )
      send(res, 200, { ok: true })
      return
    }
    if (method === 'DELETE') {
      await pool.query(`DELETE FROM xb_connections WHERE user_id = ? AND id = ?`, [key.userId, key.id])
      send(res, 200, { ok: true })
      return
    }
  }

  if (method === 'POST' && path === '/api/admin/upload') {
    const body = await readBody(req)
    const filename = optionalText(body.filename, 80) || 'image.png'
    const mime = optionalText(body.mime, 80) || 'application/octet-stream'
    const raw = String(body.data ?? '').replace(/^data:[^;]+;base64,/, '')
    const buf = Buffer.from(raw, 'base64')
    if (!buf.length) throw Object.assign(new Error('请选择图片'), { status: 400 })
    if (buf.length > 8 * 1024 * 1024) throw Object.assign(new Error('图片不能超过 8MB'), { status: 400 })
    send(res, 200, { url: await uploadStarImage(buf, mime, filename) })
    return
  }

  if (path === '/api/admin/ads') {
    if (method === 'GET') {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT a.*,
                (SELECT COUNT(*) FROM xb_ad_clicks c WHERE c.ad_id = a.id) AS clicks,
                (SELECT COUNT(*) FROM xb_ad_clicks c WHERE c.ad_id = a.id AND c.created_at >= CURDATE()) AS clicks_today
         FROM xb_ads a
         ORDER BY a.id DESC`,
      )
      send(res, 200, {
        ads: rows.map(mapAd),
      })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const [result] = await pool.query<mysql.ResultSetHeader>(
        `INSERT INTO xb_ads (title, slot, content, link, image, status, start_at, end_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          text(body.title, '标题'),
          text(body.slot, '位置', 40),
          text(body.content, '内容', 300),
          optionalText(body.link, 500),
          optionalText(body.image, 500),
          asStatus(body.status),
          optionalText(body.startAt, 10) || null,
          optionalText(body.endAt, 10) || null,
        ],
      )
      send(res, 200, { ad: { id: String(result.insertId), ...body } })
      return
    }
  }

  const adMatch = path.match(/^\/api\/admin\/ads\/([^/]+)$/)
  if (adMatch) {
    const adId = Number(decodeURIComponent(adMatch[1]))
    const [found] = await pool.query<mysql.RowDataPacket[]>(`SELECT id FROM xb_ads WHERE id = ?`, [adId])
    if (!found.length) {
      send(res, 404, { message: '广告不存在' })
      return
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      await pool.query(
        `UPDATE xb_ads SET title=?, slot=?, content=?, link=?, image=?, status=?, start_at=?, end_at=? WHERE id=?`,
        [
          text(body.title, '标题'),
          text(body.slot, '位置', 40),
          text(body.content, '内容', 300),
          optionalText(body.link, 500),
          optionalText(body.image, 500),
          asStatus(body.status),
          optionalText(body.startAt, 10) || null,
          optionalText(body.endAt, 10) || null,
          adId,
        ],
      )
      send(res, 200, { ok: true })
      return
    }
    if (method === 'DELETE') {
      await pool.query(`DELETE FROM xb_ads WHERE id = ?`, [adId])
      send(res, 200, { ok: true })
      return
    }
  }

  if (method === 'POST' && path === '/api/admin/releases/upload') {
    const filename = safeFileName(decodeURIComponent(header(req, 'x-filename') || 'package.bin'))
    const buf = await readRawBody(req)
    if (!buf.length) throw Object.assign(new Error('请选择安装包'), { status: 400 })
    const stored = `${Date.now()}-${filename}`
    const sha256 = createHash('sha256').update(buf).digest('hex')
    await mkdir(RELEASE_DIR, { recursive: true })
    await writeFile(join(RELEASE_DIR, stored), buf)
    send(res, 200, { filename, filepath: stored, sizeBytes: buf.length, sizeLabel: formatSize(buf.length), sha256 })
    return
  }

  if (path === '/api/admin/releases') {
    if (method === 'GET') {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_releases ORDER BY id DESC`)
      send(res, 200, { releases: rows.map(mapRelease) })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const platform = asPlatform(body.platform)
      const channel = asChannel(platform, body.channel)
      const filename = safeFileName(String(body.filename ?? ''))
      const filepath = safeFileName(String(body.filepath ?? ''))
      if (!filepath) throw Object.assign(new Error('请先上传安装包'), { status: 400 })
      const fileBuf = await readFile(join(RELEASE_DIR, filepath)).catch(() => null)
      const sha256 = fileBuf ? createHash('sha256').update(fileBuf).digest('hex') : optionalText(body.sha256, 64)
      const [result] = await pool.query<mysql.ResultSetHeader>(
        `INSERT INTO xb_releases (version, platform, channel, filename, filepath, size_bytes, notes, force_update, status, sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          asVersion(body.version),
          platform,
          channel,
          filename,
          filepath,
          Number(body.sizeBytes || 0),
          optionalText(body.notes, 500),
          body.forceUpdate ? 1 : 0,
          asStatus(body.status),
          sha256,
        ],
      )
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_releases WHERE id = ?`, [result.insertId])
      send(res, 200, { release: mapRelease(rows[0]) })
      return
    }
  }

  const releaseMatch = path.match(/^\/api\/admin\/releases\/([^/]+)$/)
  if (releaseMatch) {
    const releaseId = Number(decodeURIComponent(releaseMatch[1]))
    const [found] = await pool.query<mysql.RowDataPacket[]>(`SELECT * FROM xb_releases WHERE id = ?`, [releaseId])
    const row = found[0]
    if (!row) {
      send(res, 404, { message: '版本不存在' })
      return
    }
    if (method === 'PUT') {
      const body = await readBody(req)
      const platform = asPlatform(body.platform)
      const channel = asChannel(platform, body.channel)
      const nextFile = optionalText(body.filepath, 180)
      const filepath = nextFile ? safeFileName(nextFile) : String(row.filepath)
      const filename = optionalText(body.filename, 180) ? safeFileName(String(body.filename)) : String(row.filename)
      const sizeBytes = nextFile ? Number(body.sizeBytes || 0) : Number(row.size_bytes || 0)
      if (nextFile && nextFile !== String(row.filepath)) {
        await unlink(join(RELEASE_DIR, String(row.filepath))).catch(() => undefined)
      }
      let sha256 = String(row.sha256 || '').trim()
      if (nextFile || !/^[a-f0-9]{64}$/i.test(sha256)) {
        const fileBuf = await readFile(join(RELEASE_DIR, filepath)).catch(() => null)
        if (fileBuf) {
          sha256 = createHash('sha256').update(fileBuf).digest('hex')
        } else {
          const fromBody = optionalText(body.sha256, 64)
          if (/^[a-f0-9]{64}$/i.test(fromBody)) sha256 = fromBody
        }
      }
      await pool.query(
        `UPDATE xb_releases SET version=?, platform=?, channel=?, filename=?, filepath=?, size_bytes=?, notes=?, force_update=?, status=?, sha256=? WHERE id=?`,
        [
          asVersion(body.version),
          platform,
          channel,
          filename,
          filepath,
          sizeBytes,
          optionalText(body.notes, 500),
          body.forceUpdate ? 1 : 0,
          asStatus(body.status),
          sha256,
          releaseId,
        ],
      )
      send(res, 200, { ok: true })
      return
    }
    if (method === 'DELETE') {
      await unlink(join(RELEASE_DIR, String(row.filepath))).catch(() => undefined)
      await pool.query(`DELETE FROM xb_releases WHERE id = ?`, [releaseId])
      send(res, 200, { ok: true })
      return
    }
  }

  if (method === 'GET' && path === '/api/admin/visits') {
    const source = query.get('source') || 'desktop'
    const dauDays = Math.min(60, Math.max(7, Number(query.get('dauDays') || 14) || 14))
    const { where, params } = visitFilters(query)
    const sourceClause = source && source !== 'all' ? 'WHERE source = ?' : ''
    const sourceAnd = sourceClause ? `${sourceClause} AND` : 'WHERE'
    const sourceParams = source && source !== 'all' ? [source] : []

    const [[today]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS pv,
              COUNT(DISTINCT visitor_id) AS uv,
              COUNT(DISTINCT NULLIF(TRIM(username), '')) AS login_dau
       FROM xb_visits ${sourceAnd} created_at >= CURDATE()`,
      sourceParams,
    )
    const [[yesterday]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS pv,
              COUNT(DISTINCT visitor_id) AS uv
       FROM xb_visits ${sourceAnd} created_at >= DATE_SUB(CURDATE(), INTERVAL 1 DAY) AND created_at < CURDATE()`,
      sourceParams,
    )
    const [[week]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_id) AS uv
       FROM xb_visits ${sourceAnd} created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)`,
      sourceParams,
    )
    const [[month]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(DISTINCT visitor_id) AS uv
       FROM xb_visits ${sourceAnd} created_at >= DATE_SUB(CURDATE(), INTERVAL 29 DAY)`,
      sourceParams,
    )
    const [dauRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day,
              COUNT(*) AS pv,
              COUNT(DISTINCT visitor_id) AS dau,
              COUNT(DISTINCT NULLIF(TRIM(username), '')) AS login_dau
       FROM xb_visits ${sourceAnd} created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
       GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')
       ORDER BY day ASC`,
      [...sourceParams, dauDays - 1],
    )
    const [[nowRow]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today_str`,
    )
    const todayStr = String(nowRow?.today_str || new Date().toISOString().slice(0, 10))
    const [ty, tm, td] = todayStr.split('-').map(Number)
    const dauMap = new Map<string, { pv: number; dau: number; loginDau: number }>()
    for (const row of dauRows) {
      dauMap.set(String(row.day), {
        pv: Number(row.pv || 0),
        dau: Number(row.dau || 0),
        loginDau: Number(row.login_dau || 0),
      })
    }
    const dauSeries: { date: string; fullDate: string; pv: number; dau: number; loginDau: number }[] = []
    for (let i = dauDays - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(ty, (tm || 1) - 1, (td || 1) - i))
      const fullDate = d.toISOString().slice(0, 10)
      const hit = dauMap.get(fullDate)
      dauSeries.push({
        date: fullDate.slice(5),
        fullDate,
        pv: hit?.pv || 0,
        dau: hit?.dau || 0,
        loginDau: hit?.loginDau || 0,
      })
    }
    const last7 = dauSeries.slice(-7)
    const avgDau7 = last7.length
      ? Math.round((last7.reduce((sum, item) => sum + item.dau, 0) / last7.length) * 10) / 10
      : 0

    const [pages] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT ${NORM_PAGE_SQL} AS page,
              COUNT(*) AS pv,
              COUNT(DISTINCT visitor_id) AS uv
       FROM xb_visits ${where}
       GROUP BY ${NORM_PAGE_SQL}
       ORDER BY pv DESC`,
      params,
    )
    const [allPageRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT ${NORM_PAGE_SQL} AS page, COUNT(*) AS pv
       FROM xb_visits ${sourceClause}
       GROUP BY ${NORM_PAGE_SQL}
       ORDER BY pv DESC`,
      sourceParams,
    )
    const [[total]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT visitor_id) AS uv FROM xb_visits ${where}`,
      params,
    )
    const { pageNo, pageSize, offset } = paging(query)
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, path, page, source, referrer, visitor_id, username, ip, created_at
       FROM xb_visits ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    )
    send(res, 200, {
      todayPv: Number(today.pv || 0),
      todayUv: Number(today.uv || 0),
      todayLoginDau: Number(today.login_dau || 0),
      yesterdayPv: Number(yesterday.pv || 0),
      yesterdayUv: Number(yesterday.uv || 0),
      weekPv: Number(week.pv || 0),
      weekUv: Number(week.uv || 0),
      monthUv: Number(month.uv || 0),
      avgDau7,
      filteredUv: Number(total.uv || 0),
      total: Number(total.n || 0),
      pageNo,
      pageSize,
      dauSeries,
      allPages: allPageRows.map((row) => String(row.page || '/')),
      pages: pages.map((row) => ({
        page: String(row.page || '/'),
        pv: Number(row.pv || 0),
        uv: Number(row.uv || 0),
      })),
      visits: rows.map((row) => ({
        id: String(row.id),
        path: row.path,
        page: row.page || row.path,
        source: row.source || 'web',
        referrer: row.referrer || '直接访问',
        visitorId: row.visitor_id,
        username: row.username || '',
        ip: row.ip || '',
        createdAt: iso(row.created_at),
      })),
    })
    return
  }

  if (method === 'GET' && path === '/api/admin/downloads') {
    const { pageNo, pageSize, offset } = paging(query)
    const [[today]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM xb_downloads WHERE created_at >= CURDATE()`,
    )
    const [[week]] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM xb_downloads WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)`,
    )
    const [[total]] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS n FROM xb_downloads`)
    const [versions] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT version,
              COUNT(*) AS n,
              SUM(platform = 'windows') AS windows,
              SUM(platform = 'mac') AS mac,
              SUM(platform = 'linux') AS linux
       FROM xb_downloads
       GROUP BY version
       ORDER BY MAX(id) DESC`,
    )
    const [platforms] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT platform, COUNT(*) AS n FROM xb_downloads GROUP BY platform ORDER BY n DESC`,
    )
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, release_id, version, platform, channel, filename, ip, created_at
       FROM xb_downloads
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [pageSize, offset],
    )
    send(res, 200, {
      today: Number(today.n || 0),
      week: Number(week.n || 0),
      total: Number(total.n || 0),
      pageNo,
      pageSize,
      versions: versions.map((row) => ({
        version: String(row.version || ''),
        count: Number(row.n || 0),
        windows: Number(row.windows || 0),
        mac: Number(row.mac || 0),
        linux: Number(row.linux || 0),
      })),
      platforms: platforms.map((row) => ({
        platform: String(row.platform || ''),
        count: Number(row.n || 0),
      })),
      records: rows.map((row) => ({
        id: String(row.id),
        releaseId: String(row.release_id),
        version: String(row.version || ''),
        platform: String(row.platform || ''),
        channel: String(row.channel || ''),
        filename: String(row.filename || ''),
        ip: String(row.ip || ''),
        createdAt: iso(row.created_at),
      })),
    })
    return
  }

  send(res, 404, { message: '接口不存在' })
}

export async function handleAdminApi(req: Req, res: Res, registrationMode: 'confirm' | 'email' = 'email') {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname
  const method = (req.method ?? 'GET').toUpperCase()
  if (method === 'OPTIONS' && (path.startsWith('/api/admin') || path.startsWith('/api/auth') || path.startsWith('/api/cloud') || path.startsWith('/api/plans') || path.startsWith('/api/orders') || path.startsWith('/api/pay') || path.startsWith('/api/ads') || path.startsWith('/api/visits') || path.startsWith('/api/releases'))) {
    send(res, 204, {}, req)
    return true
  }
  if (/^\/api\/contributors\/(start|callback|status|stats)$/.test(path) && method === 'GET') {
    try {
      await ensureSchema()
      const { github } = await readCommunity(pool, 'repos')
      if (path === '/api/contributors/stats') {
        res.setHeader('Cache-Control', 'no-store')
        send(res, 200, await githubStats(github), req)
        return true
      }
      await contributorAuth(req, res, url, github)
    } catch {
      send(res, 503, { message: 'GitHub unavailable' }, req)
    }
    return true
  }
  if (path === '/api/community' && method === 'GET') {
    try {
      await ensureSchema()
      res.setHeader('Cache-Control', 'no-store')
      send(res, 200, await readCommunity(pool, url.searchParams.get('view') === 'repos' ? 'repos' : 'public'), req)
    } catch {
      send(res, 503, { message: '社区配置暂时不可用' }, req)
    }
    return true
  }
  if (path.startsWith('/api/cloud/') || path === '/api/auth/register') {
    try {
      await ensureSchema()
      await routeCloud(pool, req, res, path, method, url.searchParams, registrationMode)
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === 'number' ? (error as { status: number }).status : 500
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, status, { message })
    }
    return true
  }
  if (path === '/api/feedback' && method === 'POST') {
    const ip = clientIp(req) || req.socket?.remoteAddress || 'unknown'
    if (!checkRateLimit('feedback:' + ip, 8, 5 * 60 * 1000)) {
      send(res, 429, { message: '提交过于频繁，请稍后再试' })
      return true
    }
    if (header(req, 'content-type')?.split(';')[0].trim() !== 'application/json') {
      send(res, 415, { message: '请使用 JSON 提交反馈' })
      return true
    }
    const body = await readBody(req, 7 * 1024 * 1024).catch(() => null)
    const content = typeof body?.content === 'string' ? body.content.trim() : ''
    const contact = typeof body?.contact === 'string' ? body.contact.trim() : ''
    if (!body || !content || content.length > 3000 || contact.length > 150) {
      send(res, 400, { message: '请填写 1–3000 字的反馈，联系方式不超过 150 字' })
      return true
    }
    let imageUrl: string | null = null
    try {
      await ensureSchema()
      if (body.image) {
        const match = typeof body.image === 'string' && /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.image)
        const buffer = match && Buffer.from(match[2], 'base64')
        const kind = buffer && (
          buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' :
          buffer.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpeg' :
          buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null
        )
        if (!match || !buffer || buffer.length > 5 * 1024 * 1024 || kind !== match[1]) {
          send(res, 400, { message: '请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片' })
          return true
        }
        try {
          imageUrl = await uploadStarImage(buffer, 'image/' + kind, 'feedback-' + Date.now() + '.' + kind)
          if (new URL(imageUrl).protocol !== 'https:' || imageUrl.length > 2048) throw new Error()
        } catch {
          send(res, 502, { message: '截图上传失败，请重试或移除截图后提交' })
          return true
        }
      }
      await pool.execute('INSERT INTO xb_feedback (content, contact, image_url) VALUES (?, ?, ?)', [content, contact, imageUrl])
      send(res, 201, { ok: true })
    } catch {
      send(res, 500, { message: '反馈保存失败，请稍后重试' })
    }
    return true
  }
  if (path === '/api/releases' && method === 'GET') {
    try {
      await ensureSchema()
      send(res, 200, await publicDownloads())
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  const fileMatch = path.match(/^\/api\/releases\/file\/([^/]+)$/)
  if (fileMatch && method === 'GET') {
    try {
      await ensureSchema()
      const releaseId = Number(decodeURIComponent(fileMatch[1]))
      const [found] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT * FROM xb_releases WHERE id = ? AND TRIM(status) = 'active'`,
        [releaseId],
      )
      const row = found[0]
      if (!row) {
        send(res, 404, { message: '安装包不存在' })
        return true
      }
      await pool.query(
        `INSERT INTO xb_downloads (release_id, version, platform, channel, filename, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(row.id),
          String(row.version || ''),
          String(row.platform || ''),
          String(row.channel || ''),
          String(row.filename || ''),
          clientIp(req),
          String(headerText(req.headers, 'user-agent')).slice(0, 255),
        ],
      ).catch(() => undefined)
      await sendDownload(res, join(RELEASE_DIR, String(row.filepath)), String(row.filename), Number(row.size_bytes || 0))
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  if (path === '/api/visits/track' && method === 'POST') {
    if (!checkRateLimit(`visit:${extractClientIp(req.headers)}`, 120, 60 * 1000)) {
      send(res, 429, { message: '请求过于频繁' }, req)
      return true
    }
    try {
      await ensureSchema()
      await insertVisit(await readBody(req), 'desktop', extractClientIp(req.headers, req.socket?.remoteAddress))
      send(res, 200, { ok: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  if (path === '/api/ads/click' && method === 'POST') {
    if (!checkRateLimit(`ad-click:${extractClientIp(req.headers)}`, 120, 60 * 1000)) {
      send(res, 429, { message: '请求过于频繁' }, req)
      return true
    }
    try {
      await ensureSchema()
      const body = await readBody(req)
      const adId = Number(body.adId ?? body.id)
      if (!Number.isInteger(adId) || adId <= 0) {
        send(res, 400, { message: '广告无效' })
        return true
      }
      const [found] = await pool.query<mysql.RowDataPacket[]>(`SELECT id, slot FROM xb_ads WHERE id = ?`, [adId])
      if (!found.length) {
        send(res, 404, { message: '广告不存在' })
        return true
      }
      await pool.query(
        `INSERT INTO xb_ad_clicks (ad_id, slot, source, visitor_id) VALUES (?, ?, ?, ?)`,
        [
          adId,
          String(found[0].slot || ''),
          optionalText(body.source, 40) || 'web',
          optionalText(body.visitorId, 64) || `v_${randomBytes(6).toString('hex')}`,
        ],
      )
      send(res, 200, { ok: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  if (path === '/api/ads') {
    try {
      await ensureSchema()
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT * FROM xb_ads
         WHERE status = 'active'
           AND (start_at IS NULL OR start_at <= CURDATE())
           AND (end_at IS NULL OR end_at >= CURDATE())
         ORDER BY id DESC`,
      )
      send(res, 200, { ads: rows.map(mapAd) })
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  if (path === '/api/plans' || path.startsWith('/api/orders') || path.startsWith('/api/pay')) {
    try {
      await ensureSchema()
      const handled = await routeMembership(pool, req, res, path, method, null, url.searchParams)
      if (!handled) send(res, 405, { message: '方法不允许' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '服务器错误'
      send(res, 500, { message })
    }
    return true
  }
  if (!path.startsWith('/api/admin')) return false
  try {
    await route(req, res, path, method, url.searchParams)
  } catch (error) {
    const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status?: number }).status) : 500
    const message = error instanceof Error ? error.message : '服务器错误'
    send(res, status || 500, { message })
  }
  return true
}
