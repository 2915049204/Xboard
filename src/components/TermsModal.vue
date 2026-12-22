<script setup lang="ts">
import { NButton, NModal } from 'naive-ui'

defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [boolean] }>()

function close() {
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    :auto-focus="false"
    :trap-focus="false"
    :z-index="4500"
    @update:show="emit('update:show', $event)"
  >
    <div class="terms-card" role="dialog" aria-label="Xboard 服务条款">
      <header class="terms-head">
        <div>
          <h3>Xboard Free 服务条款</h3>
          <p>更新日期：2026 年 11 月 · 适用于 Xboard 桌面端及配套云同步服务</p>
        </div>
        <button type="button" class="terms-close" aria-label="关闭" @click="close">×</button>
      </header>

      <div class="terms-body">
        <section>
          <h4>一、服务说明</h4>
          <p>
            Xboard 是一款跨平台桌面开发与运维工作台，提供数据库连接管理（MySQL / PostgreSQL / SQLite / Redis 等）、SSH 终端与文件管理、API 调试与压测、内网穿透、云笔记、AI 助手及效率工具箱等功能。使用本软件或注册账号即表示您已阅读并同意本条款。
          </p>
        </section>

        <section>
          <h4>二、账号与设备管理</h4>
          <p>
            无需登录即可保存任意数量的本地连接。使用跨设备同步时，请妥善保管账号密码和独立同步口令。您可以在「账户中心 → 登录设备」中移除不再使用的设备。
          </p>
        </section>

        <section>
          <h4>三、免费使用范围</h4>
          <p>
            本版不收取客户端使用费，也不限制开发连接、运维连接或穿透隧道数量。云同步需要配置服务端。AI、域名和网络等外部资源的费用与用量限制由服务提供方决定。
          </p>
        </section>

        <section>
          <h4>四、数据安全与隐私保护</h4>
          <p>
            1. 您的数据库与服务器连接凭据在本机使用 AES-256-GCM 加密存储；选择「离线数据」模式时，所有配置与笔记仅保留在您的本地设备中。
          </p>
          <p>
            2. 连接同步时，密码等凭据会在客户端加密。服务端仍可查看连接名称、类型、主机、端口和用户名。云笔记单独同步，请勿在笔记中存放敏感凭据。
          </p>
          <p>
            3. 如需彻底清除云端数据，您可随时在「账户中心 → 账号设置」中注销账户。
          </p>
        </section>

        <section>
          <h4>五、合规使用规范</h4>
          <p>
            1. 您仅可将本软件用于拥有合法授权的数据库、服务器及网络环境，不得利用本软件（含 SSH、压测、抓包、内网穿透等功能）从事未经授权的访问、攻击测试、恶意爬取或任何违反法律法规的活动。
          </p>
          <p>
            2. 对于违反合规要求或滥用服务的账号，我们保留暂停或终止云端服务的权利。
          </p>
        </section>

        <section>
          <h4>六、条款更新与免责声明</h4>
          <p>
            1. 因不可抗力、第三方网络故障、云服务商维护或您自行操作失误（如误删表、误执行高危 SQL/Shell 命令）造成的数据损失，请务必提前做好备份，本软件不承担由此产生的间接损失。
          </p>
          <p>
            2. 我们可能会随产品迭代适时修订本条款并在软件内更新展示，继续使用即视为接受修订后的内容。
          </p>
        </section>
      </div>

      <footer class="terms-foot">
        <NButton type="primary" size="small" @click="close">我已阅读并同意</NButton>
      </footer>
    </div>
  </NModal>
</template>

<style scoped>
.terms-card {
  width: 580px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 64px);
  display: flex;
  flex-direction: column;
  background: var(--xb-surface, #fff);
  color: var(--xb-text, #111);
  border-radius: 14px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.22);
  overflow: hidden;
}

.terms-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--xb-border, rgba(0, 0, 0, 0.08));
}

.terms-head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.terms-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--xb-text-muted, #888);
}

.terms-close {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--xb-text-muted, #888);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.terms-close:hover {
  background: rgba(0, 0, 0, 0.06);
  color: var(--xb-text, #111);
}

.terms-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 22px;
  font-size: 13px;
  line-height: 1.72;
  color: var(--xb-text-secondary, #444);
}

.terms-body section + section {
  margin-top: 14px;
}

.terms-body h4 {
  margin: 0 0 6px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--xb-text, #111);
}

.terms-body p {
  margin: 0 0 6px;
}

.terms-foot {
  display: flex;
  justify-content: flex-end;
  padding: 12px 22px 16px;
  border-top: 1px solid var(--xb-border, rgba(0, 0, 0, 0.08));
}

html.dark .terms-close:hover {
  background: rgba(255, 255, 255, 0.1);
}
</style>
