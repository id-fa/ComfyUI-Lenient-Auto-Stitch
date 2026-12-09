// Load Video (trim & downscale): the editor behind the node's "Trim / downscale…" button.
//
// Ported from ComfyUI-MiniMaxH3-Easy's Media Loader video editor
// (minimax_h3_easy_f_trim.js), without the limit on the window's length. See
// video_trim.py for what the server does with the values.
//
// The window and the scale are ordinary widgets of the node (`start_time`,
// `end_time` in seconds, `max_side` in pixels); the editor only reads and writes
// them. The scale is applied by the server while it decodes, frame by frame.
// Nothing is re-encoded and the file is not touched.
//
// The editor previews the file in a <video> pointed at `/view`, so it needs no
// route of its own, and works in seconds because that element knows time and
// not frames. A container the browser cannot play still gets the two number
// fields.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_CLASS = "LenientAutoStitch_LoadVideo";
const MIN_TRIM_SECONDS = 0.1;
// Duplicated from video_trim.py (MIN_SCALE_SIDE / MAX_SCALE_SIDE), which is authoritative.
const MIN_SCALE_SIDE = 64;
const MAX_SCALE_SIDE = 8192;
// The longest side offered. A value typed into the widget that is not here is added to the list.
const SCALE_SIDES = [1920, 1280, 960, 768, 640, 512, 384];
const HANDLE_GRAB = 9; // px either side of a range handle that grabs it
const FRAME_STEP = 1 / 30; // the arrow keys; the real frame rate is not known here
const RULER_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

const TEXT = {
    title: "Trim / downscale video",
    button: "Trim / downscale…",
    noFile: "Select or upload a video file first",
    scale: "Downscale",
    scaleOff: "Original size",
    scaleSide: "long side",
    scaleHint: "Frames are scaled down as they are decoded; the file is not changed. A video whose long side is already within the limit is left as it is.",
    scaleNoop: "already within this size - not scaled",
    play: "Play the selection",
    pause: "Pause",
    mute: "Mute",
    unmute: "Unmute",
    start: "Start",
    end: "End",
    seconds: "s",
    setStart: "Set to playhead",
    setEnd: "Set to playhead",
    length: "Length",
    fitAll: "Show all",
    fitSelection: "Zoom to selection",
    zoomHint: "Wheel zooms the timeline, Shift+wheel pans it",
    keysHint: "Space plays · ←/→ step · I / O set start / end",
    reset: "Use the whole video",
    cancel: "Cancel",
    apply: "Apply",
    close: "Close",
    loading: "Loading the video…",
    noPreview: "The browser cannot play this file, so there is no preview. Enter the start and end in seconds.",
    moveSelection: "Drag to move the selection",
};

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const round3 = (value) => Math.round(value * 1000) / 1000;

function cleanScale(value) {
    const side = typeof value === "boolean" ? NaN : Number(value);
    if (!Number.isFinite(side) || side < 1) return null;
    return clamp(Math.round(side), MIN_SCALE_SIDE, MAX_SCALE_SIDE);
}

const widgetOf = (node, name) => node?.widgets?.find((w) => w.name === name);

/** The window the node's widgets hold, `{ start, end }` in seconds; `end` is null for "to the end of the file". */
function trimOf(node) {
    const start = Math.max(0, Number(widgetOf(node, "start_time")?.value) || 0);
    const end = Number(widgetOf(node, "end_time")?.value) || 0;
    return { start, end: end > start ? end : null };
}

function setWidget(node, name, value) {
    const widget = widgetOf(node, name);
    if (!widget || widget.value === value) return;
    widget.value = value;
    widget.callback?.(value);
}

/** Write the editor's result into the widgets. `trim` null = the whole file; an `end` of null = to the end of the file. */
function setEdit(node, trim, scale) {
    setWidget(node, "start_time", trim ? round3(trim.start) : 0);
    setWidget(node, "end_time", trim && trim.end != null ? round3(trim.end) : 0);
    setWidget(node, "max_side", cleanScale(scale) || 0);
    node.graph?.setDirtyCanvas(true, true);
    try { app.extensionManager?.workflow?.activeWorkflow?.changeTracker?.checkState?.(); } catch { /* older frontends */ }
}

/** `/view` URL of an input-directory file as the `file` widget names it (`sub/clip.mp4`, `clip.mp4 [input]`). */
function fileUrl(name) {
    let type = "input";
    let path = String(name || "");
    const annotated = /^(.*) \[(input|output|temp)\]$/.exec(path);
    if (annotated) [, path, type] = annotated;
    path = path.replace(/\\/g, "/");
    const slash = path.lastIndexOf("/");
    const subfolder = slash >= 0 ? path.slice(0, slash) : "";
    const base = slash >= 0 ? path.slice(slash + 1) : path;
    return api.apiURL(`/view?filename=${encodeURIComponent(base)}&type=${type}&subfolder=${encodeURIComponent(subfolder)}`);
}

// Mirrors `scaled_size` in video_trim.py, for the size the editor announces.
function scaledSize(width, height, maxSide) {
    const longest = Math.max(width, height);
    if (!maxSide || longest <= maxSide) return [width, height];
    const ratio = maxSide / longest;
    const even = (side) => Math.max(2, Math.round((side * ratio) / 2) * 2);
    return [even(width), even(height)];
}

function clock(seconds) {
    if (!Number.isFinite(seconds)) return "0:00.00";
    const value = Math.max(0, seconds);
    const minutes = Math.floor(value / 60);
    return `${minutes}:${(value - minutes * 60).toFixed(2).padStart(5, "0")}`;
}

// --------------------------------------------------------------------------- //
// Styles
// --------------------------------------------------------------------------- //

function ensureStyles() {
    if (document.getElementById("ls-trim-style")) return;
    const style = document.createElement("style");
    style.id = "ls-trim-style";
    style.textContent = `
      .ls-trim-overlay { position:fixed; inset:0; z-index:10060; display:flex; align-items:center; justify-content:center; padding:16px; box-sizing:border-box; background:rgba(0,0,0,.62); }
      .ls-trim-dialog {
        display:flex; flex-direction:column; gap:8px; width:min(900px, 100%); max-height:100%; box-sizing:border-box; padding:12px 14px 14px;
        border:1px solid rgba(255,255,255,.14); border-radius:10px; background:#1b1e25; color:#e6e8ee; outline:none;
        box-shadow:0 18px 60px rgba(0,0,0,.6); font:12px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; user-select:none;
      }
      .ls-trim-head { display:flex; align-items:baseline; gap:8px; min-width:0; }
      .ls-trim-title { flex:0 0 auto; font-size:13px; font-weight:600; }
      .ls-trim-file { flex:1 1 auto; min-width:0; overflow:hidden; color:#a8adb8; text-overflow:ellipsis; white-space:nowrap; }
      .ls-trim-dialog button {
        height:24px; padding:0 9px; border:1px solid rgba(255,255,255,.16); border-radius:5px; background:#262a33; color:inherit;
        font:inherit; cursor:pointer; white-space:nowrap;
      }
      .ls-trim-dialog button:hover { background:#30353f; }
      .ls-trim-dialog button:disabled { opacity:.4; cursor:default; }
      .ls-trim-dialog button.is-primary { border-color:#3f9f8e; background:#236a5e; color:#fff; }
      .ls-trim-dialog button.is-primary:hover { background:#2a7d6f; }
      .ls-trim-dialog button.is-icon { width:28px; padding:0; }
      .ls-trim-close { align-self:center; }
      .ls-trim-stage { position:relative; flex:1 1 auto; min-height:120px; height:52vh; display:flex; align-items:center; justify-content:center; overflow:hidden; border-radius:6px; background:#000; }
      .ls-trim-stage video { width:100%; height:100%; display:block; object-fit:contain; }
      .ls-trim-message { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding:16px; color:#a8adb8; text-align:center; pointer-events:none; }
      .ls-trim-message:empty { display:none; }
      .ls-trim-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-height:24px; }
      .ls-trim-row .is-grow { flex:1 1 auto; min-width:0; }
      .ls-trim-time { font-variant-numeric:tabular-nums; }
      .ls-trim-muted { color:#a8adb8; }
      .ls-trim-over { color:#ffb86b; }
      .ls-trim-dialog input[type=number] {
        width:78px; height:24px; box-sizing:border-box; padding:0 5px; border:1px solid rgba(255,255,255,.16); border-radius:5px;
        background:#14161b; color:inherit; font:inherit; text-align:right; font-variant-numeric:tabular-nums; user-select:text;
      }
      .ls-trim-dialog select {
        height:24px; box-sizing:border-box; padding:0 4px; border:1px solid rgba(255,255,255,.16); border-radius:5px;
        background:#14161b; color:inherit; font:inherit; font-variant-numeric:tabular-nums;
      }
      .ls-trim-timeline { display:flex; flex-direction:column; gap:3px; touch-action:none; }
      .ls-trim-timeline.is-disabled { opacity:.35; pointer-events:none; }
      .ls-trim-ruler { position:relative; height:13px; overflow:hidden; color:#8b909b; font-size:10px; font-variant-numeric:tabular-nums; }
      .ls-trim-ruler span { position:absolute; top:0; padding-left:3px; border-left:1px solid #4a4f5a; white-space:nowrap; }
      .ls-trim-move { position:relative; height:9px; overflow:hidden; border-radius:3px; background:#14161b; }
      .ls-trim-move-bar { position:absolute; top:0; bottom:0; min-width:6px; border-radius:3px; background:#3f9f8e; cursor:grab; }
      .ls-trim-move-bar:active { cursor:grabbing; }
      .ls-trim-track { position:relative; height:38px; overflow:hidden; border-radius:4px; background:#0d0f13; box-shadow:inset 0 1px 3px rgba(0,0,0,.6); cursor:pointer; }
      .ls-trim-fill { position:absolute; top:0; bottom:0; background:rgba(127,231,211,.22); pointer-events:none; }
      .ls-trim-handle { position:absolute; top:0; bottom:0; width:6px; margin-left:-3px; background:#7fe7d3; box-shadow:0 0 3px #000; pointer-events:none; }
      .ls-trim-handle::after { content:""; position:absolute; top:50%; left:2px; width:2px; height:12px; margin-top:-6px; border-radius:1px; background:rgba(0,0,0,.5); }
      .ls-trim-playhead { position:absolute; top:0; bottom:0; width:2px; margin-left:-1px; background:#ff5c5c; pointer-events:none; }
      .ls-trim-playhead::before { content:""; position:absolute; top:0; left:-4px; border:5px solid transparent; border-top-color:#ff5c5c; }
      .ls-trim-map { position:relative; height:7px; overflow:hidden; border-radius:3px; background:#14161b; cursor:pointer; }
      .ls-trim-map-selection { position:absolute; top:0; bottom:0; min-width:2px; background:#3f9f8e; pointer-events:none; }
      .ls-trim-map-view { position:absolute; top:0; bottom:0; box-sizing:border-box; border:1px solid rgba(255,255,255,.55); border-radius:3px; pointer-events:none; }
    `;
    document.head.append(style);
}

// --------------------------------------------------------------------------- //
// The editor
// --------------------------------------------------------------------------- //

let openEditor = null;

function make(tag, className = "", text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function makeButton(label, className = "") {
    const button = make("button", className, label);
    button.type = "button";
    return button;
}

function openTrimEditor(node) {
    openEditor?.close();
    const filename = String(widgetOf(node, "file")?.value || "");
    if (!filename) {
        app.extensionManager?.toast?.add?.({ severity: "warn", summary: TEXT.title, detail: TEXT.noFile, life: 4000 });
        return;
    }
    ensureStyles();
    const saved = trimOf(node);
    const savedScale = cleanScale(widgetOf(node, "max_side")?.value);
    const s = {
        duration: NaN, // unknown until the metadata arrives, and for good when the file cannot be played
        start: saved.start,
        end: saved.end ?? Infinity, // to the end of the file, once its length is known
        viewStart: 0,
        viewEnd: 1,
        drag: null,
        raf: 0,
        pendingSeek: null,
        closed: false,
    };
    const known = () => Number.isFinite(s.duration) && s.duration > 0;
    const total = () => (known() ? s.duration : Infinity);

    // ---- elements -----------------------------------------------------------
    const overlay = make("div", "ls-trim-overlay");
    const dialog = make("div", "ls-trim-dialog");
    dialog.tabIndex = -1;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", TEXT.title);

    const head = make("div", "ls-trim-head");
    const file = make("span", "ls-trim-file", filename);
    file.title = filename;
    const closeButton = makeButton("×", "is-icon ls-trim-close");
    closeButton.title = TEXT.close;
    closeButton.setAttribute("aria-label", TEXT.close);
    head.append(make("span", "ls-trim-title", TEXT.title), file, closeButton);

    const stage = make("div", "ls-trim-stage");
    const video = make("video");
    video.playsInline = true;
    video.preload = "auto";
    video.muted = true;
    const message = make("div", "ls-trim-message", TEXT.loading);
    stage.append(video, message);

    const transport = make("div", "ls-trim-row");
    const playButton = makeButton("▶", "is-icon");
    const muteButton = makeButton("🔇", "is-icon");
    const timeLabel = make("span", "ls-trim-time");
    const keysHint = make("span", "ls-trim-muted is-grow", TEXT.keysHint);
    keysHint.style.textAlign = "right";
    transport.append(playButton, muteButton, timeLabel, keysHint);

    const timeline = make("div", "ls-trim-timeline is-disabled");
    const ruler = make("div", "ls-trim-ruler");
    const move = make("div", "ls-trim-move");
    const moveBar = make("div", "ls-trim-move-bar");
    moveBar.title = TEXT.moveSelection;
    move.append(moveBar);
    const track = make("div", "ls-trim-track");
    const fill = make("div", "ls-trim-fill");
    const startHandle = make("div", "ls-trim-handle");
    const endHandle = make("div", "ls-trim-handle");
    const playhead = make("div", "ls-trim-playhead");
    track.append(fill, startHandle, endHandle, playhead);
    const map = make("div", "ls-trim-map");
    const mapSelection = make("div", "ls-trim-map-selection");
    const mapView = make("div", "ls-trim-map-view");
    map.append(mapSelection, mapView);
    timeline.append(ruler, move, track, map);

    const numberInput = () => {
        const input = make("input");
        input.type = "number";
        input.min = "0";
        input.step = "0.01";
        return input;
    };
    const range = make("div", "ls-trim-row");
    const startInput = numberInput();
    const endInput = numberInput();
    const startAtPlayhead = makeButton(TEXT.setStart);
    const endAtPlayhead = makeButton(TEXT.setEnd);
    const lengthLabel = make("span", "ls-trim-time");
    range.append(
        make("span", "", `${TEXT.start} (${TEXT.seconds})`), startInput, startAtPlayhead,
        make("span", "", `${TEXT.end} (${TEXT.seconds})`), endInput, endAtPlayhead,
        make("span", "is-grow"), lengthLabel,
    );

    const scaleRow = make("div", "ls-trim-row");
    const scaleSelect = make("select");
    scaleSelect.title = TEXT.scaleHint;
    const scaleSides = [...new Set([...SCALE_SIDES, ...(savedScale ? [savedScale] : [])])].sort((a, b) => b - a);
    for (const side of [0, ...scaleSides]) {
        const option = make("option", "", side ? `${TEXT.scaleSide} ≤ ${side}px` : TEXT.scaleOff);
        option.value = String(side);
        scaleSelect.append(option);
    }
    scaleSelect.value = String(savedScale || 0);
    const scaleInfo = make("span", "ls-trim-time ls-trim-muted is-grow");
    scaleInfo.title = TEXT.scaleHint;
    scaleRow.append(make("span", "", TEXT.scale), scaleSelect, scaleInfo);
    const selectedScale = () => cleanScale(scaleSelect.value);
    // The picture's size is known only where the browser can play the file.
    const refreshScale = () => {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) {
            scaleInfo.textContent = "";
            return;
        }
        const side = selectedScale();
        const [toWidth, toHeight] = scaledSize(width, height, side);
        if (!side) scaleInfo.textContent = `${width}×${height}`;
        else if (toWidth === width && toHeight === height) scaleInfo.textContent = `${width}×${height} (${TEXT.scaleNoop})`;
        else scaleInfo.textContent = `${width}×${height} → ${toWidth}×${toHeight}`;
    };
    scaleSelect.addEventListener("change", refreshScale);

    const footer = make("div", "ls-trim-row");
    const fitAllButton = makeButton(TEXT.fitAll);
    const fitSelectionButton = makeButton(TEXT.fitSelection);
    fitAllButton.title = TEXT.zoomHint;
    fitSelectionButton.title = TEXT.zoomHint;
    const resetButton = makeButton(TEXT.reset);
    const cancelButton = makeButton(TEXT.cancel);
    const applyButton = makeButton(TEXT.apply, "is-primary");
    footer.append(fitAllButton, fitSelectionButton, make("span", "is-grow"), resetButton, cancelButton, applyButton);

    dialog.append(head, stage, transport, timeline, range, scaleRow, footer);
    overlay.append(dialog);

    // ---- state --------------------------------------------------------------
    const setRange = (moved, value) => {
        if (!Number.isFinite(value)) return;
        if (moved === "start") {
            s.start = clamp(value, 0, Math.max(0, Math.min(s.end, total()) - MIN_TRIM_SECONDS));
        } else if (moved === "end") {
            s.end = clamp(value, s.start + MIN_TRIM_SECONDS, Math.max(s.start + MIN_TRIM_SECONDS, total()));
        } else {
            const length = s.end - s.start;
            s.start = clamp(value, 0, Math.max(0, total() - length));
            s.end = s.start + length;
        }
        refresh();
    };

    const setView = (from, to) => {
        if (!known()) return;
        const span = clamp(to - from, Math.min(s.duration, 0.5), s.duration);
        s.viewStart = clamp(from, 0, s.duration - span);
        s.viewEnd = s.viewStart + span;
        refresh();
    };

    const percent = (seconds) => `${((seconds - s.viewStart) / (s.viewEnd - s.viewStart)) * 100}%`;
    const percentOfFile = (seconds) => `${(seconds / s.duration) * 100}%`;

    const refreshRuler = () => {
        const span = s.viewEnd - s.viewStart;
        const width = Math.max(1, ruler.clientWidth);
        const step = RULER_STEPS.find((value) => (value / span) * width >= 64) || RULER_STEPS[RULER_STEPS.length - 1];
        const labels = [];
        for (let tick = Math.ceil(s.viewStart / step) * step; tick < s.viewEnd && labels.length < 64; tick += step) {
            const label = make("span", "", step < 1 ? clock(tick) : clock(tick).replace(/\.00$/, ""));
            label.style.left = percent(tick);
            labels.push(label);
        }
        ruler.replaceChildren(...labels);
    };

    const refreshPlayhead = () => {
        const now = Number(video.currentTime) || 0;
        playhead.style.left = known() ? percent(now) : "-10px";
        timeLabel.textContent = known() ? `${clock(now)} / ${clock(s.duration)}` : "";
        const playing = !video.paused && !video.ended;
        playButton.textContent = playing ? "⏸" : "▶";
        playButton.title = playing ? TEXT.pause : TEXT.play;
    };

    function refresh() {
        const length = s.end - s.start;
        if (document.activeElement !== startInput) startInput.value = s.start.toFixed(2);
        if (document.activeElement !== endInput) endInput.value = Number.isFinite(s.end) ? s.end.toFixed(2) : "";
        lengthLabel.textContent = Number.isFinite(length) ? `${TEXT.length} ${clock(length)} (${length.toFixed(2)}${TEXT.seconds})` : "";
        if (known()) {
            fill.style.left = percent(s.start);
            fill.style.width = `${(length / (s.viewEnd - s.viewStart)) * 100}%`;
            moveBar.style.left = fill.style.left;
            moveBar.style.width = fill.style.width;
            startHandle.style.left = percent(s.start);
            endHandle.style.left = percent(s.end);
            mapSelection.style.left = percentOfFile(s.start);
            mapSelection.style.width = percentOfFile(length);
            mapView.style.left = percentOfFile(s.viewStart);
            mapView.style.width = percentOfFile(s.viewEnd - s.viewStart);
            refreshRuler();
        }
        refreshPlayhead();
    }

    // A drag asks for far more seeks than a decoder finishes; only the latest
    // one waiting is kept.
    const seek = (seconds) => {
        if (!known()) return;
        const target = clamp(seconds, 0, Math.max(0, s.duration - 0.001));
        if (video.seeking) {
            s.pendingSeek = target;
            return;
        }
        try { video.currentTime = target; } catch { /* Not seekable yet. */ }
    };
    video.addEventListener("seeked", () => {
        if (s.pendingSeek == null) return;
        const target = s.pendingSeek;
        s.pendingSeek = null;
        seek(target);
    });

    const play = async () => {
        if (!known()) return;
        const now = Number(video.currentTime) || 0;
        if (now < s.start - 0.02 || now >= s.end - 0.05) video.currentTime = s.start;
        try { await video.play(); } catch { /* Left paused. */ }
    };
    const togglePlay = () => {
        if (video.paused || video.ended) play();
        else video.pause();
    };
    // The selection plays as a loop, which is how it will be judged.
    video.addEventListener("ended", () => {
        if (s.closed) return;
        video.currentTime = s.start;
        video.play().catch(() => {});
    });
    const tick = () => {
        if (s.closed) return;
        s.raf = requestAnimationFrame(tick);
        if (!video.paused && known()) {
            const now = Number(video.currentTime) || 0;
            if (now >= s.end - 0.005 || now < s.start - 0.05) video.currentTime = s.start;
        }
        refreshPlayhead();
    };

    video.addEventListener("loadedmetadata", () => {
        refreshScale();
        const duration = Number(video.duration);
        if (!Number.isFinite(duration) || duration <= 0) return;
        s.duration = duration;
        // A saved window that the file no longer reaches starts over.
        if (s.start >= duration - MIN_TRIM_SECONDS) {
            s.start = 0;
            s.end = duration;
        }
        s.end = Math.min(s.end, duration);
        s.viewStart = 0;
        s.viewEnd = duration;
        message.textContent = "";
        timeline.classList.remove("is-disabled");
        refresh();
        seek(s.start);
    });
    video.addEventListener("error", () => {
        if (known()) return;
        message.textContent = TEXT.noPreview;
        playButton.disabled = true;
        muteButton.disabled = true;
        startAtPlayhead.disabled = true;
        endAtPlayhead.disabled = true;
        fitAllButton.disabled = true;
        fitSelectionButton.disabled = true;
    });

    // ---- the timeline -------------------------------------------------------
    const timeAt = (clientX, element) => {
        const box = element.getBoundingClientRect();
        return s.viewStart + clamp((clientX - box.left) / Math.max(1, box.width), 0, 1) * (s.viewEnd - s.viewStart);
    };
    const grabbedHandle = (clientX) => {
        const box = track.getBoundingClientRect();
        const pixel = (seconds) => ((seconds - s.viewStart) / (s.viewEnd - s.viewStart)) * box.width;
        const x = clientX - box.left;
        const toStart = Math.abs(x - pixel(s.start));
        const toEnd = Math.abs(x - pixel(s.end));
        if (Math.min(toStart, toEnd) > HANDLE_GRAB) return null;
        if (toStart === toEnd) return x < pixel(s.start) ? "start" : "end";
        return toStart < toEnd ? "start" : "end";
    };
    const dragTo = (clientX) => {
        const drag = s.drag;
        if (!drag) return;
        if (drag.mode === "start") {
            setRange("start", timeAt(clientX, track));
            seek(s.start);
        } else if (drag.mode === "end") {
            setRange("end", timeAt(clientX, track));
            // The last frame inside the window, not the first one outside it.
            seek(Math.max(s.start, s.end - FRAME_STEP));
        } else if (drag.mode === "move") {
            const box = track.getBoundingClientRect();
            setRange("both", drag.start + ((clientX - drag.x) / Math.max(1, box.width)) * (s.viewEnd - s.viewStart));
            seek(s.start);
        } else if (drag.mode === "map") {
            const box = map.getBoundingClientRect();
            const centre = clamp((clientX - box.left) / Math.max(1, box.width), 0, 1) * s.duration;
            const span = s.viewEnd - s.viewStart;
            setView(centre - span / 2, centre + span / 2);
        } else {
            seek(timeAt(clientX, track));
            refreshPlayhead();
        }
    };
    const beginDrag = (element, event, drag) => {
        if (!known() || event.button !== 0) return;
        event.preventDefault();
        video.pause();
        s.drag = drag;
        try { element.setPointerCapture(event.pointerId); } catch { /* The drag still follows the pointer inside the element. */ }
        dragTo(event.clientX);
    };
    for (const element of [track, moveBar, map]) {
        element.addEventListener("pointermove", (event) => {
            if (s.drag) dragTo(event.clientX);
            else if (element === track) track.style.cursor = grabbedHandle(event.clientX) ? "ew-resize" : "pointer";
        });
        const endDrag = () => { s.drag = null; };
        element.addEventListener("pointerup", endDrag);
        element.addEventListener("pointercancel", endDrag);
    }
    track.addEventListener("pointerdown", (event) => beginDrag(track, event, { mode: grabbedHandle(event.clientX) || "seek" }));
    moveBar.addEventListener("pointerdown", (event) => beginDrag(moveBar, event, { mode: "move", x: event.clientX, start: s.start }));
    map.addEventListener("pointerdown", (event) => beginDrag(map, event, { mode: "map" }));
    timeline.addEventListener("wheel", (event) => {
        event.preventDefault();
        if (!known()) return;
        const span = s.viewEnd - s.viewStart;
        if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
            const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) > 0 ? 1 : -1;
            setView(s.viewStart + delta * span * 0.15, s.viewEnd + delta * span * 0.15);
            return;
        }
        const anchor = timeAt(event.clientX, track);
        const next = clamp(span * (event.deltaY > 0 ? 1.25 : 0.8), Math.min(s.duration, 0.5), s.duration);
        const from = anchor - ((anchor - s.viewStart) * next) / span;
        setView(from, from + next);
    }, { passive: false });

    // ---- controls -----------------------------------------------------------
    playButton.addEventListener("click", togglePlay);
    video.addEventListener("click", togglePlay);
    const syncMute = () => {
        muteButton.textContent = video.muted ? "🔇" : "🔊";
        muteButton.title = video.muted ? TEXT.unmute : TEXT.mute;
    };
    muteButton.addEventListener("click", () => {
        video.muted = !video.muted;
        syncMute();
    });
    syncMute();
    startInput.addEventListener("change", () => {
        setRange("start", Number(startInput.value));
        startInput.value = s.start.toFixed(2);
        seek(s.start);
    });
    endInput.addEventListener("change", () => {
        // Emptied = to the end of the file.
        if (endInput.value.trim() === "") s.end = known() ? s.duration : Infinity;
        else setRange("end", Number(endInput.value));
        refresh();
        seek(Math.max(s.start, s.end - FRAME_STEP));
    });
    // Setting an end beyond the other one moves the window there instead of
    // refusing: "start here" past the current end means a new window from here.
    const startHere = () => {
        const now = Number(video.currentTime) || 0;
        if (now >= s.end - MIN_TRIM_SECONDS) s.end = Math.min(total(), now + (s.end - s.start));
        setRange("start", now);
    };
    const endHere = () => {
        const now = Number(video.currentTime) || 0;
        if (now <= s.start + MIN_TRIM_SECONDS) s.start = Math.max(0, now - (s.end - s.start));
        setRange("end", now);
    };
    startAtPlayhead.addEventListener("click", startHere);
    endAtPlayhead.addEventListener("click", endHere);
    fitAllButton.addEventListener("click", () => setView(0, s.duration));
    fitSelectionButton.addEventListener("click", () => {
        const margin = (s.end - s.start) * 0.5;
        setView(s.start - margin, s.end + margin);
    });

    const close = () => {
        if (s.closed) return;
        s.closed = true;
        cancelAnimationFrame(s.raf);
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("keyup", swallowKey, true);
        document.removeEventListener("keypress", swallowKey, true);
        video.pause();
        video.removeAttribute("src");
        video.load?.();
        overlay.remove();
        if (openEditor?.close === close) openEditor = null;
    };
    const apply = () => {
        // The whole of a short file is "not trimmed", so it stays that way if
        // the file is later replaced by a longer one.
        // (and a window that runs to the end is stored as "to the end", end_time 0).
        const toEnd = !Number.isFinite(s.end) || (known() && s.end >= s.duration - 0.005);
        const whole = toEnd && s.start <= 0.005;
        close();
        setEdit(node, whole ? null : { start: s.start, end: toEnd ? null : s.end }, selectedScale());
    };
    closeButton.addEventListener("click", close);
    cancelButton.addEventListener("click", close);
    applyButton.addEventListener("click", apply);
    // Only the window is given up: the scale is stored as the list shows it.
    resetButton.addEventListener("click", () => {
        close();
        setEdit(node, null, selectedScale());
    });
    overlay.addEventListener("pointerdown", (event) => {
        if (event.target === overlay) close();
    });
    // Nothing in here may reach the canvas underneath.
    for (const type of ["wheel", "dblclick", "contextmenu", "paste", "copy", "cut", "dragover", "drop"]) {
        overlay.addEventListener(type, (event) => event.stopPropagation());
    }

    // ---- keys ---------------------------------------------------------------
    // Captured on the document, so ComfyUI's own shortcuts (queue, delete the
    // selected node, undo) stay asleep while the editor is open wherever the
    // focus happens to be.
    function swallowKey(event) {
        event.stopPropagation();
    }
    function onKeyDown(event) {
        event.stopPropagation();
        const typing = event.target === startInput || event.target === endInput;
        if (event.key === "Escape") {
            event.preventDefault();
            close();
            return;
        }
        if (typing) {
            if (event.key === "Enter") event.target.blur();
            return;
        }
        // The list keeps its own keys (arrows, space, letters).
        if (event.target === scaleSelect) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        if (key === " ") {
            // A focused button would also take the space as a click.
            if (event.target instanceof HTMLButtonElement) event.target.blur();
            togglePlay();
        } else if (key === "ArrowLeft" || key === "ArrowRight") {
            video.pause();
            const step = (event.shiftKey ? 1 : FRAME_STEP) * (key === "ArrowLeft" ? -1 : 1);
            seek((s.pendingSeek ?? (Number(video.currentTime) || 0)) + step);
        } else if (key === "i") {
            startHere();
        } else if (key === "o") {
            endHere();
        } else {
            return;
        }
        event.preventDefault();
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", swallowKey, true);
    document.addEventListener("keypress", swallowKey, true);

    document.body.append(overlay);
    dialog.focus();
    openEditor = { node, filename, close };
    refresh();
    s.raf = requestAnimationFrame(tick);
    video.src = fileUrl(filename);
    video.load?.();
}

app.registerExtension({
    name: "LenientAutoStitch.LoadVideoTrim",
    nodeCreated(node) {
        if (node.comfyClass !== NODE_CLASS) return;
        const button = node.addWidget("button", TEXT.button, null, () => openTrimEditor(node));
        button.serialize = false;
        button.tooltip = "Open the editor: preview the video, drag a time window on the timeline and choose a downscale. "
            + "It fills in start_time, end_time and max_side.";
        // A window belongs to the file it was cut from: choosing another file starts over (the scale stays).
        const file = widgetOf(node, "file");
        if (file) {
            const callback = file.callback;
            let last = file.value;
            file.callback = function (value) {
                const r = callback?.apply(this, arguments);
                if (file.value !== last) {
                    last = file.value;
                    setWidget(node, "start_time", 0);
                    setWidget(node, "end_time", 0);
                }
                return r;
            };
            const onConfigure = node.onConfigure;
            node.onConfigure = function () {
                const r = onConfigure?.apply(this, arguments);
                last = file.value; // restored from a workflow, together with its window
                return r;
            };
        }
        // A node that is deleted takes its open editor with it.
        const original = node.onRemoved;
        node.onRemoved = function lenientAutoStitchTrimRemoved() {
            if (openEditor?.node === this) openEditor.close();
            return original?.apply(this, arguments);
        };
    },
});
