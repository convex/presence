// @vitest-environment happy-dom
import { act, createRef, useImperativeHandle, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import useSingleFlight from "./useSingleFlight.js";

type Task = (arg: string) => Promise<string>;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ task, result }: { task: Task; result: Ref<Task> }) {
  const run = useSingleFlight(task);
  useImperativeHandle(result, () => run, [run]);
  return null;
}

function mountQueue(task: Task) {
  const root = createRoot(document.createElement("div"));
  const result = createRef<Task>();
  onTestFinished(() => act(() => root.unmount()));
  function render(task: Task) {
    act(() => root.render(<Probe task={task} result={result} />));
    return result.current!;
  }
  return { run: render(task), render };
}

test("a rejected request drains the latest queued callback and arguments", async () => {
  let rejectFirst!: (error: Error) => void;
  const first = vi.fn<Task>(
    () =>
      new Promise((_, reject) => {
        rejectFirst = reject;
      }),
  );
  const next = vi.fn<Task>(async (arg) => arg);
  const queue = mountQueue(first);
  const pending = queue.run("first");
  const settled = vi.fn();
  void queue.run("superseded").then(settled, settled);

  const run = queue.render(next);
  const latest = run("latest");
  expect(first.mock.calls).toEqual([["first"]]);
  expect(next).not.toHaveBeenCalled();

  const error = new Error("first request failed");
  rejectFirst(error);
  await expect(pending).rejects.toBe(error);
  await expect(latest).resolves.toBe("latest");
  await expect(run("later")).resolves.toBe("later");
  expect(next.mock.calls).toEqual([["latest"], ["later"]]);
  expect(first.mock.calls).toEqual([["first"]]);
  expect(settled).not.toHaveBeenCalled();
});

test("a synchronous throw on an idle queue rejects the call and permits the next one", async () => {
  const error = new Error("synchronous failure");
  const task = vi
    .fn<Task>(async (arg) => arg)
    .mockImplementationOnce(() => {
      throw error;
    });
  const { run } = mountQueue(task);
  await expect(run("first")).rejects.toBe(error);
  await expect(run("later")).resolves.toBe("later");
  expect(task.mock.calls).toEqual([["first"], ["later"]]);
});

test.each(["throw", "reject"])(
  "a queued %s reaches its caller and permits later calls",
  async (failure) => {
    let finishFirst!: (value: string) => void;
    const error = new Error("queued failure");
    const task = vi
      .fn<Task>(async (arg) => arg)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockImplementationOnce(() => {
        if (failure === "throw") throw error;
        return Promise.reject(error);
      });
    const { run } = mountQueue(task);
    const first = run("first");
    const queued = run("queued");
    expect(task.mock.calls).toEqual([["first"]]);
    finishFirst("first");
    await expect(first).resolves.toBe("first");
    await expect(queued).rejects.toBe(error);
    await expect(run("later")).resolves.toBe("later");
    expect(task.mock.calls).toEqual([["first"], ["queued"], ["later"]]);
  },
);
