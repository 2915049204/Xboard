<script setup lang="ts">
defineOptions({ name: 'FtpView' })

import { computed, defineAsyncComponent, h, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch, type VNode } from 'vue'
import {
  useDialog,
  useMessage,
  NButton,
  NButtonGroup,
  NDataTable,
  NDropdown,
  NIcon,
  NInput,
  NModal,
  NProgress,
  NRadioButton,
  NRadioGroup,
  NTabPane,
  NTabs,
  type DataTableColumns,
  type DropdownOption,
} from 'naive-ui'
import { menuIcon } from '@/components/icons/lucideIcons'
import { ChevronDownOutline, FolderOutline, TerminalOutline, ServerOutline, CubeOutline, GlobeOutline, ShieldCheckmarkOutline, PulseOutline, GitNetworkOutline } from '@vicons/ionicons5'
import WorkspaceLayout from '@/components/WorkspaceLayout.vue'
import SessionSidebar from '@/components/SessionSidebar.vue'
import XtermTerminal from '@/components/XtermTerminal.vue'
import OpsEmpty from '@/components/ftp/OpsEmpty.vue'
import type { AiChipItem } from '@/components/SqlAiChat.vue'
import FtpFileBrowser from '@/components/ftp/FtpFileBrowser.vue'
import { usePageAlive } from '@/composables/usePageAlive'
import { useAiDrawerStore } from '@/stores/aiDrawer'
import { sshConnectFields } from '@/utils/sshConfig'

const RemoteSitesPanel = defineAsyncComponent(() => import('@/components/RemoteSitesPanel.vue'))
const RemoteSslPanel = defineAsyncComponent(() => import('@/components/RemoteSslPanel.vue'))
const SiteMonitorPanel = defineAsyncComponent(() => import('@/components/SiteMonitorPanel.vue'))
const RemoteDockerPanel = defineAsyncComponent(() => import('@/components/RemoteDockerPanel.vue'))
const TunnelView = defineAsyncComponent(() => import('@/views/TunnelView.vue'))
const SiteSettingsModal = defineAsyncComponent(() => import('@/components/SiteSettingsModal.vue'))
const JavaSettingsModal = defineAsyncComponent(() => import('@/components/JavaSettingsModal.vue'))
import {
  api,
  listenSshOutput,
  listenSshTransfer,
  type FtpFileEntry,
  type LocalUploadItem,
  type SshTransferProgress,
} from '@/api'
import type { FtpProfile, FtpTab } from '@/stores/sessions'
import { useSessionsStore } from '@/stores/sessions'
import { normalizeRemotePath, parseTerminalCwd } from '@/utils/termCwd'
import {
  addAppCommand,
  addJavaCommand,
  addSiteCommand,
  discoverSitesCommand,
  parseSiteScan,
  removeSiteCommand,
  toggleSiteCommand,
  type RemoteSite,
  type RemoteSiteScan,
} from '@/utils/remoteSites'
import { useDeployStore, type DeployProject } from '@/stores/deployProjects'
import { ensureCiAuto } from '@/utils/ciAuto'
import { deployStatusCommand, parseDeployStatus, parseProbe, probeProjectCommand, startDeployCommand } from '@/utils/deployCi'
import {
  acmeStatusCommand,
  parseAcmeStatus,
  startDeployCert,
  startIssueCert,
  startRenewAll,
  startRenewCert,
} from '@/utils/acmeSsl'
import { parseSiteFiles, readSiteFilesCommand, writeSiteFilesCommand } from '@/utils/siteSettings'
import {
  javaControlCommand,
  parseJavaMeta,
  readJavaMetaCommand,
  saveJavaCommand,
  type JavaForm,
  type JavaMeta,
} from '@/utils/javaProject'

const message = useMessage()
const dialog = useDialog()
const sessions = useSessionsStore()
const paneAlive = usePageAlive()

const connectingId = ref<string | null>(null)
const activeProfileId = ref<string | null>(null)
const panelMode = ref<'terminal' | 'files' | 'ai'>('terminal')
type SshWorkspace = 'server' | 'docker' | 'sites' | 'uptime' | 'ssl' | 'tunnel'
const sshWorkspace = ref<SshWorkspace>((localStorage.getItem('xb-ssh-ws') as SshWorkspace) || 'server')
const siteScan = ref<RemoteSiteScan>({ sites: [], certs: [], nginx: false, bt: false })
const siteLoading = ref(false)
const deployStore = useDeployStore()
const deployingId = ref('')
const deployLogOpen = ref(false)
const deployLogText = ref('')
const deployLogName = ref('')
let deployPoll: number | null = null
const acmeBusy = ref(false)
let acmePoll: number | null = null
const showSiteSettings = ref(false)
const siteSetting = ref<RemoteSite | null>(null)
const siteConfText = ref('')
const siteRewriteText = ref('')
const siteConfPath = ref('')
const siteRewritePath = ref('')
const siteSettingsLoading = ref(false)
const siteSettingsSaving = ref(false)
const showJavaSettings = ref(false)
const javaSetting = ref<RemoteSite | null>(null)
const javaMeta = ref<JavaMeta | null>(null)
const javaSettingsLoading = ref(false)
const javaSettingsSaving = ref(false)
const terminalRef = ref<InstanceType<typeof XtermTerminal> | null>(null)
const splitTermRef = ref<InstanceType<typeof XtermTerminal> | null>(null)
const termPanelRef = ref<HTMLElement | null>(null)
const contentAreaRef = ref<HTMLElement | null>(null)
const splitSize = ref(Number(localStorage.getItem('xb-term-split-size')) || 360)
const splitResizing = ref(false)
const remoteWorkspaceRef = ref<HTMLElement | null>(null)
const SIDE_MIN = 180
const SIDE_MAX = 480
const sideWidth = ref(Number(localStorage.getItem('xb-ssh-sidebar-width')) || 220)
const sideResizing = ref(false)
let sideMove: ((ev: MouseEvent) => void) | null = null
let sideUp: (() => void) | null = null
const aiResizing = ref(false)
let aiMove: ((ev: MouseEvent) => void) | null = null
let aiUp: ((ev: MouseEvent) => void) | null = null
type UploadQueueItem = LocalUploadItem & {
  id: string
  status: 'wait' | 'uploading' | 'done' | 'error'
  error?: string
}

const transferring = ref(false)
const dropActive = ref(false)
const showUpload = ref(false)
const uploadTarget = ref('/')
const uploadQueue = ref<UploadQueueItem[]>([])
const uploadDropActive = ref(false)
const pathInput = ref('/')
const pathEditing = ref(false)
const filePanelRef = ref<HTMLElement | null>(null)
const selectedFile = ref<FtpFileEntry | null>(null)
const checkedNames = ref<string[]>([])
const transfer = ref<SshTransferProgress | null>(null)
const showMkdir = ref(false)
const mkdirName = ref('')
const mkdirBusy = ref(false)
const mkdirBase = ref('')
const showRename = ref(false)
const renameName = ref('')
const renameBusy = ref(false)
const renameTarget = ref<FtpFileEntry | null>(null)
const showChmod = ref(false)
const chmodValue = ref('644')
const chmodBusy = ref(false)
const chmodTarget = ref<FtpFileEntry | null>(null)
const showNewFile = ref(false)
const newFileName = ref('')
const newFileBusy = ref(false)
const showEdit = ref(false)
const editName = ref('')
const editContent = ref('')
const editLocalPath = ref('')
const editRemoteDir = ref('')
const editBusy = ref(false)
const hoverMenuKey = ref('')
const ctxMenu = ref({ show: false, x: 0, y: 0, row: null as FtpFileEntry | null })
let unlistenOutput: (() => void) | null = null
let unlistenTransfer: (() => void) | null = null
let unlistenDrop: (() => void) | null = null

const selectedProfile = computed(() => sessions.ftpProfiles.find(p => p.id === activeProfileId.value))
const connectedIds = computed(() => sessions.ftpTabs.map((t) => t.profileId))
const activeTab = computed(() => sessions.activeFtpTab())
const activeSessionId = computed(() => activeTab.value?.backendSessionId ?? null)
const activeProfile = computed(() => {
  const tab = activeTab.value
  return tab ? sessions.getProfile('ftp', tab.profileId) : null
})

const prompt = computed(() => {
  const profile = activeProfile.value
  const tab = activeTab.value
  if (!profile || !tab) return 'root@server'
  const path = tab.currentPath || '/'
  const short = path.length > 28 ? '...' + path.slice(-27) : path
  return `${profile.username}@${profile.host}:${short}`
})

function formatSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function joinRemote(dir: string, name: string) {
  const base = dir.replace(/\/+$/, '')
  return `${base || ''}/${name}`.replace(/\/{2,}/g, '/')
}

function isCancel(e: unknown) {
  return String(e).includes('\u5DF2\u53D6\u6D88')
}

const transferPercent = computed(() => {
  const item = transfer.value
  if (!item) return 0
  if (!item.total) return item.transferred > 0 ? 99 : 0
  return Math.min(100, Math.round((item.transferred / item.total) * 100))
})

const transferLabel = computed(() => {
  const item = transfer.value
  if (!item) return ''
  const action = item.kind === 'download' ? '\u4E0B\u8F7D' : '\u4E0A\u4F20'
  const batch = item.count > 1 ? ` (${item.index}/${item.count})` : ''
  const size =
    item.total > 0
      ? `${formatSize(item.transferred)} / ${formatSize(item.total)}`
      : formatSize(item.transferred)
  return `${action}${batch} ${item.name}  ${size}`
})

const checkedRows = computed(() => {
  const names = new Set(checkedNames.value)
  return (activeTab.value?.files || []).filter((row) => names.has(row.name))
})

const fileColumns: DataTableColumns<FtpFileEntry> = [
  { type: 'selection', multiple: true, width: 36 },
  {
    title: '\u540D\u79F0',
    key: 'name',
    ellipsis: { tooltip: true },
    render: (row) =>
      h(
        'span',
        { style: row.is_dir ? 'font-weight:600;color:var(--xb-primary);cursor:pointer' : 'cursor:pointer' },
        row.name,
      ),
  },
  {
    title: '\u5927\u5C0F',
    key: 'size',
    width: 110,
    render: (row) => (row.is_dir ? '-' : formatSize(row.size)),
  },
  { title: '\u4FEE\u6539\u65F6\u95F4', key: 'modified', width: 160, render: (row) => row.modified ?? '-' },
  {
    title: '\u64CD\u4F5C',
    key: 'actions',
    width: 118,
    render: (row) =>
      h('div', { class: 'file-ops', onClick: (e: MouseEvent) => e.stopPropagation() }, [
        row.is_dir
          ? null
          : h(
              NButton,
              {
                size: 'tiny',
                quaternary: true,
                disabled: transferring.value,
                onClick: () => downloadFile(row),
              },
              { default: () => '\u4E0B\u8F7D' },
            ),
        h(
          NButton,
          {
            size: 'tiny',
            quaternary: true,
            type: 'error',
            disabled: transferring.value,
            onClick: () => confirmRemove(row),
          },
          { default: () => '\u5220\u9664' },
        ),
      ]),
  },
]

const activeKind = computed(() => activeProfile.value?.kind || 'ssh')

async function connect(profileId: string) {
  const profile = sessions.getProfile('ftp', profileId)
  if (!profile?.host) {
    message.warning('请先配置主机地址')
    return
  }
  if (sessions.isFtpConnected(profileId)) {
    activeProfileId.value = profileId
    return
  }
  const kind = profile.kind || 'ssh'
  connectingId.value = profileId
  try {
    if (kind === 'rdp') {
      const msg = await api.rdpOpen({
        host: profile.host,
        port: profile.port || 3389,
        username: profile.username,
        password: profile.password,
      })
      activeProfileId.value = profileId
      message.success(msg)
      return
    }
    const res =
      kind === 'telnet' || kind === 'serial'
        ? await api.termConnect({
            kind,
            host: profile.host,
            port: profile.port || 23,
            baud: profile.baud,
          })
        : await api.ftpConnect(sshConnectFields(profile))
    const tab = sessions.addFtpTab(profileId, res.session_id)
    tab.currentPath = res.cwd || (kind === 'ssh' ? '/' : '')
    tab.terminalOutput = kind === 'ssh' ? tab.terminalOutput : `${res.message}\r\n`
    activeProfileId.value = profileId
    panelMode.value = 'terminal'
    if (kind === 'ssh') await listDir(tab, '.')
    await nextTick()
    terminalRef.value?.fit()
    message.success(res.message ?? '连接成功')
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function disconnectTab(tab: FtpTab | null | undefined, silent = false) {
  if (!tab) return
  if (tab.splitSessionId) {
    await api.ftpDisconnect(tab.splitSessionId).catch(() => {})
    tab.splitSessionId = null
    tab.splitMode = null
    tab.splitOutput = ''
  }
  await api.ftpDisconnect(tab.backendSessionId).catch(() => {})
  sessions.removeFtpTab(tab.id)
  if (!silent) message.info('\u5DF2\u65AD\u5F00\u8FDE\u63A5')
}

async function disconnect(profileId: string) {
  sessions.clearPendingOpen(profileId)
  const tabs = sessions.ftpTabs.filter((t) => t.profileId === profileId)
  if (!tabs.length) return
  for (const tab of tabs) await disconnectTab(tab, true)
  message.info('\u5DF2\u65AD\u5F00\u8FDE\u63A5')
}

async function openShellSession(profile: FtpProfile) {
  const kind = profile.kind || 'ssh'
  if (kind === 'rdp') throw new Error('RDP 不支持分屏')
  if (kind === 'telnet' || kind === 'serial') {
    return api.termConnect({
      kind,
      host: profile.host,
      port: profile.port || 23,
      baud: profile.baud,
    })
  }
  return api.ftpConnect(sshConnectFields(profile))
}

async function closeSplit(tab = activeTab.value) {
  if (!tab?.splitSessionId) {
    if (tab) {
      tab.splitMode = null
      tab.splitSessionId = null
      tab.splitOutput = ''
    }
    return
  }
  await api.ftpDisconnect(tab.splitSessionId).catch(() => {})
  tab.splitSessionId = null
  tab.splitMode = null
  tab.splitOutput = ''
  await nextTick()
  terminalRef.value?.fit()
}

async function closeMainPane() {
  const tab = activeTab.value
  if (!tab?.splitSessionId) {
    await disconnectActive()
    return
  }
  await api.ftpDisconnect(tab.backendSessionId).catch(() => {})
  tab.backendSessionId = tab.splitSessionId
  tab.terminalOutput = tab.splitOutput || ''
  tab.splitSessionId = null
  tab.splitMode = null
  tab.splitOutput = ''
  await nextTick()
  terminalRef.value?.fit()
}

async function setSplitMode(mode: 'vertical' | 'horizontal') {
  const tab = activeTab.value
  const profile = activeProfile.value
  if (!tab || !profile) {
    message.warning('请先连接服务器')
    return
  }
  if (tab.splitSessionId && tab.splitMode === mode) {
    await closeSplit(tab)
    return
  }
  if (tab.splitSessionId) {
    tab.splitMode = mode
    await nextTick()
    terminalRef.value?.fit()
    splitTermRef.value?.fit()
    return
  }
  connectingId.value = profile.id
  try {
    const res = await openShellSession(profile)
    tab.splitMode = mode
    tab.splitSessionId = res.session_id
    tab.splitOutput = res.message ? `${res.message}\r\n` : ''
    panelMode.value = 'terminal'
    await nextTick()
    terminalRef.value?.fit()
    splitTermRef.value?.fit()
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function reconnectSplit() {
  const tab = activeTab.value
  const profile = activeProfile.value
  if (!tab?.splitSessionId || !profile) return
  const mode = tab.splitMode || 'vertical'
  connectingId.value = profile.id
  try {
    await api.ftpDisconnect(tab.splitSessionId).catch(() => {})
    const res = await openShellSession(profile)
    tab.splitMode = mode
    tab.splitSessionId = res.session_id
    tab.splitOutput = res.message ? `${res.message}\r\n` : ''
    await nextTick()
    splitTermRef.value?.fit()
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

function fitSplitTerms() {
  terminalRef.value?.fit()
  splitTermRef.value?.fit()
}

function startSplitResize(e: MouseEvent) {
  const tab = activeTab.value
  const box = termPanelRef.value?.getBoundingClientRect()
  if (!tab?.splitMode || !box) return
  e.preventDefault()
  e.stopPropagation()
  const vertical = tab.splitMode === 'vertical'
  const start = vertical ? e.clientX : e.clientY
  const startSize = splitSize.value
  const max = Math.max(160, (vertical ? box.width : box.height) - 160)
  splitResizing.value = true
  const move = (ev: MouseEvent) => {
    const delta = vertical ? start - ev.clientX : start - ev.clientY
    splitSize.value = Math.min(max, Math.max(160, startSize + delta))
  }
  const up = () => {
    window.removeEventListener('mousemove', move, true)
    window.removeEventListener('mouseup', up, true)
    splitResizing.value = false
    localStorage.setItem('xb-term-split-size', String(splitSize.value))
    fitSplitTerms()
  }
  window.addEventListener('mousemove', move, true)
  window.addEventListener('mouseup', up, true)
}

async function disconnectActive() {
  await disconnectTab(activeTab.value)
}

async function reconnectActive() {
  const tab = activeTab.value
  const profile = activeProfile.value
  if (!tab || !profile) return
  connectingId.value = profile.id
  try {
    if (tab.splitSessionId) await api.ftpDisconnect(tab.splitSessionId).catch(() => {})
    await api.ftpDisconnect(tab.backendSessionId).catch(() => {})
    const res = await openShellSession(profile)
    tab.backendSessionId = res.session_id
    tab.terminalOutput = res.message ? `${res.message}\r\n` : ''
    tab.splitSessionId = null
    tab.splitMode = null
    tab.splitOutput = ''
    await nextTick()
    terminalRef.value?.fit()
    message.success(res.message ?? '已重新连接')
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function newTerminal() {
  const profile = activeProfile.value
  if (!profile?.host) {
    message.warning('请先连接服务器')
    return
  }
  connectingId.value = profile.id
  try {
    const res = await openShellSession(profile)
    const tab = sessions.addFtpTab(profile.id, res.session_id, true)
    tab.currentPath = res.cwd || (profile.kind === 'ssh' || !profile.kind ? '/' : '')
    tab.terminalOutput = res.message ? `${res.message}\r\n` : ''
    panelMode.value = 'terminal'
    sshWorkspace.value = 'server'
    await nextTick()
    terminalRef.value?.fit()
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function saveProfile(profile: FtpProfile) {
  const existed = sessions.ftpProfiles.find((p) => p.id === profile.id)
  try {
    await sessions.saveProfileFromView('ftp', profile)
    if (!existed) activeProfileId.value = profile.id
  } catch (e) {
    message.error(String(e))
  }
}

async function removeProfile(id: string) {
  if (connectedIds.value.includes(id)) await disconnect(id)
  await sessions.removeProfile('ftp', id)
}

async function listDir(
  tab: NonNullable<typeof activeTab.value>,
  path: string,
  silent = false,
) {
  try {
    const res = await api.ftpListDir(tab.backendSessionId, path.trim() ? path : '.')
    tab.files = res.entries
    tab.currentPath = res.cwd || path || tab.currentPath || '/'
    selectedFile.value = null
    checkedNames.value = []
    return true
  } catch (e) {
    if (!silent) message.error(String(e))
    return false
  }
}

async function expandRemotePath(sessionId: string, raw: string) {
  let path = raw.trim()
  if (!path) return ''
  if (path === '~' || path.startsWith('~/')) {
    try {
      const home = (await api.ftpExec(sessionId, 'printf %s "$HOME"')).trim().split(/\s+/).pop() || ''
      const abs = home.startsWith('/') ? home : `/${home}`
      path = path === '~' ? abs : `${abs}${path.slice(1)}`
    } catch {
      path = path === '~' ? '/' : path.replace(/^~/, '')
    }
  }
  if (!path.startsWith('/')) path = `/${path}`
  return normalizeRemotePath(path)
}

async function syncFilesToTerminalCwd() {
  const tab = activeTab.value
  if (!tab || activeKind.value !== 'ssh') return
  // 空路径会让后端向交互式 PTY 写入 pwd 探针，打断当前输入。
  // 只使用已有输出中的目录信息，无法判断时保留文件浏览器的当前路径。
  const guessed = parseTerminalCwd(tab.terminalOutput) || parseTerminalCwd(terminalRef.value?.getBufferText() || '')
  const fallback = tab.currentPath || '.'
  if (guessed.startsWith('/') || guessed === '~' || guessed.startsWith('~/')) {
    const path = await expandRemotePath(tab.backendSessionId, guessed)
    if (path && path !== fallback && await listDir(tab, path, true)) return
  }
  await listDir(tab, fallback)
}

function selectProfile(profileId: string) {
  activeProfileId.value = profileId
  const tab = sessions.ftpTabs.find((t) => t.profileId === profileId)
  if (tab) sessions.activeFtpTabId = tab.id
}

function enterDir(name: string) {
  const tab = activeTab.value
  if (!tab) return
  const base = tab.currentPath.endsWith('/') ? tab.currentPath : tab.currentPath + '/'
  listDir(tab, base + name)
}

function goUp() {
  const tab = activeTab.value
  if (!tab) return
  const parts = tab.currentPath.split('/').filter(Boolean)
  parts.pop()
  listDir(tab, '/' + parts.join('/'))
}

watch(
  () => activeTab.value?.currentPath,
  (path) => {
    if (!pathEditing.value) pathInput.value = path || '/'
  },
  { immediate: true },
)

async function goToPath() {
  const tab = activeTab.value
  if (!tab || transferring.value) return
  const raw = pathInput.value.trim() || '/'
  const target = await expandRemotePath(tab.backendSessionId, raw)
  pathEditing.value = false
  await listDir(tab, target || '/')
  pathInput.value = tab.currentPath || target || '/'
}

function onPathFocus() {
  pathEditing.value = true
}

function onPathBlur() {
  pathEditing.value = false
  pathInput.value = activeTab.value?.currentPath || '/'
}

function onRowClick(row: FtpFileEntry) {
  selectedFile.value = row
  if (row.is_dir) enterDir(row.name)
}

function rowClassName(row: FtpFileEntry) {
  return selectedFile.value?.name === row.name ? 'file-row-selected' : ''
}

async function refreshDir() {
  const tab = activeTab.value
  if (!tab) return
  await listDir(tab, tab.currentPath)
}

watch(sshWorkspace, (v) => localStorage.setItem('xb-ssh-ws', v))

async function loadSiteScan() {
  const sid = activeSessionId.value
  if (!sid) {
    siteScan.value = { sites: [], certs: [], nginx: false, bt: false }
    return
  }
  siteLoading.value = true
  try {
    const out = await api.ftpExec(sid, discoverSitesCommand())
    siteScan.value = parseSiteScan(out)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    message.error(msg.replace(/^Error:\s*/, ''))
  } finally {
    siteLoading.value = false
  }
}

watch(
  [sshWorkspace, activeSessionId],
  ([ws, sid]) => {
    if ((ws === 'sites' || ws === 'ssl') && sid) void loadSiteScan()
  },
  { immediate: true },
)

async function openDeployPath(path: string) {
  sshWorkspace.value = 'server'
  panelMode.value = 'files'
  const tab = activeTab.value
  if (!tab) return
  const target = await expandRemotePath(tab.backendSessionId, path)
  pathInput.value = target
  await listDir(tab, target || '/')
}

function stopDeployPoll() {
  if (deployPoll != null) {
    window.clearTimeout(deployPoll)
    deployPoll = null
  }
}

function stopAcmePoll() {
  if (acmePoll != null) {
    window.clearTimeout(acmePoll)
    acmePoll = null
  }
}

async function runDeploy(project: DeployProject) {
  const sid = activeSessionId.value
  if (!sid) return
  stopDeployPoll()
  deployingId.value = project.id
  deployLogName.value = project.name
  deployLogText.value = '任务已提交，正在执行…'
  deployLogOpen.value = true
  deployStore.update(project.id, { lastStatus: 'running', lastAt: Date.now(), lastLog: '' })
  pollDeploy(project.id)
  try {
    const out = await api.ftpExec(sid, startDeployCommand(project))
    const pid = out.trim().split(/\s+/).pop() || ''
    deployStore.update(project.id, { lastPid: pid })
  } catch (e) {
    const err = String(e)
    if (!/超时/.test(err)) {
      deployingId.value = ''
      stopDeployPoll()
      deployStore.update(project.id, { lastStatus: 'fail', lastLog: err })
      deployLogText.value = err
      message.error(err)
    }
  }
}

function pollDeploy(id: string) {
  stopDeployPoll()
  const tick = async () => {
    const sid = activeSessionId.value
    if (!sid) return
    try {
      const parsed = parseDeployStatus(await api.ftpExec(sid, deployStatusCommand(id)))
      const status = parsed.status === 'idle' && deployingId.value === id ? 'running' : parsed.status
      deployStore.update(id, { lastStatus: status, lastLog: parsed.log })
      deployLogText.value = parsed.log || deployLogText.value
      if (status === 'success' || status === 'fail') {
        deployingId.value = deployingId.value === id ? '' : deployingId.value
        stopDeployPoll()
        if (status === 'success') {
          message.success('部署完成')
          const project = deployStore.projects.find((p) => p.id === id)
          if (project) {
            try {
              const probe = parseProbe(await api.ftpExec(sid, probeProjectCommand(project)))
              deployStore.update(id, {
                lastPid: probe.pid || project.lastPid,
                lastRuntime: probe.node || probe.php || project.lastRuntime,
              })
            } catch {
              /* ignore probe */
            }
          }
          void loadSiteScan()
        } else {
          message.error('部署失败，查看日志')
        }
        return
      }
    } catch {
      /* keep polling */
    }
    if (ftpViewAlive) deployPoll = window.setTimeout(tick, 1600)
  }
  void tick()
}

function openDeployLogs(project: DeployProject) {
  deployLogName.value = project.name
  deployLogText.value = project.lastLog || '暂无日志'
  deployLogOpen.value = true
  if (project.lastStatus === 'running' || deployingId.value === project.id) pollDeploy(project.id)
}

async function runSiteExec(command: string) {
  const sid = activeSessionId.value
  if (!sid) return
  try {
    const out = await api.ftpExec(sid, command)
    const line = out.trim().split('\n').filter(Boolean).pop() || '完成'
    message.success(line.slice(0, 80))
    await loadSiteScan()
  } catch (e) {
    message.error(String(e))
  }
}

async function runAcmeJob(command: string, title: string) {
  const sid = activeSessionId.value
  if (!sid) return
  stopAcmePoll()
  acmeBusy.value = true
  deployLogName.value = title
  deployLogText.value = '任务已提交，正在执行…'
  deployLogOpen.value = true
  pollAcme()
  try {
    await api.ftpExec(sid, command)
  } catch (e) {
    const err = String(e)
    if (!/超时/.test(err)) {
      acmeBusy.value = false
      stopAcmePoll()
      deployLogText.value = err
      message.error(err)
    }
  }
}

function pollAcme() {
  stopAcmePoll()
  const tick = async () => {
    const sid = activeSessionId.value
    if (!sid) return
    try {
      const parsed = parseAcmeStatus(await api.ftpExec(sid, acmeStatusCommand()))
      const status = parsed.status === 'idle' && acmeBusy.value ? 'running' : parsed.status
      deployLogText.value = parsed.log || deployLogText.value
      if (status === 'success' || status === 'fail') {
        acmeBusy.value = false
        stopAcmePoll()
        if (status === 'success') {
          message.success('证书任务完成')
          void loadSiteScan()
        } else message.error('证书任务失败，查看日志')
        return
      }
    } catch {
      /* keep polling */
    }
    if (ftpViewAlive) acmePoll = window.setTimeout(tick, 1800)
  }
  void tick()
}

function issueCert(payload: Parameters<typeof startIssueCert>[0]) {
  void runAcmeJob(startIssueCert(payload), `申请证书 ${payload.domains[0] || ''}`)
}

function renewCert(domain: string, force: boolean) {
  void runAcmeJob(startRenewCert(domain, force), `${force ? '强制续期' : '续期'} ${domain}`)
}

function deployCert(domain: string) {
  void runAcmeJob(startDeployCert(domain), `部署证书 ${domain}`)
}

async function openSiteSettings(site: RemoteSite) {
  if (site.kind === 'java') {
    await openJavaSettings(site)
    return
  }
  const sid = activeSessionId.value
  if (!sid) return
  siteSetting.value = site
  showSiteSettings.value = true
  siteSettingsLoading.value = true
  siteConfText.value = ''
  siteRewriteText.value = ''
  try {
    const parsed = parseSiteFiles(await api.ftpExec(sid, readSiteFilesCommand(site)))
    siteConfPath.value = parsed.confPath
    siteRewritePath.value = parsed.rewritePath
    siteConfText.value = parsed.conf
    siteRewriteText.value = parsed.rewrite
    if (!parsed.conf.trim()) message.warning('没有读到 Nginx 配置，保存会尝试写入默认路径')
  } catch (e) {
    message.error(String(e))
  } finally {
    siteSettingsLoading.value = false
  }
}

async function saveSiteSettings(conf: string, rewrite: string) {
  const sid = activeSessionId.value
  const site = siteSetting.value
  if (!sid || !site) return
  siteSettingsSaving.value = true
  try {
    const confPath = siteConfPath.value || `/www/server/panel/vhost/nginx/${site.name}.conf`
    const rewritePath = siteRewritePath.value || `/www/server/panel/vhost/rewrite/${site.name}.conf`
    const out = await api.ftpExec(sid, writeSiteFilesCommand(confPath, conf, rewritePath, rewrite))
    if (/FAIL/.test(out)) {
      message.error(out.slice(0, 400) || 'Nginx 配置校验失败')
      return
    }
    message.success('已保存并重载 Nginx')
    showSiteSettings.value = false
    void loadSiteScan()
  } catch (e) {
    message.error(String(e))
  } finally {
    siteSettingsSaving.value = false
  }
}

async function openJavaSettings(site: RemoteSite, quiet = false, logHint = '') {
  const sid = activeSessionId.value
  if (!sid) return
  javaSetting.value = site
  showJavaSettings.value = true
  if (!quiet) {
    javaSettingsLoading.value = true
    javaMeta.value = null
  }
  try {
    const hint = logHint || (quiet ? javaMeta.value?.logDir || '' : '')
    javaMeta.value = parseJavaMeta(await api.ftpExec(sid, readJavaMetaCommand(site, hint)), site)
  } catch (e) {
    message.error(String(e))
    if (!quiet) javaMeta.value = parseJavaMeta('', site)
  } finally {
    javaSettingsLoading.value = false
  }
}

function refreshJavaLogs(logHint?: string) {
  if (javaSetting.value) void openJavaSettings(javaSetting.value, true, logHint)
}

async function saveJavaSettings(form: JavaForm) {
  const sid = activeSessionId.value
  if (!sid) return
  javaSettingsSaving.value = true
  try {
    const out = await api.ftpExec(sid, saveJavaCommand(form))
    if (/\bFAIL\b/.test(out)) {
      message.error(out.slice(0, 400) || '保存失败')
      return
    }
    message.success('已保存并重启 Java 项目')
    showJavaSettings.value = false
    void loadSiteScan()
  } catch (e) {
    message.error(String(e))
  } finally {
    javaSettingsSaving.value = false
  }
}

async function controlJava(action: 'start' | 'stop' | 'restart') {
  const sid = activeSessionId.value
  const site = javaSetting.value
  if (!sid || !site) return
  try {
    const out = await api.ftpExec(
      sid,
      javaControlCommand(site, action, javaMeta.value?.startCmd, javaMeta.value?.runUser),
      30,
    )
    const fail = out.match(/XB_JAVA_FAIL:(.*)/)?.[1]?.trim()
    if (fail) {
      message.error(`启动失败：${fail.slice(0, 220)}`)
    } else if (action !== 'stop' && !out.includes('XB_JAVA_OK:')) {
      message.warning(`启动未确认成功：${out.trim().slice(0, 200) || '服务器无返回，请检查日志'}`)
    } else {
      message.success(action === 'stop' ? '已停止' : action === 'start' ? '已启动' : '已重启')
    }
    await openJavaSettings(site, true)
    void loadSiteScan()
  } catch (e) {
    message.error(String(e))
  }
}

function issueFromSite(domain: string, webroot: string) {
  showSiteSettings.value = false
  showJavaSettings.value = false
  issueCert({
    domains: [domain],
    mode: 'nginx',
    webroot,
    email: '',
    force: false,
    ecc: true,
    deploy: true,
  })
}

function openAcmeLogs() {
  deployLogName.value = 'acme.sh 日志'
  deployLogOpen.value = true
  if (acmeBusy.value) pollAcme()
}

async function inspectRemote(command: string, title: string) {
  const sid = activeSessionId.value
  if (!sid) return
  deployLogName.value = title
  deployLogText.value = '执行中…'
  deployLogOpen.value = true
  try {
    deployLogText.value = await api.ftpExec(sid, command)
  } catch (e) {
    deployLogText.value = String(e)
  }
}

async function createSite(payload: Parameters<typeof addSiteCommand>[0] & { profileId: string; gitUrl?: string; branch?: string; buildCmd?: string; startCmd?: string; autoDeploy?: boolean; domain?: string }) {
  const sid = activeSessionId.value
  if (!sid) return
  try {
    const cmd =
      payload.kind === 'java'
        ? addJavaCommand(payload)
        : payload.kind === 'node' || payload.kind === 'go' || payload.kind === 'python' || payload.kind === 'net'
          ? addAppCommand(payload)
          : addSiteCommand(payload)
    await api.ftpExec(sid, cmd)
    message.success('已添加')
    const item = deployStore.add({
      profileId: payload.profileId,
      name: payload.name,
      kind: payload.kind,
      path: payload.path,
      domain: payload.domain || payload.name,
      gitUrl: payload.gitUrl,
      branch: payload.branch,
      buildCmd: payload.buildCmd,
      startCmd: payload.startCmd,
      remark: payload.remark,
      port: payload.port,
      proxyTarget: payload.proxyTarget,
      autoDeploy: payload.autoDeploy,
    })
    await loadSiteScan()
    if (payload.autoDeploy && payload.gitUrl) runDeploy(item)
  } catch (e) {
    message.error(String(e))
  }
}

async function removeSiteRow(row: { name: string; site?: RemoteSite; project?: DeployProject }) {
  dialog.warning({
    title: '删除站点',
    content: `确定删除「${row.name}」？配置文件会从 Nginx 移除。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const sid = activeSessionId.value
      try {
        if (sid && row.site) await api.ftpExec(sid, removeSiteCommand(row.site))
        if (row.project) deployStore.remove(row.project.id)
        message.success('已删除')
        await loadSiteScan()
      } catch (e) {
        message.error(String(e))
      }
    },
  })
}

async function toggleSite(site: RemoteSite) {
  const sid = activeSessionId.value
  if (!sid) return
  try {
    if (site.kind === 'java') {
      const action = site.status === 'running' ? 'stop' : 'start'
      const out = await api.ftpExec(sid, javaControlCommand(site, action), 30)
      const fail = out.match(/XB_JAVA_FAIL:(.*)/)?.[1]?.trim()
      if (fail) {
        message.error(`启动失败：${fail.slice(0, 220)}`)
      } else if (action !== 'stop' && !out.includes('XB_JAVA_OK:')) {
        message.warning(`启动未确认成功：${out.trim().slice(0, 200) || '服务器无返回'}`)
      } else {
        message.success(action === 'stop' ? `已停止 ${site.name}` : `已启动 ${site.name}`)
      }
      await loadSiteScan()
      return
    }
    await api.ftpExec(sid, toggleSiteCommand(site))
    await loadSiteScan()
  } catch (e) {
    message.error(String(e))
  }
}

const uploadPickOptions: DropdownOption[] = [
  { label: '上传文件', key: 'files' },
  { label: '上传文件夹', key: 'folders' },
]

const uploadTitle = computed(
  () => `上传文件到 【${uploadTarget.value || '/'}】 --支持断点续传`,
)

const uploadQueueColumns: DataTableColumns<UploadQueueItem> = [
  {
    title: '名称',
    key: 'name',
    ellipsis: { tooltip: true },
    render: (row) => (row.is_dir ? `${row.name}/` : row.name),
  },
  {
    title: '大小',
    key: 'size',
    width: 110,
    render: (row) => formatSize(row.size),
  },
  {
    title: '状态',
    key: 'status',
    width: 88,
    render: (row) =>
      row.status === 'wait'
        ? '等待'
        : row.status === 'uploading'
          ? '上传中'
          : row.status === 'done'
            ? '完成'
            : row.error || '失败',
  },
  {
    title: '',
    key: 'remove',
    width: 56,
    render: (row) =>
      h(
        NButton,
        {
          size: 'tiny',
          quaternary: true,
          disabled: transferring.value || row.status === 'uploading',
          onClick: () => removeUploadItem(row.id),
        },
        { default: () => '移除' },
      ),
  },
]

function openUploadModal(remoteDir?: string) {
  const tab = activeTab.value
  if (!tab) return
  const dir =
    typeof remoteDir === 'string' && remoteDir.trim() ? remoteDir : tab.currentPath || '/'
  uploadTarget.value = dir
  if (!showUpload.value) uploadQueue.value = []
  showUpload.value = true
}

function enqueueLocalItems(items: LocalUploadItem[]) {
  const existed = new Set(uploadQueue.value.map((item) => item.path))
  const next = items
    .filter((item) => item.path && !existed.has(item.path))
    .map((item) => ({
      ...item,
      id: `${item.path}::${Math.random().toString(36).slice(2, 8)}`,
      status: 'wait' as const,
    }))
  if (next.length) uploadQueue.value = [...uploadQueue.value, ...next]
}

async function addLocalPaths(paths: string[]) {
  if (!paths.length) return
  try {
    const items = await api.ftpInspectLocal(paths)
    enqueueLocalItems(items)
  } catch (e) {
    message.error(String(e))
  }
}

async function pickLocal(folders: boolean) {
  try {
    const items = await api.ftpPickLocal(folders)
    if (!items.length) return
    openUploadModal()
    enqueueLocalItems(items)
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  }
}

function onUploadPickSelect(key: string) {
  void pickLocal(key === 'folders')
}

function clearUploadQueue() {
  if (transferring.value) return
  uploadQueue.value = []
}

function removeUploadItem(id: string) {
  if (transferring.value) return
  uploadQueue.value = uploadQueue.value.filter((item) => item.id !== id)
}

async function runUpload(dir: string, localPaths?: string[]) {
  const tab = activeTab.value
  if (!tab || transferring.value) return false
  transferring.value = true
  transfer.value = {
    session_id: tab.backendSessionId,
    kind: 'upload',
    name: '',
    transferred: 0,
    total: 0,
    index: 1,
    count: 1,
  }
  try {
    const names = await api.ftpUpload(tab.backendSessionId, dir, localPaths)
    if (names.length) message.success(`已上传 ${names.length} 个文件`)
    else message.success('上传完成')
    await listDir(tab, tab.currentPath)
    return true
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
    return false
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

async function startQueuedUpload() {
  const tab = activeTab.value
  const pending = uploadQueue.value.filter((item) => item.status === 'wait' || item.status === 'error')
  if (!tab || !pending.length || transferring.value) return
  pending.forEach((item) => {
    item.status = 'uploading'
    item.error = undefined
  })
  const ok = await runUpload(
    uploadTarget.value || tab.currentPath || '/',
    pending.map((item) => item.path),
  )
  pending.forEach((item) => {
    item.status = ok ? 'done' : 'error'
    if (!ok) item.error = '上传失败'
  })
}

async function uploadFiles(remoteDir?: string) {
  openUploadModal(remoteDir)
}

function isOverFilePanel(x: number, y: number, scale = 1) {
  const el = filePanelRef.value
  if (!el) return panelMode.value === 'files'
  const rect = el.getBoundingClientRect()
  const lx = x / (scale || 1)
  const ly = y / (scale || 1)
  return lx >= rect.left && lx <= rect.right && ly >= rect.top && ly <= rect.bottom
}

async function uploadDropped(paths: string[]) {
  const tab = activeTab.value
  if (!tab || !paths.length) return
  if (!showUpload.value) openUploadModal(tab.currentPath)
  await addLocalPaths(paths)
}

async function downloadFile(row?: FtpFileEntry) {
  const tab = activeTab.value
  const target = row ?? selectedFile.value
  if (!tab || !target || transferring.value) return
  if (target.is_dir) {
    await downloadDir(target)
    return
  }
  transferring.value = true
  transfer.value = {
    session_id: tab.backendSessionId,
    kind: 'download',
    name: target.name,
    transferred: 0,
    total: target.size || 0,
    index: 1,
    count: 1,
  }
  try {
    const saved = await api.ftpDownload(
      tab.backendSessionId,
      joinRemote(tab.currentPath, target.name),
      target.name,
    )
    message.success(`已保存到 ${saved}`)
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

async function downloadDir(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab || transferring.value) return
  transferring.value = true
  transfer.value = {
    session_id: tab.backendSessionId,
    kind: 'download',
    name: row.name,
    transferred: 0,
    total: 0,
    index: 1,
    count: 1,
  }
  try {
    const saved = await api.ftpDownloadDir(
      tab.backendSessionId,
      joinRemote(tab.currentPath, row.name),
      row.name,
    )
    message.success(`已保存到 ${saved}`)
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

function openMkdir(base = '') {
  mkdirBase.value = base
  mkdirName.value = ''
  showMkdir.value = true
}

async function createFolder() {
  const tab = activeTab.value
  const name = mkdirName.value.trim()
  if (!tab) return
  if (!name) {
    message.warning('\u8BF7\u8F93\u5165\u6587\u4EF6\u5939\u540D\u79F0')
    return
  }
  if (/[\\/]/.test(name) || name === '.' || name === '..') {
    message.warning('\u6587\u4EF6\u5939\u540D\u79F0\u65E0\u6548')
    return
  }
  mkdirBusy.value = true
  try {
    const parent = mkdirBase.value ? joinRemote(tab.currentPath, mkdirBase.value) : tab.currentPath
    await api.ftpMkdir(tab.backendSessionId, joinRemote(parent, name))
    showMkdir.value = false
    message.success('\u5DF2\u521B\u5EFA\u6587\u4EF6\u5939')
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    mkdirBusy.value = false
  }
}

function fileRowProps(row: FtpFileEntry) {
  return {
    style: 'cursor:pointer',
    onClick: () => onRowClick(row),
    onDblclick: (e: MouseEvent) => {
      e.stopPropagation()
      if (row.is_dir) enterDir(row.name)
      else void openLocal(row)
    },
    onContextmenu: (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      openFileMenu(e, row)
    },
  }
}

function closeFileMenu() {
  ctxMenu.value.show = false
}

function openFileMenu(e: MouseEvent, row: FtpFileEntry | null) {
  selectedFile.value = row
  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 220))
  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 420))
  hoverMenuKey.value = ''
  ctxMenu.value = { show: true, x, y, row }
}

function onBlankMenu(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  if (target?.closest('.n-data-table-tr')) return
  openFileMenu(e, null)
}

function asMenuNode(fn: unknown) {
  if (typeof fn !== 'function') return null
  return { render: () => (fn as () => VNode)() }
}

function favKey() {
  return `xb-ftp-favs-${activeProfileId.value || 'x'}`
}

function loadFavs(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(favKey()) || '[]')
    return Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : []
  } catch {
    return []
  }
}

function saveFavs(paths: string[]) {
  localStorage.setItem(favKey(), JSON.stringify(paths.slice(0, 20)))
}

function isArchiveName(name: string) {
  return /\.(zip|tar|tgz|gz|bz2|xz|7z|rar)$/i.test(name)
}

function isTextName(name: string) {
  return /\.(txt|md|json|xml|yml|yaml|toml|ini|conf|cnf|env|log|sh|bash|zsh|py|js|ts|jsx|tsx|vue|css|html|htm|sql|java|go|rs|php|rb|c|h|cpp|cs|properties|service|cfg)$/i.test(
    name,
  )
}

function shQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

const fileMenuOptions = computed<DropdownOption[]>(() => {
  const row = ctxMenu.value.row
  const busy = transferring.value
  const favs = loadFavs()
  const favChildren: DropdownOption[] = favs.length
    ? favs.map((path) => ({ label: path, key: `fav:${path}` }))
    : [{ label: '暂无收藏', key: 'fav-empty', disabled: true }]
  const commonTail: DropdownOption[] = [
    { type: 'divider', key: 'd-more' },
    { label: '复制路径', key: row ? 'copy-path' : 'copy-cwd', icon: menuIcon('copy') },
    { label: '新建文件夹', key: 'mkdir', icon: menuIcon('folder-plus'), disabled: busy },
    { label: '新建文件', key: 'new-file', icon: menuIcon('file-plus'), disabled: busy },
    { label: '修改权限', key: 'chmod', icon: menuIcon('wrench'), disabled: busy || !row },
  ]
  if (!row) {
    return [
      { label: '刷新', key: 'refresh', icon: menuIcon('refresh-cw'), disabled: busy },
      { label: '收藏当前路径', key: 'fav-add', icon: menuIcon('star') },
      { label: '收藏夹', key: 'favs', icon: menuIcon('pin'), children: favChildren },
      { type: 'divider', key: 'd-blank-1' },
      { label: '选择文件上传', key: 'upload-files', icon: menuIcon('upload'), disabled: busy },
      { label: '选择文件夹上传', key: 'upload-folders', icon: menuIcon('folder-plus'), disabled: busy },
      ...commonTail,
    ]
  }
  const archive = isArchiveName(row.name)
  return [
    row.is_dir
      ? { label: '打开', key: 'open', icon: menuIcon('folder-open') }
      : { label: '本地打开', key: 'open-local', icon: menuIcon('folder-open'), disabled: busy },
    ...(row.is_dir
      ? []
      : [{ label: '在线编辑', key: 'edit', icon: menuIcon('file-pen'), disabled: busy || !isTextName(row.name) }]),
    { label: '刷新', key: 'refresh', icon: menuIcon('refresh-cw'), disabled: busy },
    { type: 'divider', key: 'd-1' },
    { label: '收藏当前路径', key: 'fav-add', icon: menuIcon('star') },
    { label: '下载至', key: 'download', icon: menuIcon('download'), disabled: busy },
    { label: '选择文件上传', key: 'upload-files', icon: menuIcon('upload'), disabled: busy },
    { label: '选择文件夹上传', key: 'upload-folders', icon: menuIcon('folder-plus'), disabled: busy },
    {
      label: 'SCP传输',
      key: 'scp',
      icon: menuIcon('upload'),
      children: [
        { label: '复制 SCP 命令', key: 'scp-copy' },
        { label: '下载到本机', key: 'download' },
      ],
    },
    { label: '压缩', key: 'compress', icon: menuIcon('archive'), disabled: busy },
    { label: '解压缩', key: 'extract', icon: menuIcon('archive'), disabled: busy || !archive },
    { type: 'divider', key: 'd-2' },
    { label: '重命名', key: 'rename', icon: menuIcon('settings-2'), disabled: busy },
    { label: '删除', key: 'remove', icon: menuIcon('trash-2', '#d03050'), disabled: busy },
    ...commonTail,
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

function openRename(row: FtpFileEntry) {
  renameTarget.value = row
  renameName.value = row.name
  showRename.value = true
}

function openChmod(row: FtpFileEntry) {
  chmodTarget.value = row
  chmodValue.value = row.is_dir ? '755' : '644'
  showChmod.value = true
}

function confirmRemove(row: FtpFileEntry) {
  dialog.warning({
    title: row.is_dir ? '删除文件夹' : '删除文件',
    content: row.is_dir
      ? `确定删除文件夹「${row.name}」及其全部内容？此操作不可恢复。`
      : `确定删除文件「${row.name}」？此操作不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => removeEntries([row]),
  })
}

function confirmBatchRemove() {
  const rows = checkedRows.value
  if (!rows.length) {
    message.warning('请先勾选要删除的文件')
    return
  }
  dialog.warning({
    title: '批量删除',
    content: `确定删除选中的 ${rows.length} 项？此操作不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => removeEntries(rows),
  })
}

async function removeEntries(rows: FtpFileEntry[]) {
  const tab = activeTab.value
  if (!tab || !rows.length) return
  let ok = 0
  let failed = ''
  for (const row of rows) {
    try {
      await api.ftpRemove(tab.backendSessionId, joinRemote(tab.currentPath, row.name), row.is_dir)
      ok += 1
      if (selectedFile.value?.name === row.name) selectedFile.value = null
    } catch (e) {
      failed = String(e)
      break
    }
  }
  if (ok) message.success(`已删除 ${ok} 项`)
  if (failed) message.error(failed)
  await listDir(tab, tab.currentPath)
}

function onCheckedKeys(keys: Array<string | number>) {
  checkedNames.value = keys.map(String)
}

async function submitRename() {
  const tab = activeTab.value
  const row = renameTarget.value
  const name = renameName.value.trim()
  if (!tab || !row) return
  if (!name) {
    message.warning('请输入新名称')
    return
  }
  if (/[\\/]/.test(name) || name === '.' || name === '..') {
    message.warning('名称无效')
    return
  }
  if (name === row.name) {
    showRename.value = false
    return
  }
  renameBusy.value = true
  try {
    await api.ftpRename(
      tab.backendSessionId,
      joinRemote(tab.currentPath, row.name),
      joinRemote(tab.currentPath, name),
    )
    showRename.value = false
    message.success('已重命名')
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    renameBusy.value = false
  }
}

async function submitChmod() {
  const tab = activeTab.value
  const row = chmodTarget.value
  if (!tab || !row) return
  const mode = Number.parseInt(chmodValue.value.trim(), 8)
  if (!Number.isFinite(mode) || mode < 0 || mode > 0o777) {
    message.warning('请输入有效八进制权限，如 644 或 755')
    return
  }
  chmodBusy.value = true
  try {
    await api.ftpChmod(tab.backendSessionId, joinRemote(tab.currentPath, row.name), mode)
    showChmod.value = false
    message.success('已修改权限')
  } catch (e) {
    message.error(String(e))
  } finally {
    chmodBusy.value = false
  }
}

async function openLocal(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab || row.is_dir) return
  if ((row.size || 0) > 80 * 1024 * 1024) {
    message.warning('文件较大，请用「下载至」保存后再打开')
    return
  }
  transferring.value = true
  try {
    const saved = await api.ftpDownload(
      tab.backendSessionId,
      joinRemote(tab.currentPath, row.name),
      row.name,
      'temp',
    )
    const { open } = await import('@tauri-apps/plugin-shell')
    await open(saved)
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

async function openOnlineEdit(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab || row.is_dir) return
  if ((row.size || 0) > 2 * 1024 * 1024) {
    message.warning('文件超过 2MB，请本地打开后再编辑')
    return
  }
  transferring.value = true
  try {
    const saved = await api.ftpDownload(
      tab.backendSessionId,
      joinRemote(tab.currentPath, row.name),
      row.name,
      'temp',
    )
    editContent.value = await api.readTextFile(saved)
    editLocalPath.value = saved
    editRemoteDir.value = tab.currentPath
    editName.value = row.name
    showEdit.value = true
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

async function saveOnlineEdit() {
  const tab = activeTab.value
  if (!tab || !editLocalPath.value) return
  editBusy.value = true
  try {
    await api.writeTextFile({ path: editLocalPath.value, content: editContent.value })
    await api.ftpUpload(tab.backendSessionId, editRemoteDir.value || tab.currentPath, [editLocalPath.value])
    showEdit.value = false
    message.success('已保存到服务器')
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    editBusy.value = false
  }
}

function addFavorite() {
  const path = activeTab.value?.currentPath || pathInput.value || '/'
  const next = [path, ...loadFavs().filter((item) => item !== path)]
  saveFavs(next)
  message.success('已收藏当前路径')
}

async function openFavorite(path: string) {
  pathInput.value = path
  await goToPath()
}

function copyScp(row: FtpFileEntry) {
  const profile = activeProfile.value
  const tab = activeTab.value
  if (!profile || !tab) return
  const remote = joinRemote(tab.currentPath, row.name)
  const port = profile.port || 22
  const user = profile.username || 'root'
  const cmd =
    (profile.kind || 'ssh') === 'ssh'
      ? `scp -P ${port} ${user}@${profile.host}:${remote} .`
      : remote
  void copyText(cmd, '已复制 SCP 命令')
}

async function compressEntry(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab) return
  const archive = row.name.replace(/\/+$/, '') + '.tar.gz'
  const cmd = `tar -C ${shQuote(tab.currentPath || '/')} -czf ${shQuote(archive)} ${shQuote(row.name)}`
  transferring.value = true
  try {
    await api.ftpExec(tab.backendSessionId, cmd)
    message.success(`已压缩为 ${archive}`)
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    transferring.value = false
  }
}

async function extractEntry(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab) return
  const file = shQuote(joinRemote(tab.currentPath, row.name))
  const dir = shQuote(tab.currentPath || '/')
  const name = row.name.toLowerCase()
  const cmd = name.endsWith('.zip')
    ? `unzip -o ${file} -d ${dir}`
    : name.endsWith('.tar.gz') || name.endsWith('.tgz')
      ? `tar -xzf ${file} -C ${dir}`
      : name.endsWith('.tar')
        ? `tar -xf ${file} -C ${dir}`
        : name.endsWith('.gz')
          ? `gzip -dk ${file}`
          : `tar -xf ${file} -C ${dir}`
  transferring.value = true
  try {
    await api.ftpExec(tab.backendSessionId, cmd)
    message.success('解压完成')
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    transferring.value = false
  }
}

function openNewFile() {
  newFileName.value = ''
  showNewFile.value = true
}

async function createFile() {
  const tab = activeTab.value
  const name = newFileName.value.trim()
  if (!tab) return
  if (!name) {
    message.warning('请输入文件名')
    return
  }
  if (/[\\/]/.test(name) || name === '.' || name === '..') {
    message.warning('文件名无效')
    return
  }
  newFileBusy.value = true
  try {
    await api.ftpExec(tab.backendSessionId, `touch -- ${shQuote(joinRemote(tab.currentPath, name))}`)
    showNewFile.value = false
    message.success('已新建文件')
    await listDir(tab, tab.currentPath)
  } catch (e) {
    message.error(String(e))
  } finally {
    newFileBusy.value = false
  }
}

async function downloadTo(row: FtpFileEntry) {
  const tab = activeTab.value
  if (!tab) return
  if (row.is_dir) {
    await downloadDir(row)
    return
  }
  const folder = await api.pickFolder('选择保存文件夹')
  if (!folder) return
  const sep = folder.includes('\\') ? '\\' : '/'
  const localPath = `${folder.replace(/[\\/]+$/, '')}${sep}${row.name}`
  transferring.value = true
  try {
    const saved = await api.ftpDownload(
      tab.backendSessionId,
      joinRemote(tab.currentPath, row.name),
      row.name,
      localPath,
    )
    message.success(`已保存到 ${saved}`)
  } catch (e) {
    if (!isCancel(e)) message.error(String(e))
  } finally {
    transferring.value = false
    transfer.value = null
  }
}

function onFileMenuSelect(key: string) {
  const tab = activeTab.value
  const row = ctxMenu.value.row
  closeFileMenu()
  if (!tab) return
  if (key.startsWith('fav:') && key !== 'fav-empty') {
    void openFavorite(key.slice(4))
    return
  }
  if (key === 'refresh') void refreshDir()
  else if (key === 'mkdir') openMkdir()
  else if (key === 'new-file') openNewFile()
  else if (key === 'upload' || key === 'upload-files') void pickLocal(false)
  else if (key === 'upload-folders') void pickLocal(true)
  else if (key === 'copy-cwd') void copyText(tab.currentPath || '/', '已复制路径')
  else if (key === 'fav-add') addFavorite()
  else if (!row) return
  else if (key === 'open') enterDir(row.name)
  else if (key === 'open-local') void openLocal(row)
  else if (key === 'edit') void openOnlineEdit(row)
  else if (key === 'download') void downloadTo(row)
  else if (key === 'scp-copy') copyScp(row)
  else if (key === 'compress') void compressEntry(row)
  else if (key === 'extract') void extractEntry(row)
  else if (key === 'mkdir-here') openMkdir(row.name)
  else if (key === 'upload-here') void uploadFiles(joinRemote(tab.currentPath, row.name))
  else if (key === 'copy-path') void copyText(joinRemote(tab.currentPath, row.name), '已复制路径')
  else if (key === 'copy-name') void copyText(row.name, '已复制名称')
  else if (key === 'rename') openRename(row)
  else if (key === 'chmod') openChmod(row)
  else if (key === 'remove') confirmRemove(row)
}

function pickFileMenu(opt: DropdownOption) {
  if (opt.disabled || opt.type === 'divider' || opt.children) return
  onFileMenuSelect(String(opt.key))
}

function tabTitle(tab: { id: string; profileId: string }) {
  const name = sessions.getProfile('ftp', tab.profileId)?.name ?? '\u672A\u547D\u540D'
  const same = sessions.ftpTabs.filter((item) => item.profileId === tab.profileId)
  if (same.length < 2) return name
  return `${name} (${same.findIndex((item) => item.id === tab.id) + 1})`
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function stripAnsi(text: string) {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '')
}

function isDangerousSsh(cmd: string) {
  return /\b(rm\s+-rf\s+\/|mkfs|reboot|shutdown|halt|poweroff|init\s+[06]|dd\s+if=|chmod\s+-R\s+777\s+\/|:()\{|fork\s*bomb)\b/i.test(
    cmd,
  )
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

async function executeSshForAi(command: string) {
  const sid = activeSessionId.value
  if (!sid) throw new Error('还没有连上这台主机')
  if (isDangerousSsh(command)) throw new Error('危险命令不会自动执行')
  try {
    return await runOnSshPty(sid, command)
  } catch (e) {
    try {
      return await api.ftpExec(sid, command)
    } catch {
      throw e
    }
  }
}

async function runAiCommand(sql: string) {
  try {
    const out = await executeSshForAi(sql)
    message.success(out.slice(0, 80) || '已在主机上执行', { duration: 1500 })
  } catch (e) {
    message.error(String(e))
  }
}

async function applyAiCommand(sql: string) {
  try {
    await navigator.clipboard.writeText(sql)
    message.success('已复制命令')
  } catch {
    message.error('复制失败')
  }
}

const sshPublicHost = computed(() => (activeProfile.value?.host || '').trim())

const aiChips = computed<AiChipItem[]>(() => {
  const profile = activeProfile.value
  if (!profile) return [{ key: 'connection', label: '未连接', icon: 'desktop' }]
  const host = `${profile.host}:${profile.port}`
  return [
    { key: 'connection', label: profile.name, title: host, icon: 'desktop' },
    {
      key: 'host',
      label: `${profile.username || 'root'}@${host}`,
      title: 'SSH',
      icon: 'terminal',
    },
  ]
})

const aiContext = computed(() => {
  const profile = activeProfile.value
  const tab = activeTab.value
  if (!profile) return '尚未连接主机。请先在左侧连接一台 SSH 服务器。'
  const host = sshPublicHost.value
  const files = (tab?.files || [])
    .slice(0, 30)
    .map((f) => `${f.is_dir ? 'dir' : 'file'} ${f.name}`)
    .join(', ')
  return [
    `已连接 SSH 主机：${profile.name}（SSH，${profile.host}:${profile.port}）`,
    `当前用户：${profile.username || 'root'}`,
    tab ? `当前路径：${tab.currentPath || '/'}` : '',
    files ? `当前目录条目：${files}` : '',
    host ? `这台主机的公网 IP / 访问地址就是 ${host}，写链接必须用 http://${host}:端口。` : '',
    tab ? '只读检查命令会在这台机器上真实执行并返回输出。不要说无法连接。' : '请先连接这台主机。',
  ]
    .filter(Boolean)
    .join('\n')
})

let ftpDisposed = false
let ftpViewAlive = true

onMounted(async () => {
  ensureCiAuto()
  if (!sessions.loaded) await sessions.init()
  if (ftpDisposed) return
  const pending = sessions.consumePendingOpen()
  activeProfileId.value = pending ?? sessions.ftpProfiles[0]?.id ?? null
  await sessions.startFtpBridge()
  if (ftpDisposed) return
  const offOut = await listenSshOutput((payload) => {
    if (activeTab.value?.backendSessionId === payload.session_id) {
      terminalRef.value?.writeRaw(payload.data)
    } else if (activeTab.value?.splitSessionId === payload.session_id) {
      splitTermRef.value?.writeRaw(payload.data)
    }
  })
  if (ftpDisposed) {
    offOut()
    return
  }
  unlistenOutput = offOut
  const offTrans = await listenSshTransfer((payload) => {
    if (payload.session_id !== activeSessionId.value) return
    transfer.value = payload
  })
  if (ftpDisposed) {
    offTrans()
    return
  }
  unlistenTransfer = offTrans
  try {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    if (ftpDisposed) return
    const win = getCurrentWebviewWindow()
    const offDrop = await win.onDragDropEvent(async (event) => {
      if (!ftpViewAlive) return
      const payload = event.payload as {
        type: string
        paths?: string[]
        position?: { x: number; y: number }
      }
      const scale = (await win.scaleFactor().catch(() => 1)) || 1
      if (payload.type === 'leave') {
        dropActive.value = false
        uploadDropActive.value = false
        return
      }
      const pos = payload.position
      const overPanel =
        panelMode.value === 'files' &&
        (!pos || isOverFilePanel(pos.x, pos.y, scale))
      if (payload.type === 'enter' || payload.type === 'over') {
        dropActive.value = overPanel && !showUpload.value
        uploadDropActive.value = showUpload.value
        return
      }
      if (payload.type === 'drop') {
        dropActive.value = false
        uploadDropActive.value = false
        if ((showUpload.value || overPanel) && payload.paths?.length) void uploadDropped(payload.paths)
      }
    })
    if (ftpDisposed) {
      offDrop()
      return
    }
    unlistenDrop = offDrop
  } catch {
    unlistenDrop = null
  }
  if (pending && !ftpDisposed) void connect(pending)
})

onActivated(() => {
  ftpViewAlive = true
  const pending = sessions.consumePendingOpen()
  if (pending) {
    activeProfileId.value = pending
    void connect(pending)
  }
})

onDeactivated(() => {
  ftpViewAlive = false
  dropActive.value = false
  uploadDropActive.value = false
})

onUnmounted(() => {
  ftpDisposed = true
  ftpViewAlive = false
  stopDeployPoll()
  stopAcmePoll()
  stopSideResize()
  stopAiResize()
  unlistenOutput?.()
  unlistenOutput = null
  unlistenTransfer?.()
  unlistenTransfer = null
  unlistenDrop?.()
  unlistenDrop = null
  dropActive.value = false
})

watch(activeKind, (kind) => {
  if (kind !== 'ssh') panelMode.value = 'terminal'
})

watch(panelMode, (mode) => {
  if (mode !== 'files') void nextTick(fitSplitTerms)
})

watch(
  () => sessions.ftpProfiles.length,
  () => {
    if (!activeProfileId.value && sessions.ftpProfiles[0]) {
      activeProfileId.value = sessions.ftpProfiles[0].id
    }
  },
)

function stopSideResize() {
  if (sideMove) window.removeEventListener('mousemove', sideMove)
  if (sideUp) window.removeEventListener('mouseup', sideUp)
  sideMove = null
  sideUp = null
  sideResizing.value = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

function startSideResize(e: MouseEvent) {
  e.preventDefault()
  const startX = e.clientX
  const startW = sideWidth.value
  sideResizing.value = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  sideMove = (ev: MouseEvent) => {
    const total = remoteWorkspaceRef.value?.clientWidth ?? 1200
    const max = Math.min(SIDE_MAX, Math.max(SIDE_MIN, total - 420))
    sideWidth.value = Math.min(max, Math.max(SIDE_MIN, startW + (ev.clientX - startX)))
  }
  sideUp = () => {
    localStorage.setItem('xb-ssh-sidebar-width', String(sideWidth.value))
    stopSideResize()
    nextTick(() => terminalRef.value?.fit())
  }
  window.addEventListener('mousemove', sideMove)
  window.addEventListener('mouseup', sideUp)
}

function stopAiResize() {
  if (aiMove) window.removeEventListener('mousemove', aiMove)
  if (aiUp) window.removeEventListener('mouseup', aiUp)
  aiMove = null
  aiUp = null
  aiResizing.value = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

// 文件页通过 v-show 隐藏终端，后台输出仍由监听器写入。仅在实例或会话变化时恢复。
watch([terminalRef, activeSessionId], async ([view, id]) => {
  await nextTick()
  if (view && view === terminalRef.value && id && id === activeSessionId.value) view.loadBuffer(activeTab.value?.terminalOutput ?? '')
}, { flush: 'post' })

watch([splitTermRef, () => activeTab.value?.splitSessionId], async ([view, id]) => {
  await nextTick()
  if (view && view === splitTermRef.value && id && id === activeTab.value?.splitSessionId) view.loadBuffer(activeTab.value?.splitOutput ?? '')
}, { flush: 'post' })

const aiDrawer = useAiDrawerStore()
aiDrawer.register('ftp', () => ({
  context: aiContext.value,
  connected: !!activeTab.value,
  requireSession: false,
  domain: 'ssh',
  defaultMode: 'agent',
  chips: aiChips.value,
  connectionName: activeProfile.value?.name || 'SSH',
  hostAddress: sshPublicHost.value,
  database: prompt.value,
  executeReadonly: executeSshForAi,
  onApplySql: applyAiCommand,
  onRunSql: runAiCommand,
}))
onUnmounted(() => aiDrawer.unregister('ftp'))
</script>

<template>
  <WorkspaceLayout>
    <div class="ssh-page">
    <div class="ws-tabs">
      <button type="button" :class="{ on: sshWorkspace === 'server' }" @click="sshWorkspace = 'server'"><NIcon size="16"><ServerOutline /></NIcon>服务器</button>
      <button type="button" :class="{ on: sshWorkspace === 'docker' }" @click="sshWorkspace = 'docker'"><NIcon size="16"><CubeOutline /></NIcon>Docker</button>
      <button type="button" :class="{ on: sshWorkspace === 'sites' }" @click="sshWorkspace = 'sites'"><NIcon size="16"><GlobeOutline /></NIcon>网站部署</button>
      <button type="button" :class="{ on: sshWorkspace === 'ssl' }" @click="sshWorkspace = 'ssl'"><NIcon size="16"><ShieldCheckmarkOutline /></NIcon>SSL 证书</button>
      <button type="button" :class="{ on: sshWorkspace === 'uptime' }" @click="sshWorkspace = 'uptime'"><NIcon size="16"><PulseOutline /></NIcon>网页监控</button>
      <button type="button" :class="{ on: sshWorkspace === 'tunnel' }" @click="sshWorkspace = 'tunnel'"><NIcon size="16"><GitNetworkOutline /></NIcon>内网穿透</button>
    </div>
    <div
      ref="remoteWorkspaceRef"
      class="remote-workspace"
      :class="{ resizing: sideResizing || aiResizing }"
    >
      <SessionSidebar
        v-if="sshWorkspace !== 'tunnel' && sshWorkspace !== 'uptime'"
        class="conn-sidebar"
        :style="{ width: `${sideWidth}px`, flexBasis: `${sideWidth}px` }"
        :title="'\u8FDE\u63A5\u5217\u8868'"
        :profiles="sessions.ftpProfiles"
        :active-profile-id="activeProfileId"
        :connected-ids="connectedIds"
        :connecting-id="connectingId"
        @select="selectProfile"
        @connect="connect"
        @disconnect="disconnect"
        @save="saveProfile"
        @remove="removeProfile"
      />

      <div
        v-if="sshWorkspace !== 'tunnel' && sshWorkspace !== 'uptime'"
        class="side-resizer"
        :class="{ active: sideResizing }"
        title="拖动调整宽度"
        @mousedown="startSideResize"
      />

      <div class="workspace-panel">
        <div v-if="sessions.ftpTabs.length && sshWorkspace !== 'tunnel' && sshWorkspace !== 'uptime'" class="panel-top">
          <NTabs
            v-model:value="sessions.activeFtpTabId!"
            type="card"
            closable
            size="small"
            class="conn-tabs"
            @close="(id: string) => {
              const tab = sessions.ftpTabs.find(t => t.id === id)
              if (tab) void disconnectTab(tab)
            }"
          >
            <NTabPane
              v-for="tab in sessions.ftpTabs"
              :key="tab.id"
              :name="tab.id"
              :tab="tabTitle(tab)"
            />
          </NTabs>
          <div v-if="activeKind === 'ssh' && sshWorkspace === 'server'" class="mode-switch">
            <NRadioGroup v-model:value="panelMode" size="small" @update:value="mode => { if (mode === 'files') void syncFilesToTerminalCwd() }" :disabled="!activeTab">
              <NRadioButton value="terminal">
                <span class="mode-lab">
                  <NIcon size="14"><TerminalOutline /></NIcon>
                  终端
                </span>
              </NRadioButton>
              <NRadioButton value="files">
                <span class="mode-lab">
                  <NIcon size="14"><FolderOutline /></NIcon>
                  文件
                </span>
              </NRadioButton>
            </NRadioGroup>
          </div>
        </div>

        <RemoteDockerPanel
          v-if="sshWorkspace === 'docker'"
          :connected="!!activeTab"
          :session-id="activeSessionId || ''"
        />
        <RemoteSitesPanel
          v-if="sshWorkspace === 'sites'"
          :profile-id="activeTab?.profileId || activeProfileId || ''"
          :sites="siteScan.sites"
          :loading="siteLoading"
          :connected="!!activeTab"
          :nginx="siteScan.nginx"
          :bt="siteScan.bt"
          :deploying-id="deployingId"
          :session-id="activeSessionId || ''"
          @refresh="loadSiteScan"
          @open-path="openDeployPath"
          @deploy="runDeploy"
          @logs="openDeployLogs"
          @exec="runSiteExec"
          @inspect="inspectRemote"
          @create="createSite"
          @remove-row="removeSiteRow"
          @toggle="toggleSite"
          @settings="openSiteSettings"
        />
        <SiteMonitorPanel v-if="sshWorkspace === 'uptime'" />
        <div v-if="sshWorkspace === 'tunnel'" class="embedded-tunnel">
          <TunnelView />
        </div>
        <RemoteSslPanel
          v-if="sshWorkspace === 'ssl'"
          :certs="siteScan.certs"
          :sites="siteScan.sites"
          :loading="siteLoading"
          :connected="!!activeTab"
          :busy="acmeBusy"
          @refresh="loadSiteScan"
          @open-path="openDeployPath"
          @issue="issueCert"
          @renew="renewCert"
          @renew-all="runAcmeJob(startRenewAll(), '全部续期')"
          @deploy="deployCert"
          @logs="openAcmeLogs"
        />
        <div
          v-if="sshWorkspace === 'server'"
          ref="contentAreaRef"
          class="content-area"
          :class="{ split: panelMode === 'ai', resizing: aiResizing }"
        >
          <template v-if="activeTab">
            <div
              v-show="panelMode !== 'files'"
              ref="termPanelRef"
              class="term-panel"
              :class="{
                'term-split-v': activeTab.splitMode === 'vertical',
                'term-split-h': activeTab.splitMode === 'horizontal',
                resizing: splitResizing,
              }"
            >
              <XtermTerminal
                v-if="paneAlive"
                ref="terminalRef"
                :session-id="activeSessionId"
                :closable="!!activeTab.splitSessionId"
                @reconnect="reconnectActive"
                @disconnect="disconnectActive"
                @new-terminal="newTerminal"
                @split-vertical="setSplitMode('vertical')"
                @split-horizontal="setSplitMode('horizontal')"
                @close="closeMainPane"
              />
              <template v-if="paneAlive && activeTab.splitSessionId">
                <div
                  class="term-split-resizer"
                  :class="{ active: splitResizing, vertical: activeTab.splitMode === 'vertical' }"
                  title="拖动调整分屏"
                  @mousedown="startSplitResize"
                />
                <XtermTerminal
                  ref="splitTermRef"
                  class="term-split-pane"
                  :style="
                    activeTab.splitMode === 'vertical'
                      ? { width: `${splitSize}px`, flexBasis: `${splitSize}px` }
                      : { height: `${splitSize}px`, flexBasis: `${splitSize}px` }
                  "
                  :session-id="activeTab.splitSessionId"
                  closable
                  @reconnect="reconnectSplit"
                  @disconnect="closeSplit()"
                  @new-terminal="newTerminal"
                  @split-vertical="setSplitMode('vertical')"
                  @split-horizontal="setSplitMode('horizontal')"
                  @close="closeSplit()"
                />
              </template>
            </div>

            <div v-if="paneAlive && panelMode === 'files'" ref="filePanelRef" class="file-panel-host">
              <FtpFileBrowser
                :files="activeTab.files"
                :columns="fileColumns"
                :checked-names="checkedNames"
                :drop-active="dropActive"
                :path="pathInput"
                :prompt="prompt"
                :transferring="transferring"
                :show-transfer="!!transfer"
                :transfer-label="transferLabel"
                :transfer-percent="transferPercent"
                :can-download="!!selectedFile && !selectedFile.is_dir"
                :row-class-name="rowClassName"
                :row-props="fileRowProps"
                @update:path="pathInput = $event"
                @up="goUp"
                @go="goToPath"
                @refresh="refreshDir"
                @mkdir="openMkdir"
                @upload="uploadFiles()"
                @download="downloadFile()"
                @batch-remove="confirmBatchRemove"
                @path-focus="onPathFocus"
                @path-blur="onPathBlur"
                @blank-menu="onBlankMenu"
                @checked-keys="onCheckedKeys"
              />
            </div>

          </template>
          <OpsEmpty v-else kind="server" title="远程终端" :description="selectedProfile ? '双击左侧连接，或连接当前选中的主机' : '从左侧新建连接，打开终端或浏览远程文件'">
            <NButton v-if="selectedProfile" size="small" type="primary" :loading="!!connectingId" @click="connect(selectedProfile.id)">
              <template #icon><NIcon><TerminalOutline /></NIcon></template>
              连接 {{ selectedProfile.name || selectedProfile.host }}
            </NButton>
          </OpsEmpty>
        </div>
      </div>
    </div>
    </div>
    <JavaSettingsModal
      v-model:show="showJavaSettings"
      :site="javaSetting"
      :meta="javaMeta"
      :loading="javaSettingsLoading"
      :saving="javaSettingsSaving"
      :profile-id="activeTab?.profileId || activeProfileId || ''"
      :session-id="activeSessionId || ''"
      :bt="siteScan.bt"
      @save="saveJavaSettings"
      @control="controlJava"
      @issue-ssl="issueFromSite"
      @refresh="refreshJavaLogs"
    />
    <SiteSettingsModal
      v-model:show="showSiteSettings"
      :site="siteSetting"
      :conf="siteConfText"
      :rewrite="siteRewriteText"
      :conf-path="siteConfPath"
      :loading="siteSettingsLoading"
      :saving="siteSettingsSaving"
      :profile-id="activeTab?.profileId || activeProfileId || ''"
      :session-id="activeSessionId || ''"
      :bt="siteScan.bt"
      @save="saveSiteSettings"
      @issue-ssl="issueFromSite"
    />
    <NModal v-model:show="deployLogOpen" preset="card" :title="`${deployLogName || '部署'} 日志`" style="width: 720px">
      <pre class="deploy-log">{{ deployLogText || '暂无输出' }}</pre>
      <template #footer>
        <div class="modal-actions">
          <NButton @click="deployLogOpen = false">关闭</NButton>
        </div>
      </template>
    </NModal>
    <NModal
      v-model:show="showUpload"
      class="upload-modal"
      preset="card"
      :title="uploadTitle"
      :mask-closable="!transferring"
      :close-on-esc="!transferring"
      style="width: 760px"
    >
      <div class="upload-toolbar">
        <NButtonGroup size="small">
          <NButton :disabled="transferring" @click="pickLocal(false)">上传文件</NButton>
          <NDropdown trigger="click" :options="uploadPickOptions" @select="onUploadPickSelect">
            <NButton :disabled="transferring">
              <template #icon><NIcon><ChevronDownOutline /></NIcon></template>
            </NButton>
          </NDropdown>
        </NButtonGroup>
        <NButton size="small" :disabled="transferring || !uploadQueue.length" @click="clearUploadQueue">
          清空列表
        </NButton>
      </div>
      <div class="upload-drop" :class="{ active: uploadDropActive }">
        <div v-if="!uploadQueue.length" class="upload-drop-empty">请将需要上传的文件/文件夹拖到此处</div>
        <NDataTable
          v-else
          class="upload-table"
          size="small"
          :columns="uploadQueueColumns"
          :data="uploadQueue"
          :bordered="false"
          :max-height="320"
        />
      </div>
      <div v-if="transfer && transferring" class="upload-progress">
        <span>{{ transferLabel }}</span>
        <NProgress
          type="line"
          :percentage="transferPercent"
          :show-indicator="false"
          :height="8"
          color="#18a058"
          rail-color="rgba(24,160,88,0.16)"
        />
      </div>
      <template #footer>
        <div class="modal-actions">
          <NButton
            type="success"
            :disabled="!uploadQueue.some((item) => item.status === 'wait' || item.status === 'error')"
            :loading="transferring"
            @click="startQueuedUpload"
          >
            开始上传
          </NButton>
        </div>
      </template>
    </NModal>
    <NModal
      v-model:show="showMkdir"
      preset="card"
      :title="'\u65B0\u5EFA\u6587\u4EF6\u5939'"
      style="width: 420px"
    >
      <NInput
        v-model:value="mkdirName"
        :placeholder="'\u6587\u4EF6\u5939\u540D\u79F0'"
        @keyup.enter="createFolder"
      />
      <template #footer>
        <div class="modal-actions">
          <NButton @click="showMkdir = false">{{ '\u53D6\u6D88' }}</NButton>
          <NButton type="primary" :loading="mkdirBusy" @click="createFolder">{{ '\u521B\u5EFA' }}</NButton>
        </div>
      </template>
    </NModal>
    <NModal v-model:show="showRename" preset="card" title="重命名" style="width: 420px">
      <NInput v-model:value="renameName" placeholder="新名称" @keyup.enter="submitRename" />
      <template #footer>
        <div class="modal-actions">
          <NButton @click="showRename = false">取消</NButton>
          <NButton type="primary" :loading="renameBusy" @click="submitRename">确定</NButton>
        </div>
      </template>
    </NModal>
    <NModal v-model:show="showChmod" preset="card" title="修改权限" style="width: 420px">
      <NInput v-model:value="chmodValue" placeholder="如 644 或 755" @keyup.enter="submitChmod" />
      <template #footer>
        <div class="modal-actions">
          <NButton @click="showChmod = false">取消</NButton>
          <NButton type="primary" :loading="chmodBusy" @click="submitChmod">确定</NButton>
        </div>
      </template>
    </NModal>
    <NModal v-model:show="showNewFile" preset="card" title="新建文件" style="width: 420px">
      <NInput v-model:value="newFileName" placeholder="文件名，如 readme.md" @keyup.enter="createFile" />
      <template #footer>
        <div class="modal-actions">
          <NButton @click="showNewFile = false">取消</NButton>
          <NButton type="primary" :loading="newFileBusy" @click="createFile">创建</NButton>
        </div>
      </template>
    </NModal>
    <NModal v-model:show="showEdit" preset="card" :title="`在线编辑 · ${editName}`" style="width: 720px">
      <NInput
        v-model:value="editContent"
        type="textarea"
        :autosize="{ minRows: 16, maxRows: 24 }"
        placeholder="文件内容"
      />
      <template #footer>
        <div class="modal-actions">
          <NButton @click="showEdit = false">取消</NButton>
          <NButton type="primary" :loading="editBusy" @click="saveOnlineEdit">保存到服务器</NButton>
        </div>
      </template>
    </NModal>
    <Teleport to="body">
      <div v-if="ctxMenu.show" class="xb-ctx-layer" @mousedown.self="closeFileMenu" @contextmenu.self.prevent="closeFileMenu">
        <div class="xb-ctx-menu" :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }" @mousedown.stop @contextmenu.prevent>
          <template v-for="(opt, index) in fileMenuOptions" :key="String(opt.key ?? index)">
            <div v-if="opt.type === 'divider'" class="xb-ctx-sep" />
            <div
              v-else
              class="xb-ctx-item"
              :class="{ disabled: opt.disabled, danger: opt.key === 'remove' }"
              @mouseenter="hoverMenuKey = String(opt.key ?? '')"
              @click="pickFileMenu(opt)"
            >
              <component :is="asMenuNode(opt.icon)" v-if="typeof opt.icon === 'function'" />
              <span>{{ opt.label }}</span>
              <span v-if="opt.children" class="xb-ctx-arrow">›</span>
              <div v-if="opt.children && hoverMenuKey === String(opt.key)" class="xb-ctx-sub" @click.stop>
                <template v-for="(child, childIndex) in opt.children" :key="String(child.key ?? childIndex)">
                  <div v-if="child.type === 'divider'" class="xb-ctx-sep" />
                  <div
                    v-else
                    class="xb-ctx-item"
                    :class="{ disabled: child.disabled }"
                    @click="pickFileMenu(child)"
                  >
                    <span>{{ child.label }}</span>
                  </div>
                </template>
              </div>
            </div>
          </template>
        </div>
      </div>
    </Teleport>
  </WorkspaceLayout>
</template>

<style scoped>
.ssh-page {
  flex: 1 1 0;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ws-tabs {
  display: flex;
  gap: 4px;
  padding: 0 12px;
  overflow-x: auto;
  white-space: nowrap;
  border-bottom: 1px solid var(--xb-border);
  background: var(--xb-surface);
  flex-shrink: 0;
}

.ws-tabs button {
  position: relative;
  border: none;
  background: transparent;
  color: var(--xb-text-secondary);
  display: inline-flex;
  gap: 7px;
  align-items: center;
  height: 42px;
  padding: 0 5px;
  margin-right: 10px;
  font-size: 13px;
  cursor: pointer;
}

.ws-tabs button:hover, .ws-tabs button.on { color: var(--xb-primary); }
.ws-tabs button.on {
  font-weight: 600;
}

.ws-tabs button.on::after {
  content: '';
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 0;
  height: 2px;
  border-radius: 2px;
  background: var(--xb-primary);
}

.remote-workspace {
  flex: 1 1 0;
  display: flex;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.remote-workspace.resizing {
  cursor: col-resize;
  user-select: none;
}

.conn-sidebar {
  flex: 0 0 auto;
  min-width: 0;
  max-width: 100%;
}

.side-resizer {
  position: relative;
  flex: 0 0 8px;
  width: 8px;
  margin: 0 -4px;
  cursor: col-resize;
  z-index: 8;
}

.side-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 1px;
  background: var(--xb-border);
}

.side-resizer:hover::after,
.side-resizer.active::after {
  width: 1px;
  background: var(--xb-primary-border);
}

.workspace-panel {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--xb-surface);
}

.panel-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 12px 0 0;
  min-height: 42px;
  border-bottom: 1px solid var(--xb-border);
  flex-shrink: 0;
}

.conn-tabs {
  flex: 1 1 0;
  min-width: 0;
  padding: 0 12px;
}

.mode-switch {
  flex-shrink: 0;
  padding: 6px 0;
}

.mode-lab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.conn-tabs :deep(.n-tabs-tab) { font-size: 12px; padding: 6px 10px; }
.mode-switch :deep(.n-radio-button) { font-size: 12px; }
.content-area {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.content-area.split {
  flex-direction: row;
}

.content-area.resizing {
  cursor: col-resize;
  user-select: none;
}

.term-panel {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 12px 12px;
  background: var(--xb-surface-inset);
}

.term-panel.term-split-v {
  flex-direction: row;
  gap: 0;
}

.term-panel.term-split-h {
  flex-direction: column;
  gap: 0;
}

.term-panel.term-split-v > :first-child,
.term-panel.term-split-h > :first-child {
  flex: 1 1 0;
  min-width: 160px;
  min-height: 160px;
}

.term-panel.term-split-v.resizing,
.term-panel.term-split-h.resizing {
  user-select: none;
}

.term-split-resizer {
  flex: 0 0 6px;
  position: relative;
  z-index: 2;
  background: transparent;
}

.term-split-resizer.vertical {
  width: 6px;
  cursor: col-resize;
}

.term-split-resizer:not(.vertical) {
  height: 6px;
  cursor: row-resize;
}

.term-split-resizer::after {
  content: '';
  position: absolute;
  background: var(--xb-border, rgba(0, 0, 0, 0.08));
}

.term-split-resizer.vertical::after {
  top: 0;
  bottom: 0;
  left: 2px;
  width: 1px;
}

.term-split-resizer:not(.vertical)::after {
  left: 0;
  right: 0;
  top: 2px;
  height: 1px;
}

.term-split-pane {
  flex: 0 0 auto;
  min-width: 160px;
  min-height: 160px;
}

.content-area.split .term-panel {
  min-width: 260px;
}

.file-panel-host {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.file-panel,
.ai-panel {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--xb-surface);
}

.file-panel {
  position: relative;
}

.file-panel.is-drop-target {
  outline: 1px dashed var(--xb-primary);
  outline-offset: -6px;
}

.file-drop-mask {
  position: absolute;
  inset: 8px;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  border-radius: 10px;
  border: 1px dashed var(--xb-primary);
  background: color-mix(in srgb, var(--xb-primary) 10%, transparent);
  color: var(--xb-primary);
  font-size: 13px;
  font-weight: 600;
}

.content-area.split .ai-panel {
  flex: 0 0 auto;
  min-width: 280px;
  border-left: 0;
}

.ssh-ai-resizer {
  flex: 0 0 6px;
  width: 6px;
  cursor: col-resize;
  position: relative;
  z-index: 2;
  background: transparent;
}

.ssh-ai-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 1px;
  background: var(--xb-border, rgba(0, 0, 0, 0.08));
}

.ssh-ai-resizer:hover::after,
.ssh-ai-resizer.active::after {
  width: 1px;
  background: var(--xb-border, rgba(0, 0, 0, 0.08));
}

.ai-panel :deep(.ai-chat) {
  flex: 1 1 0;
  min-height: 0;
  height: 100%;
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--n-border-color);
  flex-shrink: 0;
}

.panel-title {
  font-size: 12px;
  font-weight: 600;
}

.panel-host {
  font-size: 11px;
  color: var(--xb-text-muted);
  font-family: 'Cascadia Code', Consolas, monospace;
}

.path-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  flex-shrink: 0;
}

.path-input {
  flex: 1 1 0;
  min-width: 0;
}

.path-input :deep(.n-input__input-el) {
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
}

.path-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.transfer-bar {
  padding: 0 12px 10px;
  flex-shrink: 0;
}

.transfer-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

.transfer-label {
  min-width: 0;
  font-size: 12px;
  color: var(--xb-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.transfer-pct {
  flex-shrink: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--xb-text);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.deploy-log {
  margin: 0;
  max-height: 420px;
  overflow: auto;
  padding: 12px;
  border-radius: 8px;
  background: var(--xb-bg, #0f1115);
  color: #d7e0ea;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.upload-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.upload-drop {
  min-height: 280px;
  border: 1px dashed #d0d3d8;
  border-radius: 8px;
  overflow: hidden;
}

.upload-drop.active {
  border-color: var(--xb-primary);
  background: color-mix(in srgb, var(--xb-primary) 8%, transparent);
}

.upload-drop-empty {
  min-height: 280px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: #c0c4cc;
  font-size: 22px;
  letter-spacing: 0.04em;
  user-select: none;
}

.upload-table {
  min-height: 280px;
}

.upload-progress {
  margin-top: 12px;
  font-size: 12px;
  color: var(--xb-text-secondary);
}

:deep(.file-row-selected td) {
  background: var(--xb-primary-soft) !important;
}

.file-table-wrap {
  flex: 1 1 0;
  min-height: 0;
  padding: 0 8px 10px;
  overflow: hidden;
}

.file-table {
  height: 100%;
}

.file-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.embedded-tunnel {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
}
</style>
