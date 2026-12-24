<script setup>
import { ref, reactive, onMounted } from 'vue';
import { useScopedI18n } from '@/i18n/app'
import { api } from '../../api'

const { t } = useScopedI18n('views.admin.PushSettings')

// Push settings (distribution frontend draft).
//
// Existing backend (verified by the coordinator against the full codebase):
//   GET/POST /admin/webhook/settings, GET/POST /admin/mail_webhook/settings,
//   POST /admin/mail_webhook/test, GET/POST /admin/telegram/settings,
//   GET /admin/telegram/status. No unified push-settings endpoint, and no
//   settings endpoints for Bark, mbark/ntfy or PushPlus yet. Note the
//   existing webhook settings endpoint returns the full settings incl. URL
//   to the frontend; the aggregate endpoint below must mask server-side.
// Backend contract agreed for the new unified endpoints:
//   GET  /admin/push/settings
//        -> { channels: { <id>: { enabled, configured, ...nonSecretFields,
//                                 secretConfigured: { <field>: true|false } } } }
//        The server must never return a stored secret value.
//   PUT  /admin/push/settings
//        body { channel, enabled, ...nonSecretFields, secrets: { <field>: value } }
//        A secret field that is omitted or empty means "unchanged".
//        Clearing a secret needs an explicit clearSecrets: [<field>] entry.
//   POST /admin/push/test   body { channel } -> { ok, error? }
// All calls go through api.fetch, i.e. the existing admin-password auth.
// Secrets typed here live only in this component's memory until save,
// are cleared right after, and are never logged or persisted client-side.

const CHANNELS = [
    {
        id: 'bark', name: 'Bark',
        fields: [
            { key: 'endpoint', labelKey: 'barkEndpoint', secret: true },
            { key: 'encryptionKey', labelKey: 'barkEncryptionKey', secret: true },
            { key: 'group', labelKey: 'barkGroup', secret: false },
        ],
    },
    {
        id: 'mbark', name: 'mbark',
        fields: [
            { key: 'server', labelKey: 'mbarkServer', secret: false },
            { key: 'topic', labelKey: 'mbarkTopic', secret: true },
            { key: 'token', labelKey: 'mbarkToken', secret: true },
        ],
    },
    {
        id: 'ntfy', name: 'ntfy',
        fields: [
            { key: 'server', labelKey: 'ntfyServer', secret: false },
            { key: 'topic', labelKey: 'ntfyTopic', secret: true },
            { key: 'token', labelKey: 'ntfyToken', secret: true },
        ],
    },
    {
        id: 'telegram', name: 'Telegram',
        fields: [
            { key: 'botToken', labelKey: 'telegramBotToken', secret: true },
            { key: 'chatId', labelKey: 'telegramChatId', secret: true },
        ],
    },
    {
        id: 'webhook', name: 'Webhook',
        fields: [
            { key: 'url', labelKey: 'webhookUrl', secret: true },
            { key: 'signingSecret', labelKey: 'webhookSigningSecret', secret: true },
        ],
    },
    {
        // "plus" = PushPlus（推送加）per the owner's earlier mention;
        // adoption/channel choice still to be confirmed.
        id: 'pushplus', name: 'PushPlus',
        fields: [
            { key: 'token', labelKey: 'pushplusToken', secret: true },
            { key: 'channel', labelKey: 'pushplusChannel', secret: false, default: 'wechat' },
            { key: 'topic', labelKey: 'pushplusTopic', secret: false },
            { key: 'url', labelKey: 'pushplusUrl', secret: false },
        ],
    },
    {
        id: 'serverchan', name: 'Server酱',
        fields: [
            { key: 'sendKey', labelKey: 'serverchanSendKey', secret: true },
            { key: 'url', labelKey: 'serverchanUrl', secret: false },
        ],
    },
]

const dedupSeconds = ref(300)
const loading = ref(false)
const loadError = ref('')
const state = reactive({})

for (const channel of CHANNELS) {
    state[channel.id] = {
        enabled: false,
        configured: false,
        secretConfigured: {},
        values: {},      // non-secret fields, editable
        secrets: {},     // write-only; empty = unchanged
        saving: false,
        testing: false,
        message: '',
    }
}

const statusText = (channel) => {
    const s = state[channel.id]
    if (!s.configured) return t('notConfigured')
    return s.enabled ? t('enabledConfigured') : t('disabledConfigured')
}

const loadSettings = async () => {
    loading.value = true
    loadError.value = ''
    try {
        const data = await api.fetch('/admin/push/settings')
        const channels = data?.channels ?? {}
        dedupSeconds.value = data?.settings?.dedupSeconds ?? 300
        for (const channel of CHANNELS) {
            const remote = channels[channel.id] ?? {}
            const s = state[channel.id]
            s.enabled = !!remote.enabled
            s.configured = !!remote.configured
            s.secretConfigured = remote.secretConfigured ?? {}
            for (const field of channel.fields) {
                if (!field.secret) s.values[field.key] = remote[field.key] ?? field.default ?? ''
                s.secrets[field.key] = ''
            }
        }
    } catch (e) {
        loadError.value = e?.message || String(e)
    } finally {
        loading.value = false
    }
}

const saveChannel = async (channel) => {
    const s = state[channel.id]
    s.saving = true
    s.message = ''
    try {
        const secrets = {}
        for (const field of channel.fields) {
            if (field.secret && s.secrets[field.key]) {
                secrets[field.key] = s.secrets[field.key]
            }
        }
        await api.fetch('/admin/push/settings', {
            method: 'PUT',
            body: JSON.stringify({
                channel: channel.id,
                enabled: s.enabled,
                ...s.values,
                secrets,
            }),
        })
        s.message = t('saved')
        await loadSettings()
    } catch (e) {
        s.message = e?.message || String(e)
    } finally {
        // never keep typed secrets around after a save attempt
        for (const field of channel.fields) s.secrets[field.key] = ''
        s.saving = false
    }
}

const testChannel = async (channel) => {
    const s = state[channel.id]
    s.testing = true
    s.message = ''
    try {
        const data = await api.fetch('/admin/push/test', {
            method: 'POST',
            body: JSON.stringify({ channel: channel.id }),
        })
        s.message = data?.ok ? t('testSent') : (data?.error || t('testFailed'))
    } catch (e) {
        s.message = e?.message || String(e)
    } finally {
        s.testing = false
    }
}

const saveDedup = async () => {
    await api.fetch('/admin/push/settings', { method: 'PUT',
        body: JSON.stringify({ dedupSeconds: dedupSeconds.value }) })
    await loadSettings()
}
onMounted(loadSettings)
</script>
<template>
    <div class="push-settings">
        <div v-if="loading" class="hint">{{ t('loading') }}</div>
        <div v-else-if="loadError" class="hint">
            {{ t('loadFailed') }}：{{ loadError }}
            <n-button size="small" tertiary @click="loadSettings">{{ t('retry') }}</n-button>
        </div>
        <div class="channel-card"><div class="channel-head">
            <span class="channel-name">去重窗口 Dedup (秒)</span>
            <n-input-number v-model:value="dedupSeconds" :min="0" :max="86400" style="width:150px" />
            <n-button tertiary @click="saveDedup">保存</n-button></div>
            <span class="hint">同一验证码/链接在此窗口内只推一次，0=不去重。</span></div>
        <div v-for="channel in CHANNELS" :key="channel.id" class="channel-card">
            <div class="channel-head">
                <span class="channel-name">{{ channel.name }}</span>
                <span class="channel-status">{{ statusText(channel) }}</span>
                <n-switch v-model:value="state[channel.id].enabled"
                    :disabled="!state[channel.id].configured
                        && !channel.fields.some((f) => f.secret && state[channel.id].secrets[f.key])" />
            </div>
            <div v-for="field in channel.fields" :key="field.key" class="field-row">
                <label class="field-label">{{ t(field.labelKey) }}</label>
                <n-input v-if="field.secret" v-model:value="state[channel.id].secrets[field.key]"
                    type="password" show-password-on="click" autocomplete="off" clearable
                    :placeholder="state[channel.id].secretConfigured[field.key]
                        ? t('secretConfiguredTip') : t('secretEmptyTip')" />
                <n-input v-else v-model:value="state[channel.id].values[field.key]" clearable
                    :placeholder="t(field.labelKey)" />
            </div>
            <div class="channel-actions">
                <n-button type="primary" tertiary :loading="state[channel.id].saving"
                    @click="saveChannel(channel)">
                    {{ t('save') }}
                </n-button>
                <n-button tertiary :loading="state[channel.id].testing"
                    :disabled="!state[channel.id].configured"
                    @click="testChannel(channel)">
                    {{ t('sendTest') }}
                </n-button>
                <span v-if="state[channel.id].message" class="hint">
                    {{ state[channel.id].message }}
                </span>
            </div>
        </div>
    </div>
</template>
<style scoped>
.push-settings {
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 100%;
    box-sizing: border-box;
}
.channel-card {
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 8px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-sizing: border-box;
}
.channel-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
}
.channel-name {
    font-weight: 600;
}
.channel-status {
    font-size: 12px;
    opacity: 0.75;
    margin-right: auto;
}
.field-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.field-label {
    font-size: 12px;
    opacity: 0.8;
}
.channel-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}
.hint {
    font-size: 12px;
    opacity: 0.75;
    overflow-wrap: anywhere;
}
@media (max-width: 640px) {
    .channel-actions > button {
        flex: 1 1 40%;
        min-height: 44px;
    }
}
</style>
