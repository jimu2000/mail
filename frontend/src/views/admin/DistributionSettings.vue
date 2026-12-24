<script setup>
import { ref, reactive, onMounted } from 'vue';
import { api } from '../../api';

// Detailed distribution settings: domains + general policy.
// Backend: GET/PUT /admin/distribution/settings,
// GET/POST/PUT/DELETE /admin/domains[/:domain]
const loading = ref(false); const msg = ref('');
const s = reactive({
  translation: { enabled: true, autoTranslate: false, targetMode: 'follow_ui', targetLanguage: 'zh-CN' },
  retentionDays: 0, attachmentsEnabled: true,
  share: { enabled: true, defaultDays: 7, defaultMaxViews: 10, requirePassword: false },
  remoteImages: { blockByDefault: true }, adminSessionMinutes: 0,
});
const domains = ref([]);
const newDomain = reactive({ domain: '', enabled: true, is_default: false, catch_all: true, max_addresses: 0, allow_subdomain: false });
const LANGS = ['zh-CN','zh-TW','en','ja','ko','de','fr','es','ru','ar','pt-BR','it','vi']
  .map(v => ({ label: v, value: v }));

async function load() {
  loading.value = true;
  try {
    Object.assign(s, await api.fetch('/admin/distribution/settings'));
    domains.value = await api.fetch('/admin/domains');
  } catch (e) { msg.value = e?.message || String(e); }
  finally { loading.value = false; }
}
async function save() {
  try {
    await api.fetch('/admin/distribution/settings', { method: 'PUT', body: JSON.stringify(s) });
    msg.value = '已保存 Saved';
  } catch (e) { msg.value = e?.message || String(e); }
}
async function saveDomain(d) {
  // Only one default domain: clear the flag on the others first.
  if (d.is_default) for (const o of domains.value)
    if (o !== d && o.is_default) { o.is_default = 0; await putDomain(o); }
  await putDomain(d); msg.value = '域名已保存 Domain saved'; await load();
}
const putDomain = (d) => api.fetch(`/admin/domains/${encodeURIComponent(d.domain)}`, {
  method: 'PUT', body: JSON.stringify({ domain: d.domain, enabled: !!d.enabled,
    is_default: !!d.is_default, catch_all: !!d.catch_all,
    max_addresses: Number(d.max_addresses) || 0, allow_subdomain: !!d.allow_subdomain }) });
async function addDomain() {
  if (!newDomain.domain.trim()) return;
  await saveDomain({ ...newDomain, domain: newDomain.domain.trim().toLowerCase() });
  newDomain.domain = '';
}
async function removeDomain(d) {
  await api.fetch(`/admin/domains/${encodeURIComponent(d.domain)}`, { method: 'DELETE' });
  await load();
}
onMounted(load);
</script>
<template>
  <div class="dist-settings">
    <div v-if="loading" class="hint">加载中… Loading…</div>
    <n-card title="域名管理 Domains" size="small">
      <div v-for="d in domains" :key="d.domain" class="domain-row">
        <b class="domain-name">{{ d.domain }}</b>
        <label>启用 <n-switch v-model:value="d.enabled" :checked-value="1" :unchecked-value="0" /></label>
        <label>默认域 <n-switch v-model:value="d.is_default" :checked-value="1" :unchecked-value="0" /></label>
        <label>catch-all <n-switch v-model:value="d.catch_all" :checked-value="1" :unchecked-value="0" /></label>
        <label>子域名 <n-switch v-model:value="d.allow_subdomain" :checked-value="1" :unchecked-value="0" /></label>
        <label>地址上限(0=不限) <n-input-number v-model:value="d.max_addresses" :min="0" style="width:130px" /></label>
        <n-button size="small" type="primary" tertiary @click="saveDomain(d)">保存</n-button>
        <n-button size="small" type="error" tertiary @click="removeDomain(d)">删除</n-button>
      </div>
      <div class="domain-row">
        <n-input v-model:value="newDomain.domain" placeholder="new.example.com" style="width:220px" />
        <n-button size="small" tertiary @click="addDomain">添加域名 Add</n-button>
      </div>
      <p class="hint">停用域名停收新邮件、保留历史；默认域用于新建地址默认选择。</p>
    </n-card>

    <n-card title="翻译 Translation" size="small">
      <div class="row"><span>启用翻译</span><n-switch v-model:value="s.translation.enabled" /></div>
      <div class="row"><span>自动翻译（打开邮件即译）</span><n-switch v-model:value="s.translation.autoTranslate" /></div>
      <div class="row"><span>目标语言</span>
        <n-radio-group v-model:value="s.translation.targetMode">
          <n-radio value="follow_ui">跟随界面语言</n-radio>
          <n-radio value="fixed">固定语言</n-radio>
        </n-radio-group>
        <n-select v-if="s.translation.targetMode === 'fixed'" v-model:value="s.translation.targetLanguage"
          :options="LANGS" style="width:140px" />
      </div>
    </n-card>

    <n-card title="邮件与附件 Mail & Attachments" size="small">
      <div class="row"><span>邮件保留天数（0=永久，自动清理）</span>
        <n-input-number v-model:value="s.retentionDays" :min="0" :max="3650" style="width:140px" /></div>
      <div class="row"><span>附件预览/下载</span><n-switch v-model:value="s.attachmentsEnabled" /></div>
      <div class="row"><span>远程图片默认阻断（防追踪像素）</span>
        <n-switch v-model:value="s.remoteImages.blockByDefault" /></div>
    </n-card>

    <n-card title="分享链接 Share Links" size="small">
      <div class="row"><span>启用分享</span><n-switch v-model:value="s.share.enabled" /></div>
      <div class="row"><span>默认有效天数</span>
        <n-input-number v-model:value="s.share.defaultDays" :min="1" :max="90" style="width:140px" /></div>
      <div class="row"><span>默认最大查看次数</span>
        <n-input-number v-model:value="s.share.defaultMaxViews" :min="1" :max="1000" style="width:140px" /></div>
      <div class="row"><span>强制口令</span><n-switch v-model:value="s.share.requirePassword" /></div>
    </n-card>

    <n-card title="管理员会话 Admin Session" size="small">
      <div class="row"><span>会话时长分钟（0=关浏览器失效）</span>
        <n-input-number v-model:value="s.adminSessionMinutes" :min="0" :max="10080" style="width:140px" /></div>
    </n-card>

    <div class="actions">
      <n-button type="primary" @click="save">保存全部设置 Save</n-button>
      <span class="hint">{{ msg }}</span>
    </div>
  </div>
</template>
<style scoped>
.dist-settings { display:flex; flex-direction:column; gap:12px; margin-top:10px; box-sizing:border-box; }
.row,.domain-row { display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:6px 0; }
.row > span { min-width:240px; }
.domain-name { min-width:180px; overflow-wrap:anywhere; }
.hint { font-size:12px; opacity:.75; }
.actions { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
@media (max-width:640px){ .row>span{min-width:0;flex:1} .actions>button{min-height:44px;flex:1} }
</style>
