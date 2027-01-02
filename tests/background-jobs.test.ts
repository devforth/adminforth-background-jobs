import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const adminforthMock = vi.hoisted(() => {
  class AdminForthPlugin {
    adminforth: any;
    pluginInstanceId = 'test-plugin';
    resourceConfig: any;

    constructor(public options: any) {}

    modifyResourceConfig(adminforth: any, resourceConfig: any) {
      this.adminforth = adminforth;
      this.resourceConfig = resourceConfig;
    }

    componentPath(file: string) {
      return `component:${file}`;
    }
  }

  return {
    AdminForthPlugin,
    Filters: {
      AND: (...subFilters: any[]) => ({ operator: 'AND', subFilters }),
      EQ: (field: string, value: any) => ({ field, operator: 'EQ', value }),
      IN: (field: string, value: any[]) => ({ field, operator: 'IN', value }),
      IS_EMPTY: (field: string) => ({ field, operator: 'IS_EMPTY' }),
      IS_NOT_EMPTY: (field: string) => ({ field, operator: 'IS_NOT_EMPTY' }),
      OR: (...subFilters: any[]) => ({ operator: 'OR', subFilters }),
    },
    Sorts: {
      ASC: (field: string) => ({ direction: 'ASC', field }),
      DESC: (field: string) => ({ direction: 'DESC', field }),
    },
    afLogger: {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    },
  };
});

const levelMock = vi.hoisted(() => {
  class Level {
    static stores = new Map<string, Map<string, string>>();

    store: Map<string, string>;

    constructor(public path: string) {
      if (!Level.stores.has(path)) {
        Level.stores.set(path, new Map());
      }
      this.store = Level.stores.get(path)!;
    }

    async close() {}

    async del(key: string) {
      this.store.delete(key);
    }

    async get(key: string) {
      return this.store.get(key);
    }

    async put(key: string, value: string) {
      this.store.set(key, value);
    }
  }

  return { Level };
});

vi.mock('adminforth', () => adminforthMock);
vi.mock('level', () => ({ Level: levelMock.Level }));

import BackgroundJobsPlugin from '../index';
import type { PluginOptions } from '../types';

const options: PluginOptions = {
  createdAtField: 'createdAt',
  finishedAtField: 'finishedAt',
  jobHandlerField: 'jobHandler',
  levelDbPath: 'memory:/',
  nameField: 'name',
  progressField: 'progress',
  startedByField: 'startedBy',
  stateField: 'state',
  statusField: 'status',
};

const resourceConfig = {
  columns: [
    { name: 'id', primaryKey: true },
    { name: options.createdAtField },
    { name: options.finishedAtField },
    { name: options.startedByField },
    { name: options.stateField },
    { name: options.progressField },
    { name: options.statusField },
    { name: options.nameField },
    { name: options.jobHandlerField },
  ],
  resourceId: 'backgroundJobs',
};

type MockFilter = {
  field?: string;
  operator?: string;
  subFilters?: MockFilter[];
  value?: any;
};

type MockSort = {
  direction: 'ASC' | 'DESC';
  field: string;
};

function clone<T>(value: T): T {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function matchesFilter(record: Record<string, any>, filter?: MockFilter): boolean {
  if (!filter) {
    return true;
  }
  if (filter.operator === 'AND') {
    return (filter.subFilters || []).every((subFilter) => matchesFilter(record, subFilter));
  }
  if (filter.operator === 'OR') {
    return (filter.subFilters || []).some((subFilter) => matchesFilter(record, subFilter));
  }
  if (filter.operator === 'IS_EMPTY') {
    return record[filter.field!] == null || record[filter.field!] === '';
  }
  if (filter.operator === 'IS_NOT_EMPTY') {
    return record[filter.field!] != null && record[filter.field!] !== '';
  }
  if (filter.operator === 'IN') {
    return filter.value.includes(record[filter.field!]);
  }
  return record[filter.field!] === filter.value;
}

function createMockResource(initialRecords: Record<string, any>[] = []) {
  const records = new Map<string, Record<string, any>>();
  let nextId = 1;

  for (const record of initialRecords) {
    records.set(record.id, clone(record));
  }

  const resource = {
    records,
    create: vi.fn(async (recordToCreate: Record<string, any>) => {
      const id = recordToCreate.id || `job-${nextId++}`;
      const createdRecord = {
        id,
        createdAt: `2026-06-11T00:00:0${nextId}.000Z`,
        finishedAt: null,
        ...clone(recordToCreate),
      };
      records.set(id, createdRecord);
      return { createdRecord, ok: true };
    }),
    count: vi.fn(async (filter?: MockFilter) => {
      return Array.from(records.values()).filter((record) => matchesFilter(record, filter)).length;
    }),
    get: vi.fn(async (filter: MockFilter) => {
      return Array.from(records.values()).find((record) => matchesFilter(record, filter)) || null;
    }),
    list: vi.fn(async (filter?: MockFilter, limit?: number, offset = 0, sort?: MockSort) => {
      let filteredRecords = Array.from(records.values()).filter((record) => matchesFilter(record, filter));

      if (sort?.direction === 'DESC') {
        filteredRecords = filteredRecords.sort((left, right) => String(right[sort.field]).localeCompare(String(left[sort.field])));
      } else if (sort?.direction === 'ASC') {
        filteredRecords = filteredRecords.sort((left, right) => String(left[sort.field]).localeCompare(String(right[sort.field])));
      }

      const end = limit == null ? undefined : offset + limit;
      return filteredRecords.slice(offset, end);
    }),
    update: vi.fn(async (id: string, patch: Record<string, any>) => {
      const record = records.get(id);
      if (!record) {
        return { error: 'not found', ok: false };
      }
      Object.assign(record, clone(patch));
      return { ok: true, updatedRecord: record };
    }),
  };

  return resource;
}

function createMockAdminforth(resource = createMockResource()) {
  return {
    config: {
      componentsToExplicitRegister: [],
      customization: {
        globalInjections: {
          header: [],
        },
      },
    },
    resource: vi.fn(() => resource),
    websocket: {
      publish: vi.fn(),
    },
  };
}

async function createHarness(initialRecords: Record<string, any>[] = []) {
  const resource = createMockResource(initialRecords);
  const adminforth = createMockAdminforth(resource);
  const plugin = new BackgroundJobsPlugin(options);

  await plugin.modifyResourceConfig(adminforth as any, clone(resourceConfig) as any);

  return { adminforth, plugin, resource };
}

function jobStorePath(jobId: string) {
  return `${options.levelDbPath}job_${jobId}`;
}

function getJobStore(jobId: string) {
  const store = levelMock.Level.stores.get(jobStorePath(jobId));
  if (!store) {
    throw new Error(`No mocked LevelDB store for job ${jobId}`);
  }
  return store;
}

function seedTasks(jobId: string, tasks: { state: Record<string, any>; status: string }[]) {
  const store = new Map<string, string>();
  store.set('_meta:count', String(tasks.length));
  tasks.forEach((task, index) => {
    store.set(index.toString(), JSON.stringify(task));
  });
  levelMock.Level.stores.set(jobStorePath(jobId), store);
  return store;
}

function readTask(jobId: string, taskIndex: number) {
  const rawTask = getJobStore(jobId).get(taskIndex.toString());
  return rawTask ? JSON.parse(rawTask) : undefined;
}

async function eventually(assertion: () => void | Promise<void>, timeoutMs = 1000) {
  const startedAt = Date.now();
  let lastError: unknown;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      await assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  if (lastError) {
    throw lastError;
  }
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

/**
 * Task handler which reports every started task and blocks until the test releases it by task name.
 */
function createGatedHandler() {
  const startedTasks: string[] = [];
  const gates = new Map<string, ReturnType<typeof createDeferred>>();

  const gateOf = (taskName: string) => {
    if (!gates.has(taskName)) {
      gates.set(taskName, createDeferred());
    }
    return gates.get(taskName)!;
  };

  const handler = vi.fn(async ({ getTaskStateField }: any) => {
    const taskName = await getTaskStateField('name');
    startedTasks.push(taskName);
    await gateOf(taskName).promise;
  });

  return {
    handler,
    release: (taskName: string) => gateOf(taskName).resolve(),
    startedTasks,
  };
}

function seedJob(overrides: Record<string, any> = {}) {
  return {
    createdAt: '2026-06-11T00:00:00.000Z',
    finishedAt: null,
    id: 'seed-job',
    jobHandler: 'handler',
    name: 'Seed job',
    progress: 0,
    startedBy: 'user-1',
    state: {},
    status: 'IN_PROGRESS',
    ...overrides,
  };
}

describe('BackgroundJobsPlugin job processing', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  it('starts a job, processes tasks, updates progress, and calls finish callbacks', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const beforeJobFinish = vi.fn();
    const onAllTasksDone = vi.fn();
    const handler = vi.fn(async ({ jobId, setTaskStateField, getTaskStateField, getState }) => {
      const fullState = await getState();
      const input = await getTaskStateField('input');

      expect(jobId).toBe('job-1');
      expect(fullState).toEqual({ input });

      await setTaskStateField('result', input * 2);
    });

    plugin.registerTaskHandler({
      beforeJobFinish,
      handler,
      jobHandlerName: 'double',
      onAllTasksDone,
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'Double numbers',
      { pk: 'user-1' } as any,
      [{ state: { input: 1 } }, { state: { input: 2 } }],
      'double',
      { source: 'unit-test' },
    );

    expect(jobId).toBe('job-1');
    expect(resource.create).toHaveBeenCalledWith({
      jobHandler: 'double',
      name: 'Double numbers',
      progress: 0,
      startedBy: 'user-1',
      state: { source: 'unit-test' },
      status: 'IN_PROGRESS',
    });

    await eventually(() => {
      expect(onAllTasksDone).toHaveBeenCalledWith({ failedTasks: 0, jobId, succeededTasks: 2 });
    });

    expect(handler).toHaveBeenCalledTimes(2);
    expect(readTask(jobId, 0)).toEqual({ state: { input: 1, result: 2 }, status: 'DONE' });
    expect(readTask(jobId, 1)).toEqual({ state: { input: 2, result: 4 }, status: 'DONE' });

    expect(resource.records.get(jobId)).toMatchObject({
      jobHandler: 'double',
      progress: 100,
      startedBy: 'user-1',
      state: { source: 'unit-test' },
      status: 'DONE',
    });
    expect(resource.records.get(jobId)?.finishedAt).toEqual(expect.any(String));
    expect(beforeJobFinish).toHaveBeenCalledWith({
      failedTasks: 0,
      finishAttemptNumber: 1,
      jobId,
      succeededTasks: 2,
    });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-task-update/job-1', {
      status: 'IN_PROGRESS',
      taskIndex: 0,
    }, expect.any(Function));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-task-state-update/job-1/result', {
      fieldName: 'result',
      jobId,
      taskIndex: 0,
      value: 2,
    }, expect.any(Function));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId, progress: 100 }),
      expect.any(Function),
    );
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId, status: 'DONE' }),
      expect.any(Function),
    );
  });

  it('finishes a job without tasks at 100 percent', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    plugin.registerTaskHandler({ handler: vi.fn(), jobHandlerName: 'handler' });

    const jobId = await plugin.startNewJob('Empty', { pk: 'user-1' } as any, [], 'handler');

    await eventually(() => {
      expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' });
      expect(adminforth.websocket.publish).toHaveBeenCalledWith(
        '/background-jobs-job-update',
        expect.objectContaining({ jobId, progress: 100, status: 'DONE' }),
        expect.any(Function),
      );
    });
  });

  it('marks failed tasks and completes the job with errors', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const onAllTasksDone = vi.fn();
    const handler = vi.fn(async ({ setTaskStateField, getTaskStateField }) => {
      const input = await getTaskStateField('input');

      if (input === 2) {
        throw new Error('task exploded');
      }

      await setTaskStateField('result', input * 2);
    });

    plugin.registerTaskHandler({
      handler,
      jobHandlerName: 'may-fail',
      onAllTasksDone,
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'May fail',
      { pk: 'user-1' } as any,
      [{ state: { input: 1 } }, { state: { input: 2 } }],
      'may-fail',
      {},
    );

    await eventually(() => {
      expect(onAllTasksDone).toHaveBeenCalledWith({ failedTasks: 1, jobId, succeededTasks: 1 });
    });

    expect(handler).toHaveBeenCalledTimes(2);
    expect(readTask(jobId, 0)).toEqual({ state: { input: 1, result: 2 }, status: 'DONE' });
    expect(readTask(jobId, 1)).toEqual({ state: { error: 'task exploded', input: 2 }, status: 'FAILED' });
    expect(resource.records.get(jobId)).toMatchObject({
      state: { error: 'task exploded' },
      status: 'DONE_WITH_ERRORS',
    });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-state-update/job-1/error', {
      fieldName: 'error',
      jobId,
      value: 'task exploded',
    }, expect.any(Function));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-task-update/job-1', {
      error: 'task exploded',
      status: 'FAILED',
      taskIndex: 1,
    }, expect.any(Function));
  });

  it('reprocesses tasks added by beforeJobFinish before finalizing the job', async () => {
    const { plugin, resource } = await createHarness();
    const handledInputs: string[] = [];
    const onAllTasksDone = vi.fn();
    const beforeJobFinish = vi.fn(async ({ finishAttemptNumber, jobId }) => {
      if (finishAttemptNumber === 1) {
        await plugin.addNewTasksToExistingJob(jobId, [{ state: { input: 'added' } }]);
      }
    });
    const handler = vi.fn(async ({ getTaskStateField }) => {
      handledInputs.push(await getTaskStateField('input'));
    });

    plugin.registerTaskHandler({
      beforeJobFinish,
      handler,
      jobHandlerName: 'reprocess',
      onAllTasksDone,
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'Reprocess',
      { pk: 'user-1' } as any,
      [{ state: { input: 'initial' } }],
      'reprocess',
      {},
    );

    await eventually(() => {
      expect(onAllTasksDone).toHaveBeenCalledWith({ failedTasks: 0, jobId, succeededTasks: 2 });
    });

    expect(handledInputs).toEqual(['initial', 'added']);
    expect(beforeJobFinish).toHaveBeenCalledTimes(2);
    expect(beforeJobFinish.mock.calls.map(([status]) => status.finishAttemptNumber)).toEqual([1, 2]);
    expect(readTask(jobId, 0)).toEqual({ state: { input: 'initial' }, status: 'DONE' });
    expect(readTask(jobId, 1)).toEqual({ state: { input: 'added' }, status: 'DONE' });
    expect(getJobStore(jobId).get('_meta:count')).toBe('2');
    expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' });
  });

  it('continues finishAttemptNumber of a resumed job, so beforeJobFinish does not add its tasks again', async () => {
    const { plugin, resource } = await createHarness();
    const addTasksOnce = (jobsPlugin: BackgroundJobsPlugin) => vi.fn(async ({ finishAttemptNumber, jobId }) => {
      if (finishAttemptNumber === 1) {
        await jobsPlugin.addNewTasksToExistingJob(jobId, [{ state: { name: 'added' } }]);
      }
    });
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ beforeJobFinish: addTasksOnce(plugin), handler, jobHandlerName: 'continued' });
    const jobId = await plugin.startNewJob('Continued', null, [{ state: { name: 'initial' } }], 'continued');
    release('initial');
    await eventually(() => expect(startedTasks).toEqual(['initial', 'added']));

    // the process stops while the added task runs
    const { plugin: restartedPlugin, resource: restartedResource } = await createHarness([...resource.records.values()]);
    const beforeJobFinish = addTasksOnce(restartedPlugin);
    const restartedHandler = vi.fn();
    restartedPlugin.registerTaskHandler({ beforeJobFinish, handler: restartedHandler, jobHandlerName: 'continued' });
    await (restartedPlugin as any).processAllUnfinishedJobs();

    await eventually(() => expect(restartedResource.records.get(jobId)).toMatchObject({ status: 'DONE' }));
    expect(beforeJobFinish.mock.calls.map(([status]) => status.finishAttemptNumber)).toEqual([2]);
    expect(restartedHandler).toHaveBeenCalledTimes(1);
    expect(getJobStore(jobId).get('_meta:count')).toBe('2');
  });

  it('reprocesses a task at its LevelDB index after an earlier task is deleted', async () => {
    const { plugin, resource } = await createHarness();
    const handledInputs: string[] = [];
    const beforeJobFinish = vi.fn(async ({ finishAttemptNumber, jobId }) => {
      if (finishAttemptNumber === 1) {
        await plugin.deleteTasksFromExistingJob(jobId, 1);
        await plugin.addNewTasksToExistingJob(jobId, [{ state: { input: 'added-after-delete' } }]);
      }
    });

    plugin.registerTaskHandler({
      beforeJobFinish,
      handler: async ({ getTaskStateField }) => {
        handledInputs.push(await getTaskStateField('input'));
      },
      jobHandlerName: 'reprocess-after-delete',
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'Reprocess after delete',
      { pk: 'user-1' } as any,
      [{ state: { input: 'first' } }, { state: { input: 'deleted' } }, { state: { input: 'third' } }],
      'reprocess-after-delete',
    );

    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));

    expect(handledInputs).toEqual(['first', 'deleted', 'third', 'added-after-delete']);
    expect(beforeJobFinish).toHaveBeenCalledTimes(2);
    expect(getJobStore(jobId).get('_meta:count')).toBe('4');
    expect(readTask(jobId, 1)).toEqual({ state: { input: 'deleted' }, status: 'DELETED' });
    expect(readTask(jobId, 2)).toEqual({ state: { input: 'third' }, status: 'DONE' });
    expect(readTask(jobId, 3)).toEqual({ state: { input: 'added-after-delete' }, status: 'DONE' });
  });

  it('keeps every running task writing to its own task when an earlier task is deleted', async () => {
    const { plugin, resource } = await createHarness();
    const handledInputs: string[] = [];
    const secondTaskStarted = createDeferred();
    const secondTaskGate = createDeferred();

    plugin.registerTaskHandler({
      handler: async ({ getTaskStateField, setTaskStateField }) => {
        const input = await getTaskStateField('input');
        handledInputs.push(input);
        if (input === 'second') {
          secondTaskStarted.resolve();
          await secondTaskGate.promise;
        }
        await setTaskStateField('result', `${input}-result`);
      },
      jobHandlerName: 'delete-while-running',
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'Delete while running',
      { pk: 'user-1' } as any,
      [{ state: { input: 'first' } }, { state: { input: 'second' } }, { state: { input: 'third' } }],
      'delete-while-running',
    );

    await secondTaskStarted.promise;
    await expect(plugin.deleteTasksFromExistingJob(jobId, 1)).rejects.toThrow(
      'Cannot delete task 1 because it is already in progress.',
    );
    await plugin.deleteTasksFromExistingJob(jobId, 0);
    secondTaskGate.resolve();

    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' }));

    expect(handledInputs).toEqual(['first', 'second', 'third']);
    expect(readTask(jobId, 0)).toEqual({ state: { input: 'first', result: 'first-result' }, status: 'DELETED' });
    expect(readTask(jobId, 1)).toEqual({ state: { input: 'second', result: 'second-result' }, status: 'DONE' });
    expect(readTask(jobId, 2)).toEqual({ state: { input: 'third', result: 'third-result' }, status: 'DONE' });
  });

  it('skips a task deleted while it waits for a free slot and still completes the progress', async () => {
    const { plugin, resource } = await createHarness();
    const handledInputs: string[] = [];
    const firstTaskStarted = createDeferred();
    const firstTaskGate = createDeferred();

    plugin.registerTaskHandler({
      handler: async ({ getTaskStateField }) => {
        const input = await getTaskStateField('input');
        handledInputs.push(input);
        if (input === 'first') {
          firstTaskStarted.resolve();
          await firstTaskGate.promise;
        }
      },
      jobHandlerName: 'delete-waiting',
      parallelLimit: 1,
    });

    const jobId = await plugin.startNewJob(
      'Delete waiting task',
      { pk: 'user-1' } as any,
      [{ state: { input: 'first' } }, { state: { input: 'second' } }],
      'delete-waiting',
    );

    await firstTaskStarted.promise;
    await plugin.deleteTasksFromExistingJob(jobId, 1);
    firstTaskGate.resolve();

    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' }));

    expect(handledInputs).toEqual(['first']);
    expect(readTask(jobId, 1)).toEqual({ state: { input: 'second' }, status: 'DELETED' });
  });

  it('starts tasks added to a running job in free parallel slots without waiting for the running tasks', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'add-while-running', parallelLimit: 2 });

    const jobId = await plugin.startNewJob(
      'Add while running',
      { pk: 'user-1' } as any,
      [{ state: { name: 'slow' } }, { state: { name: 'fast' } }],
      'add-while-running',
    );
    await eventually(() => expect(startedTasks).toEqual(['slow', 'fast']));

    release('fast');
    await plugin.addNewTasksToExistingJob(jobId, [{ state: { name: 'added' } }]);

    // the slot freed by 'fast' is taken by the added task while 'slow' is still running
    await eventually(() => expect(startedTasks).toEqual(['slow', 'fast', 'added']));
    expect(readTask(jobId, 0)).toMatchObject({ status: 'IN_PROGRESS' });

    release('added');
    release('slow');
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' }));
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('rejects tasks added while the job writes its final status instead of leaving them unprocessed', async () => {
    const { plugin, resource } = await createHarness();
    const handledTasks: string[] = [];
    const handler = vi.fn(async ({ getTaskStateField }) => {
      handledTasks.push(await getTaskStateField('name'));
    });
    plugin.registerTaskHandler({ handler, jobHandlerName: 'add-while-finishing' });

    const finishWriteStarted = createDeferred();
    const finishWriteGate = createDeferred();
    const updateRecord = resource.update.getMockImplementation()!;
    resource.update.mockImplementation(async (id, patch) => {
      if (patch.status === 'DONE') {
        finishWriteStarted.resolve();
        await finishWriteGate.promise;
      }
      return updateRecord(id, patch);
    });

    const jobId = await plugin.startNewJob(
      'Add while finishing',
      { pk: 'user-1' } as any,
      [{ state: { name: 'first' } }],
      'add-while-finishing',
    );
    await finishWriteStarted.promise;

    // the job has already scanned its tasks for the last time and is writing DONE
    const addTasks = plugin.addNewTasksToExistingJob(jobId, [{ state: { name: 'second' } }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    finishWriteGate.resolve();

    await expect(addTasks).rejects.toThrow('Cannot add tasks to a job with status DONE');
    expect(handledTasks).toEqual(['first']);
    expect(getJobStore(jobId).get('_meta:count')).toBe('1');
    expect(readTask(jobId, 1)).toBeUndefined();
    expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' });
  });

  it('runs the other tasks of a failed job before the job frees its slot', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'failing', parallelLimit: 2 });
    const jobId = await plugin.startNewJob('Failing', null, ['a', 'b', 'c'].map((name) => ({ state: { name } })), 'failing');
    await eventually(() => expect(startedTasks).toEqual(['a', 'b']));

    // a read is repeated once, so it has to fail twice
    resource.get.mockRejectedValueOnce(new Error('database is locked'));
    resource.get.mockRejectedValueOnce(new Error('database is locked'));
    release('a');
    await eventually(() => expect(startedTasks).toEqual(['a', 'b', 'c']));
    expect(resource.records.get(jobId)).toMatchObject({ status: 'IN_PROGRESS' });

    release('b');
    release('c');
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE_WITH_ERRORS' }));
  });

  it('finishes with errors when a task added to a running job fails before the first batch ends', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'added', parallelLimit: 2 });
    const jobId = await plugin.startNewJob('Added', null, [{ state: { name: 'a' } }], 'added');
    await plugin.addNewTasksToExistingJob(jobId, [{ state: { name: 'b' } }]);
    await eventually(() => expect(startedTasks).toEqual(['a', 'b']));

    // vitest fails the run when the rejection of this task is unhandled
    resource.get.mockRejectedValueOnce(new Error('database is locked'));
    resource.get.mockRejectedValueOnce(new Error('database is locked'));
    release('b');
    await new Promise((resolve) => setTimeout(resolve, 20));
    release('a');
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE_WITH_ERRORS' }));
  });

  it('finishes with errors when beforeJobFinish fails', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    plugin.registerTaskHandler({
      beforeJobFinish: async () => {
        throw new Error('finish callback exploded');
      },
      handler: async () => {},
      jobHandlerName: 'failing-finish',
    });

    const jobId = await plugin.startNewJob(
      'Failing finish callback',
      { pk: 'user-1' } as any,
      [{ state: {} }],
      'failing-finish',
    );

    await eventually(() => {
      expect(resource.records.get(jobId)).toMatchObject({
        state: { error: 'finish callback exploded' },
        status: 'DONE_WITH_ERRORS',
      });
    });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ error: 'finish callback exploded', jobId, status: 'DONE_WITH_ERRORS' }),
      expect.any(Function),
    );
  });

  it('keeps the LevelDB of a job open while its task runs longer than the idle window without storage access', async () => {
    const { plugin, resource } = await createHarness();
    const gated = createGatedHandler();
    plugin.registerTaskHandler({ handler: gated.handler, jobHandlerName: 'slow' });
    const close = vi.spyOn(levelMock.Level.prototype, 'close');

    const jobId = await plugin.startNewJob('Slow job', { pk: 'user-1' } as any, [{ state: { name: 'slow' } }], 'slow');
    await eventually(() => expect(gated.startedTasks).toEqual(['slow']));

    // the task has not touched storage for more than the 4 hour idle window
    (plugin as any).levelDbLastAccessAt[jobId] = Date.now() - 5 * 60 * 60 * 1000;
    await (plugin as any).closeLevelDbIfIdle(jobId);

    expect(close).not.toHaveBeenCalled();
    expect((plugin as any).levelDbInstances[jobId]).toBeDefined();

    gated.release('slow');
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));
  });

  it('keeps all fields a task stores in parallel, and its final status when the handler does not await them', async () => {
    const { plugin, resource } = await createHarness();
    const handler = vi.fn(async ({ setTaskStateField }) => {
      await Promise.all([setTaskStateField('a', 1), setTaskStateField('b', 2)]);
      for (let i = 0; i < 5; i++) {
        void setTaskStateField(`late${i}`, i);
      }
    });
    plugin.registerTaskHandler({ handler, jobHandlerName: 'handler' });

    const jobId = await plugin.startNewJob('Parallel fields', { pk: 'user-1' } as any, [{ state: {} }], 'handler');

    await eventually(() => {
      expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' });
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(readTask(jobId, 0)).toEqual({
      state: { a: 1, b: 2, late0: 0, late1: 1, late2: 2, late3: 3, late4: 4 },
      status: 'DONE',
    });
  });

  it('publishes ownerless job updates to the public channel', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    plugin.registerTaskHandler({ handler: async () => {}, jobHandlerName: 'public-job' });

    const jobId = await plugin.startNewJob(
      'Public job',
      null,
      [{ state: {} }],
      'public-job',
    );

    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId, status: 'DONE' }),
      expect.any(Function),
    );
  });

  it('stores tasks inside levelDbPath also without a slash at its end, and still finds jobs stored next to it', async () => {
    const levelDbPath = path.join(mkdtempSync(path.join(tmpdir(), 'background-jobs-')), 'jobs');
    mkdirSync(`${levelDbPath}job_old`);
    const plugin = new BackgroundJobsPlugin({ ...options, levelDbPath });

    await (plugin as any).getLevelDbForTheJob('old');
    await (plugin as any).getLevelDbForTheJob('new');

    expect(levelMock.Level.stores.has(`${levelDbPath}job_old`)).toBe(true);
    expect(levelMock.Level.stores.has(path.join(levelDbPath, 'job_new'))).toBe(true);
    rmSync(path.dirname(levelDbPath), { recursive: true });
  });

  it('rejects a job start when no task handler is registered', async () => {
    const { plugin, resource } = await createHarness();

    await expect(
      plugin.startNewJob('No handler', { pk: 'user-1' } as any, [{ state: {} }], 'missing-handler'),
    ).rejects.toThrow('No handler registered for jobHandler missing-handler');
    expect(resource.create).not.toHaveBeenCalled();
  });
});

describe('BackgroundJobsPlugin queued jobs', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  it('creates a queued job with queued tasks and starts it while the handler has a free slot', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'queued', parallelLimit: 1 });

    const jobId = await plugin.queueNewJob('Queued job', { pk: 'user-1' } as any, [{ state: { name: 'only' } }], 'queued');

    expect(resource.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'QUEUED' }));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId, name: 'Queued job', progress: 0, status: 'QUEUED' }),
      expect.any(Function),
    );
    // nothing else of that handler is running, so the queue starts the job right away
    expect(resource.records.get(jobId)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ createdAt: expect.any(String), jobId, name: 'Queued job', status: 'IN_PROGRESS' }),
      expect.any(Function),
    );

    await eventually(() => expect(startedTasks).toEqual(['only']));
    release('only');

    await eventually(() => {
      expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' });
    });
  });

  it('starts a job right away with startNewJob while the queue has a free slot', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'auto', parallelLimit: 1 });

    const jobId = await plugin.startNewJob('Report', { pk: 'user-1' } as any, [{ state: { name: 'only' } }], 'auto');

    expect(resource.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'IN_PROGRESS' }));
    await eventually(() => expect(startedTasks).toEqual(['only']));

    release('only');
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ progress: 100, status: 'DONE' }));
  });

  it('queues a job started with startNewJob when the concurrency limit is already reached', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'auto-queue', parallelLimit: 1 });

    const runningJobId = await plugin.startNewJob('Report', { pk: 'user-1' } as any, [{ state: { name: 'running' } }], 'auto-queue');
    await eventually(() => expect(startedTasks).toEqual(['running']));

    // the only slot of the handler is taken, so the next job is queued instead of started
    const queuedJobId = await plugin.startNewJob('Report', { pk: 'user-1' } as any, [{ state: { name: 'queued' } }], 'auto-queue');
    expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'QUEUED' });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId: queuedJobId, status: 'QUEUED' }),
      expect.any(Function),
    );
    expect(startedTasks).toEqual(['running']);

    // a different job name of the same handler shares the queue, so it is queued as well
    const otherNameJobId = await plugin.startNewJob('Other report', { pk: 'user-1' } as any, [{ state: { name: 'other' } }], 'auto-queue');
    expect(resource.records.get(otherNameJobId)).toMatchObject({ status: 'QUEUED' });
    expect(startedTasks).toEqual(['running']);

    release('running');
    await eventually(() => expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'IN_PROGRESS' }));
    expect(resource.records.get(runningJobId)).toMatchObject({ status: 'DONE' });
    expect(resource.records.get(otherNameJobId)).toMatchObject({ status: 'QUEUED' });

    release('queued');
    await eventually(() => expect(resource.records.get(otherNameJobId)).toMatchObject({ status: 'IN_PROGRESS' }));

    release('other');
    await eventually(() => {
      expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'DONE' });
      expect(resource.records.get(otherNameJobId)).toMatchObject({ status: 'DONE' });
    });
  });

  it('keeps FIFO order when startNewJob is called while jobs are already queued', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'fifo-mixed', parallelLimit: 1 });

    const runningJobId = await plugin.startNewJob('Batch', { pk: 'user-1' } as any, [{ state: { name: 'running' } }], 'fifo-mixed');
    await eventually(() => expect(startedTasks).toEqual(['running']));

    const queuedFirstJobId = await plugin.queueNewJob('Batch', { pk: 'user-1' } as any, [{ state: { name: 'queued-first' } }], 'fifo-mixed');
    const queuedSecondJobId = await plugin.startNewJob('Batch', { pk: 'user-1' } as any, [{ state: { name: 'queued-second' } }], 'fifo-mixed');

    expect(resource.records.get(queuedFirstJobId)).toMatchObject({ status: 'QUEUED' });
    expect(resource.records.get(queuedSecondJobId)).toMatchObject({ status: 'QUEUED' });

    // the job queued earlier must run first, even though the later one came through startNewJob
    release('running');
    await eventually(() => expect(startedTasks).toEqual(['running', 'queued-first']));
    expect(resource.records.get(queuedSecondJobId)).toMatchObject({ status: 'QUEUED' });

    release('queued-first');
    await eventually(() => expect(startedTasks).toEqual(['running', 'queued-first', 'queued-second']));

    release('queued-second');
    await eventually(() => expect(resource.records.get(queuedSecondJobId)).toMatchObject({ status: 'DONE' }));
    expect(resource.records.get(runningJobId)).toMatchObject({ status: 'DONE' });
  });

  it('keeps a queued job untouched with autoStart disabled until startNextQueuedJob is called', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'manual', parallelLimit: 1 });

    const jobId = await plugin.queueNewJob(
      'Manual job',
      { pk: 'user-1' } as any,
      [{ state: { name: 'manual-task' } }],
      'manual',
      {},
      { autoStart: false },
    );

    expect(resource.records.get(jobId)).toMatchObject({ status: 'QUEUED' });
    expect(readTask(jobId, 0)).toEqual({ state: { name: 'manual-task' }, status: 'SCHEDULED' });
    expect(handler).not.toHaveBeenCalled();

    await expect(plugin.startNextQueuedJob('manual')).resolves.toBe(jobId);
    expect(resource.records.get(jobId)).toMatchObject({ status: 'IN_PROGRESS' });

    await eventually(() => expect(startedTasks).toEqual(['manual-task']));
    release('manual-task');

    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));
    // queue is empty now
    await expect(plugin.startNextQueuedJob('manual')).resolves.toBeNull();
  });

  it('does not start a queued job before its tasks are stored', async () => {
    const { plugin, resource } = await createHarness();
    const handledTasks: string[] = [];
    const handler = vi.fn(async ({ getTaskStateField }) => {
      handledTasks.push(await getTaskStateField('name'));
    });
    plugin.registerTaskHandler({ handler, jobHandlerName: 'queued-storage' });

    const countWriteStarted = createDeferred();
    const countWriteGate = createDeferred();
    const storeValue = levelMock.Level.prototype.put;
    vi.spyOn(levelMock.Level.prototype, 'put').mockImplementationOnce(async function (this: any, key: string, value: string) {
      countWriteStarted.resolve();
      await countWriteGate.promise;
      return storeValue.call(this, key, value);
    });

    const createJob = plugin.queueNewJob(
      'Queued job',
      { pk: 'user-1' } as any,
      [{ state: { name: 'only' } }],
      'queued-storage',
      {},
      { autoStart: false },
    );
    await countWriteStarted.promise;

    // the job record already exists while its tasks are still being written
    const startNext = plugin.startNextQueuedJob('queued-storage');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resource.records.get('job-1')).toMatchObject({ status: 'QUEUED' });
    countWriteGate.resolve();

    const jobId = await createJob;
    await expect(startNext).resolves.toBe(jobId);
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));
    expect(handledTasks).toEqual(['only']);
  });

  it('runs one job per job name at a time and starts the oldest queued job when the running one finishes', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'fifo', parallelLimit: 1 });

    const firstJobId = await plugin.queueNewJob('Export', { pk: 'user-1' } as any, [{ state: { name: 'first' } }], 'fifo');
    const secondJobId = await plugin.queueNewJob('Export', { pk: 'user-1' } as any, [{ state: { name: 'second' } }], 'fifo');
    const thirdJobId = await plugin.queueNewJob('Export', { pk: 'user-1' } as any, [{ state: { name: 'third' } }], 'fifo');

    await eventually(() => expect(startedTasks).toEqual(['first']));
    expect(resource.records.get(firstJobId)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get(secondJobId)).toMatchObject({ status: 'QUEUED' });
    expect(resource.records.get(thirdJobId)).toMatchObject({ status: 'QUEUED' });

    release('first');
    await eventually(() => expect(startedTasks).toEqual(['first', 'second']));
    expect(resource.records.get(firstJobId)).toMatchObject({ status: 'DONE' });
    expect(resource.records.get(secondJobId)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get(thirdJobId)).toMatchObject({ status: 'QUEUED' });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith(
      '/background-jobs-job-update',
      expect.objectContaining({ jobId: secondJobId, status: 'IN_PROGRESS' }),
      expect.any(Function),
    );

    release('second');
    await eventually(() => expect(startedTasks).toEqual(['first', 'second', 'third']));
    expect(resource.records.get(thirdJobId)).toMatchObject({ status: 'IN_PROGRESS' });

    release('third');
    await eventually(() => expect(resource.records.get(thirdJobId)).toMatchObject({ status: 'DONE' }));
  });

  it('runs as many jobs of one job name in parallel as concurrencyLimit allows', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ concurrencyLimit: 2, handler, jobHandlerName: 'two-at-a-time', parallelLimit: 1 });

    const jobIds: string[] = [];
    for (const taskName of ['first', 'second', 'third']) {
      jobIds.push(
        await plugin.queueNewJob('Import', { pk: 'user-1' } as any, [{ state: { name: taskName } }], 'two-at-a-time'),
      );
    }

    await eventually(() => expect(startedTasks).toEqual(['first', 'second']));
    expect(resource.records.get(jobIds[0])).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get(jobIds[1])).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get(jobIds[2])).toMatchObject({ status: 'QUEUED' });

    release('first');
    await eventually(() => expect(startedTasks).toEqual(['first', 'second', 'third']));
    expect(resource.records.get(jobIds[2])).toMatchObject({ status: 'IN_PROGRESS' });

    release('second');
    release('third');
    await eventually(() => {
      for (const jobId of jobIds) {
        expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' });
      }
    });
  });

  it('finishes a job whose key is 0 when its task fails, and starts the next queued job', async () => {
    const jobs = [
      seedJob({ createdAt: '2026-06-11T00:00:00.000Z', id: 0, status: 'QUEUED' }),
      seedJob({ createdAt: '2026-06-11T00:00:01.000Z', id: 1, status: 'QUEUED' }),
    ];
    const { plugin, resource } = await createHarness(jobs);
    seedTasks('0', [{ state: { fail: true }, status: 'SCHEDULED' }]);
    seedTasks('1', [{ state: {}, status: 'SCHEDULED' }]);
    plugin.registerTaskHandler({
      handler: async ({ getTaskStateField }) => {
        if (await getTaskStateField('fail')) {
          throw new Error('task exploded');
        }
      },
      jobHandlerName: 'handler',
    });

    expect(await plugin.startQueuedJobs('handler')).toEqual([0]);

    await eventually(() => {
      expect(resource.records.get(0 as any)).toMatchObject({ state: { error: 'task exploded' }, status: 'DONE_WITH_ERRORS' });
      expect(resource.records.get(1 as any)).toMatchObject({ status: 'DONE' });
    });
  });

  it('shares one queue between all job names of a handler', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();

    plugin.registerTaskHandler({ handler, jobHandlerName: 'one-queue', parallelLimit: 1 });

    const usersJobId = await plugin.queueNewJob('Export users', { pk: 'user-1' } as any, [{ state: { name: 'users' } }], 'one-queue');
    const ordersJobId = await plugin.queueNewJob('Export orders', { pk: 'user-1' } as any, [{ state: { name: 'orders' } }], 'one-queue');
    const productsJobId = await plugin.queueNewJob('Export products', { pk: 'user-1' } as any, [{ state: { name: 'products' } }], 'one-queue');

    // a different job name does not get its own slot, everything waits in the queue of the handler
    await eventually(() => expect(startedTasks).toEqual(['users']));
    expect(resource.records.get(usersJobId)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get(ordersJobId)).toMatchObject({ status: 'QUEUED' });
    expect(resource.records.get(productsJobId)).toMatchObject({ status: 'QUEUED' });

    // the queue is FIFO across job names too
    release('users');
    await eventually(() => expect(startedTasks).toEqual(['users', 'orders']));
    expect(resource.records.get(productsJobId)).toMatchObject({ status: 'QUEUED' });

    release('orders');
    await eventually(() => expect(startedTasks).toEqual(['users', 'orders', 'products']));

    release('products');
    await eventually(() => {
      expect(resource.records.get(usersJobId)).toMatchObject({ status: 'DONE' });
      expect(resource.records.get(productsJobId)).toMatchObject({ status: 'DONE' });
    });
  });

  it('starts the next queued job when the running one is cancelled', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    const endpoints = new Map<string, any>();
    const server = {
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    };

    plugin.registerTaskHandler({ handler, jobHandlerName: 'cancellable', parallelLimit: 1 });
    plugin.setupEndpoints(server as any);

    const runningJobId = await plugin.queueNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'running' } }], 'cancellable');
    const queuedJobId = await plugin.queueNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'waiting' } }], 'cancellable');

    await eventually(() => expect(startedTasks).toEqual(['running']));

    await expect(
      endpoints.get('POST /plugin/test-plugin/cancel-job')({ adminUser: { pk: 'user-1' }, body: { jobId: runningJobId } }),
    ).resolves.toEqual({ ok: true });

    expect(resource.records.get(runningJobId)).toMatchObject({ status: 'CANCELLED' });
    expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'IN_PROGRESS' });

    release('running');
    release('waiting');
    await eventually(() => expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'DONE' }));
  });

  it('starts the next queued job when the running one is deleted', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'deletable', parallelLimit: 1 });
    const tasksOf = (...names: string[]) => names.map((name) => ({ state: { name } }));
    const runningJobId = await plugin.startNewJob('Sync', null, tasksOf('running', 'never'), 'deletable');
    const queuedJobId = await plugin.startNewJob('Sync', null, tasksOf('waiting'), 'deletable');
    await eventually(() => expect(startedTasks).toEqual(['running']));

    const record = resource.records.get(runningJobId);
    resource.records.delete(runningJobId);
    await (plugin as any).resourceConfig.hooks.delete.afterSave[0]({ record, recordId: runningJobId });

    await eventually(() => expect(startedTasks).toEqual(['running', 'waiting']));
    release('running');
    release('waiting');
    await eventually(() => expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'DONE' }));
    expect(startedTasks).toEqual(['running', 'waiting']);
  });

  it('cancels a job which is still queued', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, startedTasks } = createGatedHandler();
    const endpoints = new Map<string, any>();
    const server = {
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    };

    plugin.registerTaskHandler({ handler, jobHandlerName: 'cancel-queued', parallelLimit: 1 });
    plugin.setupEndpoints(server as any);

    const runningJobId = await plugin.queueNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'running' } }], 'cancel-queued');
    const queuedJobId = await plugin.queueNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'waiting' } }], 'cancel-queued');

    await eventually(() => expect(startedTasks).toEqual(['running']));

    await expect(
      endpoints.get('POST /plugin/test-plugin/cancel-job')({ adminUser: { pk: 'user-1' }, body: { jobId: queuedJobId } }),
    ).resolves.toEqual({ ok: true });

    expect(resource.records.get(queuedJobId)).toMatchObject({ status: 'CANCELLED' });
    expect(resource.records.get(runningJobId)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(startedTasks).toEqual(['running']);
    // the job never runs, so the cancellation drops the job tasks mutex it took itself
    expect((plugin as any).jobTasksMutexes[queuedJobId]).toBeUndefined();
  });

  it('cancels a queued job after its in-flight promotion instead of letting the promotion overwrite CANCELLED', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const { handler, release } = createGatedHandler();
    const endpoints = new Map<string, any>();
    const server = {
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    };

    plugin.registerTaskHandler({ handler, jobHandlerName: 'promotion-race', parallelLimit: 1 });
    plugin.setupEndpoints(server as any);

    const jobId = await plugin.queueNewJob(
      'Sync',
      { pk: 'user-1' } as any,
      [{ state: { name: 'only' } }],
      'promotion-race',
      {},
      { autoStart: false },
    );

    const promotionWriteStarted = createDeferred();
    const promotionWriteGate = createDeferred();
    const updateRecord = resource.update.getMockImplementation()!;
    resource.update.mockImplementation(async (id: string, patch: Record<string, any>) => {
      if (patch.status === 'IN_PROGRESS') {
        promotionWriteStarted.resolve();
        await promotionWriteGate.promise;
      }
      return updateRecord(id, patch);
    });

    const promotion = plugin.startNextQueuedJob('promotion-race');
    await promotionWriteStarted.promise;

    // the promotion already took the QUEUED job, so the cancellation waits for it instead of writing CANCELLED in between
    const cancellation = endpoints.get('POST /plugin/test-plugin/cancel-job')({ adminUser: { pk: 'user-1' }, body: { jobId } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resource.records.get(jobId)).toMatchObject({ status: 'QUEUED' });
    promotionWriteGate.resolve();

    await expect(promotion).resolves.toBe(jobId);
    await expect(cancellation).resolves.toEqual({ ok: true });
    expect(resource.records.get(jobId)).toMatchObject({ status: 'CANCELLED' });
    const jobStatuses = adminforth.websocket.publish.mock.calls
      .filter(([path, payload]) => path === '/background-jobs-job-update' && payload.jobId === jobId)
      .map(([, payload]) => payload.status);
    expect(jobStatuses).toEqual(['QUEUED', 'IN_PROGRESS', 'CANCELLED']);

    release('only');
  });

  it('does not start a queued job whose cancellation is in flight', async () => {
    const { plugin, resource } = await createHarness();
    const { handler } = createGatedHandler();
    const endpoints = new Map<string, any>();
    const server = {
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    };

    plugin.registerTaskHandler({ handler, jobHandlerName: 'cancel-race', parallelLimit: 1 });
    plugin.setupEndpoints(server as any);

    const jobId = await plugin.queueNewJob(
      'Sync',
      { pk: 'user-1' } as any,
      [{ state: { name: 'only' } }],
      'cancel-race',
      {},
      { autoStart: false },
    );

    const cancelWriteStarted = createDeferred();
    const cancelWriteGate = createDeferred();
    const updateRecord = resource.update.getMockImplementation()!;
    resource.update.mockImplementation(async (id: string, patch: Record<string, any>) => {
      if (patch.status === 'CANCELLED') {
        cancelWriteStarted.resolve();
        await cancelWriteGate.promise;
      }
      return updateRecord(id, patch);
    });

    const cancellation = endpoints.get('POST /plugin/test-plugin/cancel-job')({ adminUser: { pk: 'user-1' }, body: { jobId } });
    await cancelWriteStarted.promise;

    // the cancellation already checked the job, so the promotion waits for it instead of taking the job in between
    const promotion = plugin.startNextQueuedJob('cancel-race');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handler).not.toHaveBeenCalled();
    cancelWriteGate.resolve();

    await expect(cancellation).resolves.toEqual({ ok: true });
    await expect(promotion).resolves.toBeNull();
    expect(resource.records.get(jobId)).toMatchObject({ status: 'CANCELLED' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('resumes active jobs on startup and starts queued jobs only for handlers without an active job', async () => {
    const { plugin, resource } = await createHarness([
      seedJob({ createdAt: '2026-06-11T00:00:01.000Z', id: 'job-resumed', jobHandler: 'busy', status: 'IN_PROGRESS' }),
      seedJob({ createdAt: '2026-06-11T00:00:02.000Z', id: 'job-busy-queued', jobHandler: 'busy', status: 'QUEUED' }),
      seedJob({ createdAt: '2026-06-11T00:00:03.000Z', id: 'job-idle-queued-new', jobHandler: 'idle', status: 'QUEUED' }),
      seedJob({ createdAt: '2026-06-11T00:00:00.000Z', id: 'job-idle-queued-old', jobHandler: 'idle', status: 'QUEUED' }),
    ]);
    const busy = createGatedHandler();
    const idle = createGatedHandler();

    seedTasks('job-resumed', [{ state: { name: 'resumed' }, status: 'IN_PROGRESS' }]);
    seedTasks('job-busy-queued', [{ state: { name: 'busy-queued' }, status: 'SCHEDULED' }]);
    seedTasks('job-idle-queued-new', [{ state: { name: 'idle-queued-new' }, status: 'SCHEDULED' }]);
    seedTasks('job-idle-queued-old', [{ state: { name: 'idle-queued-old' }, status: 'SCHEDULED' }]);

    plugin.registerTaskHandler({ handler: busy.handler, jobHandlerName: 'busy', parallelLimit: 1 });
    plugin.registerTaskHandler({ handler: idle.handler, jobHandlerName: 'idle', parallelLimit: 1 });

    await (plugin as any).processAllUnfinishedJobs();

    // the resumed job keeps the only slot of its handler, so the queued job of the same handler waits
    await eventually(() => expect(busy.startedTasks).toEqual(['resumed']));
    expect(resource.records.get('job-busy-queued')).toMatchObject({ status: 'QUEUED' });
    // the other handler has no active job, so its oldest queued job starts
    await eventually(() => expect(idle.startedTasks).toEqual(['idle-queued-old']));
    expect(resource.records.get('job-idle-queued-old')).toMatchObject({ status: 'IN_PROGRESS' });
    expect(resource.records.get('job-idle-queued-new')).toMatchObject({ status: 'QUEUED' });

    busy.release('resumed');
    await eventually(() => expect(busy.startedTasks).toEqual(['resumed', 'busy-queued']));
    expect(resource.records.get('job-resumed')).toMatchObject({ status: 'DONE' });
    expect(resource.records.get('job-busy-queued')).toMatchObject({ status: 'IN_PROGRESS' });

    busy.release('busy-queued');
    idle.release('idle-queued-old');
    idle.release('idle-queued-new');
    await eventually(() => {
      expect(resource.records.get('job-busy-queued')).toMatchObject({ status: 'DONE' });
      expect(resource.records.get('job-idle-queued-new')).toMatchObject({ status: 'DONE' });
    });
  });

  it('does not resume on startup the jobs which this process has already started', async () => {
    const { plugin, resource } = await createHarness([seedJob({ id: 'job-queued', jobHandler: 'early', status: 'QUEUED' })]);
    seedTasks('job-queued', [{ state: { name: 'queued' }, status: 'SCHEDULED' }]);
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'early', concurrencyLimit: 2 });
    await plugin.startNextQueuedJob('early');
    const create = resource.create.getMockImplementation()!;
    // the row is visible to the scan before startNewJob knows the id
    resource.create.mockImplementationOnce(async (record) => {
      const result = await create(record);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return result;
    });
    const started = plugin.startNewJob('Early', null, [{ state: { name: 'new' } }], 'early');
    await eventually(() => expect(resource.records.size).toBe(2));

    await (plugin as any).processAllUnfinishedJobs();
    await started;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(startedTasks.sort()).toEqual(['new', 'queued']);
    release('new');
    release('queued');
  });

  it('finishes a resumed job with errors instead of DONE when its task storage was lost', async () => {
    const { plugin, resource } = await createHarness([
      seedJob({ id: 'job-lost', jobHandler: 'lost', status: 'IN_PROGRESS' }),
    ]);
    const handler = vi.fn();
    const onAllTasksDone = vi.fn();
    const beforeJobFinish = vi.fn();
    plugin.registerTaskHandler({ beforeJobFinish, handler, jobHandlerName: 'lost', onAllTasksDone });

    await (plugin as any).processAllUnfinishedJobs();

    await eventually(() => {
      expect(resource.records.get('job-lost')).toMatchObject({
        state: { error: 'Tasks data of this job is lost: its task storage was not found' },
        status: 'DONE_WITH_ERRORS',
      });
    });
    expect(handler).not.toHaveBeenCalled();
    expect(beforeJobFinish).not.toHaveBeenCalled();
    expect(onAllTasksDone).not.toHaveBeenCalled();
  });

  it('resumes an unfinished job and starts its queue when the handler is registered after the startup', async () => {
    const { plugin, resource } = await createHarness([
      seedJob({ id: 'job-stuck', jobHandler: 'late', status: 'IN_PROGRESS' }),
      seedJob({ id: 'job-waiting', jobHandler: 'late', status: 'QUEUED' }),
      seedJob({ id: 'job-cancelled', jobHandler: 'late', status: 'IN_PROGRESS' }),
    ]);
    seedTasks('job-stuck', [{ state: { name: 'done' }, status: 'DONE' }, { state: { name: 'stuck' }, status: 'IN_PROGRESS' }]);
    seedTasks('job-waiting', [{ state: { name: 'waiting' }, status: 'SCHEDULED' }]);
    seedTasks('job-cancelled', [{ state: { name: 'cancelled' }, status: 'SCHEDULED' }]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({ endpoint: ({ handler, path }: any) => endpoints.set(path, handler) } as any);
    const getJobInfo = () => endpoints.get('/plugin/get-background-job-info')({ adminUser: { pk: 'user-1' }, body: { jobId: 'job-stuck' } });

    await (plugin as any).processAllUnfinishedJobs();
    await eventually(() => expect(Object.keys((plugin as any).jobsWaitingForHandler.late)).toHaveLength(2));
    expect((await getJobInfo()).job.state.error).toContain('the app has no handler late');
    await resource.update('job-cancelled', { status: 'CANCELLED' });

    const startedTasks: string[] = [];
    const handler = vi.fn(async ({ getState }: any) => { startedTasks.push((await getState()).name); });
    plugin.registerTaskHandler({ handler, jobHandlerName: 'late' });
    plugin.registerTaskHandler({ handler, jobHandlerName: 'late' });

    await eventually(() => {
      expect(resource.records.get('job-stuck')).toMatchObject({ status: 'DONE' });
      expect(resource.records.get('job-waiting')).toMatchObject({ status: 'DONE' });
    });
    expect(startedTasks).toEqual(['stuck', 'waiting']);
    expect(resource.records.get('job-cancelled')).toMatchObject({ status: 'CANCELLED' });
    expect((await getJobInfo()).job.state.error).toBeUndefined();
  });

  it('finishes a job with errors when the process stopped before all its tasks were stored', async () => {
    const { plugin, resource } = await createHarness();
    plugin.registerTaskHandler({ handler: vi.fn(), jobHandlerName: 'interrupted' });
    const createTaskRecord = (plugin as any).createLevelDbTaskRecord.bind(plugin);
    vi.spyOn(plugin as any, 'createLevelDbTaskRecord').mockImplementation(async (...args) => {
      return args[1] === '0' ? createTaskRecord(...args) : new Promise(() => {});
    });
    void plugin.startNewJob('Interrupted', { pk: 'user-1' } as any, [{ state: {} }, { state: {} }], 'interrupted');
    await eventually(() => expect(readTask('job-1', 0)).toBeDefined());

    const { plugin: restartedPlugin, resource: restartedResource } = await createHarness([...resource.records.values()]);
    restartedPlugin.registerTaskHandler({ handler: vi.fn(), jobHandlerName: 'interrupted' });
    await (restartedPlugin as any).processAllUnfinishedJobs();

    await eventually(() => expect(restartedResource.records.get('job-1')).toMatchObject({ status: 'DONE_WITH_ERRORS' }));
  });

  it('starts the next queued job when the run of a deleted job fails', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'deletable', parallelLimit: 1 });
    const deletedJobId = await plugin.startNewJob('Sync', null, [{ state: { name: 'running' } }], 'deletable');
    await plugin.startNewJob('Sync', null, [{ state: { name: 'waiting' } }], 'deletable');
    await eventually(() => expect(startedTasks).toEqual(['running']));

    resource.records.delete(deletedJobId);
    await (plugin as any).handleJobProcessingFailure(deletedJobId, 'deletable', new Error('the task storage is closed'));

    await eventually(() => expect(startedTasks).toEqual(['running', 'waiting']));
    release('running');
    release('waiting');
  });

  it('runs the stored tasks of a resumed job and finishes it with errors when other counted tasks were not stored', async () => {
    const { plugin, resource } = await createHarness([seedJob({ id: 'job-cut', jobHandler: 'cut' })]);
    seedTasks('job-cut', [{ state: {}, status: 'DONE' }, { state: {}, status: 'SCHEDULED' }]).set('_meta:count', '4');
    const handler = vi.fn();
    const onAllTasksDone = vi.fn();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'cut', onAllTasksDone });

    await (plugin as any).processAllUnfinishedJobs();

    await eventually(() => expect(onAllTasksDone).toHaveBeenCalledWith({ jobId: 'job-cut', failedTasks: 2, succeededTasks: 2 }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(resource.records.get('job-cut')).toMatchObject({ status: 'DONE_WITH_ERRORS' });
  });

  it('does not run stored tasks of a resumed job which were not counted yet', async () => {
    const { plugin, resource } = await createHarness([seedJob({ id: 'job-uncounted', jobHandler: 'uncounted' })]);
    seedTasks('job-uncounted', [{ state: {}, status: 'SCHEDULED' }, { state: {}, status: 'SCHEDULED' }]).set('_meta:count', '1');
    const handler = vi.fn();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'uncounted' });

    await (plugin as any).processAllUnfinishedJobs();

    await eventually(() => expect(resource.records.get('job-uncounted')).toMatchObject({ progress: 100, status: 'DONE' }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('only logs a database error of the startup resume, so it can not crash the process', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    resource.list.mockRejectedValueOnce(new Error('db is restarting'));

    await plugin.validateConfigAfterDiscover(adminforth as any, resourceConfig as any);

    await eventually(() => expect(adminforthMock.afLogger.error).toHaveBeenCalledWith(expect.stringContaining('db is restarting')));
  });

  it('rejects an invalid concurrencyLimit', async () => {
    const { plugin } = await createHarness();

    expect(() =>
      plugin.registerTaskHandler({ concurrencyLimit: 0, handler: vi.fn(), jobHandlerName: 'bad-limit' }),
    ).toThrow('concurrencyLimit for jobHandler bad-limit must be an integer greater than 0');
  });

  it('does not resume unfinished jobs when a command of the CLI loads the app', async () => {
    const { adminforth, plugin } = await createHarness([seedJob({ id: 'job-of-app', status: 'IN_PROGRESS' })]);
    const resume = vi.spyOn(plugin as any, 'processAllUnfinishedJobs');
    vi.stubEnv('ADMINFORTH_CLI', 'true');
    try {
      await plugin.validateConfigAfterDiscover(adminforth as any, resourceConfig as any);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(resume).not.toHaveBeenCalled();
  });
});

describe('BackgroundJobsPlugin when the database goes away', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  it('pauses the running job, then finishes it and starts the next one', async () => {
    const { plugin, resource } = await createHarness();
    const { handler, release, startedTasks } = createGatedHandler();
    plugin.registerTaskHandler({ handler, jobHandlerName: 'outage', parallelLimit: 1 });
    const jobId = await plugin.startNewJob('First', null, [{ state: { name: 'one' } }, { state: { name: 'two' } }], 'outage');
    const nextJobId = await plugin.startNewJob('Next', null, [{ state: { name: 'next' } }], 'outage', {}, { queued: true });
    await eventually(() => expect(startedTasks).toEqual(['one']));

    const realSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      .mockImplementation(((callback: () => void, ms?: number) => realSetTimeout(callback, Math.min(ms ?? 0, 10))) as any);
    const calls = [resource.get, resource.list, resource.update];
    const working = calls.map((call) => call.getMockImplementation()!);
    calls.forEach((call) => call.mockImplementation(async () => { throw new Error('connect ECONNREFUSED'); }));
    ['one', 'two', 'next'].forEach(release);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(startedTasks).toEqual(['one']);
    calls.forEach((call, index) => call.mockImplementation(working[index] as any));

    await eventually(() => expect(resource.records.get(nextJobId)).toMatchObject({ status: 'DONE', progress: 100 }));
    setTimeoutSpy.mockRestore();
    expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE', progress: 100 });
    expect(startedTasks).toEqual(['one', 'two', 'next']);
  });

  it('resumes an unfinished job when its handler is registered during the outage', async () => {
    const { plugin, resource } = await createHarness([seedJob({ id: 'job-stuck', jobHandler: 'late', status: 'IN_PROGRESS' })]);
    seedTasks('job-stuck', [{ state: { name: 'stuck' }, status: 'IN_PROGRESS' }]);
    await (plugin as any).processAllUnfinishedJobs();
    await eventually(() => expect((plugin as any).jobsWaitingForHandler.late).toHaveLength(1));

    resource.get.mockImplementationOnce(async () => { throw new Error('connect ECONNREFUSED'); });
    plugin.registerTaskHandler({ handler: vi.fn(), jobHandlerName: 'late' });

    await eventually(() => expect(resource.records.get('job-stuck')).toMatchObject({ status: 'DONE' }));
  });
});

describe('BackgroundJobsPlugin public job and task APIs', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  it('adds tasks to an in-progress job', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-add' })]);
    seedTasks('job-add', [
      { state: { input: 1 }, status: 'DONE' },
      { state: { input: 2 }, status: 'SCHEDULED' },
    ]);

    await plugin.addNewTasksToExistingJob('job-add', [{ state: { input: 3 } }, { state: { input: 4 } }]);

    expect(getJobStore('job-add').get('_meta:count')).toBe('4');
    expect(readTask('job-add', 2)).toEqual({ state: { input: 3 }, status: 'SCHEDULED' });
    expect(readTask('job-add', 3)).toEqual({ state: { input: 4 }, status: 'SCHEDULED' });
  });

  it('does not count added tasks before their records are stored', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-add-cut' })]);
    seedTasks('job-add-cut', [{ state: {}, status: 'DONE' }]);
    vi.spyOn(plugin as any, 'createLevelDbTaskRecord').mockRejectedValue(new Error('no space left on device'));

    await expect(plugin.addNewTasksToExistingJob('job-add-cut', [{ state: {} }])).rejects.toThrow('no space left');

    expect(getJobStore('job-add-cut').get('_meta:count')).toBe('1');
  });

  it('keeps every task of concurrent appends to the same job under its own index', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-concurrent-add' })]);
    seedTasks('job-concurrent-add', []);

    await Promise.all([
      plugin.addNewTasksToExistingJob('job-concurrent-add', [{ state: { name: 'A' } }]),
      plugin.addNewTasksToExistingJob('job-concurrent-add', [{ state: { name: 'B' } }]),
    ]);

    expect(getJobStore('job-concurrent-add').get('_meta:count')).toBe('2');
    expect([readTask('job-concurrent-add', 0), readTask('job-concurrent-add', 1)]).toEqual([
      { state: { name: 'A' }, status: 'SCHEDULED' },
      { state: { name: 'B' }, status: 'SCHEDULED' },
    ]);
  });

  it('validates add task preconditions', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-done', status: 'DONE' })]);

    await expect(plugin.addNewTasksToExistingJob('missing-job', [{ state: {} }])).rejects.toThrow(
      'Job with id missing-job not found.',
    );
    await expect(plugin.addNewTasksToExistingJob('job-done', [{ state: {} }])).rejects.toThrow(
      'Cannot add tasks to a job with status DONE',
    );
  });

  it('marks a task of an in-progress job as deleted and keeps the indexes of the other tasks', async () => {
    const { adminforth, plugin } = await createHarness([seedJob({ id: 'job-delete' })]);
    seedTasks('job-delete', [
      { state: { input: 1 }, status: 'DONE' },
      { state: { input: 2 }, status: 'SCHEDULED' },
      { state: { input: 3 }, status: 'SCHEDULED' },
    ]);

    await plugin.deleteTasksFromExistingJob('job-delete', 1);

    expect(getJobStore('job-delete').get('_meta:count')).toBe('3');
    expect(readTask('job-delete', 0)).toEqual({ state: { input: 1 }, status: 'DONE' });
    expect(readTask('job-delete', 1)).toEqual({ state: { input: 2 }, status: 'DELETED' });
    expect(readTask('job-delete', 2)).toEqual({ state: { input: 3 }, status: 'SCHEDULED' });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-task-update/job-delete', {
      status: 'DELETED',
      taskIndex: 1,
    }, expect.any(Function));
  });

  it('validates delete task preconditions', async () => {
    const { plugin } = await createHarness([
      seedJob({ id: 'job-delete-active' }),
      seedJob({ id: 'job-delete-done', status: 'DONE' }),
    ]);
    seedTasks('job-delete-active', [
      { state: { input: 1 }, status: 'SCHEDULED' },
      { state: { input: 2 }, status: 'IN_PROGRESS' },
    ]);
    seedTasks('job-delete-done', [{ state: { input: 1 }, status: 'SCHEDULED' }]);

    await expect(plugin.deleteTasksFromExistingJob('job-delete-active', -1)).rejects.toThrow('Invalid task index -1.');
    await expect(plugin.deleteTasksFromExistingJob('missing-job', 0)).rejects.toThrow('Job with id missing-job not found.');
    await expect(plugin.deleteTasksFromExistingJob('job-delete-active', 2)).rejects.toThrow('Invalid task index 2.');
    await expect(plugin.deleteTasksFromExistingJob('job-delete-active', 1)).rejects.toThrow(
      'Cannot delete task 1 because it is already in progress.',
    );
    await expect(plugin.deleteTasksFromExistingJob('job-delete-done', 0)).rejects.toThrow(
      'Cannot delete tasks from a job with status DONE',
    );
  });

  it('keeps the stored task when writing its new status fails', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-crash' })]);
    seedTasks('job-crash', [{ state: { input: 1 }, status: 'IN_PROGRESS' }]);
    const levelDb = await (plugin as any).getLevelDbForTheJob('job-crash');
    vi.spyOn(levelMock.Level.prototype, 'put').mockRejectedValueOnce(new Error('process crashed'));

    await expect((plugin as any).setLevelDbTaskStatusField(levelDb, '0', 'DONE')).rejects.toThrow('process crashed');
    expect(readTask('job-crash', 0)).toEqual({ state: { input: 1 }, status: 'IN_PROGRESS' });
  });

  it('keeps the task storage of a job until its record is deleted', async () => {
    const { plugin, resource } = await createHarness([seedJob({ id: 'job-delete', status: 'DONE' })]);
    const storage = await (plugin as any).getLevelDbForTheJob('job-delete');
    const close = vi.spyOn(storage, 'close');
    const { beforeSave = [], afterSave } = (plugin as any).resourceConfig.hooks.delete;
    const params = { record: resource.records.get('job-delete'), recordId: 'job-delete' };

    for (const hook of beforeSave) {
      await hook(params);
    }
    expect(close).not.toHaveBeenCalled();

    for (const hook of afterSave) {
      await hook(params);
    }
    expect(close).toHaveBeenCalled();
  });

  it('reads and writes job state fields', async () => {
    const { adminforth, plugin, resource } = await createHarness([seedJob({ id: 'job-state', state: { existing: true } })]);

    await plugin.setJobStateField('job-state', 'step/status', 'done');

    expect(await plugin.getJobStateField('job-state', 'step/status')).toBe('done');
    expect(await plugin.getJobState('job-state')).toEqual({ existing: true, 'step/status': 'done' });
    expect(resource.update).toHaveBeenCalledWith('job-state', {
      state: { existing: true, 'step/status': 'done' },
    });
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-state-update/job-state/step%2Fstatus', {
      fieldName: 'step/status',
      jobId: 'job-state',
      value: 'done',
    }, expect.any(Function));
  });

  it('keeps atomic job state updates exclusive when the job finishes while an update is running', async () => {
    const { plugin, resource } = await createHarness();
    const taskGate = createDeferred();
    plugin.registerTaskHandler({
      handler: async () => {
        await taskGate.promise;
      },
      jobHandlerName: 'update-while-finishing',
    });

    const jobId = await plugin.startNewJob(
      'Update while finishing',
      { pk: 'user-1' } as any,
      [{ state: {} }],
      'update-while-finishing',
      { counter: 0 },
    );

    let activeUpdates = 0;
    let maxActiveUpdates = 0;
    const incrementCounter = (beforeWrite: () => Promise<void>) =>
      plugin.updateJobFieldsAtomically(jobId, async () => {
        activeUpdates++;
        maxActiveUpdates = Math.max(maxActiveUpdates, activeUpdates);
        const counter = await plugin.getJobStateField(jobId, 'counter');
        await beforeWrite();
        await plugin.setJobStateField(jobId, 'counter', counter + 1);
        activeUpdates--;
      });

    const firstUpdateRead = createDeferred();
    const firstUpdateGate = createDeferred();
    const firstUpdate = incrementCounter(async () => {
      firstUpdateRead.resolve();
      await firstUpdateGate.promise;
    });
    await firstUpdateRead.promise;

    // the job finishes while the first update still holds the job state mutex
    taskGate.resolve();
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' }));

    const secondUpdate = incrementCounter(async () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    firstUpdateGate.resolve();
    await Promise.all([firstUpdate, secondUpdate]);

    expect(maxActiveUpdates).toBe(1);
    expect(await plugin.getJobStateField(jobId, 'counter')).toBe(2);
  });

  it('waits for a running atomic job state update before storing the error of a failed task', async () => {
    const { plugin, resource } = await createHarness();
    const taskGate = createDeferred();
    plugin.registerTaskHandler({
      handler: async () => {
        await taskGate.promise;
        throw new Error('task exploded');
      },
      jobHandlerName: 'fail-during-update',
    });
    const jobId = await plugin.startNewJob('Fail during update', { pk: 'user-1' } as any, [{ state: {} }], 'fail-during-update');

    const updateStarted = createDeferred();
    const updateGate = createDeferred();
    let errorSeenInsideUpdate: unknown;
    const update = plugin.updateJobFieldsAtomically(jobId, async () => {
      updateStarted.resolve();
      await updateGate.promise;
      errorSeenInsideUpdate = await plugin.getJobStateField(jobId, 'error');
    });
    await updateStarted.promise;

    taskGate.resolve();
    await eventually(() => expect(adminforthMock.afLogger.error).toHaveBeenCalledWith(expect.stringContaining('task exploded')));
    await new Promise((resolve) => setTimeout(resolve, 10));
    updateGate.resolve();
    await update;

    expect(errorSeenInsideUpdate).toBeUndefined();
    await eventually(() => expect(resource.records.get(jobId)).toMatchObject({
      state: { error: 'task exploded' },
      status: 'DONE_WITH_ERRORS',
    }));
  });

  it('keeps an atomic job state update which runs while the whole job fails', async () => {
    const { plugin, resource } = await createHarness([seedJob({ state: { tokens: 1 } })]);
    const updateStarted = createDeferred();
    const updateGate = createDeferred();
    const update = plugin.updateJobFieldsAtomically('seed-job', async () => {
      const tokens = await plugin.getJobStateField('seed-job', 'tokens');
      updateStarted.resolve();
      await updateGate.promise;
      await resource.update('seed-job', { state: { tokens: tokens + 1 } });
    });
    await updateStarted.promise;

    const failure = (plugin as any).handleJobProcessingFailure('seed-job', 'handler', new Error('job exploded'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    updateGate.resolve();
    await Promise.all([update, failure]);

    expect(resource.records.get('seed-job')).toMatchObject({ state: { tokens: 2, error: 'job exploded' }, status: 'DONE_WITH_ERRORS' });
  });
});

describe('BackgroundJobsPlugin REST endpoint handlers', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  it('maps job list, job info, cancel, and task list responses through mocked endpoints', async () => {
    const { adminforth, plugin, resource } = await createHarness([
      seedJob({
        createdAt: '2026-06-11T00:00:01.000Z',
        id: 'job-user-new',
        jobHandler: 'handler-with-component',
        name: 'Newest user job',
        progress: 50,
        startedBy: 'user-1',
        state: { phase: 'middle' },
      }),
      seedJob({
        createdAt: '2026-06-11T00:00:00.000Z',
        id: 'job-user-old',
        name: 'Old user job',
        progress: 10,
        startedBy: 'user-1',
      }),
      seedJob({
        id: 'job-other-user',
        name: 'Other user job',
        startedBy: 'user-2',
      }),
      seedJob({
        id: 'job-terminal',
        name: 'Terminal job',
        startedBy: 'user-2',
        status: 'DONE',
      }),
      seedJob({
        createdAt: '2026-06-10T00:00:00.000Z',
        id: 'job-public',
        name: 'Public job',
        startedBy: null,
        status: 'DONE',
      }),
    ]);
    const customComponent = { file: 'JobDetails.vue' };
    const endpoints = new Map<string, any>();
    const server = {
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    };

    plugin.registerTaskDetailsComponent({
      component: customComponent as any,
      jobHandlerName: 'handler-with-component',
    });
    seedTasks('job-user-new', [
      { state: { input: 1 }, status: 'DONE' },
      { state: { input: 2 }, status: 'SCHEDULED' },
      { state: { input: 3 }, status: 'FAILED' },
    ]);

    plugin.setupEndpoints(server as any);

    const listJobs = await endpoints.get('POST /plugin/test-plugin/get-list-of-jobs')({
      adminUser: { pk: 'user-1' },
    });
    expect(listJobs).toEqual({
      jobs: [
        {
          createdAt: '2026-06-11T00:00:01.000Z',
          customComponent,
          finishedAt: null,
          id: 'job-user-new',
          name: 'Newest user job',
          progress: 50,
          status: 'IN_PROGRESS',
        },
        {
          createdAt: '2026-06-11T00:00:00.000Z',
          customComponent: undefined,
          finishedAt: null,
          id: 'job-user-old',
          name: 'Old user job',
          progress: 10,
          status: 'IN_PROGRESS',
        },
        {
          createdAt: '2026-06-10T00:00:00.000Z',
          customComponent: undefined,
          finishedAt: null,
          id: 'job-public',
          name: 'Public job',
          progress: 0,
          status: 'DONE',
        },
      ],
      queuedJobsNotInList: 0,
    });

    const jobInfo = await endpoints.get('POST /plugin/get-background-job-info')({
      adminUser: { pk: 'user-1' },
      body: { jobId: 'job-user-new' },
    });
    expect(jobInfo).toEqual({
      job: {
        createdAt: '2026-06-11T00:00:01.000Z',
        customComponent,
        finishedAt: null,
        id: 'job-user-new',
        name: 'Newest user job',
        progress: 50,
        state: { phase: 'middle' },
        status: 'IN_PROGRESS',
      },
      ok: true,
    });

    await expect(
      endpoints.get('POST /plugin/get-background-job-info')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'missing-job' },
      }),
    ).resolves.toEqual({ message: 'Job with id missing-job not found.', ok: false });

    await expect(
      endpoints.get('POST /plugin/test-plugin/cancel-job')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-user-new' },
      }),
    ).resolves.toEqual({ ok: true });
    expect(resource.records.get('job-user-new')).toMatchObject({ status: 'CANCELLED' });
    expect(resource.records.get('job-user-new')?.finishedAt).toEqual(expect.any(String));
    expect(adminforth.websocket.publish).toHaveBeenCalledWith('/background-jobs-job-update', {
      jobId: 'job-user-new',
      status: 'CANCELLED',
      finishedAt: expect.any(String),
    }, expect.any(Function));

    await expect(
      endpoints.get('POST /plugin/test-plugin/cancel-job')({
        adminUser: { pk: 'user-2' },
        body: { jobId: 'job-terminal' },
      }),
    ).resolves.toEqual({ message: 'Cannot cancel a job with status DONE.', ok: false });
    // a finished job keeps no job tasks mutex, the rejected cancel created and dropped its own
    expect((plugin as any).jobTasksMutexes['job-terminal']).toBeUndefined();

    await expect(
      endpoints.get('POST /plugin/test-plugin/get-tasks')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-user-new', limit: 2, offset: 1 },
      }),
    ).resolves.toEqual({
      data: {
        tasks: [
          { state: { input: 2 }, status: 'SCHEDULED' },
          { state: { input: 3 }, status: 'FAILED' },
        ],
        total: 3,
      },
      ok: true,
    });

    // a job of another user looks like a missing one, a job started without a user is seen by everyone
    await expect(
      endpoints.get('POST /plugin/get-background-job-info')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-other-user' },
      }),
    ).resolves.toEqual({ message: 'Job with id job-other-user not found.', ok: false });
    await expect(
      endpoints.get('POST /plugin/get-background-job-info')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-public' },
      }),
    ).resolves.toMatchObject({ job: { id: 'job-public', name: 'Public job' }, ok: true });
    await expect(
      endpoints.get('POST /plugin/test-plugin/cancel-job')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-other-user' },
      }),
    ).resolves.toEqual({ message: 'Job with id job-other-user not found.', ok: false });
    expect(resource.records.get('job-other-user')).toMatchObject({ status: 'IN_PROGRESS' });
    await expect(
      endpoints.get('POST /plugin/test-plugin/get-tasks')({
        adminUser: { pk: 'user-2' },
        body: { jobId: 'job-user-new', limit: 2, offset: 0 },
      }),
    ).resolves.toEqual({ message: 'Job not found', ok: false });
  });

  it('lists all active jobs of the user first and only the 5 last finished ones', async () => {
    const finishedJobs = [1, 2, 3, 4, 5, 6, 7].map((n) => seedJob({
      createdAt: `2026-05-0${n}T00:00:00.000Z`,
      // done-1 finished last
      finishedAt: `2026-07-0${8 - n}T00:00:00.000Z`,
      id: `done-${n}`,
      status: 'DONE',
    }));
    const { plugin } = await createHarness([
      seedJob({ createdAt: '2026-01-01T00:00:00.000Z', id: 'active-old', status: 'QUEUED' }),
      seedJob({ createdAt: '2026-06-01T00:00:00.000Z', id: 'active-new', status: 'IN_PROGRESS' }),
      ...finishedJobs,
      seedJob({ id: 'other-user-active', startedBy: 'user-2', status: 'IN_PROGRESS' }),
    ]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: (definition: any) => endpoints.set(`${definition.method} ${definition.path}`, definition.handler),
    } as any);

    const listJobs = await endpoints.get('POST /plugin/test-plugin/get-list-of-jobs')({
      adminUser: { pk: 'user-1' },
    });

    expect(listJobs.jobs.map((job: any) => job.id)).toEqual([
      'active-new', 'active-old', 'done-1', 'done-2', 'done-3', 'done-4', 'done-5',
    ]);
  });

  it('lists the 50 oldest queued jobs and the running ones newest first, and counts the queued jobs left out', async () => {
    const minute = (n: number) => `2026-06-01T00:${String(n).padStart(2, '0')}:00.000Z`;
    const { plugin } = await createHarness([
      seedJob({ createdAt: minute(5), id: 'running', status: 'IN_PROGRESS' }),
      ...Array.from({ length: 52 }, (_, n) => seedJob({ createdAt: minute(n + 6), id: `queued-${n}`, status: 'QUEUED' })),
    ]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: (definition: any) => endpoints.set(`${definition.method} ${definition.path}`, definition.handler),
    } as any);

    const listJobs = await endpoints.get('POST /plugin/test-plugin/get-list-of-jobs')({ adminUser: { pk: 'user-1' } });

    expect(listJobs.jobs.map((job: any) => job.id)).toEqual([
      ...Array.from({ length: 50 }, (_, n) => `queued-${49 - n}`), 'running',
    ]);
    expect(listJobs.queuedJobsNotInList).toBe(2);
  });

  it('pages all jobs of the user newest first with the total', async () => {
    const { plugin } = await createHarness([
      seedJob({ createdAt: '2026-05-01T00:00:00.000Z', id: 'job-01', status: 'DONE' }),
      seedJob({ createdAt: '2026-05-02T00:00:00.000Z', id: 'job-02', status: 'DONE' }),
      seedJob({ createdAt: '2026-05-03T00:00:00.000Z', id: 'job-03' }),
      seedJob({ createdAt: '2026-05-04T00:00:00.000Z', id: 'other-user-job', startedBy: 'user-2' }),
    ]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: (definition: any) => endpoints.set(`${definition.method} ${definition.path}`, definition.handler),
    } as any);

    const page = await endpoints.get('POST /plugin/test-plugin/get-jobs-page')({
      adminUser: { pk: 'user-1' },
      body: { limit: 1, offset: 1 },
    });

    expect(page.data.map((job: any) => job.id)).toEqual(['job-02']);
    expect(page.total).toBe(3);
  });

  it('publishes job updates only to the user who started the job, and updates of a job without a user to everyone', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    plugin.registerTaskHandler({ handler: async () => {}, jobHandlerName: 'handler' });

    const userJobId = await plugin.startNewJob('User job', { pk: 'user-1' } as any, [{ state: {} }], 'handler');
    const publicJobId = await plugin.startNewJob('Public job', null, [{ state: {} }], 'handler');
    await eventually(() => expect(resource.records.get(publicJobId)).toMatchObject({ status: 'DONE' }));

    const receivers = (jobId: string) => adminforth.websocket.publish.mock.calls
      .filter(([topic, data]: any[]) => topic === '/background-jobs-job-update' && data.jobId === jobId)
      .map(([, , filterUsers]: any[]) => filterUsers);
    for (const filterUsers of receivers(userJobId)) {
      await expect(filterUsers({ pk: 'user-1' })).resolves.toBe(true);
      await expect(filterUsers({ pk: 'user-2' })).resolves.toBe(false);
    }
    for (const filterUsers of receivers(publicJobId)) {
      await expect(filterUsers({ pk: 'user-2' })).resolves.toBe(true);
    }
  });

  it('sends the updates of a job in the order they were published', async () => {
    const { adminforth, plugin, resource } = await createHarness([seedJob({ id: 'job-1' }), seedJob({ id: 'job-2' })]);
    const sent: any[] = [];
    adminforth.websocket.publish.mockImplementation(async (topic: string, data: any, filterUsers: any) => {
      // a topic without viewers is done at once
      if (data.fieldName === 'unwatched' || await filterUsers({ pk: 'user-1' })) {
        sent.push([data.jobId, data.value]);
      }
    });
    const get = resource.get.getMockImplementation()!;
    const delays = [30, 10, 0];
    resource.get.mockImplementation(async (filter: any) => {
      await new Promise((resolve) => setTimeout(resolve, delays.shift() ?? 0));
      return get(filter);
    });

    const publish = (jobId: string, fieldName: string, value: number) => (plugin as any).publishJobStateField(jobId, fieldName, value);
    publish('job-1', 'progress', 1);
    publish('job-1', 'unwatched', 2);
    publish('job-1', 'progress', 3);
    publish('job-2', 'progress', 4);
    await eventually(() => expect(sent).toHaveLength(4));

    expect(sent).toEqual([['job-1', 2], ['job-2', 4], ['job-1', 1], ['job-1', 3]]);
    await eventually(() => expect((plugin as any).unsentJobUpdates.size).toBe(0));
  });

  it('sends later updates of a job when a read for an earlier one does not answer', async () => {
    const { adminforth, plugin } = await createHarness([seedJob({ id: 'job-1' })]);
    const sent: any[] = [];
    adminforth.websocket.publish.mockImplementation(async (_topic: string, data: any, filterUsers: any) => {
      if (await filterUsers({ pk: 'user-1' })) {
        sent.push(data.value);
      }
    });
    vi.spyOn(plugin as any, 'getJobById').mockReturnValueOnce(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      for (const value of [1, 2, 3]) {
        (plugin as any).publishJobStateField('job-1', 'progress', value);
      }
      await vi.advanceTimersByTimeAsync(5000);
      expect(sent).toEqual([2, 3]);
      expect((plugin as any).unsentJobUpdates.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a job to its owner with a numeric pk when started_by is stored as text', async () => {
    const { plugin } = await createHarness([seedJob({ id: 'job-numeric-owner', startedBy: '7' })]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    } as any);

    await expect(
      endpoints.get('POST /plugin/get-background-job-info')({
        adminUser: { pk: 7 },
        body: { jobId: 'job-numeric-owner' },
      }),
    ).resolves.toMatchObject({ ok: true, job: { id: 'job-numeric-owner' } });
  });

  it('reports lost task storage when the level db of a finished job was deleted', async () => {
    const { plugin } = await createHarness([
      seedJob({
        id: 'job-without-storage',
        name: 'Job without storage',
        progress: 100,
        startedBy: 'user-1',
        status: 'DONE',
      }),
      seedJob({
        id: 'job-without-tasks',
        name: 'Job without tasks',
        progress: 100,
        startedBy: 'user-1',
        status: 'DONE',
      }),
    ]);
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    } as any);
    // a job started without tasks still has the `_meta:count` key, so it must not be reported as lost
    seedTasks('job-without-tasks', []);

    await expect(
      endpoints.get('POST /plugin/test-plugin/get-tasks')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-without-storage', limit: 10, offset: 0 },
      }),
    ).resolves.toEqual({
      data: {
        message: 'Task storage of job with id job-without-storage was deleted, task details can not be restored.',
        storageLost: true,
        tasks: [],
        total: 0,
      },
      ok: true,
    });

    await expect(
      endpoints.get('POST /plugin/test-plugin/get-tasks')({
        adminUser: { pk: 'user-1' },
        body: { jobId: 'job-without-tasks', limit: 10, offset: 0 },
      }),
    ).resolves.toEqual({ data: { tasks: [], total: 0 }, ok: true });
  });
});

describe('BackgroundJobsPlugin cancellation racing with the final status write', () => {
  beforeEach(() => {
    levelMock.Level.stores.clear();
  });

  function setupCancelJob(plugin: BackgroundJobsPlugin) {
    const endpoints = new Map<string, any>();
    plugin.setupEndpoints({
      endpoint: vi.fn((definition: any) => {
        endpoints.set(`${definition.method} ${definition.path}`, definition.handler);
      }),
    } as any);
    return (jobId: string) => endpoints.get('POST /plugin/test-plugin/cancel-job')({ adminUser: { pk: 'user-1' }, body: { jobId } });
  }

  function publishedJobStatuses(adminforth: ReturnType<typeof createMockAdminforth>, jobId: string) {
    return adminforth.websocket.publish.mock.calls
      .filter(([path, payload]: any[]) => path === '/background-jobs-job-update' && payload.jobId === jobId && payload.status)
      .map(([, payload]: any[]) => payload.status);
  }

  it('keeps CANCELLED when it commits after the completion read the status and before it writes', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const cancelJob = setupCancelJob(plugin);
    const onAllTasksDone = vi.fn();
    let finishing = false;
    plugin.registerTaskHandler({
      beforeJobFinish: () => { finishing = true; },
      handler: async () => {},
      jobHandlerName: 'finish-race',
      onAllTasksDone,
      parallelLimit: 1,
    });

    // holds the completion where it asks for the job tasks mutex to write the final status
    const finishLockRequested = createDeferred();
    const finishLockGate = createDeferred();
    const jobTasksMutex = (plugin as any).getJobTasksMutex.bind(plugin);
    vi.spyOn(plugin as any, 'getJobTasksMutex').mockImplementation((id: any) => {
      const mutex = jobTasksMutex(id);
      if (!finishing) {
        return mutex;
      }
      finishing = false;
      return {
        runExclusive: async (callback: any) => {
          finishLockRequested.resolve();
          await finishLockGate.promise;
          return mutex.runExclusive(callback);
        },
      };
    });
    const startQueuedJobsSafely = vi.spyOn(plugin as any, 'startQueuedJobsSafely');

    const jobId = await plugin.startNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'only' } }], 'finish-race');
    await finishLockRequested.promise;

    await expect(cancelJob(jobId)).resolves.toEqual({ ok: true });
    const startQueuedCallsBeforeFinish = startQueuedJobsSafely.mock.calls.length;
    finishLockGate.resolve();
    // the completion ends by trying to start queued jobs, whether it finished the job or found it cancelled
    await eventually(() => expect(startQueuedJobsSafely.mock.calls.length).toBeGreaterThan(startQueuedCallsBeforeFinish));

    expect(resource.records.get(jobId)).toMatchObject({ status: 'CANCELLED' });
    expect(publishedJobStatuses(adminforth, jobId)).toEqual(['IN_PROGRESS', 'CANCELLED']);
    expect(onAllTasksDone).not.toHaveBeenCalled();
  });

  it('makes a cancellation wait for the final status write instead of landing inside it', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const cancelJob = setupCancelJob(plugin);
    plugin.registerTaskHandler({ handler: async () => {}, jobHandlerName: 'write-lock', parallelLimit: 1 });

    // stalls the completion while it holds the job tasks mutex for the final status write
    const insideWrite = createDeferred();
    const writeGate = createDeferred();
    const allTasksDoneStatus = (plugin as any).getAllTasksDoneStatus.bind(plugin);
    vi.spyOn(plugin as any, 'getAllTasksDoneStatus').mockImplementation(async (...args: any[]) => {
      insideWrite.resolve();
      await writeGate.promise;
      return allTasksDoneStatus(...args);
    });

    const jobId = await plugin.startNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'only' } }], 'write-lock');
    await insideWrite.promise;

    let cancelSettled = false;
    const cancellation = cancelJob(jobId).then((result: any) => {
      cancelSettled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancelSettled).toBe(false);
    expect(resource.records.get(jobId)).toMatchObject({ status: 'IN_PROGRESS' });

    writeGate.resolve();
    await expect(cancellation).resolves.toEqual({ ok: false, message: 'Cannot cancel a job with status DONE.' });
    expect(resource.records.get(jobId)).toMatchObject({ status: 'DONE' });
    expect(publishedJobStatuses(adminforth, jobId)).toEqual(['IN_PROGRESS', 'DONE']);
  });

  it('makes a cancellation wait for the failure path instead of being overwritten by DONE_WITH_ERRORS', async () => {
    const { adminforth, plugin, resource } = await createHarness();
    const cancelJob = setupCancelJob(plugin);
    plugin.registerTaskHandler({
      beforeJobFinish: async () => {
        throw new Error('finish callback exploded');
      },
      handler: async () => {},
      jobHandlerName: 'failure-race',
      parallelLimit: 1,
    });

    // stalls the failure path after its status check, while it records the error
    const recordingError = createDeferred();
    const errorGate = createDeferred();
    const setJobStateField = plugin.setJobStateField.bind(plugin);
    vi.spyOn(plugin, 'setJobStateField').mockImplementation(async (jobId, key, value) => {
      if (key === 'error') {
        recordingError.resolve();
        await errorGate.promise;
      }
      return setJobStateField(jobId, key, value);
    });

    const jobId = await plugin.startNewJob('Sync', { pk: 'user-1' } as any, [{ state: { name: 'only' } }], 'failure-race');
    await recordingError.promise;

    let cancelSettled = false;
    const cancellation = cancelJob(jobId).then((result: any) => {
      cancelSettled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancelSettled).toBe(false);

    errorGate.resolve();
    await expect(cancellation).resolves.toEqual({ ok: false, message: 'Cannot cancel a job with status DONE_WITH_ERRORS.' });
    expect(resource.records.get(jobId)).toMatchObject({ state: { error: 'finish callback exploded' }, status: 'DONE_WITH_ERRORS' });
    expect(publishedJobStatuses(adminforth, jobId)).toEqual(['IN_PROGRESS', 'DONE_WITH_ERRORS']);
  });
});
