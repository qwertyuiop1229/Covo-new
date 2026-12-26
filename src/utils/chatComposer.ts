import type { KeyboardEvent } from 'react';

export function shouldSendOnEnter(event: KeyboardEvent<HTMLElement>, enabled: boolean) {
  return enabled && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat
    && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229;
}

export function submitOnComposerEnter(event: KeyboardEvent<HTMLElement>, enabled: boolean) {
  if (shouldSendOnEnter(event, enabled)) {
    event.preventDefault();
    event.currentTarget.closest('form')?.requestSubmit();
  }
}
