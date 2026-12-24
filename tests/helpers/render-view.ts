import { act, type ReactElement } from 'react';
import { JSDOM } from 'jsdom';

export async function withRenderedView(
  run: (view: {
    render: (element: ReactElement) => Promise<void>;
    button: (label: string) => HTMLButtonElement | undefined;
  }) => Promise<void>,
) {
  const dom = new JSDOM('<!doctype html><div id="test-root"></div>', { url: 'http://localhost' });
  Object.defineProperty(dom.window.HTMLDialogElement.prototype, 'showModal', {
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    history: dom.window.history,
    localStorage: dom.window.localStorage,
    FormData: dom.window.FormData,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(
    Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const container = dom.window.document.getElementById('test-root')!;
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  try {
    await run({
      render: async (element) => {
        await act(async () => {
          root.render(element);
        });
      },
      button: (label) =>
        Array.from(container.querySelectorAll('button')).find((button) =>
          button.textContent?.includes(label),
        ),
    });
  } finally {
    await act(async () => {
      root.unmount();
    });
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}
