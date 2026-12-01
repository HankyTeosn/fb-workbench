/* 弹窗与侧栏共用：模块按需加载一次，切换只隐藏；工作和输入保留在会话内。 */
(() => {
  'use strict';
  window.FBFrameHost = class {
    constructor(container, frameId, onState) {
      this.container = container;
      this.frameId = frameId;
      this.onState = onState;
      this.frames = new Map();
      this.initial = document.getElementById(frameId);
      this.active = null;
      this.timer = 0;
    }

    show(src, title, reload = false) {
      clearTimeout(this.timer);
      const url = new URL(src, location.href).href;
      if (this.active) {
        this.active.hidden = true;
        this.active.removeAttribute('id');
        this.active.setAttribute('aria-hidden', 'true');
      }
      let frame = this.frames.get(url);
      if (!frame) {
        frame = this.initial || document.createElement('iframe');
        this.initial = null;
        frame.dataset.workspaceFrame = '';
        frame.dataset.ready = 'false';
        frame.addEventListener('load', () => {
          try {
            if (frame.contentWindow.location.href !== url) return;
            frame.contentDocument.documentElement.dataset.embedded = 'true';
          } catch (_) { return; }
          frame.dataset.ready = 'true';
          if (this.active !== frame) return;
          clearTimeout(this.timer);
          this.onState('ready');
        });
        frame.addEventListener('error', () => {
          frame.dataset.ready = 'false';
          if (this.active !== frame) return;
          clearTimeout(this.timer);
          this.onState('error');
        });
        this.frames.set(url, frame);
        this.container.prepend(frame);
      }
      this.active = frame;
      frame.id = this.frameId;
      frame.title = title;
      frame.hidden = false;
      frame.removeAttribute('aria-hidden');
      if (frame.dataset.ready === 'true' && !reload) {
        this.onState('ready');
        return;
      }
      this.onState('loading');
      this.timer = setTimeout(() => {
        if (this.active === frame) this.onState('error');
      }, 12000);
      if (reload || frame.src !== url) {
        frame.dataset.ready = 'false';
        frame.src = url;
      }
    }

    ownsMessage(event) {
      return event.origin === location.origin && event.source === this.active?.contentWindow;
    }
  };
})();
