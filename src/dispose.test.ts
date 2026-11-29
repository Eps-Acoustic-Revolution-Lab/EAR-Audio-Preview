import { Disposable, DisposeErrors, disposeAll } from "./dispose";

function scopeWith(callbacks: Array<() => void>) {
  class Scope extends Disposable {
    add(dispose: () => void) {
      this._register({ dispose });
    }
  }
  const scope = new Scope();
  for (const callback of callbacks) {
    scope.add(callback);
  }
  return scope;
}

describe("disposeAll", () => {
  test("releases every callback in reverse registration order", () => {
    const order: string[] = [];
    disposeAll([
      { dispose: () => order.push("first") },
      { dispose: () => order.push("second") },
      { dispose: () => order.push("third") },
    ]);
    expect(order).toEqual(["third", "second", "first"]);
  });

  test("keeps releasing after one disposer throws, then reports it", () => {
    const order: string[] = [];
    const disposables = [
      { dispose: () => order.push("last") },
      {
        dispose: () => {
          order.push("throwing");
          throw new Error("cleanup failed");
        },
      },
      { dispose: () => order.push("first") },
    ];
    expect(() => disposeAll(disposables)).toThrow("cleanup failed");
    expect(order).toEqual(["first", "throwing", "last"]);
    expect(disposables).toHaveLength(0);
  });

  test("a single failure propagates as the original error", () => {
    const failure = new Error("only failure");
    expect(() =>
      disposeAll([
        { dispose: () => undefined },
        {
          dispose: () => {
            throw failure;
          },
        },
      ]),
    ).toThrow(failure);
  });

  test("multiple failures are grouped and all are observable", () => {
    const first = new Error("first failure");
    const second = new Error("second failure");
    const attempted: string[] = [];
    let observed: unknown;
    try {
      disposeAll([
        {
          dispose: () => {
            attempted.push("oldest");
            throw second;
          },
        },
        {
          dispose: () => {
            attempted.push("newest");
            throw first;
          },
        },
        { dispose: () => attempted.push("last") },
      ]);
    } catch (error) {
      observed = error;
    }
    expect(attempted).toEqual(["last", "newest", "oldest"]);
    expect(observed).toBeInstanceOf(DisposeErrors);
    const grouped = observed as DisposeErrors;
    expect(grouped.errors).toEqual([first, second]);
    expect(grouped.message).toContain("first failure");
    expect(grouped.message).toContain("second failure");
  });

  test("an empty list is a no-op", () => {
    expect(() => disposeAll([])).not.toThrow();
  });
});

describe("Disposable", () => {
  test("calls every registered disposer even when one throws", () => {
    const order: string[] = [];
    const scope = scopeWith([
      () => order.push("oldest"),
      () => {
        order.push("throwing");
        throw new Error("cleanup failed");
      },
      () => order.push("newest"),
    ]);
    expect(() => scope.dispose()).toThrow("cleanup failed");
    expect(order).toEqual(["newest", "throwing", "oldest"]);
  });

  test("does not rerun callbacks on a second dispose after a failure", () => {
    const completed = jest.fn();
    const scope = scopeWith([
      completed,
      () => {
        throw new Error("cleanup failed");
      },
    ]);
    expect(() => scope.dispose()).toThrow("cleanup failed");
    expect(() => scope.dispose()).not.toThrow();
    expect(completed).toHaveBeenCalledTimes(1);
  });

  test("disposes values registered after disposal exactly once", () => {
    const scope = scopeWith([]);
    scope.dispose();
    const late = jest.fn();
    scope.add(late);
    expect(late).toHaveBeenCalledTimes(1);
    scope.dispose();
    expect(late).toHaveBeenCalledTimes(1);
  });
});
