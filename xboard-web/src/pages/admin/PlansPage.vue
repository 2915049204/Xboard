<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { CopyOutlined, KeyOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons-vue'
import { message, type TablePaginationConfig } from 'ant-design-vue'
import { api } from '../../admin/api'
import { formatTime, type AdminPlan } from '../../admin/types'

interface AdminLicenseRow {
  id: number
  code: string
  planId: number
  planName: string
  planSlug: string
  durationDays: number | null
  isCustomDuration: boolean
  orderId: number | null
  status: 'unused' | 'used' | 'revoked' | string
  usedUserId: number | null
  usedUsername: string
  usedAt: string | null
  note: string
  createdAt: string | null
}

interface AdminLicenseResp {
  total: number
  allCount: number
  unusedCount: number
  usedCount: number
  revokedCount: number
  pageNo: number
  pageSize: number
  licenses: AdminLicenseRow[]
}

const activeTab = ref<'plans' | 'licenses'>('plans')

// ── 套餐管理 ────────────────────────────────────────────
const rows = ref<AdminPlan[]>([])
const loading = ref(false)
const error = ref('')
const formError = ref('')
const open = ref(false)
const busy = ref(false)
const editing = ref<AdminPlan | null>(null)
const form = reactive({
  slug: '',
  name: '',
  subtitle: '',
  price: 0,
  periodLabel: '',
  durationDays: null as number | null,
  deviceLimit: 1,
  storageMb: 100,
  devConnLimit: 0,
  opsConnLimit: 0,
  features: '',
  recommended: false,
  status: 'active',
  sortOrder: 0,
})

const columns = [
  { title: '套餐名称', dataIndex: 'name', key: 'name', width: 200 },
  { title: '价格', dataIndex: 'price', key: 'price', width: 100 },
  { title: '周期', dataIndex: 'periodLabel', key: 'period', width: 120 },
  { title: '开发连接', dataIndex: 'devConnLimit', key: 'devConnLimit', width: 100 },
  { title: '运维连接', dataIndex: 'opsConnLimit', key: 'opsConnLimit', width: 100 },
  { title: '设备数', dataIndex: 'deviceLimit', key: 'deviceLimit', width: 90 },
  { title: '云存储', dataIndex: 'storageMb', key: 'storageMb', width: 100 },
  { title: '状态', dataIndex: 'status', key: 'status', width: 90 },
  { title: '排序', dataIndex: 'sortOrder', key: 'sortOrder', width: 70 },
  { title: '操作', key: 'action', width: 170, fixed: 'right' as const },
]

const pagination = computed(() => ({
  defaultPageSize: 10,
  showSizeChanger: true,
  pageSizeOptions: ['10', '20', '50'],
  showTotal: (total: number) => `共 ${total} 条`,
}))

const paidPlans = computed(() => rows.value.filter((item) => item.slug !== 'free'))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await api<{ plans: AdminPlan[] }>('/api/admin/plans')
    rows.value = result.plans
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载失败'
  } finally {
    loading.value = false
  }
}

function create() {
  editing.value = null
  Object.assign(form, {
    slug: '',
    name: '',
    subtitle: '',
    price: 0,
    periodLabel: '',
    durationDays: null,
    deviceLimit: 1,
    storageMb: 100,
    devConnLimit: 0,
    opsConnLimit: 0,
    features: '',
    recommended: false,
    status: 'active',
    sortOrder: rows.value.length,
  })
  formError.value = ''
  open.value = true
}

function edit(item: AdminPlan) {
  editing.value = item
  Object.assign(form, {
    ...item,
    durationDays: item.durationDays == null ? null : item.durationDays,
    features: (item.features || []).join('\n'),
  })
  formError.value = ''
  open.value = true
}

function payload() {
  return {
    ...form,
    durationDays: form.durationDays == null ? null : Number(form.durationDays),
    features: String(form.features)
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean),
  }
}

async function save() {
  if (!form.slug.trim() || !form.name.trim()) {
    formError.value = '请填写套餐标识和名称'
    return
  }
  busy.value = true
  formError.value = ''
  try {
    if (editing.value) {
      await api(`/api/admin/plans/${editing.value.id}`, { method: 'PUT', body: payload() })
      message.success('套餐已更新')
    } else {
      await api('/api/admin/plans', { method: 'POST', body: payload() })
      message.success('套餐已创建')
    }
    open.value = false
    await load()
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    busy.value = false
  }
}

async function toggle(item: AdminPlan) {
  try {
    await api(`/api/admin/plans/${item.id}`, {
      method: 'PUT',
      body: { ...item, status: item.status === 'active' ? 'disabled' : 'active' },
    })
    message.success(item.status === 'active' ? '已下架' : '已上架')
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新失败')
  }
}

async function remove(item: AdminPlan) {
  try {
    await api(`/api/admin/plans/${item.id}`, { method: 'DELETE' })
    message.success('套餐已删除')
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除失败')
  }
}

// ── 激活码管理 ──────────────────────────────────────────
const licData = ref<AdminLicenseResp | null>(null)
const licLoading = ref(false)
const licError = ref('')
const licStatus = ref<'all' | 'unused' | 'used' | 'revoked'>('all')
const licPlanId = ref<number | undefined>(undefined)
const licQuery = ref('')
const licPageNo = ref(1)
const licPageSize = ref(20)

const licModalOpen = ref(false)
const licCreating = ref(false)
const licFormError = ref('')
const generatedCodes = ref<{ planName: string; codes: string[] } | null>(null)
const licForm = reactive({
  planId: undefined as number | undefined,
  durationMode: 'plan' as 'plan' | 'custom' | 'permanent',
  durationDays: 30,
  count: 1,
  note: '',
})

const QUICK_DAYS = [7, 15, 30, 90, 180, 365]

const selectedLicPlan = computed(() =>
  paidPlans.value.find((item) => item.id === licForm.planId) || null,
)

const licColumns = [
  { title: '激活码', dataIndex: 'code', key: 'code', width: 205 },
  { title: '对应套餐', dataIndex: 'planName', key: 'planName', width: 150 },
  { title: '有效时长', dataIndex: 'durationDays', key: 'duration', width: 130 },
  { title: '状态', dataIndex: 'status', key: 'status', width: 90 },
  { title: '来源', key: 'origin', width: 100 },
  { title: '兑换用户', dataIndex: 'usedUsername', key: 'usedUser', width: 160 },
  { title: '备注', dataIndex: 'note', key: 'note', ellipsis: true },
  { title: '创建时间', dataIndex: 'createdAt', key: 'createdAt', width: 165 },
  { title: '操作', key: 'action', width: 165, fixed: 'right' as const },
]

const licPagination = computed<TablePaginationConfig>(() => ({
  current: licPageNo.value,
  pageSize: licPageSize.value,
  total: licData.value?.total || 0,
  showSizeChanger: true,
  pageSizeOptions: ['10', '20', '50', '100'],
  showQuickJumper: true,
  showTotal: (t) => `共 ${t} 条`,
}))

let licSeq = 0

async function loadLicenses() {
  const seq = ++licSeq
  licLoading.value = true
  licError.value = ''
  const query = new URLSearchParams({
    status: licStatus.value,
    p: String(licPageNo.value),
    pageSize: String(licPageSize.value),
  })
  if (licPlanId.value) query.set('planId', String(licPlanId.value))
  if (licQuery.value.trim()) query.set('q', licQuery.value.trim())
  try {
    const res = await api<AdminLicenseResp>(`/api/admin/licenses?${query}`)
    if (seq !== licSeq) return
    licData.value = res
  } catch (err) {
    if (seq !== licSeq) return
    licError.value = err instanceof Error ? err.message : '加载激活码失败'
  } finally {
    if (seq === licSeq) licLoading.value = false
  }
}

function onLicTableChange(pag: TablePaginationConfig) {
  licPageNo.value = pag.current || 1
  licPageSize.value = pag.pageSize || 20
  void loadLicenses()
}

function openCreateLicense() {
  const defaultPlan = paidPlans.value.find((p) => p.recommended) || paidPlans.value[0]
  licForm.planId = defaultPlan?.id
  licForm.durationMode = 'plan'
  licForm.durationDays = defaultPlan?.durationDays && defaultPlan.durationDays > 0 ? defaultPlan.durationDays : 30
  licForm.count = 1
  licForm.note = ''
  licFormError.value = ''
  licModalOpen.value = true
}

function planDurationText(plan: AdminPlan | null) {
  if (!plan) return '未选择'
  if (plan.durationDays == null || plan.durationDays <= 0) return '永久'
  return `${plan.durationDays} 天`
}

async function createLicenses() {
  if (!licForm.planId) {
    licFormError.value = '请选择套餐'
    return
  }
  if (licForm.durationMode === 'custom' && (!licForm.durationDays || licForm.durationDays < 1)) {
    licFormError.value = '自定义时长必须大于 0 天'
    return
  }
  licCreating.value = true
  licFormError.value = ''
  try {
    const res = await api<{ ok: boolean; count: number; planName: string; codes: string[] }>(
      '/api/admin/licenses',
      {
        method: 'POST',
        body: {
          planId: licForm.planId,
          durationMode: licForm.durationMode,
          durationDays: licForm.durationMode === 'custom' ? licForm.durationDays : undefined,
          count: licForm.count,
          note: licForm.note,
        },
      },
    )
    licModalOpen.value = false
    generatedCodes.value = { planName: res.planName, codes: res.codes }
    message.success(`已成功生成 ${res.count} 个激活码`)
    licPageNo.value = 1
    await loadLicenses()
  } catch (err) {
    licFormError.value = err instanceof Error ? err.message : '生成失败'
  } finally {
    licCreating.value = false
  }
}

async function copyText(text: string, label = '激活码已复制') {
  try {
    await navigator.clipboard.writeText(text)
    message.success(label)
  } catch {
    message.error('复制失败，请手动选中复制')
  }
}

async function revokeLicense(item: AdminLicenseRow) {
  try {
    await api(`/api/admin/licenses/${item.id}/revoke`, { method: 'POST' })
    message.success('激活码已作废')
    await loadLicenses()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '作废失败')
  }
}

async function deleteLicense(item: AdminLicenseRow) {
  try {
    await api(`/api/admin/licenses/${item.id}`, { method: 'DELETE' })
    message.success('激活码已删除')
    await loadLicenses()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除失败')
  }
}

watch([licStatus, licPlanId], () => {
  licPageNo.value = 1
  if (activeTab.value === 'licenses') void loadLicenses()
})

watch(activeTab, (tab) => {
  if (tab === 'licenses' && !licData.value) {
    void loadLicenses()
  }
})

onMounted(load)
</script>

<template>
  <div class="adm-page-stack">
    <a-card :bordered="false" :body-style="{ padding: '4px 20px 0' }">
      <a-tabs v-model:activeKey="activeTab" style="margin-bottom: -16px">
        <a-tab-pane key="plans" tab="套餐列表" />
        <a-tab-pane key="licenses">
          <template #tab>
            <span>
              <KeyOutlined style="margin-right: 6px" />
              激活码管理
            </span>
          </template>
        </a-tab-pane>
      </a-tabs>
    </a-card>

    <!-- Tab 1: 套餐列表 -->
    <template v-if="activeTab === 'plans'">
      <a-card :bordered="false" class="adm-toolbar-card">
        <div class="adm-toolbar-row">
          <span class="adm-sub-text">此处保留原有套餐记录。Xboard Free 不使用套餐额度，访客和登录用户均可不限量创建连接。</span>
          <a-space>
            <a-button :loading="loading" @click="load">
              <template #icon><ReloadOutlined /></template>
              刷新
            </a-button>
            <a-button type="primary" @click="create">
              <template #icon><PlusOutlined /></template>
              新建套餐
            </a-button>
          </a-space>
        </div>
      </a-card>

      <a-alert v-if="error" :message="error" type="error" show-icon />

      <a-card :bordered="false">
        <a-table
          :columns="columns"
          :data-source="rows"
          :loading="loading"
          :pagination="pagination"
          :scroll="{ x: 1120 }"
          row-key="id"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'name'">
              <a-space :size="6">
                <strong>{{ record.name }}</strong>
                <a-tag v-if="record.recommended" color="gold">推荐</a-tag>
              </a-space>
              <div class="adm-sub-text adm-mono">{{ record.slug }}</div>
            </template>
            <template v-else-if="column.key === 'price'">
              <strong>¥{{ record.price }}</strong>
            </template>
            <template v-else-if="column.key === 'period'">
              {{ record.periodLabel || (record.durationDays == null ? '永久' : `${record.durationDays} 天`) }}
            </template>
            <template v-else-if="column.key === 'devConnLimit'">
              <a-tag :color="record.devConnLimit > 0 ? 'blue' : 'green'">
                {{ record.devConnLimit > 0 ? `${record.devConnLimit} 个` : '不限' }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'opsConnLimit'">
              <a-tag :color="record.opsConnLimit > 0 ? 'blue' : 'green'">
                {{ record.opsConnLimit > 0 ? `${record.opsConnLimit} 个` : '不限' }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'deviceLimit'">
              {{ record.deviceLimit ? record.deviceLimit + ' 台' : '不限' }}
            </template>
            <template v-else-if="column.key === 'storageMb'">
              {{ record.storageMb === 0 ? '不限' : record.storageMb >= 1024 ? `${(record.storageMb / 1024).toFixed(record.storageMb % 1024 === 0 ? 0 : 1)} GB` : `${record.storageMb} MB` }}
            </template>
            <template v-else-if="column.key === 'status'">
              <a-tag :color="record.status === 'active' ? 'success' : 'default'">
                {{ record.status === 'active' ? '上架' : '下架' }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'action'">
              <a-space :size="4">
                <a-button type="link" size="small" @click="toggle(record)">{{ record.status === 'active' ? '下架' : '上架' }}</a-button>
                <a-button type="link" size="small" @click="edit(record)">编辑</a-button>
                <a-popconfirm :title="`确定删除套餐「${record.name}」吗？`" @confirm="remove(record)">
                  <a-button type="link" size="small" danger>删除</a-button>
                </a-popconfirm>
              </a-space>
            </template>
          </template>
        </a-table>
      </a-card>
    </template>

    <!-- Tab 2: 激活码管理 -->
    <template v-else>
      <a-row v-if="licData" :gutter="[16, 16]">
        <a-col :xs="12" :md="6">
          <a-card :bordered="false">
            <a-statistic title="激活码总数" :value="licData.allCount" />
          </a-card>
        </a-col>
        <a-col :xs="12" :md="6">
          <a-card :bordered="false">
            <a-statistic title="未使用" :value="licData.unusedCount" :value-style="{ color: '#1677ff' }" />
          </a-card>
        </a-col>
        <a-col :xs="12" :md="6">
          <a-card :bordered="false">
            <a-statistic title="已兑换" :value="licData.usedCount" :value-style="{ color: '#16a34a' }" />
          </a-card>
        </a-col>
        <a-col :xs="12" :md="6">
          <a-card :bordered="false">
            <a-statistic title="已作废" :value="licData.revokedCount" :value-style="{ color: '#9ca3af' }" />
          </a-card>
        </a-col>
      </a-row>

      <a-alert
        v-if="generatedCodes"
        type="success"
        show-icon
        closable
        @close="generatedCodes = null"
      >
        <template #message>
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <span>已生成 {{ generatedCodes.codes.length }} 个「{{ generatedCodes.planName }}」激活码，可直接发给用户在客户端「兑换激活码」中激活</span>
            <a-button
              size="small"
              type="primary"
              @click="copyText(generatedCodes.codes.join('\n'), `已复制全部 ${generatedCodes.codes.length} 个激活码`)"
            >
              <template #icon><CopyOutlined /></template>
              一键复制全部
            </a-button>
          </div>
        </template>
        <template #description>
          <div class="adm-code-grid">
            <a-tag
              v-for="code in generatedCodes.codes"
              :key="code"
              color="blue"
              class="adm-mono adm-code-pill"
              @click="copyText(code)"
            >
              {{ code }}
            </a-tag>
          </div>
        </template>
      </a-alert>

      <a-card :bordered="false" class="adm-toolbar-card">
        <div class="adm-toolbar-row" style="flex-wrap: wrap; gap: 12px">
          <a-space wrap>
            <a-radio-group v-model:value="licStatus" button-style="solid">
              <a-radio-button value="all">全部</a-radio-button>
              <a-radio-button value="unused">未使用</a-radio-button>
              <a-radio-button value="used">已使用</a-radio-button>
              <a-radio-button value="revoked">已作废</a-radio-button>
            </a-radio-group>
            <a-select
              v-model:value="licPlanId"
              allow-clear
              placeholder="全部套餐"
              style="width: 170px"
            >
              <a-select-option v-for="p in paidPlans" :key="p.id" :value="p.id">
                {{ p.name }}
              </a-select-option>
            </a-select>
            <a-input
              v-model:value="licQuery"
              placeholder="搜索激活码 / 备注 / 用户"
              allow-clear
              style="width: 210px"
              @pressEnter="licPageNo = 1; loadLicenses()"
            />
            <a-button @click="licPageNo = 1; loadLicenses()">
              <template #icon><SearchOutlined /></template>
              搜索
            </a-button>
          </a-space>
          <a-space>
            <a-button :loading="licLoading" @click="loadLicenses">
              <template #icon><ReloadOutlined /></template>
              刷新
            </a-button>
            <a-button type="primary" @click="openCreateLicense">
              <template #icon><PlusOutlined /></template>
              新增激活码
            </a-button>
          </a-space>
        </div>
      </a-card>

      <a-alert v-if="licError" :message="licError" type="error" show-icon />

      <a-card :bordered="false">
        <a-table
          :columns="licColumns"
          :data-source="licData?.licenses || []"
          :loading="licLoading"
          :pagination="licPagination"
          :scroll="{ x: 1180 }"
          row-key="id"
          size="middle"
          @change="onLicTableChange"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'code'">
              <a-space :size="4">
                <span class="adm-mono" style="font-weight: 600">{{ record.code }}</span>
                <a-button type="text" size="small" @click="copyText(record.code)">
                  <template #icon><CopyOutlined /></template>
                </a-button>
              </a-space>
            </template>
            <template v-else-if="column.key === 'planName'">
              <strong>{{ record.planName || '-' }}</strong>
            </template>
            <template v-else-if="column.key === 'duration'">
              <a-tag :color="record.durationDays == null ? 'purple' : 'blue'">
                {{ record.durationDays == null ? '永久' : `${record.durationDays} 天` }}
              </a-tag>
              <a-tag v-if="record.isCustomDuration" color="orange" style="margin-left: 2px">自定义</a-tag>
            </template>
            <template v-else-if="column.key === 'status'">
              <a-tag v-if="record.status === 'unused'" color="processing">未使用</a-tag>
              <a-tag v-else-if="record.status === 'used'" color="success">已兑换</a-tag>
              <a-tag v-else color="default">已作废</a-tag>
            </template>
            <template v-else-if="column.key === 'origin'">
              <span class="adm-sub-text">{{ record.orderId ? `订单 #${record.orderId}` : '后台生成' }}</span>
            </template>
            <template v-else-if="column.key === 'usedUser'">
              <template v-if="record.usedUsername">
                <div>{{ record.usedUsername }}</div>
                <div class="adm-sub-text" style="font-size: 12px">{{ formatTime(record.usedAt) }}</div>
              </template>
              <span v-else class="adm-sub-text">—</span>
            </template>
            <template v-else-if="column.key === 'note'">
              <span>{{ record.note || '—' }}</span>
            </template>
            <template v-else-if="column.key === 'createdAt'">
              {{ formatTime(record.createdAt) }}
            </template>
            <template v-else-if="column.key === 'action'">
              <a-space :size="4">
                <a-button type="link" size="small" @click="copyText(record.code)">复制</a-button>
                <a-popconfirm
                  v-if="record.status === 'unused'"
                  title="确定作废该激活码吗？作废后无法再兑换。"
                  @confirm="revokeLicense(record)"
                >
                  <a-button type="link" size="small">作废</a-button>
                </a-popconfirm>
                <a-popconfirm
                  v-if="record.status !== 'used'"
                  title="确定永久删除该激活码记录吗？"
                  @confirm="deleteLicense(record)"
                >
                  <a-button type="link" size="small" danger>删除</a-button>
                </a-popconfirm>
              </a-space>
            </template>
          </template>
        </a-table>
      </a-card>
    </template>

    <!-- 弹窗：新建 / 编辑套餐 -->
    <a-modal
      v-model:open="open"
      :title="editing ? '编辑套餐' : '新建套餐'"
      :confirm-loading="busy"
      width="560px"
      ok-text="保存"
      @ok="save"
    >
      <a-alert v-if="formError" :message="formError" type="error" show-icon style="margin-bottom: 16px" />
      <a-form layout="vertical" :model="form">
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="标识" required>
              <a-input v-model:value="form.slug" placeholder="例如 year" :disabled="Boolean(editing)" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="名称" required>
              <a-input v-model:value="form.name" placeholder="年度会员" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-form-item label="副标题">
          <a-input v-model:value="form.subtitle" />
        </a-form-item>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="价格（元）" required>
              <a-input-number v-model:value="form.price" :min="0" :step="0.1" style="width: 100%" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="周期文案">
              <a-input v-model:value="form.periodLabel" placeholder="有效期1年" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="有效天数">
              <a-input-number v-model:value="form.durationDays" :min="0" placeholder="留空表示永久" style="width: 100%" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="排序">
              <a-input-number v-model:value="form.sortOrder" style="width: 100%" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="同时登录设备数">
              <a-input-number v-model:value="form.deviceLimit" :min="1" style="width: 100%" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="云存储 (MB)">
              <a-input-number v-model:value="form.storageMb" :min="0" style="width: 100%" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="开发连接数上限（0 = 不限）">
              <a-input-number v-model:value="form.devConnLimit" :min="0" style="width: 100%" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="运维连接数上限（0 = 不限）">
              <a-input-number v-model:value="form.opsConnLimit" :min="0" style="width: 100%" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-form-item label="权益说明（一行一项）">
          <a-textarea v-model:value="form.features" :rows="4" />
        </a-form-item>
        <a-row :gutter="12" align="middle">
          <a-col :span="12">
            <a-form-item label="状态" style="margin-bottom: 0">
              <a-select v-model:value="form.status">
                <a-select-option value="active">上架</a-select-option>
                <a-select-option value="disabled">下架</a-select-option>
              </a-select>
            </a-form-item>
          </a-col>
          <a-col :span="12" style="padding-top: 22px">
            <a-checkbox v-model:checked="form.recommended">设为推荐方案</a-checkbox>
          </a-col>
        </a-row>
      </a-form>
    </a-modal>

    <!-- 弹窗：新增激活码 -->
    <a-modal
      v-model:open="licModalOpen"
      title="新增激活码"
      :confirm-loading="licCreating"
      width="520px"
      ok-text="立即生成"
      @ok="createLicenses"
    >
      <a-alert v-if="licFormError" :message="licFormError" type="error" show-icon style="margin-bottom: 16px" />
      <a-form layout="vertical" :model="licForm">
        <a-form-item label="选择套餐" required>
          <a-select v-model:value="licForm.planId" placeholder="请选择对应的会员套餐">
            <a-select-option v-for="p in paidPlans" :key="p.id" :value="p.id">
              {{ p.name }}（默认 {{ p.durationDays == null || p.durationDays <= 0 ? '永久' : `${p.durationDays} 天` }}）
            </a-select-option>
          </a-select>
        </a-form-item>

        <a-form-item label="有效时长">
          <a-radio-group v-model:value="licForm.durationMode" button-style="solid" style="margin-bottom: 10px">
            <a-radio-button value="plan">
              跟随套餐默认（{{ planDurationText(selectedLicPlan) }}）
            </a-radio-button>
            <a-radio-button value="custom">自定义天数</a-radio-button>
            <a-radio-button value="permanent">永久</a-radio-button>
          </a-radio-group>
          <div v-if="licForm.durationMode === 'custom'" style="display: flex; flex-direction: column; gap: 8px">
            <a-space wrap :size="6">
              <a-tag
                v-for="d in QUICK_DAYS"
                :key="d"
                :color="licForm.durationDays === d ? 'blue' : 'default'"
                style="cursor: pointer"
                @click="licForm.durationDays = d"
              >
                {{ d }} 天
              </a-tag>
            </a-space>
            <a-input-number
              v-model:value="licForm.durationDays"
              :min="1"
              :max="36500"
              addon-after="天"
              style="width: 180px"
            />
          </div>
        </a-form-item>

        <a-row :gutter="12">
          <a-col :span="10">
            <a-form-item label="生成数量（1 ~ 100）" required>
              <a-input-number v-model:value="licForm.count" :min="1" :max="100" style="width: 100%" />
            </a-form-item>
          </a-col>
          <a-col :span="14">
            <a-form-item label="备注（可选）">
              <a-input v-model:value="licForm.note" placeholder="如：内测赠送 / 活动发放" :maxlength="200" />
            </a-form-item>
          </a-col>
        </a-row>
      </a-form>
    </a-modal>
  </div>
</template>

<style scoped>
.adm-code-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  max-height: 160px;
  overflow-y: auto;
}

.adm-code-pill {
  cursor: pointer;
  font-size: 13px;
  padding: 2px 8px;
}
</style>
