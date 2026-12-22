<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  CameraOutline,
  CheckmarkCircle,
  CheckmarkCircleOutline,
  ChevronForwardOutline,
  CloseOutline,
  CloudOutline,
  DesktopOutline,
  KeyOutline,
  LogoApple,
  LogoTux,
  LogoWindows,
  LogOutOutline,
  PhonePortraitOutline,
  RefreshOutline,
  SettingsOutline,
  TimeOutline,
  TrashOutline,
} from '@vicons/ionicons5'
import { NButton, NIcon, NInput, NModal, useMessage } from 'naive-ui'
import {
  cloudNotesPull,
  cloudUploadImage,
  type CloudDevice,
  type CloudNote,
} from '@/api'
import { useCloudStore } from '@/stores/cloud'
import { useSessionsStore } from '@/stores/sessions'
import { useSettingsStore } from '@/stores/settings'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [boolean]; logout: [] }>()

const cloud = useCloudStore()
const sessions = useSessionsStore()
const settingsStore = useSettingsStore()
const message = useMessage()
const noteBytes = ref(0)
const imageBytes = ref(0)
const configBytes = ref(0)
const nav = ref<'data' | 'devices' | 'logs' | 'settings'>('data')
const pwdOpen = ref(false)
const pwd = ref('')
const pwd2 = ref('')
const pwdBusy = ref(false)
const delOpen = ref(false)
const delBusy = ref(false)
const kickTarget = ref<CloudDevice | null>(null)
const kickBusy = ref(false)
const modeTarget = ref<'offline' | 'cloud' | null>(null)
const logoutOpen = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarBusy = ref(false)

function confirmLogout() {
  logoutOpen.value = false
  emit('logout')
}

function cropAvatar(file: File, size = 256): Promise<{ dataUrl: string; b64: string; mime: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('无法初始化画布')
        const side = Math.min(img.width, img.height)
        const sx = (img.width - side) / 2
        const sy = (img.height - side) / 2
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)
        const mime = 'image/jpeg'
        const dataUrl = canvas.toDataURL(mime, 0.86)
        const comma = dataUrl.indexOf(',')
        resolve({ dataUrl, b64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl, mime })
      } catch (err) {
        reject(err)
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('无法读取该图片'))
    }
    img.src = url
  })
}

async function onPickAvatar(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    message.warning('请选择图片文件')
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    message.warning('图片不能超过 10MB')
    return
  }
  avatarBusy.value = true
  try {
    const { dataUrl, b64, mime } = await cropAvatar(file, 256)
    let finalUrl = dataUrl
    try {
      finalUrl = await cloudUploadImage(`avatar-${cloud.user?.id || 'u'}.jpg`, mime, b64)
    } catch {
      /* 图床不可用时回退到本地压缩后的 Data URL */
    }
    cloud.setAvatar(finalUrl)
    message.success('头像已更新')
  } catch (e) {
    message.error(e instanceof Error ? e.message : String(e))
  } finally {
    avatarBusy.value = false
  }
}

const email = computed(() => cloud.user?.username || '')
const nick = computed(() => cloud.user?.nickname || email.value.split('@')[0] || '用户')
const initial = computed(() => nick.value.slice(0, 1).toUpperCase())
const devUsedCount = computed(
  () => sessions.mysqlProfiles.length + sessions.extraProfiles.length + sessions.redisProfiles.length,
)
const opsUsedCount = computed(() => sessions.ftpProfiles.length)

const navItems = [
  { key: 'data' as const, label: '数据管理', icon: CloudOutline },
  { key: 'devices' as const, label: '登录设备', icon: PhonePortraitOutline },
  { key: 'logs' as const, label: '登录日志', icon: TimeOutline },
  { key: 'settings' as const, label: '账号设置', icon: SettingsOutline },
]

function loginActionMeta(action: string) {
  switch (action) {
    case 'register':
      return { label: '注册登录', cls: 'is-login' }
    case 'logout':
      return { label: '退出登录', cls: 'is-logout' }
    case 'kick':
      return { label: '踢出设备', cls: 'is-kick' }
    default:
      return { label: '密码登录', cls: 'is-login' }
  }
}

let openRefreshTimer = 0
watch(
  () => props.show,
  (show) => {
    window.clearTimeout(openRefreshTimer)
    if (show) {
      openRefreshTimer = window.setTimeout(() => {
        if (!props.show) return
        void cloud.refreshUser()
        if (nav.value === 'data') void refreshUsage()
        if (nav.value === 'devices') void cloud.loadDevices()
        if (nav.value === 'logs') void cloud.loadLoginLogs()
      }, 60)
    }
  },
)

watch(nav, (value) => {
  if (!props.show) return
  if (value === 'devices') void cloud.loadDevices()
  if (value === 'logs') void cloud.loadLoginLogs()
  if (value === 'data') void refreshUsage()
})

const connectionBytes = computed(() => {
  try {
    return new Blob([JSON.stringify(sessions.dumpAllProfiles())]).size
  } catch {
    return 0
  }
})

function utf8Bytes(text: string) {
  return new Blob([text]).size
}

async function refreshUsage() {
  // 1. 读取云笔记（优先云端，回退本地缓存），并拆分出内嵌 base64 图片体积
  let notes: CloudNote[] = []
  const token = cloud.user?.token
  if (token && cloud.dataMode === 'cloud') {
    try {
      notes = await cloudNotesPull(token)
    } catch {
      notes = []
    }
  }
  if (!notes.length) {
    try {
      const raw = localStorage.getItem(`xb-cloud-notes:${cloud.user?.id || 'local'}`)
      const parsed = raw ? (JSON.parse(raw) as CloudNote[]) : []
      if (Array.isArray(parsed)) notes = parsed
    } catch {
      notes = []
    }
  }
  let notesSize = 0
  let embeddedImgSize = 0
  const dataImgRe = /data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)/gi
  for (const item of notes) {
    if (item.deleted) continue
    const content = item.content || ''
    let match: RegExpExecArray | null
    dataImgRe.lastIndex = 0
    while ((match = dataImgRe.exec(content)) !== null) {
      embeddedImgSize += Math.floor((match[1].length * 3) / 4)
    }
    const stripped = content.replace(dataImgRe, '')
    notesSize += utf8Bytes(`${item.title || ''}\n${stripped}`)
  }
  noteBytes.value = notesSize

  // 2. 统计图床历史图片体积 + 笔记内嵌图片体积
  let bedSize = 0
  try {
    const rawBed = localStorage.getItem('xb-image-bed')
    const bed = rawBed ? (JSON.parse(rawBed) as Array<{ size?: number }>) : []
    if (Array.isArray(bed)) {
      bedSize = bed.reduce((sum, item) => sum + (Number(item?.size) || 0), 0)
    }
  } catch {
    bedSize = 0
  }
  imageBytes.value = bedSize + embeddedImgSize

  // 3. 统计配置体积（应用设置 + 部署配置 + 接口集合）
  let cfgSize = 0
  try {
    cfgSize += utf8Bytes(JSON.stringify(settingsStore.settings || {}))
    for (const key of ['xb-ssh-deploy-v1', 'xb-api-collections-v1', 'xb-api-saved-v1']) {
      const val = localStorage.getItem(key)
      if (val) cfgSize += utf8Bytes(val)
    }
  } catch {
    /* ignore */
  }
  configBytes.value = cfgSize
}

const usageSlices = computed(() => {
  const conn = connectionBytes.value
  const notes = noteBytes.value
  const images = imageBytes.value
  const cfg = configBytes.value
  return [
    { key: 'conn', label: '连接', color: '#3b82f6', bytes: conn },
    { key: 'notes', label: '云笔记', color: '#8b5cf6', bytes: notes },
    { key: 'images', label: '图片', color: '#06b6d4', bytes: images },
    { key: 'cfg', label: '配置', color: '#ec4899', bytes: cfg },
  ]
})

const donut = computed(() => {
  const total = Math.max(1, usageSlices.value.reduce((sum, item) => sum + item.bytes, 0))
  const radius = 52
  const circ = 2 * Math.PI * radius
  let offset = 0
  return usageSlices.value.map((item) => {
    const len = (item.bytes / total) * circ
    const slice = { ...item, radius, circ, dash: `${len} ${circ}`, offset: -offset }
    offset += len
    return slice
  })
})

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`
}

const syncSecret = ref('')
const syncRepeat = ref('')
function clearSyncFields() {
  syncSecret.value = ''
  syncRepeat.value = ''
}
watch([() => props.show, () => cloud.user?.id, nav], clearSyncFields)
async function syncConnections() {
  if (syncSecret.value !== syncRepeat.value) return message.warning('两次口令不一致')
  try {
    await cloud.syncAll(syncSecret.value || undefined)
    message.success('连接同步完成')
  } catch (e) {
    message.warning(String(e))
  } finally {
    clearSyncFields()
  }
}

function askMode(next: 'offline' | 'cloud') {
  if (cloud.dataMode === next) return
  modeTarget.value = next
}

async function confirmMode() {
  if (!modeTarget.value) return
  const next = modeTarget.value
  cloud.setDataMode(next)
  modeTarget.value = null
  if (next === 'cloud' && cloud.loggedIn) {
    try {
      await cloud.syncAll()
    } catch (e) {
      message.warning(`已切换为云端数据，同步未完成：${String(e)}`)
      return
    }
  }
  message.success(next === 'cloud' ? '已切换为云端数据' : '已切换为离线数据')
}

function openPwd() {
  pwd.value = ''
  pwd2.value = ''
  pwdOpen.value = true
}

async function submitPwd() {
  if (pwd.value.trim().length < 8) {
    message.error('密码至少 8 位字母、数字或特殊字符组合')
    return
  }
  if (pwd.value !== pwd2.value) {
    message.error('两次输入的密码不一致')
    return
  }
  pwdBusy.value = true
  try {
    await cloud.changePassword(pwd.value)
    pwdOpen.value = false
    message.success('密码已修改，其他设备需要重新登录')
  } catch (e) {
    message.error(String(e))
  } finally {
    pwdBusy.value = false
  }
}

function deviceIcon(platform: string) {
  if (platform === 'mac') return LogoApple
  if (platform === 'windows') return LogoWindows
  if (platform === 'linux') return LogoTux
  return DesktopOutline
}

function openKick(item: CloudDevice) {
  kickTarget.value = item
}

async function confirmKick() {
  const item = kickTarget.value
  if (!item) return
  kickBusy.value = true
  try {
    const current = await cloud.revokeDevice(item.id)
    kickTarget.value = null
    if (current) {
      emit('update:show', false)
      message.success('已退出当前设备')
    } else {
      message.success(`已将「${item.name}」退出登录`)
    }
  } catch (e) {
    message.error(String(e))
  } finally {
    kickBusy.value = false
  }
}

async function submitDelete() {
  delBusy.value = true
  try {
    await cloud.deleteAccount()
    delOpen.value = false
    emit('update:show', false)
    message.success('账号已删除')
  } catch (e) {
    message.error(String(e))
  } finally {
    delBusy.value = false
  }
}

</script>

<template>
  <NModal :show="props.show" :auto-focus="false" :trap-focus="false" :z-index="4400" @update:show="emit('update:show', $event)">
    <div class="center-win">
      <header class="center-hero">
        <button
          type="button"
          class="avatar lg avatar-btn"
          :disabled="avatarBusy"
          title="点击更换头像"
          @click="avatarInput?.click()"
        >
          <img v-if="cloud.avatar" :src="cloud.avatar" alt="" class="avatar-img" />
          <span v-else>{{ initial }}</span>
          <span class="avatar-mask" :class="{ show: avatarBusy }">
            <NIcon :size="18"><CameraOutline /></NIcon>
          </span>
        </button>
        <input ref="avatarInput" type="file" accept="image/*" hidden @change="onPickAvatar" />
        <div class="hero-meta">
          <div class="hero-name-row">
            <strong>{{ nick }}</strong>
            <span class="edition-pill">免费版</span>
          </div>
          <span>{{ email }}</span>
        </div>
        <button type="button" class="hero-out" title="关闭" @click="emit('update:show', false)">
          <NIcon :size="18"><CloseOutline /></NIcon>
        </button>
      </header>
      <div class="center-body">
        <aside>
          <button
            v-for="item in navItems"
            :key="item.key"
            type="button"
            :class="{ on: nav === item.key }"
            @click="nav = item.key"
          >
            <NIcon :size="16"><component :is="item.icon" /></NIcon>
            {{ item.label }}
          </button>
          <button type="button" class="nav-logout" @click="logoutOpen = true">
            <NIcon :size="16"><LogOutOutline /></NIcon>
            退出登录
          </button>
        </aside>
        <section v-if="nav === 'data'" class="pane data-pane">
          <div class="edition-banner">
            <h3>Xboard Free</h3>
            <p>开发连接、运维连接和内网穿透数量不限，无需购买或激活。</p>
            <p>已保存 {{ devUsedCount }} 个开发连接，{{ opsUsedCount }} 个运维连接。</p>
          </div>
          <h4 class="quiet">数据模式</h4>
          <button type="button" class="mode-card" :class="{ on: cloud.dataMode === 'offline' }" @click="askMode('offline')">
            <div>
              <strong>离线数据</strong>
              <p>数据将不会上传到云端，您仅可以在当前设备访问和编辑这些数据（包括未登录状态）。</p>
            </div>
            <NIcon v-if="cloud.dataMode === 'offline'" :size="22" class="gold"><CheckmarkCircleOutline /></NIcon>
          </button>
          <button type="button" class="mode-card" :class="{ on: cloud.dataMode === 'cloud' }" @click="askMode('cloud')">
            <div>
              <strong>云端数据</strong>
              <p>登录同一账号可同步云笔记。同步连接还需在各设备输入相同的独立口令。</p>
            </div>
            <NIcon v-if="cloud.dataMode === 'cloud'" :size="22" class="gold"><CheckmarkCircleOutline /></NIcon>
          </button>
          <section v-if="cloud.loggedIn && cloud.dataMode === 'cloud'" style="display:grid;gap:8px;margin:16px 0">
            <strong>连接加密同步</strong>
            <small>首次同步会加密迁移云端已有凭据。请设置独立口令并妥善保管，各设备使用同一口令，忘记后无法从云端找回。此设备会保存受本机密钥保护的同步密钥。</small>
            <NInput type="password" v-model:value="syncSecret" placeholder="同步口令（至少 12 位，已设置可留空）" />
            <NInput v-if="syncSecret" type="password" v-model:value="syncRepeat" placeholder="再次输入同步口令" />
            <NButton :loading="cloud.busy" @click="syncConnections">同步连接</NButton>
            <small role="status">{{ cloud.syncStatus }}</small>
          </section>
          <div class="usage-head">
            <h4 class="quiet">数据用量估算</h4>
          </div>
          <div class="usage-box">
            <svg class="donut" viewBox="0 0 160 160" aria-hidden="true">
              <circle cx="80" cy="80" r="52" fill="none" stroke="var(--xb-surface-inset)" stroke-width="32" />
              <circle
                v-for="item in donut.filter((slice) => slice.bytes > 0)"
                :key="item.key"
                cx="80"
                cy="80"
                :r="item.radius"
                fill="none"
                :stroke="item.color"
                stroke-width="32"
                stroke-linecap="butt"
                :stroke-dasharray="item.dash"
                :stroke-dashoffset="item.offset"
                transform="rotate(-90 80 80)"
              />
            </svg>
            <ul class="usage-legend">
              <li v-for="item in usageSlices" :key="item.key">
                <i :style="{ background: item.color }" />
                <span>{{ item.label }} {{ formatBytes(item.bytes) }}</span>
              </li>
            </ul>
          </div>
        </section>
        <section v-else-if="nav === 'devices'" class="pane">
          <h4>我的设备</h4>
          <div class="device-list">
            <div
              v-for="item in cloud.devices"
              :key="item.id"
              class="device-card"
              :class="{ current: item.current }"
            >
              <span class="os-ico">
                <NIcon :size="22"><component :is="deviceIcon(item.platform)" /></NIcon>
              </span>
              <div>
                <strong>{{ item.name }}</strong>
                <p>
                  {{ item.current ? '当前设备' : item.last_seen ? `最近活跃 ${item.last_seen}` : '已登录' }}
                  <template v-if="item.ip"> · {{ item.ip }}</template>
                  <template v-if="item.location"> · {{ item.location }}</template>
                </p>
              </div>
              <NIcon v-if="item.current" :size="20" class="ok"><CheckmarkCircle /></NIcon>
              <button
                v-else
                type="button"
                class="device-kick-btn"
                @click="openKick(item)"
              >
                <NIcon :size="14"><LogOutOutline /></NIcon>
                退出
              </button>
            </div>
            <p v-if="!cloud.devices.length" class="lead">暂无登录设备</p>
          </div>
        </section>
        <section v-else-if="nav === 'logs'" class="pane">
          <div class="pane-head-row">
            <h4>登录日志</h4>
            <button
              type="button"
              class="pane-refresh-btn"
              :disabled="cloud.loginLogsLoading"
              @click="cloud.loadLoginLogs()"
            >
              <NIcon :size="14" :class="{ spin: cloud.loginLogsLoading }"><RefreshOutline /></NIcon>
              刷新
            </button>
          </div>
          <div class="log-list">
            <div v-for="item in cloud.loginLogs" :key="item.id" class="log-card">
              <span class="os-ico">
                <NIcon :size="20"><component :is="deviceIcon(item.platform)" /></NIcon>
              </span>
              <div class="log-main">
                <div class="log-top">
                  <strong>{{ item.device_name }}</strong>
                  <span class="log-tag" :class="loginActionMeta(item.action).cls">
                    {{ loginActionMeta(item.action).label }}
                  </span>
                </div>
                <p>
                  <span>{{ item.created_at }}</span>
                  <template v-if="item.ip"> · {{ item.ip }}</template>
                  <template v-if="item.location"> · {{ item.location }}</template>
                </p>
              </div>
            </div>
            <p v-if="!cloud.loginLogsLoading && !cloud.loginLogs.length" class="lead">暂无登录日志</p>
          </div>
        </section>
        <section v-else class="pane">
          <h4>账号安全</h4>
          <div class="set-list">
            <button type="button" class="set-item" @click="openPwd">
              <NIcon :size="18"><KeyOutline /></NIcon>
              <span>修改密码</span>
              <NIcon :size="16" class="chev"><ChevronForwardOutline /></NIcon>
            </button>
            <button type="button" class="set-item danger" @click="delOpen = true">
              <NIcon :size="18"><TrashOutline /></NIcon>
              <span>删除账号</span>
              <NIcon :size="16" class="chev"><ChevronForwardOutline /></NIcon>
            </button>
          </div>
        </section>
      </div>
    </div>
  </NModal>

  <NModal v-model:show="pwdOpen" :auto-focus="false" :trap-focus="false" :z-index="4600">
    <div class="account-dialog pwd-win">
      <button type="button" class="pwd-close" @click="pwdOpen = false">
        <NIcon :size="18"><CloseOutline /></NIcon>
      </button>
      <header class="dialog-title">修改密码</header>
      <label class="pwd-label">新密码</label>
      <NInput v-model:value="pwd" type="password" show-password-on="click" placeholder="至少8位字母、数字或特殊字符组合" size="large" />
      <label class="pwd-label">确认新密码</label>
      <NInput v-model:value="pwd2" type="password" show-password-on="click" placeholder="再次输入新密码" size="large" />
      <NButton type="primary" block size="large" :loading="pwdBusy" class="submit-btn" @click="submitPwd">提交</NButton>
      <p class="pwd-warn">* 修改密码后其他设备均需要使用新密码重新登录。</p>
    </div>
  </NModal>

  <NModal v-model:show="delOpen" :auto-focus="false" :trap-focus="false" :z-index="4600">
    <div class="account-dialog pwd-win">
      <button type="button" class="pwd-close" @click="delOpen = false">
        <NIcon :size="18"><CloseOutline /></NIcon>
      </button>
      <header class="dialog-title">删除账号</header>
      <p class="dialog-note">删除后无法恢复。云端保存的连接同步数据会被清除，本地连接不受影响。</p>
      <NButton type="error" block size="large" :loading="delBusy" @click="submitDelete">确认删除</NButton>
    </div>
  </NModal>

  <NModal :show="Boolean(modeTarget)" :auto-focus="false" :trap-focus="false" :z-index="4600" @update:show="modeTarget = $event ? modeTarget : null">
    <div class="kick-win">
      <p>离线数据和云端数据独立不互通，切换数据模式将会丢失当前未保存的修改，是否确定要切换？</p>
      <div class="kick-actions">
        <button type="button" class="kick-cancel" @click="modeTarget = null">取消</button>
        <button type="button" class="kick-ok" @click="confirmMode">切换</button>
      </div>
    </div>
  </NModal>

  <NModal :show="Boolean(kickTarget)" :auto-focus="false" :trap-focus="false" :z-index="4600" @update:show="kickTarget = $event ? kickTarget : null">
    <div class="kick-win">
      <p>
        {{ kickTarget?.current ? '确定退出当前设备登录吗？退出后需要重新登录。' : `确定将「${kickTarget?.name}」退出登录吗？该设备需要重新登录后才能继续使用。` }}
      </p>
      <div class="kick-actions">
        <button type="button" class="kick-cancel" @click="kickTarget = null">取消</button>
        <button type="button" class="kick-ok" :disabled="kickBusy" @click="confirmKick">退出</button>
      </div>
    </div>
  </NModal>

  <NModal v-model:show="logoutOpen" :auto-focus="false" :trap-focus="false" :z-index="4600">
    <div class="kick-win">
      <p>确定退出当前账号登录吗？退出后需要重新登录才能同步云端数据。</p>
      <div class="kick-actions">
        <button type="button" class="kick-cancel" @click="logoutOpen = false">取消</button>
        <button type="button" class="kick-ok" @click="confirmLogout">退出登录</button>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.center-win,
.account-dialog {
  background: var(--xb-surface, #fff);
  color: var(--xb-text, #111);
  box-shadow: var(--xb-shadow-lg);
}

.center-win {
  width: min(920px, 94vw);
  height: min(640px, 86vh);
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.center-hero {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 22px 24px 16px;
  border-bottom: 1px solid var(--xb-border);
}

.avatar.lg {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--xb-primary);
  color: var(--xb-on-primary);
  font-size: 20px;
  font-weight: 700;
  position: relative;
  overflow: hidden;
  padding: 0;
  border: 0;
  flex-shrink: 0;
}

.avatar-btn {
  cursor: pointer;
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.avatar-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.52);
  color: #fff;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.avatar-btn:hover .avatar-mask,
.avatar-mask.show {
  opacity: 1;
}

.hero-meta {
  min-width: 0;
  flex: 1;
}

.hero-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.edition-pill {
  background: var(--xb-surface-inset);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1.3;
  user-select: none;
}

.hero-meta strong {
  display: block;
  font-size: 16px;
}

.hero-meta span {
  font-size: 13px;
  color: var(--xb-text-muted);
}

.hero-out {
  border: 0;
  background: transparent;
  color: var(--xb-text-secondary);
  cursor: pointer;
  padding: 6px;
  border-radius: 8px;
}

.hero-out:hover {
  background: var(--xb-primary-soft);
}

.center-body {
  display: grid;
  grid-template-columns: 168px 1fr;
  min-height: 0;
  flex: 1;
}

aside {
  padding: 16px 10px;
  border-right: 1px solid var(--xb-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

aside button {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--xb-text-secondary);
  cursor: pointer;
  font-size: 13px;
  text-align: left;
}

aside button.on,
aside button:hover {
  background: var(--xb-primary-soft);
  color: var(--xb-text);
}

aside button.nav-logout:hover {
  background: rgba(239, 68, 68, 0.1);
  color: #dc2626;
}

.pane {
  padding: 20px 24px 16px;
  overflow: auto;
}

.pane h4 {
  margin: 0 0 12px;
  font-size: 14px;
}

.pane h4.quiet {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--xb-text-muted);
}

.lead {
  color: var(--xb-text-secondary);
  font-size: 13px;
  line-height: 1.6;
  margin: 0 0 14px;
}

.edition-banner {
  display: grid;
  gap: 6px;
  padding: 16px 18px;
  border: 1px solid var(--xb-border);
  border-radius: 10px;
  margin-bottom: 18px;
}

.edition-banner h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.edition-banner p {
  margin: 0;
  font-size: 13px;
  color: var(--xb-text-secondary);
}

.mode-card {
  display: flex;
  align-items: center;
  gap: 16px;
  width: 100%;
  margin-bottom: 12px;
  padding: 14px 16px;
  border: 1px solid var(--xb-border-soft);
  border-radius: 8px;
  background: var(--xb-surface);
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.mode-card strong {
  display: block;
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 4px;
  color: var(--xb-text);
}

.mode-card p {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--xb-text-muted);
}

.mode-card .gold {
  color: #f0b429;
  flex-shrink: 0;
}

.mode-card.on {
  border-color: #f0c14b;
}

.usage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 0 0;
}

.usage-head h4 {
  margin: 0;
}

.usage-box {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 72px;
  padding: 28px 8px 8px;
}

.donut {
  width: 168px;
  height: 168px;
  flex-shrink: 0;
}

.usage-legend {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 12px;
  font-size: 13px;
  color: var(--xb-text-secondary);
}

.usage-legend li {
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}

.usage-legend i {
  width: 10px;
  height: 10px;
  border-radius: 1px;
  flex-shrink: 0;
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.device-card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--xb-border-soft);
  border-radius: 8px;
  background: var(--xb-surface);
  color: inherit;
  text-align: left;
  box-sizing: border-box;
}

.device-card.current {
  border-color: var(--xb-border);
}

.device-kick-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--xb-border);
  border-radius: 7px;
  background: transparent;
  color: var(--xb-text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.device-kick-btn:hover {
  color: #d03050;
  border-color: rgba(208, 48, 80, 0.35);
  background: rgba(208, 48, 80, 0.06);
}

.device-card .os-ico {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  color: var(--xb-text-secondary);
}

.device-card div {
  flex: 1;
  min-width: 0;
}

.device-card p {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--xb-text-muted);
}

.device-card .ok {
  color: var(--xb-primary);
  flex-shrink: 0;
}

.pane-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.pane-head-row h4 {
  margin: 0;
}

.pane-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--xb-border);
  border-radius: 7px;
  background: transparent;
  color: var(--xb-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.pane-refresh-btn:hover:not(:disabled) {
  color: var(--xb-text);
  background: var(--xb-hover);
}

.pane-refresh-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.pane-refresh-btn .spin {
  animation: xb-spin 0.9s linear infinite;
}

@keyframes xb-spin {
  to {
    transform: rotate(360deg);
  }
}

.log-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.log-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border: 1px solid var(--xb-border-soft);
  border-radius: 8px;
  background: var(--xb-surface);
}

.log-card .os-ico {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  color: var(--xb-text-secondary);
  flex-shrink: 0;
}

.log-main {
  flex: 1;
  min-width: 0;
}

.log-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.log-top strong {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--xb-text);
}

.log-tag {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
}

.log-tag.is-login {
  color: #18a058;
  background: rgba(24, 160, 88, 0.1);
}

.log-tag.is-logout {
  color: var(--xb-text-muted);
  background: var(--xb-hover);
}

.log-tag.is-kick {
  color: #d03050;
  background: rgba(208, 48, 80, 0.1);
}

.log-main p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--xb-text-muted);
}

.kick-win {
  width: min(360px, 90vw);
  background: var(--xb-surface, #fff);
  color: var(--xb-text, #111);
  border-radius: 12px;
  padding: 22px 22px 16px;
  box-shadow: var(--xb-shadow-lg);
}

.kick-win p {
  margin: 0 0 18px;
  font-size: 14px;
  line-height: 1.6;
}

.kick-actions {
  display: flex;
  justify-content: flex-end;
  gap: 18px;
}

.kick-cancel,
.kick-ok {
  border: 0;
  background: transparent;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
}

.kick-cancel {
  color: var(--xb-primary);
}

.kick-ok {
  color: #e11d48;
}

.account-dialog {
  width: min(460px, 92vw);
  max-height: 86vh;
  overflow: auto;
  border-radius: 14px;
  padding: 22px 24px 20px;
}

.dialog-title {
  text-align: center;
  font-size: 16px;
  font-weight: 700;
  margin-bottom: 18px;
}

.pwd-win .submit-btn {
  margin-top: 14px;
}

.set-list {
  border: 1px solid var(--xb-border);
  border-radius: 10px;
  overflow: hidden;
}

.set-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 48px;
  padding: 0 14px;
  border: 0;
  border-bottom: 1px solid var(--xb-border);
  background: var(--xb-surface);
  color: inherit;
  cursor: pointer;
  font-size: 14px;
  text-align: left;
}

.set-item:last-child {
  border-bottom: 0;
}

.set-item span {
  flex: 1;
}

.set-item .chev {
  color: var(--xb-text-muted);
}

.set-item.danger {
  color: #e11d48;
}

.pwd-win {
  position: relative;
}

.pwd-close {
  position: absolute;
  top: 16px;
  right: 16px;
  border: 0;
  background: transparent;
  color: var(--xb-text-muted);
  cursor: pointer;
  padding: 4px;
}

.pwd-label {
  display: block;
  margin: 12px 0 6px;
  font-size: 13px;
}

.pwd-warn {
  margin: 12px 0 0;
  font-size: 12px;
  color: #e11d48;
}

.dialog-note {
  margin: 12px 0 16px;
  font-size: 12px;
  color: var(--xb-text-muted);
  line-height: 1.55;
}

@media (max-width: 820px) {
  .center-body {
    grid-template-columns: 1fr;
  }
}
</style>
