interface AnalysisTask {
  owner: object;
  requestId: string;
  cancelled: boolean;
  execute: (shouldCancel: () => boolean) => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface ConcurrentAnalysisTask {
  owner: object;
  requestId: string;
  cancelled: boolean;
}

/** Serialize access to the host's shared Essentia instance across editor pages. */
export class AnalysisTaskQueue {
  private _queued: AnalysisTask[] = [];
  private _running: AnalysisTask | null = null;
  private _concurrent = new Set<ConcurrentAnalysisTask>();

  public run(
    owner: object,
    requestId: string,
    execute: (shouldCancel: () => boolean) => Promise<void>,
  ): Promise<void> {
    this.cancel(owner, requestId);
    return new Promise((resolve, reject) => {
      this._queued.push({
        owner,
        requestId,
        execute,
        resolve,
        reject,
        cancelled: false,
      });
      this._startNext();
    });
  }

  public async runConcurrent(
    owner: object,
    requestId: string,
    execute: (shouldCancel: () => boolean) => Promise<void>,
  ): Promise<void> {
    this.cancel(owner, requestId);
    const task: ConcurrentAnalysisTask = {
      owner,
      requestId,
      cancelled: false,
    };
    this._concurrent.add(task);
    try {
      await execute(() => task.cancelled);
    } finally {
      this._concurrent.delete(task);
    }
  }

  public cancel(owner: object, requestId?: string): void {
    const matches = (task: { owner: object; requestId: string }) =>
      task.owner === owner &&
      (requestId === undefined || task.requestId === requestId);
    if (this._running && matches(this._running)) {
      this._running.cancelled = true;
    }
    for (const task of this._concurrent) {
      if (matches(task)) {
        task.cancelled = true;
      }
    }
    this._queued = this._queued.filter((task) => {
      if (!matches(task)) {
        return true;
      }
      task.cancelled = true;
      task.resolve();
      return false;
    });
  }

  private _startNext(): void {
    if (this._running) {
      return;
    }
    const task = this._queued.shift();
    if (!task) {
      return;
    }
    this._running = task;
    void Promise.resolve()
      .then(() =>
        task.cancelled ? undefined : task.execute(() => task.cancelled),
      )
      .then(
        () => {
          this._running = null;
          this._startNext();
          task.resolve();
        },
        (error) => {
          this._running = null;
          this._startNext();
          task.reject(error);
        },
      );
  }
}

export const hostAnalysisTasks = new AnalysisTaskQueue();
