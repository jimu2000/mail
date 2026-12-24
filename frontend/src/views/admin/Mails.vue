<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useSessionStorage } from '@vueuse/core'
import { useScopedI18n } from '@/i18n/app'

import { useGlobalState } from '../../store'
import { api } from '../../api'
import MailBox from '../../components/MailBox.vue';

const { adminMailTabAddress, openSettings } = useGlobalState()
const message = useMessage()

const { t } = useScopedI18n('views.admin.Mails')

const mailBoxKey = ref("")
// Persisted for the session so returning from a mail detail (or switching
// admin tabs) keeps the selected domain / mailbox instead of resetting.
const selectedDomain = useSessionStorage('adminMailTabDomain', '')
const selectedMailbox = useSessionStorage('adminMailTabMailbox', '')
const mailboxOptions = ref([])
const mailboxLoading = ref(false)
let mailboxSearchTimer = null
let mailboxRequestSeq = 0

const domainOptions = computed(() => [
    { label: t('allDomains'), value: '' },
    ...(openSettings.value.domains || []),
])

const effectiveAddress = computed(() =>
    (adminMailTabAddress.value || '').trim() || selectedMailbox.value || ''
)

const queryMail = () => {
    adminMailTabAddress.value = (adminMailTabAddress.value || '').trim();
    mailBoxKey.value = Date.now();
}

// Created sub-mailboxes for the selected domain (all domains when blank),
// via the existing admin API. Pages until exhausted; keyword search is
// delegated to the server `query` filter so large lists stay usable.
const loadMailboxes = async (keyword = '') => {
    const seq = ++mailboxRequestSeq
    mailboxLoading.value = true
    try {
        const options = []
        const pageSize = 100
        for (let offset = 0; offset < 2000; offset += pageSize) {
            const params = new URLSearchParams({ limit: pageSize, offset })
            if (selectedDomain.value) params.set('domain', selectedDomain.value)
            if (keyword) params.set('query', keyword)
            const { results, count } = await api.fetch(`/admin/address?${params}`)
            if (seq !== mailboxRequestSeq) return
            for (const row of results || []) {
                options.push({
                    label: row.mail_count != null ? `${row.name} (${row.mail_count})` : row.name,
                    value: row.name,
                })
            }
            if (!results?.length || results.length < pageSize
                || (typeof count === 'number' && count > 0 && options.length >= count)) {
                break
            }
        }
        // Keep the current selection visible even if it is outside this page/search.
        if (selectedMailbox.value
            && !options.some((option) => option.value === selectedMailbox.value)) {
            options.unshift({ label: selectedMailbox.value, value: selectedMailbox.value })
        }
        mailboxOptions.value = options
    } catch (error) {
        if (seq === mailboxRequestSeq) {
            message.error(error.message || t('loadMailboxesFailed'))
        }
    } finally {
        if (seq === mailboxRequestSeq) mailboxLoading.value = false
    }
}

const onMailboxSearch = (keyword) => {
    clearTimeout(mailboxSearchTimer)
    mailboxSearchTimer = setTimeout(() => loadMailboxes((keyword || '').trim()), 300)
}

watch(selectedDomain, async (domain, previous) => {
    if (previous === undefined) return
    if (domain == null) { selectedDomain.value = ''; return }
    // A mailbox from another domain no longer applies.
    if (domain && selectedMailbox.value
        && !selectedMailbox.value.toLowerCase().endsWith(`@${domain.toLowerCase()}`)) {
        selectedMailbox.value = ''
        adminMailTabAddress.value = ''
    }
    await loadMailboxes()
    queryMail()
})

watch(selectedMailbox, (mailbox) => {
    if (mailbox == null) { selectedMailbox.value = ''; return }
    adminMailTabAddress.value = mailbox || ''
    queryMail()
})

onMounted(async () => {
    if (selectedMailbox.value && !adminMailTabAddress.value) {
        adminMailTabAddress.value = selectedMailbox.value
    }
    await loadMailboxes()
})

const fetchMailData = async (limit, offset) => {
    const params = new URLSearchParams({ limit, offset })
    if (effectiveAddress.value) {
        params.set('address', effectiveAddress.value)
    } else if (selectedDomain.value) {
        params.set('domain', selectedDomain.value)
    }
    return await api.fetch(`/admin/mails?${params}`);
}

const deleteMail = async (curMailId) => {
    await api.fetch(`/admin/mails/${curMailId}`, { method: 'DELETE' });
};
</script>

<template>
    <div style="margin-top: 10px;">
        <div class="mail-history-filters">
            <n-select v-model:value="selectedDomain" :options="domainOptions"
                :placeholder="t('selectDomain')" filterable clearable />
            <n-select v-model:value="selectedMailbox" :options="mailboxOptions"
                :placeholder="t('selectMailbox')" :loading="mailboxLoading"
                filterable clearable remote @search="onMailboxSearch" />
            <n-input-group class="mail-history-address">
                <n-input v-model:value="adminMailTabAddress" :placeholder="t('addressQueryTip')"
                    @keydown.enter="queryMail" clearable />
                <n-button @click="queryMail" type="primary" tertiary>
                    {{ t('query') }}
                </n-button>
            </n-input-group>
        </div>
        <div style="margin-top: 10px;"></div>
        <MailBox :key="mailBoxKey" :enableUserDeleteEmail="true" :fetchMailData="fetchMailData"
            :deleteMail="deleteMail" :showFilterInput="true" />
    </div>
</template>

<style scoped>
.mail-history-filters {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 8px;
    align-items: center;
}

.mail-history-filters>* {
    min-width: 0;
}

@media (max-width: 640px) {
    .mail-history-filters {
        grid-template-columns: 1fr;
    }

    .mail-history-address {
        width: 100%;
    }
}
</style>
