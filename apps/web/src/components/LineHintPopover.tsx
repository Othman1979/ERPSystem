import { Popover } from 'antd';
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';

export function LineHintPopover({ content, children }: { content: ReactNode; children: ReactNode }) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const popupContentRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancelHoverClose = () => {
    if (hoverCloseTimeout.current !== undefined) {
      clearTimeout(hoverCloseTimeout.current);
      hoverCloseTimeout.current = undefined;
    }
  };

  const closeHoverSoon = () => {
    cancelHoverClose();
    hoverCloseTimeout.current = setTimeout(() => {
      setHovered(false);
      hoverCloseTimeout.current = undefined;
    }, 150);
  };

  useEffect(
    () => () => {
      if (hoverCloseTimeout.current !== undefined) clearTimeout(hoverCloseTimeout.current);
    },
    [],
  );

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.relatedTarget;
    if (
      target instanceof Node &&
      (anchorRef.current?.contains(target) || popupContentRef.current?.contains(target))
    ) {
      return;
    }
    setFocused(false);
  };

  const hasContent = content != null && content !== false;

  return (
    <Popover
      open={(focused || hovered) && hasContent}
      trigger={[]}
      placement="topLeft"
      destroyOnHidden
      styles={{ body: { maxWidth: 420, padding: '6px 10px' } }}
      content={
        hasContent ? (
          <div
            ref={popupContentRef}
            className="line-hint-popover-content"
            onFocus={() => setFocused(true)}
            onBlur={handleBlur}
            onMouseEnter={() => {
              cancelHoverClose();
              setHovered(true);
            }}
            onMouseLeave={closeHoverSoon}
          >
            {content}
          </div>
        ) : null
      }
    >
      <div
        ref={anchorRef}
        className="line-hint-anchor"
        style={{ width: '100%' }}
        onFocus={() => setFocused(true)}
        onBlur={handleBlur}
        onMouseEnter={() => {
          cancelHoverClose();
          setHovered(true);
        }}
        onMouseLeave={closeHoverSoon}
      >
        {children}
      </div>
    </Popover>
  );
}
