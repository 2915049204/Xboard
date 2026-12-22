<script setup lang="ts">
defineOptions({ name: 'HomeView' })

import { computed, defineAsyncComponent, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch, type VNode } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NInput, NModal, useDialog, useMessage, type DropdownOption } from 'naive-ui'
import { AddOutline, DesktopOutline, SearchOutline } from '@vicons/ionicons5'
import { api, cloudListAds, cloudTrackAdClick, type CloudAd, type MysqlCfg, type QueryResult } from '@/api'
import { isWriteSql } from '@/utils/extractSql'
import { recordsFromQuery } from '@/utils/exportResult'
import { withTimeout } from '@/utils/timeout'
import HomeAssistant from '@/components/HomeAssistant.vue'
import DbEngineIcon from '@/components/DbEngineIcon.vue'
import { menuIcon } from '@/components/icons/lucideIcons'
import type { AiChipItem, AiDomain } from '@/components/SqlAiChat.vue'
import { useSessionsStore } from '@/stores/sessions'
import { engineMeta, isMysqlFamily, isServerDraft, systemDatabaseNames, type ConnDraft, type DbEngine, type ServerKind } from '@/utils/connectionKinds'
import { mergeSshExtras, sshTagIconStyle } from '@/utils/sshConfig'

const SqlAiChat = defineAsyncComponent(() => import('@/components/SqlAiChat.vue'))
const NewConnectionWizard = defineAsyncComponent(() => import('@/components/NewConnectionWizard.vue'))

const router = useRouter()
const message = useMessage()
const dialog = useDialog()
const sessions = useSessionsStore()
const search = ref('')
const showWizard = ref(false)
const wizardEditing = ref<ConnDraft | null>(null)
const selectedId = ref<string | null>(localStorage.getItem('xb-home-selected-id'))
const ctxMenu = ref({ show: false, x: 0, y: 0, id: '' })
const connView = ref({
  show: false,
  id: '',
  name: '',
  engine: '',
  host: '',
  port: '',
  username: '',
  database: '',
  connected: false,
})
const selectedDb = ref('')
const homeDbs = ref<string[]>([])
const homeTables = ref<string[]>([])
const homeColumns = ref<Record<string, string>>({})
const homeLive = ref(false)
const AD_DISMISS_KEY = 'xb-sidebar-ads-dismissed-v2'
const dismissedAdIds = ref<Set<string>>(readDismissedAdIds())
const allSidebarAds = ref<CloudAd[]>([])
const adIndex = ref(0)
const adHover = ref(false)
const sidebarAds = computed(() =>
  allSidebarAds.value.filter((item) => !dismissedAdIds.value.has(String(item.id))),
)
const sidebarAd = computed(() => sidebarAds.value[adIndex.value] || sidebarAds.value[0] || null)
let adTimer: number | null = null

function readDismissedAdIds() {
  try {
    const raw = JSON.parse(localStorage.getItem(AD_DISMISS_KEY) || '[]')
    return new Set(Array.isArray(raw) ? raw.map(String) : [])
  } catch {
    return new Set<string>()
  }
}

function persistDismissed() {
  localStorage.setItem(AD_DISMISS_KEY, JSON.stringify([...dismissedAdIds.value]))
}
const leftWidth = ref(Number(localStorage.getItem('xb-home-left-width')) || 320)
const leftResizing = ref(false)
const LEFT_MIN = 260
const LEFT_MAX = 560
let leftMove: ((e: MouseEvent) => void) | null = null
let leftUp: (() => void) | null = null

type HomeConn = {
  id: string
  name: string
  subtitle: string
  kind: 'db' | 'ssh'
  engine?: DbEngine
  sshKind?: string
  connected: boolean
  color?: string
}

const sshKindLabel: Record<string, string> = {
  ssh: 'SSH',
  'ssh-tunnel': 'SSH 隧道',
  rdp: 'RDP',
  telnet: 'Telnet',
  serial: '串口',
}

const connections = computed<HomeConn[]>(() => {
  return [
    ...sessions.mysqlProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      subtitle: `${p.host}:${p.port}`,
      kind: 'db' as const,
      engine: (p.engine || 'mysql') as DbEngine,
      connected: sessions.isMysqlConnected(p.id),
    })),
    ...sessions.extraProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      subtitle: p.engine === 'sqlite' ? p.host || p.database || '本地文件' : `${p.host}:${p.port}`,
      kind: 'db' as const,
      engine: p.engine,
      connected: sessions.isMysqlConnected(p.id),
    })),
    ...sessions.redisProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      subtitle: `${p.host}:${p.port}`,
      kind: 'db' as const,
      engine: 'redis' as const,
      connected: sessions.isRedisConnected(p.id),
    })),
    ...sessions.ftpProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      subtitle: p.kind === 'serial' ? `COM · ${p.baud || 115200}` : `${p.host}:${p.port}`,
      kind: 'ssh' as const,
      sshKind: p.kind || 'ssh',
      connected: sessions.isFtpConnected(p.id),
      color: p.color,
    })),
  ]
})

const onlineCount = computed(() => connections.value.filter(item => item.connected).length)
const visibleConnections = computed(() => {
  const rows = connections.value
  const q = search.value.trim().toLowerCase()
  if (!q) return rows
  return rows.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q) ||
      (item.engine || item.sshKind || '').includes(q),
  )
})

const selectedConn = computed(() => connections.value.find((c) => c.id === selectedId.value) ?? null)

const connectionOptions = computed<DropdownOption[]>(() =>
  connections.value.map((c) => ({
    label: c.name,
    key: c.id,
  })),
)

const databaseOptions = computed<DropdownOption[]>(() =>
  homeDbs.value.map((name) => ({ label: name, key: name })),
)

const aiDomain = computed<AiDomain>(() => {
  if (selectedConn.value?.kind === 'ssh') return 'ssh'
  if (selectedConn.value?.engine === 'redis') return 'redis'
  return 'sql'
})

const sshPublicHost = computed(() => {
  const conn = selectedConn.value
  if (!conn || conn.kind !== 'ssh') return ''
  const profile = sessions.getProfile('ftp', conn.id)
  const host = (profile?.host || conn.subtitle.split(':')[0] || '').trim()
  return host
})

const aiChips = computed<AiChipItem[]>(() => {
  const conn = selectedConn.value
  const connChip: AiChipItem = {
    key: 'connection',
    label: conn?.name || '未选择连接',
    title: conn?.subtitle || '选择连接',
    icon: conn?.kind === 'ssh' ? 'desktop' : conn?.engine === 'redis' ? 'key' : 'server',
    options: connectionOptions.value,
    emit: 'connection',
  }
  if (!conn) return [connChip]
  if (conn.kind === 'ssh') {
    const profile = sessions.ftpProfiles.find((item) => item.id === conn.id)
    const user = profile?.username?.trim() || 'root'
    return [
      connChip,
      {
        key: 'host',
        label: `${user}@${conn.subtitle}`,
        title: sshKindLabel[conn.sshKind || 'ssh'],
        icon: 'terminal',
      },
    ]
  }
  if (conn.engine === 'redis') {
    return [
      connChip,
      {
        key: 'db',
        label: selectedDb.value || 'db0',
        icon: 'cube',
        options: databaseOptions.value,
        emit: 'database',
      },
    ]
  }
  return [
    connChip,
    {
      key: 'db',
      label: selectedDb.value || (conn.engine === 'sqlite' ? conn.subtitle : '未选择库'),
      title: selectedDb.value || '未选择库',
      icon: 'cube',
      options: databaseOptions.value,
      emit: 'database',
    },
  ]
})

const aiContext = computed(() => {
  const conn = selectedConn.value
  if (!conn) return '尚未选中连接。请先在左侧选择一个连接。'
  const kind = conn.engine ? engineMeta(conn.engine).name : sshKindLabel[conn.sshKind || 'ssh']
  if (conn.kind === 'ssh') {
    const host = sshPublicHost.value
    return [
      `已连接 SSH 主机：${conn.name}（${kind}，${conn.subtitle}）`,
      host ? `这台主机的公网 IP / 访问地址就是 ${host}，写链接必须用 http://${host}:端口。` : '',
      homeLive.value ? '只读检查命令会在这台机器上真实执行并返回输出。不要说无法连接。' : '正在连接这台主机。',
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (conn.engine === 'redis') {
    return [
      `已连接 Redis：${conn.name}（${conn.subtitle}）`,
      `当前库：${selectedDb.value || 'db0'}`,
      homeLive.value ? '只读命令可以由系统代为执行。' : '正在连接 Redis。',
    ].join('\n')
  }
  const tables = homeTables.value
  const tableLine = tables.length ? tables.slice(0, 80).join(', ') : '（尚未加载表）'
  const colLines = tables.slice(0, 40).map((table) => {
    const cols = homeColumns.value[table]
    return cols ? `- ${table}(${cols})` : `- ${table}`
  })
  return [
    `已连接数据库：${conn.name}（${kind}，${conn.subtitle}）`,
    `当前库：${selectedDb.value || '未选择'}`,
    homeLive.value ? '系统会自动执行只读 SQL，并返回真实结果。不要说无法执行。' : '正在连接数据库。',
    `库中的表：${tableLine}`,
    colLines.length ? `表结构：\n${colLines.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n')
})

let schemaSeq = 0

function mysqlCfgOf(item: HomeConn, database?: string): MysqlCfg | null {
  const mysql = sessions.mysqlProfiles.find((p) => p.id === item.id)
  if (mysql) {
    return {
      host: mysql.host,
      port: mysql.port,
      username: mysql.username,
      password: mysql.password,
      database: database || mysql.database,
      engine: mysql.engine || 'mysql',
      tls: mysql.tls,
      ssh_tunnel: mysql.sshTunnel,
    }
  }
  const extra = sessions.extraProfiles.find((p) => p.id === item.id)
  if (!extra) return null
  return {
    host: extra.host,
    port: extra.port,
    username: extra.username,
    password: extra.password,
    database: extra.engine === 'sqlite' ? extra.host || extra.database : database || extra.database,
    engine: extra.engine,
    service: extra.engine === 'oracle' ? extra.database || undefined : undefined,
  }
}

function filterDbs(engine: DbEngine | undefined, dbs: string[]) {
  const hide = systemDatabaseNames(engine)
  return dbs.filter((name) => !hide.has(name.toLowerCase()))
}

async function loadTableColumns(cfg: MysqlCfg, tables: string[], seq: number) {
  const meta: Record<string, string> = {}
  await Promise.all(
    tables.slice(0, 40).map(async (table) => {
      try {
        const cols = await withTimeout(api.listColumns(cfg, table), 8000, '加载列信息超时')
        meta[table] = cols
          .map((col) => `${col.name}${col.column_type ? ` ${col.column_type}` : ''}`)
          .join(', ')
      } catch {
        meta[table] = ''
      }
    }),
  )
  if (seq !== schemaSeq) return
  homeColumns.value = meta
}

async function loadHomeSchema(item: HomeConn | null) {
  const seq = ++schemaSeq
  homeDbs.value = []
  homeTables.value = []
  homeColumns.value = {}
  selectedDb.value = ''
  homeLive.value = false
  if (!item) return
  if (item.kind === 'ssh') {
    await ensureSshSession(item)
    return
  }
  if (item.kind !== 'db') return
  try {
    if (item.engine === 'redis') {
      const p = sessions.redisProfiles.find((x) => x.id === item.id)
      if (!p) return
      const dbs = await api.redisListDatabases({
        host: p.host,
        port: p.port,
        password: p.password,
        db: p.db,
      })
      if (seq !== schemaSeq) return
      homeDbs.value = dbs.map((d) => `db${d.db}`)
      selectedDb.value = `db${p.db}`
      homeLive.value = true
      return
    }
    const cfg = mysqlCfgOf(item)
    if (!cfg) return
    const listCfg = item.engine === 'sqlite' ? cfg : { ...cfg, database: undefined }
    const dbs = filterDbs(item.engine, await withTimeout(api.listDatabases(listCfg), 15000, '刷新库列表超时'))
    if (seq !== schemaSeq) return
    homeDbs.value = dbs
    const preferred =
      sessions.mysqlProfiles.find((p) => p.id === item.id)?.database ||
      sessions.extraProfiles.find((p) => p.id === item.id)?.database ||
      ''
    selectedDb.value = dbs.includes(preferred) ? preferred : dbs[0] || ''
    if (!selectedDb.value) return
    const dbCfg = { ...cfg, database: selectedDb.value }
    const tables = await withTimeout(api.listTables(dbCfg), 15000, '刷新表列表超时')
    if (seq !== schemaSeq) return
    homeTables.value = tables
    homeLive.value = true
    await loadTableColumns(dbCfg, tables, seq)
  } catch {
    if (seq !== schemaSeq) return
    selectedDb.value = ''
    homeDbs.value = []
    homeTables.value = []
    homeColumns.value = {}
    homeLive.value = false
  }
}

function formatQueryResultForAi(raw: QueryResult) {
  const cols = raw.columns || []
  const rows = (raw.rows || []).slice(0, 80)
  const lines = [
    raw.message || `返回 ${raw.rows?.length ?? 0} 行`,
    cols.join('\t'),
    ...rows.map((row) => {
      if (Array.isArray(row)) return row.map((cell) => String(cell ?? 'NULL')).join('\t')
      const rec = row as Record<string, unknown>
      return cols.map((col) => String(rec[col] ?? 'NULL')).join('\t')
    }),
  ]
  if ((raw.rows?.length ?? 0) > 80) lines.push(`… 仅展示前 80 行，共 ${raw.rows.length} 行`)
  return lines.join('\n')
}

async function ensureSshSession(item: HomeConn) {
  homeLive.value = (item.sshKind || 'ssh') === 'ssh' && sessions.isFtpConnected(item.id)
}

function activeSshSessionId() {
  const id = selectedId.value
  if (!id) return null
  return sessions.ftpTabs.find((tab) => tab.profileId === id)?.backendSessionId ?? null
}

function isDangerousSsh(cmd: string) {
  return /\b(rm\s+-rf\s+\/|mkfs|reboot|shutdown|halt|poweroff|init\s+[06]|dd\s+if=|chmod\s+-R\s+777\s+\/|:()\{|fork\s*bomb)\b/i.test(
    cmd,
  )
}

function stripAnsi(text: string) {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '')
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function runOnSshPty(sessionId: string, command: string) {
  const tab = sessions.ftpTabs.find((item) => item.backendSessionId === sessionId)
  if (!tab) throw new Error('还没有连上这台主机')
  const marker = `__XB${Date.now()}__`
  const start = tab.terminalOutput.length
  const line = command.trim().replace(/;\s*$/, '')
  await api.ftpWrite(sessionId, `${line}\necho ${marker}\n`)
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const chunk = tab.terminalOutput.slice(start)
    const idx = chunk.indexOf(marker)
    if (idx >= 0) {
      return stripAnsi(chunk.slice(0, idx)).replace(line, '').trim()
    }
    await sleep(120)
  }
  const fallback = stripAnsi(tab.terminalOutput.slice(start)).trim()
  if (fallback) return fallback
  throw new Error('命令执行超时')
}

function activeSqlCfg() {
  const item = selectedConn.value
  if (!item || item.kind !== 'db' || item.engine === 'redis') return null
  return mysqlCfgOf(item, selectedDb.value)
}

async function executeSshForAi(command: string) {
  const conn = selectedConn.value
  if (!conn || conn.kind !== 'ssh') throw new Error('当前没有选中 SSH 主机')
  if (isDangerousSsh(command)) throw new Error('危险命令不会自动执行')
  await ensureSshSession(conn)
  const sid = activeSshSessionId()
  if (!sid) throw new Error('请先双击打开这台主机的连接')
  try {
    return await runOnSshPty(sid, command)
  } catch (e) {
    try {
      return await withTimeout(api.ftpExec(sid, command), 22000, '命令超时')
    } catch {
      throw e
    }
  }
}

async function executeSqlForAi(sql: string) {
  const cfg = activeSqlCfg()
  if (!cfg || !selectedDb.value) throw new Error('当前没有可用的数据库连接')
  if (isWriteSql(sql)) throw new Error('写操作不会自动执行，请在 SQL 卡片上点执行')
  const raw = await withTimeout(api.executeSql({ ...cfg, database: selectedDb.value }, sql), 15000, '查询超时')
  const cols = raw.columns || []
  const rows = recordsFromQuery(cols, raw.rows || []).slice(0, 2000)
  return {
    text: formatQueryResultForAi(raw),
    table: cols.length
      ? {
          columns: cols,
          rows,
          total: raw.rows?.length ?? rows.length,
          filename: `${selectedDb.value || 'query'}-export`,
        }
      : undefined,
  }
}

async function executeReadonlyForAi(snippet: string) {
  if (selectedConn.value?.kind === 'ssh') return executeSshForAi(snippet)
  if (selectedConn.value?.engine === 'redis') {
    const profile = sessions.getRedisProfile(selectedConn.value.id)
    const db = /^db(\d+)$/i.exec(selectedDb.value)
    if (!profile || !db) throw new Error('请先选择 Redis 数据库')
    return withTimeout(api.redisExecute({
      host: profile.host, port: profile.port, db: Number(db[1]),
      password: profile.password || undefined,
      ssh_tunnel: profile.sshTunnel?.enabled ? profile.sshTunnel : undefined,
    }, snippet), 15000, '命令超时')
  }
  return executeSqlForAi(snippet)
}

async function runHomeSql(sql: string) {
  if (selectedConn.value?.kind === 'ssh') {
    try {
      const out = await executeSshForAi(sql)
      message.success(out.slice(0, 80) || '已在主机上执行', { duration: 1500 })
    } catch (e) {
      message.error(String(e))
    }
    return
  }
  const cfg = activeSqlCfg()
  if (!cfg || !selectedDb.value) {
    message.warning('当前没有可用的数据库连接')
    return
  }
  // SqlAiChat checks the operation preference and target before emitting runSql.
  try {
    const raw = await withTimeout(api.executeSql({ ...cfg, database: selectedDb.value }, sql), 15000, '查询超时')
    message.success(raw.message || '已执行', { duration: 1500 })
  } catch (e) {
    message.error(String(e))
  }
}

async function applyHomeSql(sql: string) {
  try {
    await navigator.clipboard.writeText(sql)
    message.success('首页没有 SQL 编辑器，已复制 SQL', { duration: 1500 })
  } catch {
    message.error('复制失败')
  }
}

function selectConn(item: HomeConn) {
  localStorage.setItem('xb-home-selected-id', item.id)
  if (selectedId.value === item.id) {
    void loadHomeSchema(item)
    return
  }
  selectedId.value = item.id
}

function pickConnection(id: string) {
  const item = connections.value.find((c) => c.id === id)
  if (item) selectConn(item)
}

async function pickDatabase(name: string) {
  selectedDb.value = name
  const item = selectedConn.value
  if (!item || item.kind !== 'db' || item.engine === 'redis') {
    homeTables.value = []
    homeColumns.value = {}
    return
  }
  const cfg = mysqlCfgOf(item, name)
  if (!cfg) return
  const seq = schemaSeq
  try {
    const tables = await withTimeout(api.listTables({ ...cfg, database: name }), 15000, '刷新表列表超时')
    if (seq !== schemaSeq) return
    homeTables.value = tables
    homeLive.value = true
    await loadTableColumns({ ...cfg, database: name }, tables, seq)
  } catch {
    homeTables.value = []
    homeColumns.value = {}
    homeLive.value = false
  }
}

let schemaTimer: number | null = null
function scheduleSchemaLoad() {
  if (schemaTimer != null) window.clearTimeout(schemaTimer)
  schemaTimer = window.setTimeout(() => {
    schemaTimer = null
    void loadHomeSchema(selectedConn.value)
  }, 320)
}

watch(selectedId, () => {
  scheduleSchemaLoad()
})

watch(
  () => sessions.loaded,
  (ok) => {
    if (ok) scheduleSchemaLoad()
  },
  { immediate: true },
)

function enterWorkspace(item: HomeConn) {
  sessions.requestOpen(item.id)
  if (item.kind === 'ssh') router.push({ name: 'ftp' })
  else router.push({ name: 'database' })
}

function asMenuNode(fn: unknown) {
  if (typeof fn !== 'function') return null
  return { render: () => (fn as () => VNode)() }
}

function closeCtxMenu() {
  ctxMenu.value.show = false
}

function openConnContext(e: MouseEvent, item: HomeConn) {
  selectConn(item)
  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 220))
  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 320))
  ctxMenu.value = { show: true, x, y, id: item.id }
}

const ctxMenuOptions = computed<DropdownOption[]>(() => {
  const item = connections.value.find((c) => c.id === ctxMenu.value.id)
  if (!item) return []
  const mysqlLike = item.kind === 'db' && item.engine && item.engine !== 'redis' && item.engine !== 'sqlite'
  return [
    { label: '打开连接', key: 'open', icon: menuIcon('zap') },
    { label: '关闭连接', key: 'close', icon: menuIcon('unplug'), disabled: !item.connected },
    { type: 'divider', key: 'd-1' },
    { label: '查看', key: 'view', icon: menuIcon('eye') },
    { label: '编辑', key: 'edit', icon: menuIcon('settings-2') },
    { label: '刷新', key: 'refresh', icon: menuIcon('refresh-cw'), disabled: !item.connected },
    ...(mysqlLike
      ? [{ label: '新建查询', key: 'new-query', icon: menuIcon('file-plus-2') }]
      : []),
    { type: 'divider', key: 'd-2' },
    { label: '复制连接名', key: 'copy-name', icon: menuIcon('clipboard') },
    { label: '复制地址', key: 'copy-host', icon: menuIcon('copy') },
    { type: 'divider', key: 'd-3' },
    { label: '删除连接', key: 'remove', icon: menuIcon('trash-2', '#d03050') },
  ]
})

async function copyText(text: string, ok: string) {
  try {
    await navigator.clipboard.writeText(text)
    message.success(ok, { duration: 1200 })
  } catch {
    message.error('复制失败')
  }
}

function openView(item: HomeConn) {
  if (item.kind === 'ssh') {
    const profile = sessions.getProfile('ftp', item.id)
    connView.value = {
      show: true,
      id: item.id,
      name: item.name,
      engine: sshKindLabel[item.sshKind || 'ssh'],
      host: profile?.host || item.subtitle,
      port: profile?.kind === 'serial' ? String(profile.baud || 115200) : String(profile?.port || ''),
      username: profile?.username || '',
      database: '',
      connected: item.connected,
    }
    return
  }
  const mysql = sessions.mysqlProfiles.find((p) => p.id === item.id)
  const redis = sessions.redisProfiles.find((p) => p.id === item.id)
  const extra = sessions.extraProfiles.find((p) => p.id === item.id)
  connView.value = {
    show: true,
    id: item.id,
    name: item.name,
    engine: item.engine ? engineMeta(item.engine).name : '',
    host: mysql?.host || redis?.host || extra?.host || item.subtitle,
    port: String(mysql?.port ?? redis?.port ?? extra?.port ?? ''),
    username: mysql?.username || extra?.username || '',
    database: mysql?.database || extra?.database || (redis ? `DB${redis.db}` : ''),
    connected: item.connected,
  }
}

function openCreate() {
  wizardEditing.value = null
  showWizard.value = true
}

function openEdit(item: HomeConn) {
  if (item.kind === 'ssh') {
    const profile = sessions.getProfile('ftp', item.id)
    if (!profile) return
    wizardEditing.value = {
      id: profile.id,
      engine: 'mysql',
      kindId: profile.kind || 'ssh',
      group: 'server',
      sessionKind: (profile.kind || 'ssh') as ServerKind,
      name: profile.name,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password: profile.password,
      baud: profile.baud,
      localPort: profile.localPort,
      remoteHost: profile.remoteHost,
      remotePort: profile.remotePort,
      ssh: mergeSshExtras(profile),
    }
    showWizard.value = true
    return
  }
  const mysql = sessions.mysqlProfiles.find((p) => p.id === item.id)
  if (mysql) {
    wizardEditing.value = {
      id: mysql.id,
      engine: mysql.engine || 'mysql',
      kindId: mysql.engine || 'mysql',
      group: 'database',
      name: mysql.name,
      host: mysql.host,
      port: mysql.port,
      username: mysql.username,
      password: mysql.password,
      database: mysql.database,
      tls: mysql.tls,
      sshTunnel: mysql.sshTunnel ? { ...mysql.sshTunnel } : undefined,
    }
    showWizard.value = true
    return
  }
  const redis = sessions.redisProfiles.find((p) => p.id === item.id)
  if (redis) {
    wizardEditing.value = {
      id: redis.id,
      engine: 'redis',
      kindId: 'redis',
      group: 'database',
      name: redis.name,
      host: redis.host,
      port: redis.port,
      username: '',
      password: redis.password,
      redis_db: redis.db,
      sshTunnel: redis.sshTunnel ? { ...redis.sshTunnel } : undefined,
    }
    showWizard.value = true
    return
  }
  const extra = sessions.extraProfiles.find((p) => p.id === item.id)
  if (!extra) return
  wizardEditing.value = {
    id: extra.id,
    engine: extra.engine,
    kindId: extra.engine,
    group: 'database',
    name: extra.name,
    host: extra.host,
    port: extra.port,
    username: extra.username,
    password: extra.password,
    database: extra.database,
    sshTunnel: extra.sshTunnel ? { ...extra.sshTunnel } : undefined,
  }
  showWizard.value = true
}

function editFromView() {
  const id = connView.value.id
  connView.value.show = false
  const item = connections.value.find((c) => c.id === id)
  if (item) openEdit(item)
}

async function closeConn(item: HomeConn) {
  sessions.clearPendingOpen(item.id)
  if (item.kind === 'ssh') {
    const tab = sessions.ftpTabs.find((t) => t.profileId === item.id)
    if (tab) {
      await api.ftpDisconnect(tab.backendSessionId)
      sessions.removeFtpTab(tab.id)
    }
  } else if (item.engine === 'redis') {
    const tab = sessions.redisTabs.find((t) => t.profileId === item.id)
    if (tab) sessions.removeRedisTab(tab.id)
  } else {
    const tab = sessions.mysqlTabs.find((t) => t.profileId === item.id)
    if (tab) sessions.removeMysqlTab(tab.id)
  }
  if (selectedId.value === item.id) homeLive.value = false
  message.info('已断开连接', { duration: 1600 })
}

async function removeConn(item: HomeConn) {
  if (item.connected) await closeConn(item)
  if (item.kind === 'ssh') await sessions.removeProfile('ftp', item.id)
  else if (item.engine === 'redis') await sessions.removeRedisProfile(item.id)
  else if (item.engine && !isMysqlFamily(item.engine)) await sessions.removeExtraProfile(item.id)
  else await sessions.removeProfile('mysql', item.id)
  if (selectedId.value === item.id) {
    selectedId.value = null
    localStorage.removeItem('xb-home-selected-id')
  }
}

function pickCtxItem(opt: DropdownOption) {
  if (opt.disabled || opt.type === 'divider' || !opt.key) return
  const item = connections.value.find((c) => c.id === ctxMenu.value.id)
  closeCtxMenu()
  if (!item) return
  const key = String(opt.key)
  if (key === 'open' || key === 'new-query') enterWorkspace(item)
  else if (key === 'close') void closeConn(item)
  else if (key === 'view') openView(item)
  else if (key === 'edit') openEdit(item)
  else if (key === 'refresh') void loadHomeSchema(item)
  else if (key === 'copy-name') void copyText(item.name, '已复制连接名')
  else if (key === 'copy-host') void copyText(item.subtitle, '已复制地址')
  else if (key === 'remove') {
    dialog.warning({
      title: '删除连接',
      content: `确定删除「${item.name}」？此操作不可恢复。`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => removeConn(item),
    })
  }
}

function stopLeftResize() {
  if (leftMove) window.removeEventListener('mousemove', leftMove, true)
  if (leftUp) window.removeEventListener('mouseup', leftUp, true)
  leftMove = null
  leftUp = null
  leftResizing.value = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

function startLeftResize(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  const startX = e.clientX
  const startW = leftWidth.value
  leftResizing.value = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  leftMove = (ev: MouseEvent) => {
    ev.preventDefault()
    leftWidth.value = Math.min(LEFT_MAX, Math.max(LEFT_MIN, startW + (ev.clientX - startX)))
  }
  leftUp = () => {
    localStorage.setItem('xb-home-left-width', String(leftWidth.value))
    stopLeftResize()
  }
  window.addEventListener('mousemove', leftMove, true)
  window.addEventListener('mouseup', leftUp, true)
}

async function saveWizard(draft: ConnDraft) {
  try {
    if (isServerDraft(draft)) {
      await sessions.saveProfileFromView('ftp', {
        id: draft.id,
        name: draft.name,
        host: draft.host,
        port: draft.port || 22,
        username: draft.username,
        password: draft.password,
        kind: draft.sessionKind || 'ssh',
        baud: draft.baud,
        localPort: draft.localPort,
        remoteHost: draft.remoteHost,
        remotePort: draft.remotePort,
        ...mergeSshExtras(draft.ssh),
      })
      showWizard.value = false
      wizardEditing.value = null
      message.success('已保存连接')
      return
    }
    if (draft.engine === 'redis') {
      await sessions.saveRedisProfileFromView({
        id: draft.id,
        name: draft.name,
        host: draft.host,
        port: draft.port || 6379,
        password: draft.password,
        db: draft.redis_db ?? 0,
        sshTunnel: draft.sshTunnel,
      })
    } else if (isMysqlFamily(draft.engine)) {
      await sessions.saveProfileFromView(draft.engine, {
        id: draft.id,
        name: draft.name,
        host: draft.host,
        port: draft.port || 3306,
        username: draft.username,
        password: draft.password,
        database: draft.database,
        engine: draft.engine,
        tls: draft.tls,
        sshTunnel: draft.sshTunnel,
      })
    } else {
      await sessions.saveExtraProfileFromView({
        id: draft.id,
        name: draft.name,
        host: draft.host,
        port: draft.port,
        username: draft.username,
        password: draft.password,
        database: draft.engine === 'sqlite' ? draft.host : draft.database,
        engine: draft.engine,
        sshTunnel: draft.sshTunnel,
      })
    }
    showWizard.value = false
    wizardEditing.value = null
    message.success('已保存连接')
  } catch (e) {
    message.error(String(e))
  }
}

function pickSidebarAds(ads: CloudAd[]) {
  const withImage = ads.filter((item) => String(item.image || '').trim())
  const sidebar = withImage.filter((item) => {
    const slot = String(item.slot || '')
    return !slot || slot.includes('侧栏') || slot.includes('客户端') || slot.toLowerCase().includes('sidebar')
  })
  return sidebar.length ? sidebar : withImage
}

function stopAdLoop() {
  if (adTimer != null) {
    window.clearInterval(adTimer)
    adTimer = null
  }
}

function startAdLoop() {
  stopAdLoop()
  if (sidebarAds.value.length < 2) return
  adTimer = window.setInterval(() => {
    if (adHover.value) return
    adIndex.value = (adIndex.value + 1) % sidebarAds.value.length
  }, 5000)
}

async function loadSidebarAd() {
  try {
    allSidebarAds.value = pickSidebarAds(await cloudListAds())
    if (adIndex.value >= sidebarAds.value.length) adIndex.value = 0
    startAdLoop()
  } catch {
    allSidebarAds.value = []
    stopAdLoop()
  }
}

function goAd(index: number) {
  if (!sidebarAds.value.length) return
  adIndex.value = (index + sidebarAds.value.length) % sidebarAds.value.length
  startAdLoop()
}

function dismissSidebarAd() {
  const ad = sidebarAd.value
  if (!ad) return
  const next = new Set(dismissedAdIds.value)
  next.add(String(ad.id))
  dismissedAdIds.value = next
  persistDismissed()
  if (adIndex.value >= sidebarAds.value.length) adIndex.value = 0
  startAdLoop()
}

async function openSidebarAd(event: MouseEvent) {
  const ad = sidebarAd.value
  if (!ad) return
  event.preventDefault()
  void cloudTrackAdClick(ad.id)
  if (!ad.link) return
  try {
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(ad.link)
  } catch {
    window.open(ad.link, '_blank', 'noopener')
  }
}

let adInitTimer: number | null = null
let homeAlive = true

function clearAdInitTimer() {
  if (adInitTimer != null) {
    window.clearTimeout(adInitTimer)
    adInitTimer = null
  }
}

onMounted(() => {
  homeAlive = true
  void sessions.init()
  clearAdInitTimer()
  adInitTimer = window.setTimeout(() => {
    adInitTimer = null
    if (homeAlive) void loadSidebarAd()
  }, 1600)
})
onActivated(() => {
  homeAlive = true
  if (!allSidebarAds.value.length) {
    clearAdInitTimer()
    adInitTimer = window.setTimeout(() => {
      adInitTimer = null
      if (homeAlive) void loadSidebarAd()
    }, 600)
  } else {
    startAdLoop()
  }
})

onDeactivated(() => {
  homeAlive = false
  clearAdInitTimer()
  stopAdLoop()
})

onUnmounted(() => {
  homeAlive = false
  clearAdInitTimer()
  if (schemaTimer != null) window.clearTimeout(schemaTimer)
  stopAdLoop()
  stopLeftResize()
})
</script>

<template>
  <div class="home" :class="{ resizing: leftResizing }">
    <section class="home-left" data-tour="connection-list" :style="{ flexBasis: `${leftWidth}px`, width: `${leftWidth}px` }">
      <header class="home-head">
        <h2>我的连接 <span>{{ connections.length }}</span></h2>
        <NButton size="small" type="primary" data-tour="new-connection" @click="openCreate">
          <template #icon><NIcon><AddOutline /></NIcon></template>
          新建
        </NButton>
      </header>

      <NInput v-model:value="search" size="small" clearable placeholder="搜索名称、地址或类型" class="home-search">
        <template #prefix>
          <NIcon :size="16"><SearchOutline /></NIcon>
        </template>
      </NInput>

      <div v-if="connections.length" class="summary">
        <span><i class="conn-dot" :class="{ on: onlineCount }" />已连接 {{ onlineCount }}</span>
        <span>双击进入工作台</span>
      </div>
      <div v-if="visibleConnections.length" class="conn-list">
        <button
          v-for="item in visibleConnections"
          :key="item.id"
          type="button"
          class="conn-card"
          :class="{ active: selectedId === item.id }"
          :aria-pressed="selectedId === item.id"
          :title="item.name + ' · ' + item.subtitle + (item.connected ? ' · 已连接' : ' · 未连接')"
          @click="selectConn(item)"
          @dblclick="enterWorkspace(item)"
          @contextmenu.prevent.stop="openConnContext($event, item)"
        >
          <span class="conn-icon">
            <DbEngineIcon v-if="item.engine" :engine="item.engine" :size="28" />
            <span v-else class="ssh-ico" :style="sshTagIconStyle(item.color)">
              <NIcon :size="18"><DesktopOutline /></NIcon>
            </span>
            <span class="conn-dot" :class="{ on: item.connected }" />
          </span>
          <div class="conn-meta">
            <div class="conn-name">{{ item.name }}</div>
            <div class="conn-sub">{{ item.subtitle }}</div>
          </div>
          <span class="conn-kind">
            {{ item.engine ? engineMeta(item.engine).name : sshKindLabel[item.sshKind || 'ssh'] }}
          </span>
        </button>
      </div>
      <div v-else class="conn-empty">
        {{ search.trim() ? '没有匹配的连接' : '还没有连接，点击右上角新建' }}
      </div>

      <div
        v-if="sidebarAd"
        class="home-banner"
        @mouseenter="adHover = true"
        @mouseleave="adHover = false"
      >
        <a
          :href="sidebarAd.link || undefined"
          :target="sidebarAd.link ? '_blank' : undefined"
          rel="noreferrer"
          @click="openSidebarAd"
        >
          <img
            v-if="sidebarAd.image"
            :key="sidebarAd.id"
            :src="sidebarAd.image"
            :alt="sidebarAd.title"
          />
          <div v-else class="ad-text">
            <strong>{{ sidebarAd.title }}</strong>
            <p>{{ sidebarAd.content }}</p>
          </div>
        </a>
        <button type="button" class="ad-close" title="关闭广告" @click.stop="dismissSidebarAd">×</button>
        <div v-if="sidebarAds.length > 1" class="ad-dots">
          <button
            v-for="(item, index) in sidebarAds"
            :key="item.id"
            type="button"
            :class="{ on: index === adIndex }"
            :aria-label="item.title"
            @click="goAd(index)"
          />
        </div>
      </div>
    </section>

    <div
      class="home-resizer"
      :class="{ active: leftResizing }"
      title="拖动调整宽度"
      @mousedown="startLeftResize"
    />

    <section class="home-right" data-tour="home-ai">
      <Suspense>
        <SqlAiChat
          :context="aiContext"
          :connected="homeLive"
          :require-session="false"
          :domain="aiDomain"
          :default-mode="aiDomain === 'ssh' || aiDomain === 'sql' ? 'agent' : 'ask'"
          :chips="aiChips"
          :connection-id="selectedConn?.id"
          :connection-name="selectedConn?.name || '首页'"
          :host-address="sshPublicHost"
          :database="aiDomain === 'ssh' ? selectedConn?.subtitle : selectedDb"
          :tables="homeTables"
          :execute-readonly="executeReadonlyForAi"
          hide-dock-controls
          show-chips
          @pick-connection="pickConnection"
          @pick-database="pickDatabase"
          @apply-sql="applyHomeSql"
          @run-sql="runHomeSql"
        >
          <template #welcome="{ insert }">
            <HomeAssistant :domain="aiDomain" :selected="!!selectedConn" @prompt="insert" />
          </template>
          <template #setup="{ configure }">
            <HomeAssistant :domain="aiDomain" :selected="!!selectedConn" setup-required @configure="configure" />
          </template>
        </SqlAiChat>
        <template #fallback>
          <div class="ai-skel">助手加载中</div>
        </template>
      </Suspense>
    </section>

    <NewConnectionWizard v-model:show="showWizard" :editing="wizardEditing" @save="saveWizard" />

    <NModal v-model:show="connView.show" preset="card" title="连接信息" style="width: 420px" :bordered="false">
      <div class="home-view-grid">
        <div><span>名称</span>{{ connView.name }}</div>
        <div><span>类型</span>{{ connView.engine }}</div>
        <div><span>地址</span>{{ connView.host }}</div>
        <div v-if="connView.port"><span>端口</span>{{ connView.port }}</div>
        <div v-if="connView.username"><span>用户</span>{{ connView.username }}</div>
        <div v-if="connView.database"><span>默认库</span>{{ connView.database }}</div>
        <div><span>状态</span>{{ connView.connected ? '已连接' : '未连接' }}</div>
      </div>
      <template #footer>
        <NButton size="small" @click="connView.show = false">关闭</NButton>
        <NButton size="small" type="primary" @click="editFromView">编辑</NButton>
      </template>
    </NModal>

    <Teleport to="body">
      <div v-if="ctxMenu.show" class="xb-ctx-layer" @mousedown.self="closeCtxMenu" @contextmenu.self.prevent="closeCtxMenu">
        <div class="xb-ctx-menu" :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }" @mousedown.stop @contextmenu.prevent>
          <template v-for="(opt, index) in ctxMenuOptions" :key="String(opt.key ?? index)">
            <div v-if="opt.type === 'divider'" class="xb-ctx-sep" />
            <div
              v-else
              class="xb-ctx-item"
              :class="{ disabled: opt.disabled, danger: opt.key === 'remove' }"
              @click="pickCtxItem(opt)"
            >
              <component :is="asMenuNode(opt.icon)" v-if="typeof opt.icon === 'function'" />
              <span>{{ opt.label }}</span>
            </div>
          </template>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.home {
  flex: 1 1 0;
  min-height: 0;
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: row;
  overflow: hidden;
  background: var(--xb-bg);
}

.home-left,
.home-right {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.home.resizing {
  cursor: col-resize;
  user-select: none;
}

.home-left {
  flex: 0 0 auto;
  padding: 16px 14px 12px;
  background: var(--xb-surface);
}

.home-resizer {
  flex: 0 0 8px;
  width: 8px;
  cursor: col-resize;
  position: relative;
  z-index: 30;
  background: transparent;
  touch-action: none;
}

.home-resizer::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -6px;
  right: -6px;
  cursor: col-resize;
}

.home-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 1px;
  background: var(--xb-border, rgba(0, 0, 0, 0.08));
  pointer-events: none;
}

.home-resizer:hover::after,
.home-resizer.active::after {
  width: 1px;
  background: var(--xb-border, rgba(0, 0, 0, 0.08));
}

.home-right {
  flex: 1 1 0;
  overflow: hidden;
  background: var(--xb-surface);
}

.home-right :deep(.ai-chat) {
  flex: 1 1 0;
  height: 100%;
  min-height: 0;
}

.ai-skel {
  flex: 1;
  display: grid;
  place-items: center;
  color: var(--xb-muted, #8b91a0);
  font-size: 13px;
}

.home-right :deep(.ai-head) { min-height: 48px; padding: 6px 16px; }
.home-right :deep(.ai-head-actions) { gap: 5px; }
.home-right :deep(.ai-list:has(.ai-hero)), .home-right :deep(.ai-empty.config) {
  background: radial-gradient(ellipse at 50% 45%, var(--xb-primary-soft), transparent 67%);
}
.home-right :deep(.ai-hero), .home-right :deep(.ai-empty.config) {
  height: auto;
  min-height: 100%;
  justify-content: flex-start;
}
.home-right :deep(.ai-empty.config) { min-height: 0; flex: 1; overflow: auto; }
.home-right :deep(.ai-composer) {
  width: min(920px, calc(100% - 40px));
  margin: 10px auto 20px;
  padding: 12px 14px 10px;
  box-shadow: 0 3px 16px #142b210a, 0 1px 3px #142b2106;
}
.home-right :deep(.ai-composer:focus-within) {
  border-color: var(--xb-primary-border);
  box-shadow: 0 0 0 3px var(--xb-primary-soft);
}

.home-head, .summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}
.home-head h2, .summary span { display: flex; align-items: center; gap: 8px; }
.home-head h2 { margin: 0; font-size: 17px; font-weight: 650; }
.home-head h2 span {
  padding: 1px 7px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--xb-primary);
  background: var(--xb-primary-soft);
}
.summary { margin: 14px 5px 8px; font-size: 12px; color: var(--xb-text-secondary); }
.home-search { flex-shrink: 0; }

.conn-list {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 2px;
}

.conn-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--xb-surface);
  color: var(--xb-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.conn-card:hover {
  border-color: var(--xb-primary-border, var(--xb-border));
  background: var(--xb-surface-hover, rgba(128, 128, 128, 0.08));
}

.conn-card.active {
  border-color: var(--xb-primary-border, transparent);
  background: var(--xb-primary-soft, rgba(128, 128, 128, 0.12));
}

.home-view-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  color: var(--xb-text);
}

.home-view-grid span {
  display: inline-block;
  width: 56px;
  color: var(--xb-text-muted);
}

.conn-icon { position: relative; display: flex; }
.conn-icon .conn-dot {
  position: absolute;
  bottom: -1px;
  right: -1px;
  outline: 2px solid var(--xb-surface);
}
.conn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #d4d4d4;
  flex-shrink: 0;
}

.conn-dot.on {
  background: #10b981;

}

.conn-meta {
  flex: 1 1 0;
  min-width: 0;
}

.conn-name {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conn-sub {
  margin-top: 3px;
  font: 11px/1.4 ui-monospace, monospace;
  color: var(--xb-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conn-kind {
  flex-shrink: 0;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--xb-surface-inset);
  color: var(--xb-text-secondary);
}

.ssh-ico {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #eef2ff;
  color: #4f46e5;
  flex-shrink: 0;
}

.conn-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--xb-text-muted);
  font-size: 13px;
}

.home-banner {
  position: relative;
  flex-shrink: 0;
  display: block;
  margin: 12px 0 10px;
  border-radius: 10px;
  overflow: hidden;
  line-height: 0;
}

.home-banner a {
  display: block;
  cursor: pointer;
  text-decoration: none;
}

.home-banner img {
  display: block;
  width: 100%;
  min-height: 88px;
  max-height: 140px;
  object-fit: cover;
  height: auto;
  animation: ad-fade 0.45s ease;
}

.ad-text {
  padding: 14px 16px 18px;
  background: linear-gradient(135deg, #111827, #1f2937);
  color: #fff;
  line-height: 1.4;
}

.ad-text strong {
  display: block;
  font-size: 13px;
}

.ad-text p {
  margin: 6px 0 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.78);
}

.ad-close {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 2;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.28);
  color: #fff;
  font-size: 11px;
  line-height: 16px;
  text-align: center;
  cursor: pointer;
  opacity: 0.42;
}

.home-banner:hover .ad-close {
  opacity: 0.72;
}

.ad-close:hover {
  opacity: 0.95 !important;
  background: rgba(0, 0, 0, 0.5);
}

.ad-dots {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 8px;
  display: flex;
  justify-content: center;
  gap: 6px;
  z-index: 1;
}

.ad-dots button {
  width: 6px;
  height: 6px;
  padding: 0;
  border: 0;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.45);
  cursor: pointer;
}

.ad-dots button.on {
  width: 14px;
  background: #fff;
}

@keyframes ad-fade {
  from { opacity: 0.35; }
  to { opacity: 1; }
}
</style>
