import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  deleteProfile,
  listenSshOutput,
  loadProfiles,
  saveProfile,
  setProfileOwner,
  type ConnectionProfile,
  type ProfileType,
} from '@/api'
import { useCloudStore } from '@/stores/cloud'
import type { DbEngine } from '@/utils/connectionKinds'
import { mergeSshExtras, type SshExtras } from '@/utils/sshConfig'

export type SessionKind = 'ssh' | 'ssh-tunnel' | 'rdp' | 'telnet' | 'serial'

export interface FtpProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  password: string
  kind?: SessionKind
  baud?: number
  localPort?: number
  remoteHost?: string
  remotePort?: number
  color?: string
  note?: string
  authMode?: SshExtras['authMode']
  privateKeyPath?: string
  privateKeyPass?: string
  tunnels?: SshExtras['tunnels']
  envVars?: SshExtras['envVars']
  proxy?: SshExtras['proxy']
  advanced?: SshExtras['advanced']
}

export interface MysqlProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  password: string
  database?: string
  engine?: DbEngine
  tls?: import('@/api').MysqlTls
  sshTunnel?: import('@/api').DbSshTunnelConfig
}

export interface ExtraProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  password: string
  database?: string
  engine: Exclude<DbEngine, 'redis'>
  sshTunnel?: import('@/api').DbSshTunnelConfig
}

export interface RedisProfile {
  id: string
  name: string
  host: string
  port: number
  password: string
  db: number
  sshTunnel?: import('@/api').DbSshTunnelConfig
}

export interface FtpTab {
  id: string
  profileId: string
  backendSessionId: string
  currentPath: string
  files: import('@/api').FtpFileEntry[]
  terminalOutput: string
  splitMode?: 'vertical' | 'horizontal' | null
  splitSessionId?: string | null
  splitOutput?: string
}

export interface MysqlQueryTab {
  id: string
  title: string
  sql: string
  queryResult: import('@/api').QueryResult | null
  kind?: 'sql' | 'table' | 'design' | 'history' | 'routine'
  creating?: boolean
  table?: string
  database?: string
  routineKind?: 'procedure' | 'function'
  routineMode?: 'edit' | 'execute'
  whereClause?: string
  orderBy?: string
  columns?: import('@/api').ColumnInfo[]
  resultTotal?: number
  explainJson?: string | null
}

export interface MysqlTab {
  id: string
  profileId: string
  connected: boolean
  databases: string[]
  tables: string[]
  database: string
  selectedTable: string
  queries: MysqlQueryTab[]
  activeQueryId: string
}

export interface RedisTab {
  id: string
  profileId: string
  info: import('@/api').RedisInfo | null
  databases: { db: number; keys: number }[]
  currentDb: number
  keys: string[]
  keyPattern: string
  selectedKey: string
  inspect: import('@/api').RedisKeyDetail | null
  command: string
  result: string
}

function newId() {
  return crypto.randomUUID()
}

function sessionKindOf(type: string): SessionKind {
  if (type === 'telnet' || type === 'rdp' || type === 'serial' || type === 'ssh-tunnel') return type
  return 'ssh'
}

function toFtpProfile(p: ConnectionProfile): FtpProfile {
  let extra: Partial<FtpProfile> = {}
  if (p.database?.trim().startsWith('{')) {
    try {
      extra = JSON.parse(p.database)
    } catch {
      extra = {}
    }
  }
  const kind = sessionKindOf(p.profile_type)
  return {
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    username: p.username ?? '',
    password: p.password ?? '',
    kind,
    baud: extra.baud ?? 115200,
    localPort: extra.localPort ?? 13306,
    remoteHost: extra.remoteHost ?? '127.0.0.1',
    remotePort: extra.remotePort ?? 3306,
    ...mergeSshExtras(extra),
  }
}

function decodeDbMeta(raw?: string): { database?: string; tls?: import('@/api').MysqlTls; sshTunnel?: import('@/api').DbSshTunnelConfig } {
  if (!raw) return {}
  if (raw.startsWith('{"__xb_db":')) {
    try {
      const parsed = JSON.parse(raw) as { database?: string; tls?: import('@/api').MysqlTls; sshTunnel?: import('@/api').DbSshTunnelConfig }
      return {
        database: parsed.database || undefined,
        tls: parsed.tls,
        sshTunnel: parsed.sshTunnel,
      }
    } catch {
      return { database: raw }
    }
  }
  return { database: raw }
}

function encodeDbMeta(database?: string, sshTunnel?: import('@/api').DbSshTunnelConfig, tls?: import('@/api').MysqlTls): string | undefined {
  const hasTunnel = Boolean(sshTunnel && (sshTunnel.enabled || sshTunnel.host?.trim()))
  if (!hasTunnel && !tls) return database
  return JSON.stringify({
    __xb_db: 1,
    tls,
    database: database || undefined,
    sshTunnel,
  })
}

function toMysqlProfile(p: ConnectionProfile): MysqlProfile {
  const meta = decodeDbMeta(p.database)
  return {
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    username: p.username ?? 'root',
    password: p.password ?? '',
    database: meta.database,
    engine: p.profile_type === 'mariadb' ? 'mariadb' : 'mysql',
    tls: meta.tls,
    sshTunnel: meta.sshTunnel,
  }
}

function toExtraProfile(p: ConnectionProfile): ExtraProfile {
  const meta = decodeDbMeta(p.database)
  return {
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    username: p.username ?? '',
    password: p.password ?? '',
    database: meta.database,
    engine: (p.profile_type as ExtraProfile['engine']) || 'postgres',
    sshTunnel: meta.sshTunnel,
  }
}

function toRedisProfile(p: ConnectionProfile): RedisProfile {
  const meta = decodeDbMeta(p.database)
  return {
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    password: p.password ?? '',
    db: p.redis_db ?? 0,
    sshTunnel: meta.sshTunnel,
  }
}

function toConnectionProfile(
  profile: FtpProfile | MysqlProfile | RedisProfile | ExtraProfile,
  type: ProfileType,
): ConnectionProfile {
  const isRedis = type === 'redis'
  const isFtp = type === 'ftp'
  const ftp = profile as FtpProfile
  const kind = ftp.kind || 'ssh'
  return {
    id: profile.id,
    profile_type: isFtp ? (kind === 'ssh' ? 'ftp' : kind) : type,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    username: isRedis ? '' : (profile as FtpProfile | MysqlProfile | ExtraProfile).username,
    password: profile.password,
    database: isFtp
      ? JSON.stringify({
          baud: ftp.baud,
          localPort: ftp.localPort,
          remoteHost: ftp.remoteHost,
          remotePort: ftp.remotePort,
          color: ftp.color,
          note: ftp.note,
          authMode: ftp.authMode,
          privateKeyPath: ftp.privateKeyPath,
          privateKeyPass: ftp.privateKeyPass,
          tunnels: ftp.tunnels,
          envVars: ftp.envVars,
          proxy: ftp.proxy,
          advanced: ftp.advanced,
        })
      : isRedis
        ? encodeDbMeta(undefined, (profile as RedisProfile).sshTunnel)
        : encodeDbMeta(
            (profile as MysqlProfile | ExtraProfile).database,
            (profile as MysqlProfile | ExtraProfile).sshTunnel,
            (profile as MysqlProfile).tls,
          ),
    redis_db: isRedis ? (profile as RedisProfile).db : undefined,
  }
}

export const useSessionsStore = defineStore('sessions', () => {
  const ftpProfiles = ref<FtpProfile[]>([])
  const mysqlProfiles = ref<MysqlProfile[]>([])
  const redisProfiles = ref<RedisProfile[]>([])
  const extraProfiles = ref<ExtraProfile[]>([])

  const ftpTabs = ref<FtpTab[]>([])
  const mysqlTabs = ref<MysqlTab[]>([])
  const redisTabs = ref<RedisTab[]>([])

  const activeFtpTabId = ref<string | null>(null)
  const activeMysqlTabId = ref<string | null>(null)
  const activeRedisTabId = ref<string | null>(null)

  const loaded = ref(false)
  const pendingOpenId = ref<string | null>(null)
  let ftpBridgeStarted = false

  async function startFtpBridge() {
    if (ftpBridgeStarted) return
    ftpBridgeStarted = true
    await listenSshOutput((payload) => {
      const tab = ftpTabs.value.find(
        (t) => t.backendSessionId === payload.session_id || t.splitSessionId === payload.session_id,
      )
      if (!tab) return
      const split = tab.splitSessionId === payload.session_id
      if (split) {
        tab.splitOutput = `${tab.splitOutput || ''}${payload.data}`
        if ((tab.splitOutput || '').length > 400_000) tab.splitOutput = tab.splitOutput.slice(-300_000)
      } else {
        tab.terminalOutput += payload.data
        if (tab.terminalOutput.length > 400_000) tab.terminalOutput = tab.terminalOutput.slice(-300_000)
      }
    })
  }

  function requestOpen(id: string) {
    pendingOpenId.value = id
  }

  function consumePendingOpen() {
    const id = pendingOpenId.value
    pendingOpenId.value = null
    return id
  }

  function clearPendingOpen(id?: string) {
    if (!id || pendingOpenId.value === id) pendingOpenId.value = null
  }

  async function reloadProfiles(owner?: string) {
    const data = await loadProfiles()
    if (owner && String(useCloudStore().user?.id) !== owner) return
    ftpProfiles.value = data.ftp.map(toFtpProfile)
    mysqlProfiles.value = data.mysql.map(toMysqlProfile)
    redisProfiles.value = data.redis.map(toRedisProfile)
    extraProfiles.value = (data.extra ?? []).map(toExtraProfile)
    loaded.value = true
  }

  function clearProfileState() {
    ftpProfiles.value = []
    mysqlProfiles.value = []
    redisProfiles.value = []
    extraProfiles.value = []
    ftpTabs.value = []
    mysqlTabs.value = []
    redisTabs.value = []
    activeFtpTabId.value = null
    activeMysqlTabId.value = null
    activeRedisTabId.value = null
  }

  async function bindAccount(ownerId: string | null) {
    const owner = ownerId?.trim() || ''
    clearProfileState()
    try {
      const data = await setProfileOwner(owner)
      ftpProfiles.value = data.ftp.map(toFtpProfile)
      mysqlProfiles.value = data.mysql.map(toMysqlProfile)
      redisProfiles.value = data.redis.map(toRedisProfile)
      extraProfiles.value = (data.extra ?? []).map(toExtraProfile)
    } catch {
      /* 切换失败时保持已清空状态 */
    }
    loaded.value = true
  }

  async function init() {
    if (loaded.value) return
    try {
      await reloadProfiles()
    } catch {
      clearProfileState()
      loaded.value = true
    }
  }

  function notifyCloud() {
    import('@/stores/cloud')
      .then(({ useCloudStore }) => {
        const cloud = useCloudStore()
        if (cloud.loggedIn && cloud.dataMode === 'cloud') void cloud.syncAll().catch(() => {})
      })
      .catch(() => {})
  }

  async function persist(
    profile: FtpProfile | MysqlProfile | RedisProfile | ExtraProfile,
    type: ProfileType,
  ) {
    await saveProfile(toConnectionProfile(profile, type))
    notifyCloud()
  }

  async function addFtpProfile(partial?: Partial<FtpProfile>) {
    const profile: FtpProfile = {
      id: newId(),
      name: partial?.name ?? `\u670D\u52A1\u5668 ${ftpProfiles.value.length + 1}`,
      host: partial?.host ?? '',
      port: partial?.port ?? 22,
      username: partial?.username ?? 'root',
      password: partial?.password ?? '',
    }
    ftpProfiles.value.push(profile)
    await persist(profile, 'ftp')
    return ftpProfiles.value[ftpProfiles.value.length - 1]!
  }

  async function addMysqlProfile(partial?: Partial<MysqlProfile>) {
    const engine = partial?.engine ?? 'mysql'
    const profile: MysqlProfile = {
      id: newId(),
      name: partial?.name ?? `${engine === 'mariadb' ? 'MariaDB' : 'MySQL'} ${mysqlProfiles.value.length + 1}`,
      host: partial?.host ?? '127.0.0.1',
      port: partial?.port ?? 3306,
      username: partial?.username ?? 'root',
      password: partial?.password ?? 'root',
      database: partial?.database,
      tls: partial?.tls,
      sshTunnel: partial?.sshTunnel,
      engine,
    }
    mysqlProfiles.value.push(profile)
    await persist(profile, engine)
    return mysqlProfiles.value[mysqlProfiles.value.length - 1]!
  }

  async function addRedisProfile(partial?: Partial<RedisProfile>) {
    const profile: RedisProfile = {
      id: newId(),
      name: partial?.name ?? `Redis ${redisProfiles.value.length + 1}`,
      host: partial?.host ?? '127.0.0.1',
      port: partial?.port ?? 6379,
      password: partial?.password ?? '',
      db: partial?.db ?? 0,
    }
    redisProfiles.value.push(profile)
    await persist(profile, 'redis')
    return redisProfiles.value[redisProfiles.value.length - 1]!
  }

  async function updateProfile(type: 'ftp' | 'mysql' | 'mariadb', profile: FtpProfile | MysqlProfile) {
    const list = type === 'ftp' ? ftpProfiles : mysqlProfiles
    const idx = list.value.findIndex((p) => p.id === profile.id)
    if (idx >= 0) list.value[idx] = { ...profile } as never
    const persistType = type === 'ftp' ? 'ftp' : ((profile as MysqlProfile).engine ?? 'mysql')
    await persist(profile, persistType)
  }

  async function saveExtraProfileFromView(profile: ExtraProfile) {
    const idx = extraProfiles.value.findIndex((p) => p.id === profile.id)
    if (idx >= 0) {
      extraProfiles.value[idx] = { ...profile }
    } else {
      extraProfiles.value.push(profile)
    }
    await persist(profile, profile.engine as ProfileType)
  }

  async function removeExtraProfile(id: string) {
    extraProfiles.value = extraProfiles.value.filter((p) => p.id !== id)
    await deleteProfile(id)
    notifyCloud()
  }

  async function updateRedisProfile(profile: RedisProfile) {
    const idx = redisProfiles.value.findIndex((p) => p.id === profile.id)
    if (idx >= 0) redisProfiles.value[idx] = { ...profile }
    await persist(profile, 'redis')
  }

  async function removeProfile(type: 'ftp' | 'mysql', id: string) {
    if (type === 'ftp') {
      ftpProfiles.value = ftpProfiles.value.filter((p) => p.id !== id)
      ftpTabs.value = ftpTabs.value.filter((t) => t.profileId !== id)
      if (activeFtpTabId.value && !ftpTabs.value.find((t) => t.id === activeFtpTabId.value)) {
        activeFtpTabId.value = ftpTabs.value[0]?.id ?? null
      }
    } else {
      mysqlProfiles.value = mysqlProfiles.value.filter((p) => p.id !== id)
      mysqlTabs.value = mysqlTabs.value.filter((t) => t.profileId !== id)
      if (activeMysqlTabId.value && !mysqlTabs.value.find((t) => t.id === activeMysqlTabId.value)) {
        activeMysqlTabId.value = mysqlTabs.value[0]?.id ?? null
      }
    }
    await deleteProfile(id)
    notifyCloud()
  }

  async function removeRedisProfile(id: string) {
    redisProfiles.value = redisProfiles.value.filter((p) => p.id !== id)
    redisTabs.value = redisTabs.value.filter((t) => t.profileId !== id)
    if (activeRedisTabId.value && !redisTabs.value.find((t) => t.id === activeRedisTabId.value)) {
      activeRedisTabId.value = redisTabs.value[0]?.id ?? null
    }
    await deleteProfile(id)
    notifyCloud()
  }

  async function saveProfileFromView(type: 'ftp' | 'mysql' | 'mariadb', profile: FtpProfile | MysqlProfile) {
    const list = type === 'ftp' ? ftpProfiles : mysqlProfiles
    const exists = list.value.find((p) => p.id === profile.id)
    if (exists) await updateProfile(type, profile)
    else {
      list.value.push(profile as never)
      const persistType = type === 'ftp' ? 'ftp' : ((profile as MysqlProfile).engine ?? 'mysql')
      await persist(profile, persistType)
    }
  }

  async function saveRedisProfileFromView(profile: RedisProfile) {
    const exists = redisProfiles.value.find((p) => p.id === profile.id)
    if (exists) await updateRedisProfile(profile)
    else {
      redisProfiles.value.push(profile)
      await persist(profile, 'redis')
    }
  }

  function getProfile(type: 'ftp', id: string): FtpProfile | undefined
  function getProfile(type: 'mysql', id: string): MysqlProfile | undefined
  function getProfile(type: 'ftp' | 'mysql', id: string): FtpProfile | MysqlProfile | undefined {
    return type === 'ftp'
      ? ftpProfiles.value.find((p) => p.id === id)
      : mysqlProfiles.value.find((p) => p.id === id)
  }

  function getRedisProfile(id: string) {
    return redisProfiles.value.find((p) => p.id === id)
  }

  function addFtpTab(profileId: string, backendSessionId: string, forceNew = false) {
    if (!forceNew) {
      const existing = ftpTabs.value.find((t) => t.profileId === profileId)
      if (existing) {
        activeFtpTabId.value = existing.id
        return existing
      }
    }
    const tab: FtpTab = {
      id: newId(),
      profileId,
      backendSessionId,
      currentPath: '/',
      files: [],
      terminalOutput: '',
    }
    ftpTabs.value.push(tab)
    activeFtpTabId.value = tab.id
    return ftpTabs.value[ftpTabs.value.length - 1]!
  }

  function removeFtpTab(tabId: string) {
    ftpTabs.value = ftpTabs.value.filter((t) => t.id !== tabId)
    if (activeFtpTabId.value === tabId) {
      activeFtpTabId.value = ftpTabs.value[0]?.id ?? null
    }
  }

  function addMysqlTab(profileId: string) {
    const existing = mysqlTabs.value.find((t) => t.profileId === profileId)
    if (existing) {
      activeMysqlTabId.value = existing.id
      return existing
    }
    const firstQuery: MysqlQueryTab = {
      id: newId(),
      title: '查询',
      sql: '',
      queryResult: null,
      kind: 'sql',
    }
    const tab: MysqlTab = {
      id: newId(),
      profileId,
      connected: false,
      databases: [],
      tables: [],
      database: '',
      selectedTable: '',
      queries: [firstQuery],
      activeQueryId: firstQuery.id,
    }
    mysqlTabs.value.push(tab)
    activeMysqlTabId.value = tab.id
    return mysqlTabs.value[mysqlTabs.value.length - 1]!
  }

  function openMysqlQueryHistory(tabId: string) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    const existing = tab.queries.find((q) => q.kind === 'history')
    if (existing) {
      tab.activeQueryId = existing.id
      return existing
    }
    const query: MysqlQueryTab = {
      id: newId(),
      title: '查询记录',
      sql: '',
      queryResult: null,
      kind: 'history',
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function addMysqlQuery(tabId: string) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    const sqlCount = tab.queries.filter((q) => (q.kind || 'sql') === 'sql').length
    const query: MysqlQueryTab = {
      id: newId(),
      title: sqlCount ? `查询 ${sqlCount + 1}` : '查询',
      sql: '',
      queryResult: null,
      kind: 'sql',
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function openMysqlTableDesign(tabId: string, database: string, table: string) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    const existing = tab.queries.find(
      (q) => q.kind === 'design' && q.database === database && q.table === table,
    )
    if (existing) {
      tab.activeQueryId = existing.id
      return existing
    }
    const query: MysqlQueryTab = {
      id: newId(),
      title: table,
      sql: '',
      queryResult: null,
      kind: 'design',
      table,
      database,
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function openMysqlRoutine(
    tabId: string,
    database: string,
    name: string,
    routineKind: 'procedure' | 'function',
    mode: 'edit' | 'execute' = 'edit',
  ) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    const existing = tab.queries.find(
      (q) =>
        q.kind === 'routine' &&
        q.database === database &&
        q.table === name &&
        q.routineKind === routineKind,
    )
    if (existing) {
      existing.routineMode = mode
      tab.activeQueryId = existing.id
      return existing
    }
    const query: MysqlQueryTab = {
      id: newId(),
      title: name,
      sql: '',
      queryResult: null,
      kind: 'routine',
      table: name,
      database,
      routineKind,
      routineMode: mode,
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function openMysqlCreateTable(tabId: string, database: string) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    const count = tab.queries.filter((q) => q.kind === 'design' && q.creating).length
    const query: MysqlQueryTab = {
      id: newId(),
      title: count ? `新建表 (${count + 1})` : '新建表',
      sql: '',
      queryResult: null,
      kind: 'design',
      creating: true,
      table: '',
      database,
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function closeMysqlQueries(tabId: string, ids: string[]) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab || !ids.length) return
    const drop = new Set(ids)
    let remain = tab.queries.filter((q) => !drop.has(q.id))
    if (!remain.length) {
      const query: MysqlQueryTab = {
        id: newId(),
        title: '查询',
        sql: '',
        queryResult: null,
        kind: 'sql',
      }
      remain = [query]
    }
    tab.queries = remain
    if (!remain.some((q) => q.id === tab.activeQueryId)) {
      tab.activeQueryId = remain[0].id
    }
  }

  function openMysqlTableQuery(tabId: string, database: string, table: string, forceNew = false) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab) return null
    if (!forceNew) {
      const existing = tab.queries.find(
        (q) => q.kind === 'table' && q.database === database && q.table === table,
      )
      if (existing) {
        tab.activeQueryId = existing.id
        return existing
      }
    }
    const same = tab.queries.filter((q) => q.kind === 'table' && q.database === database && q.table === table).length
    const query: MysqlQueryTab = {
      id: newId(),
      title: same ? `${table} (${same + 1})` : table,
      sql: '',
      queryResult: null,
      kind: 'table',
      table,
      database,
      whereClause: '',
      orderBy: '',
    }
    tab.queries.push(query)
    tab.activeQueryId = query.id
    return tab.queries[tab.queries.length - 1]!
  }

  function removeMysqlQuery(tabId: string, queryId: string) {
    const tab = mysqlTabs.value.find((t) => t.id === tabId)
    if (!tab || tab.queries.length <= 1) return false
    tab.queries = tab.queries.filter((q) => q.id !== queryId)
    if (tab.activeQueryId === queryId) {
      tab.activeQueryId = tab.queries[0]?.id ?? ''
    }
    return true
  }

  function activeMysqlQuery(tab?: MysqlTab | null) {
    if (!tab) return null
    return tab.queries.find((q) => q.id === tab.activeQueryId) ?? tab.queries[0] ?? null
  }

  function removeMysqlTab(tabId: string) {
    mysqlTabs.value = mysqlTabs.value.filter((t) => t.id !== tabId)
    if (activeMysqlTabId.value === tabId) {
      activeMysqlTabId.value = mysqlTabs.value[0]?.id ?? null
    }
  }

  function addRedisTab(profileId: string) {
    const existing = redisTabs.value.find((t) => t.profileId === profileId)
    if (existing) {
      activeRedisTabId.value = existing.id
      return existing
    }
    const profile = getRedisProfile(profileId)
    const tab: RedisTab = {
      id: newId(),
      profileId,
      info: null,
      databases: [],
      currentDb: profile?.db ?? 0,
      keys: [],
      keyPattern: '*',
      selectedKey: '',
      inspect: null,
      command: 'PING',
      result: '',
    }
    redisTabs.value.push(tab)
    activeRedisTabId.value = tab.id
    return redisTabs.value[redisTabs.value.length - 1]!
  }

  function removeRedisTab(tabId: string) {
    redisTabs.value = redisTabs.value.filter((t) => t.id !== tabId)
    if (activeRedisTabId.value === tabId) {
      activeRedisTabId.value = redisTabs.value[0]?.id ?? null
    }
  }

  function activeFtpTab() {
    return ftpTabs.value.find((t) => t.id === activeFtpTabId.value) ?? null
  }

  function activeMysqlTab() {
    return mysqlTabs.value.find((t) => t.id === activeMysqlTabId.value) ?? null
  }

  function activeRedisTab() {
    return redisTabs.value.find((t) => t.id === activeRedisTabId.value) ?? null
  }

  function isFtpConnected(profileId: string) {
    return ftpTabs.value.some((t) => t.profileId === profileId)
  }

  function isMysqlConnected(profileId: string) {
    return mysqlTabs.value.some((t) => t.profileId === profileId)
  }

  function isRedisConnected(profileId: string) {
    return redisTabs.value.some((t) => t.profileId === profileId)
  }

  function dumpAllProfiles() {
    return [
      ...ftpProfiles.value.map((p) => toConnectionProfile(p, 'ftp')),
      ...mysqlProfiles.value.map((p) => toConnectionProfile(p, p.engine || 'mysql')),
      ...redisProfiles.value.map((p) => toConnectionProfile(p, 'redis')),
      ...extraProfiles.value.map((p) => toConnectionProfile(p, p.engine as ProfileType)),
    ]
  }

  async function applyRemoteProfiles(list: import('@/api').ConnectionProfile[]) {
    for (const item of list) {
      await saveProfile(item)
    }
    await reloadProfiles()
  }

  return {
    ftpProfiles,
    mysqlProfiles,
    redisProfiles,
    extraProfiles,
    ftpTabs,
    mysqlTabs,
    redisTabs,
    activeFtpTabId,
    activeMysqlTabId,
    activeRedisTabId,
    loaded,
    pendingOpenId,
    requestOpen,
    consumePendingOpen,
    clearPendingOpen,
    startFtpBridge,
    init,
    reloadProfiles,
    bindAccount,
    addFtpProfile,
    addMysqlProfile,
    addRedisProfile,
    updateProfile,
    updateRedisProfile,
    removeProfile,
    removeRedisProfile,
    saveProfileFromView,
    saveRedisProfileFromView,
    saveExtraProfileFromView,
    removeExtraProfile,
    getProfile,
    getRedisProfile,
    addFtpTab,
    removeFtpTab,
    addMysqlTab,
    removeMysqlTab,
    addMysqlQuery,
    openMysqlTableQuery,
    openMysqlTableDesign,
    openMysqlRoutine,
    openMysqlQueryHistory,
    openMysqlCreateTable,
    closeMysqlQueries,
    removeMysqlQuery,
    activeMysqlQuery,
    addRedisTab,
    removeRedisTab,
    activeFtpTab,
    activeMysqlTab,
    activeRedisTab,
    isFtpConnected,
    isMysqlConnected,
    isRedisConnected,
    dumpAllProfiles,
    applyRemoteProfiles,
  }
})
