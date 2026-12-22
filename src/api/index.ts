import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

// ── 基础类型 ──────────────────────────────────────────────

export type ServiceName = 'mysql' | 'redis'
export type ProfileType =
  | 'ftp'
  | 'mysql'
  | 'mariadb'
  | 'postgres'
  | 'sqlserver'
  | 'oracle'
  | 'sqlite'
  | 'mongodb'
  | 'redis'
  | 'telnet'
  | 'serial'
  | 'ssh-tunnel'
  | 'rdp'
export type ThemeMode = 'light' | 'dark' | 'system'
export type HomeViewMode = 'zen' | 'pro'
export type MenuLayout = 'side' | 'top'
export type AiProvider = 'deepseek' | 'openai' | 'qwen' | 'custom'

export interface ServiceStatus {
  running: boolean
  port?: number
  message?: string
}

export interface DbSshTunnelConfig {
  enabled: boolean
  host: string
  port: number
  username: string
  auth_mode: 'password' | 'key' | 'http-connect'
  password: string
  private_key_path?: string
  private_key_pass?: string
  save_password?: boolean
}

export interface MysqlTls { ca: string; cert: string; key: string }

export interface MysqlConfig {
  tls?: MysqlTls
  host: string
  port: number
  username: string
  password: string
  database?: string
  engine?: string
  /** Oracle 服务名 / SID，浏览 schema 时不要被 database 覆盖 */
  service?: string
  ssh_tunnel?: DbSshTunnelConfig
}

export interface MysqlConnectResult {
  version: string
  databases: string[]
}

export interface RedisConfig {
  host: string
  port: number
  password?: string
  db?: number
  ssh_tunnel?: DbSshTunnelConfig
}

export interface ColumnInfo {
  collation?: string | null
  name: string
  column_type: string
  nullable: boolean
  key?: string
  default?: string | null
  extra?: string
  comment?: string | null
}

export interface SchemaObjects {
  tables: string[]
  views: string[]
  procedures: string[]
  functions: string[]
  triggers: string[]
  events: string[]
  schemas?: string[]
}

export type SchemaObjectKind = 'table' | 'view' | 'procedure' | 'function' | 'trigger' | 'event'

export interface QueryResult {
  mongo_ids?: string[]
  columns: string[]
  rows: unknown[][]
  affected_rows?: number
  message?: string
  truncated?: boolean
}

export interface RedisKeyInfo {
  key: string
  type: string
  ttl: number
}

export interface RedisReadKeyResult {
  key: string
  type: string
  ttl: number
  value: unknown
}

export interface RedisHashField {
  field: string
  value: string
}

export interface RedisZsetMember {
  member: string
  score: number
}

export interface RedisKeyDetail {
  key: string
  type: string
  ttl: number
  size: number
  string_value?: string | null
  hash?: RedisHashField[] | null
  list?: string[] | null
  set?: string[] | null
  zset?: RedisZsetMember[] | null
}

export interface RedisKeySpec {
  key: string
  key_type: string
  ttl?: number | null
  string_value?: string | null
  hash?: RedisHashField[] | null
  list?: string[] | null
  set?: string[] | null
  zset?: RedisZsetMember[] | null
}

export interface RedisMemberOp {
  key: string
  field?: string | null
  value?: string | null
  index?: number | null
  score?: number | null
}

export interface FtpConnectRequest {
  host: string
  port: number
  username: string
  password: string
  auth_mode?: string
  private_key_path?: string
  private_key_pass?: string
  timeout_secs?: number
  keepalive_secs?: number
  term_type?: string
  sftp_path?: string
  env?: { name: string; value: string }[]
  tunnels?: {
    kind: string
    bind_host: string
    bind_port: number
    dest_host: string
    dest_port: number
  }[]
  proxy_mode?: string
  proxy_host?: string
  proxy_port?: number
  proxy_username?: string
  proxy_password?: string
}

export interface FtpConnectResult {
  session_id: string
  cwd?: string
  message?: string
}

export interface FtpFileEntry {
  name: string
  is_dir: boolean
  size: number
  modified?: string
}

export interface FtpListResult {
  cwd: string
  entries: FtpFileEntry[]
}

export interface FtpExecuteRequest {
  session_id: string
  command: string
}

export interface FtpExecuteResult {
  output: string
  exit_code?: number
}

export interface SoftwareVersion {
  id: string
  version: string
  size?: string
  date?: string
  release_date?: string
  recommended?: boolean
  installed?: boolean
}

export interface SoftwareCatalogItem {
  id: string
  name: string
  description?: string
  versions: SoftwareVersion[]
  installed_version?: string | null
}

export interface InstallSoftwareOptions {
  silent?: boolean
}

export interface InstallProgress {
  task_id?: string
  software_id: string
  version: string
  stage: string
  percent: number
  message: string
  done: boolean
  success: boolean
}

export interface EnvVersion {
  id: string
  label?: string
  version?: string
  path?: string | null
  installed: boolean
  active: boolean
  bin_path?: string | null
}

export interface EnvRuntime {
  id?: string
  runtime?: string
  label?: string
  name?: string
  current_version?: string | null
  active_version?: string | null
  versions: EnvVersion[]
}

export interface AppSettings {
  theme: ThemeMode
  accent: string
  tray_enabled: boolean
  minimize_to_tray: boolean
  close_to_tray: boolean
  launch_at_startup: boolean
  home_view_mode: HomeViewMode
  menu_layout: MenuLayout
  ai_provider: AiProvider
  ai_api_key: string
  ai_base_url: string
  ai_model: string
  ai_confirm_query: boolean
  ai_confirm_insert: boolean
  ai_confirm_update: boolean
  ai_confirm_delete: boolean
  ai_auto_redis: boolean
  show_table_comments: boolean
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface AiConfigPayload {
  provider?: string
  api_key?: string
  base_url?: string
  model?: string
}

export interface ConnectionProfile {
  id: string
  profile_type: ProfileType
  name: string
  host: string
  port: number
  username?: string
  password?: string
  database?: string
  redis_db?: number
}

export interface ProfilesPayload {
  ftp: ConnectionProfile[]
  mysql: ConnectionProfile[]
  redis: ConnectionProfile[]
  extra?: ConnectionProfile[]
}

export interface AppInfo {
  name: string
  version: string
  author?: string
  tauri_version?: string
  os?: string
  arch?: string
}

export interface CloudRelease {
  id: number
  version: string
  platform: string
  channel: string
  filename: string
  notes: string
  force_update: boolean
  sha256: string
  signature: string
  download_url: string
  local_download_url: string
}

export function cloudLatestRelease(platform: string, channel: string): Promise<CloudRelease | null> {
  return invoke('cloud_latest_release', { platform, channel })
}

export function cloudUploadImage(filename: string, mime: string, data: string): Promise<string> {
  return invoke('cloud_upload_image', { filename, mime, data })
}

export function vaultGet(key: string): Promise<string | null> {
  return invoke('vault_get', { key })
}

export function vaultSet(key: string, value: string): Promise<void> {
  return invoke('vault_set', { key, value })
}

export function vaultRemove(key: string): Promise<void> {
  return invoke('vault_remove', { key })
}

export interface CaoliaoContext {
  orgName?: string
  accessLevel?: string
}

export interface CaoliaoUploadQrResult {
  /** Tauri 侧 `#[serde(rename_all = "camelCase")]` */
  webUrl: string
  coding?: string
}

export function caoliaoAuthContext(token: string): Promise<CaoliaoContext> {
  return invoke('caoliao_auth_context', { token })
}

export interface CaoliaoFormFieldInput {
  fieldId: string
  name: string
  type: string
  required?: boolean
  options?: string[]
}

export function caoliaoCreateFormQr(
  token: string,
  name: string,
  fields: CaoliaoFormFieldInput[],
): Promise<CaoliaoUploadQrResult> {
  return invoke('caoliao_create_form_qr', { token, name, fields })
}

export function caoliaoUploadForQr(
  token: string,
  filename: string,
  mime: string,
  data: string,
  kind: 'file' | 'image' | 'media',
): Promise<CaoliaoUploadQrResult> {
  return invoke('caoliao_upload_for_qr', { token, filename, mime, data, kind })
}

export type MysqlCfg = MysqlConfig
export type RedisCfg = RedisConfig
export type InstallOptions = {
  username?: string
  password: string
  port: number
}
export type SoftwareItem = SoftwareCatalogItem & { icon?: string; versions: Array<SoftwareVersion & { size?: string; release_date?: string; installed?: boolean }> }

export interface RedisDbInfo {
  db: number
  keys: number
}

export interface RedisInfo {
  version: string
  used_memory: string
  connected_clients: string
}

export interface FtpConnectResp extends FtpConnectResult {
  cwd?: string
  message?: string
}


export function getServiceStatus(service: ServiceName): Promise<ServiceStatus> {
  return invoke('get_service_status', { service })
}

export function startService(service: ServiceName): Promise<ServiceStatus> {
  return invoke('start_service', { service })
}

export function stopService(service: ServiceName): Promise<ServiceStatus> {
  return invoke('stop_service', { service })
}

export function testMysqlConnection(cfg: MysqlConfig): Promise<string> {
  return invoke('test_mysql_connection', { cfg })
}

export function testDbConnection(cfg: {
  engine: string
  host: string
  port: number
  username?: string
  password?: string
  database?: string
  redis_db?: number
  tls?: MysqlTls
  service?: string
  ssh_tunnel?: DbSshTunnelConfig
}): Promise<string> {
  return invoke('test_db_connection', { cfg })
}

export function pickFile(req?: {
  title?: string
  filter_name?: string
  extensions?: string[]
  save?: boolean
  default_name?: string
}): Promise<string | null> {
  return invoke('pick_file', { req: req ?? null })
}

export async function mysqlConnect(cfg: MysqlConfig): Promise<MysqlConnectResult> {
  try {
    return await invoke<MysqlConnectResult>('mysql_connect', { cfg })
  } catch (e) {
    const msg = String(e)
    // 兼容未重新编译的旧版 Tauri 后端
    if (/mysql_connect|Command not found|not allowed/i.test(msg)) {
      const tip = await invoke<string>('test_mysql_connection', { cfg })
      const databases = await invoke<string[]>('list_databases', { cfg })
      const version = tip.replace(/^连接成功，MySQL 版本:\s*/, '').trim() || tip
      return { version, databases }
    }
    throw e
  }
}

export function listDatabases(cfg: MysqlConfig): Promise<string[]> {
  return invoke('list_databases', { cfg })
}

export function listTables(cfg: MysqlConfig): Promise<string[]> {
  return invoke('list_tables', { cfg })
}

export function listSchemaObjects(cfg: MysqlConfig): Promise<SchemaObjects> {
  return invoke('list_schema_objects', { cfg })
}

export function getObjectDdl(cfg: MysqlConfig, kind: SchemaObjectKind, name: string): Promise<string> {
  return invoke('get_object_ddl', { cfg, kind, name })
}

export function listColumns(cfg: MysqlConfig, table: string): Promise<ColumnInfo[]> {
  return invoke('list_columns', { cfg, table })
}

export function executeSql(cfg: MysqlConfig, sql: string, signal?: AbortSignal): Promise<QueryResult> {
  if (signal?.aborted) return Promise.reject(new Error('查询已取消'))
  const taskId = crypto.randomUUID()
  const cancel = () => invoke<void>('cancel_sql', { taskId })
  const abort = () => { void cancel().catch(console.error) }
  signal?.addEventListener('abort', abort, { once: true })
  const promise = invoke<QueryResult>('execute_sql', { cfg, sql, taskId })
    .finally(() => signal?.removeEventListener('abort', abort))
  return Object.assign(promise, { cancel })
}

export function rebuildSqliteTable(cfg: MysqlConfig, table: string, path: string): Promise<void> {
  return invoke('rebuild_sqlite_table', { cfg, table, path })
}

export function getTableDdl(cfg: MysqlConfig, table: string): Promise<string> {
  return invoke('get_table_ddl', { cfg, table })
}

export function saveTableEdits(cfg: MysqlConfig, table: string, edits: string[]): Promise<void> {
  return invoke('save_table_edits', { cfg, table, edits })
}

export function executeSqlScript(cfg: MysqlConfig, sql: string): Promise<string> {
  return invoke('execute_sql_script', { cfg, sql })
}

export interface RunSqlFileReq {
  run_id: string
  cfg: MysqlConfig
  file_path: string
  encoding: string
  continue_on_error: boolean
  multi_query: boolean
  disable_autocommit: boolean
}

export interface SqlFileLogLine {
  level: 'info' | 'sql' | 'error' | 'success' | string
  text: string
}

export interface SqlFileProgressEvent {
  run_id: string
  processed: number
  total: number
  succeeded: number
  failed: number
  bytes_read?: number
  total_bytes?: number
  elapsed_ms: number
  finished: boolean
  cancelled: boolean
  logs: SqlFileLogLine[]
}

export interface RunSqlFileSummary {
  total: number
  processed: number
  succeeded: number
  failed: number
  elapsed_ms: number
  cancelled: boolean
}

export function runSqlFile(req: RunSqlFileReq): Promise<RunSqlFileSummary> {
  return invoke('run_sql_file', { req })
}

export function cancelSqlFile(runId: string): Promise<void> {
  return invoke('cancel_sql_file', { runId })
}

export function listenSqlFileProgress(cb: (payload: SqlFileProgressEvent) => void): Promise<UnlistenFn> {
  return listen<SqlFileProgressEvent>('sql-file-progress', (e) => cb(e.payload))
}

export interface DumpSqlFileResult {
  path: string
  tables: number
  rows: number
  bytes: number
  errors: number
  elapsed_ms: number
  cancelled: boolean
}

export interface DumpProgressEvent {
  job_id: string
  table: string
  table_index: number
  total_tables: number
  rows: number
  bytes: number
  errors: number
  elapsed_ms: number
  logs: string[]
  done: boolean
  cancelled: boolean
}

export function dumpDatabaseSql(cfg: MysqlConfig, mode: 'structure' | 'full'): Promise<string> {
  return invoke('dump_database_sql', { cfg, mode })
}

export function dumpDatabaseSqlToFile(
  cfg: MysqlConfig,
  mode: 'structure' | 'full',
  path: string,
  jobId: string,
  table?: string,
): Promise<DumpSqlFileResult> {
  return invoke('dump_database_sql_to_file', { cfg, mode, path, jobId, table })
}

export function cancelDumpDatabaseSql(jobId: string): Promise<void> {
  return invoke('cancel_dump_database_sql', { jobId })
}

export function openTextFile(): Promise<{ path: string; content: string }> {
  return invoke('open_text_file')
}

export function exportTextFile(req: {
  default_name: string
  extension: string
  filter_name?: string
  content: string
}): Promise<string> {
  return invoke('export_text_file', { req })
}

export function writeTextFile(req: { path: string; content: string; append?: boolean }): Promise<void> {
  return invoke('write_text_file', { req })
}

export function exportBytesFile(req: {
  default_name: string
  extension: string
  filter_name?: string
  bytes: number[]
}): Promise<string> {
  return invoke('export_bytes_file', { req })
}

export function testRedisConnection(cfg: RedisConfig): Promise<string> {
  return invoke('test_redis_connection', { cfg })
}

export function redisInfo(cfg: RedisConfig): Promise<RedisInfo> {
  return invoke('redis_info', { cfg })
}

export function redisListDatabases(cfg: RedisConfig): Promise<RedisDbInfo[]> {
  return invoke('redis_list_databases', { cfg })
}

export function redisKeys(cfg: RedisConfig, pattern: string): Promise<string[]> {
  return invoke('redis_keys', { cfg, pattern })
}

export function redisGet(cfg: RedisConfig, key: string): Promise<string | null> {
  return invoke('redis_get', { cfg, key })
}

export function redisReadKey(cfg: RedisConfig, key: string): Promise<string> {
  return invoke('redis_read_key', { cfg, key })
}

export function redisExecute(cfg: RedisConfig, command: string): Promise<string> {
  return invoke('redis_execute', { cfg, command })
}

export function redisInspectKey(cfg: RedisConfig, key: string): Promise<RedisKeyDetail> {
  return invoke('redis_inspect_key', { cfg, key })
}

export function redisCreateKey(cfg: RedisConfig, spec: RedisKeySpec): Promise<string> {
  return invoke('redis_create_key', { cfg, spec })
}

export function redisSaveString(
  cfg: RedisConfig,
  key: string,
  value: string,
  keepTtl: boolean,
): Promise<string> {
  return invoke('redis_save_string', { cfg, key, value, keep_ttl: keepTtl })
}

export function redisDeleteKey(cfg: RedisConfig, key: string): Promise<string> {
  return invoke('redis_delete_key', { cfg, key })
}

export function redisRenameKey(cfg: RedisConfig, key: string, newKey: string): Promise<string> {
  return invoke('redis_rename_key', { cfg, key, new_key: newKey })
}

export function redisSetTtl(cfg: RedisConfig, key: string, ttl: number): Promise<string> {
  return invoke('redis_set_ttl', { cfg, key, ttl })
}

export function redisFlushDb(cfg: RedisConfig): Promise<string> {
  return invoke('redis_flush_db', { cfg })
}

export function redisAddMember(
  cfg: RedisConfig,
  keyType: string,
  op: RedisMemberOp,
): Promise<string> {
  return invoke('redis_add_member', { cfg, key_type: keyType, op })
}

export function redisUpdateMember(
  cfg: RedisConfig,
  keyType: string,
  op: RedisMemberOp,
): Promise<string> {
  return invoke('redis_update_member', { cfg, key_type: keyType, op })
}

export function redisRemoveMember(
  cfg: RedisConfig,
  keyType: string,
  op: RedisMemberOp,
): Promise<string> {
  return invoke('redis_remove_member', { cfg, key_type: keyType, op })
}

export function ftpTestConnection(req: FtpConnectRequest): Promise<string> {
  return invoke('ftp_test_connection', { req })
}

export function ftpConnect(req: FtpConnectRequest): Promise<FtpConnectResult> {
  return invoke('ftp_connect', { req })
}

export function ftpDisconnect(sessionId: string): Promise<void> {
  return invoke('ftp_disconnect', { sessionId })
}

export function ftpListDir(sessionId: string, path: string): Promise<FtpListResult> {
  return invoke('ftp_list_dir', { sessionId, path })
}

export function ftpWrite(sessionId: string, data: string): Promise<void> {
  return invoke('ftp_write', { req: { session_id: sessionId, data } })
}

export interface HttpKvPayload {
  key: string
  value: string
  enabled?: boolean
  kind?: string
  fileName?: string
  fileMime?: string
  fileB64?: string
}

export interface HttpRequestPayload {
  method: string
  url: string
  query?: HttpKvPayload[]
  headers?: HttpKvPayload[]
  bodyKind?: string
  bodyText?: string
  form?: HttpKvPayload[]
  timeoutMs?: number
  followRedirects?: boolean
  sslVerify?: boolean
}

export interface HttpResponsePayload {
  status: number
  status_text: string
  time_ms: number
  size: number
  headers: { name: string; value: string }[]
  cookies: string[]
  content_type: string
  body: string
  is_binary: boolean
  http_version?: string
}

export function httpRequest(req: HttpRequestPayload): Promise<HttpResponsePayload> {
  return invoke('http_request', {
    req: {
      method: req.method,
      url: req.url,
      query: req.query,
      headers: req.headers,
      body_kind: req.bodyKind,
      body_text: req.bodyText,
      form: req.form,
      timeout_ms: req.timeoutMs,
      follow_redirects: req.followRedirects,
      ssl_verify: req.sslVerify,
    },
  })
}

export function ftpResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke('ftp_resize', { req: { session_id: sessionId, cols, rows } })
}

export interface LocalUploadItem {
  path: string
  name: string
  size: number
  is_dir: boolean
}

export function ftpPickLocal(folders: boolean): Promise<LocalUploadItem[]> {
  return invoke('ftp_pick_local', { folders })
}

export function ftpInspectLocal(paths: string[]): Promise<LocalUploadItem[]> {
  return invoke('ftp_inspect_local', { paths })
}

export function ftpUpload(
  sessionId: string,
  remoteDir: string,
  localPaths?: string[],
): Promise<string[]> {
  return invoke('ftp_upload', {
    sessionId,
    remoteDir,
    localPaths: localPaths && localPaths.length ? localPaths : null,
  })
}

export function ftpDownload(
  sessionId: string,
  remotePath: string,
  fileName: string,
  localPath?: string | null,
): Promise<string> {
  return invoke('ftp_download', {
    sessionId,
    remotePath,
    fileName,
    localPath: localPath || null,
  })
}

export function readTextFile(path: string): Promise<string> {
  return invoke('read_text_file', { path })
}

export function pickFolder(title?: string): Promise<string | null> {
  return invoke('pick_folder', { title: title || null })
}

export function listSerialPorts(): Promise<string[]> {
  return invoke('list_serial_ports')
}

export function termConnect(req: {
  kind: 'telnet' | 'serial'
  host: string
  port: number
  baud?: number
}): Promise<FtpConnectResult> {
  return invoke('term_connect', { req })
}

export function tunnelConnect(req: {
  host: string
  port: number
  username: string
  password: string
  local_port: number
  remote_host: string
  remote_port: number
}): Promise<FtpConnectResult> {
  return invoke('tunnel_connect', { req })
}

export type PublicTunnelStatus = 'stopped' | 'starting' | 'running' | 'error'

export interface PublicTunnel {
  id: string
  name: string
  tunnel_id: string
  local_port: number
  subdomain: string
  hostname: string
  status: PublicTunnelStatus
  created_at: string
  dns_record_id?: string | null
  last_error?: string | null
}

export interface TunnelDomainOption {
  id: number
  name: string
  domain: string
  is_default: boolean
}

export interface CreatePublicTunnelRequest {
  name: string
  local_port: number
  subdomain: string
  domain_config_id?: number | null
}

export function cfTunnelListDomains(): Promise<TunnelDomainOption[]> {
  return invoke('cf_tunnel_list_domains')
}

export function cfTunnelEnsureBinary(): Promise<string> {
  return invoke('cf_tunnel_ensure_binary')
}

export function cfTunnelList(): Promise<PublicTunnel[]> {
  return invoke('cf_tunnel_list')
}

export function cfTunnelCreate(request: CreatePublicTunnelRequest): Promise<PublicTunnel> {
  return invoke('cf_tunnel_create', { request })
}

export function cfTunnelStart(id: string): Promise<PublicTunnel> {
  return invoke('cf_tunnel_start', { id })
}

export interface TunnelStatusCodeCount {
  code: string
  count: number
}

export interface TunnelStats {
  running: boolean
  requests: number
  errors: number
  concurrent: number
  sent_bytes: number
  recv_bytes: number
  total_bytes: number
  ha_connections: number
  status_codes: TunnelStatusCodeCount[]
}

export function cfTunnelStop(id: string): Promise<PublicTunnel> {
  return invoke('cf_tunnel_stop', { id })
}

export function cfTunnelStats(id: string): Promise<TunnelStats> {
  return invoke('cf_tunnel_stats', { id })
}

export function cfTunnelUpdate(
  id: string,
  request: CreatePublicTunnelRequest,
): Promise<PublicTunnel> {
  return invoke('cf_tunnel_update', { id, request })
}

export function cfTunnelDelete(id: string): Promise<void> {
  return invoke('cf_tunnel_delete', { id })
}

export function listenCfTunnelLog(
  handler: (payload: { tunnel_id: string; stream: string; line: string; timestamp: string }) => void,
): Promise<UnlistenFn> {
  return listen('cf-tunnel-log', (event) => {
    handler(event.payload as { tunnel_id: string; stream: string; line: string; timestamp: string })
  })
}

export function rdpOpen(req: {
  host: string
  port: number
  username: string
  password: string
}): Promise<string> {
  return invoke('rdp_open', { req })
}

export function ftpMkdir(sessionId: string, path: string): Promise<void> {
  return invoke('ftp_mkdir', { sessionId, path })
}

export function ftpRename(sessionId: string, from: string, to: string): Promise<void> {
  return invoke('ftp_rename', { sessionId, from, to })
}

export function ftpRemove(sessionId: string, path: string, isDir: boolean): Promise<void> {
  return invoke('ftp_remove', { sessionId, path, isDir })
}

export function ftpChmod(sessionId: string, path: string, mode: number): Promise<void> {
  return invoke('ftp_chmod', { sessionId, path, mode })
}

export function ftpDownloadDir(
  sessionId: string,
  remotePath: string,
  dirName: string,
): Promise<string> {
  return invoke('ftp_download_dir', { sessionId, remotePath, dirName })
}

export function ftpExec(sessionId: string, command: string, timeoutSecs = 22): Promise<string> {
  return invoke('ftp_exec', { sessionId, command, timeoutSecs })
}

export interface SshTransferProgress {
  session_id: string
  kind: 'upload' | 'download' | string
  name: string
  transferred: number
  total: number
  index: number
  count: number
}

export function listenSshOutput(
  handler: (payload: { session_id: string; data: string }) => void,
): Promise<UnlistenFn> {
  return listen<{ session_id: string; data: string }>('ssh-output', (event) => {
    handler(event.payload)
  })
}

export function listenSshTransfer(handler: (payload: SshTransferProgress) => void): Promise<UnlistenFn> {
  return listen<SshTransferProgress>('ssh-transfer', (event) => {
    handler(event.payload)
  })
}

export interface MitmHeader {
  name: string
  value: string
}

export interface MitmFlow {
  id: string
  at: number
  phase: 'request' | 'response' | 'error' | string
  method: string
  url: string
  host: string
  scheme: string
  http_version: string
  status?: number | null
  time_ms?: number | null
  size?: number | null
  content_type: string
  client: string
  app_name?: string
  app_icon?: string
  req_headers: MitmHeader[]
  req_body: string
  req_is_binary: boolean
  query: MitmHeader[]
  cookies: MitmHeader[]
  res_headers: MitmHeader[]
  res_body: string
  res_is_binary: boolean
  res_cookies: string[]
  error?: string | null
}

export interface MitmStatus {
  running: boolean
  paused: boolean
  listen: string
  port: number
  listen_all: boolean
  lan_ip: string
  system_proxy: boolean
  ca_path: string
  ca_installed: boolean
}

export function mitmStatus(): Promise<MitmStatus> {
  return invoke('mitm_status')
}

export function mitmStart(req?: { port?: number; listenAll?: boolean; systemProxy?: boolean }): Promise<MitmStatus> {
  return invoke('mitm_start', { req: req ?? null })
}

export function mitmStop(): Promise<MitmStatus> {
  return invoke('mitm_stop')
}

export function mitmSetPaused(paused: boolean): Promise<MitmStatus> {
  return invoke('mitm_set_paused', { paused })
}

export function mitmSetSystemProxy(enabled: boolean): Promise<MitmStatus> {
  return invoke('mitm_set_system_proxy', { enabled })
}

export function mitmInstallCa(): Promise<MitmStatus> {
  return invoke('mitm_install_ca')
}

export function mitmExportCa(): Promise<string> {
  return invoke('mitm_export_ca')
}

export function listenMitmFlow(handler: (payload: MitmFlow) => void): Promise<UnlistenFn> {
  return listen<MitmFlow>('mitm-flow', (event) => handler(event.payload))
}

export function listenMitmStatus(handler: (payload: MitmStatus) => void): Promise<UnlistenFn> {
  return listen<MitmStatus>('mitm-status', (event) => handler(event.payload))
}

export function listSoftwareCatalog(refresh?: boolean): Promise<SoftwareCatalogItem[]> {
  return invoke('list_software_catalog', { refresh: refresh ?? null })
}

export function installSoftware(
  softwareId: string,
  version: string,
  options?: InstallSoftwareOptions,
): Promise<void> {
  return invoke('install_software', { softwareId, version, options })
}

export function listEnvRuntimes(): Promise<Pick<EnvRuntime, 'id' | 'label' | 'name' | 'runtime'>[]> {
  return invoke('list_env_runtimes')
}

export function getEnvRuntime(runtime: string, refresh?: boolean): Promise<EnvRuntime> {
  return invoke('get_env_runtime', { runtime, refresh: refresh ?? null })
}

export function installEnvVersion(runtime: string, versionId: string): Promise<void> {
  return invoke('install_env_version', { runtime, versionId })
}

export function uninstallEnvVersion(runtime: string, versionId: string): Promise<void> {
  return invoke('uninstall_env_version', { runtime, versionId })
}

export function switchEnvVersion(
  runtime: string,
  versionId: string,
  binPath?: string | null,
): Promise<void> {
  return invoke('switch_env_version', { runtime, versionId, binPath: binPath ?? null })
}

export function getSettings(): Promise<AppSettings> {
  return invoke('get_settings')
}

export function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke('save_settings', { settings })
}

export function getAppInfo(): Promise<AppInfo> {
  return invoke('get_app_info')
}

export function loadProfiles(): Promise<ProfilesPayload> {
  return invoke('load_profiles')
}

export function setProfileOwner(ownerId: string): Promise<ProfilesPayload> {
  return invoke('profiles_set_owner', { ownerId })
}

export function saveProfile(profile: ConnectionProfile): Promise<void> {
  return invoke('save_profile', { profile })
}

export function deleteProfile(id: string): Promise<void> {
  return invoke('delete_profile', { id })
}

export interface CloudUser {
  id: number
  username: string
  nickname?: string | null
  token: string
}

export function cloudSendCode(email: string, purpose: 'register' | 'reset'): Promise<void> {
  return invoke('cloud_send_code', { email, purpose })
}

export function cloudResetPassword(email: string, password: string, code: string): Promise<void> {
  return invoke('cloud_reset_password', { email, password, code })
}

export function cloudChangePassword(token: string, password: string): Promise<void> {
  return invoke('cloud_change_password', { token, password })
}

export function cloudDeleteAccount(token: string): Promise<void> {
  return invoke('cloud_delete_account', { token })
}

export type RegistrationProof = { confirmPassword: string } | { code: string }

export function cloudRegister(username: string, password: string, proof: RegistrationProof): Promise<CloudUser> {
  return invoke('cloud_register', { username, password, ...proof })
}

export function cloudLogin(username: string, password: string): Promise<CloudUser> {
  return invoke('cloud_login', { username, password })
}

export function cloudLogout(token: string): Promise<void> {
  return invoke('cloud_logout', { token })
}

export function cloudMe(token: string): Promise<CloudUser> {
  return invoke('cloud_me', { token })
}

export interface CloudDevice {
  id: string
  name: string
  platform: string
  last_seen?: string | null
  current: boolean
  ip?: string | null
  location?: string | null
}

export function cloudListDevices(token: string): Promise<CloudDevice[]> {
  return invoke('cloud_list_devices', { token })
}

export function cloudRevokeDevice(token: string, deviceId: string): Promise<boolean> {
  return invoke('cloud_revoke_device', { token, deviceId })
}

export interface CloudLoginLog {
  id: number
  action: string
  device_name: string
  platform: string
  ip?: string | null
  location?: string | null
  created_at: string
}

export function cloudListLoginLogs(token: string, limit?: number): Promise<CloudLoginLog[]> {
  return invoke('cloud_list_login_logs', { token, limit })
}

export interface WeChatInfo {
  path: string
  found: boolean
  running_count: number
}

export interface PortProcess {
  port: number
  pid: number
  process_name: string
  local_addr: string
  state: string
}

export interface LocalIpInfo {
  adapter: string
  ip: string
}

export function officeDetectWechat(): Promise<WeChatInfo> {
  return invoke('office_detect_wechat')
}

export function officeCloseWechat(): Promise<string> {
  return invoke('office_close_wechat')
}

export function officeLaunchWechat(path: string, count: number, restartExisting = false): Promise<string> {
  return invoke('office_launch_wechat', { path, count, restartExisting })
}

export function officeListPorts(portFilter?: number | null): Promise<PortProcess[]> {
  return invoke('office_list_ports', { portFilter: portFilter ?? null })
}

export function officeKillPid(pid: number): Promise<string> {
  return invoke('office_kill_pid', { pid })
}

export function officeFlushDns(): Promise<string> {
  return invoke('office_flush_dns')
}

export function officeLocalIps(): Promise<LocalIpInfo[]> {
  return invoke('office_local_ips')
}

export interface NetCheckItem {
  kind: string
  target: string
  ok: boolean
  elapsedMs: number
  rttMs?: number | null
  detail: string
}

export interface NetNode {
  area: string
  place: string
  network: string
  kind: string
  ok: boolean
  latencyMs?: number | null
  loss?: number | null
  detail: string
}

export interface NetIdentity {
  ip: string
  location: string
  asn: string
  owner: string
  ipType: string
  native: string
  risk: number
  riskLabel: string
  share: string
}

export interface NetReport {
  target: string
  local: NetCheckItem[]
  nodes: NetNode[]
  identity?: NetIdentity | null
  verdict: string
  notice: string
}

export interface SpeedTick {
  source: string
  mbps: number
  done: boolean
  error: string
}

export interface SpeedResult {
  downMbps?: number | null
  upMbps?: number | null
  downSamples: number[]
  upSamples: number[]
  downError: string
  upError: string
}

export function netIdentity(): Promise<NetIdentity> {
  return invoke('net_identity')
}

export function netScan(target: string, port?: number | null): Promise<NetReport> {
  return invoke('net_scan', { target, port: port ?? null })
}

export function netSpeed(): Promise<SpeedResult> {
  return invoke('net_speed')
}

export function onNetSpeed(handler: (tick: SpeedTick) => void): Promise<UnlistenFn> {
  return listen<SpeedTick>('net-speed', (event) => handler(event.payload))
}

export interface SoftVersionInfo {
  version: string
  label: string
  url: string
  installed: boolean
  active: boolean
  running: boolean
  pid?: number | null
  port?: number | null
  config_path?: string | null
  auth_user?: string
  auth_pass?: string
  install_dir: string
  bin_path: string
}

export interface SoftLogFile {
  name: string
  label: string
  path: string
}

export interface SoftModuleInfo {
  brew_formula?: string | null
  id: string
  name: string
  category: 'web' | 'database' | 'runtime' | 'storage' | string
  description: string
  website: string
  is_service: boolean
  default_port?: number | null
  running: boolean
  pid?: number | null
  active_version?: string | null
  running_version?: string | null
  has_config: boolean
  config_path?: string | null
  log_files: SoftLogFile[]
  versions: SoftVersionInfo[]
  supports_auth?: boolean
  auth_user?: string
  auth_pass?: string
  console_url?: string | null
}

export interface SoftInstallProgress {
  soft_id: string
  version: string
  stage: 'downloading' | 'extracting' | 'done' | 'error' | string
  percent: number
  done: boolean
  success: boolean
  message: string
}

export function softListAll(): Promise<SoftModuleInfo[]> {
  return invoke('soft_list_all')
}

export function softGetInstallRoot(): Promise<string> {
  return invoke('soft_get_install_root')
}

export function softSetInstallRoot(path: string): Promise<string> {
  return invoke('soft_set_install_root', { path })
}

export function softInstall(softId: string, version: string, installDir?: string): Promise<void> {
  return invoke('soft_install', { softId, version, installDir: installDir || null })
}

export function softCancelInstall(softId: string, version: string): Promise<void> {
  return invoke('soft_cancel_install', { softId, version })
}

export function softUninstall(softId: string, version: string): Promise<void> {
  return invoke('soft_uninstall', { softId, version })
}

export function softStart(softId: string, version?: string): Promise<string> {
  return invoke('soft_start', { softId, version: version ?? null })
}

export function softStop(softId: string, version?: string): Promise<string> {
  return invoke('soft_stop', { softId, version: version ?? null })
}

export function softRestart(softId: string, version?: string): Promise<string> {
  return invoke('soft_restart', { softId, version: version ?? null })
}

export function softUseVersion(softId: string, version: string): Promise<string> {
  return invoke('soft_use_version', { softId, version })
}

export function softReadConfig(softId: string, version?: string): Promise<string> {
  return invoke('soft_read_config', { softId, version: version ?? null })
}

export function softSaveConfig(softId: string, content: string, version?: string): Promise<void> {
  return invoke('soft_save_config', { softId, content, version: version ?? null })
}

export function softResetConfig(softId: string, version?: string): Promise<string> {
  return invoke('soft_reset_config', { softId, version: version ?? null })
}

export function softReadLog(softId: string, logName: string, version?: string): Promise<string> {
  return invoke('soft_read_log', { softId, logName, version: version ?? null })
}

export function softClearLog(softId: string, logName: string, version?: string): Promise<void> {
  return invoke('soft_clear_log', { softId, logName, version: version ?? null })
}

export function softSaveCredentials(
  softId: string,
  username: string,
  password: string,
  version?: string,
): Promise<string> {
  return invoke('soft_save_credentials', { softId, username, password, version: version ?? null })
}

export function softOpenDir(path: string): Promise<void> {
  return invoke('soft_open_dir', { path })
}

export function listenSoftInstallProgress(
  handler: (payload: SoftInstallProgress) => void,
): Promise<UnlistenFn> {
  return listen<SoftInstallProgress>('soft-install-progress', (event) => handler(event.payload))
}

export function syncProfiles(token: string, owner: string, passphrase?: string): Promise<number> {
  return invoke('sync_profiles', { token, owner, passphrase })
}

export interface CloudNote {
  id: string
  title: string
  content: string
  pinned: boolean
  deleted: boolean
  updated_ms: number
  kind: 'doc' | 'markdown' | 'mind' | 'flow' | 'sheet' | 'board' | 'folder'
  parent_id: string
}

export function cloudNotesPull(token: string): Promise<CloudNote[]> {
  return invoke('cloud_notes_pull', { token })
}

export function cloudNotesPush(token: string, notes: CloudNote[]): Promise<number> {
  return invoke('cloud_notes_push', { token, notes })
}

export interface CloudAd {
  id: number
  title: string
  slot: string
  content: string
  link: string
  image: string
}

function pickAdsPayload(data: unknown): CloudAd[] {
  if (Array.isArray(data)) return data as CloudAd[]
  if (data && typeof data === 'object' && Array.isArray((data as { ads?: unknown }).ads)) {
    return (data as { ads: CloudAd[] }).ads
  }
  return []
}

async function fetchAds(url: string): Promise<CloudAd[]> {
  const response = await fetch(url)
  if (!response.ok) return []
  return pickAdsPayload(await response.json())
}

function desktopVisitorId() {
  const key = 'xb-desktop-id'
  const existing = localStorage.getItem(key)
  if (existing) return existing
  const next = `d_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  localStorage.setItem(key, next)
  return next
}

export async function trackDesktopVisit(payload: {
  path: string
  page: string
  referrer?: string
  username?: string
}): Promise<boolean> {
  const visitorId = desktopVisitorId()
  try {
    await invoke('cloud_track_visit', {
      path: payload.path,
      page: payload.page,
      referrer: payload.referrer || '直接访问',
      visitorId,
      username: payload.username || '',
    })
    return true
  } catch {
    /* desktop stays on Tauri cloud; skip local website API */
    return false
  }
}

export async function cloudTrackAdClick(adId: number, source = 'client'): Promise<void> {
  try {
    await invoke('cloud_track_ad_click', { adId, source })
  } catch {
    /* ignore when cloud is unavailable */
  }
}

export async function cloudListAds(): Promise<CloudAd[]> {
  try {
    const ads = pickAdsPayload(await invoke('cloud_list_ads'))
    if (ads.length) return ads
  } catch {
    /* fallback to website API */
  }
  for (const url of ['/api/ads', 'http://127.0.0.1:5174/api/ads']) {
    try {
      const ads = await fetchAds(url)
      if (ads.length) return ads
    } catch {
      /* try next */
    }
  }
  return []
}

export function aiChat(
  messages: AiChatMessage[],
  cfg?: AiConfigPayload,
  effort?: string | null,
): Promise<string> {
  return invoke('ai_chat', { messages, cfg: cfg ?? null, effort: effort ?? null })
}

export function readLocalImage(path: string): Promise<{ name: string; mime: string; size: number; b64: string }> {
  return invoke('read_local_image', { path })
}

export interface LocalBytesFile {
  name: string
  path: string
  size: number
  bytes: number[]
}

export function readLocalBytes(path: string): Promise<LocalBytesFile> {
  return invoke('read_local_bytes', { path })
}

export function exportBatchToFolder(files: { name: string; bytes: number[] }[]): Promise<string> {
  return invoke('export_batch_to_folder', { files })
}

export interface NativePdfResult {
  engine: string
  saved_path: string
}

export function officeConvertToPdf(inputPath: string): Promise<NativePdfResult> {
  return invoke('office_convert_to_pdf', { inputPath })
}

export function aiTestConnection(cfg?: AiConfigPayload): Promise<string> {
  return invoke('ai_test_connection', { cfg: cfg ?? null })
}

export function aiListModels(cfg?: AiConfigPayload): Promise<{ id: string }[]> {
  return invoke('ai_list_models', { cfg: cfg ?? null })
}

export interface UptimeMonitor {
  id: string
  name: string
  url: string
  intervalSec: number
  timeoutSec: number
  keyword: string
  retries: number
  enabled: boolean
  channels: string[]
  status: 'pending' | 'up' | 'down' | string
  latencyMs?: number | null
  statusCode?: number | null
  message: string
  failStreak: number
  checkedAt: number
  upSince: number
}

export interface UptimeBeat {
  ok: boolean
  statusCode?: number | null
  latencyMs: number
  message: string
  at: number
}

export interface NotifyChannel {
  id: string
  name: string
  kind: 'webhook' | 'feishu' | string
  url: string
  enabled: boolean
}

export interface UptimeMonitorInput {
  id?: string
  name: string
  url: string
  intervalSec?: number
  timeoutSec?: number
  keyword?: string
  retries?: number
  enabled?: boolean
  channels?: string[]
}

export interface NotifyChannelInput {
  id?: string
  name: string
  kind: string
  url: string
  enabled?: boolean
}

export function uptimeList(): Promise<UptimeMonitor[]> {
  return invoke('uptime_list')
}

export function uptimeSave(input: UptimeMonitorInput): Promise<UptimeMonitor> {
  return invoke('uptime_save', { input })
}

export function uptimeDelete(id: string): Promise<void> {
  return invoke('uptime_delete', { id })
}

export function uptimeBeats(id: string, limit = 80): Promise<UptimeBeat[]> {
  return invoke('uptime_beats', { id, limit })
}

export function uptimeCheck(id: string): Promise<UptimeMonitor> {
  return invoke('uptime_check', { id })
}

export function uptimeChannels(): Promise<NotifyChannel[]> {
  return invoke('uptime_channels')
}

export function uptimeSaveChannel(input: NotifyChannelInput): Promise<NotifyChannel> {
  return invoke('uptime_save_channel', { input })
}

export function uptimeDeleteChannel(id: string): Promise<void> {
  return invoke('uptime_delete_channel', { id })
}

export function uptimeTestChannel(id: string): Promise<string> {
  return invoke('uptime_test_channel', { id })
}

export function listenUptimeBeat(handler: (monitor: UptimeMonitor) => void): Promise<UnlistenFn> {
  return listen<UptimeMonitor>('uptime-beat', (event) => handler(event.payload))
}

export function listenUptimeChecking(handler: (monitorId: string) => void): Promise<UnlistenFn> {
  return listen<string>('uptime-checking', (event) => handler(event.payload))
}

export interface CiRequest {
  id: string
  name: string
  gitUrl: string
  branch: string
  gitUser?: string
  gitToken?: string
  buildCmd: string
  artifact: string
}

export interface CiLogEvent {
  id: string
  line: string
}

export interface CiDoneEvent {
  id: string
  ok: boolean
  artifact: string
  isDir: boolean
  error: string
}

export function ciStart(job: CiRequest): Promise<void> {
  return invoke('ci_start', { job })
}

export function ciCancel(id: string): Promise<void> {
  return invoke('ci_cancel', { id })
}

export function ciActive(): Promise<string[]> {
  return invoke('ci_active')
}

export function listenCiLog(handler: (event: CiLogEvent) => void): Promise<UnlistenFn> {
  return listen<CiLogEvent>('ci-log', (event) => handler(event.payload))
}

export function listenCiDone(handler: (event: CiDoneEvent) => void): Promise<UnlistenFn> {
  return listen<CiDoneEvent>('ci-done', (event) => handler(event.payload))
}

export interface CiWebhookJob {
  id: string
  gitUrl: string
  branch: string
}

export interface CiWebhookConfigInput {
  enabled: boolean
  port: number
  secret: string
  feishuUrl?: string
  jobs: CiWebhookJob[]
}

export interface CiFeishuNotice {
  url: string
  title: string
  template: string
  text: string
}

export interface CiWebhookStatus {
  running: boolean
  port: number
  url: string
  lastMessage: string
  lastAt: number
}

export interface CiWebhookHit {
  jobId: string
  repo: string
  branch: string
  pusher: string
}

export function ciWebhookApply(input: CiWebhookConfigInput): Promise<CiWebhookStatus> {
  return invoke('ci_webhook_apply', { input })
}

export function ciWebhookStatus(): Promise<CiWebhookStatus> {
  return invoke('ci_webhook_status')
}

export function ciFeishuNotify(input: CiFeishuNotice): Promise<void> {
  return invoke('ci_feishu_notify', { input })
}

export function listenCiWebhook(handler: (event: CiWebhookHit) => void): Promise<UnlistenFn> {
  return listen<CiWebhookHit>('ci-webhook', (event) => handler(event.payload))
}

export interface PanFile {
  id: string
  name: string
  size: number
  isDir: boolean
  token?: string
}

export interface PanListResult {
  kind: string
  shareId: string
  passToken: string
  parentId: string
  files: PanFile[]
  truncated: boolean
}

export interface PanListRequest {
  url: string
  passcode?: string
  credential?: string
  parentId?: string
  passToken?: string
}

export interface PanDownloadRequest extends PanListRequest {
  saveDir: string
  files: PanFile[]
}

export interface PanProgress {
  jobId: string
  name: string
  received: number
  total: number
  status: 'running' | 'done' | 'error' | 'cancelled' | string
  message: string
  path: string
  credential?: string
}

export function panList(input: PanListRequest): Promise<PanListResult> {
  return invoke('pan_list', { req: input })
}

export function panDownload(input: PanDownloadRequest): Promise<string> {
  return invoke('pan_download', { req: input })
}

export function panCancel(id: string): Promise<void> {
  return invoke('pan_cancel', { id })
}

export function listenPanProgress(handler: (event: PanProgress) => void): Promise<UnlistenFn> {
  return listen<PanProgress>('pan-progress', (event) => handler(event.payload))
}

/** 统一 API 对象，便于批量导入 */
export const api = {
  getServiceStatus,
  startService,
  stopService,
  testMysql: testMysqlConnection,
  testMysqlConnection,
  testDbConnection,
  pickFile,
  mysqlConnect,
  testRedis: testRedisConnection,
  testRedisConnection,
  listDatabases,
  listTables,
  listSchemaObjects,
  getObjectDdl,
  listColumns,
  executeSql,
  saveTableEdits,
  executeSqlScript,
  runSqlFile,
  cancelSqlFile,
  listenSqlFileProgress,
  getTableDdl,
  rebuildSqliteTable,
  dumpDatabaseSql,
  dumpDatabaseSqlToFile,
  cancelDumpDatabaseSql,
  openTextFile,
  exportTextFile,
  writeTextFile,
  exportBytesFile,
  redisInfo,
  redisListDatabases,
  redisKeys,
  redisGet,
  redisReadKey,
  redisExecute,
  redisInspectKey,
  redisCreateKey,
  redisSaveString,
  redisDeleteKey,
  redisRenameKey,
  redisSetTtl,
  redisFlushDb,
  redisAddMember,
  redisUpdateMember,
  redisRemoveMember,
  ftpTestConnection,
  ftpConnect: async (req: FtpConnectRequest): Promise<FtpConnectResp> => {
    const result = await ftpConnect(req)
    return { ...result, cwd: '/', message: '\u8FDE\u63A5\u6210\u529F' }
  },
  ftpDisconnect,
  ftpListDir,
  ftpWrite,
  ftpResize,
  httpRequest,
  mitmStatus,
  mitmStart,
  mitmStop,
  mitmSetPaused,
  mitmSetSystemProxy,
  mitmInstallCa,
  mitmExportCa,
  ftpPickLocal,
  ftpInspectLocal,
  ftpUpload,
  ftpDownload,
  readTextFile,
  pickFolder,
  ftpMkdir,
  ftpRename,
  ftpRemove,
  ftpChmod,
  ftpDownloadDir,
  ftpExec,
  listSerialPorts,
  termConnect,
  tunnelConnect,
  cfTunnelListDomains,
  cfTunnelEnsureBinary,
  cfTunnelList,
  cfTunnelCreate,
  cfTunnelStart,
  cfTunnelStop,
  cfTunnelStats,
  cfTunnelUpdate,
  cfTunnelDelete,
  listenCfTunnelLog,
  rdpOpen,
  listSoftwareCatalog: async (refresh?: boolean): Promise<SoftwareItem[]> => {
    const items = await listSoftwareCatalog(refresh)
    return items.map((item) => ({
      ...item,
      icon: item.id,
      versions: item.versions.map((v) => ({
        ...v,
        size: v.size ?? '-',
        release_date: v.date ?? v.release_date ?? '-',
        installed: v.installed === true || item.installed_version === v.version,
      })),
    }))
  },
  installSoftware: (softwareId: string, version: string, options: InstallOptions) =>
    installSoftware(softwareId, version, options as unknown as InstallSoftwareOptions),
  listEnvRuntimes,
  getEnvRuntime,
  installEnvVersion: async (runtime: string, versionId: string) => {
    await installEnvVersion(runtime, versionId)
    return { message: '\u5B89\u88C5\u5DF2\u542F\u52A8' }
  },
  uninstallEnvVersion: async (runtime: string, versionId: string) => {
    await uninstallEnvVersion(runtime, versionId)
    return { message: '\u5378\u8F7D\u5B8C\u6210' }
  },
  switchEnvVersion: async (runtime: string, versionId: string, binPath?: string | null) => {
    await switchEnvVersion(runtime, versionId, binPath)
    return { message: '\u5207\u6362\u6210\u529F' }
  },
  getSettings,
  saveSettings,
  getAppInfo,
  cloudLatestRelease,
  loadProfiles,
  saveProfile,
  deleteProfile,
  cloudSendCode,
  cloudResetPassword,
  cloudRegister,
  cloudLogin,
  cloudLogout,
  cloudMe,
  syncProfiles,
  aiChat,
  aiTestConnection,
  aiListModels,
  uptimeList,
  uptimeSave,
  uptimeDelete,
  uptimeBeats,
  uptimeCheck,
  uptimeChannels,
  uptimeSaveChannel,
  uptimeDeleteChannel,
  uptimeTestChannel,
  listenUptimeBeat,
  listenUptimeChecking,
  ciStart,
  ciCancel,
  ciActive,
  listenCiLog,
  listenCiDone,
  ciWebhookApply,
  ciWebhookStatus,
  ciFeishuNotify,
  listenCiWebhook,
  panList,
  panDownload,
  panCancel,
  listenPanProgress,
  softListAll,
  softGetInstallRoot,
  softSetInstallRoot,
  softInstall,
  softInstallBrew: (softId: string) => invoke<void>('soft_install_brew', { softId }),
  softCancelInstall,
  softUninstall,
  softStart,
  softStop,
  softRestart,
  softUseVersion,
  softReadConfig,
  softSaveConfig,
  softResetConfig,
  softReadLog,
  softClearLog,
  softSaveCredentials,
  softOpenDir,
  listenSoftInstallProgress,
}

export default api
