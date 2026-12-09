// Image List Loader (GUI): a panel in the node that collects image files.
//
// The list lives in the node's `images` STRING widget as a JSON array of file
// names in the ComfyUI input directory (`subfolder/name.png`), so it is saved
// with the workflow and sent with the prompt as an ordinary widget value. The
// widget itself is hidden; this panel is its editor. Files are uploaded through
// ComfyUI's own /upload/image and shown through /view - no routes of our own.
import { app } from "../../scripts/app.js"
import { api } from "../../scripts/api.js"

const NODE_CLASS = "LenientAutoStitch_ImageListLoader"
const UPLOAD_SUBFOLDER = "lenient_auto_stitch"
const PANEL_MIN_HEIGHT = 190
const MIN_NODE_SIZE = [340, 330]
const REORDER_TYPE = "application/x-lenient-auto-stitch-image"

const STYLE = `
.lsil-root { display:flex; flex-direction:column; gap:6px; width:100%; height:100%; box-sizing:border-box; padding:8px;
  border:1px solid rgba(255,255,255,.12); border-radius:8px; background:#17191e; color:#e3e6ec;
  font:12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; user-select:none; overflow:hidden; position:relative; }
.lsil-root.is-drop { border-color:#5aa9ff; box-shadow:inset 0 0 0 2px rgba(90,169,255,.35); }
.lsil-head { display:flex; align-items:center; gap:6px; flex:0 0 auto; }
.lsil-title { font-weight:600; }
.lsil-count { color:#9aa0ac; font-variant-numeric:tabular-nums; }
.lsil-grow { flex:1 1 auto; min-width:0; }
.lsil-root button { height:24px; padding:0 9px; border:1px solid rgba(255,255,255,.16); border-radius:5px; background:#262a33;
  color:inherit; font:inherit; cursor:pointer; white-space:nowrap; }
.lsil-root button:hover { background:#30353f; }
.lsil-root button:disabled { opacity:.45; cursor:default; }
.lsil-root button.is-danger { border-color:#a34a4a; background:#5a2626; }
.lsil-grid { flex:1 1 auto; min-height:0; overflow-y:auto; display:grid; grid-template-columns:repeat(auto-fill, minmax(76px, 1fr));
  grid-auto-rows:max-content; gap:6px; align-content:start; padding:2px; border-radius:6px; background:#0f1115; }
.lsil-empty { grid-column:1 / -1; padding:26px 10px; color:#8b909b; text-align:center; pointer-events:none; }
.lsil-card { position:relative; aspect-ratio:1 / 1; border:1px solid rgba(255,255,255,.10); border-radius:5px; background:#000;
  overflow:hidden; cursor:grab; }
.lsil-card:hover { border-color:rgba(255,255,255,.35); }
.lsil-card.is-dragging { opacity:.35; }
.lsil-card.is-before { box-shadow:-3px 0 0 0 #5aa9ff; }
.lsil-card.is-after { box-shadow:3px 0 0 0 #5aa9ff; }
.lsil-card.is-missing { border-color:#a34a4a; }
.lsil-card img { width:100%; height:100%; display:block; object-fit:contain; pointer-events:none; }
.lsil-index { position:absolute; left:3px; bottom:3px; min-width:14px; padding:0 3px; border-radius:3px; background:rgba(8,8,8,.78);
  color:#fff; font-size:10px; line-height:15px; text-align:center; font-variant-numeric:tabular-nums; pointer-events:none; }
.lsil-root .lsil-remove { position:absolute; top:2px; right:2px; width:18px; height:18px; padding:0; border:none; border-radius:50%;
  background:rgba(8,8,8,.78); color:#fff; font-size:13px; line-height:18px; text-align:center; opacity:0; }
.lsil-card:hover .lsil-remove, .lsil-remove:focus-visible { opacity:1; }
.lsil-root .lsil-remove:hover { background:#c0392b; }
.lsil-status { flex:0 0 auto; min-height:16px; color:#9aa0ac; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.lsil-status.is-error { color:#ff8f8f; }
`

function ensureStyles() {
  if (document.getElementById("lsil-style")) return
  const style = document.createElement("style")
  style.id = "lsil-style"
  style.textContent = STYLE
  document.head.append(style)
}

function el(tag, className = "", text = "") {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

const isImageFile = (file) => Boolean(file) && (String(file.type || "").startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif|tiff?|avif)$/i.test(file.name || ""))
const hasFiles = (event) => Array.from(event?.dataTransfer?.types || []).includes("Files")
const isReorder = (event) => Array.from(event?.dataTransfer?.types || []).includes(REORDER_TYPE)

function viewUrl(entry, preview) {
  const slash = entry.lastIndexOf("/")
  const subfolder = slash >= 0 ? entry.slice(0, slash) : ""
  const filename = slash >= 0 ? entry.slice(slash + 1) : entry
  const query = `filename=${encodeURIComponent(filename)}&type=input&subfolder=${encodeURIComponent(subfolder)}`
  return api.apiURL(`/view?${query}${preview ? "&preview=webp;80" : ""}`)
}

class ImageListPanel {
  constructor(node) {
    ensureStyles()
    this.node = node
    this.widget = node.widgets?.find((w) => w.name === "images")
    this.busy = false
    this.dragFrom = -1
    this.clearTimer = 0
    this.build()
    this.render()
  }

  // ---- state ---------------------------------------------------------------

  read() {
    try {
      const value = JSON.parse(this.widget?.value || "[]")
      return Array.isArray(value) ? value.filter((v) => typeof v === "string" && v) : []
    } catch {
      return []
    }
  }

  write(list) {
    if (!this.widget) return
    this.widget.value = JSON.stringify(list)
    this.render()
    this.node.graph?.setDirtyCanvas(true, true)
    // Lets the workflow's "modified" marker and undo history notice the change.
    try { app.extensionManager?.workflow?.activeWorkflow?.changeTracker?.checkState?.() } catch { /* older frontends */ }
  }

  // ---- elements ------------------------------------------------------------

  build() {
    const root = (this.root = el("div", "lsil-root"))
    const head = el("div", "lsil-head")
    this.count = el("span", "lsil-count")
    this.uploadButton = el("button", "", "Upload")
    this.uploadButton.type = "button"
    this.uploadButton.title = "Add image files (several can be selected). Files can also be dropped onto the node."
    this.clearButton = el("button", "", "Clear")
    this.clearButton.type = "button"
    this.clearButton.title = "Remove all images from the list (the files stay in the input directory)"
    head.append(el("span", "lsil-title", "Images"), this.count, el("span", "lsil-grow"), this.uploadButton, this.clearButton)

    this.grid = el("div", "lsil-grid")
    this.status = el("div", "lsil-status")

    this.input = el("input")
    this.input.type = "file"
    this.input.accept = "image/*"
    this.input.multiple = true
    this.input.style.display = "none"

    root.append(head, this.grid, this.status, this.input)

    this.uploadButton.addEventListener("click", () => this.input.click())
    this.input.addEventListener("change", () => {
      const files = Array.from(this.input.files || [])
      this.input.value = ""
      this.addFiles(files)
    })
    this.clearButton.addEventListener("click", () => this.onClear())

    // File drops anywhere on the panel. Card reordering is handled per card
    // and on the grid; both are kept away from the canvas underneath.
    let depth = 0
    root.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      depth++
      root.classList.add("is-drop")
    })
    root.addEventListener("dragover", (e) => {
      if (!hasFiles(e) && !isReorder(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (hasFiles(e)) e.dataTransfer.dropEffect = "copy"
    })
    root.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return
      e.stopPropagation()
      if (--depth <= 0) {
        depth = 0
        root.classList.remove("is-drop")
      }
    })
    root.addEventListener("drop", (e) => {
      depth = 0
      root.classList.remove("is-drop")
      if (hasFiles(e)) {
        e.preventDefault()
        e.stopPropagation()
        this.addFiles(Array.from(e.dataTransfer.files || []))
      } else if (isReorder(e)) {
        // Dropped on the grid's empty space: move to the end.
        e.preventDefault()
        e.stopPropagation()
        this.move(this.dragFrom, this.read().length)
      }
    })
    // A scrollable list keeps the wheel; otherwise the canvas zooms as usual.
    this.grid.addEventListener("wheel", (e) => {
      if (this.grid.scrollHeight > this.grid.clientHeight) e.stopPropagation()
    }, { passive: true })
    for (const type of ["dblclick", "contextmenu"]) root.addEventListener(type, (e) => e.stopPropagation())
  }

  setStatus(text, isError = false) {
    this.status.textContent = text || ""
    this.status.title = text || ""
    this.status.classList.toggle("is-error", Boolean(isError))
  }

  render() {
    const list = this.read()
    this.count.textContent = String(list.length)
    this.clearButton.disabled = !list.length || this.busy
    this.uploadButton.disabled = this.busy
    if (!list.length) {
      this.grid.replaceChildren(el("div", "lsil-empty", "Drop image files here, or click Upload"))
      return
    }
    this.grid.replaceChildren(...list.map((entry, index) => this.card(entry, index)))
  }

  card(entry, index) {
    const card = el("div", "lsil-card")
    card.draggable = true
    card.title = `${index + 1}. ${entry}\nDrag to reorder`
    const img = el("img")
    img.loading = "lazy"
    img.decoding = "async"
    img.alt = entry
    img.src = viewUrl(entry, true)
    img.addEventListener("error", () => {
      card.classList.add("is-missing")
      card.title = `${index + 1}. ${entry}\nFile not found in the input directory`
    })
    const remove = el("button", "lsil-remove", "×")
    remove.type = "button"
    remove.title = "Remove from the list"
    remove.setAttribute("aria-label", `Remove ${entry}`)
    remove.addEventListener("click", (e) => {
      e.stopPropagation()
      const list = this.read()
      list.splice(index, 1)
      this.write(list)
      this.setStatus("")
    })
    card.append(img, el("span", "lsil-index", String(index + 1)), remove)

    card.addEventListener("dragstart", (e) => {
      e.stopPropagation()
      this.dragFrom = index
      e.dataTransfer.setData(REORDER_TYPE, String(index))
      e.dataTransfer.effectAllowed = "move"
      requestAnimationFrame(() => card.classList.add("is-dragging"))
    })
    card.addEventListener("dragend", () => {
      this.dragFrom = -1
      for (const c of this.grid.children) c.classList.remove("is-dragging", "is-before", "is-after")
    })
    const side = (e) => {
      const box = card.getBoundingClientRect()
      return e.clientX < box.left + box.width / 2 ? "before" : "after"
    }
    card.addEventListener("dragover", (e) => {
      if (!isReorder(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = "move"
      const where = side(e)
      card.classList.toggle("is-before", where === "before")
      card.classList.toggle("is-after", where === "after")
    })
    card.addEventListener("dragleave", () => card.classList.remove("is-before", "is-after"))
    card.addEventListener("drop", (e) => {
      if (!isReorder(e)) return
      e.preventDefault()
      e.stopPropagation()
      this.move(this.dragFrom, side(e) === "before" ? index : index + 1)
    })
    return card
  }

  /** Move the entry at `from` so that it sits before what is now at `to`. */
  move(from, to) {
    const list = this.read()
    if (from < 0 || from >= list.length) return
    const target = to > from ? to - 1 : to
    if (target === from) {
      this.render()
      return
    }
    const [entry] = list.splice(from, 1)
    list.splice(Math.max(0, Math.min(list.length, target)), 0, entry)
    this.write(list)
  }

  onClear() {
    // Two clicks, so a stray one does not lose a carefully ordered list.
    if (!this.clearButton.classList.contains("is-danger")) {
      this.clearButton.classList.add("is-danger")
      this.clearButton.textContent = "Clear all?"
      clearTimeout(this.clearTimer)
      this.clearTimer = setTimeout(() => this.resetClear(), 2500)
      return
    }
    this.resetClear()
    this.write([])
    this.setStatus("")
  }

  resetClear() {
    clearTimeout(this.clearTimer)
    this.clearButton.classList.remove("is-danger")
    this.clearButton.textContent = "Clear"
  }

  // ---- upload --------------------------------------------------------------

  async uploadOne(file) {
    const body = new FormData()
    body.append("image", file)
    body.append("type", "input")
    body.append("subfolder", UPLOAD_SUBFOLDER)
    const resp = await api.fetchApi("/upload/image", { method: "POST", body })
    if (resp.status !== 200) throw new Error(`${resp.status} ${resp.statusText}`)
    const data = await resp.json()
    return data.subfolder ? `${data.subfolder}/${data.name}` : data.name
  }

  async addFiles(files) {
    const images = files.filter(isImageFile)
    const skipped = files.length - images.length
    if (!images.length) {
      if (files.length) this.setStatus("Only image files can be added", true)
      return
    }
    if (this.busy) {
      this.setStatus("An upload is still running - try again when it has finished", true)
      return
    }
    this.busy = true
    this.render()
    const failed = []
    let added = 0
    let duplicates = 0
    try {
      // One at a time and in the order given: the order is what the node outputs.
      for (let i = 0; i < images.length; i++) {
        this.setStatus(`Uploading ${i + 1} / ${images.length}…`)
        try {
          const entry = await this.uploadOne(images[i])
          const list = this.read()
          if (list.includes(entry)) {
            duplicates++
          } else {
            list.push(entry)
            this.widget.value = JSON.stringify(list)
            added++
          }
        } catch (err) {
          console.error("[Lenient Auto Stitch] image upload failed", images[i]?.name, err)
          failed.push(`${images[i]?.name}: ${err?.message || err}`)
        }
      }
    } finally {
      this.busy = false
      this.write(this.read())
    }
    const notes = [`Added ${added}`]
    if (duplicates) notes.push(`${duplicates} already in the list`)
    if (skipped) notes.push(`${skipped} not an image`)
    if (failed.length) notes.push(`${failed.length} failed (${failed[0]})`)
    this.setStatus(notes.join(" · "), failed.length > 0)
    if (added) requestAnimationFrame(() => { this.grid.scrollTop = this.grid.scrollHeight })
  }

  destroy() {
    clearTimeout(this.clearTimer)
  }
}

app.registerExtension({
  name: "LenientAutoStitch.ImageListLoader",
  nodeCreated(node) {
    if (node.comfyClass !== NODE_CLASS) return
    const panel = new ImageListPanel(node)
    node.lenientAutoStitchImageList = panel

    // The STRING widget carries the value; the panel is its only editor.
    const data = panel.widget
    if (data) {
      data.hidden = true
      data.computeSize = () => [0, -4]
      if (data.options) data.options.hidden = true
      const callback = data.callback
      data.callback = function () {
        const r = callback?.apply(this, arguments)
        panel.render()
        return r
      }
    }

    const widget = node.addDOMWidget("image_list_panel", "LENIENT_AUTO_STITCH_IMAGE_LIST", panel.root, {
      hideOnZoom: false,
      getMinHeight: () => PANEL_MIN_HEIGHT,
      getValue: () => "",
      setValue: () => {},
    })
    widget.serialize = false

    // Files dropped on the node outside the panel (title bar, other widgets).
    const onDragOver = node.onDragOver
    node.onDragOver = function (e) {
      if (hasFiles(e)) return true
      return onDragOver?.apply(this, arguments) ?? false
    }
    const onDragDrop = node.onDragDrop
    node.onDragDrop = function (e) {
      const files = Array.from(e?.dataTransfer?.files || [])
      if (files.some(isImageFile)) {
        panel.addFiles(files)
        return true
      }
      return onDragDrop?.apply(this, arguments) ?? false
    }

    const onConfigure = node.onConfigure
    node.onConfigure = function () {
      const r = onConfigure?.apply(this, arguments)
      panel.render() // the widget value has been restored from the workflow
      return r
    }
    const onRemoved = node.onRemoved
    node.onRemoved = function () {
      panel.destroy()
      return onRemoved?.apply(this, arguments)
    }

    requestAnimationFrame(() => {
      node.setSize([Math.max(node.size[0], MIN_NODE_SIZE[0]), Math.max(node.size[1], MIN_NODE_SIZE[1])])
      node.graph?.setDirtyCanvas(true, true)
    })
  },
})
