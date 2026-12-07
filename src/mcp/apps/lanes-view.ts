/**
 * Static, self-contained MCP Apps view for `list_tasks`.
 *
 * The HTML below is a constant string: no runtime file read, no task data
 * interpolated into it, no external scripts, fonts or CDN. Data arrives only
 * through the `ui/notifications/tool-result` postMessage from the host; the
 * view parses it and renders one lane per board stage (empty stages included)
 * as a responsive grid of cards. The stage list and the totals are counted
 * before the result limit, so a stage whose tasks are all cut by the limit
 * still gets its lane. Lanes follow the stage list carried in the
 * result's `_meta` (when present), duplicate titles collapse into one card
 * with a `×N` badge, and archived tasks (ids listed in the result's `_meta`)
 * are dropped before grouping and counting, with a "N archived tasks hidden"
 * line under the grid when any were hidden. Lane headers show the real
 * per-stage totals carried in the result's `_meta` (counted over the
 * visible, non-archived tasks before the result limit), so a lane cut by
 * the limit says "+N more" from the total and a lane with a total but no
 * loaded tasks says "N tasks not loaded".
 * The grid sits in a scroll container capped at LANES_VIEW_MAX_HEIGHT, so
 * the reported height is the content height capped at that maximum plus
 * whatever sits outside the scroll container — the host iframe grows and
 * shrinks with it, and the page itself never scrolls.
 *
 * Cards are draggable (HTML5 drag and drop): dropping one on another lane
 * sends a single `ui/message` with role `user` and a fixed, ids-only text
 * asking the agent to call `update_task` with exactly the given ids — the
 * view itself never calls a tool. A drop is offered only onto a different
 * lane, and onto a done-type lane only from another done-type lane (the
 * `update_task` rule for agents; in cross-project listings both types are
 * resolved against the dragged task's own project stages, like
 * `update_task` does). While one move request waits for the
 * host, further drags are ignored; on success the card stays in the target
 * lane marked "Move requested", on error or timeout it returns to its lane
 * and a danger line under the grid says the client refused the message.
 *
 * Apart from that message the view is deliberately inert: it only ever
 * sends `ui/initialize`, `ui/notifications/initialized`,
 * `ui/notifications/size-changed` and `ui/message`, so no script running in
 * it can call board tools through the host.
 */
import { createHash } from 'crypto';

/** Resource URI hosts fetch to render the lanes view. */
export const LANES_RESOURCE_URI = 'ui://carapa-board/lanes';

/** Mime type a host must declare in `capabilities.extensions` to render it. */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * `_meta` key under which a UI-mode `list_tasks` CallToolResult carries the
 * board's stage order (array of stage ids in board column order, as
 * `getGroupStages` returns them). Only MCP Apps UI sessions receive it; every
 * other client gets the unchanged text-only result.
 */
export const LANES_STAGE_ORDER_META_KEY = 'carapa-board/stageOrder';

/**
 * `_meta` key under which a UI-mode `list_tasks` CallToolResult carries the
 * stage list for the lanes view: `[{ id, title, type, color? }]` in the same
 * order as `carapa-board/stageOrder`. `type` is the stage type (`queue`,
 * `active`, `testing`, `review` or `done`) the view needs for the done-lane
 * drop rule. `color` is present only when the stage's configured color is a
 * `#rrggbb` string.
 */
export const LANES_STAGES_META_KEY = 'carapa-board/stages';

/**
 * `_meta` key under which a UI-mode cross-project `list_tasks` result maps
 * each task id to its project id (`{ [taskId]: projectId }`), so the view can
 * show the project next to the short task id.
 */
export const LANES_TASK_PROJECTS_META_KEY = 'carapa-board/taskProjects';

/**
 * `_meta` key under which a UI-mode cross-project `list_tasks` result carries
 * each project's own stage list
 * (`{ [projectId]: [{ id, title, type, color? }] }`). Stage ids can be
 * defined with different types per project, so the view resolves the
 * done-lane drop rule against the dragged task's own project, the same way
 * `update_task` does. Present only in multi-project listings; every other
 * client never sees the key.
 */
export const LANES_PROJECT_STAGES_META_KEY = 'carapa-board/projectStages';

/**
 * `_meta` key under which a UI-mode `list_tasks` CallToolResult carries the
 * ids of the archived tasks in the result (`string[]`). Present only when
 * `include_archived` was true and surfaced at least one archived task; the
 * lanes view drops those tasks before grouping and counting. Every other
 * client never sees the key.
 */
export const LANES_ARCHIVED_TASK_IDS_META_KEY = 'carapa-board/archivedTaskIds';

/**
 * `_meta` key under which a UI-mode `list_tasks` CallToolResult carries the
 * real per-stage task counts (`{ [stageId]: count }`), counted over the
 * non-archived tasks after the stage filter but before the limit, so lanes
 * cut by the limit still show their true size and hidden archived tasks are
 * never counted. Every other client never sees the key.
 */
export const LANES_STAGE_TOTALS_META_KEY = 'carapa-board/stageTotals';

/**
 * Maximum height in px of the lanes view's scroll container. The grid of
 * lanes scrolls inside it (`overflow-y: auto`); the page itself never
 * scrolls. The CSS below and the inline script share this one constant: the
 * script caps the height it reports through
 * `ui/notifications/size-changed` at it.
 */
export const LANES_VIEW_MAX_HEIGHT = 600;

/**
 * Second text content item `list_tasks` appends after the JSON in MCP Apps
 * UI sessions only, so the model does not redraw the widget as a table.
 */
export const LANES_VIEW_MODEL_HINT =
  'The user already sees these tasks as an interactive lane view above this message. Do not repeat them as a table or list; refer to them or answer follow-up questions instead. If the user drags a card in the view, you will receive a message asking you to call update_task; do it with exactly the given task_id and status, then confirm briefly in one line.';

/**
 * The single inline script. Kept in its own constant so the CSP hash in
 * LANES_VIEW_HTML is computed over exactly the bytes the browser executes.
 */
const LANES_VIEW_SCRIPT = `(function () {
  'use strict';
  var PROTOCOL_VERSION = '2026-01-26';
  // Must stay in sync with the LANES_*_META_KEY / LANES_VIEW_MAX_HEIGHT
  // constants in lanes-view.ts.
  var STAGE_ORDER_KEY = ${JSON.stringify(LANES_STAGE_ORDER_META_KEY)};
  var STAGES_KEY = ${JSON.stringify(LANES_STAGES_META_KEY)};
  var TASK_PROJECTS_KEY = ${JSON.stringify(LANES_TASK_PROJECTS_META_KEY)};
  var PROJECT_STAGES_KEY = ${JSON.stringify(LANES_PROJECT_STAGES_META_KEY)};
  var ARCHIVED_IDS_KEY = ${JSON.stringify(LANES_ARCHIVED_TASK_IDS_META_KEY)};
  var STAGE_TOTALS_KEY = ${JSON.stringify(LANES_STAGE_TOTALS_META_KEY)};
  var MAX_HEIGHT = ${LANES_VIEW_MAX_HEIGHT};
  var MAX_CARDS_PER_LANE = 8;
  var COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
  // A task id is always "task-<timestamp>-<random>"; a base stage id
  // matches the board's BASE_STAGE_ID_PATTERN. Both are re-checked on drop
  // so no free text ever reaches the host as a user message.
  var TASK_ID_PATTERN = /^task-\\d+-[a-z0-9]+$/;
  var STAGE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
  // Test hooks: a host never sets these, so they default to the spec values.
  var MOVE_TIMEOUT_MS =
    typeof window.LANES_MOVE_TIMEOUT_MS === 'number'
      ? window.LANES_MOVE_TIMEOUT_MS
      : 10000;
  var MOVE_ERROR_MS =
    typeof window.LANES_ERROR_LINE_MS === 'number'
      ? window.LANES_ERROR_LINE_MS
      : 6000;
  var parent = window.parent;
  function send(message) {
    parent.postMessage(message, '*');
  }
  var nextId = 1;
  var initId = nextId++;
  send({
    jsonrpc: '2.0',
    id: initId,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'carapa-board-lanes', version: '1.0.0' },
      appCapabilities: { availableDisplayModes: ['inline'] },
      protocolVersion: PROTOCOL_VERSION
    }
  });

  var container = document.getElementById('lanes');
  // The scroll container currently inside #lanes (null while the empty
  // message is shown), skipped when summing the height outside it.
  var scrollEl = null;
  var EMPTY_MESSAGE = 'No task data to display.';
  // Drag-and-drop / move-request state, rebuilt on every render.
  var lanesById = new Map(); // laneId -> { el, total, shownTasks }
  var cardByEl = new Map(); // card element -> its card object ({ task, title, count, tasks })
  var currentTaskProjects = null; // taskProjects map of the current render
  var resultTaskIds = new Set(); // ids in the current tool result
  var stageIds = new Set(); // ids of the _meta stage list
  var stageTypeById = new Map(); // stageId -> type ('done' matters)
  var projectStageTypes = new Map(); // projectId -> Map(stageId -> type)
  var drag = null; // { taskId, fromLaneId, cardEl, projectId }
  var pendingMove = null; // { taskId, fromLaneId, toLaneId, requestId, timer, cardEl, undo }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === 'string') node.textContent = text;
    return node;
  }

  function showMessage() {
    container.textContent = '';
    scrollEl = null;
    container.appendChild(el('p', 'notice', EMPTY_MESSAGE));
  }

  // Apply the theme variables the host negotiated in the initialize response.
  function applyHostVariables(hostContext) {
    var variables =
      hostContext && hostContext.styles && hostContext.styles.variables;
    if (variables && typeof variables === 'object') {
      var rootStyle = document.documentElement.style;
      for (var name in variables) {
        if (
          Object.prototype.hasOwnProperty.call(variables, name) &&
          name.indexOf('--') === 0 &&
          typeof variables[name] === 'string'
        ) {
          rootStyle.setProperty(name, variables[name]);
        }
      }
    }
    // The light-dark() fallbacks key off color-scheme; pin it to the theme
    // the host reported so both stops resolve predictably.
    var theme = hostContext && hostContext.theme;
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.style.setProperty('color-scheme', theme);
    }
  }

  // Stage ids in board column order, taken from the tool result's _meta (UI
  // sessions only). Null when absent or malformed: the view then falls back to
  // first-appearance order.
  function stageOrderOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[STAGE_ORDER_KEY];
    if (!Array.isArray(raw)) return null;
    var stages = [];
    for (var i = 0; i < raw.length; i++) {
      if (typeof raw[i] === 'string' && raw[i] && stages.indexOf(raw[i]) === -1) {
        stages.push(raw[i]);
      }
    }
    return stages;
  }

  // Stage list for the lanes: [{ id, title, type, color? }] in board order.
  // Type and color are kept only when they are strings; the color only when
  // it is a #rrggbb string and applied via setProperty.
  function stagesOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[STAGES_KEY];
    if (!Array.isArray(raw)) return null;
    var stages = [];
    var seen = new Set();
    for (var i = 0; i < raw.length; i++) {
      var entry = raw[i];
      if (!entry || typeof entry !== 'object') continue;
      var id = typeof entry.id === 'string' ? entry.id : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      stages.push({
        id: id,
        title: typeof entry.title === 'string' && entry.title ? entry.title : id,
        type: typeof entry.type === 'string' ? entry.type : null,
        color:
          typeof entry.color === 'string' && COLOR_PATTERN.test(entry.color)
            ? entry.color
            : null
      });
    }
    return stages;
  }

  // taskId -> projectId map for cross-project listings (UI sessions only).
  function taskProjectsOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[TASK_PROJECTS_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var map = new Map();
    for (var key in raw) {
      if (
        Object.prototype.hasOwnProperty.call(raw, key) &&
        typeof raw[key] === 'string'
      ) {
        map.set(key, raw[key]);
      }
    }
    return map;
  }

  // Per-project stage types for cross-project listings (UI sessions only):
  // projectId -> (stageId -> type). The done-lane drop rule must be resolved
  // against the dragged task's own project, like update_task does, because
  // stage ids may be defined with different types per project.
  function projectStagesOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[PROJECT_STAGES_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var result = new Map();
    for (var projectId in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, projectId)) continue;
      var list = raw[projectId];
      if (!Array.isArray(list)) continue;
      var types = new Map();
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        if (!entry || typeof entry !== 'object') continue;
        if (
          typeof entry.id === 'string' &&
          entry.id &&
          typeof entry.type === 'string'
        ) {
          types.set(entry.id, entry.type);
        }
      }
      result.set(projectId, types);
    }
    return result;
  }

  // Ids of the archived tasks in the result (UI sessions only, present only
  // when include_archived surfaced any). The view never shows those tasks.
  function archivedTaskIdsOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[ARCHIVED_IDS_KEY];
    if (!Array.isArray(raw)) return null;
    var ids = new Set();
    for (var i = 0; i < raw.length; i++) {
      if (typeof raw[i] === 'string' && raw[i]) ids.add(raw[i]);
    }
    return ids;
  }

  // Real per-stage totals from the result's _meta (UI sessions only): counts
  // taken by the server over the visible (non-archived) tasks after the
  // stage filter but before the limit, so lanes cut by the limit still know
  // their true size. Entries are kept only when they are non-negative
  // finite numbers.
  function stageTotalsOf(callToolResult) {
    var meta = callToolResult && callToolResult._meta;
    var raw = meta && meta[STAGE_TOTALS_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var totals = new Map();
    for (var key in raw) {
      if (
        Object.prototype.hasOwnProperty.call(raw, key) &&
        typeof raw[key] === 'number' &&
        isFinite(raw[key]) &&
        raw[key] >= 0
      ) {
        totals.set(key, Math.floor(raw[key]));
      }
    }
    return totals;
  }

  // Short task id: the last '-' segment of the full id (e.g. "z9rmyf").
  function shortId(id) {
    var text = id == null ? '' : String(id);
    var parts = text.split('-');
    return parts[parts.length - 1] || text;
  }

  function phaseClass(phase) {
    if (phase === 'running') return 'phase-running';
    if (phase === 'stalled') return 'phase-stalled';
    return 'phase-neutral';
  }

  function renderCard(card, taskProjects) {
    var task = card.task;
    var item = el('li', 'task');
    cardByEl.set(item, card);
    // Draggable: a drop on another lane asks the agent to move this task.
    item.draggable = true;
    item.dataset.taskId = task.id == null ? '' : String(task.id);
    var top = el('div', 'task-top');
    // The full title wraps; the same text is on hover as well.
    var titleNode = el('span', 'task-title', card.title);
    titleNode.setAttribute('title', card.title);
    top.appendChild(titleNode);
    var phase = task.phase == null ? '' : String(task.phase);
    // No badge for idle tasks; only non-idle phases get one.
    if (phase && phase !== 'idle') {
      top.appendChild(el('span', 'phase-badge ' + phaseClass(phase), phase));
    }
    item.appendChild(top);
    var meta = el('div', 'task-meta');
    meta.appendChild(el('span', 'task-id', shortId(task.id)));
    if (taskProjects) {
      var projectId = taskProjects.get(String(task.id));
      if (projectId) meta.appendChild(el('span', 'task-project', ' · ' + projectId));
    }
    if (card.count > 1) {
      // A collapsed card moves only the one task id it displays, so the
      // badge says so in its tooltip.
      var badge = el('span', 'dup-count', '×' + card.count);
      badge.setAttribute(
        'title',
        'This card groups ' +
          card.count +
          ' tasks with the same title; dragging moves only task ' +
          item.dataset.taskId +
          '.'
      );
      meta.appendChild(badge);
    }
    item.appendChild(meta);
    return item;
  }

  // The line shown in a lane with no loaded tasks: the real total when the
  // server reported one (the lane was cut by the result limit), else the
  // plain "No tasks".
  function emptyLine(lane) {
    if (lane.total > 0) {
      return el(
        'p',
        'lane-empty lane-not-loaded',
        lane.total + (lane.total === 1 ? ' task not loaded' : ' tasks not loaded')
      );
    }
    return el('p', 'lane-empty', 'No tasks');
  }

  function renderTasks(tasks, stages, stageOrder, taskProjects, archivedIds, stageTotals, projectStages) {
    container.textContent = '';
    scrollEl = null;
    // A re-render discards any in-flight drag and move request.
    drag = null;
    if (pendingMove) {
      clearTimeout(pendingMove.timer);
      pendingMove = null;
    }
    lanesById = new Map();
    cardByEl = new Map();
    currentTaskProjects = taskProjects;
    projectStageTypes = projectStages || new Map();
    resultTaskIds = new Set();
    for (var r = 0; r < tasks.length; r++) {
      if (tasks[r] && tasks[r].id != null) resultTaskIds.add(String(tasks[r].id));
    }
    stageIds = new Set();
    stageTypeById = new Map();
    var stageSource =
      stages ||
      (stageOrder
        ? stageOrder.map(function (id) {
            return { id: id, title: id, type: null, color: null };
          })
        : null);
    if (stageSource) {
      for (var st = 0; st < stageSource.length; st++) {
        stageIds.add(stageSource[st].id);
        if (stageSource[st].type) {
          stageTypeById.set(stageSource[st].id, stageSource[st].type);
        }
      }
    }
    // Map, not a plain object: stage ids are user-configurable and may
    // collide with Object.prototype members (e.g. a stage named
    // "constructor").
    var byStatus = new Map();
    var order = [];
    var total = 0;
    // Archived tasks are dropped before grouping and counting, so lane
    // counts and "+N more" only ever count visible tasks. The server-side
    // stage totals count visible tasks only as well, so they are used as is.
    var hidden = 0;
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      if (!task || typeof task !== 'object') continue;
      if (archivedIds && task.id != null && archivedIds.has(String(task.id))) {
        hidden++;
        continue;
      }
      total++;
      var status =
        typeof task.status === 'string' && task.status ? task.status : 'unknown';
      if (!byStatus.has(status)) {
        byStatus.set(status, []);
        order.push(status);
      }
      byStatus.get(status).push(task);
    }
    // Lanes: every stage of the meta stage list first (empty ones included),
    // then statuses without a matching stage, titled with their id, in
    // first-appearance order.
    var lanes = [];
    var laneById = new Map();
    if (stageSource) {
      for (var s = 0; s < stageSource.length; s++) {
        var stage = stageSource[s];
        if (laneById.has(stage.id)) continue;
        var lane = {
          id: stage.id,
          title: stage.title,
          color: stage.color,
          items: byStatus.get(stage.id) || [],
          el: null,
          total: 0,
          shownTasks: 0
        };
        laneById.set(stage.id, lane);
        lanes.push(lane);
      }
    }
    for (var g = 0; g < order.length; g++) {
      var status = order[g];
      if (laneById.has(status)) continue;
      var extra = {
        id: status,
        title: status,
        color: null,
        items: byStatus.get(status),
        el: null,
        total: 0,
        shownTasks: 0
      };
      laneById.set(status, extra);
      lanes.push(extra);
    }
    // Lanes for stages with a server-reported total but no stage entry and no
    // loaded task (a whole project cut by the result limit): they still show
    // "N tasks not loaded" instead of disappearing.
    if (stageTotals) {
      stageTotals.forEach(function (count, id) {
        if (count > 0 && !laneById.has(id)) {
          var lane = {
            id: id,
            title: id,
            color: null,
            items: [],
            el: null,
            total: 0,
            shownTasks: 0
          };
          laneById.set(id, lane);
          lanes.push(lane);
        }
      });
    }
    if (lanes.length === 0) {
      showMessage();
      return;
    }
    // Visually hidden summary for screen readers.
    container.appendChild(
      el(
        'h2',
        'sr-only',
        total +
          (total === 1 ? ' task' : ' tasks') +
          ' in ' +
          lanes.length +
          (lanes.length === 1 ? ' stage' : ' stages')
      )
    );
    var board = el('div', 'board');
    for (var l = 0; l < lanes.length; l++) {
      var lane = lanes[l];
      // Real total from the server when present (visible tasks only), else
      // the loaded count.
      lane.total =
        stageTotals && stageTotals.has(lane.id)
          ? stageTotals.get(lane.id)
          : lane.items.length;
      var section = el('section', 'lane');
      section.dataset.laneId = lane.id;
      lane.el = section;
      var header = el('header', 'lane-header');
      var dot = el('span', 'lane-dot');
      if (lane.color) dot.style.setProperty('background-color', lane.color);
      header.appendChild(dot);
      header.appendChild(el('h3', 'lane-title', lane.title));
      header.appendChild(el('span', 'lane-count', String(lane.total)));
      section.appendChild(header);
      if (lane.items.length === 0) {
        section.appendChild(emptyLine(lane));
      } else {
        // Cards with an identical title collapse into one card showing the
        // first task's id plus a ×N badge.
        var cards = [];
        var byTitle = new Map();
        for (var j = 0; j < lane.items.length; j++) {
          var item = lane.items[j];
          var title = item.title == null ? '' : String(item.title);
          var existing = byTitle.get(title);
          if (existing) {
            existing.count++;
            existing.tasks.push(item);
          } else {
            var card = { task: item, title: title, count: 1, tasks: [item] };
            byTitle.set(title, card);
            cards.push(card);
          }
        }
        var list = el('ul', 'lane-list');
        var shown = cards.slice(0, MAX_CARDS_PER_LANE);
        for (var c = 0; c < shown.length; c++) {
          list.appendChild(renderCard(shown[c], taskProjects));
          lane.shownTasks += shown[c].count;
        }
        // "+N more" uses the real total minus what is shown, so lanes cut
        // by the result limit say so.
        var more = lane.total - lane.shownTasks;
        if (more > 0) {
          list.appendChild(el('li', 'lane-more', '+' + more + ' more'));
        }
        section.appendChild(list);
      }
      lanesById.set(lane.id, lane);
      board.appendChild(section);
    }
    // The grid scrolls inside a container capped at MAX_HEIGHT; the page
    // itself never scrolls.
    var scroll = el('div', 'lanes-scroll');
    scroll.appendChild(board);
    container.appendChild(scroll);
    scrollEl = scroll;
    if (hidden > 0) {
      // One line under the grid, outside the scroll area, in secondary text.
      container.appendChild(
        el(
          'p',
          'archived-note',
          hidden +
            (hidden === 1 ? ' archived task hidden' : ' archived tasks hidden')
        )
      );
    }
  }

  function renderToolResult(callToolResult) {
    if (!callToolResult || callToolResult.isError) {
      showMessage();
      return;
    }
    try {
      var content = callToolResult.content;
      if (!Array.isArray(content) || content.length === 0) {
        showMessage();
        return;
      }
      var first = content[0];
      if (!first || first.type !== 'text' || typeof first.text !== 'string') {
        showMessage();
        return;
      }
      var tasks = JSON.parse(first.text);
      if (!Array.isArray(tasks)) {
        showMessage();
        return;
      }
      // Later text items (the model hint) are for the model, not the view.
      renderTasks(
        tasks,
        stagesOf(callToolResult),
        stageOrderOf(callToolResult),
        taskProjectsOf(callToolResult),
        archivedTaskIdsOf(callToolResult),
        stageTotalsOf(callToolResult),
        projectStagesOf(callToolResult)
      );
    } catch (error) {
      showMessage();
    }
  }

  // --- Drag and drop -------------------------------------------------------
  // HTML5 drag and drop on the cards. A drop never mutates board data: it
  // sends one "ui/message" asking the agent to call "update_task" with the
  // ids only (titles are agent- and user-written free text and must not
  // arrive as if the user typed them).

  function closestClass(node, className) {
    while (node && node !== container) {
      if (node.classList && node.classList.contains(className)) return node;
      node = node.parentNode;
    }
    return null;
  }

  function clearDropHighlights() {
    var marked = container.querySelectorAll('.drop-allowed, .drop-disallowed');
    for (var i = 0; i < marked.length; i++) {
      marked[i].classList.remove('drop-allowed');
      marked[i].classList.remove('drop-disallowed');
    }
  }

  // Stage type for a dragged task: resolved in the task's own project first
  // (stage ids may be defined with different types per project), falling back
  // to the merged stage list.
  function stageTypeOf(projectId, stageId) {
    if (projectId) {
      var types = projectStageTypes.get(projectId);
      if (types && types.has(stageId)) return types.get(stageId);
    }
    return stageTypeById.get(stageId);
  }

  // A drop is allowed only onto a different lane, and onto a done-type lane
  // only from another done-type lane — the same rule "update_task" applies
  // to agents, resolved against the dragged task's own project stages.
  function isDropAllowed(fromLaneId, toLaneId, projectId) {
    if (!toLaneId || toLaneId === fromLaneId) return false;
    if (stageTypeOf(projectId, toLaneId) === 'done' && stageTypeOf(projectId, fromLaneId) !== 'done') {
      return false;
    }
    return true;
  }

  function moveMessageText(taskId, stageId) {
    return (
      'Move task ' +
      taskId +
      ' to the ' +
      stageId +
      ' stage: call update_task with task_id "' +
      taskId +
      '" and status "' +
      stageId +
      '".'
    );
  }

  function setLaneCount(lane) {
    var node = lane.el.querySelector('.lane-count');
    if (node) node.textContent = String(lane.total);
  }

  function refreshMoreLine(lane) {
    var list = lane.el.querySelector('.lane-list');
    if (!list) return;
    var more = lane.total - lane.shownTasks;
    var line = lane.el.querySelector('.lane-more');
    if (more > 0) {
      if (!line) {
        line = el('li', 'lane-more', '');
        list.appendChild(line);
      }
      line.textContent = '+' + more + ' more';
    } else if (line && line.parentNode) {
      line.parentNode.removeChild(line);
    }
  }

  function refreshLaneEmpty(lane) {
    var list = lane.el.querySelector('.lane-list');
    if (!list || list.querySelector('.task')) return;
    // The lane ran out of shown cards: replace the list with the empty line.
    if (list.parentNode) list.parentNode.replaceChild(emptyLine(lane), list);
    lane.shownTasks = 0;
  }

  function ensureLaneList(lane) {
    var list = lane.el.querySelector('.lane-list');
    if (list) return list;
    var empty = lane.el.querySelector('.lane-empty');
    if (empty && empty.parentNode) empty.parentNode.removeChild(empty);
    list = el('ul', 'lane-list');
    lane.el.appendChild(list);
    return list;
  }

  // Move a card between lanes and adjust the header counts. Only the one
  // task the card displays moves: a collapsed ×N card is split, leaving a
  // ×(N-1) card in the source lane and a single card in the target lane.
  // Returns the element now in the target lane plus what revertMove needs to
  // undo the move locally (the original card element, the ×(N-1) replacement
  // left in the source lane when the group was split, and the original
  // position anchor).
  function moveCardToLane(cardEl, fromLaneId, toLaneId) {
    var fromLane = lanesById.get(fromLaneId);
    var toLane = lanesById.get(toLaneId);
    if (!fromLane || !toLane || fromLane === toLane || !cardEl) return null;
    var movedEl = cardEl;
    var card = cardByEl.get(cardEl);
    var sourceEl = null; // ×(N-1) replacement in the source lane, when split
    var anchor = cardEl.nextSibling;
    if (card && card.count > 1 && card.tasks.length > 1) {
      // Split the group: the displayed (first) task moves alone, the rest
      // stay in the source lane as a smaller collapsed card.
      var remaining = card.tasks.slice(1);
      var sourceCard = {
        task: remaining[0],
        title: card.title,
        count: remaining.length,
        tasks: remaining
      };
      sourceEl = renderCard(sourceCard, currentTaskProjects);
      if (cardEl.parentNode) cardEl.parentNode.replaceChild(sourceEl, cardEl);
      var targetCard = {
        task: card.task,
        title: card.title,
        count: 1,
        tasks: [card.task]
      };
      movedEl = renderCard(targetCard, currentTaskProjects);
    } else if (cardEl.parentNode) {
      cardEl.parentNode.removeChild(cardEl);
    }
    fromLane.total -= 1;
    toLane.total += 1;
    fromLane.shownTasks = Math.max(0, fromLane.shownTasks - 1);
    toLane.shownTasks += 1;
    setLaneCount(fromLane);
    setLaneCount(toLane);
    var toList = ensureLaneList(toLane);
    var more = toLane.el.querySelector('.lane-more');
    if (more) toList.insertBefore(movedEl, more);
    else toList.appendChild(movedEl);
    refreshMoreLine(fromLane);
    refreshMoreLine(toLane);
    refreshLaneEmpty(fromLane);
    return {
      cardEl: movedEl,
      undo: { cardEl: cardEl, sourceEl: sourceEl, anchor: anchor }
    };
  }

  // Undo one move locally, without re-rendering: the moved card goes back to
  // its source lane (a split ×N group is re-joined) and both lanes' counts
  // and "+N more" lines are restored. Earlier accepted moves are untouched.
  function revertMove(p) {
    var fromLane = lanesById.get(p.fromLaneId);
    var toLane = lanesById.get(p.toLaneId);
    if (p.cardEl.parentNode) p.cardEl.parentNode.removeChild(p.cardEl);
    if (fromLane) {
      var undo = p.undo;
      var list = ensureLaneList(fromLane);
      if (undo.sourceEl && undo.sourceEl.parentNode) {
        // The split left a ×(N-1) card behind: put the original card back.
        undo.sourceEl.parentNode.replaceChild(undo.cardEl, undo.sourceEl);
      } else if (undo.anchor && undo.anchor.parentNode === list) {
        list.insertBefore(undo.cardEl, undo.anchor);
      } else {
        var more = fromLane.el.querySelector('.lane-more');
        if (more) list.insertBefore(undo.cardEl, more);
        else list.appendChild(undo.cardEl);
      }
      fromLane.total += 1;
      fromLane.shownTasks = Math.max(0, fromLane.shownTasks + 1);
      setLaneCount(fromLane);
      refreshMoreLine(fromLane);
    }
    if (toLane) {
      toLane.total = Math.max(0, toLane.total - 1);
      toLane.shownTasks = Math.max(0, toLane.shownTasks - 1);
      setLaneCount(toLane);
      refreshMoreLine(toLane);
      refreshLaneEmpty(toLane);
    }
  }

  function showMoveError() {
    var existing = container.querySelector('.move-error');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var line = el(
      'p',
      'move-error',
      "Your client didn't accept the move request."
    );
    container.appendChild(line);
    setTimeout(function () {
      if (line.parentNode) line.parentNode.removeChild(line);
      notifySize();
    }, MOVE_ERROR_MS);
  }

  function succeedMove() {
    var p = pendingMove;
    if (!p) return;
    clearTimeout(p.timer);
    pendingMove = null;
    p.cardEl.classList.add('move-requested');
    // A re-dragged accepted card must not stack notes.
    var note = p.cardEl.querySelector('.move-note');
    if (note && note.parentNode) note.parentNode.removeChild(note);
    p.cardEl.appendChild(el('div', 'move-note', 'Move requested'));
    notifySize();
  }

  function failMove() {
    var p = pendingMove;
    if (!p) return;
    clearTimeout(p.timer);
    pendingMove = null;
    // Undo only this move: the card returns to its source lane and the
    // counts are restored; earlier accepted moves stay where they are.
    revertMove(p);
    showMoveError();
    notifySize();
  }

  function requestMove(taskId, cardEl, fromLaneId, toLaneId) {
    var requestId = nextId++;
    var timer = setTimeout(function () {
      failMove();
    }, MOVE_TIMEOUT_MS);
    var move = moveCardToLane(cardEl, fromLaneId, toLaneId);
    if (!move) {
      clearTimeout(timer);
      return;
    }
    pendingMove = {
      taskId: taskId,
      fromLaneId: fromLaneId,
      toLaneId: toLaneId,
      requestId: requestId,
      timer: timer,
      cardEl: move.cardEl,
      undo: move.undo
    };
    send({
      jsonrpc: '2.0',
      id: requestId,
      method: 'ui/message',
      params: {
        role: 'user',
        content: { type: 'text', text: moveMessageText(taskId, toLaneId) }
      }
    });
    notifySize();
  }

  container.addEventListener('dragstart', function (event) {
    var card = closestClass(event.target, 'task');
    if (!card) return;
    // At most one move request pending at a time: further drags are ignored.
    if (pendingMove) {
      event.preventDefault();
      return;
    }
    var lane = closestClass(card, 'lane');
    var taskId = card.dataset ? card.dataset.taskId : null;
    if (!lane || !taskId) {
      event.preventDefault();
      return;
    }
    drag = {
      taskId: taskId,
      fromLaneId: lane.dataset.laneId,
      cardEl: card,
      projectId: currentTaskProjects ? currentTaskProjects.get(taskId) || null : null
    };
    if (event.dataTransfer) {
      try {
        event.dataTransfer.setData('text/plain', taskId);
        event.dataTransfer.effectAllowed = 'move';
      } catch (error) {
        /* a read-only dataTransfer must not cancel the drag */
      }
    }
  });

  container.addEventListener('dragover', function (event) {
    if (!drag) return;
    var lane = closestClass(event.target, 'lane');
    if (!lane) return;
    var toLaneId = lane.dataset.laneId;
    clearDropHighlights();
    if (isDropAllowed(drag.fromLaneId, toLaneId, drag.projectId)) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      lane.classList.add('drop-allowed');
    } else {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      lane.classList.add('drop-disallowed');
    }
  });

  container.addEventListener('drop', function (event) {
    if (!drag) return;
    var lane = closestClass(event.target, 'lane');
    clearDropHighlights();
    var taskId = drag.taskId;
    var fromLaneId = drag.fromLaneId;
    var cardEl = drag.cardEl;
    var projectId = drag.projectId;
    drag = null;
    if (!lane) return;
    var toLaneId = lane.dataset.laneId;
    if (!isDropAllowed(fromLaneId, toLaneId, projectId)) return;
    event.preventDefault();
    // Ids only, re-validated: anything that fails its pattern or is not in
    // the current result/stage list sends nothing.
    if (!TASK_ID_PATTERN.test(taskId) || !resultTaskIds.has(taskId)) return;
    if (!STAGE_ID_PATTERN.test(toLaneId) || !stageIds.has(toLaneId)) return;
    if (pendingMove) return;
    requestMove(taskId, cardEl, fromLaneId, toLaneId);
  });

  container.addEventListener('dragend', function () {
    drag = null;
    clearDropHighlights();
  });

  // Body margins are part of the height the host iframe needs.
  function bodyMarginHeight() {
    var total = 0;
    try {
      var view = window.getComputedStyle
        ? window.getComputedStyle(document.body)
        : null;
      if (view) {
        total += parseFloat(view.marginTop) || 0;
        total += parseFloat(view.marginBottom) || 0;
      }
    } catch (error) {
      /* margins stay 0 */
    }
    return total;
  }

  function notifySize() {
    // Content height, not the document: the view must also be able to
    // shrink when the host re-sends a smaller result. The scroll container
    // caps the grid at MAX_HEIGHT, so the reported height is the content
    // height capped at MAX_HEIGHT plus the height of the elements outside
    // the scroll container (e.g. the archived-tasks note).
    var rect = container.getBoundingClientRect
      ? container.getBoundingClientRect()
      : null;
    var contentHeight =
      rect && typeof rect.height === 'number' ? rect.height : 0;
    var outside = 0;
    var children = container.children || [];
    for (var i = 0; i < children.length; i++) {
      if (children[i] === scrollEl) continue;
      var childRect = children[i].getBoundingClientRect
        ? children[i].getBoundingClientRect()
        : null;
      if (childRect && typeof childRect.height === 'number') {
        outside += childRect.height;
      }
    }
    var height =
      Math.min(contentHeight, MAX_HEIGHT + outside) + bodyMarginHeight();
    send({
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: Math.ceil(height) }
    });
  }

  window.addEventListener('message', function (event) {
    var message = event && event.data;
    if (!message || typeof message !== 'object') return;
    // Response to the pending move request: success keeps the card in the
    // target lane marked "Move requested"; an error (e.g. the host denied
    // ui/message) or the timeout reverts it and shows the error line.
    if (pendingMove && message.id === pendingMove.requestId) {
      if (message.error) failMove();
      else succeedMove();
      notifySize();
      return;
    }
    if (message.id === initId && message.result) {
      // Successful initialization response: apply the host theme, then
      // announce readiness. The host sends tool notifications only after this.
      applyHostVariables(message.result.hostContext);
      send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
      return;
    }
    if (message.id === initId && message.error) {
      // Host rejected initialization; never announce initialized.
      return;
    }
    if (message.method === 'ui/notifications/tool-result') {
      // Per the MCP Apps spec, params IS the CallToolResult.
      renderToolResult(message.params);
    } else if (message.method === 'ui/notifications/tool-input') {
      showMessage();
    }
    notifySize();
  });

  // Re-report whenever the content wrapper changes size.
  if (window.ResizeObserver) {
    new window.ResizeObserver(function () {
      notifySize();
    }).observe(container);
  }

  notifySize();
})();
`;

/** sha256 of the inline script, base64 — pinned in the CSP meta below. */
const LANES_VIEW_SCRIPT_HASH = createHash('sha256')
  .update(LANES_VIEW_SCRIPT, 'utf8')
  .digest('base64');

export const LANES_VIEW_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${LANES_VIEW_SCRIPT_HASH}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<title>CarapaBoard lanes</title>
<style>
:root { color-scheme: light dark; }
/* Flat and seamless: no outer box, the host provides the background. The
   page itself never scrolls; only the lanes scroll container does. */
html, body { overflow: hidden; }
body { margin: 8px; font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif); font-size: 13px; line-height: 1.45; color: var(--color-text-primary, light-dark(#1b1b1b, #ececec)); background: transparent; }
#lanes { /* content wrapper: grows with its content up to the cap below */ }
/* The grid of lanes scrolls inside this container; it keeps the transparent
   background and reserves the scrollbar gutter so cards do not shift when
   the scrollbar appears. */
.lanes-scroll { max-height: ${LANES_VIEW_MAX_HEIGHT}px; overflow-y: auto; scrollbar-gutter: stable; background: transparent; }
.archived-note { margin: 6px 2px 0; font-size: 12px; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.board { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; }
.lane { padding: 10px; border: 0.5px solid var(--color-border-primary, light-dark(#e5e7eb, #374151)); border-radius: 12px; background: var(--color-background-secondary, light-dark(#f6f7f8, #1c1f24)); }
.lane-header { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; }
.lane-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.lane-title { margin: 0; font-size: 13px; font-weight: 500; color: var(--color-text-primary, light-dark(#1b1b1b, #ececec)); }
.lane-count { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.lane-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.lane-empty { margin: 0; font-size: 12px; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.lane-more { font-size: 12px; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
/* Drag and drop: while dragging over an allowed lane it gets a 1px info
   outline; a disallowed lane shows the not-allowed cursor and no highlight. */
.lane.drop-allowed { outline: 1px solid var(--color-border-info, light-dark(#3b82f6, #60a5fa)); }
.lane.drop-disallowed { cursor: not-allowed; }
.task { padding: 8px 10px; border-radius: 8px; background: var(--color-background-primary, light-dark(#ffffff, #111418)); }
/* A move request the host accepted: dashed border plus a secondary note. */
.task.move-requested { border: 1px dashed var(--color-border-primary, light-dark(#e5e7eb, #374151)); }
.move-note { margin-top: 4px; font-size: 12px; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
/* One line under the grid when the host refused the move request. */
.move-error { margin: 6px 2px 0; font-size: 13px; color: var(--color-text-danger, light-dark(#dc2626, #f87171)); }
.task-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
/* The full title wraps; no clamping. */
.task-title { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; font-size: 13px; font-weight: 400; color: var(--color-text-primary, light-dark(#1b1b1b, #ececec)); }
.task-meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; margin-top: 4px; font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.dup-count { padding: 0 5px; border-radius: 999px; background: light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.12)); color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.phase-badge { flex: none; padding: 1px 7px; border-radius: 999px; font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif); font-size: 11px; font-weight: 500; }
/* Badge text is the dark stop of its own color family in both themes, over a
   compatible light fill of the same family (never black or grey text). */
.phase-running { background: light-dark(#dbeafe, #93c5fd); color: light-dark(#1e40af, #1e3a8a); }
.phase-stalled { background: light-dark(#fee2e2, #fca5a5); color: light-dark(#b91c1c, #7f1d1d); }
.phase-neutral { background: light-dark(#e5e7eb, #374151); color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.notice { margin: 0; color: var(--color-text-secondary, light-dark(#6b7280, #9ca3af)); }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
</style>
</head>
<body>
<div id="lanes"></div>
<script>${LANES_VIEW_SCRIPT}</script>
</body>
</html>
`;
