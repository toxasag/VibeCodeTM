import sys

bundle_path = "/opt/vibecodetm-server/static/assets/app-bundle-v200.js"

with open(bundle_path, "r", encoding="utf-8") as f:
    s = f.read()

# Replace resolveTargetUrl and fixPreviewIframes with safe non-looping versions
old_part = """  function resolveTargetUrl(val) {
    if (typeof val !== 'string' || !val) return val;
    const m = val.match(/^https?:\\/\\/(127\\.0\\.0\\.1|localhost):(\\d+)(\\/.*)?$/);
    if (m) {
      return window.location.origin + '/preview/' + m[2] + (m[3] || '/');
    }
    if (val.startsWith('/preview/') || val.startsWith(window.location.origin + '/preview/') || val.includes('/cloud-browser/') || val.startsWith('about:')) {
      return val;
    }
    let target = val;
    if (target.startsWith(window.location.origin + '/')) {
      target = target.replace(window.location.origin + '/', '');
    }
    if (!target.startsWith('http://') && !target.startsWith('https://')) {
      target = 'https://' + target;
    }
    return window.location.origin + '/cloud-browser/?url=' + encodeURIComponent(target);
  }

  const origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, val) {
    if (this.tagName === 'IFRAME') {
      if (name === 'sandbox') {
        val = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals';
      } else if (name === 'src') {
        val = resolveTargetUrl(val);
      }
    }
    return origSetAttribute.call(this, name, val);
  };

  const origIframeSrcDescriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  if (origIframeSrcDescriptor && origIframeSrcDescriptor.set) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      set(val) {
        val = resolveTargetUrl(val);
        return origIframeSrcDescriptor.set.call(this, val);
      },
      get() {
        return origIframeSrcDescriptor.get.call(this);
      }
    });
  }

  function fixPreviewIframes() {
    document.querySelectorAll('iframe').forEach(iframe => {
      const src = iframe.getAttribute('src') || iframe.src;
      if (src) {
        const newSrc = resolveTargetUrl(src);
        if (newSrc && iframe.src !== newSrc) {
          iframe.src = newSrc;
          iframe.setAttribute('src', newSrc);
        }
      }
    });"""

new_part = """  function resolveTargetUrl(val) {
    if (typeof val !== 'string' || !val) return val;
    const m = val.match(/^https?:\\/\\/(127\\.0\\.0\\.1|localhost):(\\d+)(\\/.*)?$/);
    if (m) {
      return window.location.origin + '/preview/' + m[2] + (m[3] || '/');
    }
    if (val.includes('/preview/') || val.includes('/cloud-browser/') || val.startsWith('about:')) {
      return val;
    }
    let target = val;
    if (target.startsWith(window.location.origin + '/')) {
      target = target.replace(window.location.origin + '/', '');
    }
    if (!target.startsWith('http://') && !target.startsWith('https://')) {
      target = 'https://' + target;
    }
    return '/cloud-browser/?url=' + encodeURIComponent(target);
  }

  const origSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, val) {
    if (this.tagName === 'IFRAME') {
      if (name === 'sandbox') {
        val = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals';
      } else if (name === 'src' && typeof val === 'string') {
        if (!val.includes('/cloud-browser/')) {
          val = resolveTargetUrl(val);
        }
      }
    }
    return origSetAttribute.call(this, name, val);
  };

  const origIframeSrcDescriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  if (origIframeSrcDescriptor && origIframeSrcDescriptor.set) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      set(val) {
        if (typeof val === 'string' && val.includes('/cloud-browser/')) {
          return origIframeSrcDescriptor.set.call(this, val);
        }
        val = resolveTargetUrl(val);
        return origIframeSrcDescriptor.set.call(this, val);
      },
      get() {
        return origIframeSrcDescriptor.get.call(this);
      }
    });
  }

  function fixPreviewIframes() {
    document.querySelectorAll('iframe').forEach(iframe => {
      const curSrc = iframe.getAttribute('src') || '';
      const fullSrc = iframe.src || '';
      // NEVER touch an iframe that is already on cloud-browser!
      if (curSrc.includes('/cloud-browser/') || fullSrc.includes('/cloud-browser/')) {
        return;
      }
      if (curSrc) {
        const newSrc = resolveTargetUrl(curSrc);
        if (newSrc && curSrc !== newSrc) {
          iframe.src = newSrc;
          iframe.setAttribute('src', newSrc);
        }
      }
    });"""

if old_part in s:
    s = s.replace(old_part, new_part)
    print("Loop fix applied successfully to bundle!")
    with open(bundle_path, "w", encoding="utf-8") as f:
        f.write(s)
else:
    print("old_part NOT found in bundle")
