<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { FlashOutline, PersonOutline } from '@vicons/ionicons5'
import { NButton, NIcon, NInput, NModal, useMessage } from 'naive-ui'
import { useCloudStore } from '@/stores/cloud'
import AccountCenter from '@/components/AccountCenter.vue'
import TermsModal from '@/components/TermsModal.vue'

defineProps<{ compact?: boolean }>()

const cloud = useCloudStore()
const message = useMessage()
watch(() => cloud.syncStatus, status => {
  // 未设置同步口令时只在账号中心展示状态，避免每次启动都弹窗。
  if (status === '连接仅保存在本机，请在账号中心的数据模式中设置同步口令') return
  if (status && !status.startsWith('已加密同步') && !status.startsWith('正在同步')) {
    message.warning(status, { duration: 6000 })
  }
})
const authOpen = ref(false)
const centerOpen = ref(false)
const termsOpen = ref(false)
const tab = ref<'login' | 'register' | 'reset'>('login')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
// prod 联调也使用 Vite 开发服务器，不能只通过 DEV 区分。
const localRegistration = import.meta.env.DEV && import.meta.env.VITE_XB_REGISTER_MODE !== 'email'
const verifyOpen = ref(false)
const digits = ref(['', '', '', ''])
const sending = ref(false)
const countdown = ref(0)
let timer: number | null = null
const digitRefs = ref<HTMLInputElement[]>([])

const initial = computed(() => (cloud.user?.nickname || cloud.user?.username || '?').slice(0, 1).toUpperCase())
const verifyCode = computed(() => digits.value.join(''))
const title = computed(() => {
  if (tab.value === 'register') return '注册 Xboard 账户'
  if (tab.value === 'reset') return '重置密码'
  return '登录 Xboard 账户'
})

function clearTimer() {
  if (timer != null) {
    window.clearInterval(timer)
    timer = null
  }
}

function startCountdown(seconds = 40) {
  countdown.value = seconds
  clearTimer()
  timer = window.setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) clearTimer()
  }, 1000)
}

watch(tab, () => {
  confirmPassword.value = ''
  verifyOpen.value = false
  digits.value = ['', '', '', '']
})

watch(authOpen, (show) => {
  if (!show) {
    confirmPassword.value = ''
    password.value = ''
    verifyOpen.value = false
    digits.value = ['', '', '', '']
    clearTimer()
  }
})

onUnmounted(clearTimer)

function openAccount() {
  if (cloud.loggedIn) {
    centerOpen.value = true
    return
  }
  tab.value = 'login'
  authOpen.value = true
}

function isEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

async function submit() {
  if (cloud.busy || sending.value) return
  const name = username.value.trim()
  const pass = password.value
  if (tab.value === 'login') {
    if (!name || !pass) {
      message.warning('请输入邮箱和密码')
      return
    }
    try {
      await cloud.login(name, pass)
      password.value = ''
      authOpen.value = false
      message.success('登录成功')
    } catch (e) {
      message.error(String(e))
    }
    return
  }
  if (!isEmail(name)) {
    message.warning('请输入有效邮箱')
    return
  }
  if (pass.trim().length < 8) {
    message.warning('密码至少 8 位')
    return
  }
  if (tab.value === 'register' && localRegistration) {
    if (!confirmPassword.value || pass !== confirmPassword.value) {
      message.warning(confirmPassword.value ? '两次输入的密码不一致' : '请再次输入密码')
      return
    }
    try {
      await cloud.register(name, pass, { confirmPassword: confirmPassword.value })
      authOpen.value = false
      message.success('注册成功，已自动登录')
    } catch (e) {
      message.error(String(e))
    }
    return
  }
  await sendCode()
}

async function sendCode() {
  const purpose = tab.value
  if (purpose === 'login' || (purpose === 'register' && localRegistration) || sending.value) return
  const name = username.value.trim()
  sending.value = true
  try {
    await cloud.sendCode(name, purpose)
    if (!authOpen.value || tab.value !== purpose || username.value.trim() !== name) return
    digits.value = ['', '', '', '']
    verifyOpen.value = true
    startCountdown(60)
    message.success('验证码已发送，请查收邮箱')
    await nextTick()
    digitRefs.value[0]?.focus()
  } catch (e) {
    message.error(String(e))
  } finally {
    sending.value = false
  }
}

function setDigitEl(el: unknown, index: number) {
  const node = el as HTMLInputElement | null
  if (node) digitRefs.value[index] = node
}

function onDigit(index: number, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value.replace(/\D/g, '').slice(-1)
  digits.value[index] = value
  if (value && index < 3) digitRefs.value[index + 1]?.focus()
  if (digits.value.every((d) => d)) void finishVerify()
}

function onDigitKey(index: number, event: KeyboardEvent) {
  if (event.key === 'Backspace' && !digits.value[index] && index > 0) {
    digits.value[index - 1] = ''
    digitRefs.value[index - 1]?.focus()
  }
}

function onDigitPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text') || ''
  const nums = text.replace(/\D/g, '').slice(0, 4).split('')
  if (nums.length < 4) return
  event.preventDefault()
  digits.value = [nums[0], nums[1], nums[2], nums[3]]
  digitRefs.value[3]?.focus()
  void finishVerify()
}

async function finishVerify() {
  if (!verifyOpen.value || cloud.busy || tab.value === 'login') return
  const code = verifyCode.value
  if (code.length !== 4) {
    message.warning('请输入 4 位验证码')
    return
  }
  try {
    if (tab.value === 'register') {
      await cloud.register(username.value.trim(), password.value, { code })
      verifyOpen.value = false
      authOpen.value = false
      message.success('注册成功，已自动登录')
      return
    }
    await cloud.resetPassword(username.value.trim(), password.value, code)
    password.value = ''
    verifyOpen.value = false
    tab.value = 'login'
    message.success('密码已重置，请登录')
  } catch (e) {
    message.error(String(e))
  }
}

async function logout() {
  await cloud.logout()
  centerOpen.value = false
  message.success('已退出登录')
}
</script>

<template>
  <button
    type="button"
    class="account-btn"
    :class="{ on: cloud.loggedIn, compact }"
    :title="cloud.loggedIn ? cloud.user?.username : '登录以同步数据，本地连接无需登录'"
    @click="openAccount"
  >
    <span v-if="cloud.loggedIn" class="avatar-wrap">
      <span class="avatar">
        <img v-if="cloud.avatar" :src="cloud.avatar" alt="" class="avatar-img" />
        <template v-else>{{ initial }}</template>
      </span>
    </span>
    <span v-else class="avatar guest">
      <NIcon :size="18"><PersonOutline /></NIcon>
    </span>
    <span v-if="!compact" class="account-name">
      <span class="account-name-text">{{ cloud.loggedIn ? cloud.user?.nickname || cloud.user?.username : '未登录' }}</span>
    </span>
  </button>

  <NModal v-model:show="authOpen" :auto-focus="false" :trap-focus="false" :z-index="4200">
    <div class="auth-card">
      <button type="button" class="auth-close" @click="authOpen = false">×</button>
      <div v-if="tab !== 'reset'" class="auth-mark">
        <NIcon :size="22"><FlashOutline /></NIcon>
      </div>
      <h2>{{ title }}</h2>
      <p v-if="tab === 'login'" class="auth-hint">本地连接不限数量，无需登录。跨设备同步需配置自建后台。</p>

      <div class="auth-row">
        <label>邮箱</label>
        <button v-if="tab === 'register'" type="button" class="link" @click="tab = 'login'">已有账号？登录</button>
      </div>
      <NInput
        v-model:value="username"
        size="large"
        :placeholder="tab === 'login' ? '邮箱或用户名' : '请输入邮箱'"
        class="auth-input"
      />

      <label class="auth-label">密码</label>
      <NInput
        v-model:value="password"
        size="large"
        type="password"
        show-password-on="click"
        :placeholder="tab === 'login' ? '请输入密码' : '至少 8 位字母、数字或特殊字符组合'"
        class="auth-input"
        @keyup.enter="submit"
      />

      <template v-if="tab === 'register' && localRegistration">
        <label class="auth-label">确认密码</label>
        <NInput
          v-model:value="confirmPassword"
          size="large"
          type="password"
          show-password-on="click"
          placeholder="请再次输入密码"
          class="auth-input"
          :status="confirmPassword && password !== confirmPassword ? 'error' : undefined"
          @keyup.enter="submit"
        />
      </template>

      <NButton class="auth-submit" size="large" type="primary" block :loading="cloud.busy || sending" @click="submit">
        {{ tab === 'login' ? '登录' : tab === 'register' && localRegistration ? '注册' : '发送验证码' }}
      </NButton>

      <div v-if="tab === 'login'" class="auth-foot">
        <span>还没有账号？<button type="button" class="link" @click="tab = 'register'">注册</button></span>
        <button type="button" class="link" @click="tab = 'reset'">忘记密码</button>
      </div>
      <p v-else-if="tab === 'register'" class="auth-terms">
        注册账户即表示您同意我们的
        <a href="#" @click.prevent="termsOpen = true">《服务条款》</a>。
      </p>
      <p v-else class="auth-foot">
        <button type="button" class="link" @click="tab = 'login'">返回登录</button>
      </p>
    </div>
  </NModal>

  <NModal v-model:show="verifyOpen" :auto-focus="false" :trap-focus="false" :z-index="4300">
    <div class="verify-card">
      <button type="button" class="auth-close" @click="verifyOpen = false">×</button>
      <h3>验证您的电子邮箱</h3>
      <p class="verify-mail">{{ username.trim() }}</p>
      <div class="verify-digits">
        <input
          v-for="(_, index) in digits"
          :key="index"
          :ref="(el) => setDigitEl(el, index)"
          class="verify-box"
          maxlength="1"
          inputmode="numeric"
          autocomplete="one-time-code"
          :value="digits[index]"
          @input="onDigit(index, $event)"
          @keydown="onDigitKey(index, $event)"
          @paste="onDigitPaste"
        />
      </div>
      <button type="button" class="link resend" :disabled="countdown > 0 || sending" @click="sendCode">
        {{ countdown > 0 ? `${countdown}秒后重新发送` : '重新发送' }}
      </button>
    </div>
  </NModal>

  <AccountCenter v-model:show="centerOpen" @logout="logout" />
  <TermsModal v-model:show="termsOpen" />
</template>

<style scoped>
.account-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  border: 0;
  background: transparent;
  padding: 4px;
  cursor: pointer;
  border-radius: 10px;
  color: inherit;
}

.account-btn.compact {
  width: 40px;
  height: 40px;
  justify-content: center;
  padding: 0;
}

.account-btn:hover {
  background: var(--xb-primary-soft);
}

.avatar-wrap {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}

.account-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.account-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--xb-primary);
  color: var(--xb-on-primary);
  font-size: 13px;
  font-weight: 700;
  flex-shrink: 0;
}

.avatar.guest {
  background: var(--xb-primary-soft);
  color: var(--xb-text-secondary);
}

.avatar {
  overflow: hidden;
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.account-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.auth-card,
.verify-card {
  position: relative;
  background: var(--xb-surface);
  color: var(--xb-text);
  box-shadow: var(--xb-shadow-lg);
}

.auth-card {
  width: min(420px, 92vw);
  max-height: 92vh;
  overflow-y: auto;
  padding: 28px 32px 24px;
  border-radius: 14px;
}

.auth-close {
  position: absolute;
  top: 10px;
  right: 14px;
  border: 0;
  background: none;
  font-size: 22px;
  color: var(--xb-text-muted);
  cursor: pointer;
}

.auth-mark {
  width: 44px;
  height: 44px;
  margin: 4px auto 14px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--xb-primary);
  color: var(--xb-on-primary);
}

.auth-card h2 {
  margin: 0 0 22px;
  text-align: center;
  font-size: 18px;
  font-weight: 700;
}

.auth-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
}

.auth-label {
  display: block;
  margin: 14px 0 6px;
  font-size: 13px;
  font-weight: 600;
}

.auth-input {
  width: 100%;
}

.auth-submit {
  margin-top: 20px;
  height: 42px;
  font-weight: 650;
}

.auth-foot {
  display: flex;
  justify-content: space-between;
  margin-top: 16px;
  font-size: 13px;
  color: var(--xb-text-secondary);
}

.auth-hint {
  margin: 0 0 16px;
  color: var(--xb-text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.auth-terms {
  margin: 14px 0 0;
  font-size: 12px;
  color: var(--xb-text-muted);
  text-align: center;
}

.auth-terms a,
.link {
  border: 0;
  background: none;
  color: var(--xb-primary);
  font-weight: 650;
  cursor: pointer;
  padding: 0;
  text-decoration: none;
}

.link:disabled {
  cursor: default;
  opacity: 0.8;
}

.verify-card {
  width: min(360px, 90vw);
  padding: 36px 28px 28px;
  border-radius: 14px;
  text-align: center;
}

.verify-card h3 {
  margin: 0 0 8px;
  font-size: 18px;
}

.verify-mail {
  margin: 0 0 22px;
  font-size: 13px;
  color: var(--xb-text-muted);
}

.verify-digits {
  display: flex;
  justify-content: center;
  gap: 12px;
}

.verify-box {
  width: 52px;
  height: 52px;
  border: 1px solid var(--xb-border);
  border-radius: 10px;
  text-align: center;
  font-size: 22px;
  font-weight: 700;
  outline: none;
  background: var(--xb-surface);
  color: var(--xb-text);
}

.verify-box:focus {
  border-color: var(--xb-primary);
  box-shadow: 0 0 0 3px var(--xb-primary-soft);
}

.resend {
  margin-top: 18px;
  font-size: 13px;
}
</style>
