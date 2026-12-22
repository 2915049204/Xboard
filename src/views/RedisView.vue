<script setup lang="ts">
defineOptions({ name: 'RedisView' })

import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  useMessage,
  NButton,
  NIcon,
  NInput,
  NTabPane,
  NTabs,
  NTag,
  type TreeOption,
} from 'naive-ui'
import { PlayOutline, RefreshOutline, TrashOutline } from '@vicons/ionicons5'
import WorkspaceLayout from '@/components/WorkspaceLayout.vue'
import RedisTreeSidebar from '@/components/RedisTreeSidebar.vue'
import NewConnectionWizard from '@/components/NewConnectionWizard.vue'
import { isMysqlFamily, isServerDraft, type ConnDraft } from '@/utils/connectionKinds'
import { mergeSshExtras } from '@/utils/sshConfig'
import { api, type RedisCfg } from '@/api'
import type { RedisProfile } from '@/stores/sessions'
import { useSessionsStore } from '@/stores/sessions'

const message = useMessage()
const sessions = useSessionsStore()

const connectingId = ref<string | null>(null)
const showWizard = ref(false)
const wizardEditing = ref<ConnDraft | null>(null)
const executingId = ref<string | null>(null)
const activeProfileId = ref<string | null>(null)
const expandedKeys = ref<string[]>([])
const loadingDbKey = ref<string | null>(null)
const loadingKeys = ref(false)
const elapsedMs = ref<number | null>(null)

const connectedIds = computed(() => sessions.redisTabs.map((t) => t.profileId))
const activeTab = computed(() => sessions.activeRedisTab())

function cfgFromTab(tab: NonNullable<typeof activeTab.value>): RedisCfg {
  const profile = sessions.getRedisProfile(tab.profileId)!
  return {
    host: profile.host,
    port: profile.port,
    password: profile.password || undefined,
    db: tab.currentDb,
    ssh_tunnel: profile.sshTunnel?.enabled ? profile.sshTunnel : undefined,
  }
}

const treeData = computed((): TreeOption[] => {
  const pid = activeProfileId.value
  if (!pid || !connectedIds.value.includes(pid)) return []
  const tab = sessions.redisTabs.find((t) => t.profileId === pid)
  if (!tab?.databases.length) return []
  return tab.databases.map((db) => ({
    key: `db::${pid}::${db.db}`,
    label: `DB${db.db} (${db.keys} keys)`,
    isLeaf: false,
    loaded: true,
    children:
      tab.currentDb === db.db
        ? tab.keys.map((key) => ({
            key: `key::${pid}::${db.db}::${encodeURIComponent(key)}`,
            label: key,
            isLeaf: true,
          }))
        : [],
  }))
})

async function loadDatabases(tab: NonNullable<typeof activeTab.value>) {
  const profile = sessions.getRedisProfile(tab.profileId)
  if (!profile) return
  tab.databases = await api.redisListDatabases({
    host: profile.host,
    port: profile.port,
    password: profile.password || undefined,
    db: 0,
  })
}

async function loadKeys(tab: NonNullable<typeof activeTab.value>) {
  loadingKeys.value = true
  try {
    tab.keys = await api.redisKeys(cfgFromTab(tab), tab.keyPattern)
  } catch (e) {
    message.error(String(e))
  } finally {
    loadingKeys.value = false
  }
}

async function connect(profileId: string) {
  const profile = sessions.getRedisProfile(profileId)
  if (!profile) return
  connectingId.value = profileId
  try {
    await api.testRedis({
      host: profile.host,
      port: profile.port,
      password: profile.password || undefined,
      db: profile.db,
    })
    const tab = sessions.addRedisTab(profileId)
    tab.currentDb = profile.db
    tab.info = await api.redisInfo(cfgFromTab(tab))
    await loadDatabases(tab)
    await loadKeys(tab)
    activeProfileId.value = profileId
    expandedKeys.value = [`db::${profileId}::${tab.currentDb}`]
    message.success('\u8FDE\u63A5\u6210\u529F')
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function disconnect(profileId: string) {
  sessions.clearPendingOpen(profileId)
  const tab = sessions.redisTabs.find((t) => t.profileId === profileId)
  if (tab) sessions.removeRedisTab(tab.id)
  message.info('\u5DF2\u65AD\u5F00\u8FDE\u63A5')
}

async function refreshProfile(profileId: string, silent = false) {
  const tab = sessions.redisTabs.find((t) => t.profileId === profileId)
  if (!tab) return
  connectingId.value = profileId
  try {
    tab.info = await api.redisInfo(cfgFromTab(tab))
    await loadDatabases(tab)
    await loadKeys(tab)
    expandedKeys.value = Array.from(new Set([...expandedKeys.value, `db::${profileId}::${tab.currentDb}`]))
    if (!silent) message.success('\u5DF2\u5237\u65B0')
  } catch (e) {
    message.error(String(e))
  } finally {
    connectingId.value = null
  }
}

async function saveProfile(profile: RedisProfile) {
  const existed = sessions.redisProfiles.find((p) => p.id === profile.id)
  try {
    await sessions.saveRedisProfileFromView(profile)
    if (!existed) activeProfileId.value = profile.id
  } catch (e) {
    message.error(String(e))
  }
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
      message.success('已保存，可在 SSH 页连接')
      return
    }
    if (draft.engine === 'redis') {
      await saveProfile({
        id: draft.id,
        name: draft.name,
        host: draft.host,
        port: draft.port || 6379,
        password: draft.password,
        db: draft.redis_db ?? 0,
        sshTunnel: draft.sshTunnel,
      })
      return
    }
    if (isMysqlFamily(draft.engine)) {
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
      message.success('已保存，可在「数据库」页连接')
      return
    }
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
    message.success('已保存，可在「数据库」页连接')
  } catch (e) {
    message.error(String(e))
  }
}

async function removeProfile(id: string) {
  if (connectedIds.value.includes(id)) await disconnect(id)
  await sessions.removeRedisProfile(id)
}

function parseKeyNode(key: string) {
  const match = key.match(/^key::([^:]+)::(\d+)::(.+)$/)
  if (!match) return null
  return { pid: match[1], db: Number(match[2]), key: decodeURIComponent(match[3]) }
}

async function selectDb(key: string) {
  const [, pid, dbStr] = key.split('::')
  const db = Number(dbStr)
  activeProfileId.value = pid
  const tab = sessions.redisTabs.find((t) => t.profileId === pid)
  if (!tab) return
  sessions.activeRedisTabId = tab.id
  tab.currentDb = db
  tab.selectedKey = ''
  tab.result = ''
  elapsedMs.value = null
  loadingDbKey.value = key
  try {
    await loadKeys(tab)
    expandedKeys.value = Array.from(new Set([...expandedKeys.value, key]))
  } finally {
    loadingDbKey.value = null
  }
}

function selectKeyNode(key: string) {
  const parsed = parseKeyNode(key)
  if (!parsed) return null
  activeProfileId.value = parsed.pid
  const tab = sessions.redisTabs.find((t) => t.profileId === parsed.pid)
  if (!tab) return null
  sessions.activeRedisTabId = tab.id
  tab.currentDb = parsed.db
  tab.selectedKey = parsed.key
  tab.command = `TYPE ${parsed.key}`
  tab.result = ''
  elapsedMs.value = null
  return tab
}

async function readKey(key: string) {
  const parsed = parseKeyNode(key)
  if (!parsed) return
  const tab = selectKeyNode(key)
  if (!tab) return
  executingId.value = tab.id
  const start = performance.now()
  try {
    tab.result = await api.redisReadKey(cfgFromTab(tab), parsed.key)
    elapsedMs.value = Math.round(performance.now() - start)
    message.success('\u8BFB\u53D6\u6210\u529F')
  } catch (e) {
    message.error(String(e))
  } finally {
    executingId.value = null
  }
}

async function executeCommand(tab: NonNullable<typeof activeTab.value>, silent = false) {
  executingId.value = tab.id
  const start = performance.now()
  try {
    tab.result = await api.redisExecute(cfgFromTab(tab), tab.command)
    elapsedMs.value = Math.round(performance.now() - start)
    if (!silent) message.success('\u6267\u884C\u6210\u529F')
  } catch (e) {
    message.error(String(e))
  } finally {
    executingId.value = null
  }
}

async function handleSelect(key: string) {
  if (key.startsWith('conn:')) {
    activeProfileId.value = key.slice(5)
    const tab = sessions.redisTabs.find((t) => t.profileId === activeProfileId.value)
    if (tab) {
      sessions.activeRedisTabId = tab.id
      if (connectedIds.value.includes(activeProfileId.value!) && !tab.databases.length) {
        await refreshProfile(activeProfileId.value!, true)
      }
    }
    return
  }
  if (key.startsWith('db::')) {
    await selectDb(key)
    return
  }
  if (key.startsWith('key::')) selectKeyNode(key)
}

function tabTitle(profileId: string) {
  const profile = sessions.getRedisProfile(profileId)
  const tab = sessions.redisTabs.find((t) => t.profileId === profileId)
  return profile ? `${profile.name} (DB${tab?.currentDb ?? profile.db})` : '\u672A\u547D\u540D'
}

let redisViewAlive = true
function onKeydown(e: KeyboardEvent) {
  if (!redisViewAlive) return
  if (e.key === 'F5' && activeTab.value) {
    e.preventDefault()
    executeCommand(activeTab.value)
  }
}

onMounted(async () => {
  redisViewAlive = true
  window.addEventListener('keydown', onKeydown)
  if (!sessions.loaded) await sessions.init()
  activeProfileId.value = sessions.redisProfiles[0]?.id ?? null
})

onActivated(() => {
  redisViewAlive = true
})

onDeactivated(() => {
  redisViewAlive = false
})

onUnmounted(() => {
  redisViewAlive = false
  window.removeEventListener('keydown', onKeydown)
})

watch(
  () => sessions.redisProfiles.length,
  () => {
    if (!activeProfileId.value && sessions.redisProfiles[0]) {
      activeProfileId.value = sessions.redisProfiles[0].id
    }
  },
)
</script>

<template>
  <WorkspaceLayout>
    <div class="db-workspace">
      <RedisTreeSidebar
        :profiles="sessions.redisProfiles"
        :tree-data="treeData"
        :connected-ids="connectedIds"
        :active-profile-id="activeProfileId"
        :connecting-id="connectingId"
        :expanded-keys="expandedKeys"
        :loading-db-key="loadingDbKey"
        :loading-keys="loadingKeys"
        :refreshing="!!connectingId"
        @select="handleSelect"
        @expand="expandedKeys = $event"
        @key-dbl-click="readKey"
        @conn-dbl-click="refreshProfile"
        @connect="connect"
        @refresh="refreshProfile"
        @save="saveProfile"
        @create="() => { wizardEditing = null; showWizard = true }"
        @remove="removeProfile"
      />

      <div class="editor-panel">
        <NTabs
          v-if="sessions.redisTabs.length"
          v-model:value="sessions.activeRedisTabId!"
          type="card"
          closable
          size="small"
          class="conn-tabs"
          @close="(id: string) => {
            const tab = sessions.redisTabs.find(t => t.id === id)
            if (tab) disconnect(tab.profileId)
          }"
        >
          <NTabPane
            v-for="tab in sessions.redisTabs"
            :key="tab.id"
            :name="tab.id"
            :tab="tabTitle(tab.profileId)"
          />
        </NTabs>

        <div class="workspace">
          <div class="editor-toolbar">
            <div class="toolbar-left">
              <NButton
                type="primary"
                size="small"
                :disabled="!activeTab"
                :loading="!!activeTab && executingId === activeTab.id"
                @click="activeTab && executeCommand(activeTab)"
              >
                <template #icon><NIcon><PlayOutline /></NIcon></template>
                {{ '\u6267\u884C' }}
              </NButton>
              <NButton
                size="small"
                quaternary
                :disabled="!activeTab"
                @click="activeTab && refreshProfile(activeTab.profileId)"
              >
                <template #icon><NIcon><RefreshOutline /></NIcon></template>
                {{ '\u5237\u65B0' }}
              </NButton>
              <NInput
                v-if="activeTab"
                v-model:value="activeTab.keyPattern"
                size="small"
                placeholder="Key *"
                style="width: 140px"
                @keyup.enter="loadKeys(activeTab)"
              />
              <NButton
                size="small"
                quaternary
                :disabled="!activeTab"
                @click="() => {
                  if (!activeTab) return
                  activeTab.command = ''
                  activeTab.result = ''
                }"
              >
                <template #icon><NIcon><TrashOutline /></NIcon></template>
                {{ '\u6E05\u7A7A' }}
              </NButton>
              <span class="shortcut-hint">F5 {{ '\u6267\u884C' }}</span>
            </div>
          </div>

          <div class="split-editor">
            <div class="cmd-pane">
              <div class="pane-label-row">
                <span class="pane-label">{{ '\u547D\u4EE4' }}</span>
                <NTag v-if="activeTab" size="tiny" bordered type="info">DB{{ activeTab.currentDb }}</NTag>
                <NTag v-if="activeTab?.selectedKey" size="tiny" bordered>{{ activeTab.selectedKey }}</NTag>
              </div>
              <NInput
                v-if="activeTab"
                v-model:value="activeTab.command"
                type="textarea"
                class="cmd-editor"
                :placeholder="'\u8F93\u5165 Redis \u547D\u4EE4\uFF0C\u5982 GET mykey'"
                :autosize="false"
              />
              <div v-else class="editor-empty">{{ '\u70B9\u51FB\u5DE6\u4FA7\u8FDE\u63A5\uFF0C\u5F00\u59CB\u6267\u884C\u547D\u4EE4' }}</div>
            </div>

            <div class="result-pane">
              <div class="result-header">
                <span class="pane-label">{{ '\u7ED3\u679C' }}</span>
                <div class="result-meta">
                  <template v-if="activeTab?.info">
                    <NTag size="tiny" bordered type="info">v{{ activeTab.info.version }}</NTag>
                    <NTag size="tiny" bordered>{{ activeTab.info.used_memory }}</NTag>
                    <NTag size="tiny" bordered>{{ activeTab.info.connected_clients }} {{ '\u5BA2\u6237\u7AEF' }}</NTag>
                  </template>
                  <NTag v-if="activeTab?.keys.length" size="tiny" bordered type="warning">
                    {{ activeTab.keys.length }} keys
                  </NTag>
                  <NTag v-if="elapsedMs !== null" size="tiny" bordered type="success">{{ elapsedMs }} ms</NTag>
                </div>
              </div>
              <div class="result-body">
                <NInput
                  v-if="activeTab?.result"
                  v-model:value="activeTab.result"
                  type="textarea"
                  readonly
                  class="result-text"
                  :autosize="false"
                />
                <div v-else class="result-empty">
                  {{ activeTab ? '\u70B9\u51FB\u5DE6\u4FA7 DB \u6D4F\u89C8 Keys\uFF0C\u53CC\u51FB Key \u6309\u7C7B\u578B\u81EA\u52A8\u8BFB\u53D6' : '\u6682\u65E0\u6267\u884C\u7ED3\u679C' }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <NewConnectionWizard v-model:show="showWizard" :editing="wizardEditing" @save="saveWizard" />
  </WorkspaceLayout>
</template>

<style scoped>
.editor-panel {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.conn-tabs {
  flex-shrink: 0;
  padding: 0 12px;
  border-bottom: 1px solid var(--n-border-color);
}

.workspace {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.editor-toolbar {
  display: flex;
  align-items: center;
  padding: 8px 16px;
  border-bottom: 1px solid var(--n-border-color);
  flex-shrink: 0;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.shortcut-hint {
  font-size: 11px;
  color: #9ca3af;
  margin-left: 8px;
}

.split-editor {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.cmd-pane {
  flex: 0 0 38%;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--n-border-color);
  overflow: hidden;
}

.result-pane {
  flex: 1 1 0;
  min-height: 140px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--xb-surface-inset);
}

.pane-label-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px 4px;
  flex-shrink: 0;
}

.pane-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #9ca3af;
}

.cmd-editor {
  flex: 1 1 0;
  min-height: 0;
  padding: 0 12px 8px;
}

.cmd-editor :deep(textarea) {
  height: 100% !important;
  min-height: 80px;
  font-family: 'Cascadia Code', 'JetBrains Mono', Consolas, monospace;
  font-size: 13px;
  line-height: 1.5;
}

.result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--n-border-color);
  background: var(--xb-surface);
}

.result-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.result-body {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  padding: 8px 12px 12px;
  display: flex;
  flex-direction: column;
}

.result-text {
  flex: 1 1 0;
  min-height: 0;
}

.result-text :deep(textarea) {
  height: 100% !important;
  min-height: 80px;
  font-family: 'Cascadia Code', 'JetBrains Mono', Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.result-empty {
  flex: 1 1 0;
  min-height: 80px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #9ca3af;
  font-size: 13px;
  background: var(--xb-surface);
  border: 1px dashed var(--n-border-color);
  border-radius: 8px;
}
</style>
