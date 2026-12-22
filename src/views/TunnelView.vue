<script setup lang="ts">
defineOptions({ name: 'TunnelView' })

import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import OpsEmpty from '@/components/ftp/OpsEmpty.vue'
import { AddOutline, CopyOutline, GitNetworkOutline, RefreshOutline, StatsChartOutline, TrashOutline } from '@vicons/ionicons5'
import {
  NButton,
  NForm,
  NFormItem,
  NIcon,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NTag,
  useDialog,
  useMessage,
} from 'naive-ui'
import { api, type PublicTunnel, type TunnelDomainOption, type TunnelStats } from '@/api'

const message = useMessage()
const dialog = useDialog()

const publicTunnels = ref<PublicTunnel[]>([])
const publicLoading = ref(false)
const actionId = ref('')
const showCreate = ref(false)
const showEdit = ref(false)
const editing = ref<PublicTunnel | null>(null)

const form = ref({
  name: '',
  local_port: 8080 as number | null,
  subdomain: '',
  domain_config_id: null as number | null,
})

const domains = ref<TunnelDomainOption[]>([])

const selectedDomain = computed(() =>
  domains.value.find((item) => item.id === form.value.domain_config_id),
)

const logs = ref<Record<string, string[]>>({})
const statsMap = ref<Record<string, TunnelStats>>({})
const showStats = ref(false)
const statsTarget = ref<PublicTunnel | null>(null)
const statsLoading = ref(false)
let unlistenLog: (() => void) | undefined
let statsTimer: number | null = null

function formatBytes(bytes: number) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

async function fetchStats(id: string) {
  try {
    const data = await api.cfTunnelStats(id)
    statsMap.value = { ...statsMap.value, [id]: data }
  } catch {
    /* ignore transient metrics errors */
  }
}

async function refreshAllRunningStats() {
  const running = publicTunnels.value.filter((item) => item.status === 'running' || item.status === 'starting')
  await Promise.all(running.map((item) => fetchStats(item.id)))
}

async function openStats(item: PublicTunnel) {
  statsTarget.value = item
  showStats.value = true
  statsLoading.value = true
  try {
    await fetchStats(item.id)
  } finally {
    statsLoading.value = false
  }
}

const activeStats = computed<TunnelStats | null>(() => {
  if (!statsTarget.value) return null
  return statsMap.value[statsTarget.value.id] ?? null
})

const domainOptions = computed(() =>
  domains.value.map((item) => ({
    label: item.name ? `${item.name}（${item.domain}）` : item.domain,
    value: item.id,
  })),
)

const previewHostname = computed(() => {
  if (!form.value.subdomain || !selectedDomain.value) return ''
  return `${form.value.subdomain}.${selectedDomain.value.domain}`
})

function publicUrl(item: PublicTunnel) {
  return `https://${item.hostname}`
}

function statusLabel(status: PublicTunnel['status']) {
  if (status === 'running') return '运行中'
  if (status === 'starting') return '启动中'
  if (status === 'error') return '异常'
  return '已停止'
}

function statusType(status: PublicTunnel['status']): 'success' | 'warning' | 'error' | 'default' {
  if (status === 'running') return 'success'
  if (status === 'starting') return 'warning'
  if (status === 'error') return 'error'
  return 'default'
}

function randomSubdomain() {
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  let value = ''
  for (let i = 0; i < 6; i++) value += letters[Math.floor(Math.random() * letters.length)]
  form.value.subdomain = value
}

async function loadDomains() {
  try {
    domains.value = await api.cfTunnelListDomains()
  } catch {
    domains.value = []
  }
}

function pickDefaultDomain() {
  const current = domains.value.find((item) => item.id === form.value.domain_config_id)
  if (current) return
  const fallback = domains.value.find((item) => item.is_default) ?? domains.value[0]
  form.value.domain_config_id = fallback?.id ?? null
}

async function loadPublicTunnels() {
  publicLoading.value = true
  try {
    publicTunnels.value = await api.cfTunnelList()
  } catch (error) {
    message.error(String(error))
  } finally {
    publicLoading.value = false
  }
}

async function openCreate() {
  if (!domains.value.length) {
    await loadDomains()
  }
  editing.value = null
  form.value = {
    name: '',
    local_port: 8080,
    subdomain: '',
    domain_config_id: form.value.domain_config_id,
  }
  pickDefaultDomain()
  randomSubdomain()
  showCreate.value = true
}

function openEdit(item: PublicTunnel) {
  if (item.status === 'running' || item.status === 'starting') {
    message.warning('请先停止隧道再编辑')
    return
  }
  editing.value = item
  form.value = {
    name: item.name,
    local_port: item.local_port,
    subdomain: item.subdomain,
    domain_config_id: domains.value.find((domain) => item.hostname.endsWith(`.${domain.domain}`))?.id ?? form.value.domain_config_id,
  }
  pickDefaultDomain()
  showEdit.value = true
}

async function submitTunnel() {
  if (!form.value.name.trim() || !form.value.subdomain.trim() || !form.value.local_port) {
    message.warning('请填写名称、子域名和本地端口')
    return
  }
  if (!form.value.domain_config_id) {
    message.warning('穿透服务暂不可用，请稍后重试')
    return
  }
  const payload = {
    name: form.value.name.trim(),
    local_port: form.value.local_port || 0,
    subdomain: form.value.subdomain.trim().toLowerCase(),
    domain_config_id: form.value.domain_config_id,
  }
  actionId.value = editing.value?.id || 'create'
  try {
    if (editing.value) {
      const updated = await api.cfTunnelUpdate(editing.value.id, payload)
      publicTunnels.value = publicTunnels.value.map((item) => (item.id === updated.id ? updated : item))
      showEdit.value = false
      message.success('隧道已更新')
    } else {
      const created = await api.cfTunnelCreate(payload)
      publicTunnels.value = [created, ...publicTunnels.value]
      showCreate.value = false
      message.success('隧道已创建，正在启动…')
      await startPublic(created)
    }
  } catch (error) {
    message.error(String(error))
  } finally {
    actionId.value = ''
  }
}

async function startPublic(item: PublicTunnel) {
  actionId.value = item.id
  try {
    const updated = await api.cfTunnelStart(item.id)
    publicTunnels.value = publicTunnels.value.map((row) => (row.id === updated.id ? updated : row))
    message.success(`已映射到 ${publicUrl(updated)}`)
  } catch (error) {
    message.error(String(error))
    await loadPublicTunnels()
  } finally {
    actionId.value = ''
  }
}

async function stopPublic(item: PublicTunnel) {
  actionId.value = item.id
  try {
    const updated = await api.cfTunnelStop(item.id)
    publicTunnels.value = publicTunnels.value.map((row) => (row.id === updated.id ? updated : row))
    message.info('已停止')
  } catch (error) {
    message.error(String(error))
  } finally {
    actionId.value = ''
  }
}

function removePublic(item: PublicTunnel) {
  dialog.warning({
    title: '删除穿透',
    content: `确定删除「${item.name}」？公网地址也会一并释放。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      actionId.value = item.id
      try {
        await api.cfTunnelDelete(item.id)
        publicTunnels.value = publicTunnels.value.filter((row) => row.id !== item.id)
      } catch (error) {
        message.error(String(error))
      } finally {
        actionId.value = ''
      }
    },
  })
}

async function copyUrl(item: PublicTunnel) {
  try {
    await navigator.clipboard.writeText(publicUrl(item))
    message.success('公网地址已复制')
  } catch {
    message.error('复制失败')
  }
}

let tunnelDisposed = false
let tunnelAlive = true

function startStatsPolling() {
  if (statsTimer != null) window.clearInterval(statsTimer)
  statsTimer = window.setInterval(() => {
    if (!tunnelAlive) return
    if (showStats.value && statsTarget.value) {
      void fetchStats(statsTarget.value.id)
    } else {
      void refreshAllRunningStats()
    }
  }, 3000)
}

onMounted(async () => {
  tunnelDisposed = false
  tunnelAlive = true
  void api.cfTunnelEnsureBinary().catch(() => {})
  await loadDomains()
  pickDefaultDomain()
  await loadPublicTunnels()
  if (tunnelDisposed) return
  void refreshAllRunningStats()
  startStatsPolling()
  const stop = await api.listenCfTunnelLog((payload) => {
    const lines = logs.value[payload.tunnel_id] || []
    logs.value[payload.tunnel_id] = [...lines.slice(-40), payload.line]
  })
  if (tunnelDisposed) {
    stop()
    return
  }
  unlistenLog = stop
})

onActivated(() => {
  tunnelAlive = true
  void refreshAllRunningStats()
  startStatsPolling()
})

onDeactivated(() => {
  tunnelAlive = false
  if (statsTimer != null) {
    window.clearInterval(statsTimer)
    statsTimer = null
  }
})

onUnmounted(() => {
  tunnelDisposed = true
  tunnelAlive = false
  if (statsTimer != null) {
    window.clearInterval(statsTimer)
    statsTimer = null
  }
  unlistenLog?.()
})
</script>

<template>
  <div class="tunnel-page">
    <header>
      <div>
        <h2>内网穿透 <small v-if="publicTunnels.length">{{ publicTunnels.filter(t => t.status === 'running').length }} / {{ publicTunnels.length }} 运行中</small></h2>
        <p>把本机端口映射到公网 HTTPS 域名，适合本地调试 Webhook、演示和远程访问。</p>
      </div>
      <div class="header-ops">
        <NButton type="primary" size="small" @click="openCreate"><template #icon><NIcon><AddOutline /></NIcon></template>新建连接</NButton>
      </div>
    </header>

    <OpsEmpty v-if="!publicTunnels.length" kind="tunnel"
      :title="publicLoading ? '正在读取连接' : '暂无穿透连接'"
      description="新建连接后会自动启动，并为本地端口分配公网 HTTPS 地址" />

    <div v-else class="list">
      <article v-for="item in publicTunnels" :key="item.id">
        <span class="mark">
          <NIcon :size="18"><GitNetworkOutline /></NIcon>
        </span>
        <div class="body">
          <strong>
            {{ item.name }}
            <NTag size="tiny" :type="statusType(item.status)" :bordered="false">{{ statusLabel(item.status) }}</NTag>
          </strong>
          <p>
            本地 {{ item.local_port }} → {{ publicUrl(item) }}
            <span v-if="item.status === 'running' && statsMap[item.id]" class="stat-pill">
              · 请求 {{ statsMap[item.id].requests }} · 流量 {{ formatBytes(statsMap[item.id].total_bytes) }}
            </span>
          </p>
          <em v-if="logs[item.id]?.length">{{ logs[item.id].slice(-1)[0] }}</em>
        </div>
        <div class="ops">
          <NButton size="small" quaternary title="复制地址" @click="copyUrl(item)">
            <NIcon :size="16"><CopyOutline /></NIcon>
          </NButton>
          <NButton size="small" quaternary title="流量统计" @click="openStats(item)">
            <template #icon><NIcon :size="15"><StatsChartOutline /></NIcon></template>
            流量统计
          </NButton>
          <NButton
            v-if="item.status === 'running' || item.status === 'starting'"
            size="small"
            :loading="actionId === item.id"
            @click="stopPublic(item)"
          >
            停止
          </NButton>
          <NButton
            v-else
            size="small"
            type="primary"
            :loading="actionId === item.id"
            @click="startPublic(item)"
          >
            启动
          </NButton>
          <NButton size="small" quaternary @click="openEdit(item)">编辑</NButton>
          <NButton size="small" quaternary title="删除" @click="removePublic(item)">
            <NIcon :size="16"><TrashOutline /></NIcon>
          </NButton>
        </div>
      </article>
    </div>

    <NModal
      v-model:show="showCreate"
      preset="card"
      title="创建公网穿透"
      style="width: 520px"
      :bordered="false"
    >
      <NForm label-placement="top">
        <NFormItem v-if="domainOptions.length > 1" label="穿透域名">
          <NSelect v-model:value="form.domain_config_id" :options="domainOptions" placeholder="选择域名" />
        </NFormItem>
        <NFormItem label="名称">
          <NInput v-model:value="form.name" placeholder="例如 本地网站" />
        </NFormItem>
        <NFormItem label="本地端口">
          <NInputNumber v-model:value="form.local_port" :min="1" :max="65535" style="width: 100%" />
        </NFormItem>
        <NFormItem label="子域名">
          <div class="subdomain-row">
            <NInput v-model:value="form.subdomain" placeholder="abc123">
              <template v-if="selectedDomain" #suffix>
                .{{ selectedDomain.domain }}
              </template>
            </NInput>
            <NButton @click="randomSubdomain">随机</NButton>
          </div>
        </NFormItem>
        <p v-if="previewHostname" class="preview">公网地址：https://{{ previewHostname }}</p>
      </NForm>
      <template #footer>
        <NButton @click="showCreate = false">取消</NButton>
        <NButton type="primary" :loading="actionId === 'create'" @click="submitTunnel">创建并启动</NButton>
      </template>
    </NModal>

    <NModal
      v-model:show="showEdit"
      preset="card"
      title="编辑穿透"
      style="width: 520px"
      :bordered="false"
    >
      <NForm label-placement="top">
        <NFormItem label="名称">
          <NInput v-model:value="form.name" />
        </NFormItem>
        <NFormItem label="本地端口">
          <NInputNumber v-model:value="form.local_port" :min="1" :max="65535" style="width: 100%" />
        </NFormItem>
        <NFormItem v-if="domainOptions.length > 1" label="穿透域名">
          <NSelect v-model:value="form.domain_config_id" :options="domainOptions" />
        </NFormItem>
        <NFormItem label="子域名">
          <NInput v-model:value="form.subdomain">
            <template v-if="selectedDomain" #suffix>
              .{{ selectedDomain.domain }}
            </template>
          </NInput>
        </NFormItem>
      </NForm>
      <template #footer>
        <NButton @click="showEdit = false">取消</NButton>
        <NButton type="primary" :loading="!!actionId" @click="submitTunnel">保存</NButton>
      </template>
    </NModal>

    <NModal
      v-model:show="showStats"
      preset="card"
      :title="statsTarget ? `流量统计 · ${statsTarget.name}` : '流量统计'"
      style="width: min(620px, 92vw)"
      :bordered="false"
    >
      <template #header-extra>
        <NButton
          v-if="statsTarget"
          size="tiny"
          quaternary
          :loading="statsLoading"
          @click="openStats(statsTarget)"
        >
          <template #icon><NIcon :size="14"><RefreshOutline /></NIcon></template>
          刷新
        </NButton>
      </template>
      <div v-if="statsTarget" class="stats-panel">
        <div class="stats-url">
          <span>{{ publicUrl(statsTarget) }}</span>
          <NTag size="tiny" :type="statusType(statsTarget.status)" :bordered="false">
            {{ statusLabel(statsTarget.status) }}
          </NTag>
        </div>

        <div class="stats-grid">
          <div class="stat-card">
            <label>总请求数</label>
            <strong>{{ activeStats?.requests ?? 0 }}</strong>
            <span>异常 {{ activeStats?.errors ?? 0 }} 次</span>
          </div>
          <div class="stat-card">
            <label>总流量</label>
            <strong>{{ formatBytes(activeStats?.total_bytes ?? 0) }}</strong>
            <span>↑ {{ formatBytes(activeStats?.sent_bytes ?? 0) }} / ↓ {{ formatBytes(activeStats?.recv_bytes ?? 0) }}</span>
          </div>
          <div class="stat-card">
            <label>边缘通道</label>
            <strong>{{ activeStats?.ha_connections ?? 0 }}</strong>
            <span>当前并发 {{ activeStats?.concurrent ?? 0 }}</span>
          </div>
        </div>

        <div class="stats-section">
          <h4>HTTP 状态码分布</h4>
          <div v-if="activeStats?.status_codes?.length" class="code-tags">
            <NTag
              v-for="row in activeStats.status_codes"
              :key="row.code"
              size="small"
              :bordered="false"
              :type="row.code.startsWith('2') ? 'success' : row.code.startsWith('3') ? 'info' : row.code.startsWith('4') ? 'warning' : 'error'"
            >
              {{ row.code }} × {{ row.count }}
            </NTag>
          </div>
          <p v-else class="stats-empty">暂无请求记录（每 3 秒自动刷新）</p>
        </div>

        <div v-if="logs[statsTarget.id]?.length" class="stats-section">
          <h4>最近连接日志</h4>
          <pre class="stats-logs">{{ logs[statsTarget.id].slice(-12).join('\n') }}</pre>
        </div>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.tunnel-page {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 14px 16px;
  overflow: auto;
  background: var(--xb-surface);
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.header-ops {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

header p,
.preview {
  margin: 4px 0 0;
  color: var(--xb-text-muted);
  font-size: 13px;
}

h2 small {
  margin-left: 8px;
  padding: 3px 7px;
  color: var(--xb-primary);
  background: var(--xb-primary-soft);
  border-radius: 5px;
  font-size: 11px;
}
header p { color: var(--xb-text-secondary); font-size: 12px; }
article:hover { border-color: var(--xb-primary-border); }
.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

article {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--xb-border);
  border-radius: 9px;
  background: var(--xb-surface);
}

.mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--xb-primary-soft);
  color: var(--xb-primary);
  flex: none;
}

.body {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.body strong {
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.body p,
.body em {
  margin: 0;
  font-style: normal;
  font-size: 12px;
  color: var(--xb-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ops {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.subdomain-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.preview {
  margin: 0 0 8px;
}

.stat-pill {
  margin-left: 6px;
  color: var(--xb-primary);
  font-weight: 500;
}

.stats-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.stats-url {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--xb-surface-inset);
  font-size: 12.5px;
  color: var(--xb-text-secondary);
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.stat-card {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--xb-border);
  background: var(--xb-surface);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stat-card label {
  font-size: 12px;
  color: var(--xb-text-muted);
}

.stat-card strong {
  font-size: 20px;
  line-height: 1.2;
  color: var(--xb-text);
}

.stat-card span {
  font-size: 11.5px;
  color: var(--xb-text-muted);
}

.stats-section h4 {
  margin: 0 0 8px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--xb-text-secondary);
}

.code-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.stats-empty {
  margin: 0;
  font-size: 12px;
  color: var(--xb-text-muted);
}

.stats-logs {
  margin: 0;
  max-height: 160px;
  overflow: auto;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--xb-surface-inset);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--xb-text-secondary);
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
