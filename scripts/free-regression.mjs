// Run from the repository root with node scripts/free-regression.mjs.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { createPinia } from 'pinia'

// Run the actual desktop stores, replacing only the native persistence boundary.
const { outputFiles } = buildSync({
  stdin: {
    contents: "export * from './src/stores/sessions'; export * from './src/stores/cloud'",
    resolveDir: process.cwd(),
  },
  platform: 'node', format: 'cjs', bundle: true, packages: 'external',
  alias: { '@': process.cwd() + '/src' }, write: false,
})
const require = createRequire(import.meta.url)
const saved = new Map()
const native = {
  async invoke(command, { profile }) {
    assert.equal(command, 'save_profile')
    saved.set(profile.id, profile)
  },
}
const mod = { exports: {} }
new Function('module', 'exports', 'require', outputFiles[0].text)(
  mod, mod.exports, id => id === '@tauri-apps/api/core' ? native : require(id),
)

globalThis.localStorage = {
  getItem: key => key === 'xb-cloud-quota-guest' ? '{"dev":2,"ops":2}' : null,
}
for (const tier of ['guest', 'free', 'pro_month', 'ultra_life']) {
  saved.clear()
  const pinia = createPinia()
  const cloud = mod.exports.useCloudStore(pinia)
  const sessions = mod.exports.useSessionsStore(pinia)
  if (tier !== 'guest') {
    cloud.user = { id: 1, username: 'test', token: 'mock', plan_slug: tier, dev_conn_limit: 1, ops_conn_limit: 1 }
  }
  for (let i = 0; i < 32; i++) {
    await sessions.addFtpProfile({ name: 'ssh-' + i })
    await sessions.addMysqlProfile({ name: 'db-' + i })
    await sessions.addRedisProfile({ name: 'redis-' + i })
    await sessions.saveExtraProfileFromView({ id: 'pg-' + i, engine: 'postgres', name: 'pg-' + i })
  }
  await sessions.saveProfileFromView('ftp', { id: 'extra-ssh', name: 'extra-ssh' })
  await sessions.saveProfileFromView('mysql', { id: 'extra-db', name: 'extra-db' })
  await sessions.saveRedisProfileFromView({ id: 'extra-redis', name: 'extra-redis' })
  assert.equal(saved.size, 131)
  assert.equal(sessions.ftpProfiles.length, 33)
  assert.equal(sessions.dumpAllProfiles().length, saved.size)
  console.log(tier, saved.size, 'profiles saved')
}
const tunnel = readFileSync('src/views/TunnelView.vue', 'utf8')
assert.doesNotMatch(tunnel, /effectiveTunnelLimit|triggerQuotaLimit/)
const commands = readFileSync('src-tauri/permissions/allow-app-commands.toml', 'utf8')
assert.doesNotMatch(commands, /cloud_(order_create|order_status|redeem|get_quota|list_plans)/)
assert.match(commands, /"sync_profiles"/)
