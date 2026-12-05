// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineHintPopover } from './LineHintPopover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function render(content: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <>
        <LineHintPopover content={content}>
          <input aria-label="item" />
        </LineHintPopover>
        <input aria-label="outside" />
      </>,
    );
  });
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('LineHintPopover', () => {
  it('keeps content hidden initially and opens when the item cell is focused', () => {
    const container = render(<span>Price hint</span>);

    expect(document.body.textContent).not.toContain('Price hint');
    act(() => container.querySelector<HTMLInputElement>('[aria-label="item"]')!.focus());
    expect(document.body.textContent).toContain('Price hint');
  });

  it('closes when focus moves outside the item cell and popup', () => {
    const container = render(<span>Price hint</span>);
    act(() => container.querySelector<HTMLInputElement>('[aria-label="item"]')!.focus());
    expect(document.body.textContent).toContain('Price hint');

    act(() => container.querySelector<HTMLInputElement>('[aria-label="outside"]')!.focus());
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).not.toBeNull();
  });

  it('opens when the item cell is hovered', () => {
    const container = render(<span>Price hint</span>);
    const anchor = container.querySelector('.line-hint-anchor')!;

    act(() => {
      anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('Price hint');
  });

  it('keeps the popover open when the pointer enters its content before the close delay', () => {
    vi.useFakeTimers();
    const container = render(<button>Use last price</button>);
    const anchor = container.querySelector('.line-hint-anchor')!;
    act(() => {
      anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const popup = document.body.querySelector('.line-hint-popover-content')!;

    act(() => {
      anchor.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: popup }));
      vi.advanceTimersByTime(100);
    });
    act(() => {
      popup.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: anchor }));
      vi.advanceTimersByTime(100);
    });
    expect(document.body.textContent).toContain('Use last price');
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).toBeNull();

    act(() => {
      popup.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
      vi.advanceTimersByTime(149);
    });
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).not.toBeNull();
  });

  it('closes after the delay when the pointer leaves the anchor without re-entering', () => {
    vi.useFakeTimers();
    const container = render(<span>Price hint</span>);
    const anchor = container.querySelector('.line-hint-anchor')!;
    act(() => {
      anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    act(() => {
      anchor.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
      vi.advanceTimersByTime(149);
    });

    expect(document.body.textContent).toContain('Price hint');
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(document.body.querySelector('.ant-popover.ant-zoom-big-leave')).not.toBeNull();
  });

  it('stays open when focus moves to a popup button and allows the button action', () => {
    const usePrice = vi.fn();
    const container = render(<button onClick={usePrice}>Use last price</button>);
    act(() => container.querySelector<HTMLInputElement>('[aria-label="item"]')!.focus());
    const button = document.body.querySelector<HTMLButtonElement>('button')!;

    act(() => button.focus());
    expect(document.body.textContent).toContain('Use last price');
    act(() => button.click());
    expect(usePrice).toHaveBeenCalledOnce();
  });

  it('keeps null content hidden while the item cell is focused', () => {
    const container = render(null);
    act(() => container.querySelector<HTMLInputElement>('[aria-label="item"]')!.focus());
    expect(document.body.textContent).not.toContain('Price hint');
    expect(document.body.querySelector('.ant-popover')).toBeNull();
  });

  it('preserves the focused input when hint content arrives asynchronously', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const renderContent = (content: ReactNode) =>
      act(() => {
        root!.render(
          <LineHintPopover content={content}>
            <input aria-label="item" />
          </LineHintPopover>,
        );
      });

    renderContent(null);
    const input = host.querySelector<HTMLInputElement>('[aria-label="item"]')!;
    act(() => input.focus());
    renderContent(<span>Loaded hint</span>);

    expect(host.querySelector('[aria-label="item"]')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(document.body.textContent).toContain('Loaded hint');
  });
});
