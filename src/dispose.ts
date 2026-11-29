export interface DisposableLike {
  dispose(): void;
}

/** Grouped disposer failures; `errors[0]` is the first callback that threw. */
export class DisposeErrors extends Error {
  public readonly errors: readonly unknown[];

  constructor(errors: readonly unknown[]) {
    super(
      `${errors.length} disposers failed: ${errors
        .map((error) =>
          error instanceof Error ? error.message : String(error),
        )
        .join("; ")}`,
    );
    this.name = "DisposeErrors";
    this.errors = errors;
  }
}

/**
 * Releases every registered item in reverse registration order. A failing
 * disposer must not strand the resources registered before it, so all
 * callbacks are attempted; failures are then rethrown (single) or grouped.
 */
export function disposeAll(disposables: DisposableLike[]): void {
  const errors: unknown[] = [];
  while (disposables.length) {
    const item = disposables.pop();
    if (item) {
      try {
        item.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new DisposeErrors(errors);
  }
}

export abstract class Disposable {
  protected _isDisposed = false;

  protected _disposables: DisposableLike[] = [];

  public dispose() {
    // Flipped before cleanup so a throwing disposer cannot make a second
    // dispose() rerun callbacks that already ran.
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    disposeAll(this._disposables);
  }

  protected _register<T extends DisposableLike>(value: T): T {
    if (this._isDisposed) {
      value.dispose();
    } else {
      this._disposables.push(value);
    }
    return value;
  }
}
