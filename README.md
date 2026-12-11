# ComfyUI-Lenient-Auto-Stitch

A ComfyUI node pack that combines screenshots or videos of a scrolling / panning screen into one panoramic image.

スクロール / パンする画面のスクリーンショットや動画を、1枚のパノラマ画像に合成する ComfyUI カスタムノードです。

![Screenshot1](docs/screenshot1.webp)

It is a ComfyUI port of `panorama_recon.py` from [id-fa/stitch-candidates](https://github.com/id-fa/stitch-candidates).

- All frames are aligned globally with sub-pixel accuracy (masked NCC + Gauss-Newton refinement, solved jointly by least squares), so errors do not accumulate over long scrolls.
- Things that stay fixed on screen while the background moves (credits, logos, subtitles, UI) are detected automatically and excluded.
- The aligned frames are merged with a temporal median, which removes moving text, sparkles and other transient objects.
- Handles pan / scroll, zoom, rotation and full perspective motion (live-action camera pans).

---

## Installation

**ComfyUI Manager**: search for `Lenient Auto Stitch` and install it, then restart ComfyUI.

**comfy-cli** ([Comfy Registry](https://registry.comfy.org/publishers/id-fa/nodes/lenient-auto-stitch)):

```bash
comfy node install lenient-auto-stitch
```

**Manual**: clone this repository into `ComfyUI/custom_nodes` and restart ComfyUI.

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/id-fa/ComfyUI-Lenient-Auto-Stitch
```

No extra Python packages are required (it uses only torch, numpy and Pillow, which ComfyUI already ships with).

Requires a recent ComfyUI with the V3 node API. Developed and tested on ComfyUI 0.47.0.

---

## Nodes

All nodes are in the **Lenient Auto Stitch** category.

### Lenient Auto Stitch

Reconstructs a single image from consecutive frames. Connect either `images` or `video` (`video` takes priority when both are connected).

| Input | Default | Description |
|---|---|---|
| `images` | – | Image batch or image list. Sizes may differ. Treated as consecutive frames in the given order. |
| `video` | – | Video. |
| `frame_step` | 1 | Frame interval: 1 uses every frame, 2 every 2nd frame, and so on. Raise it for slow scrolls or to save time and memory. |
| `max_frames` | 0 | Maximum number of frames to use after applying `frame_step`. 0 = no limit. |
| `static_overlay_mask` | on | Automatically detect pixels that stay fixed on screen and exclude them from alignment and merging. Turn off if a very slow scroll causes too much of the frame to be masked. |
| `live_action` | off | Preset for live-action footage: homography motion model, cylindrical projection for long pans, lens distortion search, blurred / blended frame rejection, deinterlacing, exposure correction and moving-object rejection. |
| `model` | auto | Motion model. `translation`: pan / scroll only, `scale`: + zoom, `similarity`: + rotation, `homography`: full perspective. `auto` = `scale` (`homography` with `live_action`). |
| `exposure` | auto | Correct brightness differences between frames. `auto`: on for image input, off for video input (always on with `live_action`). |
| `canvas_scale` | auto | Output scale. `auto` = the most zoomed-in frame is rendered at 1:1. Or a number relative to the first frame (`1` = first frame at 1:1, `0.5` = half size). |
| `hole_fill` | inpaint | How to fill pixels that were never seen without an overlay: `inpaint`, `blur` or `none`. |
| `denoise` | off | Apply an à-trous wavelet denoise to the result. Removes fine grain and compression noise while keeping line art and edges. |
| `device` | auto | `auto` = the device ComfyUI is using. CPU is much slower but gives the same result. |

Output: `image` — per pixel, the average of the sharpest samples that agree with the temporal median (`recon_sharp.png` of the original tool).

### Image List Loader (GUI)

Collects several images in one node.

- Add images with the **Upload** button or by dropping image files onto the node.
- Images are shown as thumbnails. Drag a thumbnail to reorder, click **×** to remove it, **Clear** to remove all.
- `output_mode`
  - `list`: one image per list item, each at its own size.
  - `batch`: a single batch. Images whose size differs from the first one are resized to it (center crop).
- Outputs: `images`, `count`.

Uploaded files are stored in `ComfyUI/input/lenient_auto_stitch/`.

### Load Video (trim & downscale)

Loads a video and optionally cuts out a time window and scales it down.

- **Trim / downscale…** opens an editor where you can preview the video and set the window; or set the values directly.
- `start_time` / `end_time`: the window in seconds. `end_time` 0 = the end of the video. There is no length limit.
- `max_side`: scale frames down so that their long side is at most this many pixels. 0 = original size. Frames are never enlarged.
- Outputs: `video`, `images`, `audio`, `fps`.

---

## Usage

**From screenshots**: `Image List Loader (GUI)` → `Lenient Auto Stitch` → `Preview Image`

Register the screenshots in scroll order. Neighbouring images must overlap.

**From a video**: `Load Video (trim & downscale)` → `Lenient Auto Stitch` → `Preview Image`

Trim the video to the part where the screen scrolls or pans. The core `Load Video` node works as well.

### Tips

- All selected frames are kept in memory. For long or high-resolution videos, raise `frame_step`, set `max_frames`, or lower `max_side` in the loader.
- For anime-style scrolls and pans the defaults are usually fine. Turn on `live_action` for camera footage.
- If the result is distorted or misaligned, try a simpler `model` (`translation` for a plain scroll).
- Subtitles or logos remaining in the result: keep `static_overlay_mask` on and make sure the background moves far enough behind them.

---

## 日本語

### インストール

ComfyUI Manager で `Lenient Auto Stitch` を検索してインストールし、ComfyUI を再起動してください。comfy-cli の場合は次のコマンドです（[Comfy Registry](https://registry.comfy.org/ja/publishers/id-fa/nodes/lenient-auto-stitch)）。

```bash
comfy node install lenient-auto-stitch
```

手動の場合は `ComfyUI/custom_nodes` にこのリポジトリを clone して再起動します。

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/id-fa/ComfyUI-Lenient-Auto-Stitch
```

追加の Python パッケージは不要です。

V3 ノード API に対応した新しめの ComfyUI が必要です（ComfyUI 0.47.0 で開発・動作確認）。

### ノード

すべて **Lenient Auto Stitch** カテゴリにあります。

**Lenient Auto Stitch** — 連続したフレームから1枚の画像を再構成します。`images` か `video` のどちらかを接続します（両方接続した場合は `video` 優先）。

| 入力 | 既定値 | 説明 |
|---|---|---|
| `images` | – | 画像バッチまたは画像リスト。サイズが違っていても構いません。与えた順に連続フレームとして扱います。 |
| `video` | – | 動画。 |
| `frame_step` | 1 | フレーム間隔。1 = 全フレーム、2 = 1枚おき。スクロールが遅いときや、時間・メモリを節約したいときに上げます。 |
| `max_frames` | 0 | `frame_step` 適用後に使う最大フレーム数。0 = 無制限。 |
| `static_overlay_mask` | on | 画面に固定された部分（クレジット、ロゴ、字幕、UI）を自動検出し、位置合わせと合成の両方から除外します。スクロールが非常に遅くてマスクが広がりすぎる場合は off にします。 |
| `live_action` | off | 実写向けプリセット。ホモグラフィ、長いパンでの円筒投影、レンズ歪み探索、ブレたフレームの除外、デインターレース、露出補正、動体除去を有効にします。 |
| `model` | auto | 動きのモデル。`translation`: 平行移動のみ、`scale`: ＋ズーム、`similarity`: ＋回転、`homography`: 射影変換。`auto` は `scale`（`live_action` 時は `homography`）。 |
| `exposure` | auto | フレーム間の明るさの差を補正します。`auto`: 画像入力では on、動画入力では off（`live_action` 時は常に on）。 |
| `canvas_scale` | auto | 出力スケール。`auto` = 最もズームインしたフレームが等倍。数値を入れると最初のフレーム基準の倍率になります。 |
| `hole_fill` | inpaint | 一度も見えなかった画素の埋め方。`inpaint` / `blur` / `none`。 |
| `denoise` | off | 結果にウェーブレットノイズ除去をかけます。線画やエッジを保ったまま、細かいノイズや圧縮ノイズを取り除きます。 |
| `device` | auto | `auto` = ComfyUI が使っているデバイス。CPU でも結果は同じですが、かなり遅くなります。 |

**Image List Loader (GUI)** — 複数の画像を1つのノードに登録します。**Upload** ボタンか、ノードへのドラッグ＆ドロップで追加します。サムネイルで一覧でき、ドラッグで並べ替え、**×** で個別削除、**Clear** で全削除ができます。`output_mode` が `list` なら各画像を元のサイズのままリストで、`batch` なら1つのバッチで出力します（1枚目とサイズが違う画像は、中央クロップで1枚目のサイズに揃えます）。アップロードしたファイルは `ComfyUI/input/lenient_auto_stitch/` に保存されます。

**Load Video (trim & downscale)** — 動画を読み込み、必要なら時間範囲の切り出しと縮小を行います。**Trim / downscale…** ボタンで、プレビューを見ながら範囲を指定するエディタが開きます。`end_time` の 0 は動画の最後までを意味し、切り出す長さに制限はありません。`max_side` は長辺の上限ピクセル数です（0 = 元のサイズ、拡大はしません）。

### 使い方

- スクリーンショットから: `Image List Loader (GUI)` → `Lenient Auto Stitch` → `画像プレビュー`。スクロール順に登録し、隣り合う画像どうしが重なるようにしてください。
- 動画から: `Load Video (trim & downscale)` → `Lenient Auto Stitch` → `画像プレビュー`。スクロール / パンしている区間だけに切り出します。標準の `Load Video` ノードも使えます。
- 選択したフレームはすべてメモリに載ります。長い動画や高解像度の動画では、`frame_step` を上げるか、`max_frames` や `max_side` を指定してください。
- 結果が歪む・ずれる場合は、より単純な `model`（単純なスクロールなら `translation`）を試してください。

---

## Credits

- Algorithm and original implementation: [id-fa/stitch-candidates](https://github.com/id-fa/stitch-candidates) (`panorama_recon.py`, `wavelet_denoise.py`)
- A browser (WebGPU) version of the original tool: https://id-fa.github.io/stitch-candidates/webapp/

## License

[MIT](LICENSE)
