<template>
  <div class="af-background-jobs-all-popup flex flex-col w-full sm:w-[48rem] max-w-full">
    <div class="flex items-center gap-3 px-5 py-4 border-b border-lightDialogBreakLine dark:border-darkDialogBreakLine">
      <h3 class="flex-1 text-base font-semibold text-lightDialogHeaderText dark:text-darkDialogHeaderText">{{ t('All jobs') }}</h3>
      <Button type="button" variant="ghost" size="sm" iconOnly :aria-label="t('Close Modal')" @click="closeModal()">
        <IconX />
      </Button>
    </div>
    <div class="px-5 py-4">
      <Table :columns="columns" :data="loadJobsPage" :pageSize="10">
        <template #cell:name="{ item }">
          <!-- a button, not a row click, so the job details open from the keyboard as well -->
          <button
            type="button"
            class="af-background-jobs-all-name rounded-sm font-medium text-left hover:underline focus:outline-none focus-visible:ring-[3px] focus-visible:ring-lightFocusRing dark:focus-visible:ring-darkFocusRing"
            @click="openJobInfo(item.id)"
          >
            {{ item.name }}
          </button>
        </template>
        <template #cell:status="{ item }">
          <StateToIcon :job="item" showLabel />
        </template>
        <template #cell:progress="{ item }">
          <span class="tabular-nums">{{ item.progress }}%</span>
        </template>
        <template #cell:createdAt="{ item }">
          {{ formatDateTime(item.createdAt) }}
        </template>
        <template #cell:finishedAt="{ item }">
          {{ item.finishedAt ? formatDateTime(item.finishedAt) : '—' }}
        </template>
      </Table>
    </div>
    <Modal ref="jobInfoModal" removeFromDomOnClose :aria-label="selectedJob?.name">
      <JobInfoPopup v-if="selectedJob" :job="selectedJob" :meta="meta" :closeModal="() => jobInfoModal!.close()" />
    </Modal>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconX } from '@iconify-prerendered/vue-lucide';
import { Button, Modal, Table } from '@/afcl';
import { callAdminForthApi, formatDateTime } from '@/utils';
import StateToIcon from './StateToIcon.vue';
import JobInfoPopup from './JobInfoPopup.vue';
import type { IJob } from './utils';
import { useBackgroundJobApi } from './useBackgroundJobApi';

const props = defineProps<{
  meta: {
    pluginInstanceId: string;
  };
  closeModal: () => void;
}>();

const { t } = useI18n();
const jobApi = useBackgroundJobApi();
const jobInfoModal = ref<InstanceType<typeof Modal> | null>(null);
const selectedJob = ref<IJob | null>(null);

const columns = computed(() => [
  { label: t('Name'), fieldName: 'name' },
  { label: t('Status'), fieldName: 'status' },
  { label: t('Progress'), fieldName: 'progress' },
  { label: t('Created at'), fieldName: 'createdAt' },
  { label: t('Finished at'), fieldName: 'finishedAt' },
]);

// the job info opens in a modal of this popup: the global job info modal is mounted earlier and would open under it
async function openJobInfo(jobId: string) {
  selectedJob.value = await jobApi.fetchJobInfo(jobId);
  if (selectedJob.value) {
    jobInfoModal.value!.open();
  }
}

function loadJobsPage({ offset, limit }: { offset: number; limit: number }) {
  return callAdminForthApi({
    path: `/plugin/${props.meta.pluginInstanceId}/get-jobs-page`,
    method: 'POST',
    body: { offset, limit },
  });
}
</script>
