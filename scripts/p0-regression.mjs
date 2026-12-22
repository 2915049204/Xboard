// Run with node scripts/p0-regression.mjs after installing both projects.
import { strict as assert } from 'node:assert'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'

function load(entry, mocks = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [entry], platform: 'node', format: 'cjs', bundle: true,
    external: Object.keys(mocks),
    packages: 'external', write: false, alias: { '@': process.cwd() + '/src' },
  })
  const mod = { exports: {} }
  const require = createRequire(new URL('../' + entry, import.meta.url))
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, id => mocks[id] ?? require(id))
  return mod.exports
}

{
  const { validateCommunity, readCommunity, saveCommunity } = load('xboard-web/server/community.ts')
  const input = {
    github: 'https://github.com/example/demo.git', gitee: 'https://gitee.com/example/demo',
    revision: 1,
    groups: [
      { name: 'QQ', type: 'qq', enabled: true, number: '123456' },
      { name: 'WeChat', type: 'wechat', enabled: false, qr: '/wechat-group.jpg' },
    ],
  }
  const config = validateCommunity(input)
  assert.equal(config.github, 'https://github.com/example/demo')
  assert.throws(() => validateCommunity({ ...input, github: 'https://example.org/foo/bar' }), { status: 400 })
  assert.throws(() => validateCommunity({ groups: [{ ...input.groups[1], qr: 'javascript:void(0)' }] }), { status: 400 })
  const db = { query: async () => [[{ content: JSON.stringify(config), revision: 1 }]] }
  assert.deepEqual((await readCommunity(db, 'public')).groups, [config.groups[0]])
  assert.equal((await readCommunity(db, 'admin')).groups.length, 2)
  assert.deepEqual(await readCommunity(db, 'repos'), { github: config.github, gitee: config.gitee })
  await assert.rejects(saveCommunity({ query: async () => [{ affectedRows: 0 }] }, input), { status: 409 })
}

// Exercise GitHub pagination, concurrent reads and partial outages without network access.
{
  const { githubStats } = load('xboard-web/server/githubStats.ts')
  const original = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async url => {
      calls++
      if (url.includes('/search/issues')) return Response.json({total_count: 0})
      if (url.includes('/contributors?')) {
        const page = Number(new URL(url).searchParams.get('page'))
        return Response.json([{ login: 'user'+page, contributions: 2 }], {
          headers: page === 1 ? {link:'<https://api.github.com/?page=2>; rel="next"'} : {},
        })
      }
      if (url.includes('/commits?')) return Response.json([
        {author:{login:'user1'}, parents:[{},{}]},
        {author:{login:'newAuthor'}, parents:[{}]},
        {author:{login:'user1'}, parents:[{}]},
        {author:{login:'user2'}, parents:[]},
      ])
      return Response.json({stargazers_count: 0})
    }
    const repo = 'https://github.com/example/demo'
    const pending = githubStats(repo)
    assert.equal(pending, githubStats(repo))
    const data = await pending
    assert.deepEqual([data.people.length, data.merged, data.commits, data.stars], [3,0,4,0])
    assert.equal(data.people.find(p=>p.login==='newAuthor').contributions, 1)
    assert.equal(data.people.find(p=>p.login==='user1').contributions, 2)
    assert.equal(await githubStats(repo), data)
    assert.equal(calls, 5)
    globalThis.fetch = async url => {
      if (url.startsWith('https://api.github.com')) return new Response('', {status:403})
      const payload = url.endsWith('/commits/main/')
        ? { commitsRefRoute: {filters:{pagination:{hasNextPage:true}},commitGroups:[]} }
        : { codeViewRepoRoute:{overview:{commitCount:'38'}}, codeViewLayoutRoute:{repo:{defaultBranch:'main'}}, sidebarAbout:{stargazerCount:7} }
      return new Response('<script data-target="react-app.embeddedData">'+JSON.stringify({payload})+'</script>')
    }
    const partial = await githubStats(repo+'2')
    assert.deepEqual([partial.people, partial.merged, partial.commits, partial.stars], [undefined,undefined,38,7])
  } finally {
    globalThis.fetch = original
  }
}

const grid = load('src/utils/tableEditSql.ts')
const cols = [{ name: 'name', column_type: 'text' }]
assert.throws(() => grid.buildUpdateSql('t', cols, {name:'a'}, {name:'b'}, 'sqlite'), /主键/)
assert.throws(() => grid.buildDeleteSql('t', cols, {name:'a'}, 'sqlite'), /主键/)
const pk = ['id','tenant'].map(name => ({ name, column_type: 'int', key: 'PRI' }))
assert.throws(() => grid.buildDeleteSql('t', pk, {id:1}, 'sqlite'), /主键/)
assert.match(grid.buildDeleteSql('t', pk, {id:1,tenant:2}, 'sqlite'), /"id" = 1 AND "tenant" = 2/)

// Keep registration, codes and outgoing mail in memory in both modes.
const outbox = []
const { routeCloud } = load('xboard-web/server/cloud.ts', {
  './mail': { sendVerifyCode: (email, code, purpose) => outbox.push({ email, code, purpose }) },
})
let savedCode
const accounts = new Set()
const authPool = {
  async query(sql, params) {
    if (sql.startsWith('SELECT id FROM xb_email_codes')) return [[]]
    if (sql.startsWith('INSERT INTO xb_email_codes')) {
      savedCode = { id: 1, email: params[0], purpose: params[1], code_hash: params[2] }
      return [{}]
    }
    if (sql.includes('FROM xb_email_codes')) {
      return [savedCode?.email === params[0] && savedCode.purpose === params[1] ? [savedCode] : []]
    }
    if (sql.startsWith('UPDATE xb_email_codes SET used_at')) {
      savedCode = undefined
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('SELECT id FROM xb_users')) return [accounts.has(params[0]) ? [{ id: 1 }] : []]
    if (sql.startsWith('INSERT INTO xb_users')) {
      accounts.add(params[0])
      return [{ insertId: accounts.size }]
    }
    if (sql.startsWith('INSERT INTO xb_sessions')) return [{}]
    if (/FROM xb_(users|plans|app_config)/.test(sql)) return [[]]
    throw new Error('Unexpected registration query: ' + sql)
  },
}
async function postAuth(path, body, mode = 'confirm') {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.headers = {}
  const res = { setHeader() {}, end(body) { this.data = JSON.parse(body) } }
  req.socket = { remoteAddress: mode === 'confirm' ? '127.0.0.1' : '192.0.2.1' }
  await routeCloud(authPool, req, res, path, 'POST', new URLSearchParams(), mode === 'confirm' ? mode : undefined)
  return res
}
const registerPath = '/api/cloud/auth/register'
const credentials = { email: 'test@example.org', password: 'test-only', confirmPassword: 'test-only' }
assert.equal((await postAuth(registerPath, { ...credentials, confirmPassword: undefined })).statusCode, 400)
assert.equal((await postAuth(registerPath, { ...credentials, confirmPassword: 'different' })).statusCode, 400)
assert.equal(accounts.size, 0)
const registered = (await postAuth(registerPath, credentials)).data
assert.ok(registered.token)
assert.equal(registered.plan_slug, 'free')
assert.equal(registered.plan_expires_at, null)
for (const key of ['dev_conn_limit', 'ops_conn_limit', 'device_limit', 'storage_mb']) {
  assert.equal(registered[key], 0)
}
assert.equal((await postAuth(registerPath, credentials)).statusCode, 400)
assert.ok((await postAuth('/api/auth/register', { ...credentials, email: 'other@example.org' })).data.user.token)
assert.equal((await postAuth(registerPath, credentials)).statusCode, 429)
assert.equal((await postAuth('/api/cloud/auth/send-code', { ...credentials, purpose: 'register' })).statusCode, 400)
await assert.rejects(postAuth('/api/cloud/auth/reset-password', credentials), /验证码/)
assert.equal(outbox.length, 0)
const online = { ...credentials, email: 'online@example.org' }
for (const path of [registerPath, '/api/auth/register']) {
  await assert.rejects(postAuth(path, online, 'email'), /验证码/)
}
assert.equal((await postAuth('/api/cloud/auth/send-code', { email: online.email, purpose: 'register' }, 'email')).statusCode, 200)
assert.equal(outbox.length, 1)
assert.equal(outbox[0].purpose, 'register')
assert.match(outbox[0].code, /^\d{4}$/)
const verified = { email: online.email, password: online.password, code: outbox[0].code }
await assert.rejects(postAuth('/api/cloud/auth/reset-password', verified, 'email'), /验证码/)
assert.ok((await postAuth(registerPath, verified, 'email')).data.token)
await assert.rejects(postAuth(registerPath, verified, 'email'), /验证码/)
console.log('Registration and password reset checks passed')

{
  const { routeMembership } = load('xboard-web/server/membership.ts')
  const req = { headers: {} }
  const res = { setHeader() {}, end(body) { this.data = JSON.parse(body) } }
  await routeCloud({}, req, res, '/api/cloud/quota', 'GET', new URLSearchParams())
  assert.equal(res.data.tier, 'guest')
  assert.equal(res.data.guest_dev_conn_limit, 0)
  assert.equal(res.data.guest_ops_conn_limit, 0)
  await routeCloud({}, req, res, '/api/cloud/plans', 'GET', new URLSearchParams())
  assert.deepEqual(res.data, [])
  await routeMembership({}, req, res, '/api/plans', 'GET', null)
  assert.deepEqual(res.data.plans.map(plan => [plan.price, plan.sellable]), [[0, false]])
  await routeMembership({}, req, res, '/api/orders', 'POST', null)
  assert.equal(res.statusCode, 410)
  assert.equal((await postAuth('/api/cloud/redeem', {})).statusCode, 410)
  console.log('Free edition quotas and checkout checks passed')
}

let marker = null
let writes = 0
const conn = {
  beginTransaction() {}, commit() {}, rollback() {}, release() {},
  query(sql, params) {
    if (sql.startsWith('SELECT id FROM xb_users')) return [[{id:1}]]
    if (sql.startsWith('SELECT marker')) return [marker ? [{ marker }] : []]
    if (sql.includes('FROM xb_connections') && sql.startsWith('SELECT')) return [[]]
    if (sql.startsWith('INSERT INTO xb_sync_state')) { marker = params[1]; return }
    if (sql.startsWith('DELETE FROM xb_connections')) { writes++; return }
    throw new Error('Unexpected query: ' + sql)
  },
}
const pool = { query: () => [[{id:1}]], getConnection: () => conn }
async function sync(payload, version = '2') {
  const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : [])
  req.headers = {authorization: 'Bearer sample'}
  const res = {setHeader() {}, end(body) { this.data = JSON.parse(body) }}
  await routeCloud(pool, req, res, '/api/cloud/sync/' + (payload ? 'push' : 'pull'),
    payload ? 'POST' : 'GET', new URLSearchParams({v:version}))
  return res
}
const first = await sync()
const payload = { ...first.data, marker:'e2ee:v2:sample' }
assert.equal((await sync(payload, '1')).statusCode, 426)
assert.equal((await sync({...payload, profiles:[{id:'x', password:'plaintext'}]})).statusCode, 400)
assert.equal(writes, 0)
assert.equal((await sync(payload)).statusCode, 200)
assert.equal((await sync(payload)).statusCode, 409)
assert.equal(writes, 1)
console.log('Grid identity and sync revision checks passed')

// Releases require valid sha256; signature is attached when configured and enforced when XB_REQUIRE_UPDATE_SIGNATURE=1.
const hash = 'b'.repeat(64)
const release = { id: 1, version: '2.2.0', platform: 'windows', channel: 'stable', filename: 'test.exe', sha256: hash }
const releasePool = {
  query(sql, params) {
    if (!sql.includes('FROM xb_releases')) return [[]]
    assert.deepEqual(params, ['windows', 'stable'])
    return [[release]]
  },
}
async function latest() {
  const res = { setHeader() {}, end(body) { this.data = JSON.parse(body) } }
  await routeCloud(releasePool, { headers: {} }, res, '/api/cloud/releases/latest', 'GET',
    new URLSearchParams({ platform: 'windows', channel: 'stable' }))
  return res.data.release
}
delete process.env.XB_REQUIRE_UPDATE_SIGNATURE
process.env.XB_UPDATE_SIGNATURES = '{}'
assert.equal((await latest()).version, '2.2.0')
process.env.XB_REQUIRE_UPDATE_SIGNATURE = '1'
assert.equal(await latest(), null)
const signature = Buffer.alloc(64, 1).toString('base64')
process.env.XB_UPDATE_SIGNATURES = JSON.stringify({ [hash]: signature })
assert.equal((await latest()).signature, signature)
delete process.env.XB_REQUIRE_UPDATE_SIGNATURE
console.log('Release metadata checks passed')
