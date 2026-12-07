/*
 * CarapaBoard App tab bridge — drop-in view context and element picking for
 * any HTML app shown in the board's App tab.
 *
 * Add <script src="https://<board-origin>/app-bridge.js"></script> to the
 * app's pages (a hosting proxy may inject it into every page). The script does
 * nothing when window.carapaViewContext already exists or the page has
 * <meta name="carapa-app-bridge" content="off">. When the page is not framed by the board, this script only
 * defines a no-op window.carapaViewContext.set() and posts nothing. When it is
 * framed, the board origin is taken from this script's own URL: the script
 * posts to that origin only and accepts messages only from window.parent at
 * that origin.
 *
 * window.carapaViewContext.set(fields | null) merges app fields into the view
 * context (null clears them); invalid keys and values are dropped and the
 * result is trimmed to the board's limits. The bridge-owned keys (`path` and
 * the `picked*` keys) are reserved: set() never accepts them, and every posted
 * `carapa:view-context` message carries the current pathname in `fields.path`
 * when it fits the 256-char field limit (a longer pathname is omitted, never
 * truncated), a top-level `location` (pathname + search + hash, at most 2048
 * chars, else omitted) and `capabilities: ['pick-element']`. Messages are
 * posted after load, after each set(), on popstate and in answer to a
 * `carapa:view-context-request` from the board.
 *
 * The board sends { type: 'carapa:pick-element', active: true | false }. While
 * active, the page shows a crosshair cursor and an outline overlay on the
 * hovered element and swallows pointer, mouse, form and key events so no app
 * handler, link or form fires. A click or tap picks the element under the
 * pointer and reports it as picked* fields in the view context (pickedName,
 * pickedSelector, pickedTag, pickedId); Escape or active: false cancels
 * without a pick. The script reports the pick state it enters: it posts
 * { type: 'carapa:pick-element-state', active: true } when pick mode starts
 * and active: false after a pick or a cancel. The picked fields stay until
 * the next pick, a popstate or a new document. After a pick the page shows a
 * separate green picked marker (pointer-events: none, never picked) around the
 * element; it follows the element on scroll and resize, is hidden while
 * the element is disconnected or has no size (also when the app removes or
 * hides it without a scroll), and is removed when pick mode is entered again,
 * on popstate and with a new document. A cancelled pick leaves an existing
 * marker as it is.
 */
(function () {
  'use strict';

  // Inactive when another bridge already defined window.carapaViewContext
  // (e.g. the page's own framework), or when the page opts out with
  // <meta name="carapa-app-bridge" content="off"> (a page that posts its own
  // carapa:view-context messages). Nothing is defined, posted or listened to.
  var optOut = document.querySelector('meta[name="carapa-app-bridge"]');
  if (
    window.carapaViewContext !== undefined ||
    (optOut &&
      String(optOut.getAttribute('content') || '')
        .trim()
        .toLowerCase() === 'off')
  )
    return;

  var script = document.currentScript;
  var boardOrigin = null;
  try {
    boardOrigin = script && script.src ? new URL(script.src).origin : null;
  } catch (e) {
    boardOrigin = null;
  }

  // Not framed by the board (or the board origin is unknown): a no-op setter,
  // nothing is ever posted.
  if (window.parent === window || !boardOrigin || boardOrigin === 'null') {
    window.carapaViewContext = { set: function () {} };
    return;
  }

  var parent = window.parent;
  var appFields = {};
  var pickedFields = null;
  var pickMode = false;
  var overlay = null;
  var marker = null;
  var markerTarget = null;
  var markerFrame = 0;
  var markerMutations = null;
  var markerResize = null;
  var savedCursor = '';

  // The board's workspace view context limits (see ui/src/lib/app-view-context.ts).
  var KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
  var MAX_STRING = 256;
  var MAX_KEYS = 20;
  var MAX_ARRAY = 50;
  var MAX_BYTES = 4096;

  function collapse(text) {
    return String(text == null ? '' : text)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function firstNonEmpty() {
    for (var i = 0; i < arguments.length; i++)
      if (arguments[i]) return arguments[i];
    return '';
  }

  function byteLength(text) {
    if (typeof TextEncoder !== 'undefined')
      return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  // Drops invalid values and trims them to the board's limits; undefined means
  // the value is dropped.
  function sanitizeValue(value) {
    if (typeof value === 'string') {
      if (value.indexOf('\0') !== -1) return undefined;
      return value.length <= MAX_STRING ? value : value.slice(0, MAX_STRING);
    }
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return isFinite(value) ? value : undefined;
    if (Array.isArray(value)) {
      var out = [];
      for (var i = 0; i < value.length && out.length < MAX_ARRAY; i++) {
        var item = value[i];
        if (typeof item === 'string') {
          if (item.indexOf('\0') !== -1) continue;
          out.push(
            item.length <= MAX_STRING ? item : item.slice(0, MAX_STRING),
          );
        } else if (typeof item === 'number' && isFinite(item)) {
          out.push(item);
        }
      }
      return out;
    }
    return undefined;
  }

  // Sanitizes a fields object and trims it to the board's key and serialized
  // size limits (trailing keys are dropped), so the board always accepts the
  // posted message.
  function finalizeFields(fields) {
    var out = {};
    var count = 0;
    for (var key in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
      if (!KEY_RE.test(key)) continue;
      var value = sanitizeValue(fields[key]);
      if (value === undefined) continue;
      out[key] = value;
      if (++count >= MAX_KEYS) break;
    }
    var keys = Object.keys(out);
    while (
      keys.length > 0 &&
      byteLength(JSON.stringify({ plugin: 'app', fields: out })) > MAX_BYTES
    )
      delete out[keys.pop()];
    return out;
  }

  function currentLocationValue() {
    try {
      var loc = window.location;
      var value = loc.pathname + loc.search + loc.hash;
      return value.length <= 2048 ? value : undefined;
    } catch (e) {
      return undefined;
    }
  }

  // Keys the bridge itself owns: `path` always carries the current pathname
  // and the picked* keys come only from a real pick, so set() never accepts
  // them as app fields.
  var RESERVED_KEYS = {
    path: true,
    pickedName: true,
    pickedSelector: true,
    pickedTag: true,
    pickedId: true,
  };

  function postViewContext() {
    // `path` goes in first so the key/size trimming keeps it, and only when
    // it fits the 256-char field limit: a longer pathname is omitted rather
    // than truncated to a wrong path. The complete location is always carried
    // separately in the top-level `location`, so the posted fields stay
    // within the board's limits either way.
    var fields = {};
    var pathname = window.location.pathname;
    if (pathname.length <= MAX_STRING) fields.path = pathname;
    var key;
    if (pickedFields)
      for (key in pickedFields)
        if (Object.prototype.hasOwnProperty.call(pickedFields, key))
          fields[key] = pickedFields[key];
    for (key in appFields)
      if (
        Object.prototype.hasOwnProperty.call(appFields, key) &&
        !RESERVED_KEYS[key]
      )
        fields[key] = appFields[key];
    var clean = finalizeFields(fields);
    var message = {
      type: 'carapa:view-context',
      fields: clean,
      capabilities: ['pick-element'],
    };
    var location = currentLocationValue();
    if (location !== undefined) message.location = location;
    parent.postMessage(message, boardOrigin);
  }

  // ---- picked element fields ----

  function attr(el, name) {
    var value = el.getAttribute ? el.getAttribute(name) : null;
    return value === null ? '' : collapse(value);
  }

  function labelledbyText(el) {
    var ids = el.getAttribute('aria-labelledby');
    if (!ids) return '';
    var parts = [];
    var list = ids.split(/\s+/);
    for (var i = 0; i < list.length; i++) {
      if (!list[i]) continue;
      var ref = document.getElementById(list[i]);
      if (ref) parts.push(safeText(ref));
    }
    return collapse(parts.join(' '));
  }

  function labelText(el) {
    if (!el.id) return '';
    var labels = document.getElementsByTagName('label');
    for (var i = 0; i < labels.length; i++)
      if (labels[i].htmlFor === el.id) return safeText(labels[i]);
    return '';
  }

  function ancestorLabelText(el) {
    var node = el.parentElement;
    while (node) {
      if (node.tagName && node.tagName.toLowerCase() === 'label')
        return safeText(node);
      node = node.parentElement;
    }
    return '';
  }

  // input, textarea, select and contenteditable elements never give their
  // value or content.
  function isValueCarrier(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    var editable = el.getAttribute && el.getAttribute('contenteditable');
    return editable !== null && editable.toLowerCase() !== 'false';
  }

  // Whitespace-collapsed text of a node with protected content removed: the
  // value or content of input, textarea, select and contenteditable elements
  // never contributes, even when such an element sits inside the node (a
  // <label> wrapping a textarea, an aria-labelledby target that is editable).
  function safeText(node) {
    if (!node || node.nodeType !== 1 || isValueCarrier(node)) return '';
    var clone = node.cloneNode(true);
    var descendants = clone.querySelectorAll('*');
    for (var i = descendants.length - 1; i >= 0; i--) {
      var desc = descendants[i];
      var tag = desc.tagName.toLowerCase();
      if (
        (tag === 'script' || tag === 'style' || isValueCarrier(desc)) &&
        desc.parentNode
      )
        desc.parentNode.removeChild(desc);
    }
    return collapse(clone.textContent);
  }

  // The first non-empty of aria-label, the aria-labelledby text, the
  // associated <label> text (form controls), alt, title, placeholder, then the
  // element's own text — truncated to 80 chars. The value or content of input,
  // textarea, select and contenteditable elements is never used, not even when
  // such an element sits inside a text source; a password field gets only its
  // aria-label / <label> text.
  function pickedNameOf(el) {
    var tag = el.tagName.toLowerCase();
    var control = tag === 'input' || tag === 'textarea' || tag === 'select';
    var password =
      tag === 'input' &&
      (el.getAttribute('type') || '').toLowerCase() === 'password';
    if (password)
      return firstNonEmpty(
        attr(el, 'aria-label'),
        labelText(el) || ancestorLabelText(el),
      ).slice(0, 80);
    var name = firstNonEmpty(
      attr(el, 'aria-label'),
      labelledbyText(el),
      control ? labelText(el) || ancestorLabelText(el) : '',
      attr(el, 'alt'),
      attr(el, 'title'),
      attr(el, 'placeholder'),
    );
    if (!name) name = safeText(el);
    return name.slice(0, 80);
  }

  // A candidate selector is kept only when it parses and resolves to exactly
  // the picked element and no other — an id containing a CSS escape would
  // otherwise build a `#`-selector that CSS parses differently (e.g. as `#a`)
  // and select a different element. A selector that throws is rejected too.
  function resolvesTo(el, selector) {
    try {
      var matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === el;
    } catch (e) {
      return false;
    }
  }

  function uniqueIdSelector(el) {
    var id = typeof el.id === 'string' ? el.id : '';
    if (!id) return null;
    // The candidate includes the '#': a 256-char id would make a 257-char
    // selector that exceeds the pickedSelector limit (and would later be
    // truncated into another element's id), so it falls back to the path.
    var candidate = '#' + id;
    if (candidate.length <= 256 && resolvesTo(el, candidate)) return candidate;
    return null;
  }

  function stepOf(el) {
    var tag = el.tagName.toLowerCase();
    var n = 1;
    for (
      var sib = el.previousElementSibling;
      sib;
      sib = sib.previousElementSibling
    )
      if (sib.tagName.toLowerCase() === tag) n++;
    return tag + ':nth-of-type(' + n + ')';
  }

  // `#id` when that selector resolves to exactly the element, else a ` > `
  // path of `tag:nth-of-type(n)` steps from the nearest ancestor whose `#id`
  // resolves to exactly it, or from body; the final candidate is verified the
  // same way and left out when longer than 256 chars or when it does not
  // resolve to exactly the element.
  function buildSelector(el) {
    var base = uniqueIdSelector(el);
    if (base) return base;
    var steps = [];
    var node = el;
    while (node && node.nodeType === 1) {
      var tag = node.tagName.toLowerCase();
      if (tag === 'html') break;
      var idSelector = uniqueIdSelector(node);
      if (idSelector) {
        base = idSelector;
        break;
      }
      if (tag === 'body') {
        base = 'body';
        break;
      }
      steps.unshift(stepOf(node));
      node = node.parentElement;
    }
    if (!base) base = 'body';
    var selector = steps.length ? base + ' > ' + steps.join(' > ') : base;
    if (selector.length > 256) return null;
    return resolvesTo(el, selector) ? selector : null;
  }

  function computePickedFields(el) {
    var fields = {};
    var name = pickedNameOf(el);
    if (name) fields.pickedName = name;
    var selector = buildSelector(el);
    if (selector) fields.pickedSelector = selector;
    fields.pickedTag = el.tagName.toLowerCase();
    var id = typeof el.id === 'string' ? el.id : '';
    if (id && id.length <= 256) fields.pickedId = id;
    return fields;
  }

  // ---- pick mode ----

  var BLOCKED_EVENTS = [
    'pointerdown',
    'mousedown',
    'mouseup',
    'click',
    'auxclick',
    'contextmenu',
    'submit',
  ];

  function isOverlayTarget(target) {
    return (
      (!!overlay && (target === overlay || overlay.contains(target))) ||
      (!!marker && (target === marker || marker.contains(target)))
    );
  }

  // The picked marker: a green outline that stays on the picked element after
  // the pick, follows it on scroll and resize, hides when the element is
  // removed or loses its size (DOM and size observers), and lives as long as
  // the picked fields. Its listeners and observers exist only while it does.
  function placeMarker() {
    markerFrame = 0;
    if (!marker || !markerTarget) return;
    var rect = markerTarget.isConnected
      ? markerTarget.getBoundingClientRect()
      : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      marker.style.display = 'none';
    } else {
      marker.style.display = 'block';
      marker.style.left = rect.left + 'px';
      marker.style.top = rect.top + 'px';
      marker.style.width = rect.width + 'px';
      marker.style.height = rect.height + 'px';
    }
    // Drop the records of the marker's own style writes.
    if (markerMutations) markerMutations.takeRecords();
  }

  function scheduleMarker() {
    if (!markerFrame) markerFrame = window.requestAnimationFrame(placeMarker);
  }

  function removeMarker() {
    if (!marker) return;
    if (markerFrame) window.cancelAnimationFrame(markerFrame);
    markerFrame = 0;
    if (marker.parentNode) marker.parentNode.removeChild(marker);
    window.removeEventListener('scroll', scheduleMarker, true);
    window.removeEventListener('resize', scheduleMarker);
    if (markerMutations) markerMutations.disconnect();
    if (markerResize) markerResize.disconnect();
    markerMutations = null;
    markerResize = null;
    marker = null;
    markerTarget = null;
  }

  function showMarker(target) {
    removeMarker();
    markerTarget = target;
    marker = document.createElement('div');
    marker.setAttribute('data-carapa-pick-marker', '');
    marker.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;display:none;' +
      'border:2px solid #16a34a;background:rgba(22,163,74,0.12);' +
      'pointer-events:none;z-index:2147483647;box-sizing:border-box;';
    document.documentElement.appendChild(marker);
    window.addEventListener('scroll', scheduleMarker, true);
    window.addEventListener('resize', scheduleMarker);
    if (typeof MutationObserver === 'function') {
      markerMutations = new MutationObserver(scheduleMarker);
      markerMutations.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }
    if (typeof ResizeObserver === 'function') {
      markerResize = new ResizeObserver(scheduleMarker);
      markerResize.observe(target);
    }
    placeMarker();
  }

  // Capture-phase blocker for every pointer/mouse/form event: no app handler,
  // link or form fires. A click or tap picks the element under the pointer.
  function blockHandler(event) {
    if (!pickMode || isOverlayTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'click' && event.target && event.target.nodeType === 1)
      pickElement(event.target);
  }

  function keyHandler(event) {
    if (!pickMode) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') cancelPick();
  }

  // The outline overlay follows the hovered element; it has pointer-events:
  // none and is never picked.
  function moveHandler(event) {
    if (!pickMode || !overlay) return;
    var target = event.target;
    if (!target || target.nodeType !== 1 || isOverlayTarget(target)) {
      overlay.style.display = 'none';
      return;
    }
    var rect = target.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = rect.left + 'px';
    overlay.style.top = rect.top + 'px';
    overlay.style.width = rect.width + 'px';
    overlay.style.height = rect.height + 'px';
  }

  function enterPickMode() {
    if (pickMode) return;
    pickMode = true;
    removeMarker();
    savedCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = 'crosshair';
    overlay = document.createElement('div');
    overlay.setAttribute('data-carapa-pick-overlay', '');
    overlay.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;display:none;' +
      'border:2px solid #e11d48;background:rgba(225,29,72,0.15);' +
      'pointer-events:none;z-index:2147483647;box-sizing:border-box;';
    document.documentElement.appendChild(overlay);
    for (var i = 0; i < BLOCKED_EVENTS.length; i++)
      document.addEventListener(BLOCKED_EVENTS[i], blockHandler, true);
    document.addEventListener('keydown', keyHandler, true);
    document.addEventListener('pointermove', moveHandler, true);
    // Report the entered state so the board's toggle button can follow it.
    postPickState(true);
  }

  function leavePickMode() {
    if (!pickMode) return;
    pickMode = false;
    document.documentElement.style.cursor = savedCursor;
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    for (var i = 0; i < BLOCKED_EVENTS.length; i++)
      document.removeEventListener(BLOCKED_EVENTS[i], blockHandler, true);
    document.removeEventListener('keydown', keyHandler, true);
    document.removeEventListener('pointermove', moveHandler, true);
  }

  function postPickState(active) {
    parent.postMessage(
      { type: 'carapa:pick-element-state', active: active },
      boardOrigin,
    );
  }

  function pickElement(target) {
    if (!target || target.nodeType !== 1 || isOverlayTarget(target)) return;
    pickedFields = computePickedFields(target);
    leavePickMode();
    showMarker(target);
    postPickState(false);
    postViewContext();
  }

  function cancelPick() {
    leavePickMode();
    postPickState(false);
  }

  // ---- wiring ----

  window.addEventListener('message', function (event) {
    if (event.source !== parent || event.origin !== boardOrigin) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'carapa:view-context-request') {
      postViewContext();
    } else if (
      data.type === 'carapa:pick-element' &&
      typeof data.active === 'boolean'
    ) {
      if (data.active) enterPickMode();
      else if (pickMode) cancelPick();
    }
  });

  window.addEventListener('popstate', function () {
    pickedFields = null;
    removeMarker();
    postViewContext();
  });

  window.carapaViewContext = {
    set: function (fields) {
      if (fields === null || fields === undefined) {
        appFields = {};
      } else if (typeof fields === 'object' && !Array.isArray(fields)) {
        for (var key in fields) {
          if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
          if (!KEY_RE.test(key) || RESERVED_KEYS[key]) continue;
          var value = sanitizeValue(fields[key]);
          if (value === undefined) continue;
          if (
            Object.prototype.hasOwnProperty.call(appFields, key) ||
            Object.keys(appFields).length < MAX_KEYS
          )
            appFields[key] = value;
        }
      }
      postViewContext();
    },
  };

  if (document.readyState === 'complete') postViewContext();
  else window.addEventListener('load', postViewContext);
})();
