export interface AdminUser {
  id: string
  username: string
  nickname: string
  email: string
  role: 'admin' | 'user'
  status: 'active' | 'disabled'
  createdAt: string
  lastLoginAt: string | null
  planSlug?: string
  planExpiresAt?: string | null
}

export interface AdminPlan {
  id: number
  slug: string
  name: string
  subtitle: string
  price: number
  periodLabel: string
  durationDays: number | null
  deviceLimit: number
  storageMb: number
  devConnLimit: number
  opsConnLimit: number
  features: string[]
  recommended: boolean
  status: string
  sortOrder: number
  sellable?: boolean
}

export interface AdminOrder {
  id: number
  orderNo: string
  planId: number
  planName: string
  email: string
  amount: number
  status: string
  licenseCode: string
  userId: number | null
  note: string
  payType?: string
  tradeNo?: string
  createdAt: string | null
  paidAt: string | null
}

export interface AdminConnection {
  id: string
  owner?: string
  ownerId?: string
  name: string
  type: string
  host: string
  port: number
  username: string
  status: 'active' | 'disabled'
  remark: string
  createdAt: string | null
}

export interface AdminAd {
  id: string
  title: string
  slot: string
  content: string
  link: string
  image: string
  status: 'active' | 'disabled'
  startAt: string
  endAt: string
  createdAt: string
  clicks: number
  clicksToday: number
}

export interface AdminRelease {
  id: string
  version: string
  platform: string
  channel: string
  filename: string
  url: string
  sizeBytes: number
  sizeLabel: string
  notes: string
  forceUpdate: boolean
  status: 'active' | 'disabled'
  createdAt: string | null
}

export interface PublicVersion {
  version: string
  notes: string
  forceUpdate: boolean
  createdAt: string | null
  files: AdminRelease[]
}

export interface PublicDownloads {
  latestVersion: string
  forceUpdate: boolean
  downloads: {
    mac: Partial<Record<'apple' | 'intel', AdminRelease>>
    windows: Partial<Record<'installer' | 'portable', AdminRelease>>
    linux: Partial<Record<'deb' | 'appimage' | 'rpm', AdminRelease>>
  }
  versions?: PublicVersion[]
}

export interface AdminVisit {
  id: string
  path: string
  page?: string
  source?: string
  referrer: string
  visitorId: string
  username?: string
  createdAt: string
}

export interface AdminStats {
  users: number
  activeUsers: number
  connections: number
  activeConnections: number
  ads: number
  visitsToday: number
  visitorsToday: number
  visits: number
  adClicks: number
  adClicksToday: number
  orders: number
  ordersToday: number
  ordersPending: number
  ordersPaid: number
  revenue: number
  revenueToday: number
  series: { date: string; count: number; visits: number; visitors: number; clicks: number }[]
  connectionTypes: { type: string; count: number }[]
  topPaths: { path: string; count: number }[]
  adRank: { id: number; title: string; slot: string; clicks: number; clicksToday: number }[]
  recentUsers: AdminUser[]
}

function pad(n: number) {
  return String(n).padStart(2, '0')
}

export function formatTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatShortTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
