import { ref } from 'vue';
import { callAdminForthApi } from '@/utils';
import { useAdminforth } from '@/adminforth';
import { defineStore } from 'pinia'

export const useBackgroundJobApi = defineStore('jobInfo', () => {
  const currentJob = ref<any>(null);
  const isOpened = ref(false);
  const adminforth = useAdminforth();

  async function fetchJobInfo(jobId: string) {
    try {
      const res = await callAdminForthApi({
        path: `/plugin/get-background-job-info`,
        method: 'POST',
        body: { jobId },
      });

      if (res && res.ok) {
        return res.job;
      }
      adminforth.alert({ variant: 'danger', message: res?.message || 'Failed to load job info' });
    } catch (e) {
      console.error('OpenJobInfoPopup error', e);
      adminforth.alert({ variant: 'danger', message: 'Failed to load job info' });
    }
    return null;
  }

  async function openJobInfoPopup(jobId: string) {
    if (jobId == null || jobId === '') return null;
    const job = await fetchJobInfo(jobId);
    if (job) {
      currentJob.value = job;
      isOpened.value = true;
    }
    return job;
  }

  function setIsOpened(value: boolean) {
    isOpened.value = value;
  }

  function clearCurrentJob() {
    currentJob.value = null;
  }

  function updateCurrentJob(jobData: any) {
    currentJob.value = { ...currentJob.value, ...jobData };
  }

  return {
    currentJob,
    isOpened,
    fetchJobInfo,
    openJobInfoPopup,
    setIsOpened,
    clearCurrentJob,
    updateCurrentJob
  };
});